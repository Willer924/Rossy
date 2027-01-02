import { randomUUID } from "node:crypto";
import { CHANGESET_STALE_AFTER_DAYS, MAX_AGENT_PROPOSALS_PER_HOUR, MAX_PENDING_CHANGESETS_PER_PROJECT, REQUEST_MATCH_THRESHOLD, REQUEST_PARENT_MATCH_THRESHOLD, UNDO_WINDOW_MS, applyAllowedOpOverride, canViewNode, computeIncrementalLayout, computeOpApprovals, computeReviewerMemberIds, computeTextSimilarity, evaluateAgentAccess, getAllParentIds, inferPriorityFromText, inferTrackForMember, isProjectAdmin, isWorkspaceAdmin, memberCanSatisfyGroup, resolveOpRefsWithIdMap, validateGraphChangeSet, wouldCreateDependencyCycle, type EdgeOriginRecord, type EdgeOriginType, type GraphChangeSet, type GraphChangeSetSource, type GraphChangeSetStatus, type GraphChangeSetUndoRecord, type GraphEdgeKind, type GraphMetricsSummary, type GraphOp, type GraphOpApproval, type GraphOpState, type GraphOpValidationIssue, type InferredNodeStatus, type PriorityLevel, type Project, type ProjectTrack } from "../../../../packages/protocol/src/index.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredWorkNode } from "../store.ts";
import { dispatchProjectChatBots } from "../chatBots.ts";
import type { AgentAuthContext } from "./types.ts";
import type { HandoffService } from "./handoff.service.ts";
import type { RossyService } from "../service.ts";

export class GraphChangeSetService {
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

  startStaleSweeper(): void {
    this.sweepStaleChangeSets();
    this.staleTimer = setInterval(() => this.sweepStaleChangeSets(), 6 * 60 * 60 * 1000);
    this.staleTimer.unref?.();
  }

  dispose(): void {
    if (this.staleTimer) {
      clearInterval(this.staleTimer);
      this.staleTimer = undefined;
    }
  }

  private staleTimer: ReturnType<typeof setInterval> | undefined;


  isGraphChangeSetsEnabled(): boolean {
    return !/^(0|false|off|no)$/i.test(process.env.ROSSY_FEATURE_GRAPH_CHANGESETS ?? "true");
  }


  sweepStaleChangeSets(): void {
    try {
      const now = new Date();
      const cutoff = new Date(now.getTime() - CHANGESET_STALE_AFTER_DAYS * 24 * 60 * 60 * 1000);
      const staled = this.store.markStaleChangeSets(cutoff.toISOString(), now.toISOString());
      for (const cs of staled) {
        this.store.insertGraphMetricEvent({
          projectId: cs.projectId,
          changeSetId: cs.id,
          source: cs.source,
          event: "stale",
          opCount: cs.ops.length,
          editedOpCount: 0,
          detail: {},
          createdAt: now.toISOString(),
        });
      }
      const otpCutoff = new Date(now.getTime() - 48 * 60 * 60 * 1000).toISOString();
      this.store.purgeExpiredEmailCodes(otpCutoff);
    } catch {
      // ignore startup sweep issues on closed DBs
    }
  }


