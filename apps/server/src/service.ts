import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  DEFAULT_AGENT_SCOPES,
  agentHasScope,
  aggregateOwnershipVotes,
  canArchivePeerGroup,
  canEditPeerGroup,
  canViewNode,
  canViewProject,
  deriveNodeStatus,
  detectWorktreeConflicts,
  evaluateActionGate,
  evaluateAgentAccess,
  findSimilarNodes,
  getAllParentIds,
  inferPriorityFromText,
  isProjectAdmin,
  isWorkspaceAdmin,
  recommendMembersForNode,
  requiredScopeForMcpResource,
  requiredScopeForMcpTool,
  validateSubNodeCreation,
  wouldCreateDependencyCycle,
  wouldCreateParentCycle,
  type AgentExecutionMode,
  type AgentExecutionRun,
  type AgentExecutionStatus,
  type AgentKind,
  type AgentScope,
  type ArtifactProvider,
  type ArtifactRef,
  type AuthenticatedUser,
  type AutonomyLevel,
  type DerivedNodeState,
  type FileConflictAdvisory,
  type GitHubPrInfo,
  type GroupColor,
  type InferredNodeStatus,
  type McpAuditLogEntry,
  type McpAuditStatus,
  type Member,
  type MemberAssignRecommendation,
  type NodeGroupVisibility,
  type OwnershipVerdict,
  type OwnershipVote,
  type PriorityLevel,
  type PrivateDraft,
  type Project,
  type ProjectGroup,
  type ProjectTrack,
  type ProposedDownstreamRequest,
  type RiskFlag,
  type SimilarItemMatch,
  type ThreadItem,
  type UnifiedElicitation,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceRole,
  type WorktreeSnapshot,
} from "../../../packages/protocol/src/index.ts";
import {
  ROSSY_MCP_PROMPTS,
  ROSSY_MCP_RESOURCES,
  ROSSY_MCP_RESOURCE_TEMPLATES,
  ROSSY_MCP_TOOLS,
} from "../../../packages/mcp-server/src/tools.ts";
import {
  generateInviteCode,
  generateUserSessionToken,
  hashPassword,
  hashSessionToken,
  normalizeEmail,
  verifyPassword,
} from "./auth.ts";
import { DEMO_DEFAULT_PASSWORD } from "./seed.ts";
import type { RealtimeHub } from "./realtime.ts";
import type {
  RossyStore,
  StoredAgentIdentity,
  StoredWorkNode,
  WebhookDeliveryLog,
} from "./store.ts";
import { dispatchAgentWebhooks, validateWebhookUrl, type WebhookUrlPolicy } from "./webhooks.ts";
import type { RealtimeMessage } from "./realtime.ts";

export interface EnrichedWorkNode extends StoredWorkNode {
  derivedState: DerivedNodeState;
}

export interface ProjectSnapshot {
  workspace?: Workspace;
  project: Project;
  members: Member[];
  groups: ProjectGroup[];
  agents: Array<Omit<StoredAgentIdentity, "token" | "webhookSecret">>;
  nodes: EnrichedWorkNode[];
  threadItems: ThreadItem[];
  elicitations: UnifiedElicitation[];
  /** Strictly scoped to viewerMemberId only (owner-private isolation). */
  ownerDrafts: PrivateDraft[];
  worktrees: WorktreeSnapshot[];
  conflicts: FileConflictAdvisory[];
  recentWebhooks: WebhookDeliveryLog[];
  recentAuditLogs: McpAuditLogEntry[];
  agentRuns: AgentExecutionRun[];
}

export interface AgentAuthContext {
  memberId: string;
  agentId?: string;
  sessionId?: string;
  principalKind?: "user_session" | "agent_token" | "demo_fallback";
}

export class RossyService {
  readonly store: RossyStore;
  readonly realtime: RealtimeHub;
  private readonly triageTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly sseTickets = new Map<
    string,
    { auth: AgentAuthContext; projectId?: string; expiresAt: number }
  >();
  readonly defaultTriageWindowMs: number;
  readonly authMode: "strict" | "demo";
  readonly bootstrapToken?: string;

  constructor(
    store: RossyStore,
    realtime: RealtimeHub,
    options: {
      triageWindowMs?: number;
      authMode?: "strict" | "demo";
      bootstrapToken?: string;
    } = {},
  ) {
    this.store = store;
    this.realtime = realtime;
    this.defaultTriageWindowMs = options.triageWindowMs ?? 4500;
    this.authMode =
      options.authMode ??
      (process.env.ROSSY_AUTH_MODE === "strict" ? "strict" : "demo");
    this.bootstrapToken = options.bootstrapToken ?? (process.env.ROSSY_BOOTSTRAP_TOKEN || undefined);
  }

  dispose(): void {
    for (const timer of this.triageTimers.values()) {
      clearTimeout(timer);
    }
    this.triageTimers.clear();
  }

  private sanitizeAgent(
    agent: StoredAgentIdentity,
  ): Omit<StoredAgentIdentity, "token" | "webhookSecret"> {
    const { token: _t, webhookSecret: _s, ...publicAgent } = agent;
    return publicAgent;
  }

  // ---- Central Access Control Helpers (S3 / S4 / S5 / S6 / S15) ----

  /**
   * Project / node visibility is enforced for real identities: always in strict mode, and for
   * logged-in user sessions in demo mode (same rule as the existing viewerMemberId handling).
   */
  shouldEnforceVisibility(auth: AgentAuthContext): boolean {
    return this.authMode === "strict" || auth.principalKind === "user_session";
  }

  private tokenAgent(auth: AgentAuthContext): StoredAgentIdentity | undefined {
    if (auth.principalKind !== "agent_token" || !auth.agentId) return undefined;
    return this.store.getAgent(auth.agentId);
  }

  /** Throws 404 / 403 unless `auth` may access the project. Returns the project. */
  assertCanAccessProject(auth: AgentAuthContext, projectId: string): Project {
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError(`Project not found: ${projectId}`, 404);
    const agent = this.tokenAgent(auth);
    if (
      agent &&
      agent.allowedProjectIds.length > 0 &&
      !agent.allowedProjectIds.includes(project.id)
    ) {
      throw this.httpError(
        `无权访问该项目：${agent.name} 仅授权访问 ${agent.allowedProjectIds.join("、")}`,
        403,
      );
    }
    if (this.shouldEnforceVisibility(auth)) {
      const member = this.store.getMember(auth.memberId);
      if (!member || !canViewProject(project, member)) {
        throw this.httpError("权限不足：你尚未被加入此项目", 403);
      }
    }
    return project;
  }

  /** Throws 404 / 403 unless `auth` may access the node (project membership + group_only). */
  assertCanAccessNode(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const project = this.assertCanAccessProject(auth, node.projectId);
    if (this.shouldEnforceVisibility(auth)) {
      const member = this.store.getMember(auth.memberId);
      const groups = this.store.listGroupsForProject(project.id, false);
      if (!canViewNode({ node, project, groups, ...(member ? { viewer: member } : {}) })) {
        throw this.httpError("权限不足：该节点仅对所属协作小组可见", 403);
      }
    }
    return node;
  }

