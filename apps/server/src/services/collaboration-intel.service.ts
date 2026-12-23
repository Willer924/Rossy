import { randomUUID } from "node:crypto";
import {
  canViewNode,
  deriveAgentSessionState,
  findFileLeaseConflicts,
  isProjectAdmin,
  normalizeGlobPath,
  normalizeProjectCollabPolicy,
  patternsMayOverlap,
  selectRelevantProjectLore,
  type AgentEfficiencyBreakdown,
  type AgentPlanReviewStatus,
  type AgentSession,
  type AgentSessionState,
  type FileLease,
  type FileLeaseConflict,
  type NodeReworkBottleneck,
  type PresenceActivityMode,
  type ProjectEfficiencyMetrics,
  type ProjectLoreCategory,
  type ProjectLoreEntry,
  type ProjectPresenceMember,
  type SteeringDirective,
} from "../../../../packages/protocol/src/index.ts";
import type { RealtimeHub } from "../realtime.ts";
import { dispatchProjectChatBots } from "../chatBots.ts";
import type { RossyStore } from "../store.ts";
import type { RossyService } from "../service.ts";
import type { AgentAuthContext } from "./types.ts";

const PRESENCE_TTL_MS = 35_000;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return Math.round(sorted[mid]! * 10) / 10;
  }
  return Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10;
}

/**
 * CollaborationIntelService — High-leverage multiplayer × heterogeneous-agent intelligence:
 * 1. Advisory File & Glob Leases (pre-edit collision prevention)
 * 2. Project Team Lore (inspectable & injectable decision/convention memory)
 * 3. Live Agent Sessions & Mid-Flight Steering Queue
 * 4. Multiplayer Canvas Presence (in-memory TTL, zero SQLite write contention)
 * 5. Agent Collaboration Efficiency & Rework Metrics
 */
export class CollaborationIntelService {
  private readonly host: RossyService;
  private readonly presenceByProject = new Map<string, Map<string, ProjectPresenceMember>>();

  constructor(host: RossyService) {
    this.host = host;
  }

  private get store(): RossyStore {
    return this.host.store;
  }

  private get realtime(): RealtimeHub {
    return this.host.realtime;
  }

  dispose(): void {
    this.presenceByProject.clear();
  }

  // =========================================================================
  // 1. Advisory File & Glob Leases
  // =========================================================================

  reserveFiles(input: {
    auth: AgentAuthContext;
    nodeId: string;
    patterns: string[];
    reason?: string;
    ttlMinutes?: number;
    exclusive?: boolean;
  }): {
    lease: FileLease;
    conflicts: FileLeaseConflict[];
    advisory: string;
  } {
    const node = this.host.access.assertCanAccessNode(input.auth, input.nodeId);
    const project = this.store.getProject(node.projectId);
    if (!project) throw this.host.access.httpError("Project not found", 404);
    const workspaceId = project.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.auth.memberId);

    const patterns = Array.from(
      new Set(
        input.patterns
          .map((p) => normalizeGlobPath(String(p ?? "")))
          .filter((p) => p.length > 0 && p.length <= 260),
      ),
    ).slice(0, 40);
    if (patterns.length === 0) {
      throw this.host.access.httpError("请至少提供一个需要租用的文件路径或 Glob 匹配模式", 400);
    }

