import { CURRENT_ROSSY_PLUGIN_VERSION, canViewNode, canViewProject, deriveNodeStatus, detectWorktreeConflicts, findSimilarNodes, getAllParentIds, isProjectAdmin, recommendMembersForNode, type DerivedNodeState, type InferredNodeStatus, type MemberAssignRecommendation, type PriorityLevel, type PrivateDraft, type ProjectTrack, type SimilarItemMatch, type ThreadItem, type UnifiedElicitation, type WorktreeSnapshot } from "../../../../packages/protocol/src/index.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredWorkNode } from "../store.ts";
import type { EnrichedWorkNode, ProjectSnapshot, ProjectChangeEvent, ProjectChangesResponse, AgentAuthContext } from "./types.ts";
import type { RossyService } from "../service.ts";

export class SnapshotService {
  private readonly host: RossyService;

  constructor(host: RossyService) {
    this.host = host;
  }

  private get store(): RossyStore {
    return this.host.store;
  }

  private get realtime(): RealtimeHub {
    return this.host.realtime;
  }

  initBroadcastTracking(): void {
    this.unsubscribeBroadcast = this.realtime.onBroadcast((msg) => {
      // Ephemeral presence heartbeats update live clients directly over SSE without busting ETag/snapshot cache.
      if (msg.event === "presence.updated") return;
      if (msg.projectId) {
        const nextRev = (this.projectRevisions.get(msg.projectId) ?? 1) + 1;
        this.projectRevisions.set(msg.projectId, nextRev);
        const log = this.projectChangeLog.get(msg.projectId) ?? [];
        const nodeId = typeof msg.data.nodeId === "string" ? msg.data.nodeId : undefined;
        const reason = typeof msg.data.reason === "string" ? msg.data.reason : undefined;
        log.push({
          revision: nextRev,
          event: msg.event,
          ...(nodeId ? { nodeId } : {}),
          ...(reason ? { reason } : {}),
          occurredAt: new Date().toISOString(),
        });
        if (log.length > 100) log.splice(0, log.length - 100);
        this.projectChangeLog.set(msg.projectId, log);
        const prefix = `${msg.projectId}::`;
        for (const key of this.snapshotJsonCache.keys()) {
          if (key.startsWith(prefix)) this.snapshotJsonCache.delete(key);
        }
      } else {
        this.snapshotJsonCache.clear();
      }
    });
  }

  dispose(): void {
    this.unsubscribeBroadcast?.();
    this.unsubscribeBroadcast = undefined;
    this.snapshotJsonCache.clear();
  }

  private readonly projectRevisions = new Map<string, number>();

  private readonly projectChangeLog = new Map<string, ProjectChangeEvent[]>();

  private readonly snapshotJsonCache = new Map<string, { raw: Buffer; etag: string; revision: number }>();

  private unsubscribeBroadcast: (() => void) | undefined;


  getProjectRevision(projectId: string): number {
    return this.projectRevisions.get(projectId) ?? 1;
  }


  getProjectSnapshotMeta(
    projectId: string,
    viewerMemberId?: string,
  ): { etag: string; revision: number } {
    const fp = this.store.getDbChangeFingerprint(projectId);
    const rev = this.getProjectRevision(projectId);
    const viewerKey = viewerMemberId ? viewerMemberId : "anon";
    const etag = `W/"rsy-${projectId}-${viewerKey}-${fp.dataVersion}-${fp.domainChanges}-${rev}"`;
    return { etag, revision: rev };
  }


  getProjectSnapshotSerialized(
    projectId: string,
    viewerMemberId?: string,
  ): { raw: Buffer; etag: string; revision: number } {
    const meta = this.getProjectSnapshotMeta(projectId, viewerMemberId);
    const cacheKey = `${projectId}::${viewerMemberId ?? "anon"}::${meta.etag}`;
    const hit = this.snapshotJsonCache.get(cacheKey);
    if (hit) return hit;
    const snapshot = this.getProjectSnapshot(projectId, viewerMemberId);
    const raw = Buffer.from(JSON.stringify(snapshot), "utf8");
    const entry = { raw, etag: meta.etag, revision: meta.revision };
    if (this.snapshotJsonCache.size >= 48) {
      const oldestKey = this.snapshotJsonCache.keys().next().value;
      if (oldestKey) this.snapshotJsonCache.delete(oldestKey);
    }
    this.snapshotJsonCache.set(cacheKey, entry);
    return entry;
  }