  assertCanAccessRequest(auth: AgentAuthContext, requestId: string): StoredWorkNode {
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem) throw this.httpError(`Request not found: ${requestId}`, 404);
    return this.assertCanAccessNode(auth, reqItem.nodeId);
  }

  assertCanAccessElicitation(auth: AgentAuthContext, elicitationId: string): StoredWorkNode {
    const el = this.store.getElicitation(elicitationId);
    if (!el) throw this.httpError(`Elicitation not found: ${elicitationId}`, 404);
    return this.assertCanAccessNode(auth, el.nodeId);
  }

  /**
   * S15: the acting agent id. An agent token always acts as itself; a human may only name
   * one of their own agents (enforced for real identities).
   */
  resolveActingAgentId(auth: AgentAuthContext, bodyAgentId: unknown): string | undefined {
    if (auth.principalKind === "agent_token" && auth.agentId) return auth.agentId;
    const requested =
      typeof bodyAgentId === "string" && bodyAgentId.trim() ? bodyAgentId.trim() : undefined;
    if (!requested) return auth.agentId;
    // A human without a registered agent reports as the pseudo-agent `local_<memberId>`
    // (desktop client + server defaults). Allow only their own pseudo id.
    if (requested === `local_${auth.memberId}`) return requested;
    if (this.shouldEnforceVisibility(auth)) {
      const agent = this.store.getAgent(requested);
      if (!agent) throw this.httpError(`Agent not found: ${requested}`, 404);
      if (agent.ownerMemberId !== auth.memberId) {
        throw this.httpError("权限不足：只能以自己名下的 Agent 身份提交", 403);
      }
      if (agent.revokedAt) {
        throw this.httpError(`${agent.name} 的令牌已吊销`, 401);
      }
    }
    return requested;
  }

  /** S4: can an SSE subscriber (member / agent) receive this realtime message? */
  canReceiveRealtime(
    subscriber: { memberId?: string; agentId?: string; enforceVisibility: boolean },
    message: RealtimeMessage,
  ): boolean {
    const agent = subscriber.agentId ? this.store.getAgent(subscriber.agentId) : undefined;
    if (agent?.revokedAt) return false;
    if (!message.projectId) return true;
    const project = this.store.getProject(message.projectId);
    if (!project) return true;
    if (
      agent &&
      agent.allowedProjectIds.length > 0 &&
      !agent.allowedProjectIds.includes(project.id)
    ) {
      return false;
    }
    const member = subscriber.memberId ? this.store.getMember(subscriber.memberId) : undefined;
    if (subscriber.enforceVisibility && !member) return false;
    if (member && !canViewProject(project, member)) return false;
    const nodeId = typeof message.data.nodeId === "string" ? message.data.nodeId : undefined;
    if (nodeId) {
      const node = this.store.getNode(nodeId);
      if (node && node.groupVisibility === "group_only") {
        const groups = this.store.listGroupsForProject(project.id, false);
        if (!canViewNode({ node, project, groups, ...(member ? { viewer: member } : {}) })) {
          return false;
        }
      }
    }
    return true;
  }

  /** S5: outbound webhook URL policy (private hosts only allowed in demo or by explicit opt-in). */
  webhookPolicy(): WebhookUrlPolicy {
    const optIn = /^(1|true|yes)$/i.test(process.env.ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS ?? "");
    return { allowPrivateHosts: this.authMode !== "strict" || optIn };
  }

  /**
   * S5: agents that may receive a webhook for an event in `projectId` / `nodeId`:
   * webhook configured, not revoked, project allow-listed, and owner can see the project / node.
   */
  webhookRecipients(projectId: string, nodeId?: string): StoredAgentIdentity[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const node = nodeId ? this.store.getNode(nodeId) : undefined;
    const groups = this.store.listGroupsForProject(projectId, false);
    return this.store.listAgents().filter((agent) => {
      if (!agent.webhookUrl || agent.revokedAt) return false;
      // Webhook payloads carry request bodies: only agents with read scope may receive them.
      if (!agentHasScope(agent, "read")) return false;
      if (agent.allowedProjectIds.length > 0 && !agent.allowedProjectIds.includes(projectId)) {
        return false;
      }
      const owner = this.store.getMember(agent.ownerMemberId);
      if (!owner) return false;
      if (!canViewProject(project, owner)) return false;
      if (node && !canViewNode({ node, project, groups, viewer: owner })) return false;
      return true;
    });
  }

  /** S3: a revoked agent token is rejected everywhere (audited like MCP denials). */
  rejectRevokedAgent(agent: StoredAgentIdentity, target: string): never {
    this.recordMcpAudit({
      agentId: agent.id,
      agentName: agent.name,
      memberId: agent.ownerMemberId,
      method: target.startsWith("/api/v1/mcp/resources") ? "resources/read" : "tools/call",
      target,
      status: "denied_revoked",
      summary: `${agent.name} 的令牌已吊销，请重新签发`,
      durationMs: 0,
    });
    throw this.httpError(
      `Unauthorized: ${agent.name} 的令牌已吊销，请重新签发`,
      401,
    );
  }

  /** Default project for MCP calls that omit projectId (S8): first project this caller may access. */
  private defaultProjectIdFor(auth: AgentAuthContext): string | undefined {
    for (const p of this.store.listProjects()) {
      try {
        this.assertCanAccessProject(auth, p.id);
        return p.id;
      } catch {
        // not accessible -> try next
      }
    }
    return undefined;
  }

  // ---- Snapshot & Live State Inference ----

  getProjectSnapshot(projectId: string, viewerMemberId?: string): ProjectSnapshot {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new Error(`Project not found: ${projectId}`);
    }

    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    if (viewer && !canViewProject(project, viewer)) {
      const err = new Error("权限不足：你尚未被加入此项目") as Error & { statusCode?: number };
      err.statusCode = 403;
      throw err;
    }

    const workspace = project.workspaceId
      ? this.store.getWorkspace(project.workspaceId)
      : this.store.listWorkspaces()[0];
    const members = this.store.listMembers();
    const includeArchived = Boolean(viewer && isProjectAdmin(project, viewer));
    const groups = this.store.listGroupsForProject(projectId, includeArchived);
    const activeGroups = groups.filter((g) => !g.archivedAt);
    const isAdminViewer = Boolean(viewer && isProjectAdmin(project, viewer));
    // S21: only agents usable in this project; webhookUrl only visible to the agent's owner.
    const agents = this.store
      .listAgents()
      .filter((a) => a.allowedProjectIds.length === 0 || a.allowedProjectIds.includes(projectId))
      .map((a) => {
        const pub = this.sanitizeAgent(a);
        if (viewer && pub.ownerMemberId === viewer.id) return pub;
        const { webhookUrl: _w, ...rest } = pub;
        return rest;
      });
    const allRawNodes = this.store.listNodes(projectId);
    const rawNodes = allRawNodes.filter((n) =>
      canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }),
    );
    const visibleNodeIds = new Set(rawNodes.map((n) => n.id));
    const allPublicThreadItems = this.store
      .listThreadItemsForProject(projectId)
      .filter((t) => t.visibility === "public");
    const threadItems = allPublicThreadItems.filter((t) => visibleNodeIds.has(t.nodeId));
    const allElicitations = this.store.listElicitationsForProject(projectId);
    const elicitations = allElicitations.filter((e) => visibleNodeIds.has(e.nodeId));
    const allDraftsInternal = this.store.listAllDraftsForProjectInternal(projectId);
    const ownerDrafts = viewerMemberId
      ? this.store
          .listOwnerDrafts(projectId, viewerMemberId)
          .filter((d) => visibleNodeIds.has(d.nodeId))
      : [];
    const allWorktrees = this.store.listWorktreesForProject(projectId);
    const worktrees = allWorktrees.filter((w) => visibleNodeIds.has(w.nodeId));
    const conflicts = detectWorktreeConflicts(worktrees);
    // S21: deliveries / audit logs are scoped to this project; non-admin viewers only see
    // entries of their own agents.
    const ownAgentIds = viewer
      ? this.store
          .listAgents()
          .filter((a) => a.ownerMemberId === viewer.id)
          .map((a) => a.id)
      : [];
    const recentWebhooks = this.store.listRecentWebhookDeliveries(15, {
      projectId,
      ...(viewer && !isAdminViewer ? { agentIds: ownAgentIds } : {}),
    });
    const recentAuditLogs = this.store.listAuditLogs({
      limit: 40,
      projectId,
      ...(viewer && !isAdminViewer ? { memberId: viewer.id } : {}),
    });
    const agentRuns = this.store
      .listAgentRunsForProject(projectId, 60)
      .filter((r) => visibleNodeIds.has(r.nodeId));

    // Derive node statuses in topological order (fallback to iterative fixed-point for safety).
    // S23: derive over ALL nodes of the project (internally) so that a dependency the viewer
    // cannot see still contributes its real status; only visible nodes are returned.
    const derivedMap = new Map<string, DerivedNodeState>();
    const statusRecord: Record<string, InferredNodeStatus> = {};
    const nowIso = new Date().toISOString();

    for (let pass = 0; pass < Math.max(3, allRawNodes.length + 1); pass++) {
      let changed = false;
      for (const node of allRawNodes) {
        const nodeItems = allPublicThreadItems.filter((ti) => ti.nodeId === node.id);
        const childNodes = allRawNodes.filter((candidate) =>
          getAllParentIds(candidate).includes(node.id),
        );
        const childStates = childNodes
          .map((c) => {
            const st = derivedMap.get(c.id);
            return st
              ? {
                  id: c.id,
                  title: visibleNodeIds.has(c.id) ? c.title : "无权查看的子项",
                  status: st.status,
                  completionPercent: st.completionPercent,
                }
              : null;
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        const derived = deriveNodeStatus({
          node,
          dependencyStatuses: statusRecord,
          threadItems: nodeItems,
          elicitations: allElicitations,
          privateDrafts: allDraftsInternal,
          worktrees: allWorktrees,
          childStates,
          nowIso,
        });
        if (statusRecord[node.id] !== derived.status) {
          changed = true;
        }
        statusRecord[node.id] = derived.status;
        derivedMap.set(node.id, derived);
      }
      if (!changed) break;
    }

    const titleById = new Map(rawNodes.map((n) => [n.id, n.title]));
    const hiddenNodeIds = allRawNodes.filter((n) => !visibleNodeIds.has(n.id)).map((n) => n.id);
    const nodes: EnrichedWorkNode[] = rawNodes.map((n) => {
      const derived = derivedMap.get(n.id)!;
      const readableReasons = derived.reasons.map((r) => {
        let next = r;
        // Replace longer ids first so that an id which is a prefix of another is not mangled.
        const replacements: Array<[string, string]> = [
          ...Array.from(titleById.entries()).map(
            ([id, title]) => [id, title] as [string, string],
          ),
          // S23: never leak ids of nodes the viewer cannot see.
          ...hiddenNodeIds.map((id) => [id, "无权查看的节点"] as [string, string]),
        ].sort((a, b) => b[0].length - a[0].length);
        for (const [id, label] of replacements) {
          if (next.includes(id)) {
            next = next.replaceAll(id, label);
          }
        }
        return next;
      });
      return {
        ...n,
        derivedState: {
          ...derived,
          reasons: readableReasons,
          hasUnmetDependencies: derived.unmetDependencyIds.length > 0,
          // S23: never leak ids of hidden dependencies to viewers who cannot see them.
          unmetDependencyIds: derived.unmetDependencyIds.filter((id) => visibleNodeIds.has(id)),
        },
      };
    });

    return {
      ...(workspace ? { workspace } : {}),
      project,
      members,
      groups,
      agents,
      nodes,
      threadItems,
      elicitations,
      ownerDrafts,
      worktrees,
      conflicts,
      recentWebhooks,
      recentAuditLogs,
      agentRuns,
    };
  }

  // ---- Short-Lived Single-Use SSE Tickets (avoid long-lived session tokens in URLs) ----

  issueSseTicket(auth: AgentAuthContext, projectId?: string): { ticket: string; expiresInSeconds: number } {
    const now = Date.now();
    for (const [k, v] of this.sseTickets.entries()) {
      if (v.expiresAt <= now) this.sseTickets.delete(k);
    }
    const ticket = `rsy_sse_${randomUUID().replace(/-/g, "")}`;
    this.sseTickets.set(ticket, {
      auth,
      ...(projectId ? { projectId } : {}),
      expiresAt: now + 60_000,
    });
    return { ticket, expiresInSeconds: 60 };
  }

  consumeSseTicket(
    ticket: string,
    requestedProjectId?: string,
  ): AgentAuthContext | null {
    const entry = this.sseTickets.get(ticket);
    if (!entry) return null;
    this.sseTickets.delete(ticket);
    if (entry.expiresAt <= Date.now()) return null;
    if (entry.projectId && requestedProjectId && entry.projectId !== requestedProjectId) {
      return null;
    }
    return entry.auth;
  }

  // ---- Project / Node / Member / Agent Management ----

  createProject(input: {
    name: string;
    description?: string;
    defaultTrack?: ProjectTrack;
    repoUrls?: string[];
    creatorMemberId?: string;
    adminMemberIds?: string[];
    memberIds?: string[];
  }): Project {
    const workspace = this.store.listWorkspaces()[0];
    const admins = Array.from(
      new Set([
        ...(input.adminMemberIds ?? []),
        ...(input.creatorMemberId ? [input.creatorMemberId] : []),
      ]),
    );
    const project: Project = {
      id: `proj_${randomUUID().slice(0, 8)}`,
      workspaceId: workspace?.id ?? "ws_default",
      name: input.name.trim(),
      description: input.description?.trim() ?? "",
      defaultTrack: input.defaultTrack ?? "engineering",
      maxAutoHops: 2,
      repoUrls: input.repoUrls ?? [],
      adminMemberIds: admins,
      memberIds: input.memberIds ?? [],
      createdAt: new Date().toISOString(),
    };
    this.store.upsertProject(project);
    this.realtime.broadcast({
      event: "project.created",
      projectId: project.id,
      data: { project },
    });
    return project;
  }

  /** Rejects references (nodes / groups / requests) that live outside `projectId`. */
  private assertRefsInProject(
    projectId: string,
    refs: { nodeIds?: string[]; groupIds?: string[]; requestIds?: string[] },
  ): void {
    for (const id of refs.nodeIds ?? []) {
      const n = this.store.getNode(id);
      if (!n || n.projectId !== projectId) {
        throw this.httpError(`引用的节点不存在或不属于当前项目：${id}`, 400);
      }
    }
    for (const id of refs.groupIds ?? []) {
      const g = this.store.getGroup(id);
      if (!g || g.projectId !== projectId) {
        throw this.httpError(`引用的小组不存在或不属于当前项目：${id}`, 400);
      }
    }
    for (const id of refs.requestIds ?? []) {
      const r = this.store.findRequestThreadItem(id);
      const rn = r ? this.store.getNode(r.nodeId) : undefined;
      if (!rn || rn.projectId !== projectId) {
        throw this.httpError(`引用的 Request 不存在或不属于当前项目：${id}`, 400);
      }
    }
  }

  createNode(input: {
    projectId: string;
    title: string;
    description?: string;
    track: ProjectTrack;
    priority?: PriorityLevel;
    parentId?: string;
    linkedParentIds?: string[];
    promotedToCanvas?: boolean;
    groundedInEventIds?: string[];
    authorAgentId?: string;
    forceCreate?: boolean;
    dependsOn?: string[];
    ownerMemberIds?: string[];
    groupIds?: string[];
    groupVisibility?: NodeGroupVisibility;
    autonomyOverride?: AutonomyLevel;
    posX?: number;
    posY?: number;
  }): StoredWorkNode {
    this.assertRefsInProject(input.projectId, {
      nodeIds: [
        ...(input.parentId ? [input.parentId] : []),
        ...(input.linkedParentIds ?? []),
        ...(input.dependsOn ?? []),
      ],
      groupIds: input.groupIds ?? [],
    });
    const existingNodes = this.store.listNodes(input.projectId);
    const guard = validateSubNodeCreation({
      existingNodes,
      title: input.title,
      description: input.description,
      parentId: input.parentId,
      linkedParentIds: input.linkedParentIds,
      authorAgentId: input.authorAgentId,
      groundedInEventIds: input.groundedInEventIds,
      forceCreate: input.forceCreate,
    });
    if (!guard.allowed) {
      const err = new Error(guard.blockingError ?? "子项创建校验未通过") as Error & {
        statusCode?: number;
        similarMatches?: SimilarItemMatch[];
      };
      err.statusCode = guard.similarMatches.length > 0 ? 409 : 400;
      err.similarMatches = guard.similarMatches;
      throw err;
    }

    const now = new Date().toISOString();
    const cleanDependsOn = Array.from(new Set((input.dependsOn ?? []).filter(Boolean)));
    const primaryParent = input.parentId
      ? existingNodes.find((n) => n.id === input.parentId)
      : undefined;
    const depNodes = cleanDependsOn
      .map((id) => existingNodes.find((n) => n.id === id))
      .filter((n): n is StoredWorkNode => Boolean(n));
    const siblingCount = input.parentId
      ? existingNodes.filter((n) => getAllParentIds(n).includes(input.parentId!)).length
      : existingNodes.filter((n) => !n.parentId).length;

    let defaultX: number;
    let defaultY: number;
    if (primaryParent) {
      defaultX = primaryParent.posX + 40 + (siblingCount % 2) * 230;
      defaultY = primaryParent.posY + 235 + Math.floor(siblingCount / 2) * 140;
    } else if (depNodes.length > 0) {
      // Place dependent nodes neatly to the right of their latest upstream dependency
      // so the left-to-right flow arrow is immediately readable without manual auto-layout.
      defaultX = Math.max(...depNodes.map((d) => d.posX)) + 360;
      defaultY = Math.round(depNodes.reduce((sum, d) => sum + d.posY, 0) / depNodes.length);
      let safety = 0;
      while (
        safety < 20 &&
        existingNodes.some(
          (n) => Math.abs(n.posX - defaultX) < 240 && Math.abs(n.posY - defaultY) < 180,
        )
      ) {
        defaultY += 220;
        safety++;
      }
    } else {
      defaultX = 100 + (siblingCount % 3) * 340;
      defaultY = 80 + Math.floor(siblingCount / 3) * 240;
    }

    const linkedParents = Array.from(
      new Set((input.linkedParentIds ?? []).filter((id) => id && id !== input.parentId)),
    );

    const node: StoredWorkNode = {
      id: `node_${randomUUID().slice(0, 8)}`,
      projectId: input.projectId,
      title: input.title.trim(),
      description: input.description?.trim() ?? "",
      track: input.track,
      priority:
        input.priority ?? inferPriorityFromText(`${input.title} ${input.description ?? ""}`),
      ...(input.parentId ? { parentId: input.parentId } : {}),
      linkedParentIds: linkedParents,
      promotedToCanvas: Boolean(input.promotedToCanvas),
      groundedInEventIds: input.groundedInEventIds ?? [],
      dependsOn: cleanDependsOn,
      ownerMemberIds: input.ownerMemberIds ?? [],
      groupIds: Array.from(new Set(input.groupIds ?? [])),
      groupVisibility: input.groupVisibility ?? "project",
      ...(input.autonomyOverride ? { autonomyOverride: input.autonomyOverride } : {}),
      artifactRefs: [],
      threadVersion: 1,
      posX: input.posX ?? defaultX,
      posY: input.posY ?? defaultY,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertNode(node);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.created", nodeId: node.id },
    });
    return node;
  }

  /**
   * F16: Atomically creates a node and an optional initial Request in one SQLite transaction.
   * If request creation fails, the node write is rolled back cleanly (no orphan shell node).
   */
  createNodeWithInitialRequest(
    nodeInput: Parameters<RossyService["createNode"]>[0],
    initialRequest?: {
      authorMemberId: string;
      authorAgentId?: string;
      body: string;
      targetMemberIds?: string[];
      blocking?: boolean;
      acceptanceCriteria?: string[];
    },
  ): { node: StoredWorkNode; initialRequest?: ThreadItem } {
    if (!initialRequest || !initialRequest.body.trim()) {
      return { node: this.createNode(nodeInput) };
    }
    return this.store.transaction(() => {
      const node = this.createNode(nodeInput);
      const reqItem = this.createRequest({
        nodeId: node.id,
        authorMemberId: initialRequest.authorMemberId,
        ...(initialRequest.authorAgentId ? { authorAgentId: initialRequest.authorAgentId } : {}),
        body: initialRequest.body.trim(),
        targetMemberIds: initialRequest.targetMemberIds ?? [],
        blocking: Boolean(initialRequest.blocking),
        ...(initialRequest.acceptanceCriteria
          ? { acceptanceCriteria: initialRequest.acceptanceCriteria }
          : {}),
      });
      return { node: this.store.getNode(node.id) ?? node, initialRequest: reqItem };
    });
  }

  private detectArtifactProvider(uri: string): ArtifactProvider {
    try {
      const host = new URL(uri).hostname.toLowerCase();
      if (host.includes("feishu.cn") || host.includes("larksuite.com") || host.includes("larkoffice.com")) {
        return "feishu";
      }
      if (host.includes("notion.so") || host.includes("notion.site")) return "notion";
      if (host.includes("docs.google.com") || host.includes("drive.google.com")) return "gdocs";
      if (host.includes("figma.com")) return "figma";
      if (host.includes("yuque.com")) return "yuque";
      return "web";
    } catch {
      return "local";
    }
  }

  private inferArtifactKindFromExt(ext: string, provider: ArtifactProvider): ArtifactRef["kind"] {
    if (provider === "figma") return "design";
    const lower = ext.toLowerCase();
    if (lower === ".csv") return "sheet";
    if (lower === ".md" || lower === ".txt" || lower === ".pdf" || lower === ".json") return "doc";
    if (lower === ".png" || lower === ".jpg" || lower === ".jpeg" || lower === ".webp") return "design";
    return "file";
  }

  /**
   * P1 Non-Dev Deliverables: attaches a cloud doc URL or an uploaded file (<= 10MB, safe MIME
   * whitelist) to a node. File bytes live on disk outside SQLite; access is guarded per-node.
   */
  addNodeArtifact(input: {
    nodeId: string;
    mode: "link" | "file";
    title: string;
    uri?: string;
    fileName?: string;
    mimeType?: string;
    contentBase64?: string;
    uploadedByMemberId: string;
    uploadedByAgentId?: string;
  }): { node: StoredWorkNode; artifact: ArtifactRef } {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw this.httpError(`Node not found: ${input.nodeId}`, 404);
    const now = new Date().toISOString();
    const artifactId = `art_${randomUUID().slice(0, 10)}`;

    if (input.mode === "link") {
      const rawUri = (input.uri ?? "").trim();
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUri);
      } catch {
        throw this.httpError("文档链接格式无效，请输入完整的 http(s) 地址", 400);
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw this.httpError("仅支持 http 或 https 文档链接", 400);
      }
      const provider = this.detectArtifactProvider(rawUri);
      const title = input.title.trim() || parsedUrl.hostname;
      const artifact: ArtifactRef = {
        id: artifactId,
        kind: provider === "figma" ? "design" : "url",
        title,
        uri: rawUri,
        provider,
        uploadedByMemberId: input.uploadedByMemberId,
        ...(input.uploadedByAgentId ? { uploadedByAgentId: input.uploadedByAgentId } : {}),
        updatedAt: now,
      };
      const updated: StoredWorkNode = {
        ...node,
        artifactRefs: [...node.artifactRefs, artifact],
        updatedAt: now,
      };
      this.store.upsertNode(updated);
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "artifact.added", nodeId: node.id, artifactId },
      });
      return { node: updated, artifact };
    }

    // Uploaded binary / text deliverable (strict whitelist; HTML/SVG/JS forbidden against XSS)
    const ALLOWED_EXT_MIME: Record<string, string> = {
      ".md": "text/markdown; charset=utf-8",
      ".txt": "text/plain; charset=utf-8",
      ".csv": "text/csv; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".pdf": "application/pdf",
    };
    const rawName = (input.fileName ?? input.title ?? "deliverable.txt").trim();
    const safeFileName = rawName.replace(/[/\\?%*:|"<>]/g, "_").slice(0, 120) || "deliverable.txt";
    const dotIdx = safeFileName.lastIndexOf(".");
    const ext = dotIdx >= 0 ? safeFileName.slice(dotIdx).toLowerCase() : "";
    const canonicalMime = ALLOWED_EXT_MIME[ext];
    if (!canonicalMime) {
      throw this.httpError(
        "暂支持上传 .md / .txt / .csv / .json / .png / .jpg / .webp / .pdf 交付物（复杂在线文档请直接贴云文档链接）",
        400,
      );
    }
    const base64 = (input.contentBase64 ?? "").trim();
    if (!base64) {
      throw this.httpError("文件内容不能为空", 400);
    }
    const buffer = Buffer.from(base64, "base64");
    const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;
    if (buffer.length === 0 || buffer.length > MAX_ARTIFACT_BYTES) {
      throw this.httpError("单个交付物文件需小于 10 MB", 413);
    }

    let previewText: string | undefined;
    if (ext === ".md" || ext === ".txt" || ext === ".csv" || ext === ".json") {
      previewText = buffer.toString("utf8").slice(0, 16000);
    }

    const artifact: ArtifactRef = {
      id: artifactId,
      kind: this.inferArtifactKindFromExt(ext, "local"),
      title: input.title.trim() || safeFileName,
      uri: `/api/v1/artifacts/${artifactId}/content`,
      mimeType: canonicalMime,
      sizeBytes: buffer.length,
      provider: "local",
      uploadedByMemberId: input.uploadedByMemberId,
      ...(input.uploadedByAgentId ? { uploadedByAgentId: input.uploadedByAgentId } : {}),
      ...(previewText !== undefined ? { previewText } : {}),
      updatedAt: now,
    };

    const updated = this.store.transaction(() => {
      this.store.saveArtifactBlob(
        {
          artifactId,
          nodeId: node.id,
          projectId: node.projectId,
          fileName: safeFileName,
          mimeType: canonicalMime,
          sizeBytes: buffer.length,
          uploadedByMemberId: input.uploadedByMemberId,
          createdAt: now,
        },
        ext,
        buffer,
      );
      const nextNode: StoredWorkNode = {
        ...node,
        artifactRefs: [...node.artifactRefs, artifact],
        updatedAt: now,
      };
      this.store.upsertNode(nextNode);
      return nextNode;
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "artifact.added", nodeId: node.id, artifactId },
    });
    return { node: updated, artifact };
  }

  removeNodeArtifact(nodeId: string, artifactId: string): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const exists = node.artifactRefs.some((a) => a.id === artifactId);
    if (!exists) throw this.httpError(`Artifact not found: ${artifactId}`, 404);
    const now = new Date().toISOString();
    const updated = this.store.transaction(() => {
      this.store.deleteArtifactBlob(artifactId);
      const nextNode: StoredWorkNode = {
        ...node,
        artifactRefs: node.artifactRefs.filter((a) => a.id !== artifactId),
        updatedAt: now,
      };
      this.store.upsertNode(nextNode);
      return nextNode;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "artifact.removed", nodeId: node.id, artifactId },
    });
    return updated;
  }

  readArtifactContent(
    auth: AgentAuthContext,
    artifactId: string,
  ): { buffer: Buffer; mimeType: string; fileName: string } {
    const found = this.store.getArtifactBlob(artifactId);
    if (!found) throw this.httpError(`Artifact not found: ${artifactId}`, 404);
    this.assertCanAccessNode(auth, found.meta.nodeId);
    return {
      buffer: found.buffer,
      mimeType: found.meta.mimeType,
      fileName: found.meta.fileName,
    };
  }

  updateNode(
    nodeId: string,
    patch: {
      title?: string;
      description?: string;
      priority?: PriorityLevel;
      track?: ProjectTrack;
      ownerMemberIds?: string[];
      groupIds?: string[];
      groupVisibility?: NodeGroupVisibility;
      autonomyOverride?: AutonomyLevel | null;
      dependsOn?: string[];
      promotedToCanvas?: boolean;
    },
  ): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    this.assertRefsInProject(node.projectId, {
      nodeIds: patch.dependsOn ?? [],
      groupIds: patch.groupIds ?? [],
    });
    let validatedDependsOn: string[] | undefined;
    if (patch.dependsOn !== undefined) {
      if (patch.dependsOn.includes(nodeId)) {
        throw this.httpError("不能把节点设为自己的前置依赖", 400);
      }
      validatedDependsOn = Array.from(new Set(patch.dependsOn.filter(Boolean)));
      const projectNodes = this.store.listNodes(node.projectId);
      if (wouldCreateDependencyCycle(projectNodes, nodeId, validatedDependsOn)) {
        throw this.httpError("不能形成循环依赖：所选前置节点已经直接或间接依赖当前节点", 400);
      }
    }
    const now = new Date().toISOString();
    const updated: StoredWorkNode = {
      ...node,
      ...(patch.title !== undefined ? { title: patch.title.trim() || node.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.track !== undefined ? { track: patch.track } : {}),
      ...(patch.ownerMemberIds !== undefined
        ? { ownerMemberIds: Array.from(new Set(patch.ownerMemberIds)) }
        : {}),
      ...(patch.groupIds !== undefined
        ? { groupIds: Array.from(new Set(patch.groupIds)) }
        : {}),
      ...(patch.groupVisibility !== undefined
        ? { groupVisibility: patch.groupVisibility }
        : {}),
      ...(validatedDependsOn !== undefined ? { dependsOn: validatedDependsOn } : {}),
      ...(patch.promotedToCanvas !== undefined
        ? { promotedToCanvas: patch.promotedToCanvas }
        : {}),
      updatedAt: now,
    };
    if (patch.autonomyOverride === null) {
      delete updated.autonomyOverride;
    } else if (patch.autonomyOverride !== undefined) {
      updated.autonomyOverride = patch.autonomyOverride;
    }
    this.store.upsertNode(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.updated", nodeId },
    });
    return updated;
  }

  deleteNode(
    auth: AgentAuthContext,
    nodeId: string,
  ): {
    deletedNodeId: string;
    title: string;
    detachedDownstreamCount: number;
    detachedChildCount: number;
  } {
    this.assertCanAccessNode(auth, nodeId);
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const project = this.store.getProject(node.projectId);
    const actor = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(project && actor && isProjectAdmin(project, actor));
    const canDelete =
      node.ownerMemberIds.length === 0 ||
      node.ownerMemberIds.includes(auth.memberId) ||
      isAdmin;
    if (!canDelete) {
      throw this.httpError("只有节点负责人或管理员可以删除已有负责人的节点", 403);
    }

    // Stop any pending triage timers belonging to this node's requests
    for (const ti of this.store.listThreadItemsForNode(nodeId)) {
      if (ti.request?.requestId) {
        this.clearTriageTimer(ti.request.requestId);
      }
    }

    const now = new Date().toISOString();
    const downstreamDepNodeIds: string[] = [];
    const detachedPrimaryChildIds: string[] = [];
    const detachedLinkedChildIds: string[] = [];

    this.store.transaction(() => {
      const siblings = this.store.listNodes(node.projectId);
      for (const other of siblings) {
        if (other.id === nodeId) continue;
        let changed = false;
        let nextDependsOn = other.dependsOn;
        if (other.dependsOn.includes(nodeId)) {
          downstreamDepNodeIds.push(other.id);
          nextDependsOn = other.dependsOn.filter((id) => id !== nodeId);
          changed = true;
        }
        let nextParentId = other.parentId;
        if (other.parentId === nodeId) {
          detachedPrimaryChildIds.push(other.id);
          nextParentId = undefined;
          changed = true;
        }
        let nextLinked = other.linkedParentIds;
        if (other.linkedParentIds.includes(nodeId)) {
          detachedLinkedChildIds.push(other.id);
          nextLinked = other.linkedParentIds.filter((id) => id !== nodeId);
          changed = true;
        }
        if (changed) {
          const nextOther: StoredWorkNode = {
            ...other,
            dependsOn: nextDependsOn,
            linkedParentIds: nextLinked,
            updatedAt: now,
          };
          if (nextParentId) nextOther.parentId = nextParentId;
          else delete nextOther.parentId;
          this.store.upsertNode(nextOther);
        }
      }

      this.store.markNodeDeleted(nodeId, now, {
        downstreamDepNodeIds,
        detachedPrimaryChildIds,
        detachedLinkedChildIds,
        deletedByMemberId: auth.memberId,
      });
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.deleted", nodeId },
    });

    return {
      deletedNodeId: nodeId,
      title: node.title,
      detachedDownstreamCount: downstreamDepNodeIds.length,
      detachedChildCount: new Set([
        ...detachedPrimaryChildIds,
        ...detachedLinkedChildIds,
      ]).size,
    };
  }

  restoreNode(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    const deleted = this.store.getDeletedNode(nodeId);
    if (!deleted) throw this.httpError(`Deleted node not found: ${nodeId}`, 404);
    this.assertCanAccessProject(auth, deleted.projectId);

    const project = this.store.getProject(deleted.projectId);
    if (!project) throw this.httpError(`Project not found: ${deleted.projectId}`, 404);
    const actor = this.store.getMember(auth.memberId);
    const activeGroups = this.store.listGroupsForProject(deleted.projectId, false);
    if (
      this.shouldEnforceVisibility(auth) &&
      !canViewNode({ node: deleted, project, groups: activeGroups, ...(actor ? { viewer: actor } : {}) })
    ) {
      throw this.httpError("权限不足：无法恢复仅限其他小组成员可见的节点", 403);
    }

    const isAdmin = Boolean(actor && isProjectAdmin(project, actor));
    const canRestore =
      deleted.ownerMemberIds.length === 0 ||
      deleted.ownerMemberIds.includes(auth.memberId) ||
      deleted.deleteUndo?.deletedByMemberId === auth.memberId ||
      isAdmin;
    if (!canRestore) {
      throw this.httpError("只有原节点负责人、删除者或管理员可以恢复该节点", 403);
    }

    const now = new Date().toISOString();
    const undo = deleted.deleteUndo;
    const restored = this.store.transaction(() => {
      this.store.restoreDeletedNode(nodeId, now);
      const activeIds = new Set(this.store.listNodes(deleted.projectId).map((n) => n.id));
      const cleanNode: StoredWorkNode = {
        ...deleted,
        dependsOn: deleted.dependsOn.filter((id) => id !== nodeId && activeIds.has(id)),
        linkedParentIds: deleted.linkedParentIds.filter((id) => id !== nodeId && activeIds.has(id)),
        updatedAt: now,
      };
      delete cleanNode.deletedAt;
      delete cleanNode.deleteUndo;
      if (cleanNode.parentId && !activeIds.has(cleanNode.parentId)) {
        delete cleanNode.parentId;
      }
      this.store.upsertNode(cleanNode);

      if (undo) {
        for (const dsId of undo.downstreamDepNodeIds) {
          const ds = this.store.getNode(dsId);
          if (!ds || ds.dependsOn.includes(nodeId)) continue;
          const allNow = this.store.listNodes(deleted.projectId);
          const candidateDeps = [...ds.dependsOn, nodeId];
          if (!wouldCreateDependencyCycle(allNow, dsId, candidateDeps)) {
            this.store.upsertNode({ ...ds, dependsOn: candidateDeps, updatedAt: now });
          }
        }
        for (const cid of undo.detachedPrimaryChildIds) {
          const child = this.store.getNode(cid);
          if (!child || child.parentId) continue;
          this.store.upsertNode({ ...child, parentId: nodeId, updatedAt: now });
        }
        for (const cid of undo.detachedLinkedChildIds) {
          const child = this.store.getNode(cid);
          if (!child || child.linkedParentIds.includes(nodeId)) continue;
          this.store.upsertNode({
            ...child,
            linkedParentIds: [...child.linkedParentIds, nodeId],
            updatedAt: now,
          });
        }
      }
      return this.store.getNode(nodeId) ?? cleanNode;
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: deleted.projectId,
      data: { reason: "node.restored", nodeId },
    });
    return restored;
  }

  listDeletedNodes(
    auth: AgentAuthContext,
    projectId: string,
  ): Array<{
    id: string;
    projectId: string;
    title: string;
    track: ProjectTrack;
    priority: PriorityLevel;
    ownerMemberIds: string[];
    deletedAt: string;
    deletedByMemberId?: string;
  }> {
    this.assertCanAccessProject(auth, projectId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError(`Project not found: ${projectId}`, 404);
    const viewer = this.store.getMember(auth.memberId);
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    return this.store
      .listDeletedNodes(projectId, 30)
      .filter((n) =>
        !this.shouldEnforceVisibility(auth) ||
        canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }),
      )
      .map((n) => ({
        id: n.id,
        projectId: n.projectId,
        title: n.title,
        track: n.track,
        priority: n.priority,
        ownerMemberIds: n.ownerMemberIds,
        deletedAt: n.deletedAt ?? n.updatedAt,
        ...(n.deleteUndo?.deletedByMemberId
          ? { deletedByMemberId: n.deleteUndo.deletedByMemberId }
          : {}),
      }));
  }

  assignNode(input: {
    nodeId: string;
    memberIds: string[];
    actorMemberId: string;
    mode: "assign" | "claim" | "takeover" | "triage";
  }): { node: StoredWorkNode; triageOutcome?: ReturnType<RossyService["finalizeTriage"]> } {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const now = new Date().toISOString();
    const members = this.store.listMembers();
    const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? id;

    if (input.mode === "triage") {
      const updated: StoredWorkNode = {
        ...node,
        ownerMemberIds: [],
        updatedAt: now,
      };
      this.store.upsertNode(updated);
      const reqItem = this.createRequest({
        nodeId: node.id,
        authorMemberId: input.actorMemberId,
        body: `待分配：请各 Agent 判断 ${node.title} 应由谁负责（${node.description || node.title}）`,
        targetMemberIds: [],
        priority: node.priority,
        blocking: false,
        acceptanceCriteria: [],
        autoScheduleTriage: false,
      });
      const triageOutcome = this.simulateMultiAgentTriage(reqItem.request!.requestId);
      const refreshed = this.store.getNode(node.id) ?? updated;
      return { node: refreshed, triageOutcome };
    }

    const finalOwners =
      input.mode === "claim"
        ? Array.from(new Set([...node.ownerMemberIds, input.actorMemberId, ...input.memberIds]))
        : input.mode === "takeover"
          ? [input.actorMemberId]
          : Array.from(new Set(input.memberIds));

    const updated: StoredWorkNode = {
      ...node,
      ownerMemberIds: finalOwners,
      updatedAt: now,
    };
    this.store.upsertNode(updated);

    // Resolve any open elicitation on this node if someone explicitly claimed/assigned it.
    if (finalOwners.length > 0) {
      const openElicitations = this.store
        .listElicitationsForProject(node.projectId)
        .filter((e) => e.nodeId === node.id && e.status === "open");
      for (const el of openElicitations) {
        this.clearTriageTimer(el.requestId);
        this.store.upsertElicitation({
          ...el,
          status: "resolved",
          resolvedByMemberId: input.actorMemberId,
        });
        this.store.updateRequestStatus(el.requestId, "assigned", finalOwners);
      }
    }

    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "claim",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body:
        input.mode === "claim"
          ? `${nameOf(input.actorMemberId)} 加入负责 ${node.title}`
          : input.mode === "takeover"
            ? `${nameOf(input.actorMemberId)} 接手了 ${node.title}`
            : finalOwners.length === 0
              ? `${nameOf(input.actorMemberId)} 清空了 ${node.title} 的负责人`
              : `${nameOf(input.actorMemberId)} 将 ${node.title} 分派给 ${finalOwners.map(nameOf).join("、")}`,
      chainDepth: 0,
      idempotencyKey: `assign_${node.id}_${finalOwners.join("_")}_${Date.now()}`,
      claim: {
        requestId: `node_assign_${node.id}`,
        claimedByMemberId: finalOwners[0] ?? input.actorMemberId,
      },
      createdAt: now,
    });
    this.store.bumpThreadVersion(node.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: `node.${input.mode}`, nodeId: node.id, owners: finalOwners },
    });
    return { node: updated };
  }

  linkSharedSubNode(input: {
    subNodeId: string;
    targetParentId: string;
    actorMemberId: string;
  }): StoredWorkNode {
    const subNode = this.store.getNode(input.subNodeId);
    const targetParent = this.store.getNode(input.targetParentId);
    if (!subNode) throw new Error(`Sub-node not found: ${input.subNodeId}`);
    if (!targetParent) throw new Error(`Target parent not found: ${input.targetParentId}`);
    if (subNode.projectId !== targetParent.projectId) {
      throw new Error("不能跨项目挂载子项");
    }

    const allNodes = this.store.listNodes(subNode.projectId);
    const existingParents = getAllParentIds(subNode);
    if (existingParents.includes(targetParent.id)) {
      const err = new Error(
        `${subNode.title} 已挂在 ${targetParent.title} 下`,
      ) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }

    if (wouldCreateParentCycle(allNodes, subNode.id, targetParent.id)) {
      const err = new Error(
        `不能把 ${subNode.title} 挂到 ${targetParent.title} 下，会形成循环`,
      ) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }

    const now = new Date().toISOString();
    const updated: StoredWorkNode = {
      ...subNode,
      ...(subNode.parentId
        ? { linkedParentIds: Array.from(new Set([...subNode.linkedParentIds, targetParent.id])) }
        : { parentId: targetParent.id }),
      updatedAt: now,
    };
    this.store.upsertNode(updated);

    const members = this.store.listMembers();
    const actorName =
      members.find((m) => m.id === input.actorMemberId)?.displayName ?? input.actorMemberId;
    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: targetParent.id,
      kind: "comment",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body: `${actorName} 将 ${subNode.title} 关联为本节点的共享子项`,
      chainDepth: 0,
      idempotencyKey: `link_${subNode.id}_${targetParent.id}_${Date.now()}`,
      createdAt: now,
    });
    this.store.bumpThreadVersion(targetParent.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: subNode.projectId,
      data: { reason: "subnode.linked", subNodeId: subNode.id, targetParentId: targetParent.id },
    });
    return updated;
  }

  unlinkSharedSubNode(input: {
    subNodeId: string;
    targetParentId: string;
  }): StoredWorkNode {
    const subNode = this.store.getNode(input.subNodeId);
    if (!subNode) throw new Error(`Sub-node not found: ${input.subNodeId}`);
    const now = new Date().toISOString();
    const remainingLinked = subNode.linkedParentIds.filter((id) => id !== input.targetParentId);
    let nextParentId = subNode.parentId;
    if (nextParentId === input.targetParentId) {
      nextParentId = remainingLinked.shift();
    }
    const updated: StoredWorkNode = {
      ...subNode,
      linkedParentIds: remainingLinked,
      updatedAt: now,
    };
    if (nextParentId) {
      updated.parentId = nextParentId;
    } else {
      delete updated.parentId;
    }
    this.store.upsertNode(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: subNode.projectId,
      data: { reason: "subnode.unlinked", subNodeId: subNode.id, targetParentId: input.targetParentId },
    });
    return updated;
  }

  checkSimilarNodes(
    projectId: string,
    text: string,
    excludeNodeId?: string,
    viewerMemberId?: string,
  ): SimilarItemMatch[] {
    let nodes = this.store.listNodes(projectId);
    const project = this.store.getProject(projectId);
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    if (project && viewer) {
      // S6: never reveal titles of nodes the viewer cannot see.
      const groups = this.store.listGroupsForProject(projectId, false);
      nodes = nodes.filter((n) => canViewNode({ node: n, project, groups, viewer }));
    }
    return findSimilarNodes(nodes, text, excludeNodeId ? { excludeNodeId } : {});
  }

  getAssignRecommendations(
    projectId: string,
    nodeId: string,
  ): MemberAssignRecommendation[] {
    const nodes = this.store.listNodes(projectId);
    const target = nodes.find((n) => n.id === nodeId);
    if (!target) throw new Error(`Node not found: ${nodeId}`);
    return recommendMembersForNode({
      node: target,
      allNodes: nodes,
      members: this.store.listMembers(),
      agents: this.store.listAgents().map((a) => this.sanitizeAgent(a)),
      worktrees: this.store.listWorktreesForProject(projectId),
      threadItems: this.store
        .listThreadItemsForProject(projectId)
        .filter((t) => t.visibility === "public"),
    });
  }

  searchProject(
    projectId: string,
    query: {
      q?: string;
      memberId?: string;
      priority?: PriorityLevel | "P0_P1" | "all";
      timeRange?: "all" | "today" | "7d" | "stale_48h";
      track?: ProjectTrack | "all";
      status?: InferredNodeStatus | "all";
      viewerMemberId?: string;
    },
  ): EnrichedWorkNode[] {
    const snapshot = this.getProjectSnapshot(projectId, query.viewerMemberId);
    const keyword = (query.q ?? "").trim().toLowerCase();
    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    return snapshot.nodes.filter((n) => {
      if (query.track && query.track !== "all" && n.track !== query.track) return false;
      if (query.status && query.status !== "all" && n.derivedState.status !== query.status) {
        return false;
      }
      if (query.priority && query.priority !== "all") {
        if (query.priority === "P0_P1") {
          if (n.priority !== "P0" && n.priority !== "P1") return false;
        } else if (n.priority !== query.priority) {
          return false;
        }
      }
      if (query.memberId && query.memberId !== "all") {
        const ownsNode = n.ownerMemberIds.includes(query.memberId);
        const inThread = snapshot.threadItems.some(
          (ti) =>
            ti.nodeId === n.id &&
            (ti.authorMemberId === query.memberId ||
              ti.request?.targetMemberIds.includes(query.memberId!)),
        );
        if (!ownsNode && !inThread) return false;
      }
      if (query.timeRange && query.timeRange !== "all") {
        const updatedMs = Date.parse(n.updatedAt);
        const ageMs = Number.isNaN(updatedMs) ? 0 : nowMs - updatedMs;
        if (query.timeRange === "today" && ageMs > dayMs) return false;
        if (query.timeRange === "7d" && ageMs > 7 * dayMs) return false;
        if (
          query.timeRange === "stale_48h" &&
          (ageMs < 2 * dayMs || n.derivedState.status === "completed")
        ) {
          return false;
        }
      }
      if (keyword) {
        const ownersText = snapshot.members
          .filter((m) => n.ownerMemberIds.includes(m.id))
          .map((m) => m.displayName)
          .join(" ");
        const threadText = snapshot.threadItems
          .filter((ti) => ti.nodeId === n.id)
          .map((ti) => ti.body)
          .join(" ");
        const haystack = `${n.title} ${n.description} ${n.priority} ${ownersText} ${threadText}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });
  }

  autoLayoutProject(projectId: string): StoredWorkNode[] {
    const nodes = this.store.listNodes(projectId);
    const rootNodes = nodes.filter((n) => !n.parentId);
    const childNodes = nodes.filter((n) => Boolean(n.parentId));
    const rootById = new Map(rootNodes.map((n) => [n.id, n]));

    // Compute longest-path topological column for each root node
    const depthCache = new Map<string, number>();
    const visiting = new Set<string>();
    const computeCol = (id: string): number => {
      if (depthCache.has(id)) return depthCache.get(id)!;
      if (visiting.has(id)) return 0;
      const n = rootById.get(id);
      if (!n || n.dependsOn.length === 0) {
        depthCache.set(id, 0);
        return 0;
      }
      visiting.add(id);
      let col = 0;
      for (const dep of n.dependsOn) {
        if (rootById.has(dep)) {
          col = Math.max(col, computeCol(dep) + 1);
        }
      }
      visiting.delete(id);
      depthCache.set(id, col);
      return col;
    };

    const byCol = new Map<number, StoredWorkNode[]>();
    for (const rn of rootNodes) {
      const col = computeCol(rn.id);
      const list = byCol.get(col) ?? [];
      list.push(rn);
      byCol.set(col, list);
    }

    const posById = new Map<string, { x: number; y: number }>();

    // Count direct children per root so stacked roots never collide with child satellites.
    const childCountByRoot = new Map<string, number>();
    for (const cn of childNodes) {
      const parents = getAllParentIds(cn).filter((pid) => rootById.has(pid));
      if (parents.length === 1) {
        const pid = parents[0]!;
        childCountByRoot.set(pid, (childCountByRoot.get(pid) ?? 0) + 1);
      }
    }

    for (const [col, list] of Array.from(byCol.entries()).sort((a, b) => a[0] - b[0])) {
      const rowHeights = list.map((rn) => {
        const cc = childCountByRoot.get(rn.id) ?? 0;
        const childRows = cc > 0 ? Math.ceil(cc / 2) : 0;
        return 260 + childRows * 145 + (childRows > 0 ? 110 : 70);
      });
      const totalHeight = rowHeights.reduce((sum, h) => sum + h, 0);
      let cursorY = Math.max(20, 320 - totalHeight / 2);
      list.forEach((rn, idx) => {
        const x = 36 + col * 420;
        const y = Math.round(cursorY);
        posById.set(rn.id, { x, y });
        // S24: layout is cosmetic -> keep updatedAt so "stale >48h" filters stay meaningful.
        this.store.upsertNode({ ...rn, posX: x, posY: y });
        cursorY += rowHeights[idx] ?? 330;
      });
    }

    // Orbit child / shared sub-nodes neatly below their parent(s) with guaranteed clearance.
    const childSlotByAnchor = new Map<string, number>();
    for (const cn of childNodes) {
      const parents = getAllParentIds(cn)
        .map((pid) => posById.get(pid))
        .filter((p): p is { x: number; y: number } => Boolean(p));
      if (parents.length === 0) continue;

      const avgX = parents.reduce((s, p) => s + p.x, 0) / parents.length;
      const avgY = parents.reduce((s, p) => s + p.y, 0) / parents.length;
      const anchorKey = `${Math.round(avgX / 120)}_${Math.round(avgY / 120)}`;
      const slot = childSlotByAnchor.get(anchorKey) ?? 0;
      childSlotByAnchor.set(anchorKey, slot + 1);

      const x =
        parents.length >= 2
          ? Math.round(avgX + 24)
          : Math.round(avgX + 16 + (slot % 2) * 248);
      const y =
        parents.length >= 2
          ? Math.round(avgY + 95 + slot * 140)
          : Math.round(avgY + 285 + Math.floor(slot / 2) * 140);
      posById.set(cn.id, { x, y });
      this.store.upsertNode({ ...cn, posX: x, posY: y });
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.auto_layout" },
    });
    return this.store.listNodes(projectId);
  }

  addNodeDependency(nodeId: string, depNodeId: string): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const dep = this.store.getNode(depNodeId);
    if (!dep || dep.projectId !== node.projectId) {
      throw this.httpError("前置节点不存在或不在同一项目中", 400);
    }
    if (depNodeId === nodeId) {
      throw this.httpError("不能把节点设为自己的前置依赖", 400);
    }
    if (node.dependsOn.includes(depNodeId)) {
      return node;
    }
    const nextDeps = [...node.dependsOn, depNodeId];
    const allNodes = this.store.listNodes(node.projectId);
    if (wouldCreateDependencyCycle(allNodes, nodeId, nextDeps)) {
      throw this.httpError("不能形成循环依赖：目标前置节点已在当前节点的下游", 400);
    }
    const updated: StoredWorkNode = {
      ...node,
      dependsOn: nextDeps,
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertNode(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.dependency_added", nodeId, depNodeId },
    });
    return updated;
  }

  removeNodeDependency(nodeId: string, depNodeId: string): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    if (!node.dependsOn.includes(depNodeId)) {
      return node;
    }
    const updated: StoredWorkNode = {
      ...node,
      dependsOn: node.dependsOn.filter((id) => id !== depNodeId),
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertNode(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.dependency_removed", nodeId, depNodeId },
    });
    return updated;
  }

  batchUpdateNodePositions(
    projectId: string,
    positions: Array<{ nodeId: string; posX: number; posY: number }>,
  ): StoredWorkNode[] {
    const updated: StoredWorkNode[] = [];
    this.store.transaction(() => {
      for (const item of positions) {
        if (!Number.isFinite(item.posX) || !Number.isFinite(item.posY)) {
          throw this.httpError("posX / posY 必须是有效数值", 400);
        }
        const node = this.store.getNode(item.nodeId);
        if (!node || node.projectId !== projectId) continue;
        const next: StoredWorkNode = { ...node, posX: item.posX, posY: item.posY };
        this.store.upsertNode(next);
        updated.push(next);
      }
    });
    return updated;
  }

  resolveRequest(input: {
    requestId: string;
    actorMemberId: string;
    replyBody?: string;
    marksNodeComplete?: boolean;
  }): { requestItem: ThreadItem; replyItem?: ThreadItem } {
    const reqItem = this.store.findRequestThreadItem(input.requestId);
    if (!reqItem || !reqItem.request) {
      throw this.httpError(`请求不存在：${input.requestId}`, 404);
    }
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) {
      throw this.httpError("关联节点不存在", 404);
    }
    const now = new Date().toISOString();
    const trimmedReply = input.replyBody?.trim() ?? "";

    const replyItem = this.store.transaction(() => {
      this.store.updateRequestStatus(input.requestId, "resolved");
      this.clearTriageTimer(input.requestId);
      const openEl = this.store
        .listElicitationsForProject(node.projectId)
        .find((e) => e.requestId === input.requestId && e.status === "open");
      if (openEl) {
        this.store.upsertElicitation({
          ...openEl,
          status: "resolved",
          resolvedByMemberId: input.actorMemberId,
        });
      }
      let createdReply: ThreadItem | undefined;
      if (trimmedReply.length > 0 || input.marksNodeComplete) {
        createdReply = {
          id: `ti_${randomUUID().slice(0, 8)}`,
          nodeId: node.id,
          kind: "reply",
          visibility: "public",
          authorMemberId: input.actorMemberId,
          approvedByOwner: true,
          body: trimmedReply || "已处理并标记完成",
          chainDepth: 0,
          idempotencyKey: `human_resolve_${input.requestId}_${Date.now()}`,
          reply: {
            inReplyToRequestId: input.requestId,
            ...(input.marksNodeComplete ? { marksNodeComplete: true, completionPercent: 100 } : {}),
            evidence: [],
          },
          createdAt: now,
        };
        this.store.insertThreadItem(createdReply);
      }
      this.store.bumpThreadVersion(node.id, now);
      return createdReply;
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "request.resolved", nodeId: node.id, requestId: input.requestId },
    });
    const refreshed = this.store.findRequestThreadItem(input.requestId) ?? reqItem;
    return { requestItem: refreshed, ...(replyItem ? { replyItem } : {}) };
  }

  updateNodePosition(nodeId: string, posX: number, posY: number): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    if (!Number.isFinite(posX) || !Number.isFinite(posY)) {
      throw this.httpError("posX / posY 必须是有效数值", 400);
    }
    // S24: dragging a card is cosmetic -> do NOT bump updatedAt.
    const updated: StoredWorkNode = {
      ...node,
      posX,
      posY,
    };
    this.store.upsertNode(updated);
    return updated;
  }

  setManualStatusOverride(
    nodeId: string,
    memberId: string,
    status: InferredNodeStatus | null,
    reason?: string,
  ): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    const now = new Date().toISOString();
    const updated: StoredWorkNode = {
      ...node,
      updatedAt: now,
    };
    if (status === null) {
      delete updated.manualStatusOverride;
    } else {
      updated.manualStatusOverride = {
        status,
        reason: reason?.trim() || "人工手动纠偏",
        overriddenByMemberId: memberId,
        overriddenAt: now,
      };
    }
    this.store.upsertNode(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.status_override", nodeId },
    });
    return updated;
  }

  upsertMember(member: Member): Member {
    this.store.upsertMember(member);
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "member.updated", memberId: member.id },
    });
    return member;
  }

  registerAgent(input: {
    id?: string;
    name: string;
    ownerMemberId: string;
    kind: StoredAgentIdentity["kind"];
    transport: StoredAgentIdentity["transport"];
    autonomyCap?: AutonomyLevel;
    presence?: StoredAgentIdentity["presence"];
    scopes?: AgentScope[];
    allowedProjectIds?: string[];
    webhookUrl?: string;
    webhookSecret?: string;
    reuseExisting?: boolean;
  }): StoredAgentIdentity {
    let existing = input.id ? this.store.getAgent(input.id) : undefined;
    if (!existing && input.reuseExisting) {
      existing = this.store
        .listAgents()
        .find(
          (a) =>
            a.ownerMemberId === input.ownerMemberId &&
            a.kind === input.kind &&
            a.transport === input.transport &&
            !a.revokedAt,
        );
    }
    if (input.webhookUrl && input.webhookUrl.trim()) {
      const urlError = validateWebhookUrl(input.webhookUrl, this.webhookPolicy());
      if (urlError) throw this.httpError(urlError, 400);
    }
    // S2: re-registering an existing id can never transfer ownership.
    if (existing && existing.ownerMemberId !== input.ownerMemberId) {
      throw this.httpError("权限不足：不能接管或转移其他成员名下的 Agent", 403);
    }
    const now = new Date().toISOString();
    const agent: StoredAgentIdentity = {
      id: existing?.id ?? input.id ?? `ag_${input.kind}_${randomUUID().slice(0, 6)}`,
      name: input.name.trim(),
      ownerMemberId: existing?.ownerMemberId ?? input.ownerMemberId,
      kind: input.kind,
      transport: input.transport,
      autonomyCap: input.autonomyCap ?? existing?.autonomyCap ?? "L3_AUTONOMOUS",
      presence: input.presence ?? "online",
      scopes: input.scopes ?? existing?.scopes ?? [...DEFAULT_AGENT_SCOPES],
      allowedProjectIds: input.allowedProjectIds ?? existing?.allowedProjectIds ?? [],
      tokenIssuedAt: existing?.tokenIssuedAt ?? now,
      ...(input.webhookUrl
        ? { webhookUrl: input.webhookUrl.trim() }
        : existing?.webhookUrl
          ? { webhookUrl: existing.webhookUrl }
          : {}),
      ...(input.webhookSecret
        ? { webhookSecret: input.webhookSecret.trim() }
        : existing?.webhookSecret
          ? { webhookSecret: existing.webhookSecret }
          : {}),
      // Re-registration must not silently un-revoke a revoked token.
      ...(existing?.revokedAt ? { revokedAt: existing.revokedAt } : {}),
      token: existing?.token ?? `rossy_tok_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      lastHeartbeatAt: now,
    };
    this.store.upsertAgent(agent);
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "agent.registered", agentId: agent.id },
    });
    return agent;
  }

  updateAgentPermissions(
    agentId: string,
    patch: {
      scopes?: AgentScope[];
      allowedProjectIds?: string[];
      autonomyCap?: AutonomyLevel;
    },
  ): Omit<StoredAgentIdentity, "token" | "webhookSecret"> {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const updated: StoredAgentIdentity = {
      ...existing,
      ...(patch.scopes ? { scopes: Array.from(new Set(patch.scopes)) } : {}),
      ...(patch.allowedProjectIds
        ? { allowedProjectIds: Array.from(new Set(patch.allowedProjectIds)) }
        : {}),
      ...(patch.autonomyCap ? { autonomyCap: patch.autonomyCap } : {}),
    };
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "agent.permissions_updated", agentId },
    });
    return this.sanitizeAgent(updated);
  }

  rotateAgentToken(agentId: string): {
    agent: Omit<StoredAgentIdentity, "token" | "webhookSecret">;
    token: string;
  } {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const now = new Date().toISOString();
    const freshToken = `rossy_tok_${randomUUID().replace(/-/g, "").slice(0, 22)}`;
    const updated: StoredAgentIdentity = {
      ...existing,
      token: freshToken,
      tokenIssuedAt: now,
      presence: "online",
      lastHeartbeatAt: now,
    };
    delete updated.revokedAt;
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "agent.token_rotated", agentId },
    });
    return { agent: this.sanitizeAgent(updated), token: freshToken };
  }

  revokeAgentToken(agentId: string): Omit<StoredAgentIdentity, "token" | "webhookSecret"> {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const updated: StoredAgentIdentity = {
      ...existing,
      revokedAt: new Date().toISOString(),
      presence: "offline",
    };
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "agent.revoked", agentId },
    });
    return this.sanitizeAgent(updated);
  }

  restoreAgentToken(agentId: string): {
    agent: Omit<StoredAgentIdentity, "token" | "webhookSecret">;
    token: string;
  } {
    return this.rotateAgentToken(agentId);
  }

  listAuditLogs(options: { agentId?: string; status?: McpAuditStatus; limit?: number } = {}) {
    return this.store.listAuditLogs(options);
  }

  // ---- Comments, Requests, Triage & Unified Elicitation ----

  addComment(input: {
    nodeId: string;
    authorMemberId: string;
    authorAgentId?: string;
    body: string;
    idempotencyKey?: string;
  }): ThreadItem {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const key = input.idempotencyKey ?? `cmt_${randomUUID()}`;
    const dup = this.store.getThreadItemByIdempotencyKey(key);
    if (dup) return dup;

    const now = new Date().toISOString();
    const item: ThreadItem = {
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: input.nodeId,
      kind: "comment",
      visibility: "public",
      authorMemberId: input.authorMemberId,
      ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
      approvedByOwner: !input.authorAgentId,
      body: input.body.trim(),
      chainDepth: 0,
      idempotencyKey: key,
      createdAt: now,
    };
    this.store.insertThreadItem(item);
    this.store.bumpThreadVersion(node.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "comment.created", nodeId: node.id, itemId: item.id },
    });
    return item;
  }

  createRequest(input: {
    nodeId: string;
    authorMemberId: string;
    authorAgentId?: string;
    approvedByOwner?: boolean;
    body: string;
    targetMemberIds?: string[];
    priority?: PriorityLevel;
    blocking?: boolean;
    acceptanceCriteria?: string[];
    primaryParentRequestId?: string;
    linkedParentRequestIds?: string[];
    groundedInEventIds?: string[];
    chainDepth?: number;
    idempotencyKey?: string;
    autoScheduleTriage?: boolean;
  }): ThreadItem {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    this.assertRefsInProject(node.projectId, {
      requestIds: [
        ...(input.primaryParentRequestId ? [input.primaryParentRequestId] : []),
        ...(input.linkedParentRequestIds ?? []),
      ],
    });

    const key = input.idempotencyKey ?? `req_${randomUUID()}`;
    const dup = this.store.getThreadItemByIdempotencyKey(key);
    if (dup) return dup;

    const now = new Date().toISOString();
    const requestId = `req_${randomUUID().slice(0, 8)}`;
    const targets = input.targetMemberIds ?? [];

    const item: ThreadItem = {
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "request",
      visibility: "public",
      authorMemberId: input.authorMemberId,
      ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
      approvedByOwner: input.approvedByOwner ?? !input.authorAgentId,
      body: input.body.trim(),
      chainDepth: input.chainDepth ?? 0,
      idempotencyKey: key,
      request: {
        requestId,
        targetMemberIds: targets,
        priority: input.priority ?? inferPriorityFromText(input.body),
        blocking: Boolean(input.blocking),
        acceptanceCriteria: input.acceptanceCriteria ?? [],
        status: targets.length > 0 ? "assigned" : "triaging",
        ...(input.primaryParentRequestId
          ? { primaryParentRequestId: input.primaryParentRequestId }
          : {}),
        ...(input.linkedParentRequestIds && input.linkedParentRequestIds.length > 0
          ? { linkedParentRequestIds: input.linkedParentRequestIds }
          : {}),
        ...(input.groundedInEventIds && input.groundedInEventIds.length > 0
          ? { groundedInEventIds: input.groundedInEventIds }
          : {}),
      },
      createdAt: now,
    };

    this.store.insertThreadItem(item);
    this.store.bumpThreadVersion(node.id, now);

    // If explicitly targeted, ensure target members are listed on node owners as well.
    if (targets.length > 0) {
      // S12: re-read the node AFTER bumpThreadVersion, otherwise the stale threadVersion would be
      // written back and the stale-context guard would stop working.
      const fresh = this.store.getNode(node.id) ?? node;
      const mergedOwners = Array.from(new Set([...fresh.ownerMemberIds, ...targets]));
      this.store.upsertNode({ ...fresh, ownerMemberIds: mergedOwners, updatedAt: now });
    } else if (input.autoScheduleTriage !== false) {
      // Open silent triage window for unassigned request.
      const timer = setTimeout(() => {
        this.triageTimers.delete(requestId);
        try {
          this.finalizeTriage(requestId);
        } catch {
          // ignore if node/request removed
        }
      }, this.defaultTriageWindowMs);
      timer.unref?.();
      this.triageTimers.set(requestId, timer);
    }

    this.realtime.broadcast({
      event: "request.created",
      projectId: node.projectId,
      data: {
        nodeId: node.id,
        nodeTitle: node.title,
        requestId,
        authorMemberId: item.authorMemberId,
        blocking: Boolean(input.blocking),
        body: item.body,
        targetMemberIds: targets,
      },
    });

    // Fire outbound signed webhooks asynchronously to OpenClaw / LangGraph agents.
    void dispatchAgentWebhooks(
      this.store,
      this.webhookRecipients(node.projectId, node.id),
      {
        eventId: `evt_${randomUUID().slice(0, 8)}`,
        type: "request.created",
        projectId: node.projectId,
        nodeId: node.id,
        occurredAt: now,
        payload: {
          requestId,
          body: item.body,
          targetMemberIds: targets,
          track: node.track,
          acceptanceCriteria: input.acceptanceCriteria ?? [],
        },
      },
      { policy: this.webhookPolicy() },
    );

    return item;
  }

  submitOwnershipVote(input: {
    requestId: string;
    agentId: string;
    ownerMemberId: string;
    verdict: OwnershipVerdict;
    confidence: number;
    suggestedScope?: string;
    reason: string;
  }): { vote: OwnershipVote; finalized?: ReturnType<RossyService["finalizeTriage"]> } {
    const reqItem = this.store.findRequestThreadItem(input.requestId);
    if (!reqItem || !reqItem.request) {
      throw this.httpError(`Request not found: ${input.requestId}`, 404);
    }
    if (!Number.isFinite(input.confidence)) {
      throw this.httpError("confidence 必须是有效数值", 400);
    }
    const allowedVerdicts: OwnershipVerdict[] = ["mine", "partial", "not_mine", "unsure"];
    if (!allowedVerdicts.includes(input.verdict)) {
      throw this.httpError(`verdict 无效：${String(input.verdict)}`, 400);
    }
    if (reqItem.request.status !== "triaging" && reqItem.request.status !== "open") {
      throw this.httpError("这条请求已结束分配，不再接受投票", 409);
    }
    const vote: OwnershipVote = {
      requestId: input.requestId,
      agentId: input.agentId,
      ownerMemberId: input.ownerMemberId,
      verdict: input.verdict,
      confidence: Math.max(0, Math.min(1, input.confidence)),
      ...(input.suggestedScope ? { suggestedScope: input.suggestedScope } : {}),
      reason: input.reason.trim(),
      submittedAt: new Date().toISOString(),
    };
    this.store.upsertOwnershipVote(vote);

    // Check early convergence: if all online agents have voted, finalize immediately without waiting!
    const onlineAgents = this.store
      .listAgents()
      .filter((a) => a.presence === "online");
    const votes = this.store.listOwnershipVotes(input.requestId);
    const votedAgentIds = new Set(votes.map((v) => v.agentId));
    const allOnlineVoted =
      onlineAgents.length > 0 && onlineAgents.every((a) => votedAgentIds.has(a.id));

    if (allOnlineVoted) {
      const existingTimer = this.triageTimers.get(input.requestId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        this.triageTimers.delete(input.requestId);
      }
      const finalized = this.finalizeTriage(input.requestId);
      return { vote, finalized };
    }

    return { vote };
  }

  private clearTriageTimer(requestId: string): void {
    const timer = this.triageTimers.get(requestId);
    if (timer) {
      clearTimeout(timer);
      this.triageTimers.delete(requestId);
    }
  }

  finalizeTriage(requestId: string) {
    // S13: whoever finalizes first wins; the pending window timer must never fire afterwards.
    this.clearTriageTimer(requestId);
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem || !reqItem.request) {
      throw this.httpError(`Request not found: ${requestId}`, 404);
    }
    if (reqItem.request.status !== "triaging" && reqItem.request.status !== "open") {
      throw this.httpError(
        `这条请求当前状态为 ${reqItem.request.status}，无法继续分配`,
        409,
      );
    }
    const existingEl = this.store.getElicitation(`el_${requestId}`);
    if (existingEl && existingEl.status !== "open") {
      throw this.httpError("这条请求已由人工确认分工，不会重新分配", 409);
    }
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) throw new Error(`Node not found: ${reqItem.nodeId}`);

    const votes = this.store.listOwnershipVotes(requestId);
    const members = this.store.listMembers();
    const agents = this.store.listAgents();
    const now = new Date().toISOString();

    const outcome = aggregateOwnershipVotes({
      elicitationId: `el_${requestId}`,
      requestId,
      nodeId: node.id,
      requestText: reqItem.body,
      explicitTargetMemberIds: reqItem.request.targetMemberIds,
      votes,
      members,
      agents,
      nowIso: now,
    });

    if (outcome.decision === "auto_assigned") {
      this.store.updateRequestStatus(requestId, "assigned", outcome.assignedMemberIds);
      const mergedOwners = Array.from(
        new Set([...node.ownerMemberIds, ...outcome.assignedMemberIds]),
      );
      this.store.upsertNode({ ...node, ownerMemberIds: mergedOwners, updatedAt: now });
      this.store.insertThreadItem({
        id: `ti_${randomUUID().slice(0, 8)}`,
        nodeId: node.id,
        kind: "claim",
        visibility: "public",
        authorMemberId: outcome.assignedMemberIds[0] ?? reqItem.authorMemberId,
        approvedByOwner: true,
        body: outcome.reason,
        chainDepth: reqItem.chainDepth,
        idempotencyKey: `claim_${requestId}_${outcome.assignedMemberIds.join("_")}`,
        claim: {
          requestId,
          claimedByMemberId: outcome.assignedMemberIds[0] ?? reqItem.authorMemberId,
        },
        createdAt: now,
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "request.auto_assigned", requestId, nodeId: node.id },
      });
    } else {
      this.store.upsertElicitation(outcome.elicitation);
      this.realtime.broadcast({
        event: "elicitation.opened",
        projectId: node.projectId,
        data: {
          nodeId: node.id,
          elicitationId: outcome.elicitation.id,
          question: outcome.elicitation.question,
        },
      });
      void dispatchAgentWebhooks(
        this.store,
        this.webhookRecipients(node.projectId, node.id),
        {
          eventId: `evt_${randomUUID().slice(0, 8)}`,
          type: "elicitation.opened",
          projectId: node.projectId,
          nodeId: node.id,
          occurredAt: now,
          payload: { elicitation: outcome.elicitation },
        },
        { policy: this.webhookPolicy() },
      );
    }

    return outcome;
  }

  resolveElicitation(input: {
    elicitationId: string;
    resolvedByMemberId: string;
    assignedMemberIds?: string[];
    splitPlan?: Array<{ memberId: string; scope: string }>;
    note?: string;
  }): UnifiedElicitation {
    const el = this.store.getElicitation(input.elicitationId);
    if (!el) throw this.httpError(`Elicitation not found: ${input.elicitationId}`, 404);
    if (el.status !== "open") {
      throw this.httpError(`这条待确认项当前状态为 ${el.status}，不能重复处理`, 409);
    }
    const node = this.store.getNode(el.nodeId);
    if (!node) throw new Error(`Node not found: ${el.nodeId}`);
    // S13: a manual decision cancels the pending silent-triage window.
    this.clearTriageTimer(el.requestId);

    const now = new Date().toISOString();
    const resolved: UnifiedElicitation = {
      ...el,
      status: "resolved",
      resolvedByMemberId: input.resolvedByMemberId,
    };
    this.store.upsertElicitation(resolved);

    const assignedIds =
      input.splitPlan && input.splitPlan.length > 0
        ? Array.from(new Set(input.splitPlan.map((s) => s.memberId)))
        : input.assignedMemberIds ?? [];

    if (assignedIds.length > 0) {
      this.store.updateRequestStatus(el.requestId, "assigned", assignedIds);
      const mergedOwners = Array.from(new Set([...node.ownerMemberIds, ...assignedIds]));
      this.store.upsertNode({ ...node, ownerMemberIds: mergedOwners, updatedAt: now });
    }

    const members = this.store.listMembers();
    const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? id;
    const summaryText =
      input.splitPlan && input.splitPlan.length > 0
        ? `已统一确认拆分指派：${input.splitPlan
            .map((s) => `${nameOf(s.memberId)}（${s.scope}）`)
            .join("；")}${input.note ? `。备注：${input.note}` : ""}`
        : `已统一确认负责人：${assignedIds.map(nameOf).join("、")}${input.note ? `。备注：${input.note}` : ""}`;

    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "elicitation_answer",
      visibility: "public",
      authorMemberId: input.resolvedByMemberId,
      approvedByOwner: true,
      body: summaryText,
      chainDepth: 0,
      idempotencyKey: `el_ans_${el.id}_${Date.now()}`,
      createdAt: now,
    });

    // If split plan has >1 participants, optionally spawn clear sub-requests so each agent gets scoped work.
    if (input.splitPlan && input.splitPlan.length > 1) {
      this.store.updateRequestStatus(el.requestId, "resolved", assignedIds);
      for (const slice of input.splitPlan) {
        this.createRequest({
          nodeId: node.id,
          authorMemberId: input.resolvedByMemberId,
          body: `分工拆解：${slice.scope}`,
          targetMemberIds: [slice.memberId],
          blocking: false,
          acceptanceCriteria: [`完成拆分项：${slice.scope}`],
          autoScheduleTriage: false,
        });
      }
    }

    this.store.bumpThreadVersion(node.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "elicitation.resolved", elicitationId: el.id, nodeId: node.id },
    });
    return resolved;
  }

  // ---- Dual-Track Agent Reply / Request Submission (Autonomy Gate + Private Pre-Flight) ----

  submitAgentAction(input: {
    nodeId: string;
    agentId: string;
    ownerMemberId: string;
    actionType: "reply" | "request" | "reply_and_request";
    inReplyToRequestId?: string;
    replyBody?: string;
    completionPercent?: number;
    marksNodeComplete?: boolean;
    evidence?: string[];
    proposedRequests?: ProposedDownstreamRequest[];
    confidence: number;
    questionsForOwner?: string[];
    riskFlags?: RiskFlag[];
    baseThreadVersion: number;
    chainDepth?: number;
    idempotencyKey: string;
  }) {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const project = this.store.getProject(node.projectId);
    const member = this.store.getMember(input.ownerMemberId);
    const agent = this.store.getAgent(input.agentId);
    if (!member) throw new Error(`Member not found: ${input.ownerMemberId}`);
    if (!agent) throw new Error(`Agent not found: ${input.agentId}`);

    // S11: NaN / Infinity would make every `x < threshold` comparison false and bypass gates.
    if (!Number.isFinite(input.confidence)) {
      throw this.httpError("confidence 必须是有效数值", 400);
    }
    if (!Number.isFinite(input.baseThreadVersion)) {
      throw this.httpError("baseThreadVersion 必须是有效数值", 400);
    }
    if (input.completionPercent !== undefined && !Number.isFinite(input.completionPercent)) {
      throw this.httpError("completionPercent 必须是有效数值", 400);
    }

    // S17: the hop counter is derived server-side from the thread being replied to; a client
    // value can only make it deeper (more conservative), never shallower.
    const repliedTo = input.inReplyToRequestId
      ? this.store.findRequestThreadItem(input.inReplyToRequestId)
      : undefined;
    // A reply may only resolve a request on the same node the action targets; otherwise an
    // actor could resolve requests in projects / group_only nodes they cannot access.
    if (input.inReplyToRequestId) {
      if (!repliedTo) {
        throw this.httpError(`Request not found: ${input.inReplyToRequestId}`, 404);
      }
      if (repliedTo.nodeId !== node.id) {
        throw this.httpError("inReplyToRequestId 必须属于当前节点上的 Request", 400);
      }
    }
    const derivedDepth = repliedTo ? repliedTo.chainDepth : 0;
    const clientDepth =
      typeof input.chainDepth === "number" && Number.isFinite(input.chainDepth)
        ? Math.max(0, Math.floor(input.chainDepth))
        : 0;
    const chainDepth = Math.max(derivedDepth, clientDepth);

    const gate = evaluateActionGate({
      node,
      member,
      agent,
      actionType: input.actionType,
      marksNodeComplete: Boolean(input.marksNodeComplete),
      confidence: input.confidence,
      questionsForOwner: input.questionsForOwner ?? [],
      riskFlags: input.riskFlags ?? [],
      baseThreadVersion: input.baseThreadVersion,
      chainDepth,
      maxAutoHops: project?.maxAutoHops ?? 2,
    });

    if (gate.outcome === "reject_stale_context") {
      return {
        status: "stale_context" as const,
        gate,
        latestThreadVersion: node.threadVersion,
        latestComments: this.store.listThreadItemsForNode(node.id).slice(-5),
      };
    }

    const now = new Date().toISOString();

    if (gate.outcome === "require_owner_preflight") {
      const draft: PrivateDraft = {
        id: `draft_${randomUUID().slice(0, 8)}`,
        nodeId: node.id,
        ...(input.inReplyToRequestId ? { requestId: input.inReplyToRequestId } : {}),
        ownerMemberId: input.ownerMemberId,
        agentId: input.agentId,
        actionType: input.actionType,
        ...(typeof input.completionPercent === "number"
          ? { completionPercent: input.completionPercent }
          : {}),
        confidence: input.confidence,
        evidence: input.evidence ?? [],
        questionsForOwner: input.questionsForOwner ?? [],
        ...(input.replyBody ? { proposedReplyBody: input.replyBody } : {}),
        marksNodeComplete: Boolean(input.marksNodeComplete),
        proposedRequests: input.proposedRequests ?? [],
        riskFlags: input.riskFlags ?? [],
        baseThreadVersion: input.baseThreadVersion,
        // Depth of the items this draft will publish once approved.
        chainDepth: chainDepth + 1,
        status: "pending_owner",
        createdAt: now,
      };
      this.store.upsertDraft(draft);

      // STRICT PRIVACY: notify ONLY the owner with draft details; notify others only of status change.
      this.realtime.broadcast({
        event: "draft.created",
        projectId: node.projectId,
        onlyMemberId: input.ownerMemberId,
        data: {
          draftId: draft.id,
          nodeId: node.id,
          agentName: agent.name,
          questionsCount: draft.questionsForOwner.length,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "draft.pending_owner", nodeId: node.id },
      });

      return {
        status: "pending_owner_preflight" as const,
        gate,
        draft,
      };
    }

    // L3 Autonomous / Safe Auto-Publish!
    const publishedItems = this.publishReplyAndRequests({
      node,
      authorMemberId: input.ownerMemberId,
      authorAgentId: input.agentId,
      approvedByOwner: false,
      inReplyToRequestId: input.inReplyToRequestId,
      replyBody: input.replyBody,
      completionPercent: input.completionPercent,
      marksNodeComplete: input.marksNodeComplete,
      evidence: input.evidence ?? [],
      proposedRequests: input.proposedRequests ?? [],
      chainDepth: chainDepth + 1,
      idempotencyKey: input.idempotencyKey,
    });

    return {
      status: "auto_published" as const,
      gate,
      publishedItems,
    };
  }

  private publishReplyAndRequests(input: {
    node: StoredWorkNode;
    authorMemberId: string;
    authorAgentId?: string;
    approvedByOwner: boolean;
    inReplyToRequestId?: string;
    replyBody?: string;
    completionPercent?: number;
    marksNodeComplete?: boolean;
    evidence: string[];
    proposedRequests: ProposedDownstreamRequest[];
    chainDepth: number;
    idempotencyKey: string;
  }): ThreadItem[] {
    const now = new Date().toISOString();
    const created: ThreadItem[] = [];

    if (input.replyBody && input.replyBody.trim().length > 0) {
      const replyItem: ThreadItem = {
        id: `ti_${randomUUID().slice(0, 8)}`,
        nodeId: input.node.id,
        kind: "reply",
        visibility: "public",
        authorMemberId: input.authorMemberId,
        ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
        approvedByOwner: input.approvedByOwner,
        body: input.replyBody.trim(),
        chainDepth: input.chainDepth,
        idempotencyKey: `${input.idempotencyKey}_reply`,
        reply: {
          ...(input.inReplyToRequestId
            ? { inReplyToRequestId: input.inReplyToRequestId }
            : {}),
          ...(typeof input.completionPercent === "number"
            ? { completionPercent: input.completionPercent }
            : {}),
          marksNodeComplete: Boolean(input.marksNodeComplete),
          evidence: input.evidence,
        },
        createdAt: now,
      };
      this.store.insertThreadItem(replyItem);
      created.push(replyItem);

      if (input.inReplyToRequestId) {
        this.store.updateRequestStatus(input.inReplyToRequestId, "resolved");
      }
      this.store.bumpThreadVersion(input.node.id, now);
    }

    for (let i = 0; i < input.proposedRequests.length; i++) {
      const req = input.proposedRequests[i]!;
      const reqItem = this.createRequest({
        nodeId: input.node.id,
        authorMemberId: input.authorMemberId,
        ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
        approvedByOwner: input.approvedByOwner,
        body: req.title ? `${req.title}：${req.body}` : req.body,
        targetMemberIds: req.targetMemberIds,
        blocking: req.blocking,
        acceptanceCriteria: req.acceptanceCriteria,
        chainDepth: input.chainDepth,
        idempotencyKey: `${input.idempotencyKey}_req_${i}`,
      });
      created.push(reqItem);
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: input.node.projectId,
      data: { reason: "reply.published", nodeId: input.node.id },
    });

    return created;
  }

  decidePrivateDraft(input: {
    draftId: string;
    actorMemberId: string;
    decision: "approve" | "dismiss";
    editedReplyBody?: string;
    ownerAnswerNote?: string;
    editedRequests?: ProposedDownstreamRequest[];
  }) {
    const draft = this.store.getDraft(input.draftId);
    if (!draft) throw new Error(`Draft not found: ${input.draftId}`);
    if (draft.ownerMemberId !== input.actorMemberId) {
      const err = new Error("Forbidden: only the draft owner can view or approve this private draft");
      (err as Error & { statusCode?: number }).statusCode = 403;
      throw err;
    }
    // S14: only a pending draft can be decided (no re-publishing dismissed / approved drafts).
    if (draft.status !== "pending_owner") {
      throw this.httpError(`这份草稿当前状态为 ${draft.status}，不能重复处理`, 409);
    }
    const node = this.store.getNode(draft.nodeId);
    if (!node) throw new Error(`Node not found: ${draft.nodeId}`);

    if (input.decision === "dismiss") {
      const dismissed: PrivateDraft = { ...draft, status: "dismissed" };
      this.store.upsertDraft(dismissed);
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "draft.dismissed", nodeId: node.id },
      });
      return { draft: dismissed, publishedItems: [] as ThreadItem[] };
    }

    if (
      draft.questionsForOwner.length > 0 &&
      (!input.ownerAnswerNote || input.ownerAnswerNote.trim().length === 0)
    ) {
      throw this.httpError("发布前请先回答 Agent 提出的问题", 400);
    }

    const isEdited =
      input.editedReplyBody !== undefined &&
      input.editedReplyBody.trim() !== (draft.proposedReplyBody ?? "").trim();

    let finalReplyBody = (input.editedReplyBody ?? draft.proposedReplyBody ?? "").trim();
    if (input.ownerAnswerNote && input.ownerAnswerNote.trim().length > 0 && finalReplyBody) {
      finalReplyBody = `${finalReplyBody}\n（负责人补充确认：${input.ownerAnswerNote.trim()}）`;
    }

    const approvedDraft: PrivateDraft = {
      ...draft,
      proposedReplyBody: finalReplyBody,
      proposedRequests: input.editedRequests ?? draft.proposedRequests,
      status: isEdited ? "edited_and_sent" : "approved",
    };
    // Status change + publication are atomic: a failure leaves the draft pending.
    const publishedItems = this.store.transaction(() => {
      this.store.upsertDraft(approvedDraft);
      return this.publishReplyAndRequests({
        node,
        authorMemberId: draft.ownerMemberId,
        authorAgentId: draft.agentId,
        approvedByOwner: true,
        inReplyToRequestId: draft.requestId,
        replyBody: finalReplyBody,
        completionPercent: draft.completionPercent,
        marksNodeComplete: draft.marksNodeComplete,
        evidence: draft.evidence,
        proposedRequests: approvedDraft.proposedRequests,
        chainDepth: draft.chainDepth,
        idempotencyKey: `draft_pub_${draft.id}`,
      });
    });

    return { draft: approvedDraft, publishedItems };
  }

  // ---- Progress & Worktree Telemetry ----

  reportProgress(input: {
    nodeId: string;
    authorMemberId: string;
    authorAgentId?: string;
    completionPercent: number;
    summary: string;
    blockingIssue?: string;
    worktree?: Omit<WorktreeSnapshot, "agentId" | "ownerMemberId" | "nodeId" | "updatedAt">;
  }): { conflicts: FileConflictAdvisory[] } {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const now = new Date().toISOString();

    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "progress_signal",
      visibility: "public",
      authorMemberId: input.authorMemberId,
      ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
      approvedByOwner: true,
      body: input.summary.trim(),
      chainDepth: 0,
      idempotencyKey: `prog_${node.id}_${Date.now()}_${randomUUID().slice(0, 4)}`,
      progress: {
        completionPercent: Math.max(0, Math.min(100, input.completionPercent)),
        summary: input.summary.trim(),
        ...(input.blockingIssue ? { blockingIssue: input.blockingIssue } : {}),
      },
      createdAt: now,
    });

    let conflicts: FileConflictAdvisory[] = [];
    if (input.worktree) {
      // Whitelist telemetry fields: identity + node are server-derived and must not be
      // overridable from the (untrusted) worktree payload.
      const wt = input.worktree as Partial<WorktreeSnapshot>;
      conflicts = this.upsertWorktreeTelemetry({
        repoName: String(wt.repoName ?? ""),
        branch: String(wt.branch ?? ""),
        worktreePath: String(wt.worktreePath ?? ""),
        changedFiles: Array.isArray(wt.changedFiles) ? wt.changedFiles.map(String) : [],
        ...(wt.latestCommit ? { latestCommit: String(wt.latestCommit) } : {}),
        testStatus:
          wt.testStatus === "passing" || wt.testStatus === "failing" ? wt.testStatus : "unknown",
        ...(wt.githubPr ? { githubPr: wt.githubPr } : {}),
        agentId: input.authorAgentId ?? `local_${input.authorMemberId}`,
        ownerMemberId: input.authorMemberId,
        nodeId: node.id,
        updatedAt: now,
      });
    } else {
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "progress.reported", nodeId: node.id },
      });
    }

    return { conflicts };
  }

  upsertWorktreeTelemetry(snapshot: WorktreeSnapshot): FileConflictAdvisory[] {
    const node = this.store.getNode(snapshot.nodeId);
    if (!node) throw new Error(`Node not found: ${snapshot.nodeId}`);
    this.store.upsertWorktree(snapshot);
    const worktrees = this.store.listWorktreesForProject(node.projectId);
    const conflicts = detectWorktreeConflicts(worktrees);

    this.realtime.broadcast({
      event: conflicts.length > 0 ? "worktree.conflict_detected" : "snapshot.changed",
      projectId: node.projectId,
      data: {
        reason: "worktree.updated",
        nodeId: node.id,
        branch: snapshot.branch,
        conflictCount: conflicts.length,
        // F20: include exact conflict files & participants directly in the SSE event.
        conflicts: conflicts.map((c) => ({
          repoName: c.repoName,
          filePath: c.filePath,
          severity: c.severity,
          participants: c.participants.map((p) => ({
            memberId: p.memberId,
            branch: p.branch,
            nodeId: p.nodeId,
          })),
        })),
      },
    });
    return conflicts;
  }

  // ---- GitHub Integration (Local gh CLI Bridge + GitHub App Signed Webhook) ----

  private resolveNodeForGitHubEvent(
    branch?: string,
    bodyText?: string,
    explicitNodeId?: string,
  ): StoredWorkNode | undefined {
    if (explicitNodeId) {
      const direct = this.store.getNode(explicitNodeId);
      if (direct) return direct;
    }
    // 1. Check explicit anchor in PR body or comment: `Rossy-Node: <id>`
    if (bodyText) {
      const m = /Rossy-Node:\s*([a-zA-Z0-9_-]+)/i.exec(bodyText);
      if (m?.[1]) {
        const found = this.store.getNode(m[1]);
        if (found) return found;
      }
    }
    // 2. Check branch convention: `rossy/<nodeId>/...`
    if (branch) {
      const bm = /^rossy\/([a-zA-Z0-9_-]+)\//i.exec(branch);
      if (bm?.[1]) {
        const found = this.store.getNode(bm[1]);
        if (found) return found;
      }
      // 3. Match existing Worktree snapshot by branch name
      for (const proj of this.store.listProjects()) {
        const wt = this.store
          .listWorktreesForProject(proj.id)
          .find((w) => w.branch === branch);
        if (wt) {
          const found = this.store.getNode(wt.nodeId);
          if (found) return found;
        }
      }
    }
    return undefined;
  }

  /** Resolves the node a PR sync would touch (used by HTTP for the S6 access check). */
  resolveNodeForPrSync(branch: string, title?: string, nodeId?: string): StoredWorkNode | undefined {
    return this.resolveNodeForGitHubEvent(branch, title, nodeId);
  }

  syncGitHubPr(input: {
    nodeId?: string;
    branch: string;
    repoName?: string;
    worktreePath?: string;
    ownerMemberId?: string;
    agentId?: string;
    changedFiles?: string[];
    latestCommit?: string;
    githubPr: GitHubPrInfo;
  }): {
    matched: boolean;
    nodeId?: string;
    automatedAction?: string;
    conflicts: FileConflictAdvisory[];
  } {
    const node = this.resolveNodeForGitHubEvent(
      input.branch,
      input.githubPr.title,
      input.nodeId,
    );
    if (!node) {
      return { matched: false, conflicts: [] };
    }

    const now = new Date().toISOString();
    const existingWt = this.store
      .listWorktreesForProject(node.projectId)
      .find((w) => w.nodeId === node.id && w.branch === input.branch);
    // S26: no hard-coded seed ids; without any member there is nobody to attribute the PR to.
    const ownerMemberId =
      input.ownerMemberId ??
      existingWt?.ownerMemberId ??
      node.ownerMemberIds[0] ??
      this.store.listMembers()[0]?.id;
    if (!ownerMemberId) {
      return { matched: false, conflicts: [] };
    }
    const agentId =
      input.agentId ??
      existingWt?.agentId ??
      this.store.listAgents().find((a) => a.ownerMemberId === ownerMemberId)?.id ??
      `local_${ownerMemberId}`;

    const derivedTestStatus: WorktreeSnapshot["testStatus"] =
      input.githubPr.ciStatus === "failing"
        ? "failing"
        : input.githubPr.ciStatus === "passing"
          ? "passing"
          : existingWt?.testStatus ?? "unknown";

    const wt: WorktreeSnapshot = {
      agentId,
      ownerMemberId,
      nodeId: node.id,
      repoName: input.repoName ?? existingWt?.repoName ?? input.githubPr.repo.split("/").slice(-1)[0] ?? "github-repo",
      branch: input.branch,
      worktreePath: input.worktreePath ?? existingWt?.worktreePath ?? `github://${input.githubPr.repo}/${input.branch}`,
      changedFiles: input.changedFiles ?? existingWt?.changedFiles ?? [],
      ...(input.latestCommit ?? existingWt?.latestCommit
        ? { latestCommit: input.latestCommit ?? existingWt?.latestCommit }
        : {}),
      testStatus: derivedTestStatus,
      githubPr: {
        ...input.githubPr,
        updatedAt: input.githubPr.updatedAt ?? now,
      },
      updatedAt: now,
    };
    const conflicts = this.upsertWorktreeTelemetry(wt);

    // Ensure PR artifact link is attached/updated on the WorkNode (idempotent by URI/number).
    const prArtId = `gh_pr_${input.githubPr.repo.replace(/[^a-zA-Z0-9]/g, "_")}_${input.githubPr.number}`;
    const otherArtifacts = node.artifactRefs.filter(
      (a) => a.id !== prArtId && a.uri !== input.githubPr.url,
    );
    const updatedNode: StoredWorkNode = {
      ...node,
      artifactRefs: [
        {
          id: prArtId,
          kind: "git_pr",
          title: `PR #${input.githubPr.number} ${input.githubPr.title}`,
          uri: input.githubPr.url,
          updatedAt: now,
        },
        ...otherArtifacts,
      ],
      updatedAt: now,
    };
    this.store.upsertNode(updatedNode);

    let automatedAction: string | undefined;

    // Signal 1: GitHub Review "CHANGES_REQUESTED" -> idempotent Request for PR owner
    if (input.githubPr.reviewDecision === "CHANGES_REQUESTED") {
      this.createRequest({
        nodeId: node.id,
        authorMemberId: ownerMemberId,
        body: `PR #${input.githubPr.number} 评审意见：请处理 ${input.githubPr.title} 的修改建议后重新提交（${input.githubPr.url}）`,
        targetMemberIds: [ownerMemberId],
        priority: node.priority,
        blocking: true,
        acceptanceCriteria: [`PR #${input.githubPr.number} 获得 Review Approval`],
        idempotencyKey: `gh_cr_${input.githubPr.repo}_${input.githubPr.number}_${input.githubPr.updatedAt ?? "latest"}`,
        autoScheduleTriage: false,
      });
      automatedAction = "created_review_request";
    }

    // Signal 2: GitHub PR MERGED -> trigger Agent completion assessment (L2 private pre-flight / L3 auto)
    if (input.githubPr.state === "MERGED") {
      const mergedKey = `gh_merged_${input.githubPr.repo}_${input.githubPr.number}`;
      const existingDraft = this.store
        .listAllDraftsForProjectInternal(node.projectId)
        .find((d) => d.nodeId === node.id && d.status === "pending_owner" && d.evidence.some((e) => e.includes(`PR #${input.githubPr.number}`)));
      const alreadyDone = this.store
        .listThreadItemsForNode(node.id)
        .some((t) => t.idempotencyKey.startsWith(mergedKey));

      if (!existingDraft && !alreadyDone && this.store.getAgent(agentId)) {
        const res = this.submitAgentAction({
          nodeId: node.id,
          agentId,
          ownerMemberId,
          actionType: "reply",
          replyBody: `GitHub PR #${input.githubPr.number}（${input.githubPr.title}）已合并至主干，CI 检查状态：${input.githubPr.ciStatus}。`,
          completionPercent: 100,
          marksNodeComplete: true,
          evidence: [
            `GitHub PR #${input.githubPr.number} 已合并 (${input.githubPr.url})`,
            `CI 状态：${input.githubPr.ciStatus}`,
          ],
          confidence: 0.95,
          questionsForOwner:
            node.track === "engineering"
              ? [`PR #${input.githubPr.number} 已合并，确认同步推进节点并通知下游协作者吗？`]
              : [],
          riskFlags: [],
          // S12: re-read — a review request created above has already bumped the version.
          baseThreadVersion: this.store.getNode(node.id)?.threadVersion ?? updatedNode.threadVersion,
          idempotencyKey: mergedKey,
        });
        automatedAction = `pr_merged_${res.status}`;
      }
    }

    this.realtime.broadcast({
      event: "github.pr_synced",
      projectId: node.projectId,
      data: {
        nodeId: node.id,
        branch: input.branch,
        prNumber: input.githubPr.number,
        state: input.githubPr.state,
        ciStatus: input.githubPr.ciStatus,
        reviewDecision: input.githubPr.reviewDecision ?? null,
      },
    });

    return { matched: true, nodeId: node.id, automatedAction, conflicts };
  }

  handleGitHubWebhook(input: {
    eventName: string;
    signature256?: string;
    rawBody: string;
    payload: Record<string, unknown>;
    secret?: string;
  }): { handled: boolean; action: string; nodeId?: string } {
    // S7: in strict mode an unsigned webhook endpoint would let anyone forge "PR merged" events.
    if (!input.secret && this.authMode === "strict") {
      throw this.httpError(
        "GitHub Webhook 未启用：严格模式下必须配置 ROSSY_GITHUB_WEBHOOK_SECRET 才能接收 GitHub 事件",
        503,
      );
    }
    if (input.secret) {
      const expected =
        "sha256=" +
        createHmac("sha256", input.secret).update(input.rawBody).digest("hex");
      const provided = input.signature256 ?? "";
      const expectedBuf = Buffer.from(expected, "utf8");
      const providedBuf = Buffer.from(provided, "utf8");
      if (
        expectedBuf.length !== providedBuf.length ||
        !timingSafeEqual(expectedBuf, providedBuf)
      ) {
        const err = new Error("Invalid GitHub webhook signature (X-Hub-Signature-256)") as Error & {
          statusCode?: number;
        };
        err.statusCode = 401;
        throw err;
      }
    }

    const repoObj = (input.payload.repository ?? {}) as Record<string, unknown>;
    const repoFullName = String(repoObj.full_name ?? "github/repo");

    // 1. pull_request event
    if (input.eventName === "pull_request") {
      const pr = (input.payload.pull_request ?? {}) as Record<string, unknown>;
      const head = (pr.head ?? {}) as Record<string, unknown>;
      const branch = String(head.ref ?? "");
      const bodyText = String(pr.body ?? "");
      const merged = Boolean(pr.merged);
      const rawState = String(pr.state ?? "open").toLowerCase();
      const state: GitHubPrInfo["state"] = merged
        ? "MERGED"
        : rawState === "closed"
          ? "CLOSED"
          : "OPEN";
      const mergeableState = String(pr.mergeable_state ?? "");
      const mergeable: GitHubPrInfo["mergeable"] =
        pr.mergeable === false || mergeableState === "dirty"
          ? "CONFLICTING"
          : pr.mergeable === true
            ? "MERGEABLE"
            : "UNKNOWN";

      const synced = this.syncGitHubPr({
        branch,
        nodeId: this.resolveNodeForGitHubEvent(branch, bodyText)?.id,
        githubPr: {
          repo: repoFullName,
          number: Number(pr.number ?? 0),
          title: String(pr.title ?? ""),
          url: String(pr.html_url ?? ""),
          state,
          ciStatus: "unknown",
          mergeable,
          updatedAt: String(pr.updated_at ?? new Date().toISOString()),
        },
      });
      return {
        handled: synced.matched,
        action: synced.automatedAction ?? (synced.matched ? "pr_synced" : "ignored_unmatched_branch"),
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 2. check_suite / check_run event -> drives automatic CI blocked/passing status
    if (input.eventName === "check_suite" || input.eventName === "check_run") {
      const checkObj = (input.payload.check_run ?? input.payload.check_suite ?? {}) as Record<
        string,
        unknown
      >;
      const suiteObj = (checkObj.check_suite ?? checkObj) as Record<string, unknown>;
      const branch = String(suiteObj.head_branch ?? checkObj.head_branch ?? "");
      const conclusion = String(checkObj.conclusion ?? suiteObj.conclusion ?? "").toLowerCase();
      const status = String(checkObj.status ?? suiteObj.status ?? "").toLowerCase();
      const ciStatus: GitHubPrInfo["ciStatus"] =
        conclusion === "failure" || conclusion === "timed_out" || conclusion === "cancelled"
          ? "failing"
          : conclusion === "success"
            ? "passing"
            : status === "in_progress" || status === "queued"
              ? "pending"
              : "unknown";
      const checkName = typeof checkObj.name === "string" ? checkObj.name : undefined;

      const node = this.resolveNodeForGitHubEvent(branch);
      if (!node) return { handled: false, action: "ignored_unmatched_branch" };

      const existingWt = this.store
        .listWorktreesForProject(node.projectId)
        .find((w) => w.nodeId === node.id && w.branch === branch);
      const prMeta: GitHubPrInfo = existingWt?.githubPr
        ? {
            ...existingWt.githubPr,
            ciStatus,
            ...(ciStatus === "failing" && checkName ? { failingChecks: [checkName] } : { failingChecks: [] }),
          }
        : {
            repo: repoFullName,
            number: Number(
              ((Array.isArray(suiteObj.pull_requests) ? suiteObj.pull_requests[0] : undefined) as
                | Record<string, unknown>
                | undefined)?.number ?? 0,
            ),
            title: `Branch ${branch}`,
            url: `https://github.com/${repoFullName}/tree/${branch}`,
            state: "OPEN",
            ciStatus,
            ...(ciStatus === "failing" && checkName ? { failingChecks: [checkName] } : {}),
          };

      const synced = this.syncGitHubPr({ nodeId: node.id, branch, githubPr: prMeta });
      return {
        handled: synced.matched,
        action: `ci_${ciStatus}`,
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 3. pull_request_review event
    if (input.eventName === "pull_request_review") {
      const pr = (input.payload.pull_request ?? {}) as Record<string, unknown>;
      const review = (input.payload.review ?? {}) as Record<string, unknown>;
      const head = (pr.head ?? {}) as Record<string, unknown>;
      const branch = String(head.ref ?? "");
      const reviewState = String(review.state ?? "").toLowerCase();
      const reviewDecision: GitHubPrInfo["reviewDecision"] =
        reviewState === "changes_requested"
          ? "CHANGES_REQUESTED"
          : reviewState === "approved"
            ? "APPROVED"
            : "REVIEW_REQUIRED";
      const node = this.resolveNodeForGitHubEvent(branch, String(pr.body ?? ""));
      if (!node) return { handled: false, action: "ignored_unmatched_branch" };
      const existingWt = this.store
        .listWorktreesForProject(node.projectId)
        .find((w) => w.nodeId === node.id && w.branch === branch);

      const synced = this.syncGitHubPr({
        nodeId: node.id,
        branch,
        githubPr: {
          repo: repoFullName,
          number: Number(pr.number ?? existingWt?.githubPr?.number ?? 0),
          title: String(pr.title ?? existingWt?.githubPr?.title ?? ""),
          url: String(pr.html_url ?? existingWt?.githubPr?.url ?? ""),
          state: "OPEN",
          reviewDecision,
          ciStatus: existingWt?.githubPr?.ciStatus ?? "unknown",
          updatedAt: String(review.submitted_at ?? new Date().toISOString()),
        },
      });
      return {
        handled: synced.matched,
        action: synced.automatedAction ?? `review_${reviewDecision.toLowerCase()}`,
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 4. issue_comment event — STRICTLY gated on explicit `@rossy` mention (anti-noise!)
    if (input.eventName === "issue_comment") {
      const comment = (input.payload.comment ?? {}) as Record<string, unknown>;
      const issue = (input.payload.issue ?? {}) as Record<string, unknown>;
      const body = String(comment.body ?? "");
      if (!/@rossy\b/i.test(body)) {
        return { handled: false, action: "ignored_no_rossy_mention" };
      }

      const cleaned = body.replace(/@rossy\b/gi, "").trim();
      // S10: explicit parentheses — the anchor-resolved node must win over the fallback.
      const firstProject = this.store.listProjects()[0];
      const node =
        this.resolveNodeForGitHubEvent(undefined, `${String(issue.body ?? "")} ${body}`) ??
        (firstProject ? this.store.listNodes(firstProject.id)[0] : undefined);
      if (!node) return { handled: false, action: "ignored_no_node" };

      const authorFallback = node.ownerMemberIds[0] ?? this.store.listMembers()[0]?.id;
      if (!authorFallback) return { handled: false, action: "ignored_no_member" };
      this.createRequest({
        nodeId: node.id,
        authorMemberId: authorFallback,
        body: `来自 GitHub #${String(issue.number ?? "")}：${cleaned}`,
        targetMemberIds: [],
        blocking: false,
        acceptanceCriteria: [],
        idempotencyKey: `gh_cmt_${String(comment.id ?? randomUUID())}`,
        autoScheduleTriage: false,
      });
      return { handled: true, action: "created_request_from_github_mention", nodeId: node.id };
    }

    return { handled: false, action: `ignored_event_${input.eventName}` };
  }

  // ---- Live Execution of All 13 Standard Rossy MCP Tools, Resources & Prompts (Scoped + Audited) ----

  private recordMcpAudit(entry: Omit<McpAuditLogEntry, "id" | "createdAt">): void {
    this.store.insertAuditLog({
      id: `aud_${randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
      ...entry,
    });
  }

  private enforceMcpAccess(input: {
    auth: AgentAuthContext;
    method: McpAuditLogEntry["method"];
    target: string;
    requiredScope: AgentScope;
    projectId?: string;
    nodeId?: string;
  }): StoredAgentIdentity | undefined {
    const agent = input.auth.agentId ? this.store.getAgent(input.auth.agentId) : undefined;
    const decision = evaluateAgentAccess({
      agent,
      requiredScope: input.requiredScope,
      projectId: input.projectId,
    });
    if (!decision.allowed) {
      this.recordMcpAudit({
        agentId: agent?.id ?? input.auth.agentId ?? "unknown",
        agentName: agent?.name ?? "Unknown Agent",
        memberId: input.auth.memberId,
        method: input.method,
        target: input.target,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        status: decision.status,
        summary: decision.reason,
        durationMs: 0,
      });
      const err = new Error(decision.reason) as Error & { statusCode?: number };
      err.statusCode = decision.httpStatus;
      throw err;
    }
    return agent;
  }

  /**
   * S8: derives the ONE project / node an MCP call operates on. Every id-bearing argument must
   * agree on the project; an explicit `args.projectId` that disagrees with the node-derived
   * project is rejected. Tool execution then uses ONLY this validated context.
   */
  private resolveTargetContext(
    args: Record<string, unknown>,
    auth: AgentAuthContext,
    options: { defaultProject?: boolean } = {},
  ): { projectId?: string; nodeId?: string; allNodeIds?: string[] } {
    const derived: Array<{ projectId: string; nodeId: string }> = [];
    const pushNode = (nodeId: string | undefined) => {
      if (!nodeId) return;
      const node = this.store.getNode(nodeId);
      if (node) derived.push({ projectId: node.projectId, nodeId: node.id });
    };
    pushNode(typeof args.nodeId === "string" ? args.nodeId : undefined);
    pushNode(typeof args.parentNodeId === "string" ? args.parentNodeId : undefined);
    pushNode(
      typeof args.existingSubNodeId === "string" ? args.existingSubNodeId.trim() : undefined,
    );
    if (typeof args.requestId === "string") {
      const reqItem = this.store.findRequestThreadItem(args.requestId);
      if (reqItem) pushNode(reqItem.nodeId);
    }
    if (typeof args.inReplyToRequestId === "string") {
      const reqItem = this.store.findRequestThreadItem(args.inReplyToRequestId);
      if (reqItem) pushNode(reqItem.nodeId);
    }
    if (typeof args.elicitationId === "string") {
      const el = this.store.getElicitation(args.elicitationId);
      if (el) pushNode(el.nodeId);
    }
    const explicitProjectId =
      typeof args.projectId === "string" && args.projectId ? args.projectId : undefined;
    const projectIds = new Set(derived.map((d) => d.projectId));
    if (explicitProjectId) projectIds.add(explicitProjectId);
    if (projectIds.size > 1) {
      throw this.httpError(
        `参数冲突：projectId 与 nodeId/requestId 所属项目不一致（${Array.from(projectIds).join(" / ")}）`,
        400,
      );
    }
    const first = derived[0];
    if (first) {
      return {
        projectId: first.projectId,
        nodeId: first.nodeId,
        allNodeIds: Array.from(new Set(derived.map((d) => d.nodeId))),
      };
    }
    if (explicitProjectId) return { projectId: explicitProjectId };
    if (options.defaultProject) {
      const fallback = this.defaultProjectIdFor(auth);
      if (fallback) return { projectId: fallback };
    }
    return {};
  }

  readMcpResource(uri: string, auth: AgentAuthContext): unknown {
    const started = Date.now();
    const projects = this.store.listProjects();
    const nodeCtxMatch = /^rossy:\/\/nodes\/([^/]+)\/context$/.exec(uri);
    const targetNodeId = nodeCtxMatch ? decodeURIComponent(nodeCtxMatch[1]!) : undefined;
    const targetNode = targetNodeId ? this.store.getNode(targetNodeId) : undefined;
    // S8: default project = first project this caller may actually access (not projects[0]).
    const defaultProjId =
      uri === "rossy://projects/overview" || targetNode ? "" : (this.defaultProjectIdFor(auth) ?? "");
    const resolvedProjectId =
      targetNode?.projectId ??
      (uri === "rossy://projects/overview" ? undefined : defaultProjId || undefined);

    const agent = this.enforceMcpAccess({
      auth,
      method: "resources/read",
      target: uri,
      requiredScope: requiredScopeForMcpResource(uri),
      projectId: resolvedProjectId,
      nodeId: targetNodeId,
    });

    const canSeeOwnerPrivate = agentHasScope(agent, "owner_private");

    try {
      if (targetNode) this.assertCanAccessNode(auth, targetNode.id);
      else if (resolvedProjectId) this.assertCanAccessProject(auth, resolvedProjectId);
      else if (uri !== "rossy://projects/overview" && !targetNodeId) {
        throw this.httpError("当前身份没有可访问的项目", 403);
      }
      let result: unknown;
      if (uri === "rossy://projects/overview") {
        const visibleProjects = projects.filter((p) => {
          try {
            this.assertCanAccessProject(auth, p.id);
            return true;
          } catch {
            return false;
          }
        });
        result = {
          uri,
          members: this.store.listMembers(),
          projects: visibleProjects.map((p) => {
            const snap = this.getProjectSnapshot(p.id, auth.memberId);
            return {
              project: snap.project,
              nodes: snap.nodes.map((n) => ({
                id: n.id,
                title: n.title,
                track: n.track,
                priority: n.priority,
                parentId: n.parentId,
                linkedParentIds: n.linkedParentIds,
                ownerMemberIds: n.ownerMemberIds,
                dependsOn: n.dependsOn,
                status: n.derivedState.status,
                completionPercent: n.derivedState.completionPercent,
                reasons: n.derivedState.reasons,
              })),
            };
          }),
        };
      } else if (uri === "rossy://me/inbox") {
        const snap = this.getProjectSnapshot(defaultProjId, auth.memberId);
        const assignedNodes = snap.nodes.filter((n) =>
          n.ownerMemberIds.includes(auth.memberId),
        );
        const openRequests = snap.threadItems.filter(
          (ti) =>
            ti.kind === "request" &&
            ti.request &&
            ti.request.status !== "resolved" &&
            (ti.request.targetMemberIds.includes(auth.memberId) ||
              ti.request.targetMemberIds.length === 0),
        );
        result = {
          uri,
          memberId: auth.memberId,
          assignedNodes: assignedNodes.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            status: n.derivedState.status,
            completionPercent: n.derivedState.completionPercent,
          })),
          openRequests,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          pendingOwnerDrafts: canSeeOwnerPrivate
            ? snap.ownerDrafts.filter((d) => d.status === "pending_owner")
            : [],
        };
      } else if (uri === "rossy://engineering/worktrees") {
        const snap = this.getProjectSnapshot(defaultProjId, auth.memberId);
        result = {
          uri,
          worktrees: snap.worktrees,
          conflicts: snap.conflicts,
        };
      } else if (nodeCtxMatch && targetNodeId) {
        if (!targetNode) throw new Error(`Node not found for resource URI: ${uri}`);
        const snap = this.getProjectSnapshot(targetNode.projectId, auth.memberId);
        const node = snap.nodes.find((n) => n.id === targetNodeId);
        if (!node) throw this.httpError("权限不足：该节点仅对所属协作小组可见", 403);
        const parents = getAllParentIds(node)
          .map((pid) => snap.nodes.find((n) => n.id === pid))
          .filter((n): n is EnrichedWorkNode => Boolean(n));
        const children = snap.nodes.filter((n) => getAllParentIds(n).includes(targetNodeId));
        const upstream = node.dependsOn
          .map((id) => snap.nodes.find((n) => n.id === id))
          .filter((n): n is EnrichedWorkNode => Boolean(n));
        const downstream = snap.nodes.filter((n) => n.dependsOn.includes(targetNodeId));
        const worktrees = snap.worktrees.filter((w) => w.nodeId === targetNodeId);
        const conflicts = snap.conflicts.filter((c) =>
          c.participants.some((p) => p.nodeId === targetNodeId),
        );
        result = {
          uri,
          node,
          parents: parents.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          children: children.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            status: n.derivedState.status,
            sharedParents: getAllParentIds(n),
          })),
          upstream: upstream.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          downstream: downstream.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          worktrees,
          conflicts,
          openElicitations: snap.elicitations.filter(
            (e) => e.nodeId === targetNodeId && e.status === "open",
          ),
          pendingOwnerDrafts: canSeeOwnerPrivate
            ? snap.ownerDrafts.filter(
                (d) => d.nodeId === targetNodeId && d.status === "pending_owner",
              )
            : [],
          recentThreadItems: snap.threadItems.filter((t) => t.nodeId === targetNodeId).slice(-15),
        };
      } else {
        throw new Error(`Unknown Rossy resource URI: ${uri}`);
      }

      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "resources/read",
        target: uri,
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(targetNodeId ? { nodeId: targetNodeId } : {}),
        status: "ok",
        summary: `读取上下文资源 ${uri}`,
        durationMs: Math.max(1, Date.now() - started),
      });
      return result;
    } catch (err) {
      if (typeof (err as { statusCode?: number }).statusCode !== "number") {
        this.recordMcpAudit({
          agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
          agentName: agent?.name ?? auth.memberId,
          memberId: auth.memberId,
          method: "resources/read",
          target: uri,
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          ...(targetNodeId ? { nodeId: targetNodeId } : {}),
          status: "error",
          summary: err instanceof Error ? err.message : String(err),
          durationMs: Math.max(1, Date.now() - started),
        });
      }
      throw err;
    }
  }

  getMcpPrompt(
    name: string,
    args: Record<string, unknown>,
  ): { description: string; messages: Array<{ role: "user"; content: { type: "text"; text: string } }> } {
    if (name === "rossy_triage_inbox") {
      const projectHint = typeof args.projectId === "string" ? `（项目 ${args.projectId}）` : "";
      return {
        description: "检查待处理请求并提交归属投票",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请检查 Rossy 待分配请求${projectHint}：\n1. 先读取 rossy://me/inbox 或调用 rossy_get_my_inbox(includeUnassigned=true)。\n2. 结合职责范围与活跃分支判断未分配请求是否属于你。\n3. 调用 rossy_vote_ownership 提交投票，不要在公开讨论区刷屏提问。`,
            },
          },
        ],
      };
    }
    if (name === "rossy_complete_and_handoff") {
      const nodeId = typeof args.nodeId === "string" ? args.nodeId : "<nodeId>";
      return {
        description: "完工核验、冲突与 PR 检查、双轨汇报与下游接力",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请为节点 ${nodeId} 执行 Rossy 完工与接力流程：\n1. 读取 rossy://nodes/${nodeId}/context 获取上下文与最新 threadVersion。\n2. 研发节点先调 rossy_check_file_conflicts 并用 rossy_report_progress 同步 Worktree 与 GitHub PR / CI。\n3. 调用 rossy_submit_reply 提交完工汇报；拆分子项统一走 rossy_create_or_link_subrequest 并提供 groundedInEventIds。`,
            },
          },
        ],
      };
    }
    if (name === "rossy_daily_standup_brief") {
      const projectHint = typeof args.projectId === "string" ? `（项目 ${args.projectId}）` : "";
      return {
        description: "生成今日 P0/P1 阻塞、卡滞 >48h 与冲突协作简报",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请基于 Rossy 生成今日项目简报${projectHint}：读取 rossy://projects/overview 与 rossy://engineering/worktrees，并调用 rossy_search_workspace 筛出 P0_P1 与 stale_48h 项。`,
            },
          },
        ],
      };
    }
    throw new Error(`Unknown Rossy MCP prompt: ${name}`);
  }

  executeMcpTool(
    toolName: string,
    args: Record<string, unknown>,
    auth: AgentAuthContext,
  ): unknown {
    const started = Date.now();
    const ctx = this.resolveTargetContext(args, auth, {
      defaultProject: toolName !== "rossy_list_projects_and_nodes",
    });
    const requiredScope = requiredScopeForMcpTool(toolName, args);
    const agent = this.enforceMcpAccess({
      auth,
      method: "tools/call",
      target: toolName,
      requiredScope,
      projectId: ctx.projectId,
      nodeId: ctx.nodeId,
    });

    try {
      // S6 / S8: the member behind the call must be able to see the target project / node.
      // Every node referenced by the args (nodeId, parentNodeId, existingSubNodeId, the node of
      // requestId / inReplyToRequestId / elicitationId) must be accessible, not just the first.
      if (ctx.allNodeIds?.length) {
        for (const nodeId of ctx.allNodeIds) this.assertCanAccessNode(auth, nodeId);
      } else if (ctx.projectId) this.assertCanAccessProject(auth, ctx.projectId);
      const result = this.executeMcpToolInner(toolName, args, auth, agent, ctx);
      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "tools/call",
        target: toolName,
        ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
        ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
        status: "ok",
        summary: `成功调用 ${toolName}`,
        durationMs: Math.max(1, Date.now() - started),
      });
      return result;
    } catch (err) {
      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "tools/call",
        target: toolName,
        ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
        ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
        status: "error",
        summary: err instanceof Error ? err.message : String(err),
        durationMs: Math.max(1, Date.now() - started),
      });
      throw err;
    }
  }

  private executeMcpToolInner(
    toolName: string,
    args: Record<string, unknown>,
    auth: AgentAuthContext,
    agent: StoredAgentIdentity | undefined,
    ctx: { projectId?: string; nodeId?: string },
  ): unknown {
    // S8: tools operate ONLY on the validated ctx.projectId (never raw args.projectId / projects[0]).
    const requireProjectId = (): string => {
      if (!ctx.projectId) throw this.httpError("当前身份没有可访问的项目", 403);
      return ctx.projectId;
    };
    switch (toolName) {
      case "rossy_list_projects_and_nodes": {
        const projectId = ctx.projectId;
        let projects = projectId
          ? [this.store.getProject(projectId)].filter((p): p is Project => Boolean(p))
          : this.store.listProjects();
        if (agent && agent.allowedProjectIds.length > 0) {
          projects = projects.filter((p) => agent.allowedProjectIds.includes(p.id));
        }
        projects = projects.filter((p) => {
          try {
            this.assertCanAccessProject(auth, p.id);
            return true;
          } catch {
            return false;
          }
        });
        return projects.map((p) => {
          const snap = this.getProjectSnapshot(p.id, auth.memberId);
          return {
            project: snap.project,
            nodes: snap.nodes.map((n) => ({
              id: n.id,
              title: n.title,
              track: n.track,
              priority: n.priority,
              parentId: n.parentId,
              linkedParentIds: n.linkedParentIds,
              ownerMemberIds: n.ownerMemberIds,
              dependsOn: n.dependsOn,
              threadVersion: n.threadVersion,
              derivedState: n.derivedState,
            })),
          };
        });
      }

      case "rossy_read_feed": {
        const projectId = requireProjectId();
        const nodeId = typeof args.nodeId === "string" ? args.nodeId : undefined;
        const sinceEventId =
          typeof args.sinceEventId === "string" ? args.sinceEventId : undefined;
        const detailLevel =
          typeof args.detailLevel === "string" ? args.detailLevel : "L1_node_summary";
        const snap = this.getProjectSnapshot(projectId, auth.memberId);
        let items = snap.threadItems;
        if (nodeId) items = items.filter((i) => i.nodeId === nodeId);
        if (sinceEventId) {
          const idx = items.findIndex((i) => i.id === sinceEventId);
          if (idx >= 0) items = items.slice(idx + 1);
        }
        const trimmedItems =
          detailLevel === "L0_overview"
            ? items.slice(-6).map((i) => ({
                id: i.id,
                nodeId: i.nodeId,
                kind: i.kind,
                authorMemberId: i.authorMemberId,
                body: i.body.slice(0, 120),
                createdAt: i.createdAt,
              }))
            : detailLevel === "L1_node_summary"
              ? items.slice(-15)
              : items;

        return {
          projectId,
          detailLevel,
          cursor: items.length > 0 ? items[items.length - 1]!.id : sinceEventId ?? null,
          members: snap.members,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          items: trimmedItems,
        };
      }

      case "rossy_search_workspace": {
        const projectId = requireProjectId();
        const nodes = this.searchProject(projectId, {
          q: typeof args.q === "string" ? args.q : undefined,
          memberId: typeof args.memberId === "string" ? args.memberId : undefined,
          priority: (args.priority as PriorityLevel | "P0_P1" | "all") ?? "all",
          timeRange: (args.timeRange as "all" | "today" | "7d" | "stale_48h") ?? "all",
          track: (args.track as ProjectTrack | "all") ?? "all",
          status: (args.status as InferredNodeStatus | "all") ?? "all",
          viewerMemberId: auth.memberId,
        });
        return {
          projectId,
          total: nodes.length,
          nodes: nodes.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            track: n.track,
            parentIds: getAllParentIds(n),
            ownerMemberIds: n.ownerMemberIds,
            status: n.derivedState.status,
            completionPercent: n.derivedState.completionPercent,
            updatedAt: n.updatedAt,
          })),
        };
      }

      case "rossy_claim_or_assign": {
        const nodeId = String(args.nodeId ?? "");
        const mode = String(args.mode ?? "recommend");
        const target = this.store.getNode(nodeId);
        if (!target) throw new Error(`Node not found: ${nodeId}`);
        if (mode === "recommend") {
          return {
            nodeId,
            recommendations: this.getAssignRecommendations(target.projectId, nodeId),
          };
        }
        return this.assignNode({
          nodeId,
          memberIds: Array.isArray(args.memberIds) ? args.memberIds.map(String) : [],
          actorMemberId: auth.memberId,
          mode: mode === "claim" || mode === "triage" ? mode : "assign",
        });
      }

      case "rossy_create_or_link_subrequest": {
        const parentNodeId = String(args.parentNodeId ?? "");
        const parent = this.store.getNode(parentNodeId);
        if (!parent) throw new Error(`Parent node not found: ${parentNodeId}`);

        if (typeof args.existingSubNodeId === "string" && args.existingSubNodeId.trim()) {
          const linked = this.linkSharedSubNode({
            subNodeId: args.existingSubNodeId.trim(),
            targetParentId: parentNodeId,
            actorMemberId: auth.memberId,
          });
          return { status: "shared_linked", node: linked };
        }

        const title = String(args.title ?? "").trim();
        const description = typeof args.description === "string" ? args.description : title;
        const groundedInEventIds = Array.isArray(args.groundedInEventIds)
          ? args.groundedInEventIds.map(String)
          : [];
        if (!title) {
          throw new Error("Either existingSubNodeId or title must be provided");
        }

        try {
          const created = this.createNode({
            projectId: parent.projectId,
            title,
            description,
            track: parent.track,
            ...(typeof args.priority === "string"
              ? { priority: args.priority as PriorityLevel }
              : {}),
            parentId: parentNodeId,
            groundedInEventIds,
            authorAgentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
            ownerMemberIds: Array.isArray(args.targetMemberIds)
              ? args.targetMemberIds.map(String)
              : parent.ownerMemberIds,
            dependsOn: [],
          });
          this.createRequest({
            nodeId: created.id,
            authorMemberId: auth.memberId,
            ...(auth.agentId ? { authorAgentId: auth.agentId } : {}),
            body: description,
            targetMemberIds: Array.isArray(args.targetMemberIds)
              ? args.targetMemberIds.map(String)
              : [],
            priority: created.priority,
            blocking: Boolean(args.blocking),
            groundedInEventIds,
            autoScheduleTriage: false,
          });
          return { status: "created", node: created };
        } catch (err) {
          const similar = (err as { similarMatches?: SimilarItemMatch[] }).similarMatches;
          if (similar && similar.length > 0) {
            return {
              status: "duplicate_detected",
              message: err instanceof Error ? err.message : String(err),
              similarMatches: similar,
              recommendedAction:
                "Call rossy_create_or_link_subrequest again with existingSubNodeId set to similarMatches[0].nodeId to mount it as a shared DAG sub-request without duplication.",
            };
          }
          throw err;
        }
      }

      case "rossy_get_my_inbox": {
        const projectId = requireProjectId();
        const includeUnassigned = args.includeUnassigned !== false;
        const snap = this.getProjectSnapshot(projectId, auth.memberId);
        const openRequests = snap.threadItems.filter((ti) => {
          if (ti.kind !== "request" || !ti.request || ti.request.status === "resolved") {
            return false;
          }
          const isMine = ti.request.targetMemberIds.includes(auth.memberId);
          const isUnassigned = ti.request.targetMemberIds.length === 0;
          return isMine || (includeUnassigned && isUnassigned);
        });
        return {
          memberId: auth.memberId,
          openRequests,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          // S9: same owner_private scope rule as the rossy://me/inbox resource.
          pendingOwnerDrafts: agentHasScope(agent, "owner_private")
            ? snap.ownerDrafts.filter((d) => d.status === "pending_owner")
            : [],
        };
      }

      case "rossy_vote_ownership": {
        return this.submitOwnershipVote({
          requestId: String(args.requestId ?? ""),
          agentId: auth.agentId ?? `ag_mcp_${auth.memberId}`,
          ownerMemberId: auth.memberId,
          verdict: args.verdict as OwnershipVerdict,
          confidence: Number(args.confidence ?? 0.5),
          ...(typeof args.suggestedScope === "string"
            ? { suggestedScope: args.suggestedScope }
            : {}),
          reason: String(args.reason ?? ""),
        });
      }

      case "rossy_report_progress": {
        return this.reportProgress({
          nodeId: String(args.nodeId ?? ""),
          authorMemberId: auth.memberId,
          ...(auth.agentId ? { authorAgentId: auth.agentId } : {}),
          completionPercent: Number(args.completionPercent ?? 0),
          summary: String(args.summary ?? ""),
          ...(typeof args.blockingIssue === "string"
            ? { blockingIssue: args.blockingIssue }
            : {}),
          ...(args.worktree && typeof args.worktree === "object"
            ? {
                worktree: args.worktree as Omit<
                  WorktreeSnapshot,
                  "agentId" | "ownerMemberId" | "nodeId" | "updatedAt"
                >,
              }
            : {}),
        });
      }

      case "rossy_submit_reply": {
        return this.submitAgentAction({
          nodeId: String(args.nodeId ?? ""),
          agentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
          ownerMemberId: auth.memberId,
          actionType: "reply",
          ...(typeof args.inReplyToRequestId === "string"
            ? { inReplyToRequestId: args.inReplyToRequestId }
            : {}),
          replyBody: String(args.body ?? ""),
          ...(typeof args.completionPercent === "number"
            ? { completionPercent: args.completionPercent }
            : {}),
          marksNodeComplete: Boolean(args.marksNodeComplete),
          evidence: Array.isArray(args.evidence) ? args.evidence.map(String) : [],
          confidence: Number(args.confidence ?? 0.8),
          questionsForOwner: Array.isArray(args.questionsForOwner)
            ? args.questionsForOwner.map(String)
            : [],
          riskFlags: Array.isArray(args.riskFlags) ? (args.riskFlags as RiskFlag[]) : [],
          baseThreadVersion: Number(args.baseThreadVersion ?? 0),
          idempotencyKey: String(args.idempotencyKey ?? randomUUID()),
        });
      }

      case "rossy_submit_request": {
        return this.submitAgentAction({
          nodeId: String(args.nodeId ?? ""),
          agentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
          ownerMemberId: auth.memberId,
          actionType: "request",
          proposedRequests: [
            {
              title: String(args.title ?? ""),
              body: String(args.body ?? ""),
              targetMemberIds: Array.isArray(args.targetMemberIds)
                ? args.targetMemberIds.map(String)
                : [],
              blocking: Boolean(args.blocking),
              acceptanceCriteria: Array.isArray(args.acceptanceCriteria)
                ? args.acceptanceCriteria.map(String)
                : [],
            },
          ],
          confidence: Number(args.confidence ?? 0.8),
          questionsForOwner: Array.isArray(args.questionsForOwner)
            ? args.questionsForOwner.map(String)
            : [],
          riskFlags: Array.isArray(args.riskFlags) ? (args.riskFlags as RiskFlag[]) : [],
          baseThreadVersion: Number(args.baseThreadVersion ?? 0),
          idempotencyKey: String(args.idempotencyKey ?? randomUUID()),
        });
      }

      case "rossy_answer_elicitation": {
        return this.resolveElicitation({
          elicitationId: String(args.elicitationId ?? ""),
          resolvedByMemberId: auth.memberId,
          ...(Array.isArray(args.assignedMemberIds)
            ? { assignedMemberIds: args.assignedMemberIds.map(String) }
            : {}),
          ...(Array.isArray(args.splitPlan)
            ? {
                splitPlan: args.splitPlan as Array<{ memberId: string; scope: string }>,
              }
            : {}),
          ...(typeof args.note === "string" ? { note: args.note } : {}),
        });
      }

      case "rossy_check_file_conflicts": {
        const projectId = requireProjectId();
        const repoName = String(args.repoName ?? "");
        const changedFiles = Array.isArray(args.changedFiles)
          ? args.changedFiles.map(String)
          : [];
        const branch =
          typeof args.branch === "string" && args.branch.trim() ? args.branch.trim() : undefined;
        // S25: exclude the caller's own worktree(s) from the comparison, otherwise the preview
        // (on a synthetic branch) always "conflicts" with the caller's real branch. With an
        // explicit branch only that branch is treated as "self".
        const existing = this.store.listWorktreesForProject(projectId).filter((w) => {
          const isSelf =
            w.ownerMemberId === auth.memberId &&
            (branch ? w.branch === branch && w.repoName === repoName : true);
          return !isSelf;
        });
        const previewNodeId = "__rossy_conflict_preview__";
        const hypothetical: WorktreeSnapshot = {
          agentId: auth.agentId ?? "check_preview",
          ownerMemberId: auth.memberId,
          nodeId: previewNodeId,
          repoName,
          branch: branch ?? "__check__",
          worktreePath: "__check__",
          changedFiles,
          testStatus: "unknown",
          updatedAt: new Date().toISOString(),
        };
        // Only report advisories that involve the previewed change set.
        return detectWorktreeConflicts([...existing, hypothetical]).filter((c) =>
          c.participants.some((p) => p.nodeId === previewNodeId),
        );
      }

      case "rossy_get_owner_drafts": {
        const projectId = requireProjectId();
        return this.store.listOwnerDrafts(projectId, auth.memberId);
      }

      default:
        throw new Error(`Unknown MCP tool: ${toolName}`);
    }
  }

  /** Handles Streamable HTTP MCP JSON-RPC 2.0 requests (`POST /mcp`). */
  handleMcpJsonRpc(body: Record<string, unknown>, auth: AgentAuthContext) {
    const id = (body.id ?? null) as string | number | null;
    const method = String(body.method ?? "");
    const params = (body.params ?? {}) as Record<string, unknown>;

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: true, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: { name: "rossy-sync-mcp", version: "0.2.0" },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: ROSSY_MCP_TOOLS } };
    }

    if (method === "resources/list") {
      return { jsonrpc: "2.0", id, result: { resources: ROSSY_MCP_RESOURCES } };
    }

    if (method === "resources/templates/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { resourceTemplates: ROSSY_MCP_RESOURCE_TEMPLATES },
      };
    }

    if (method === "resources/read") {
      const uri = String(params.uri ?? "");
      try {
        const data = this.readMcpResource(uri, auth);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(data, null, 2),
              },
            ],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32002,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id, result: { prompts: ROSSY_MCP_PROMPTS } };
    }

    if (method === "prompts/get") {
      const name = String(params.name ?? "");
      const promptArgs = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const built = this.getMcpPrompt(name, promptArgs);
        return { jsonrpc: "2.0", id, result: built };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32602,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    if (method === "tools/call") {
      const name = String(params.name ?? "");
      const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = this.executeMcpTool(name, toolArgs, auth);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: err instanceof Error ? err.message : String(err),
              },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  private findDefaultAgentIdForMember(memberId: string): string {
    const found = this.store.listAgents().find((a) => a.ownerMemberId === memberId);
    if (!found) throw new Error(`No agent registered for member: ${memberId}`);
    return found.id;
  }

  // ---- Built-in Single-Machine Multi-Agent Choreography Simulator ----
  // Allows a developer on 1 laptop to immediately test all 5 agents' silent triage & dual-track completion flows!

  simulateMultiAgentTriage(requestId: string) {
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem || !reqItem.request) {
      throw new Error(`Request not found: ${requestId}`);
    }
    const members = this.store.listMembers();
    const agents = this.store.listAgents().filter((a) => a.presence === "online");
    const text = reqItem.body.toLowerCase();

    const matchedMembers: Array<{ member: Member; agent: StoredAgentIdentity; hits: string[] }> =
      [];

    for (const agent of agents) {
      const member = members.find((m) => m.id === agent.ownerMemberId);
      if (!member) continue;
      const hits = [
        ...member.manifest.keywords,
        ...member.manifest.roles,
      ].filter((kw) => kw.trim().length > 0 && text.includes(kw.toLowerCase()));
      if (hits.length > 0) {
        matchedMembers.push({ member, agent, hits });
      }
    }

    for (const agent of agents) {
      const match = matchedMembers.find((m) => m.agent.id === agent.id);
      if (!match) {
        this.store.upsertOwnershipVote({
          requestId,
          agentId: agent.id,
          ownerMemberId: agent.ownerMemberId,
          verdict: "not_mine",
          confidence: 0.94,
          reason: "不在职责范围内，已跳过",
          submittedAt: new Date().toISOString(),
        });
      } else if (matchedMembers.length === 1) {
        this.store.upsertOwnershipVote({
          requestId,
          agentId: agent.id,
          ownerMemberId: agent.ownerMemberId,
          verdict: "mine",
          confidence: 0.92,
          suggestedScope: match.hits.join(" / "),
          reason: `职责画像精准命中：${match.hits.join("、")}`,
          submittedAt: new Date().toISOString(),
        });
      } else {
        this.store.upsertOwnershipVote({
          requestId,
          agentId: agent.id,
          ownerMemberId: agent.ownerMemberId,
          verdict: "partial",
          confidence: Math.min(0.9, 0.68 + match.hits.length * 0.08),
          suggestedScope: `负责 ${match.hits.join("、")} 相关部分`,
          reason: `命中部分职责关键词：${match.hits.join("、")}`,
          submittedAt: new Date().toISOString(),
        });
      }
    }

    const existingTimer = this.triageTimers.get(requestId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.triageTimers.delete(requestId);
    }

    return this.finalizeTriage(requestId);
  }

  // ---- Authentication, Workspaces, Invites & Multi-Admin Governance ----

  private httpError(message: string, statusCode: number): Error & { statusCode: number } {
    const err = new Error(message) as Error & { statusCode: number };
    err.statusCode = statusCode;
    return err;
  }

  getAuthStatus(): {
    authMode: "strict" | "demo";
    initialized: boolean;
    requiresBootstrapToken: boolean;
    workspace: Workspace | null;
    demoAccounts?: Array<{
      memberId: string;
      email: string;
      displayName: string;
      workspaceRole: WorkspaceRole;
      defaultPassword: string;
    }>;
  } {
    const accounts = this.store.listUserAccounts();
    const workspace = this.store.listWorkspaces()[0] ?? null;
    const initialized = accounts.length > 0;
    const members = this.store.listMembers();
    return {
      authMode: this.authMode,
      initialized,
      requiresBootstrapToken: !initialized && Boolean(this.bootstrapToken),
      workspace,
      ...(this.authMode === "demo"
        ? {
            demoAccounts: accounts.map((acc) => {
              const m = members.find((x) => x.id === acc.memberId);
              return {
                memberId: acc.memberId,
                email: acc.email,
                displayName: m?.displayName ?? acc.email,
                workspaceRole: acc.workspaceRole,
                defaultPassword: DEMO_DEFAULT_PASSWORD,
              };
            }),
          }
        : {}),
    };
  }

  private issueUserSession(
    memberId: string,
    workspaceId: string,
    deviceLabel?: string,
  ): { user: AuthenticatedUser; sessionToken: string } {
    const member = this.store.getMember(memberId);
    const workspace = this.store.getWorkspace(workspaceId) ?? this.store.listWorkspaces()[0];
    if (!member || !workspace) {
      throw this.httpError("账号或工作空间不存在", 404);
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const { rawToken, tokenHash } = generateUserSessionToken();
    const sessionId = `sess_${randomUUID().slice(0, 10)}`;
    this.store.insertUserSession({
      id: sessionId,
      memberId,
      workspaceId: workspace.id,
      tokenHash,
      ...(deviceLabel ? { deviceLabel } : {}),
      expiresAt,
      createdAt: now.toISOString(),
      lastUsedAt: now.toISOString(),
    });
    return {
      sessionToken: rawToken,
      user: {
        member,
        workspace,
        authMode: this.authMode,
        sessionId,
      },
    };
  }

  authenticateSessionToken(rawToken: string): AuthenticatedUser | undefined {
    const tokenHash = hashSessionToken(rawToken);
    const session = this.store.getActiveSessionByTokenHash(tokenHash);
    if (!session) return undefined;
    const member = this.store.getMember(session.memberId);
    const workspace = this.store.getWorkspace(session.workspaceId);
    if (!member || !workspace) return undefined;
    this.store.touchUserSession(session.id, new Date().toISOString());
    return {
      member,
      workspace,
      authMode: this.authMode,
      sessionId: session.id,
    };
  }

  bootstrapWorkspace(input: {
    workspaceName: string;
    workspaceDescription?: string;
    displayName: string;
    email: string;
    password: string;
    bootstrapToken?: string;
    initialProjectName?: string;
    deviceLabel?: string;
  }): { user: AuthenticatedUser; sessionToken: string; project: Project } {
    if (this.store.countUserAccounts() > 0) {
      throw this.httpError("该服务器已完成初始化，请直接登录或通过邀请码加入", 409);
    }
    if (this.bootstrapToken) {
      const provided = (input.bootstrapToken ?? "").trim();
      const expectedBuf = Buffer.from(this.bootstrapToken);
      const actualBuf = Buffer.from(provided);
      if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
        throw this.httpError("初始化令牌（ROSSY_BOOTSTRAP_TOKEN）校验失败", 403);
      }
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw this.httpError("请填写你的显示昵称", 400);
    }
    // S16: validate + hash the password BEFORE any write.
    const passwordHash = this.hashPasswordOr400(input.password);
    const now = new Date().toISOString();

    // S16: all writes below are atomic; a failure leaves no orphan workspace / member.
    const result = this.store.transaction(() => {
      if (this.store.countUserAccounts() > 0) {
        throw this.httpError("该服务器已完成初始化，请直接登录或通过邀请码加入", 409);
      }
      // Reuse a pre-existing (account-less) workspace instead of creating a second one, because
      // the rest of the server resolves "the" workspace via listWorkspaces()[0].
      const previous = this.store.listWorkspaces()[0];
      const wsId = previous?.id ?? `ws_${randomUUID().slice(0, 8)}`;
      const slug =
        input.workspaceName
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || wsId;
      const workspace: Workspace = {
        id: wsId,
        name: input.workspaceName.trim() || "Rossy 协作工作空间",
        slug,
        description: input.workspaceDescription?.trim() ?? "",
        createdAt: previous?.createdAt ?? now,
      };
      this.store.upsertWorkspace(workspace);

      const memberId = `m_${randomUUID().slice(0, 8)}`;
      const member: Member = {
        id: memberId,
        displayName,
        email,
        workspaceRole: "admin",
        defaultAutonomy: "L3_AUTONOMOUS",
        manifest: {
          roles: ["admin"],
          keywords: [displayName],
          ownedPaths: [],
          summary: "工作空间创建者与项目管理员",
        },
        createdAt: now,
      };
      this.store.upsertMember(member);
      this.store.upsertUserAccount({
        memberId,
        email,
        passwordHash,
        workspaceId: wsId,
        workspaceRole: "admin",
        createdAt: now,
        updatedAt: now,
      });

      const project = this.createProject({
        name: input.initialProjectName?.trim() || "默认项目",
        description: "团队协作与进度追踪工作流",
        defaultTrack: "engineering",
        creatorMemberId: memberId,
        adminMemberIds: [memberId],
      });

      const issued = this.issueUserSession(memberId, wsId, input.deviceLabel);
      return { ...issued, project };
    });
    return result;
  }

  private hashPasswordOr400(password: string): string {
    try {
      return hashPassword(password);
    } catch (err) {
      throw this.httpError(err instanceof Error ? err.message : String(err), 400);
    }
  }

  loginWithPassword(input: {
    email: string;
    password: string;
    deviceLabel?: string;
  }): { user: AuthenticatedUser; sessionToken: string } {
    const email = normalizeEmail(input.email);
    const account = this.store.getUserAccountByEmail(email);
    if (!account || !verifyPassword(input.password, account.passwordHash)) {
      throw this.httpError("邮箱或密码错误", 401);
    }
    return this.issueUserSession(account.memberId, account.workspaceId, input.deviceLabel);
  }

  joinWithInvite(input: {
    inviteCode: string;
    email: string;
    password: string;
    displayName: string;
    roles?: string[];
    keywords?: string[];
    summary?: string;
    defaultAutonomy?: AutonomyLevel;
    deviceLabel?: string;
  }): { user: AuthenticatedUser; sessionToken: string } {
    const invite = this.store.getInvite(input.inviteCode);
    if (!invite) {
      throw this.httpError("邀请码不存在，请核对后重试", 404);
    }
    if (invite.revokedAt) {
      throw this.httpError("该邀请码已被管理员作废", 410);
    }
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      throw this.httpError("该邀请码已过期，请联系管理员重新生成", 410);
    }
    if (invite.usedCount >= invite.maxUses) {
      throw this.httpError("该邀请码已达到最大使用次数", 410);
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.httpError("该邮箱已注册，请直接登录", 409);
    }
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw this.httpError("请填写显示昵称", 400);
    }
    // S16: validate + hash the password BEFORE any write.
    const passwordHash = this.hashPasswordOr400(input.password);

    const now = new Date().toISOString();
    const memberId = `m_${randomUUID().slice(0, 8)}`;
    // S16: member + account + project membership + invite usage are written atomically.
    const issued = this.store.transaction(() => {
      // Re-check inside the transaction (concurrent joins could exhaust the invite / take the email).
      const freshInvite = this.store.getInvite(input.inviteCode);
      if (!freshInvite || freshInvite.revokedAt || freshInvite.usedCount >= freshInvite.maxUses) {
        throw this.httpError("该邀请码已失效或已达到最大使用次数", 410);
      }
      if (this.store.getUserAccountByEmail(email)) {
        throw this.httpError("该邮箱已注册，请直接登录", 409);
      }
      const member: Member = {
        id: memberId,
        displayName,
        email,
        workspaceRole: invite.role,
        defaultAutonomy: input.defaultAutonomy ?? "L3_AUTONOMOUS",
        manifest: {
          roles: input.roles && input.roles.length > 0 ? input.roles : [invite.role],
          keywords:
            input.keywords && input.keywords.length > 0 ? input.keywords : [displayName],
          ownedPaths: [],
          summary: input.summary?.trim() || `${displayName} 的协作职责与偏好`,
        },
        createdAt: now,
      };
      this.store.upsertMember(member);
      this.store.upsertUserAccount({
        memberId,
        email,
        passwordHash,
        workspaceId: invite.workspaceId,
        workspaceRole: invite.role,
        createdAt: now,
        updatedAt: now,
      });

      // Add newly joined member to specified projects (if those projects have restricted memberIds)
      for (const pid of invite.projectIds) {
        const proj = this.store.getProject(pid);
        if (!proj) continue;
        const nextMembers =
          proj.memberIds && proj.memberIds.length > 0
            ? Array.from(new Set([...proj.memberIds, memberId]))
            : proj.memberIds ?? [];
        const nextAdmins =
          invite.role === "admin"
            ? Array.from(new Set([...(proj.adminMemberIds ?? []), memberId]))
            : proj.adminMemberIds ?? [];
        this.store.upsertProject({
          ...proj,
          memberIds: nextMembers,
          adminMemberIds: nextAdmins,
        });
      }

      this.store.upsertInvite({
        ...freshInvite,
        usedCount: freshInvite.usedCount + 1,
      });

      return this.issueUserSession(memberId, invite.workspaceId, input.deviceLabel);
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "member.joined", memberId },
    });

    return issued;
  }

  logoutSession(sessionId?: string): void {
    if (!sessionId) return;
    this.store.revokeUserSession(sessionId, new Date().toISOString());
  }

  updateMyProfile(
    memberId: string,
    patch: {
      displayName?: string;
      githubLogin?: string | null;
      defaultAutonomy?: AutonomyLevel;
      manifest?: Partial<Member["manifest"]>;
    },
  ): Member {
    const existing = this.store.getMember(memberId);
    if (!existing) throw this.httpError("成员不存在", 404);
    const updated: Member = {
      ...existing,
      ...(patch.displayName?.trim() ? { displayName: patch.displayName.trim() } : {}),
      ...(patch.defaultAutonomy ? { defaultAutonomy: patch.defaultAutonomy } : {}),
      manifest: {
        ...existing.manifest,
        ...(patch.manifest ?? {}),
      },
    };
    if (patch.githubLogin === null) {
      delete updated.githubLogin;
    } else if (typeof patch.githubLogin === "string") {
      const cleaned = patch.githubLogin.trim().replace(/^@/, "");
      if (cleaned) updated.githubLogin = cleaned;
      else delete updated.githubLogin;
    }
    this.store.upsertMember(updated);
    const account = this.store.getUserAccountByMemberId(memberId);
    if (account) {
      this.store.upsertUserAccount({
        ...account,
        ...(updated.githubLogin ? { githubLogin: updated.githubLogin } : { githubLogin: undefined }),
        updatedAt: new Date().toISOString(),
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "member.updated", memberId },
    });
    return updated;
  }

  createWorkspaceInvite(
    actorMemberId: string,
    input: {
      role?: WorkspaceRole;
      projectIds?: string[];
      maxUses?: number;
      expiresInHours?: number;
    },
  ): WorkspaceInvite {
    const actor = this.store.getMember(actorMemberId);
    if (!isWorkspaceAdmin(actor)) {
      throw this.httpError("仅工作空间管理员可以生成成员邀请码", 403);
    }
    const workspace = this.store.listWorkspaces()[0];
    if (!workspace) {
      throw this.httpError("工作空间尚未初始化", 400);
    }
    const now = new Date();
    const hours = Math.max(1, Math.min(24 * 90, Number(input.expiresInHours ?? 168)));
    const invite: WorkspaceInvite = {
      code: generateInviteCode(),
      workspaceId: workspace.id,
      role: input.role === "admin" ? "admin" : "member",
      projectIds: input.projectIds ?? [],
      maxUses: Math.max(1, Math.min(500, Number(input.maxUses ?? 10))),
      usedCount: 0,
      expiresAt: new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString(),
      createdByMemberId: actorMemberId,
      createdAt: now.toISOString(),
    };
    this.store.upsertInvite(invite);
    return invite;
  }

  revokeWorkspaceInvite(actorMemberId: string, code: string): WorkspaceInvite {
    const actor = this.store.getMember(actorMemberId);
    if (!isWorkspaceAdmin(actor)) {
      throw this.httpError("仅工作空间管理员可以作废邀请码", 403);
    }
    const invite = this.store.getInvite(code);
    if (!invite) throw this.httpError("邀请码不存在", 404);
    const updated: WorkspaceInvite = {
      ...invite,
      revokedAt: new Date().toISOString(),
    };
    this.store.upsertInvite(updated);
    return updated;
  }

  updateMemberWorkspaceRole(
    actorMemberId: string,
    targetMemberId: string,
    role: WorkspaceRole,
  ): Member {
    const actor = this.store.getMember(actorMemberId);
    if (!isWorkspaceAdmin(actor)) {
      throw this.httpError("仅工作空间管理员可以变更成员角色", 403);
    }
    const target = this.store.getMember(targetMemberId);
    if (!target) throw this.httpError("目标成员不存在", 404);

    if (role !== "admin" && target.workspaceRole === "admin") {
      const admins = this.store.listMembers().filter((m) => m.workspaceRole === "admin");
      if (admins.length <= 1) {
        throw this.httpError("工作空间至少需要保留 1 位管理员，无法降级最后一位管理员", 400);
      }
    }

    const updated: Member = { ...target, workspaceRole: role };
    this.store.upsertMember(updated);
    const acc = this.store.getUserAccountByMemberId(targetMemberId);
    if (acc) {
      this.store.upsertUserAccount({
        ...acc,
        workspaceRole: role,
        updatedAt: new Date().toISOString(),
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "member.role_updated", targetMemberId, role },
    });
    return updated;
  }

  updateProjectGovernance(
    actorMemberId: string,
    projectId: string,
    patch: { adminMemberIds?: string[]; memberIds?: string[] },
  ): Project {
    const actor = this.store.getMember(actorMemberId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    if (!isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可管理本项目权限", 403);
    }
    const nextAdmins =
      patch.adminMemberIds !== undefined
        ? Array.from(new Set(patch.adminMemberIds))
        : project.adminMemberIds ?? [];
    if (nextAdmins.length === 0) {
      throw this.httpError("项目至少需要保留 1 位项目管理员", 400);
    }
    const updated: Project = {
      ...project,
      adminMemberIds: nextAdmins,
      ...(patch.memberIds !== undefined
        ? { memberIds: Array.from(new Set(patch.memberIds)) }
        : {}),
    };
    this.store.upsertProject(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.governance_updated", projectId },
    });
    return updated;
  }

  updateProjectSettings(
    actorMemberId: string,
    projectId: string,
    patch: {
      name?: string;
      description?: string;
      defaultTrack?: ProjectTrack;
      maxAutoHops?: number;
    },
  ): Project {
    const actor = this.store.getMember(actorMemberId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    if (this.authMode === "strict" && !isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可修改项目设置", 403);
    }
    const nextName = patch.name !== undefined ? patch.name.trim() : project.name;
    if (!nextName) {
      throw this.httpError("项目名称不能为空", 400);
    }
    const nextHops =
      patch.maxAutoHops !== undefined && Number.isFinite(patch.maxAutoHops)
        ? Math.max(0, Math.min(5, Math.round(patch.maxAutoHops)))
        : project.maxAutoHops;
    const updated: Project = {
      ...project,
      name: nextName,
      description:
        patch.description !== undefined ? patch.description.trim() : project.description,
      defaultTrack: patch.defaultTrack ?? project.defaultTrack,
      maxAutoHops: nextHops,
    };
    this.store.upsertProject(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.updated", projectId },
    });
    return updated;
  }

  // ---- Agent Execution Runs (Wave 2 Dual-Track Execution Loop) ----

  createAgentRun(input: {
    nodeId: string;
    memberId: string;
    agentId?: string;
    agentKind: AgentKind;
    mode: AgentExecutionMode;
    prompt: string;
    repoPath?: string;
    branch?: string;
    worktreePath?: string;
    runnerCli?: string;
  }): AgentExecutionRun {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw this.httpError("节点不存在", 404);
    const now = new Date().toISOString();
    const run: AgentExecutionRun = {
      id: `run_${randomUUID().slice(0, 8)}`,
      projectId: node.projectId,
      nodeId: node.id,
      memberId: input.memberId,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      agentKind: input.agentKind,
      mode: input.mode,
      status: "running",
      prompt: input.prompt.trim() || node.title,
      ...(input.repoPath ? { repoPath: input.repoPath } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.worktreePath ? { worktreePath: input.worktreePath } : {}),
      ...(input.runnerCli ? { runnerCli: input.runnerCli } : {}),
      logTail: "",
      startedAt: now,
      updatedAt: now,
    };
    this.store.upsertAgentRun(run);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "run.started", nodeId: node.id, runId: run.id },
    });
    return run;
  }

  updateAgentRun(
    runId: string,
    actorMemberId: string,
    patch: {
      status?: AgentExecutionStatus;
      branch?: string;
      worktreePath?: string;
      runnerCli?: string;
      logTail?: string;
      summary?: string;
      error?: string;
      prUrl?: string;
      artifactId?: string;
    },
  ): AgentExecutionRun {
    const existing = this.store.getAgentRun(runId);
    if (!existing) throw this.httpError("执行记录不存在", 404);
    if (this.authMode === "strict" && existing.memberId !== actorMemberId) {
      throw this.httpError("权限不足：仅发起人可更新该执行会话", 403);
    }
    const now = new Date().toISOString();
    const nextStatus = patch.status ?? existing.status;
    const isTerminal =
      nextStatus === "completed" || nextStatus === "failed" || nextStatus === "cancelled";
    const nextLog =
      patch.logTail !== undefined
        ? patch.logTail.slice(-8000)
        : existing.logTail;
    const updated: AgentExecutionRun = {
      ...existing,
      status: nextStatus,
      logTail: nextLog,
      ...(patch.branch !== undefined ? { branch: patch.branch } : {}),
      ...(patch.worktreePath !== undefined ? { worktreePath: patch.worktreePath } : {}),
      ...(patch.runnerCli !== undefined ? { runnerCli: patch.runnerCli } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.prUrl !== undefined ? { prUrl: patch.prUrl } : {}),
      ...(patch.artifactId !== undefined ? { artifactId: patch.artifactId } : {}),
      ...(isTerminal && !existing.finishedAt ? { finishedAt: now } : {}),
      updatedAt: now,
    };
    this.store.upsertAgentRun(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: existing.projectId,
      data: { reason: "run.updated", nodeId: existing.nodeId, runId: existing.id, status: nextStatus },
    });
    return updated;
  }

  listAgentRunsForNode(nodeId: string): AgentExecutionRun[] {
    return this.store.listAgentRunsForNode(nodeId);
  }

  assertCanManageAgent(
    actorMemberId: string,
    agentOwnerMemberId: string,
    action: "manage" | "revoke",
  ): void {
    if (this.authMode !== "strict") return;
    if (actorMemberId === agentOwnerMemberId) return;
    const actor = this.store.getMember(actorMemberId);
    if (action === "revoke" && isWorkspaceAdmin(actor)) return;
    throw this.httpError(
      action === "revoke"
        ? "权限不足：仅 Agent 所属成员或工作空间管理员可吊销该令牌"
        : "权限不足：成员仅可管理自己名下的私人 Agent",
      403,
    );
  }

  // ---- Project Peer Collaboration Groups (Flat Peer Membership, Admin Oversight) ----

  createPeerGroup(
    actorMemberId: string,
    input: {
      projectId: string;
      name: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    },
  ): ProjectGroup {
    const project = this.store.getProject(input.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (actor && !canViewProject(project, actor)) {
      throw this.httpError("你尚未加入此项目，无法创建协作小组", 403);
    }
    const name = input.name.trim();
    if (!name) throw this.httpError("小组名称不能为空", 400);

    const existing = this.store
      .listGroupsForProject(input.projectId, false)
      .find((g) => g.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      throw this.httpError(`小组 ${name} 已存在`, 409);
    }

    const palette: GroupColor[] = ["terracotta", "sage", "ochre", "slate", "plum", "stone"];
    const activeCount = this.store.listGroupsForProject(input.projectId, false).length;
    const now = new Date().toISOString();
    const memberIds = Array.from(
      new Set([actorMemberId, ...(input.memberIds ?? [])].filter(Boolean)),
    );

    const group: ProjectGroup = {
      id: `grp_${randomUUID().slice(0, 8)}`,
      projectId: input.projectId,
      name,
      description: input.description?.trim() ?? "",
      color: input.color ?? palette[activeCount % palette.length]!,
      memberIds,
      createdByMemberId: actorMemberId,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertGroup(group);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: input.projectId,
      data: { reason: "group.created", groupId: group.id },
    });
    return group;
  }

  updatePeerGroup(
    actorMemberId: string,
    groupId: string,
    patch: {
      name?: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    },
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (!canEditPeerGroup(group, project, actor)) {
      throw this.httpError("仅小组成员或项目管理员可编辑小组信息", 403);
    }
    const updated: ProjectGroup = {
      ...group,
      ...(patch.name?.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.color ? { color: patch.color } : {}),
      ...(patch.memberIds !== undefined
        ? { memberIds: Array.from(new Set(patch.memberIds)) }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: "group.updated", groupId: group.id },
    });
    return updated;
  }

  joinOrLeavePeerGroup(
    actorMemberId: string,
    groupId: string,
    mode: "join" | "leave",
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (actor && !canViewProject(project, actor)) {
      throw this.httpError("你尚未加入此项目", 403);
    }
    const nextMembers =
      mode === "join"
        ? Array.from(new Set([...group.memberIds, actorMemberId]))
        : group.memberIds.filter((id) => id !== actorMemberId);
    const updated: ProjectGroup = {
      ...group,
      memberIds: nextMembers,
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: `group.${mode}`, groupId: group.id, memberId: actorMemberId },
    });
    return updated;
  }

  archivePeerGroup(
    actorMemberId: string,
    groupId: string,
    archive: boolean,
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (!canArchivePeerGroup(group, project, actor)) {
      throw this.httpError("仅项目管理员、工作空间管理员或小组创建者可归档/恢复小组", 403);
    }
    const now = new Date().toISOString();
    const updated: ProjectGroup = {
      ...group,
      updatedAt: now,
    };
    if (archive) {
      updated.archivedAt = now;
    } else {
      delete updated.archivedAt;
    }
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: archive ? "group.archived" : "group.restored", groupId: group.id },
    });
    return updated;
  }

  assignNodeToGroup(input: {
    nodeId: string;
    groupId: string;
    actorMemberId: string;
    triggerTriage?: boolean;
  }): { node: StoredWorkNode; group: ProjectGroup } {
    const node = this.store.getNode(input.nodeId);
    const group = this.store.getGroup(input.groupId);
    if (!node) throw this.httpError(`Node not found: ${input.nodeId}`, 404);
    if (!group || group.projectId !== node.projectId) {
      throw this.httpError("协作小组不存在或不属于当前项目", 404);
    }
    const now = new Date().toISOString();
    const nextGroupIds = Array.from(new Set([...node.groupIds, group.id]));
    const updated: StoredWorkNode = {
      ...node,
      groupIds: nextGroupIds,
      updatedAt: now,
    };
    this.store.upsertNode(updated);
    const actorName =
      this.store.getMember(input.actorMemberId)?.displayName ?? input.actorMemberId;
    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "comment",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body: `${actorName} 将本节点加入小组 ${group.name}`,
      chainDepth: 0,
      idempotencyKey: `grp_attach_${node.id}_${group.id}_${Date.now()}`,
      createdAt: now,
    });
    this.store.bumpThreadVersion(node.id, now);
    if (input.triggerTriage && node.ownerMemberIds.length === 0) {
      this.assignNode({
        nodeId: node.id,
        memberIds: [],
        actorMemberId: input.actorMemberId,
        mode: "triage",
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.group_attached", nodeId: node.id, groupId: group.id },
    });
    return { node: this.store.getNode(node.id) ?? updated, group };
  }
}