  private deriveCleanBlockingNodeTitle(rawBody: string): string {
    const firstLine =
      rawBody
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.length > 0) ?? rawBody.trim();
    const stripped = firstLine
      .replace(/^(?:@[^\s@，,：:、]+[\s，,：:、]*)+/, "")
      .trim();
    const candidate = (stripped || firstLine).slice(0, 36).replace(/[，,、；;：:。！？!?\-\s]+$/, "");
    return candidate || "待处理阻塞请求";
  }


  // ---- Graph ChangeSet, Edge Origins, Scheme B & Metrics (v1.2 Spec) ----

  private projectAdminSet(project: Project): Set<string> {
    const admins = new Set<string>(project.adminMemberIds ?? []);
    const wsId = project.workspaceId ?? "ws_default";
    for (const m of this.store.listMembersForWorkspace(wsId)) {
      if (isWorkspaceAdmin(m)) admins.add(m.id);
    }
    return admins;
  }


  private visibleNodesForMember(projectId: string, memberId?: string): StoredWorkNode[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const allNodes = this.store.listNodes(projectId);
    if (!memberId) return allNodes;
    const viewer = this.store.getMember(memberId);
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    return allNodes.filter((n) =>
      canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }),
    );
  }


  addEdgeInternal(p: {
    nodeId: string;
    depNodeId: string;
    kind: GraphEdgeKind;
    originType: EdgeOriginType;
    changeSetId?: string;
    originRequestId?: string;
    actorMemberId: string;
  }): "added" | "already_exists" {
    const node = this.store.getNode(p.nodeId);
    if (!node) throw this.host.access.httpError(`Node not found: ${p.nodeId}`, 404);
    const now = new Date().toISOString();
    const list = p.kind === "blocks" ? node.dependsOn : (node.relatedTo ?? []);
    const already = list.includes(p.depNodeId);
    if (!already) {
      const nextNode: StoredWorkNode = {
        ...node,
        ...(p.kind === "blocks"
          ? { dependsOn: [...node.dependsOn, p.depNodeId] }
          : { relatedTo: [...(node.relatedTo ?? []), p.depNodeId] }),
        updatedAt: now,
      };
      this.store.upsertNode(nextNode);
    }
    // Always record edge origin if not already recorded for the exact same source
    const existingOrigins = this.store.listEdgeOrigins({
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: p.kind,
    });
    const dupOrigin = existingOrigins.some(
      (eo) =>
        eo.originType === p.originType &&
        (eo.changeSetId ?? null) === (p.changeSetId ?? null) &&
        (eo.originRequestId ?? null) === (p.originRequestId ?? null),
    );
    if (!dupOrigin) {
      this.store.insertEdgeOrigin({
        projectId: node.projectId,
        nodeId: p.nodeId,
        depNodeId: p.depNodeId,
        kind: p.kind,
        originType: p.originType,
        ...(p.changeSetId ? { changeSetId: p.changeSetId } : {}),
        ...(p.originRequestId ? { originRequestId: p.originRequestId } : {}),
        createdByMemberId: p.actorMemberId,
        createdAt: now,
      });
    }
    return already ? "already_exists" : "added";
  }


  removeEdgeInternal(p: {
    nodeId: string;
    depNodeId: string;
    kind: GraphEdgeKind;
    actorMemberId: string;
  }): { removedOrigins: EdgeOriginRecord[] } {
    const node = this.store.getNode(p.nodeId);
    const removedOrigins = this.store.deleteEdgeOrigins({
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: p.kind,
    });
    if (!node) return { removedOrigins };
    const now = new Date().toISOString();
    if (p.kind === "blocks" && node.dependsOn.includes(p.depNodeId)) {
      this.store.detachDeliveryEdge(node.projectId, node.id, p.depNodeId, now);
      this.store.upsertNode({
        ...node,
        dependsOn: node.dependsOn.filter((id) => id !== p.depNodeId),
        updatedAt: now,
      });
    } else if (p.kind === "related" && (node.relatedTo ?? []).includes(p.depNodeId)) {
      this.store.upsertNode({
        ...node,
        relatedTo: (node.relatedTo ?? []).filter((id) => id !== p.depNodeId),
        updatedAt: now,
      });
    }
    return { removedOrigins };
  }


  private dropEdgeOriginAndMaybeDowngrade(p: {
    nodeId: string;
    depNodeId: string;
    originRequestId: string;
    actorMemberId: string;
  }): "downgraded" | "kept" | "not_found" {
    const removed = this.store.deleteEdgeOrigins({
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: "blocks",
      originRequestId: p.originRequestId,
    });
    if (removed.length === 0) return "not_found";

    const remaining = this.store.listEdgeOrigins({
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: "blocks",
    });
    if (remaining.length > 0) {
      return "kept";
    }

    const node = this.store.getNode(p.nodeId);
    if (!node) return "not_found";
    const now = new Date().toISOString();
    const nextDepends = node.dependsOn.filter((id) => id !== p.depNodeId);
    this.store.detachDeliveryEdge(node.projectId, node.id, p.depNodeId, now);
    const nextRelated = Array.from(new Set([...(node.relatedTo ?? []), p.depNodeId]));
    this.store.upsertNode({
      ...node,
      dependsOn: nextDepends,
      relatedTo: nextRelated,
      updatedAt: now,
    });
    this.store.insertEdgeOrigin({
      projectId: node.projectId,
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: "related",
      originType: "request_rule",
      originRequestId: p.originRequestId,
      createdByMemberId: p.actorMemberId,
      createdAt: now,
    });
    return "downgraded";
  }


  addNodeRelated(auth: AgentAuthContext, nodeId: string, relatedNodeId: string): StoredWorkNode {
    const node = this.host.access.assertCanAccessNode(auth, nodeId);
    const target = this.host.access.assertCanAccessNode(auth, relatedNodeId);
    if (target.projectId !== node.projectId) {
      throw this.host.access.httpError("关联节点必须属于同一项目", 400);
    }
    if (nodeId === relatedNodeId) {
      throw this.host.access.httpError("不能将节点关联到自身", 400);
    }
    const updated = this.store.transaction(() => {
      this.addEdgeInternal({
        nodeId,
        depNodeId: relatedNodeId,
        kind: "related",
        originType: "manual",
        actorMemberId: auth.memberId,
      });
      return this.store.getNode(nodeId)!;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "related.changed", nodeId, relatedNodeId },
    });
    return updated;
  }


  removeNodeRelated(auth: AgentAuthContext, nodeId: string, relatedNodeId: string): StoredWorkNode {
    const node = this.host.access.assertCanAccessNode(auth, nodeId);
    if (!(node.relatedTo ?? []).includes(relatedNodeId)) {
      throw this.host.access.httpError("软关联不存在", 404);
    }
    const updated = this.store.transaction(() => {
      this.removeEdgeInternal({
        nodeId,
        depNodeId: relatedNodeId,
        kind: "related",
        actorMemberId: auth.memberId,
      });
      return this.store.getNode(nodeId)!;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "related.changed", nodeId, relatedNodeId },
    });
    return updated;
  }


  flagWrongEdge(
    auth: AgentAuthContext,
    nodeId: string,
    depNodeId: string,
    reason?: string,
  ): StoredWorkNode {
    const node = this.host.access.assertCanAccessNode(auth, nodeId);
    const dep = this.store.getNode(depNodeId);
    const project = this.store.getProject(node.projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const actor = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(actor && isProjectAdmin(project, actor));
    const isEndpointOwner =
      node.ownerMemberIds.includes(auth.memberId) ||
      Boolean(dep?.ownerMemberIds.includes(auth.memberId)) ||
      (node.pendingOwnerMemberIds ?? []).includes(auth.memberId) ||
      Boolean((dep?.pendingOwnerMemberIds ?? []).includes(auth.memberId));
    if (!isAdmin && !isEndpointOwner) {
      throw this.host.access.httpError("仅该依赖两端的负责人或管理员可以标记错边", 403);
    }

    const now = new Date().toISOString();
    const { updated, removedOrigins } = this.store.transaction(() => {
      const { removedOrigins: origins } = this.removeEdgeInternal({
        nodeId,
        depNodeId,
        kind: "blocks",
        actorMemberId: auth.memberId,
      });
      const primaryOrigin = origins[0];
      const sourceLabel = primaryOrigin?.originType ?? "manual";
      this.store.insertGraphMetricEvent({
        projectId: node.projectId,
        ...(primaryOrigin?.changeSetId ? { changeSetId: primaryOrigin.changeSetId } : {}),
        source: sourceLabel,
        event: "edge_flagged_wrong",
        opCount: 1,
        editedOpCount: 0,
        actorMemberId: auth.memberId,
        detail: {
          nodeId,
          depNodeId,
          originType: sourceLabel,
          ...(reason?.trim() ? { reason: reason.trim() } : {}),
        },
        createdAt: now,
      });
      return { updated: this.store.getNode(nodeId) ?? node, removedOrigins: origins };
    });

    const notifyIds = Array.from(
      new Set(
        removedOrigins
          .map((o) => o.createdByMemberId)
          .filter((id) => id && id !== "system" && id !== auth.memberId),
      ),
    );
    if (notifyIds.length > 0) {
      this.realtime.broadcast({
        event: "graph.edge_downgraded",
        projectId: node.projectId,
        onlyMemberIds: notifyIds,
        data: { nodeId, depNodeId, flaggedWrong: true, reason: reason?.trim() || "标记为误报依赖" },
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "edge.flagged", nodeId, depNodeId },
    });
    return updated;
  }


  promotePendingOwnerInternal(
    nodeId: string,
    memberId: string,
    via: "claim" | "assign" | "reply" | "progress" | "request_reply",
  ): void {
    const node = this.store.getNode(nodeId);
    if (!node) return;
    const pending = node.pendingOwnerMemberIds ?? [];
    if (!pending.includes(memberId)) return;
    const now = new Date().toISOString();
    const nextOwners = Array.from(new Set([...node.ownerMemberIds, memberId]));
    const nextPending = pending.filter((id) => id !== memberId);
    this.store.upsertNode({
      ...node,
      ownerMemberIds: nextOwners,
      pendingOwnerMemberIds: nextPending,
      updatedAt: now,
    });
    const createdMs = Date.parse(node.createdAt);
    const hoursToClaim = Number.isFinite(createdMs)
      ? Math.max(0, Math.round(((Date.now() - createdMs) / 3_600_000) * 100) / 100)
      : 0;
    this.store.insertGraphMetricEvent({
      projectId: node.projectId,
      ...(node.createdByChangeSetId ? { changeSetId: node.createdByChangeSetId } : {}),
      event: "pending_owner_claimed",
      opCount: 1,
      editedOpCount: 0,
      actorMemberId: memberId,
      detail: { nodeId: node.id, hoursToClaim, via },
      createdAt: now,
    });
  }


  declinePendingOwner(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    const node = this.host.access.assertCanAccessNode(auth, nodeId);
    const pending = node.pendingOwnerMemberIds ?? [];
    if (!pending.includes(auth.memberId)) {
      throw this.host.access.httpError("你不在该节点的待认领名单中", 403);
    }
    const now = new Date().toISOString();
    const nextPending = pending.filter((id) => id !== auth.memberId);
    const updated: StoredWorkNode = {
      ...node,
      pendingOwnerMemberIds: nextPending,
      updatedAt: now,
    };
    this.store.upsertNode(updated);
    this.store.insertGraphMetricEvent({
      projectId: node.projectId,
      ...(node.createdByChangeSetId ? { changeSetId: node.createdByChangeSetId } : {}),
      event: "pending_owner_declined",
      opCount: 1,
      editedOpCount: 0,
      actorMemberId: auth.memberId,
      detail: { nodeId: node.id },
      createdAt: now,
    });

    if (updated.ownerMemberIds.length === 0 && nextPending.length === 0) {
      this.host.collab.createRequest({
        nodeId: node.id,
        authorMemberId: auth.memberId,
        body: `原待认领成员已谢绝认领“${node.title}”，请各 Agent 重新判断应由谁负责`,
        targetMemberIds: [],
        priority: node.priority,
        blocking: false,
        acceptanceCriteria: [],
      });
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "pending_owner.changed", nodeId: node.id },
    });
    return this.store.getNode(node.id) ?? updated;
  }


  // ---- Request Status Hub & Scheme B (v1.2 §8.6 & §8.7) ----

  setRequestStatus(
    requestId: string,
    status: "open" | "triaging" | "assigned" | "resolved",
    assignedMemberIds: string[] | undefined,
    actorMemberId: string,
    options?: {
      originalNodeOwnerIds?: string[];
      skipBlockingGraphHook?: boolean;
      businessAccepted?: boolean;
      handoffDecided?: boolean;
    },
  ): void {
    const before = this.store.findRequestThreadItem(requestId);
    if (status === "resolved" && before?.request?.requiresBusinessAcceptance && !options?.businessAccepted) return;
    if (status === "resolved" && before?.request?.intent === "handoff" && !options?.handoffDecided) return;
    this.store.updateRequestStatus(requestId, status, assignedMemberIds);
    if (status === "assigned" && assignedMemberIds?.length && !options?.skipBlockingGraphHook) {
      this.onRequestTargetsKnown(
        requestId,
        assignedMemberIds,
        actorMemberId,
        options?.originalNodeOwnerIds,
      );
    }
    // A final handoff decision is written immediately before this call and
    // already projects as resolved. Its one guarded transition still runs hooks.
    if (status === "resolved" && (before?.request?.status !== "resolved" || options?.handoffDecided)) {
      this.onRequestResolved(requestId, actorMemberId);
    }
  }


  onRequestTargetsKnown(
    requestId: string,
    targetIds: string[],
    actorMemberId: string,
    originalNodeOwnerIds?: string[],
  ): void {
    if (!this.isGraphChangeSetsEnabled()) return;
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem || !reqItem.request) return;
    // Decision 3A: only explicit cross-node deliverable requests ('deliver') trigger Scheme B auto-graphing.
    if (reqItem.request.intent !== "deliver") return;
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) return;
    const project = this.store.getProject(node.projectId);
    if (!project || project.autoGraphFromBlockingRequest === false) return;

    const baselineOwners = originalNodeOwnerIds ?? node.ownerMemberIds;
    const crossTargets = targetIds.filter((id) => !baselineOwners.includes(id));
    if (crossTargets.length === 0) return;

    const visibleNodes = this.visibleNodesForMember(node.projectId, reqItem.authorMemberId);
    const allNodes = this.store.listNodes(node.projectId);

    // Build ancestor set of the initiating node to prevent obvious cycles
    const ancestorIds = new Set<string>([node.id]);
    const walkUp = (currId: string) => {
      const curr = allNodes.find((n) => n.id === currId);
      if (!curr) return;
      for (const pid of getAllParentIds(curr)) {
        if (!ancestorIds.has(pid)) {
          ancestorIds.add(pid);
          walkUp(pid);
        }
      }
    };
    walkUp(node.id);

    // Derive status of candidate nodes to exclude already-completed ones
    const snap = this.host.snapshot.getProjectSnapshot(node.projectId, reqItem.authorMemberId);
    const statusById = new Map(snap.nodes.map((n) => [n.id, n.derivedState.status]));

    const queryText = [
      reqItem.body,
      ...(reqItem.request.acceptanceCriteria ?? []),
    ]
      .join(" ")
      .trim();

    const candidateNodes = visibleNodes.filter(
      (cand) =>
        !ancestorIds.has(cand.id) &&
        statusById.get(cand.id) !== "completed" &&
        cand.ownerMemberIds.some((oid) => crossTargets.includes(oid)),
    );

    let bestMatch: { node: StoredWorkNode; score: number } | undefined;
    for (const cand of candidateNodes) {
      const titleScore = computeTextSimilarity(reqItem.body.split("\n")[0] ?? reqItem.body, cand.title);
      const fullScore = computeTextSimilarity(queryText, `${cand.title} ${cand.description}`.trim());
      const score = Math.max(titleScore, fullScore);
      if (!bestMatch || score > bestMatch.score) {
        bestMatch = { node: cand, score };
      }
    }

    // §8.7.3 Non-blocking cross-member request -> soft related link only (when match >= 0.65)
    if (!reqItem.request.blocking) {
      if (bestMatch && bestMatch.score >= REQUEST_MATCH_THRESHOLD) {
        this.addEdgeInternal({
          nodeId: node.id,
          depNodeId: bestMatch.node.id,
          kind: "related",
          originType: "request_rule",
          originRequestId: requestId,
          actorMemberId,
        });
        this.realtime.broadcast({
          event: "snapshot.changed",
          projectId: node.projectId,
          data: { reason: "related.changed", nodeId: node.id, relatedNodeId: bestMatch.node.id },
        });
      }
      return;
    }

    // Idempotency guard for blocking request
    if (this.store.getGraphChangeSetByOriginRequest(requestId)) {
      return;
    }

    const humanIntended = !reqItem.authorAgentId || reqItem.approvedByOwner === true;
    const ops: GraphOp[] = [];
    const perOpConfidence: number[] = [];

    const firstLine = reqItem.body.split("\n")[0]?.trim() || reqItem.body.trim();
    const cleanTitle = this.deriveCleanBlockingNodeTitle(reqItem.body);

    if (bestMatch && bestMatch.score >= REQUEST_MATCH_THRESHOLD) {
      const wouldCycle = wouldCreateDependencyCycle(allNodes, node.id, [
        ...node.dependsOn,
        bestMatch.node.id,
      ]);
      ops.push({
        op: "add_edge",
        fromRef: bestMatch.node.id,
        toRef: node.id,
        kind: wouldCycle ? "related" : "blocks",
        reason: `来自阻塞请求：${cleanTitle}`,
        quote: firstLine.slice(0, 100),
      });
      perOpConfidence.push(Math.max(0.8, bestMatch.score));
    } else {
      const primaryTarget = crossTargets[0]!;
      const targetMember = this.store.getMember(primaryTarget);
      const inferredTrack = inferTrackForMember(primaryTarget, allNodes, targetMember, project);
      const parentCandidate =
        bestMatch && bestMatch.score >= REQUEST_PARENT_MATCH_THRESHOLD
          ? bestMatch.node
          : undefined;
      const tempId = `tmp_req_${requestId.slice(-6)}`;
      ops.push({
        op: "add_node",
        tempId,
        title: cleanTitle,
        description: reqItem.body,
        track: inferredTrack,
        priority: reqItem.request.priority ?? inferPriorityFromText(reqItem.body),
        ...(parentCandidate ? { parentRef: parentCandidate.id } : {}),
        suggestedOwnerMemberIds: crossTargets,
        groupIds: [...node.groupIds],
        rationale: `承接来自 ${node.title} 的阻塞请求`,
        quote: firstLine.slice(0, 100),
      });
      perOpConfidence.push(0.95);
      ops.push({
        op: "add_edge",
        fromRef: tempId,
        toRef: node.id,
        kind: "blocks",
        reason: `等待承接节点完成：${cleanTitle}`,
        quote: firstLine.slice(0, 100),
      });
      perOpConfidence.push(0.95);
    }

    const now = new Date().toISOString();
    const changeSetId = `gcs_${randomUUID().slice(0, 8)}`;

    if (!humanIntended) {
      // Agent L3 autonomous blocking request -> NEVER auto-mutate graph; create pending ChangeSet!
      const ownerReviewers = baselineOwners.length > 0 ? baselineOwners : [reqItem.authorMemberId];
      const approvals: GraphOpApproval[] = ops.map((_, idx) => ({
        opIndex: idx,
        requiredApproverGroups: [ownerReviewers],
        satisfiedGroupIndexes: [],
      }));
      const cs: GraphChangeSet = {
        id: changeSetId,
        projectId: node.projectId,
        source: "request_rule",
        summary: `阻塞请求待确认连线：${cleanTitle}`,
        proposedByMemberId: reqItem.authorMemberId,
        ...(reqItem.authorAgentId ? { proposedByAgentId: reqItem.authorAgentId } : {}),
        originRequestId: requestId,
        ops,
        perOpConfidence,
        opStates: ops.map(() => "pending"),
        approvals,
        groundedInEventIds: [reqItem.id],
        groundedInArtifactIds: [],
        reviewerMemberIds: Array.from(new Set([...ownerReviewers, reqItem.authorMemberId])),
        validationIssues: [],
        status: "pending",
        baseGraphVersion: project.graphVersion ?? 1,
        batches: [],
        createdAt: now,
        updatedAt: now,
      };
      this.store.insertGraphChangeSet(cs);
      this.store.insertGraphMetricEvent({
        projectId: node.projectId,
        changeSetId: cs.id,
        source: "request_rule",
        event: "proposed",
        opCount: ops.length,
        editedOpCount: 0,
        actorMemberId: reqItem.authorMemberId,
        detail: { requestId, agentAutonomous: true },
        createdAt: now,
      });
      const notifyIds = Array.from(
        new Set([...cs.reviewerMemberIds, ...Array.from(this.projectAdminSet(project))]),
      );
      this.realtime.broadcast({
        event: "graph_changeset.created",
        projectId: node.projectId,
        onlyMemberIds: notifyIds,
        data: {
          changeSetId: cs.id,
          source: cs.source,
          summary: cs.summary,
          opCount: ops.length,
          proposedBy: cs.proposedByMemberId,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "graph_changeset.created", changeSetId: cs.id },
      });
      return;
    }

    // humanIntended === true -> auto-apply in one transaction with full reversible GraphChangeSet audit record
    const batchId = `batch_${randomUUID().slice(0, 8)}`;
    const idMap: Record<string, string> = {};
    const undoRecord: GraphChangeSetUndoRecord = {
      createdNodeIds: [],
      addedBlocksEdges: [],
      addedRelatedEdges: [],
      removedBlocksEdges: [],
      removedRelatedEdges: [],
      addedParentLinks: [],
      removedEdgeOrigins: [],
    };

    this.store.transaction(() => {
      const addNodeOps = ops.filter(
        (o): o is Extract<GraphOp, { op: "add_node" }> => o.op === "add_node",
      );
      const layoutPositions = computeIncrementalLayout(
        allNodes.map((n) => ({ id: n.id, posX: n.posX, posY: n.posY })),
        addNodeOps.map((o) => ({ tempId: o.tempId, ...(o.parentRef ? { parentRef: o.parentRef } : {}) })),
        ops
          .filter((o): o is Extract<GraphOp, { op: "add_edge" }> => o.op === "add_edge")
          .map((o) => ({ fromRef: o.fromRef, toRef: o.toRef, kind: o.kind })),
      );

      for (const op of addNodeOps) {
        const pos = layoutPositions[op.tempId] ?? { posX: node.posX - 380, posY: node.posY };
        const created: StoredWorkNode = {
          id: `node_${randomUUID().slice(0, 8)}`,
          projectId: node.projectId,
          title: op.title,
          description: op.description ?? "",
          track: op.track,
          priority: op.priority ?? "P2",
          ...(op.parentRef ? { parentId: op.parentRef } : {}),
          linkedParentIds: [],
          promotedToCanvas: false,
          groundedInEventIds: [reqItem.id],
          dependsOn: [],
          relatedTo: [],
          ownerMemberIds: [],
          pendingOwnerMemberIds: op.suggestedOwnerMemberIds ?? [],
          originRequestId: requestId,
          createdByChangeSetId: changeSetId,
          groupIds: op.groupIds ?? [],
          groupVisibility: node.groupVisibility,
          artifactRefs: [],
          threadVersion: 1,
          posX: pos.posX,
          posY: pos.posY,
          createdAt: now,
          updatedAt: now,
        };
        this.store.upsertNode(created);
        idMap[op.tempId] = created.id;
        undoRecord.createdNodeIds.push(created.id);
      }

      for (const op of ops) {
        if (op.op !== "add_edge") continue;
        const fromId = idMap[op.fromRef] ?? op.fromRef;
        const toId = idMap[op.toRef] ?? op.toRef;
        const edgeRes = this.addEdgeInternal({
          nodeId: toId,
          depNodeId: fromId,
          kind: op.kind,
          originType: "request_rule",
          changeSetId,
          originRequestId: requestId,
          actorMemberId,
        });
        if (edgeRes === "added") {
          if (op.kind === "blocks") {
            undoRecord.addedBlocksEdges.push({ nodeId: toId, depNodeId: fromId });
          } else {
            undoRecord.addedRelatedEdges.push({ nodeId: toId, relatedNodeId: fromId });
          }
        }
      }

      const cs: GraphChangeSet = {
        id: changeSetId,
        projectId: node.projectId,
        source: "request_rule",
        summary: `阻塞请求自动建线：${cleanTitle}`,
        proposedByMemberId: reqItem.authorMemberId,
        originRequestId: requestId,
        ops,
        perOpConfidence,
        opStates: ops.map(() => "applied"),
        approvals: ops.map((_, idx) => ({
          opIndex: idx,
          requiredApproverGroups: [[reqItem.authorMemberId]],
          satisfiedGroupIndexes: [0],
        })),
        groundedInEventIds: [reqItem.id],
        groundedInArtifactIds: [],
        reviewerMemberIds: [reqItem.authorMemberId],
        validationIssues: [],
        status: "applied",
        baseGraphVersion: project.graphVersion ?? 1,
        batches: [
          {
            batchId,
            actorMemberId,
            opIndexes: ops.map((_, idx) => idx),
            editedOpIndexes: [],
            idMap,
            undoRecord,
            appliedAt: now,
          },
        ],
        createdAt: now,
        updatedAt: now,
      };
      this.store.insertGraphChangeSet(cs);
      this.store.insertGraphMetricEvent({
        projectId: node.projectId,
        changeSetId,
        source: "request_rule",
        event: "request_rule_auto_applied",
        opCount: ops.length,
        editedOpCount: 0,
        actorMemberId,
        detail: {
          requestId,
          createdNodeIds: undoRecord.createdNodeIds,
          addedBlocksEdges: undoRecord.addedBlocksEdges,
        },
        createdAt: now,
      });
    });

    this.realtime.broadcast({
      event: "graph_changeset.applied",
      projectId: node.projectId,
      data: {
        changeSetId,
        batchId,
        source: "request_rule",
        createdNodeIds: undoRecord.createdNodeIds,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "request_rule.applied", changeSetId, requestId },
    });
  }


  private onRequestResolved(requestId: string, actorMemberId: string): void {
    const origins = this.store.listEdgeOrigins({ originRequestId: requestId, kind: "blocks" });
    const reqItem = this.store.findRequestThreadItem(requestId);
    const initiatingNode = reqItem ? this.store.getNode(reqItem.nodeId) : undefined;
    const projectId = origins[0]?.projectId ?? initiatingNode?.projectId;
    if (!projectId) return;

    const now = new Date().toISOString();
    const downgradedPairs: Array<{ nodeId: string; depNodeId: string }> = [];

    this.store.transaction(() => {
      for (const eo of origins) {
        const res = this.dropEdgeOriginAndMaybeDowngrade({
          nodeId: eo.nodeId,
          depNodeId: eo.depNodeId,
          originRequestId: requestId,
          actorMemberId,
        });
        if (res === "downgraded") {
          downgradedPairs.push({ nodeId: eo.nodeId, depNodeId: eo.depNodeId });
        }
      }

      // If a materialized upstream node M exists solely for this request, mark M completed.
      const projectNodes = this.store.listNodes(projectId);
      const materialized = projectNodes.find((n) => n.originRequestId === requestId);
      if (materialized) {
        const hasChildren = projectNodes.some((other) =>
          getAllParentIds(other).includes(materialized.id),
        );
        const mItems = this.store.listThreadItemsForNode(materialized.id);
        const hasOtherOpenReqs = mItems.some(
          (ti) =>
            ti.kind === "request" &&
            ti.request &&
            ti.request.status !== "resolved" &&
            ti.request.requestId !== requestId,
        );
        const hasOwnReplies = mItems.some((ti) => ti.kind === "reply");
        if (!hasChildren && !hasOtherOpenReqs && !hasOwnReplies) {
          this.store.insertThreadItem({
            id: `ti_${randomUUID().slice(0, 8)}`,
            nodeId: materialized.id,
            kind: "reply",
            visibility: "public",
            authorMemberId: actorMemberId,
            approvedByOwner: true,
            body: "随请求解决自动完成",
            chainDepth: 0,
            idempotencyKey: `auto_complete_${materialized.id}_${requestId}`,
            reply: {
              marksNodeComplete: true,
              completionPercent: 100,
              evidence: [`关联阻塞请求 ${requestId} 已解决`],
            },
            createdAt: now,
          });
          this.store.bumpThreadVersion(materialized.id, now);
        }
      }

      if (downgradedPairs.length > 0) {
        this.store.insertGraphMetricEvent({
          projectId,
          source: "request_rule",
          event: "request_rule_downgraded",
          opCount: downgradedPairs.length,
          editedOpCount: 0,
          actorMemberId,
          detail: { requestId, downgradedPairs },
          createdAt: now,
        });
      }
    });

    for (const pair of downgradedPairs) {
      const n1 = this.store.getNode(pair.nodeId);
      const n2 = this.store.getNode(pair.depNodeId);
      const notifyIds = Array.from(
        new Set([...(n1?.ownerMemberIds ?? []), ...(n2?.ownerMemberIds ?? [])]),
      );
      if (notifyIds.length > 0) {
        this.realtime.broadcast({
          event: "graph.edge_downgraded",
          projectId,
          onlyMemberIds: notifyIds,
          data: { nodeId: pair.nodeId, depNodeId: pair.depNodeId, requestId },
        });
      }
    }
    if (downgradedPairs.length > 0) {
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId,
        data: { reason: "request_rule.downgraded", requestId },
      });
    }
  }


  /**
   * v1.2 P0 reverse completion loop (§8.7.4): when a materialized node M with `originRequestId`
   * reaches completed directly (completion reply, status override, or merged PR), close the
   * originating blocking request on the downstream node so it never stays stuck open.
   */
  onOriginRequestNodeCompleted(nodeId: string, actorMemberId: string, businessAccepted = false): void {
    const node = this.store.getNode(nodeId);
    if (!node || !node.originRequestId) return;
    const originReq = this.store.findRequestThreadItem(node.originRequestId);
    if (!originReq || !originReq.request || originReq.request.status === "resolved") return;

    const now = new Date().toISOString();
    if (originReq.request.requiresBusinessAcceptance && !businessAccepted) return;
    this.setRequestStatus(node.originRequestId, "resolved", undefined, actorMemberId, { businessAccepted });
    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: originReq.nodeId,
      kind: "reply",
      visibility: "public",
      authorMemberId: actorMemberId,
      approvedByOwner: true,
      body: `承接节点“${node.title}”已完成，阻塞请求已自动关闭`,
      chainDepth: 0,
      idempotencyKey: `reverse_resolve_${node.id}_${node.originRequestId}`,
      reply: {
        inReplyToRequestId: node.originRequestId,
        evidence: [`上游承接节点 ${node.id} 已完成`],
      },
      createdAt: now,
    });
    this.store.bumpThreadVersion(originReq.nodeId, now);
  }


  // ---- Graph Context (MCP read-only compact digest, v1.2 §11.1) ----

  getGraphContext(
    auth: AgentAuthContext,
    input: {
      projectId: string;
      groupId?: string;
      includeCompleted?: boolean;
      focusNodeId?: string;
    },
  ): {
    graphVersion: number;
    groups: Array<{ id: string; name: string }>;
    members: Array<{ id: string; displayName: string; roles: string[]; keywords: string[] }>;
    nodes: Array<{
      id: string;
      title: string;
      track: ProjectTrack;
      priority: PriorityLevel;
      status: InferredNodeStatus;
      ownerMemberIds: string[];
      pendingOwnerMemberIds: string[];
      groupIds: string[];
      parentId: string | null;
      dependsOn: string[];
      relatedTo: string[];
      artifacts: Array<ReturnType<HandoffService["formatHandoffArtifactDigest"]>>;
      upstreamHandoffArtifacts: Array<ReturnType<HandoffService["formatHandoffArtifactDigest"]>>;
    }>;
    truncated: boolean;
    guidance: string;
  } {
    this.host.access.assertCanAccessProject(auth, input.projectId);
    const snap = this.host.snapshot.getProjectSnapshot(input.projectId, auth.memberId);
    let list = snap.nodes;
    if (input.groupId) {
      list = list.filter((n) => n.groupIds.includes(input.groupId!));
    }
    if (!input.includeCompleted) {
      list = list.filter((n) => n.derivedState.status !== "completed");
    }
    if (input.focusNodeId) {
      const twoHop = new Set<string>([input.focusNodeId]);
      for (let hop = 0; hop < 2; hop++) {
        for (const n of snap.nodes) {
          const touches =
            twoHop.has(n.id) ||
            n.dependsOn.some((d) => twoHop.has(d)) ||
            (n.relatedTo ?? []).some((r) => twoHop.has(r)) ||
            getAllParentIds(n).some((p) => twoHop.has(p));
          if (touches) {
            twoHop.add(n.id);
            for (const d of n.dependsOn) twoHop.add(d);
            for (const r of n.relatedTo ?? []) twoHop.add(r);
            for (const p of getAllParentIds(n)) twoHop.add(p);
          }
        }
      }
      list = list.filter((n) => twoHop.has(n.id));
    }

    let truncated = false;
    if (list.length > 120) {
      truncated = true;
      const relevant = list.filter(
        (n) =>
          n.ownerMemberIds.includes(auth.memberId) ||
          (n.pendingOwnerMemberIds ?? []).includes(auth.memberId),
      );
      const rest = list.filter((n) => !relevant.includes(n));
      list = [...relevant, ...rest].slice(0, 120);
    }

    const visibleIds = new Set(snap.nodes.map((n) => n.id));
    return {
      graphVersion: snap.project.graphVersion ?? 1,
      groups: snap.groups.filter((g) => !g.archivedAt).map((g) => ({ id: g.id, name: g.name })),
      members: snap.members.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        roles: m.manifest.roles,
        keywords: m.manifest.keywords,
      })),
      nodes: list.map((n) => ({
        id: n.id,
        title: n.title,
        track: n.track,
        priority: n.priority,
        status: n.derivedState.status,
        ownerMemberIds: n.ownerMemberIds,
        pendingOwnerMemberIds: n.pendingOwnerMemberIds ?? [],
        groupIds: n.groupIds,
        parentId: n.parentId ?? null,
        dependsOn: n.dependsOn.filter((id) => visibleIds.has(id)),
        relatedTo: (n.relatedTo ?? []).filter((id) => visibleIds.has(id)),
        artifacts: n.artifactRefs
          .filter((a) => a.status !== "superseded")
          .map((a) =>
            this.host.handoff.formatHandoffArtifactDigest(a, { id: n.id, title: n.title }, auth.memberId),
          ),
        upstreamHandoffArtifacts: this.host.handoff.collectUpstreamHandoffArtifacts(snap, n, auth.memberId),
      })),
      truncated,
      guidance: "节点 = 可独立验收或需跨人交接的交付物；不确定是否阻塞时用 related。",
    };
  }


  // ---- GraphChangeSet Proposal / Apply / Reject / Revert (v1.2 §8.2 – §8.5) ----

  listGraphChangeSetsForViewer(
    auth: AgentAuthContext,
    projectId: string,
    options: { statuses?: GraphChangeSetStatus[]; mineOnly?: boolean; limit?: number } = {},
  ): GraphChangeSet[] {
    this.host.access.assertCanAccessProject(auth, projectId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    const viewer = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(viewer && isProjectAdmin(project, viewer));
    return this.store
      .listGraphChangeSets(projectId, {
        ...(options.statuses ? { statuses: options.statuses } : {}),
        ...(options.limit ? { limit: options.limit } : {}),
      })
      .filter((cs) => {
        if (options.mineOnly) {
          return cs.proposedByMemberId === auth.memberId || cs.reviewerMemberIds.includes(auth.memberId);
        }
        if (isAdmin) return true;
        return cs.proposedByMemberId === auth.memberId || cs.reviewerMemberIds.includes(auth.memberId);
      });
  }


  getGraphChangeSetForViewer(auth: AgentAuthContext, changeSetId: string): GraphChangeSet {
    const cs = this.store.getGraphChangeSet(changeSetId);
    if (!cs) throw this.host.access.httpError("变更集不存在", 404);
    this.host.access.assertCanAccessProject(auth, cs.projectId);
    const project = this.store.getProject(cs.projectId);
    const viewer = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(project && viewer && isProjectAdmin(project, viewer));
    if (
      this.host.access.shouldEnforceVisibility(auth) &&
      !isAdmin &&
      cs.proposedByMemberId !== auth.memberId &&
      !cs.reviewerMemberIds.includes(auth.memberId)
    ) {
      throw this.host.access.httpError("权限不足：无权查看该建图提案", 403);
    }
    return cs;
  }


  proposeGraphChangeSet(
    auth: AgentAuthContext,
    input: {
      projectId: string;
      source: GraphChangeSetSource;
      summary: string;
      ops: GraphOp[];
      perOpConfidence: number[];
      groundedInEventIds?: string[];
      groundedInArtifactIds?: string[];
      baseGraphVersion?: number;
      idempotencyKey?: string;
    },
  ): {
    changeSet: GraphChangeSet;
    changeSetId: string;
    status: GraphChangeSetStatus;
    reviewerMemberIds: string[];
    validationIssues: GraphOpValidationIssue[];
    approvals: GraphOpApproval[];
    hint: string;
  } {
    if (!this.isGraphChangeSetsEnabled()) {
      throw this.host.access.httpError("建图提案功能已关闭", 403);
    }
    const project = this.host.access.assertCanAccessProject(auth, input.projectId);

    // Idempotency lookup
    const cleanIdem = input.idempotencyKey?.trim() || undefined;
    if (cleanIdem) {
      const existing = this.store.getGraphChangeSetByIdempotencyKey(input.projectId, cleanIdem);
      if (existing) {
        return {
          changeSet: existing,
          changeSetId: existing.id,
          status: existing.status,
          reviewerMemberIds: existing.reviewerMemberIds,
          validationIssues: existing.validationIssues,
          approvals: existing.approvals,
          hint: "命中幂等键，返回已存在的建图提案。",
        };
      }
    }

    // Rate limit & pending cap
    const actingAgentId =
      auth.principalKind === "agent_token" ? auth.agentId : undefined;
    if (actingAgentId) {
      const agent = this.store.getAgent(actingAgentId);
      const decision = evaluateAgentAccess({
        ...(agent ? { agent } : {}),
        requiredScope: "write_graph",
        projectId: input.projectId,
      });
      if (!decision.allowed) {
        throw this.host.access.httpError(
          decision.reason,
          decision.httpStatus,
          decision.status === "denied_scope" ? "scope_missing" : undefined,
        );
      }
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      if (this.store.countRecentAgentChangeSets(actingAgentId, oneHourAgo) >= MAX_AGENT_PROPOSALS_PER_HOUR) {
        throw this.host.access.httpError(
          `该 Agent 最近 1 小时建图提案已达上限（${MAX_AGENT_PROPOSALS_PER_HOUR} 次）`,
          429,
          "agent_rate_limited",
        );
      }
    }

    if (this.store.countPendingChangeSets(input.projectId) >= MAX_PENDING_CHANGESETS_PER_PROJECT) {
      throw this.host.access.httpError(
        `项目待审建图提案已达上限（${MAX_PENDING_CHANGESETS_PER_PROJECT} 份），请先处理积压提案`,
        429,
        "project_pending_limit",
      );
    }

    // v1.2 P0 group_only isolation: verify every referenced existing node ID is accessible to caller!
    const allNodes = this.store.listNodes(input.projectId);
    const allNodeIdSet = new Set(allNodes.map((n) => n.id));
    const tempIdSet = new Set(
      (input.ops ?? [])
        .filter((o): o is Extract<GraphOp, { op: "add_node" }> => o.op === "add_node")
        .map((o) => o.tempId),
    );
    const checkExistingRef = (ref?: string) => {
      if (!ref || tempIdSet.has(ref)) return;
      if (allNodeIdSet.has(ref)) {
        this.host.access.assertCanAccessNode(auth, ref);
      } else {
        // Cross-project node check
        const other = this.store.getNode(ref);
        if (other && other.projectId !== input.projectId) {
          throw this.host.access.httpError(`引用的节点不属于当前项目：${ref}`, 400);
        }
      }
    };
    for (const op of input.ops ?? []) {
      if (op.op === "add_node") {
        checkExistingRef(op.parentRef);
        checkExistingRef(op.reuseExistingNodeId);
        if (op.groupIds?.length) {
          this.host.projects.assertRefsInProject(input.projectId, { groupIds: op.groupIds });
        }
      } else if (op.op === "add_edge") {
        checkExistingRef(op.fromRef);
        checkExistingRef(op.toRef);
      } else if (op.op === "link_parent") {
        checkExistingRef(op.childRef);
        checkExistingRef(op.parentRef);
      } else if (op.op === "remove_edge") {
        checkExistingRef(op.fromNodeId);
        checkExistingRef(op.toNodeId);
      }
    }

    const visibleNodes = this.visibleNodesForMember(input.projectId, auth.memberId);
    const validated = validateGraphChangeSet({
      ops: input.ops,
      perOpConfidence: input.perOpConfidence,
      source: input.source,
      ...(actingAgentId ? { proposedByAgentId: actingAgentId } : {}),
      groundedInEventIds: input.groundedInEventIds ?? [],
      groundedInArtifactIds: input.groundedInArtifactIds ?? [],
      existingNodes: allNodes,
      visibleNodes,
    });
    if (validated.fatal) {
      const code = validated.fatal.includes("tempId") ? "invalid_temp_id" : "changeset_too_large";
      throw this.host.access.httpError(validated.fatal, 400, code);
    }

    const approvals = computeOpApprovals({
      ops: validated.ops,
      existingNodes: allNodes,
      proposedByMemberId: auth.memberId,
    });
    const reviewerMemberIds = computeReviewerMemberIds(approvals, auth.memberId);
    const opStates: GraphOpState[] = validated.ops.map((_, idx) =>
      validated.issues.some((iss) => iss.opIndex === idx && iss.severity === "error")
        ? "invalid"
        : "pending",
    );

    const now = new Date().toISOString();
    const cs: GraphChangeSet = {
      id: `gcs_${randomUUID().slice(0, 8)}`,
      projectId: input.projectId,
      source: input.source,
      summary: (input.summary || "工作流建图提案").trim().slice(0, 120),
      proposedByMemberId: auth.memberId,
      ...(actingAgentId ? { proposedByAgentId: actingAgentId } : {}),
      ...(cleanIdem ? { idempotencyKey: cleanIdem } : {}),
      ops: validated.ops,
      perOpConfidence: input.perOpConfidence,
      opStates,
      approvals,
      groundedInEventIds: input.groundedInEventIds ?? [],
      groundedInArtifactIds: input.groundedInArtifactIds ?? [],
      reviewerMemberIds,
      validationIssues: validated.issues,
      status: "pending",
      baseGraphVersion: input.baseGraphVersion ?? (project.graphVersion ?? 1),
      batches: [],
      createdAt: now,
      updatedAt: now,
    };

    this.store.insertGraphChangeSet(cs);
    this.store.insertGraphMetricEvent({
      projectId: cs.projectId,
      changeSetId: cs.id,
      source: cs.source,
      event: "proposed",
      opCount: cs.ops.length,
      editedOpCount: 0,
      actorMemberId: auth.memberId,
      detail: {
        agentId: actingAgentId ?? null,
        issueCount: cs.validationIssues.length,
      },
      createdAt: now,
    });

    const notifyIds = Array.from(
      new Set([...cs.reviewerMemberIds, ...Array.from(this.projectAdminSet(project))]),
    );
    this.realtime.broadcast({
      event: "graph_changeset.created",
      projectId: cs.projectId,
      onlyMemberIds: notifyIds,
      data: {
        changeSetId: cs.id,
        source: cs.source,
        summary: cs.summary,
        opCount: cs.ops.length,
        proposedBy: cs.proposedByMemberId,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: cs.projectId,
      onlyMemberIds: notifyIds,
      data: { reason: "graph_changeset.created", changeSetId: cs.id },
    });

    if (!cleanIdem?.startsWith("sim_drill_")) {
      const proposerName =
        this.store.getMember(cs.proposedByMemberId)?.displayName ?? cs.proposedByMemberId;
      const linkUrl = this.host.access.buildNodeDeepLink(cs.projectId);
      void dispatchProjectChatBots(
        this.store,
        cs.projectId,
        {
          eventType: "graph_changeset.proposed",
          projectName: project.name,
          title: "收到待确认建图提案",
          headline: `${proposerName} 提交了 ${cs.ops.length} 项建图变更，等待确认落图`,
          summary: cs.summary.slice(0, 260),
          actorName: proposerName,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.host.access.webhookPolicy() },
      );
    }

    // Build concise natural-language hint for Agents
    const members = this.store.listMembers();
    const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? id;
    const hintParts: string[] = [];
    for (const iss of cs.validationIssues) {
      if (iss.code === "duplicate_node" && iss.suggestedExistingNodeId) {
        hintParts.push(`第 ${iss.opIndex + 1} 条建议复用 ${iss.suggestedExistingNodeId}`);
      } else if (iss.code === "downgraded_to_related") {
        hintParts.push(`第 ${iss.opIndex + 1} 条已降级为软关联`);
      } else if (iss.severity === "error") {
        hintParts.push(`第 ${iss.opIndex + 1} 条无效（${iss.message}）`);
      }
    }
    const otherReviewers = cs.reviewerMemberIds.filter((id) => id !== auth.memberId);
    if (otherReviewers.length > 0) {
      hintParts.push(`跨人依赖需 ${otherReviewers.map(nameOf).join("、")} 确认`);
    }
    hintParts.push("提案已进入待确认收件箱，请勿重复提交");

    return {
      changeSet: cs,
      changeSetId: cs.id,
      status: cs.status,
      reviewerMemberIds: cs.reviewerMemberIds,
      validationIssues: cs.validationIssues,
      approvals: cs.approvals,
      hint: `${hintParts.join("；")}。`,
    };
  }


  private collectPriorIdMap(cs: GraphChangeSet): Record<string, string> {
    const merged: Record<string, string> = {};
    for (const b of cs.batches) {
      if (b.revertedAt) continue;
      Object.assign(merged, b.idMap);
    }
    return merged;
  }


  applyGraphChangeSet(
    auth: AgentAuthContext,
    changeSetId: string,
    input: {
      acceptedOpIndexes?: number[];
      opOverrides?: Record<number, Record<string, unknown>>;
      acknowledgeNewWarnings?: boolean;
    } = {},
  ): {
    changeSet: GraphChangeSet;
    batchId: string | null;
    idMap: Record<string, string>;
    createdNodes: StoredWorkNode[];
    awaitingOps: number[];
    skippedUnauthorizedOps: number[];
  } {
    const cs = this.store.getGraphChangeSet(changeSetId);
    if (!cs) throw this.host.access.httpError("变更集不存在", 404);
    const project = this.host.access.assertCanAccessProject(auth, cs.projectId);
    if (cs.status === "rejected" || cs.status === "reverted" || cs.status === "stale") {
      throw this.host.access.httpError("变更集已关闭，无法应用", 409, "changeset_closed");
    }

    const adminIds = this.projectAdminSet(project);
    const priorIdMap = this.collectPriorIdMap(cs);
    const allNodes = this.store.listNodes(cs.projectId);
    const visibleNodes = this.visibleNodesForMember(cs.projectId, auth.memberId);

    // Step 1: Resolve target opIndexes (default scans BOTH pending AND awaiting_others!)
    const rawRequestedIndexes =
      input.acceptedOpIndexes !== undefined
        ? Array.from(new Set(input.acceptedOpIndexes))
        : cs.ops
            .map((_, idx) => idx)
            .filter((idx) => {
              const st = cs.opStates[idx];
              if (st !== "pending" && st !== "awaiting_others") return false;
              const appr = cs.approvals.find((a) => a.opIndex === idx);
              if (!appr) return true;
              return appr.requiredApproverGroups.some(
                (group, gIdx) =>
                  !appr.satisfiedGroupIndexes.includes(gIdx) &&
                  memberCanSatisfyGroup(auth.memberId, group, adminIds),
              );
            });

    if (rawRequestedIndexes.length === 0) {
      throw this.host.access.httpError("没有当前成员可确认的操作", 403, "not_an_approver");
    }

    // Step 2: Merge whitelisted opOverrides & lock partially-satisfied ops
    const nextOps = cs.ops.map((o) => ({ ...o }));
    const editedOpIndexes: number[] = [];
    const overrides = input.opOverrides ?? {};
    for (const [rawKey, rawPatch] of Object.entries(overrides)) {
      const opIdx = Number(rawKey);
      if (!Number.isInteger(opIdx) || opIdx < 0 || opIdx >= nextOps.length) {
        throw this.host.access.httpError(`无效的操作下标：${rawKey}`, 400);
      }
      const existingAppr = cs.approvals.find((a) => a.opIndex === opIdx);
      if (existingAppr && existingAppr.satisfiedGroupIndexes.length > 0) {
        throw this.host.access.httpError(
          `第 ${opIdx + 1} 条操作已有其他确认组通过，不允许再修改字段`,
          400,
          "override_locked_partial_approval",
        );
      }
      const applied = applyAllowedOpOverride(nextOps[opIdx]!, rawPatch);
      if (!applied.ok) {
        throw this.host.access.httpError(applied.error, 400, "override_not_allowed");
      }
      if (
        applied.op.op === "add_node" &&
        applied.op.reuseExistingNodeId
      ) {
        this.host.access.assertCanAccessNode(auth, applied.op.reuseExistingNodeId);
      }
      nextOps[opIdx] = applied.op;
      if (applied.edited) editedOpIndexes.push(opIdx);
    }

    // Step 3: Recompute per-op authorization on merged ops
    const nextApprovals = computeOpApprovals({
      ops: nextOps,
      existingNodes: allNodes,
      proposedByMemberId: cs.proposedByMemberId,
      priorIdMap,
      existingApprovals: cs.approvals,
    });

    const readyToApply: number[] = [];
    const awaitingOps: number[] = [];
    const skippedUnauthorizedOps: number[] = [];
    const nextOpStates = [...cs.opStates];

    for (const idx of rawRequestedIndexes) {
      if (idx < 0 || idx >= nextOps.length) continue;
      const st = nextOpStates[idx];
      if (st !== "pending" && st !== "awaiting_others") continue;

      const appr = nextApprovals[idx]!;
      const newlySatisfied: number[] = [];
      for (let gIdx = 0; gIdx < appr.requiredApproverGroups.length; gIdx++) {
        if (appr.satisfiedGroupIndexes.includes(gIdx)) continue;
        if (memberCanSatisfyGroup(auth.memberId, appr.requiredApproverGroups[gIdx]!, adminIds)) {
          newlySatisfied.push(gIdx);
        }
      }

      if (newlySatisfied.length === 0) {
        skippedUnauthorizedOps.push(idx);
        continue;
      }

      appr.satisfiedGroupIndexes = Array.from(
        new Set([...appr.satisfiedGroupIndexes, ...newlySatisfied]),
      ).sort((a, b) => a - b);

      if (appr.satisfiedGroupIndexes.length >= appr.requiredApproverGroups.length) {
        readyToApply.push(idx);
      } else {
        nextOpStates[idx] = "awaiting_others";
        awaitingOps.push(idx);
      }
    }

    if (readyToApply.length === 0 && awaitingOps.length === 0) {
      throw this.host.access.httpError("当前成员无权确认所选操作", 403, "not_an_approver", {
        skippedUnauthorizedOps,
      });
    }

    // Step 4: Re-validate readyToApply ops against live graph (with priorIdMap resolved)
    const now = new Date().toISOString();
    if (readyToApply.length > 0) {
      const subOps = readyToApply.map((idx) => resolveOpRefsWithIdMap(nextOps[idx]!, priorIdMap));
      const subConf = readyToApply.map((idx) => cs.perOpConfidence[idx] ?? 0.8);
      const recheck = validateGraphChangeSet({
        ops: subOps,
        perOpConfidence: subConf,
        source: cs.source,
        groundedInEventIds: cs.groundedInEventIds,
        groundedInArtifactIds: cs.groundedInArtifactIds,
        existingNodes: allNodes,
        visibleNodes,
        priorIdMap,
      });

      const errorOriginalIndexes = new Set<number>();
      for (const iss of recheck.issues) {
        if (iss.severity === "error") {
          const origIdx = readyToApply[iss.opIndex]!;
          errorOriginalIndexes.add(origIdx);
          nextOpStates[origIdx] = "invalid";
        }
      }
      if (errorOriginalIndexes.size > 0) {
        const allDead = nextOpStates.every(
          (s) => s === "invalid" || s === "rejected" || s === "reverted",
        );
        const updatedCs: GraphChangeSet = {
          ...cs,
          ops: nextOps,
          opStates: nextOpStates,
          approvals: nextApprovals,
          validationIssues: [
            ...cs.validationIssues.filter((i) => !errorOriginalIndexes.has(i.opIndex)),
            ...recheck.issues
              .filter((i) => i.severity === "error")
              .map((i) => ({ ...i, opIndex: readyToApply[i.opIndex]! })),
          ],
          status: allDead ? "stale" : cs.status,
          updatedAt: now,
        };
        this.store.updateGraphChangeSet(updatedCs);
        throw this.host.access.httpError("重新校验未通过：图已发生变化，部分操作已失效", 409, "changeset_stale", {
          issues: updatedCs.validationIssues,
        });
      }

      // Check for newly appeared duplicate_node warnings since proposal time (P1-5)
      if (!input.acknowledgeNewWarnings) {
        const prevDupKeys = new Set(
          cs.validationIssues
            .filter((i) => i.code === "duplicate_node")
            .map((i) => `${i.opIndex}:${i.suggestedExistingNodeId ?? ""}`),
        );
        const newDupWarnings = recheck.issues
          .filter((i) => i.code === "duplicate_node")
          .map((i) => ({ ...i, opIndex: readyToApply[i.opIndex]! }))
          .filter((i) => !prevDupKeys.has(`${i.opIndex}:${i.suggestedExistingNodeId ?? ""}`));
        if (newDupWarnings.length > 0) {
          throw this.host.access.httpError(
            "提案后项目中出现了新的相似节点，请确认复用或明确继续新建",
            409,
            "new_since_proposal",
            { newWarnings: newDupWarnings },
          );
        }
      }
    }

    // Step 5 & 6: Single-transaction atomic write
    const batchId = readyToApply.length > 0 ? `batch_${randomUUID().slice(0, 8)}` : null;
    const batchIdMap: Record<string, string> = {};
    const createdNodes: StoredWorkNode[] = [];
    const undoRecord: GraphChangeSetUndoRecord = {
      createdNodeIds: [],
      addedBlocksEdges: [],
      addedRelatedEdges: [],
      removedBlocksEdges: [],
      removedRelatedEdges: [],
      addedParentLinks: [],
      removedEdgeOrigins: [],
    };
    const actuallyAppliedIndexes: number[] = [];

    this.store.transaction(() => {
      const addNodeEntries = readyToApply
        .map((idx) => ({ idx, op: nextOps[idx]! }))
        .filter(
          (e): e is { idx: number; op: Extract<GraphOp, { op: "add_node" }> } =>
            e.op.op === "add_node",
        );

      const newNodesToPlace = addNodeEntries
        .filter((e) => !e.op.reuseExistingNodeId)
        .map((e) => ({
          tempId: e.op.tempId,
          ...(e.op.parentRef ? { parentRef: priorIdMap[e.op.parentRef] ?? e.op.parentRef } : {}),
        }));

      const batchEdgesForLayout = readyToApply
        .map((idx) => nextOps[idx]!)
        .filter((o): o is Extract<GraphOp, { op: "add_edge" }> => o.op === "add_edge")
        .map((o) => ({
          fromRef: priorIdMap[o.fromRef] ?? o.fromRef,
          toRef: priorIdMap[o.toRef] ?? o.toRef,
          kind: o.kind,
        }));

      const batchParentLinksForLayout = readyToApply
        .map((idx) => nextOps[idx]!)
        .filter((o): o is Extract<GraphOp, { op: "link_parent" }> => o.op === "link_parent")
        .map((o) => ({
          childRef: priorIdMap[o.childRef] ?? o.childRef,
          parentRef: priorIdMap[o.parentRef] ?? o.parentRef,
        }));

      const layoutPositions = computeIncrementalLayout(
        allNodes.map((n) => ({ id: n.id, posX: n.posX, posY: n.posY })),
        newNodesToPlace,
        batchEdgesForLayout,
        batchParentLinksForLayout,
      );

      // Pass 1: add_node
      for (const { idx, op } of addNodeEntries) {
        if (op.reuseExistingNodeId) {
          batchIdMap[op.tempId] = op.reuseExistingNodeId;
          nextOpStates[idx] = "applied";
          actuallyAppliedIndexes.push(idx);
          continue;
        }
        const resolvedParent = op.parentRef
          ? (batchIdMap[op.parentRef] ?? priorIdMap[op.parentRef] ?? op.parentRef)
          : undefined;
        const pos = layoutPositions[op.tempId] ?? { posX: 48, posY: 60 };
        const suggested = op.suggestedOwnerMemberIds ?? [];
        // Self becomes direct owner; others become pendingOwnerMemberIds (NEVER forced into ownerMemberIds!)
        const directOwners = suggested.filter((id) => id === auth.memberId);
        const pendingOwners = suggested.filter((id) => id !== auth.memberId);

        const created: StoredWorkNode = {
          id: `node_${randomUUID().slice(0, 8)}`,
          projectId: cs.projectId,
          title: op.title.trim(),
          description: op.description?.trim() ?? "",
          track: op.track,
          priority: op.priority ?? inferPriorityFromText(`${op.title} ${op.description ?? ""}`),
          ...(resolvedParent ? { parentId: resolvedParent } : {}),
          linkedParentIds: [],
          promotedToCanvas: false,
          groundedInEventIds: [...cs.groundedInEventIds],
          dependsOn: [],
          relatedTo: [],
          ownerMemberIds: directOwners,
          pendingOwnerMemberIds: pendingOwners,
          createdByChangeSetId: cs.id,
          groupIds: Array.from(new Set(op.groupIds ?? [])),
          groupVisibility: "project",
          artifactRefs: [],
          threadVersion: 1,
          posX: pos.posX,
          posY: pos.posY,
          createdAt: now,
          updatedAt: now,
        };
        this.store.upsertNode(created);
        batchIdMap[op.tempId] = created.id;
        undoRecord.createdNodeIds.push(created.id);
        createdNodes.push(created);
        nextOpStates[idx] = "applied";
        actuallyAppliedIndexes.push(idx);

        // Only when BOTH owners and pendingOwners are empty, trigger silent triage
        if (directOwners.length === 0 && pendingOwners.length === 0) {
          this.host.collab.createRequest({
            nodeId: created.id,
            authorMemberId: auth.memberId,
            body: created.description || created.title,
            targetMemberIds: [],
            priority: created.priority,
            blocking: false,
            acceptanceCriteria: [],
            autoScheduleTriage: false,
          });
        }
      }

      const fullIdMap = { ...priorIdMap, ...batchIdMap };
      const resolveRef = (ref: string) => fullIdMap[ref] ?? ref;

      // Pass 2: link_parent, add_edge, remove_edge
      for (const idx of readyToApply) {
        const op = nextOps[idx]!;
        if (op.op === "add_node") continue;

        if (op.op === "link_parent") {
          const childId = resolveRef(op.childRef);
          const parentId = resolveRef(op.parentRef);
          const child = this.store.getNode(childId);
          const parent = this.store.getNode(parentId);
          if (!child || !parent) {
            nextOpStates[idx] = "invalid";
            continue;
          }
          const wasPrimary = !child.parentId;
          if (wasPrimary) {
            this.store.upsertNode({ ...child, parentId, updatedAt: now });
          } else if (!child.linkedParentIds.includes(parentId) && child.parentId !== parentId) {
            this.store.upsertNode({
              ...child,
              linkedParentIds: [...child.linkedParentIds, parentId],
              updatedAt: now,
            });
          }
          undoRecord.addedParentLinks.push({ childId, parentId, wasPrimary });
          nextOpStates[idx] = "applied";
          actuallyAppliedIndexes.push(idx);
          continue;
        }

        if (op.op === "add_edge") {
          const fromId = resolveRef(op.fromRef);
          const toId = resolveRef(op.toRef);
          if (!this.store.getNode(fromId) || !this.store.getNode(toId)) {
            nextOpStates[idx] = "invalid";
            continue;
          }
          const res = this.addEdgeInternal({
            nodeId: toId,
            depNodeId: fromId,
            kind: op.kind,
            originType: "changeset",
            changeSetId: cs.id,
            actorMemberId: auth.memberId,
          });
          if (res === "added") {
            if (op.kind === "blocks") {
              undoRecord.addedBlocksEdges.push({ nodeId: toId, depNodeId: fromId });
            } else {
              undoRecord.addedRelatedEdges.push({ nodeId: toId, relatedNodeId: fromId });
            }
          }
          nextOpStates[idx] = "applied";
          actuallyAppliedIndexes.push(idx);
          continue;
        }

        if (op.op === "remove_edge") {
          const fromId = resolveRef(op.fromNodeId);
          const toId = resolveRef(op.toNodeId);
          const { removedOrigins } = this.removeEdgeInternal({
            nodeId: toId,
            depNodeId: fromId,
            kind: op.kind,
            actorMemberId: auth.memberId,
          });
          if (op.kind === "blocks") {
            undoRecord.removedBlocksEdges.push({ nodeId: toId, depNodeId: fromId });
          } else {
            undoRecord.removedRelatedEdges.push({ nodeId: toId, relatedNodeId: fromId });
          }
          undoRecord.removedEdgeOrigins.push(...removedOrigins);
          nextOpStates[idx] = "applied";
          actuallyAppliedIndexes.push(idx);
        }
      }

      // Pass 3: Persist batch & compute next ChangeSet status
      const nextBatches = [...cs.batches];
      if (batchId && actuallyAppliedIndexes.length > 0) {
        nextBatches.push({
          batchId,
          actorMemberId: auth.memberId,
          opIndexes: actuallyAppliedIndexes,
          editedOpIndexes: editedOpIndexes.filter((i) => actuallyAppliedIndexes.includes(i)),
          idMap: batchIdMap,
          undoRecord,
          appliedAt: now,
        });
      }

      const hasPendingOrAwaiting = nextOpStates.some(
        (s) => s === "pending" || s === "awaiting_others",
      );
      const hasAnyApplied = nextOpStates.some((s) => s === "applied");
      const nextStatus: GraphChangeSetStatus = !hasPendingOrAwaiting
        ? hasAnyApplied
          ? "applied"
          : "rejected"
        : hasAnyApplied || awaitingOps.length > 0
          ? "partially_applied"
          : "pending";

      const nextReviewers = computeReviewerMemberIds(
        nextApprovals.filter((_, idx) => {
          const st = nextOpStates[idx];
          return st === "pending" || st === "awaiting_others";
        }),
        cs.proposedByMemberId,
      );

      const updatedCs: GraphChangeSet = {
        ...cs,
        ops: nextOps,
        opStates: nextOpStates,
        approvals: nextApprovals,
        reviewerMemberIds: nextReviewers,
        status: nextStatus,
        batches: nextBatches,
        updatedAt: now,
      };
      this.store.updateGraphChangeSet(updatedCs);

      if (actuallyAppliedIndexes.length > 0) {
        this.store.insertGraphMetricEvent({
          projectId: cs.projectId,
          changeSetId: cs.id,
          source: cs.source,
          event: nextStatus === "applied" ? "applied" : "partially_applied",
          opCount: actuallyAppliedIndexes.length,
          editedOpCount: editedOpIndexes.filter((i) => actuallyAppliedIndexes.includes(i)).length,
          actorMemberId: auth.memberId,
          detail: { batchId, createdNodeIds: undoRecord.createdNodeIds },
          createdAt: now,
        });
      }
    });

    const finalCs = this.store.getGraphChangeSet(cs.id)!;

    if (batchId && actuallyAppliedIndexes.length > 0) {
      this.realtime.broadcast({
        event: "graph_changeset.applied",
        projectId: cs.projectId,
        data: {
          changeSetId: cs.id,
          batchId,
          createdNodeIds: undoRecord.createdNodeIds,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: cs.projectId,
        data: { reason: "graph_changeset.applied", changeSetId: cs.id, batchId },
      });
    }

    if (awaitingOps.length > 0) {
      const awaitingMembers = new Set<string>();
      for (const idx of awaitingOps) {
        const appr = finalCs.approvals[idx];
        if (!appr) continue;
        appr.requiredApproverGroups.forEach((group, gIdx) => {
          if (!appr.satisfiedGroupIndexes.includes(gIdx)) {
            for (const m of group) awaitingMembers.add(m);
          }
        });
      }
      if (awaitingMembers.size > 0) {
        this.realtime.broadcast({
          event: "graph_changeset.awaiting_you",
          projectId: cs.projectId,
          onlyMemberIds: Array.from(awaitingMembers),
          data: { changeSetId: cs.id, opIndexes: awaitingOps },
        });
      }
    }

    return {
      changeSet: finalCs,
      batchId: actuallyAppliedIndexes.length > 0 ? batchId : null,
      idMap: batchIdMap,
      createdNodes,
      awaitingOps,
      skippedUnauthorizedOps,
    };
  }


  rejectGraphChangeSet(
    auth: AgentAuthContext,
    changeSetId: string,
    input: { opIndexes?: number[]; reason?: string } = {},
  ): GraphChangeSet {
    const cs = this.store.getGraphChangeSet(changeSetId);
    if (!cs) throw this.host.access.httpError("变更集不存在", 404);
    const project = this.host.access.assertCanAccessProject(auth, cs.projectId);
    if (cs.status === "rejected" || cs.status === "reverted" || cs.status === "stale") {
      throw this.host.access.httpError("变更集已关闭", 409, "changeset_closed");
    }

    const adminIds = this.projectAdminSet(project);
    const isAdmin = adminIds.has(auth.memberId);
    const targetIndexes =
      input.opIndexes !== undefined
        ? Array.from(new Set(input.opIndexes))
        : cs.ops
            .map((_, idx) => idx)
            .filter((idx) => cs.opStates[idx] === "pending" || cs.opStates[idx] === "awaiting_others");

    const nextOpStates = [...cs.opStates];
    const rejectedTempIds = new Set<string>();
    const rejectedNow: number[] = [];

    for (const idx of targetIndexes) {
      if (idx < 0 || idx >= cs.ops.length) continue;
      const st = nextOpStates[idx];
      if (st !== "pending" && st !== "awaiting_others") continue;
      const appr = cs.approvals[idx];
      const canReject =
        isAdmin ||
        cs.proposedByMemberId === auth.memberId ||
        Boolean(
          appr?.requiredApproverGroups.some((g) => memberCanSatisfyGroup(auth.memberId, g, adminIds)),
        );
      if (!canReject) {
        throw this.host.access.httpError(`无权拒绝第 ${idx + 1} 条操作`, 403, "not_an_approver");
      }
      nextOpStates[idx] = "rejected";
      rejectedNow.push(idx);
      const op = cs.ops[idx]!;
      if (op.op === "add_node") rejectedTempIds.add(op.tempId);
    }

    // Cascade rejection to ops referencing rejected tempIds
    if (rejectedTempIds.size > 0) {
      for (let i = 0; i < cs.ops.length; i++) {
        if (nextOpStates[i] !== "pending" && nextOpStates[i] !== "awaiting_others") continue;
        const op = cs.ops[i]!;
        const refsRejected =
          (op.op === "add_edge" &&
            (rejectedTempIds.has(op.fromRef) || rejectedTempIds.has(op.toRef))) ||
          (op.op === "link_parent" &&
            (rejectedTempIds.has(op.childRef) || rejectedTempIds.has(op.parentRef))) ||
          (op.op === "add_node" && Boolean(op.parentRef && rejectedTempIds.has(op.parentRef)));
        if (refsRejected) {
          nextOpStates[i] = "rejected";
          rejectedNow.push(i);
        }
      }
    }

    const now = new Date().toISOString();
    const hasPending = nextOpStates.some((s) => s === "pending" || s === "awaiting_others");
    const hasApplied = nextOpStates.some((s) => s === "applied");
    const nextStatus: GraphChangeSetStatus = hasPending
      ? hasApplied
        ? "partially_applied"
        : "pending"
      : hasApplied
        ? "applied"
        : "rejected";

    const updated: GraphChangeSet = {
      ...cs,
      opStates: nextOpStates,
      status: nextStatus,
      updatedAt: now,
    };
    this.store.updateGraphChangeSet(updated);
    this.store.insertGraphMetricEvent({
      projectId: cs.projectId,
      changeSetId: cs.id,
      source: cs.source,
      event: "rejected",
      opCount: rejectedNow.length,
      editedOpCount: 0,
      actorMemberId: auth.memberId,
      detail: { opIndexes: rejectedNow, ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}) },
      createdAt: now,
    });

    this.realtime.broadcast({
      event: "graph_changeset.rejected",
      projectId: cs.projectId,
      onlyMemberIds: [cs.proposedByMemberId],
      data: {
        changeSetId: cs.id,
        opIndexes: rejectedNow,
        ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: cs.projectId,
      onlyMemberIds: Array.from(new Set([...cs.reviewerMemberIds, ...Array.from(adminIds)])),
      data: { reason: "graph_changeset.rejected", changeSetId: cs.id },
    });
    return updated;
  }


  revertGraphChangeSet(
    auth: AgentAuthContext,
    changeSetId: string,
    input: { batchId?: string; mode?: "full" | "partial" } = {},
  ): {
    changeSet: GraphChangeSet;
    revertedOpIndexes: number[];
    conflicts?: Array<{ nodeId: string; title: string; reason: string }>;
  } {
    const cs = this.store.getGraphChangeSet(changeSetId);
    if (!cs) throw this.host.access.httpError("变更集不存在", 404);
    const project = this.host.access.assertCanAccessProject(auth, cs.projectId);
    const adminIds = this.projectAdminSet(project);

    const activeBatches = cs.batches.filter((b) => !b.revertedAt);
    if (activeBatches.length === 0) {
      throw this.host.access.httpError("没有可撤销的已应用批次", 409, "changeset_closed");
    }

    const targetBatch = input.batchId
      ? activeBatches.find((b) => b.batchId === input.batchId)
      : activeBatches[activeBatches.length - 1];
    if (!targetBatch) {
      throw this.host.access.httpError("指定的批次不存在或已撤销", 404);
    }

    const canRevert =
      adminIds.has(auth.memberId) ||
      targetBatch.actorMemberId === auth.memberId ||
      cs.reviewerMemberIds.includes(auth.memberId);
    if (!canRevert) {
      throw this.host.access.httpError("权限不足：仅确认人、审核人或管理员可撤销该批次", 403, "not_an_approver");
    }

    // Must revert batches in reverse chronological order
    const latestActive = activeBatches[activeBatches.length - 1]!;
    if (targetBatch.batchId !== latestActive.batchId) {
      throw this.host.access.httpError(
        "同一变更集存在更晚的未撤销批次，请按时间倒序先撤销最新批次",
        409,
        "revert_order",
        { latestBatchId: latestActive.batchId },
      );
    }

    const nowMs = Date.now();
    const appliedMs = Date.parse(targetBatch.appliedAt);
    const withinWindow = Number.isFinite(appliedMs) && nowMs - appliedMs <= UNDO_WINDOW_MS;
    const mode = input.mode ?? "full";

    const createdSet = new Set(targetBatch.undoRecord.createdNodeIds);
    const conflicts: Array<{ nodeId: string; title: string; reason: string }> = [];
    const blockedNodeIds = new Set<string>();

    if (!withinWindow && createdSet.size > 0) {
      const allNodes = this.store.listNodes(cs.projectId);
      for (const createdId of createdSet) {
        const createdNode = allNodes.find((n) => n.id === createdId);
        const title = createdNode?.title ?? createdId;
        // 1. Referenced externally by nodes outside this batch
        const externalRefs = allNodes.filter(
          (other) =>
            !createdSet.has(other.id) &&
            (other.dependsOn.includes(createdId) ||
              (other.relatedTo ?? []).includes(createdId) ||
              other.parentId === createdId ||
              other.linkedParentIds.includes(createdId)),
        );
        if (externalRefs.length > 0) {
          blockedNodeIds.add(createdId);
          conflicts.push({
            nodeId: createdId,
            title,
            reason: `已被外部节点 ${externalRefs.map((n) => n.title).join("、")} 引用`,
          });
          continue;
        }
        // 2. Referenced by a later non-reverted batch of ANY changeset
        const laterCs = this.store
          .listGraphChangeSets(cs.projectId, { limit: 100 })
          .filter((other) => other.id !== cs.id)
          .some((other) =>
            other.batches.some(
              (b) =>
                !b.revertedAt &&
                b.appliedAt > targetBatch.appliedAt &&
                (b.undoRecord.addedBlocksEdges.some(
                  (e) => e.nodeId === createdId || e.depNodeId === createdId,
                ) ||
                  b.undoRecord.addedRelatedEdges.some(
                    (e) => e.nodeId === createdId || e.relatedNodeId === createdId,
                  ) ||
                  b.undoRecord.addedParentLinks.some(
                    (l) => l.childId === createdId || l.parentId === createdId,
                  )),
            ),
          );
        if (laterCs) {
          blockedNodeIds.add(createdId);
          conflicts.push({
            nodeId: createdId,
            title,
            reason: "已被更晚的变更集批次引用",
          });
        }
      }

      if (conflicts.length > 0 && mode !== "partial") {
        throw this.host.access.httpError(
          "撤销的内容已被后续节点或变更集引用，无法整批撤销",
          409,
          "revert_has_dependents",
          { conflicts },
        );
      }
    }

    const now = new Date().toISOString();
    const revertedTempIds = new Set<string>();
    for (const [tid, nid] of Object.entries(targetBatch.idMap)) {
      if (!blockedNodeIds.has(nid)) {
        revertedTempIds.add(tid);
      }
    }

    this.store.transaction(() => {
      const undo = targetBatch.undoRecord;

      // 1. Restore removed edges & origins
      for (const e of undo.removedBlocksEdges) {
        const node = this.store.getNode(e.nodeId);
        if (node && !node.dependsOn.includes(e.depNodeId) && this.store.getNode(e.depNodeId)) {
          this.store.upsertNode({
            ...node,
            dependsOn: [...node.dependsOn, e.depNodeId],
            updatedAt: now,
          });
        }
      }
      for (const e of undo.removedRelatedEdges) {
        const node = this.store.getNode(e.nodeId);
        if (node && !(node.relatedTo ?? []).includes(e.relatedNodeId) && this.store.getNode(e.relatedNodeId)) {
          this.store.upsertNode({
            ...node,
            relatedTo: [...(node.relatedTo ?? []), e.relatedNodeId],
            updatedAt: now,
          });
        }
      }
      for (const eo of undo.removedEdgeOrigins) {
        this.store.insertEdgeOrigin(eo);
      }

      // 2. Remove added edges & origins
      for (const e of undo.addedBlocksEdges) {
        if (blockedNodeIds.has(e.nodeId) || blockedNodeIds.has(e.depNodeId)) continue;
        this.removeEdgeInternal({
          nodeId: e.nodeId,
          depNodeId: e.depNodeId,
          kind: "blocks",
          actorMemberId: auth.memberId,
        });
      }
      for (const e of undo.addedRelatedEdges) {
        if (blockedNodeIds.has(e.nodeId) || blockedNodeIds.has(e.relatedNodeId)) continue;
        this.removeEdgeInternal({
          nodeId: e.nodeId,
          depNodeId: e.relatedNodeId,
          kind: "related",
          actorMemberId: auth.memberId,
        });
      }

      // 3. Remove added parent links
      for (const pl of undo.addedParentLinks) {
        if (blockedNodeIds.has(pl.childId)) continue;
        const child = this.store.getNode(pl.childId);
        if (!child) continue;
        if (pl.wasPrimary && child.parentId === pl.parentId) {
          const next: StoredWorkNode = { ...child, updatedAt: now };
          delete next.parentId;
          this.store.upsertNode(next);
        } else if (child.linkedParentIds.includes(pl.parentId)) {
          this.store.upsertNode({
            ...child,
            linkedParentIds: child.linkedParentIds.filter((id) => id !== pl.parentId),
            updatedAt: now,
          });
        }
      }

      // 4. Soft-delete unblocked created nodes
      for (const nid of undo.createdNodeIds) {
        if (blockedNodeIds.has(nid)) continue;
        const existing = this.store.getNode(nid);
        if (!existing) continue;
        this.store.markNodeDeleted(nid, now, {
          downstreamDepNodeIds: [],
          downstreamRelatedNodeIds: [],
          detachedPrimaryChildIds: [],
          detachedLinkedChildIds: [],
          deletedByMemberId: auth.memberId,
        });
      }

      // 5. Update batch & opStates, AND cascade-invalidate pending/awaiting ops referencing reverted tempIds (v1.2 P0)
      const nextOpStates = [...cs.opStates];
      for (const opIdx of targetBatch.opIndexes) {
        const op = cs.ops[opIdx];
        if (op?.op === "add_node" && blockedNodeIds.has(targetBatch.idMap[op.tempId] ?? "")) {
          continue;
        }
        nextOpStates[opIdx] = "reverted";
      }
      if (revertedTempIds.size > 0) {
        for (let i = 0; i < cs.ops.length; i++) {
          if (nextOpStates[i] !== "pending" && nextOpStates[i] !== "awaiting_others") continue;
          const op = cs.ops[i]!;
          const refsReverted =
            (op.op === "add_edge" &&
              (revertedTempIds.has(op.fromRef) || revertedTempIds.has(op.toRef))) ||
            (op.op === "link_parent" &&
              (revertedTempIds.has(op.childRef) || revertedTempIds.has(op.parentRef))) ||
            (op.op === "add_node" && Boolean(op.parentRef && revertedTempIds.has(op.parentRef)));
          if (refsReverted) {
            nextOpStates[i] = "invalid";
          }
        }
      }

      const nextBatches = cs.batches.map((b) =>
        b.batchId === targetBatch.batchId
          ? { ...b, revertedAt: now, revertedByMemberId: auth.memberId }
          : b,
      );
      const anyActiveBatch = nextBatches.some((b) => !b.revertedAt);
      const anyPending = nextOpStates.some((s) => s === "pending" || s === "awaiting_others");
      const nextStatus: GraphChangeSetStatus = anyActiveBatch
        ? anyPending
          ? "partially_applied"
          : "applied"
        : anyPending
          ? "pending"
          : "reverted";

      this.store.updateGraphChangeSet({
        ...cs,
        opStates: nextOpStates,
        batches: nextBatches,
        status: nextStatus,
        updatedAt: now,
      });

      this.store.insertGraphMetricEvent({
        projectId: cs.projectId,
        changeSetId: cs.id,
        source: cs.source,
        event: "reverted",
        opCount: targetBatch.opIndexes.length,
        editedOpCount: 0,
        actorMemberId: auth.memberId,
        detail: { batchId: targetBatch.batchId, withinWindow, mode, conflictCount: conflicts.length },
        createdAt: now,
      });
    });

    const finalCs = this.store.getGraphChangeSet(cs.id)!;
    this.realtime.broadcast({
      event: "graph_changeset.reverted",
      projectId: cs.projectId,
      data: { changeSetId: cs.id, batchId: targetBatch.batchId },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: cs.projectId,
      data: { reason: "graph_changeset.reverted", changeSetId: cs.id, batchId: targetBatch.batchId },
    });

    return {
      changeSet: finalCs,
      revertedOpIndexes: targetBatch.opIndexes,
      ...(conflicts.length > 0 ? { conflicts } : {}),
    };
  }


  // ---- Graph Metrics Aggregation (v1.2 §14) ----

  getGraphMetrics(auth: AgentAuthContext, projectId: string, days = 28): GraphMetricsSummary {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!actor || !isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可查看建图效果统计", 403);
    }

    const safeDays = Math.max(1, Math.min(365, Math.round(days)));
    const sinceIso = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString();
    const events = this.store.listGraphMetricEvents(projectId, sinceIso);

    const bySource: GraphMetricsSummary["bySource"] = {};
    const ensureBucket = (src: string) => {
      if (!bySource[src]) {
        bySource[src] = {
          proposedOps: 0,
          appliedOps: 0,
          appliedUnedited: 0,
          rejectedOps: 0,
          revertedOps: 0,
          autoApplied: 0,
          downgraded: 0,
          flaggedWrong: 0,
        };
      }
      return bySource[src]!;
    };

    const claimHours: number[] = [];
    let pendingClaimed = 0;
    let pendingDeclined = 0;
    const recentFlaggedWrong: GraphMetricsSummary["recentFlaggedWrong"] = [];

    for (const ev of events) {
      const src = ev.source ?? "unknown";
      if (ev.event === "proposed") {
        ensureBucket(src).proposedOps += ev.opCount;
      } else if (ev.event === "applied" || ev.event === "partially_applied") {
        const b = ensureBucket(src);
        b.appliedOps += ev.opCount;
        b.appliedUnedited += Math.max(0, ev.opCount - ev.editedOpCount);
      } else if (ev.event === "rejected") {
        ensureBucket(src).rejectedOps += ev.opCount;
      } else if (ev.event === "reverted") {
        ensureBucket(src).revertedOps += ev.opCount;
      } else if (ev.event === "request_rule_auto_applied") {
        const b = ensureBucket("request_rule");
        b.autoApplied = (b.autoApplied ?? 0) + 1;
        b.appliedOps += ev.opCount;
        b.appliedUnedited += ev.opCount;
      } else if (ev.event === "request_rule_downgraded") {
        const b = ensureBucket("request_rule");
        b.downgraded = (b.downgraded ?? 0) + ev.opCount;
      } else if (ev.event === "edge_flagged_wrong") {
        const b = ensureBucket(src);
        b.flaggedWrong = (b.flaggedWrong ?? 0) + 1;
        if (recentFlaggedWrong.length < 20) {
          recentFlaggedWrong.push({
            id: ev.id,
            ...(typeof ev.detail.nodeId === "string" ? { nodeId: ev.detail.nodeId } : {}),
            ...(typeof ev.detail.depNodeId === "string" ? { depNodeId: ev.detail.depNodeId } : {}),
            ...(typeof ev.detail.originType === "string" ? { originType: ev.detail.originType } : {}),
            ...(typeof ev.detail.reason === "string" ? { reason: ev.detail.reason } : {}),
            ...(ev.actorMemberId ? { actorMemberId: ev.actorMemberId } : {}),
            createdAt: ev.createdAt,
          });
        }
      } else if (ev.event === "pending_owner_claimed") {
        pendingClaimed += 1;
        if (typeof ev.detail.hoursToClaim === "number" && Number.isFinite(ev.detail.hoursToClaim)) {
          claimHours.push(ev.detail.hoursToClaim);
        }
      } else if (ev.event === "pending_owner_declined") {
        pendingDeclined += 1;
      }
    }

    const allNodes = this.store.listNodes(projectId);
    const recentNodes = allNodes.filter((n) => n.createdAt >= sinceIso);
    const autoNodes = recentNodes.filter((n) => Boolean(n.createdByChangeSetId));
    const autoShareOfNewNodes =
      recentNodes.length > 0 ? Math.round((autoNodes.length / recentNodes.length) * 100) / 100 : 0;
    const weeks = Math.max(1, safeDays / 7);
    const autoCreatedNodesPerWeek = Math.round((autoNodes.length / weeks) * 10) / 10;

    const recentOrigins = this.store
      .listEdgeOrigins({ projectId })
      .filter((eo) => eo.createdAt >= sinceIso);
    const autoOrigins = recentOrigins.filter(
      (eo) => eo.originType === "changeset" || eo.originType === "request_rule",
    );
    const autoShareOfNewEdges =
      recentOrigins.length > 0
        ? Math.round((autoOrigins.length / recentOrigins.length) * 100) / 100
        : 0;

    const nodeById = new Map(allNodes.map((n) => [n.id, n]));
    let crossBlocks = 0;
    let crossRelated = 0;
    for (const n of allNodes) {
      for (const depId of n.dependsOn) {
        const dep = nodeById.get(depId);
        if (dep && dep.track !== n.track) crossBlocks++;
      }
      for (const relId of n.relatedTo ?? []) {
        const rel = nodeById.get(relId);
        if (rel && rel.track !== n.track) crossRelated++;
      }
    }

    claimHours.sort((a, b) => a - b);
    const medianHoursToClaim =
      claimHours.length > 0
        ? claimHours[Math.floor(claimHours.length / 2)]!
        : null;

    return {
      days: safeDays,
      bySource,
      autoShareOfNewNodes,
      autoShareOfNewEdges,
      autoCreatedNodesPerWeek,
      crossTrackEdges: { blocks: crossBlocks, related: crossRelated },
      pendingOwner: {
        claimed: pendingClaimed,
        declined: pendingDeclined,
        medianHoursToClaim,
      },
      recentFlaggedWrong,
    };
  }
}