  getProjectChanges(
    projectId: string,
    sinceRevision: number,
    viewerMemberId?: string,
  ): ProjectChangesResponse {
    const project = this.store.getProject(projectId);
    if (!project) throw this.host.access.httpError(`Project not found: ${projectId}`, 404);
    const meta = this.getProjectSnapshotMeta(projectId, viewerMemberId);
    const log = this.projectChangeLog.get(projectId) ?? [];
    if (!Number.isFinite(sinceRevision) || sinceRevision <= 0) {
      return {
        projectId,
        revision: meta.revision,
        etag: meta.etag,
        changed: true,
        requiresFullSync: true,
        events: [],
      };
    }
    if (sinceRevision >= meta.revision) {
      return {
        projectId,
        revision: meta.revision,
        etag: meta.etag,
        changed: false,
        requiresFullSync: false,
        events: [],
      };
    }
    const oldestInLog = log[0]?.revision ?? meta.revision;
    const requiresFullSync = sinceRevision + 1 < oldestInLog;
    const events = requiresFullSync ? [] : log.filter((e) => e.revision > sinceRevision);
    return {
      projectId,
      revision: meta.revision,
      etag: meta.etag,
      changed: true,
      requiresFullSync,
      events,
    };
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

    const wsId = project.workspaceId ?? this.store.listWorkspaces()[0]?.id ?? "ws_default";
    const workspace = this.store.getWorkspace(wsId);
    const allWorkspaceMembers = this.store.listMembersForWorkspace(wsId);
    const includeArchived = Boolean(viewer && isProjectAdmin(project, viewer));
    const groups = this.store.listGroupsForProject(projectId, includeArchived);
    const activeGroups = groups.filter((g) => !g.archivedAt);
    const isAdminViewer = Boolean(viewer && isProjectAdmin(project, viewer));
    // S21: only agents usable in this project (and in this workspace); webhookUrl only visible to the agent's owner.
    const workspaceAgents = this.store.listAgentsForWorkspace(wsId);
    const agents = workspaceAgents
      .filter((a) => a.allowedProjectIds.length === 0 || a.allowedProjectIds.includes(projectId))
      .map((a) => {
        const pub = this.host.access.sanitizeAgent(a);
        if (viewer && pub.ownerMemberId === viewer.id) return pub;
        const { webhookUrl: _w, ...rest } = pub;
        return rest;
      });
    const allRawNodes = this.store.listNodes(projectId);
    const hasSimulatedNodesInProject = allRawNodes.some(
      (n) =>
        n.id.startsWith("node_sim_") ||
        n.ownerMemberIds.some((id) => id.startsWith("m_sim_")),
    );
    const members = hasSimulatedNodesInProject
      ? allWorkspaceMembers
      : allWorkspaceMembers.filter((m) => !m.id.startsWith("m_sim_"));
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
      ? workspaceAgents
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

    // Pre-index thread items, children, elicitations, drafts, and worktrees by nodeId in O(N + M)
    // to avoid O(passes * N * M) and O(passes * N^2) quadratic scans inside the derivation loop.
    const itemsByNode = new Map<string, ThreadItem[]>();
    const pendingBusinessRequests = new Set<string>();
    for (const ti of allPublicThreadItems) {
      if (ti.request?.requiresBusinessAcceptance && ti.request.status !== "resolved") {
        pendingBusinessRequests.add(ti.request.requestId);
      }
      let arr = itemsByNode.get(ti.nodeId);
      if (!arr) {
        arr = [];
        itemsByNode.set(ti.nodeId, arr);
      }
      arr.push(ti);
    }
    const childrenByParent = new Map<string, StoredWorkNode[]>();
    for (const candidate of allRawNodes) {
      for (const pid of getAllParentIds(candidate)) {
        let arr = childrenByParent.get(pid);
        if (!arr) {
          arr = [];
          childrenByParent.set(pid, arr);
        }
        arr.push(candidate);
      }
    }
    const elicitationsByNode = new Map<string, UnifiedElicitation[]>();
    for (const el of allElicitations) {
      let arr = elicitationsByNode.get(el.nodeId);
      if (!arr) {
        arr = [];
        elicitationsByNode.set(el.nodeId, arr);
      }
      arr.push(el);
    }
    const draftsByNode = new Map<string, PrivateDraft[]>();
    for (const dr of allDraftsInternal) {
      let arr = draftsByNode.get(dr.nodeId);
      if (!arr) {
        arr = [];
        draftsByNode.set(dr.nodeId, arr);
      }
      arr.push(dr);
    }
    const worktreesByNode = new Map<string, WorktreeSnapshot[]>();
    for (const wt of allWorktrees) {
      let arr = worktreesByNode.get(wt.nodeId);
      if (!arr) {
        arr = [];
        worktreesByNode.set(wt.nodeId, arr);
      }
      arr.push(wt);
    }

    // Derive node statuses in topological order (fallback to iterative fixed-point for safety).
    // S23: derive over ALL nodes of the project (internally) so that a dependency the viewer
    // cannot see still contributes its real status; only visible nodes are returned.
    const derivedMap = new Map<string, DerivedNodeState>();
    const statusRecord: Record<string, InferredNodeStatus> = {};
    const nowIso = new Date().toISOString();

    for (let pass = 0; pass < Math.max(3, allRawNodes.length + 1); pass++) {
      let changed = false;
      for (const node of allRawNodes) {
        const nodeItems = itemsByNode.get(node.id) ?? [];
        const childNodes = childrenByParent.get(node.id);
        const childStates = childNodes
          ? childNodes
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
              .filter((x): x is NonNullable<typeof x> => x !== null)
          : [];
        const derived = deriveNodeStatus({
          node,
          originBusinessPending: !!node.originRequestId && pendingBusinessRequests.has(node.originRequestId),
          dependencyStatuses: statusRecord,
          threadItems: nodeItems,
          elicitations: elicitationsByNode.get(node.id) ?? [],
          privateDrafts: draftsByNode.get(node.id) ?? [],
          worktrees: worktreesByNode.get(node.id) ?? [],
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
    // Pre-compute replacement labels once (longest ID first so prefix IDs never collide).
    const replacementMap = new Map<string, string>(titleById);
    for (const id of hiddenNodeIds) {
      // S23: never leak ids of nodes the viewer cannot see.
      replacementMap.set(id, "无权查看的节点");
    }
    const sortedIds = Array.from(replacementMap.keys()).sort((a, b) => b.length - a.length);
    const idRegex =
      sortedIds.length > 0
        ? new RegExp(sortedIds.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g")
        : null;

    const simulatedChanges = new Map<string, boolean>();
    const isDrill = (id: string) => {
      if (!simulatedChanges.has(id)) simulatedChanges.set(id,
        this.store.getGraphChangeSet(id)?.proposedByMemberId.startsWith("m_sim_") ?? false);
      return simulatedChanges.get(id);
    };
    const nodes: EnrichedWorkNode[] = rawNodes.map((n) => {
      const derived = derivedMap.get(n.id)!;
      const readableReasons = idRegex
        ? derived.reasons.map((r) => r.replace(idRegex, (match) => replacementMap.get(match) ?? match))
        : derived.reasons;
      return {
        ...n,
        ...(n.id.startsWith("node_sim_") || n.ownerMemberIds.some(id => id.startsWith("m_sim_")) ||
          (hasSimulatedNodesInProject && n.createdByChangeSetId && isDrill(n.createdByChangeSetId)) ? { demo:true } : {}),
        derivedState: {
          ...derived,
          reasons: readableReasons,
          hasUnmetDependencies: derived.unmetDependencyIds.length > 0,
          // S23: never leak ids of hidden dependencies to viewers who cannot see them.
          unmetDependencyIds: derived.unmetDependencyIds.filter((id) => visibleNodeIds.has(id)),
        },
      };
    });

    const pendingGraphChangeSets = this.host.graph.isGraphChangeSetsEnabled()
      ? this.store
          .listGraphChangeSets(projectId, {
            statuses: ["pending", "partially_applied"],
            limit: 50,
          })
          .filter((cs) => {
            if (!viewer) return true;
            if (isAdminViewer) return true;
            return (
              cs.proposedByMemberId === viewer.id ||
              cs.reviewerMemberIds.includes(viewer.id)
            );
          })
      : [];

    // v1.2 §8.9: strictly filter edgeOrigins so BOTH endpoints are visible to viewer (no group_only leak)
    const edgeOrigins = this.store
      .listEdgeOrigins({ projectId, originTypes: ["request_rule", "changeset"] })
      .filter((eo) => visibleNodeIds.has(eo.nodeId) && visibleNodeIds.has(eo.depNodeId));

    const agentDispatches = viewer
      ? this.store
          .listAgentDispatches({
            projectId,
            recipientMemberId: viewer.id,
            statuses: ["awaiting_consent", "approved_for_agent", "consumed_by_agent"],
            limit: 80,
          })
          .filter(
            (d) => visibleNodeIds.has(d.nodeId) && visibleNodeIds.has(d.sourceNodeId),
          )
      : [];

    const chatBotChannels = this.store
      .listProjectChatBots(projectId)
      .map((bot) =>
        this.host.chatBots.sanitizeChatBotChannel(
          bot,
          Boolean(!viewer || isAdminViewer || bot.createdByMemberId === viewer.id),
        ),
      );
    const imIntegrations = this.host.imChannels.listProjectIntegrations(
      projectId,
      viewerMemberId,
    );
    const imIdentityBindings = this.host.imChannels.listVisibleImBindingsForViewer(
      wsId,
      viewerMemberId,
    );
    const acceptanceBriefs = this.host.acceptance.listProjectAcceptanceBriefs(
      projectId,
      viewerMemberId,
    );

    const fileLeases = this.host.intel.listActiveFileLeases(projectId, viewerMemberId);
    const projectLore = this.host.intel.listProjectLore(projectId, viewerMemberId, {
      includeArchived: true,
    });
    // Only the session owner sees the routing state. Notes only leave through the private endpoint.
    const continuations = new Map(viewerMemberId
      ? this.store.listMemberContinuations(viewerMemberId).map(c => [c.sessionId, c])
      : []);
    const agentSessions = this.host.intel.listProjectAgentSessions(projectId, viewerMemberId).map(session => {
      const record = session.memberId === viewerMemberId && continuations.get(session.id);
      if (!record || record.savedAt < session.startedAt) return session;
      if (!visibleNodeIds.has(session.nodeId) || record.nodeId !== session.nodeId) return session;
      return { ...session, continuation: this.host.delivery.continuationState(record) };
    });
    const steeringDirectives = this.host.intel.listProjectSteeringDirectives(
      projectId,
      viewerMemberId,
    );
    const presence = this.host.intel.listProjectPresence(projectId, viewerMemberId);
    const coordinatorProposals = this.host.coordinator.listProposals(projectId, viewerMemberId, {
      limit: 60,
    });
    const coordinatorStatus = this.host.coordinator.getStatusSummary(projectId, viewerMemberId);

    const hasSimulatedArtifacts =
      hasSimulatedNodesInProject ||
      pendingGraphChangeSets.some((cs) => cs.proposedByMemberId.startsWith("m_sim_"));
    const finalMembers = hasSimulatedArtifacts
      ? allWorkspaceMembers
      : members;

    return {
      ...(workspace ? { workspace } : {}),
      serverPluginVersion: CURRENT_ROSSY_PLUGIN_VERSION,
      project,
      members: finalMembers,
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
      agentDispatches,
      deliveryReferences: this.store.listDeliveryReferences(projectId).filter(
        r => visibleNodeIds.has(r.sourceNodeId) && visibleNodeIds.has(r.nodeId)),
      impactReviews: this.store.listImpactReviews(projectId).filter(
        r => visibleNodeIds.has(r.sourceNodeId) && visibleNodeIds.has(r.nodeId) &&
          (r.decision !== "unknown" || r.createdBy === viewerMemberId)),
      chatBotChannels,
      imIntegrations,
      imIdentityBindings,
      acceptanceBriefs,
      pendingGraphChangeSets,
      edgeOrigins,
      fileLeases,
      projectLore,
      agentSessions,
      steeringDirectives,
      presence,
      coordinatorProposals,
      coordinatorStatus,
    };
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
    this.host.access.assertCanAccessProject(auth, projectId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.host.access.httpError(`Project not found: ${projectId}`, 404);
    const viewer = this.store.getMember(auth.memberId);
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    return this.store
      .listDeletedNodes(projectId, 30)
      .filter((n) =>
        !this.host.access.shouldEnforceVisibility(auth) ||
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
    const project = this.store.getProject(projectId);
    const wsId = project?.workspaceId ?? "ws_default";
    return recommendMembersForNode({
      node: target,
      allNodes: nodes,
      members: this.store.listMembersForWorkspace(wsId),
      agents: this.store.listAgentsForWorkspace(wsId).map((a) => this.host.access.sanitizeAgent(a)),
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
}