    const policy = normalizeProjectCollabPolicy(project.collabPolicy);
    const defaultTtl = policy.defaultLeaseTtlMinutes;
    const ttlMinutes = Math.max(
      1,
      Math.min(240, Math.round(Number(input.ttlMinutes ?? defaultTtl) || defaultTtl)),
    );
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000).toISOString();

    const activeLeases = this.store.listActiveFileLeases(node.projectId, nowIso);
    const conflicts = findFileLeaseConflicts(
      patterns,
      activeLeases,
      input.auth.memberId,
      input.auth.agentId,
      now.getTime(),
    );
    if (conflicts.length > 0) {
      this.store.incrementProjectLeaseConflictsPrevented(node.projectId, 1);
    }

    const matchedProtected =
      policy.protectedGlobs.length > 0
        ? policy.protectedGlobs.filter((pg) => patterns.some((p) => patternsMayOverlap(pg, p)))
        : [];

    const lease: FileLease = {
      id: `lease_${randomUUID().slice(0, 10)}`,
      workspaceId,
      projectId: node.projectId,
      nodeId: node.id,
      holderMemberId: input.auth.memberId,
      ...(input.auth.agentId ? { holderAgentId: input.auth.agentId } : {}),
      patterns,
      reason: String(input.reason ?? "").trim().slice(0, 300),
      exclusive: input.exclusive ?? policy.defaultLeaseExclusive,
      createdAt: nowIso,
      expiresAt,
    };
    this.store.insertFileLease(lease);

    this.realtime.broadcast({
      event: "file_lease.updated",
      workspaceId,
      projectId: node.projectId,
      data: {
        action: "reserved",
        leaseId: lease.id,
        nodeId: node.id,
        holderMemberId: lease.holderMemberId,
        conflictCount: conflicts.length,
        protectedMatches: matchedProtected,
      },
    });

    if (conflicts.length > 0 && node.groupVisibility !== "group_only") {
      const actor = this.store.getMember(input.auth.memberId);
      const linkUrl = this.host.access.buildNodeDeepLink(project.id, node.id);
      void dispatchProjectChatBots(
        this.store,
        project.id,
        {
          eventType: "file_lease.conflict",
          projectName: project.name,
          title: "文件租约撞车预警",
          headline: `${actor?.displayName ?? input.auth.memberId} 申请的文件租约与队友重叠（${conflicts.length} 处）`,
          summary: `重叠路径：${conflicts.slice(0, 3).map((c) => c.requestedPattern).join("、")}`,
          actorName: actor?.displayName ?? input.auth.memberId,
          nodeTitle: node.title,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.host.access.webhookPolicy() },
      );
    }

    const protectedNote =
      matchedProtected.length > 0
        ? `（注意：命中项目受保护路径 ${matchedProtected.slice(0, 3).join("、")}，请谨慎改动并提前与负责人对齐）`
        : "";
    const advisory =
      conflicts.length > 0
        ? `检测到 ${conflicts.length} 处文件租约重叠：其他成员/Agent 正在修改相同路径，建议先协调接口或错开编辑。${protectedNote}`
        : `已成功登记 ${patterns.length} 条文件租约（有效期 ${ttlMinutes} 分钟），当前无重叠冲突。${protectedNote}`;

    return { lease, conflicts, advisory };
  }

  releaseFileLease(input: {
    auth: AgentAuthContext;
    leaseId?: string;
    nodeId?: string;
  }): { releasedCount: number } {
    const nowIso = new Date().toISOString();
    if (input.leaseId) {
      const lease = this.store.getFileLease(input.leaseId);
      if (!lease) throw this.host.access.httpError("文件租约不存在", 404);
      const project = this.host.access.assertCanAccessProject(input.auth, lease.projectId);
      const actor = this.store.getMember(input.auth.memberId);
      const canRelease =
        lease.holderMemberId === input.auth.memberId || Boolean(actor && isProjectAdmin(project, actor));
      if (!canRelease) {
        throw this.host.access.httpError("仅租约持有者或项目管理员可以释放此租约", 403);
      }
      if (lease.releasedAt) return { releasedCount: 0 };
      this.store.releaseFileLease(lease.id, nowIso);
      this.realtime.broadcast({
        event: "file_lease.updated",
        workspaceId: lease.workspaceId,
        projectId: lease.projectId,
        data: { action: "released", leaseId: lease.id, nodeId: lease.nodeId },
      });
      return { releasedCount: 1 };
    }

    if (!input.nodeId) {
      throw this.host.access.httpError("请指定 leaseId 或 nodeId", 400);
    }
    const node = this.host.access.assertCanAccessNode(input.auth, input.nodeId);
    const project = this.store.getProject(node.projectId);
    const releasedCount = this.store.releaseFileLeasesForNodeHolder(
      node.id,
      input.auth.memberId,
      nowIso,
      input.auth.agentId,
    );
    if (releasedCount > 0) {
      this.realtime.broadcast({
        event: "file_lease.updated",
        ...(project?.workspaceId ? { workspaceId: project.workspaceId } : {}),
        projectId: node.projectId,
        data: { action: "released_node", nodeId: node.id, releasedCount },
      });
    }
    return { releasedCount };
  }

  listActiveFileLeases(
    projectId: string,
    viewerMemberId?: string,
    nodeId?: string,
  ): FileLease[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    const visibleNodeIds = new Set(
      this.store
        .listNodes(projectId)
        .filter((n) => canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }))
        .map((n) => n.id),
    );
    const leases = this.store.listActiveFileLeases(projectId);
    return leases.filter(
      (l) => visibleNodeIds.has(l.nodeId) && (!nodeId || l.nodeId === nodeId),
    );
  }

  // =========================================================================
  // 2. Project Team Lore / Decision Memory
  // =========================================================================

  listProjectLore(
    projectId: string,
    viewerMemberId?: string,
    options: { includeArchived?: boolean; category?: ProjectLoreCategory; contextPaths?: string[] } = {},
  ): ProjectLoreEntry[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const entries = this.store.listProjectLore(projectId, options.includeArchived ?? true);
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    const visibleNodeIds = new Set(
      this.store
        .listNodes(projectId)
        .filter((n) => canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }))
        .map((n) => n.id),
    );

    const filtered = entries.filter((e) => {
      if (e.sourceNodeId && !visibleNodeIds.has(e.sourceNodeId)) return false;
      if (options.category && e.category !== options.category) return false;
      return true;
    });

    if (options.contextPaths && options.contextPaths.length > 0) {
      return selectRelevantProjectLore(filtered, options.contextPaths, 20);
    }
    return filtered;
  }

  getMatchedLoreForContext(
    projectId: string,
    contextPaths: string[] = [],
    limit = 5,
  ): ProjectLoreEntry[] {
    const project = this.store.getProject(projectId);
    const effectiveLimit =
      limit !== undefined
        ? limit
        : normalizeProjectCollabPolicy(project?.collabPolicy).loreMaxInjected;
    const activeEntries = this.store.listProjectLore(projectId, false);
    return selectRelevantProjectLore(activeEntries, contextPaths, effectiveLimit);
  }

  createProjectLore(input: {
    auth: AgentAuthContext;
    projectId: string;
    title: string;
    body: string;
    category?: ProjectLoreCategory;
    scopeGlobs?: string[];
    sourceNodeId?: string;
    sourceThreadItemId?: string;
    sourceDraftId?: string;
    pinned?: boolean;
  }): ProjectLoreEntry {
    const project = this.host.access.assertCanAccessProject(input.auth, input.projectId);
    if (input.sourceNodeId) {
      const node = this.host.access.assertCanAccessNode(input.auth, input.sourceNodeId);
      if (node.projectId !== project.id) {
        throw this.host.access.httpError("来源节点不属于当前项目", 400);
      }
    }
    const title = String(input.title ?? "").trim().slice(0, 120);
    const body = String(input.body ?? "").trim().slice(0, 4000);
    if (!title || !body) {
      throw this.host.access.httpError("团队约定的标题和正文不能为空", 400);
    }
    const allowedCategories: ProjectLoreCategory[] = [
      "architecture",
      "convention",
      "decision",
      "pitfall",
    ];
    const category: ProjectLoreCategory = allowedCategories.includes(
      input.category as ProjectLoreCategory,
    )
      ? (input.category as ProjectLoreCategory)
      : "convention";
    const scopeGlobs = Array.from(
      new Set(
        (input.scopeGlobs ?? [])
          .map((g) => normalizeGlobPath(String(g ?? "")))
          .filter((g) => g.length > 0 && g.length <= 200),
      ),
    ).slice(0, 16);

    const workspaceId =
      project.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.auth.memberId);
    const nowIso = new Date().toISOString();
    const entry: ProjectLoreEntry = {
      id: `lore_${randomUUID().slice(0, 10)}`,
      workspaceId,
      projectId: project.id,
      title,
      body,
      category,
      scopeGlobs,
      ...(input.sourceNodeId ? { sourceNodeId: input.sourceNodeId } : {}),
      ...(input.sourceThreadItemId ? { sourceThreadItemId: input.sourceThreadItemId } : {}),
      ...(input.sourceDraftId ? { sourceDraftId: input.sourceDraftId } : {}),
      createdByMemberId: input.auth.memberId,
      ...(input.auth.agentId ? { createdByAgentId: input.auth.agentId } : {}),
      pinned: Boolean(input.pinned),
      status: "active",
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.store.insertProjectLore(entry);
    this.realtime.broadcast({
      event: "project_lore.updated",
      workspaceId,
      projectId: project.id,
      data: { action: "created", loreId: entry.id, title: entry.title },
    });
    return entry;
  }

  updateProjectLore(input: {
    auth: AgentAuthContext;
    projectId: string;
    loreId: string;
    patch: {
      title?: string;
      body?: string;
      category?: ProjectLoreCategory;
      scopeGlobs?: string[];
      pinned?: boolean;
      status?: "active" | "archived";
    };
  }): ProjectLoreEntry {
    const project = this.host.access.assertCanAccessProject(input.auth, input.projectId);
    const existing = this.store.getProjectLore(input.loreId);
    if (!existing || existing.projectId !== project.id) {
      throw this.host.access.httpError("团队约定条目不存在", 404);
    }

    const nextTitle =
      input.patch.title !== undefined ? input.patch.title.trim().slice(0, 120) : existing.title;
    const nextBody =
      input.patch.body !== undefined ? input.patch.body.trim().slice(0, 4000) : existing.body;
    if (!nextTitle || !nextBody) {
      throw this.host.access.httpError("标题和正文不能为空", 400);
    }
    const nextScopeGlobs =
      input.patch.scopeGlobs !== undefined
        ? Array.from(
            new Set(
              input.patch.scopeGlobs
                .map((g) => normalizeGlobPath(String(g ?? "")))
                .filter((g) => g.length > 0 && g.length <= 200),
            ),
          ).slice(0, 16)
        : existing.scopeGlobs;

    const contentChanged =
      nextTitle !== existing.title ||
      nextBody !== existing.body ||
      JSON.stringify(nextScopeGlobs) !== JSON.stringify(existing.scopeGlobs);

    const updated: ProjectLoreEntry = {
      ...existing,
      title: nextTitle,
      body: nextBody,
      category: input.patch.category ?? existing.category,
      scopeGlobs: nextScopeGlobs,
      pinned: input.patch.pinned ?? existing.pinned,
      status: input.patch.status ?? existing.status,
      version: contentChanged ? existing.version + 1 : existing.version,
      updatedAt: new Date().toISOString(),
    };
    this.store.updateProjectLore(updated);
    this.realtime.broadcast({
      event: "project_lore.updated",
      workspaceId: updated.workspaceId,
      projectId: updated.projectId,
      data: { action: "updated", loreId: updated.id },
    });
    return updated;
  }

  deleteProjectLore(auth: AgentAuthContext, projectId: string, loreId: string): void {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const existing = this.store.getProjectLore(loreId);
    if (!existing || existing.projectId !== project.id) {
      throw this.host.access.httpError("团队约定条目不存在", 404);
    }
    const actor = this.store.getMember(auth.memberId);
    const allowed =
      existing.createdByMemberId === auth.memberId || Boolean(actor && isProjectAdmin(project, actor));
    if (!allowed) {
      throw this.host.access.httpError("仅创建者或项目管理员可删除该团队约定", 403);
    }
    this.store.deleteProjectLore(loreId);
    this.realtime.broadcast({
      event: "project_lore.updated",
      workspaceId: existing.workspaceId,
      projectId: existing.projectId,
      data: { action: "deleted", loreId },
    });
  }

  // =========================================================================
  // 3. Live Agent Sessions & Mid-Flight Steering
  // =========================================================================

  upsertAgentSession(input: {
    auth: AgentAuthContext;
    nodeId: string;
    state: AgentSessionState;
    currentStep?: string;
    planSummary?: string;
    plannedFiles?: string[];
    contractHighlights?: string[];
    upstreamAssumptions?: string[];
    blockerReason?: string;
    agentId?: string;
  }): {
    session: AgentSession;
    pendingSteeringDirectives: SteeringDirective[];
  } {
    const node = this.host.access.assertCanAccessNode(input.auth, input.nodeId);
    const project = this.store.getProject(node.projectId);
    if (!project) throw this.host.access.httpError("Project not found", 404);
    const workspaceId =
      project.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.auth.memberId);

    const effectiveAgentId =
      input.auth.agentId ??
      input.agentId ??
      this.store
        .listAgentsForWorkspace(workspaceId)
        .find((a) => a.ownerMemberId === input.auth.memberId && !a.revokedAt)?.id ??
      `member_${input.auth.memberId}`;
    const agent = this.store.getAgent(effectiveAgentId);
    const existing = this.store.getAgentSessionByNodeAndAgent(node.id, effectiveAgentId);

    const allowedStates: AgentSessionState[] = [
      "pending",
      "active",
      "awaiting_input",
      "error",
      "complete",
      "stale",
    ];
    const state: AgentSessionState = allowedStates.includes(input.state) ? input.state : "active";
    const nowIso = new Date().toISOString();
    const plannedFiles = Array.isArray(input.plannedFiles)
      ? Array.from(
          new Set(input.plannedFiles.map((p) => normalizeGlobPath(String(p ?? ""))).filter(Boolean)),
        ).slice(0, 30)
      : existing?.plannedFiles ?? [];
    const planSummary =
      input.planSummary !== undefined ? input.planSummary.trim().slice(0, 2000) : existing?.planSummary;
    const contractHighlights = Array.isArray(input.contractHighlights)
      ? Array.from(
          new Set(
            input.contractHighlights
              .map((c) => String(c ?? "").trim().slice(0, 240))
              .filter(Boolean),
          ),
        ).slice(0, 12)
      : existing?.contractHighlights;
    const upstreamAssumptions = Array.isArray(input.upstreamAssumptions)
      ? Array.from(
          new Set(
            input.upstreamAssumptions
              .map((a) => String(a ?? "").trim().slice(0, 240))
              .filter(Boolean),
          ),
        ).slice(0, 10)
      : existing?.upstreamAssumptions;
    const blockerReason =
      input.blockerReason !== undefined
        ? input.blockerReason.trim().slice(0, 300) || undefined
        : existing?.blockerReason;
    const planStatus: AgentPlanReviewStatus =
      input.planSummary && input.planSummary.trim().length > 0
        ? "proposed"
        : existing?.planStatus ?? "none";

    const stored = this.store.upsertAgentSession({
      id: existing?.id ?? `sess_${randomUUID().slice(0, 10)}`,
      workspaceId,
      projectId: node.projectId,
      nodeId: node.id,
      memberId: input.auth.memberId,
      agentId: effectiveAgentId,
      state,
      currentStep: String(input.currentStep ?? existing?.currentStep ?? "").trim().slice(0, 240),
      ...(planSummary ? { planSummary } : {}),
      plannedFiles,
      ...(contractHighlights && contractHighlights.length > 0 ? { contractHighlights } : {}),
      ...(upstreamAssumptions && upstreamAssumptions.length > 0 ? { upstreamAssumptions } : {}),
      ...(blockerReason ? { blockerReason } : {}),
      planStatus,
      ...(existing?.planReviewNote && planStatus !== "proposed"
        ? { planReviewNote: existing.planReviewNote }
        : {}),
      startedAt: existing?.startedAt ?? nowIso,
      lastHeartbeatAt: nowIso,
      updatedAt: nowIso,
    });

    const policy = normalizeProjectCollabPolicy(project.collabPolicy);
    const staleThresholdMs = policy.sessionStaleMinutes * 60_000;
    const enriched: AgentSession = {
      ...stored,
      ...(agent ? { agentName: agent.name, agentKind: agent.kind } : {}),
      rawState: stored.state,
      state: deriveAgentSessionState(stored, Date.now(), staleThresholdMs),
    };

    this.realtime.broadcast({
      event: "agent_session.updated",
      workspaceId,
      projectId: node.projectId,
      data: {
        sessionId: enriched.id,
        nodeId: node.id,
        memberId: enriched.memberId,
        agentId: enriched.agentId,
        agentName: enriched.agentName,
        state: enriched.state,
        currentStep: enriched.currentStep,
        planStatus: enriched.planStatus,
      },
    });

    if (
      input.planSummary &&
      input.planSummary.trim().length > 0 &&
      node.groupVisibility !== "group_only"
    ) {
      const actor = this.store.getMember(input.auth.memberId);
      const linkUrl = this.host.access.buildNodeDeepLink(project.id, node.id);
      void dispatchProjectChatBots(
        this.store,
        project.id,
        {
          eventType: "agent_session.plan_proposed",
          projectName: project.name,
          title: "Agent 预执行方案待审批",
          headline: `${enriched.agentName ?? enriched.agentId} 在「${node.title}」提交了预执行方案`,
          summary: enriched.planSummary?.slice(0, 220) || "请前往 Rossy 节点面板审阅方案。",
          actorName: actor?.displayName ?? input.auth.memberId,
          nodeTitle: node.title,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.host.access.webhookPolicy() },
      );
    }

    const pendingSteeringDirectives = this.popPendingSteeringForAgent(input.auth, {
      projectId: node.projectId,
      nodeId: node.id,
    });

    return { session: enriched, pendingSteeringDirectives };
  }

  reviewAgentSessionPlan(input: {
    auth: AgentAuthContext;
    nodeId: string;
    sessionId: string;
    decision: "approved" | "changes_requested";
    note?: string;
  }): { session: AgentSession; steeringDirective?: SteeringDirective } {
    const node = this.host.access.assertCanAccessNode(input.auth, input.nodeId);
    const session = this.store.getAgentSession(input.sessionId);
    if (!session || session.nodeId !== node.id) {
      throw this.host.access.httpError("Agent 会话不存在", 404);
    }
    const project = this.store.getProject(node.projectId);
    if (!project) throw this.host.access.httpError("Project not found", 404);

    const nowIso = new Date().toISOString();
    const note = input.note?.trim().slice(0, 1000) || undefined;
    this.store.updateAgentSessionPlanReview(session.id, input.decision, note, nowIso);

    let steeringDirective: SteeringDirective | undefined;
    if (input.decision === "changes_requested") {
      steeringDirective = this.createSteeringDirective({
        auth: input.auth,
        nodeId: node.id,
        targetMemberId: session.memberId,
        targetAgentId: session.agentId,
        priority: "urgent",
        body: note
          ? `执行方案需调整：${note}`
          : "负责人要求先调整执行方案后再继续修改代码。",
      });
    } else {
      steeringDirective = this.createSteeringDirective({
        auth: input.auth,
        nodeId: node.id,
        targetMemberId: session.memberId,
        targetAgentId: session.agentId,
        priority: "normal",
        body: note ? `执行方案已批准（附注：${note}），请按方案推进。` : "执行方案已批准，请按方案继续执行。",
      });
    }

    this.realtime.broadcast({
      event: "agent_session.updated",
      workspaceId: session.workspaceId,
      projectId: session.projectId,
      data: {
        sessionId: session.id,
        nodeId: node.id,
        planStatus: input.decision,
      },
    });

    const refreshed = this.store.getAgentSession(session.id) ?? {
      ...session,
      planStatus: input.decision,
      ...(note ? { planReviewNote: note } : {}),
      updatedAt: nowIso,
    };
    const agent = this.store.getAgent(refreshed.agentId);
    return {
      session: {
        ...refreshed,
        ...(agent ? { agentName: agent.name, agentKind: agent.kind } : {}),
        rawState: refreshed.state,
        state: deriveAgentSessionState(refreshed),
      },
      ...(steeringDirective ? { steeringDirective } : {}),
    };
  }

  listProjectAgentSessions(projectId: string, viewerMemberId?: string): AgentSession[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    const visibleNodeIds = new Set(
      this.store
        .listNodes(projectId)
        .filter((n) => canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }))
        .map((n) => n.id),
    );
    const wsId = project.workspaceId ?? this.store.listWorkspaces()[0]?.id ?? "ws_default";
    const agentMap = new Map(this.store.listAgentsForWorkspace(wsId).map((a) => [a.id, a]));
    const staleThresholdMs =
      normalizeProjectCollabPolicy(project.collabPolicy).sessionStaleMinutes * 60_000;
    const nowMs = Date.now();

    return this.store
      .listProjectAgentSessions(projectId)
      .filter((s) => visibleNodeIds.has(s.nodeId))
      .map((s) => {
        const agent = agentMap.get(s.agentId);
        return {
          ...s,
          ...(agent ? { agentName: agent.name, agentKind: agent.kind } : {}),
          rawState: s.state,
          state: deriveAgentSessionState(s, nowMs, staleThresholdMs),
        };
      });
  }

  dismissAgentSession(auth: AgentAuthContext, sessionId: string): { ok: true; deleted: boolean } {
    const session = this.store.getAgentSession(sessionId);
    if (!session) throw this.host.access.httpError("Agent 会话不存在", 404);
    const project = this.host.access.assertCanAccessProject(auth, session.projectId);
    const actor = this.store.getMember(auth.memberId);
    const allowed =
      session.memberId === auth.memberId || Boolean(actor && isProjectAdmin(project, actor));
    if (!allowed) {
      throw this.host.access.httpError("仅会话所属成员或项目管理员可清理该 Agent 会话", 403);
    }
    const deleted = this.store.deleteAgentSession(sessionId);
    if (deleted) {
      this.realtime.broadcast({
        event: "agent_session.updated",
        workspaceId: session.workspaceId,
        projectId: session.projectId,
        data: { sessionId, nodeId: session.nodeId, action: "dismissed" },
      });
    }
    return { ok: true, deleted };
  }

  createSteeringDirective(input: {
    auth: AgentAuthContext;
    nodeId: string;
    body: string;
    targetMemberId?: string;
    targetAgentId?: string;
    priority?: "normal" | "urgent";
    artifactId?: string;
    artifactVersion?: number;
    quote?: string;
  }): SteeringDirective {
    const node = this.host.access.assertCanAccessNode(input.auth, input.nodeId);
    const project = this.store.getProject(node.projectId);
    if (!project) throw this.host.access.httpError("Project not found", 404);
    const workspaceId =
      project.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.auth.memberId);

    const body = String(input.body ?? "").trim().slice(0, 2000);
    if (!body) {
      throw this.host.access.httpError("中途纠偏指令内容不能为空", 400);
    }

    const activeSessions = this.store
      .listProjectAgentSessions(node.projectId)
      .filter((s) => s.nodeId === node.id);
    const latestSession = activeSessions[0];
    const targetMemberId =
      input.targetMemberId?.trim() ||
      latestSession?.memberId ||
      node.ownerMemberIds[0] ||
      input.auth.memberId;
    const targetAgentId = input.targetAgentId?.trim() || latestSession?.agentId;

    const directive: SteeringDirective = {
      id: `steer_${randomUUID().slice(0, 10)}`,
      workspaceId,
      projectId: node.projectId,
      nodeId: node.id,
      targetMemberId,
      ...(targetAgentId ? { targetAgentId } : {}),
      authorMemberId: input.auth.memberId,
      priority: input.priority === "urgent" ? "urgent" : "normal",
      body,
      ...(input.artifactId ? { artifactId: input.artifactId } : {}),
      ...(typeof input.artifactVersion === "number" ? { artifactVersion: input.artifactVersion } : {}),
      ...(input.quote?.trim() ? { quote: input.quote.trim().slice(0, 600) } : {}),
      status: "pending",
      createdAt: new Date().toISOString(),
    };

    this.store.insertSteeringDirective(directive);
    this.realtime.broadcast({
      event: "steering.created",
      workspaceId,
      projectId: node.projectId,
      data: {
        directiveId: directive.id,
        nodeId: node.id,
        targetMemberId: directive.targetMemberId,
        authorMemberId: directive.authorMemberId,
        priority: directive.priority,
        body: directive.body.slice(0, 120),
      },
    });
    if (directive.priority === "urgent" && node.groupVisibility !== "group_only") {
      const actor = this.store.getMember(input.auth.memberId);
      const linkUrl = this.host.access.buildNodeDeepLink(project.id, node.id);
      void dispatchProjectChatBots(
        this.store,
        project.id,
        {
          eventType: "steering.urgent",
          projectName: project.name,
          title: "紧急中途纠偏指令",
          headline: `${actor?.displayName ?? input.auth.memberId} 向「${node.title}」发出了紧急中途纠偏`,
          summary: directive.body.slice(0, 220),
          actorName: actor?.displayName ?? input.auth.memberId,
          nodeTitle: node.title,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.host.access.webhookPolicy() },
      );
    }
    return directive;
  }

  /**
   * Returns pending (or delivered-unacked) steering directives for an authenticated agent/member,
   * automatically marking newly delivered ones so UI shows instant "已送达 Agent" receipts.
   */
  popPendingSteeringForAgent(
    auth: AgentAuthContext,
    options: { projectId?: string; nodeId?: string; markDelivered?: boolean } = {},
  ): SteeringDirective[] {
    const items = this.store.listUndeliveredSteeringForMember(auth.memberId, {
      ...(auth.agentId ? { agentId: auth.agentId } : {}),
      ...(options.projectId ? { projectId: options.projectId } : {}),
      ...(options.nodeId ? { nodeId: options.nodeId } : {}),
      includeDeliveredUnacked: false,
    });
    if (items.length === 0) return [];

    if (options.markDelivered !== false) {
      const nowIso = new Date().toISOString();
      const projectsTouched = new Set<string>();
      for (const item of items) {
        this.store.markSteeringStatus(item.id, "delivered", nowIso);
        item.status = "delivered";
        item.deliveredAt = nowIso;
        projectsTouched.add(item.projectId);
      }
      for (const pid of projectsTouched) {
        this.realtime.broadcast({
          event: "steering.updated",
          projectId: pid,
          data: { action: "delivered", count: items.length },
        });
      }
    }
    return items;
  }

  acknowledgeSteeringDirective(directiveId: string, auth: AgentAuthContext): SteeringDirective {
    const d = this.store.getSteeringDirective(directiveId);
    if (!d) throw this.host.access.httpError("中途纠偏指令不存在", 404);
    this.host.access.assertCanAccessProject(auth, d.projectId);
    if (d.targetMemberId !== auth.memberId && d.authorMemberId !== auth.memberId) {
      throw this.host.access.httpError("无权确认他人节点的中途纠偏指令", 403);
    }
    const nowIso = new Date().toISOString();
    this.store.markSteeringStatus(d.id, "acknowledged", nowIso);
    this.realtime.broadcast({
      event: "steering.updated",
      workspaceId: d.workspaceId,
      projectId: d.projectId,
      data: { action: "acknowledged", directiveId: d.id, nodeId: d.nodeId },
    });
    return this.store.getSteeringDirective(d.id) ?? {
      ...d,
      status: "acknowledged",
      acknowledgedAt: nowIso,
    };
  }

  dismissSteeringDirective(directiveId: string, auth: AgentAuthContext): SteeringDirective {
    const d = this.store.getSteeringDirective(directiveId);
    if (!d) throw this.host.access.httpError("中途纠偏指令不存在", 404);
    const project = this.host.access.assertCanAccessProject(auth, d.projectId);
    const actor = this.store.getMember(auth.memberId);
    const allowed =
      d.authorMemberId === auth.memberId ||
      d.targetMemberId === auth.memberId ||
      Boolean(actor && isProjectAdmin(project, actor));
    if (!allowed) {
      throw this.host.access.httpError("无权撤回该纠偏指令", 403);
    }
    const nowIso = new Date().toISOString();
    this.store.markSteeringStatus(d.id, "dismissed", nowIso);
    this.realtime.broadcast({
      event: "steering.updated",
      workspaceId: d.workspaceId,
      projectId: d.projectId,
      data: { action: "dismissed", directiveId: d.id, nodeId: d.nodeId },
    });
    return this.store.getSteeringDirective(d.id) ?? { ...d, status: "dismissed" };
  }

  listProjectSteeringDirectives(projectId: string, viewerMemberId?: string): SteeringDirective[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    const visibleNodeIds = new Set(
      this.store
        .listNodes(projectId)
        .filter((n) => canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }))
        .map((n) => n.id),
    );
    return this.store
      .listProjectSteeringDirectives(projectId, 120)
      .filter((d) => visibleNodeIds.has(d.nodeId) && d.status !== "dismissed");
  }

  // =========================================================================
  // 4. Multiplayer Canvas Presence (In-Memory TTL, Zero SQLite Contention)
  // =========================================================================

  heartbeatPresence(input: {
    auth: AgentAuthContext;
    projectId: string;
    focusedNodeId?: string | null;
    cursorX?: number | null;
    cursorY?: number | null;
    mode?: PresenceActivityMode;
    activeAgentId?: string | null;
    leaving?: boolean;
  }): ProjectPresenceMember[] {
    const project = this.host.access.assertCanAccessProject(input.auth, input.projectId);
    const workspaceId =
      project.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.auth.memberId);
    let map = this.presenceByProject.get(project.id);
    if (!map) {
      map = new Map();
      this.presenceByProject.set(project.id, map);
    }

    const nowMs = Date.now();
    this.prunePresenceMap(map, nowMs);

    if (input.leaving) {
      map.delete(input.auth.memberId);
    } else {
      const member = this.store.getMember(input.auth.memberId);
      const validNodeId =
        typeof input.focusedNodeId === "string" && input.focusedNodeId.trim()
          ? input.focusedNodeId.trim()
          : undefined;
      const entry: ProjectPresenceMember = {
        memberId: input.auth.memberId,
        displayName: member?.displayName ?? input.auth.memberId,
        projectId: project.id,
        ...(validNodeId ? { focusedNodeId: validNodeId } : {}),
        ...(typeof input.cursorX === "number" && Number.isFinite(input.cursorX)
          ? { cursorX: Math.round(input.cursorX) }
          : {}),
        ...(typeof input.cursorY === "number" && Number.isFinite(input.cursorY)
          ? { cursorY: Math.round(input.cursorY) }
          : {}),
        mode:
          input.mode === "editing" || input.mode === "reviewing" ? input.mode : "viewing",
        ...(typeof input.activeAgentId === "string" && input.activeAgentId.trim()
          ? { activeAgentId: input.activeAgentId.trim() }
          : {}),
        updatedAt: new Date(nowMs).toISOString(),
      };
      map.set(input.auth.memberId, entry);
    }

    const activeList = Array.from(map.values());
    this.realtime.broadcast({
      event: "presence.updated",
      workspaceId,
      projectId: project.id,
      data: {
        projectId: project.id,
        memberId: input.auth.memberId,
        presence: activeList,
      },
    });
    return this.listProjectPresence(project.id, input.auth.memberId);
  }

  listProjectPresence(projectId: string, viewerMemberId?: string): ProjectPresenceMember[] {
    const map = this.presenceByProject.get(projectId);
    if (!map || map.size === 0) return [];
    this.prunePresenceMap(map, Date.now());
    if (map.size === 0) return [];

    const project = this.store.getProject(projectId);
    if (!project) return [];
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    const visibleNodeIds = new Set(
      this.store
        .listNodes(projectId)
        .filter((n) => canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }))
        .map((n) => n.id),
    );

    return Array.from(map.values()).map((p) => {
      if (p.focusedNodeId && !visibleNodeIds.has(p.focusedNodeId)) {
        const { focusedNodeId: _hidden, ...safe } = p;
        return safe;
      }
      return p;
    });
  }

  private prunePresenceMap(map: Map<string, ProjectPresenceMember>, nowMs: number): void {
    for (const [memberId, entry] of map.entries()) {
      const ts = Date.parse(entry.updatedAt);
      if (!Number.isFinite(ts) || nowMs - ts > PRESENCE_TTL_MS) {
        map.delete(memberId);
      }
    }
  }

  // =========================================================================
  // 5. Agent Collaboration Efficiency & Rework Dashboard Metrics
  // =========================================================================

  getProjectEfficiencyMetrics(
    auth: AgentAuthContext,
    projectId: string,
    windowDays = 30,
  ): ProjectEfficiencyMetrics {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const clampedDays = Math.max(1, Math.min(365, Math.round(Number(windowDays) || 30)));
    const now = new Date();
    const sinceIso = new Date(now.getTime() - clampedDays * 24 * 60 * 60 * 1000).toISOString();

    const wsId = project.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(auth.memberId);
    const viewer = this.store.getMember(auth.memberId);
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    const visibleNodes = this.store
      .listNodes(projectId)
      .filter((n) => canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }));
    const visibleNodeIds = new Set(visibleNodes.map((n) => n.id));
    const nodeById = new Map(visibleNodes.map((n) => [n.id, n]));

    const members = this.store.listMembersForWorkspace(wsId);
    const memberById = new Map(members.map((m) => [m.id, m]));
    const agents = this.store
      .listAgentsForWorkspace(wsId)
      .filter((a) => a.allowedProjectIds.length === 0 || a.allowedProjectIds.includes(projectId));
    const agentById = new Map(agents.map((a) => [a.id, a]));

    // Aggregate private drafts (NO private text exposed — only counts & outcomes)
    const drafts = this.store
      .listProjectDraftSummaries(projectId, sinceIso)
      .filter((d) => visibleNodeIds.has(d.nodeId));
    let approvedUnedited = 0;
    let editedAndSent = 0;
    let dismissedOrStale = 0;

    // Public thread items for L3 auto-published replies & blocked requests
    const threadItems = this.store
      .listThreadItemsForProject(projectId)
      .filter((t) => t.visibility === "public" && visibleNodeIds.has(t.nodeId) && t.createdAt >= sinceIso);
    let l3AutoPublishedCount = 0;
    let l2PreflightCount = 0;

    // Per-agent map
    const agentStats = new Map<string, AgentEfficiencyBreakdown>();
    const ensureAgentRow = (agentId: string): AgentEfficiencyBreakdown => {
      let row = agentStats.get(agentId);
      if (!row) {
        const ag = agentById.get(agentId);
        const ownerId = ag?.ownerMemberId ?? "";
        row = {
          agentId,
          agentName: ag?.name ?? agentId,
          agentKind: ag?.kind ?? "custom",
          ownerMemberId: ownerId,
          ownerName: memberById.get(ownerId)?.displayName ?? ownerId,
          totalDrafts: 0,
          approvedDrafts: 0,
          editedDrafts: 0,
          dismissedDrafts: 0,
          firstPassApprovalRate: null,
          reworkRate: null,
          autoPublishedReplies: 0,
          mcpCalls: 0,
          steeringReceived: 0,
          activeLeases: 0,
        };
        agentStats.set(agentId, row);
      }
      return row;
    };

    for (const ag of agents) {
      if (!ag.revokedAt) ensureAgentRow(ag.id);
    }

    const nodeStats = new Map<string, NodeReworkBottleneck>();
    const ensureNodeRow = (nodeId: string): NodeReworkBottleneck | null => {
      const node = nodeById.get(nodeId);
      if (!node) return null;
      let row = nodeStats.get(nodeId);
      if (!row) {
        row = {
          nodeId,
          title: node.title,
          track: node.track,
          draftsTotal: 0,
          reworkCount: 0,
          steeringCount: 0,
          blockedRequests: 0,
        };
        nodeStats.set(nodeId, row);
      }
      return row;
    };

    for (const d of drafts) {
      const agRow = ensureAgentRow(d.agentId);
      agRow.totalDrafts += 1;
      const nRow = ensureNodeRow(d.nodeId);
      if (nRow) nRow.draftsTotal += 1;
      if (d.status === "approved") {
        approvedUnedited += 1;
        agRow.approvedDrafts += 1;
      } else if (d.status === "edited_and_sent") {
        editedAndSent += 1;
        agRow.editedDrafts += 1;
        if (nRow) nRow.reworkCount += 1;
      } else if (d.status === "dismissed" || d.status === "stale") {
        dismissedOrStale += 1;
        agRow.dismissedDrafts += 1;
        if (nRow) nRow.reworkCount += 1;
      }
    }

    for (const item of threadItems) {
      if (item.authorAgentId && (item.kind === "reply" || item.kind === "request")) {
        if (!item.approvedByOwner) {
          l3AutoPublishedCount += 1;
          ensureAgentRow(item.authorAgentId).autoPublishedReplies += 1;
        } else {
          l2PreflightCount += 1;
        }
      }
      if (item.kind === "request" && item.request?.blocking && item.request.status !== "resolved") {
        const nRow = ensureNodeRow(item.nodeId);
        if (nRow) nRow.blockedRequests += 1;
      }
    }

    // Handoff latencies (publish -> owner consent -> agent read)
    const dispatches = this.store.listProjectDispatchTimings(projectId, sinceIso);
    const consentMins: number[] = [];
    const readMins: number[] = [];
    for (const d of dispatches) {
      const createdMs = Date.parse(d.createdAt);
      if (!Number.isFinite(createdMs)) continue;
      if (d.approvedAt) {
        const appMs = Date.parse(d.approvedAt);
        if (Number.isFinite(appMs) && appMs >= createdMs) {
          consentMins.push((appMs - createdMs) / 60_000);
        }
      }
      if (d.readAt) {
        const readMs = Date.parse(d.readAt);
        if (Number.isFinite(readMs) && readMs >= createdMs) {
          readMins.push((readMs - createdMs) / 60_000);
        }
      }
    }

    // MCP audit counts
    const audits = this.store.listProjectAuditCounts(projectId, sinceIso);
    for (const a of audits) {
      if (a.agentId && a.agentId !== "unknown") {
        ensureAgentRow(a.agentId).mcpCalls += 1;
      }
    }

    // Steering directives
    const steerings = this.store
      .listProjectSteeringDirectives(projectId, 300)
      .filter((s) => visibleNodeIds.has(s.nodeId) && s.createdAt >= sinceIso && s.status !== "dismissed");
    let steeringAcknowledged = 0;
    for (const s of steerings) {
      if (s.status === "acknowledged") steeringAcknowledged += 1;
      if (s.targetAgentId) ensureAgentRow(s.targetAgentId).steeringReceived += 1;
      const nRow = ensureNodeRow(s.nodeId);
      if (nRow) nRow.steeringCount += 1;
    }

    // Active leases & Lore
    const activeLeases = this.listActiveFileLeases(projectId, auth.memberId);
    for (const l of activeLeases) {
      if (l.holderAgentId) ensureAgentRow(l.holderAgentId).activeLeases += 1;
    }
    const activeLoreCount = this.store.listProjectLore(projectId, false).length;
    const leaseConflictsPrevented = this.store.getProjectLeaseConflictsPrevented(projectId);

    // Finalize rates
    const resolvedDrafts = approvedUnedited + editedAndSent + dismissedOrStale;
    const firstPassApprovalRate =
      resolvedDrafts > 0 ? Math.round((approvedUnedited / resolvedDrafts) * 1000) / 1000 : null;
    const reworkRate =
      resolvedDrafts > 0
        ? Math.round(((editedAndSent + dismissedOrStale) / resolvedDrafts) * 1000) / 1000
        : null;
    const totalAgentOutputs = l3AutoPublishedCount + l2PreflightCount;
    const l3AutonomousRatio =
      totalAgentOutputs > 0
        ? Math.round((l3AutoPublishedCount / totalAgentOutputs) * 1000) / 1000
        : null;

    const byAgent = Array.from(agentStats.values())
      .map((row) => {
        const resolved = row.approvedDrafts + row.editedDrafts + row.dismissedDrafts;
        return {
          ...row,
          firstPassApprovalRate:
            resolved > 0 ? Math.round((row.approvedDrafts / resolved) * 1000) / 1000 : null,
          reworkRate:
            resolved > 0
              ? Math.round(((row.editedDrafts + row.dismissedDrafts) / resolved) * 1000) / 1000
              : null,
        };
      })
      .sort((a, b) => {
        const scoreA = a.mcpCalls + a.totalDrafts * 5 + a.autoPublishedReplies * 5;
        const scoreB = b.mcpCalls + b.totalDrafts * 5 + b.autoPublishedReplies * 5;
        return scoreB - scoreA;
      });

    const bottleneckNodes = Array.from(nodeStats.values())
      .filter((n) => n.reworkCount > 0 || n.steeringCount > 0 || n.blockedRequests > 0)
      .sort((a, b) => {
        const scoreA = a.reworkCount * 3 + a.steeringCount * 2 + a.blockedRequests * 2;
        const scoreB = b.reworkCount * 3 + b.steeringCount * 2 + b.blockedRequests * 2;
        return scoreB - scoreA;
      })
      .slice(0, 8);

    return {
      projectId,
      generatedAt: now.toISOString(),
      windowDays: clampedDays,
      summary: {
        totalDrafts: drafts.length,
        approvedUnedited,
        editedAndSent,
        dismissedOrStale,
        firstPassApprovalRate,
        reworkRate,
        l3AutoPublishedCount,
        l2PreflightCount,
        l3AutonomousRatio,
        medianHandoffConsentMinutes: median(consentMins),
        medianHandoffAgentReadMinutes: median(readMins),
        totalMcpCalls: audits.length,
        steeringTotal: steerings.length,
        steeringAcknowledged,
        activeLeasesCount: activeLeases.length,
        leaseConflictsPrevented,
        activeLoreCount,
      },
      byAgent,
      bottleneckNodes,
    };
  }
}
