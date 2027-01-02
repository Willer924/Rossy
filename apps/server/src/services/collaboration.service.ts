import { randomUUID } from "node:crypto";
import { aggregateOwnershipVotes, canViewNode, computeOwnerFingerprint, detectWorktreeConflicts, evaluateActionGate, inferPriorityFromText, isProjectAdmin, normalizeNodeOwnership, resolveNodeAccountability, type FileConflictAdvisory, type HandoffTransferMode, type Member, type OwnershipVerdict, type OwnershipVote, type PriorityLevel, type PrivateDraft, type ProposedDownstreamRequest, type RequestIntent, type RiskFlag, type ThreadItem, type UnifiedElicitation, type WorktreeSnapshot } from "../../../../packages/protocol/src/index.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredAgentIdentity, StoredWorkNode } from "../store.ts";
import { dispatchProjectChatBots } from "../chatBots.ts";
import { dispatchAgentWebhooks } from "../webhooks.ts";
import type { AgentAuthContext } from "./types.ts";
import type { RossyService } from "../service.ts";

export class CollaborationService {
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

  dispose(): void {
    for (const timer of this.triageTimers.values()) {
      clearTimeout(timer);
    }
    this.triageTimers.clear();
  }

  private readonly triageTimers = new Map<string, ReturnType<typeof setTimeout>>();


  /**
   * Restores pending silent-triage schedules from SQLite on startup so a server restart
   * never orphans unassigned requests in `triaging` state.
   */
  recoverPendingTriages(): number {
    let recovered = 0;
    let schedules: ReturnType<RossyStore["listPendingTriageSchedules"]>;
    try {
      schedules = this.store.listPendingTriageSchedules();
    } catch {
      return 0;
    }
    const nowMs = Date.now();
    for (const sched of schedules) {
      if (this.triageTimers.has(sched.requestId)) continue;
      const reqItem = this.store.findRequestThreadItem(sched.requestId);
      if (
        !reqItem ||
        !reqItem.request ||
        (reqItem.request.status !== "triaging" && reqItem.request.status !== "open")
      ) {
        this.store.deleteTriageSchedule(sched.requestId);
        continue;
      }
      const dueMs = Date.parse(sched.dueAt);
      const delayMs = Number.isFinite(dueMs) ? Math.max(0, dueMs - nowMs) : 0;
      const timer = setTimeout(() => {
        this.triageTimers.delete(sched.requestId);
        try {
          this.finalizeTriage(sched.requestId);
        } catch {
          this.store.deleteTriageSchedule(sched.requestId);
        }
      }, delayMs);
      timer.unref?.();
      this.triageTimers.set(sched.requestId, timer);
      recovered += 1;
    }
    return recovered;
  }


  private scheduleTriageTimer(requestId: string, nodeId: string, projectId: string): void {
    const nowMs = Date.now();
    const dueAt = new Date(nowMs + this.host.defaultTriageWindowMs).toISOString();
    this.store.upsertTriageSchedule({
      requestId,
      nodeId,
      projectId,
      dueAt,
      createdAt: new Date(nowMs).toISOString(),
    });
    const prev = this.triageTimers.get(requestId);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.triageTimers.delete(requestId);
      try {
        this.finalizeTriage(requestId);
      } catch {
        this.store.deleteTriageSchedule(requestId);
      }
    }, this.host.defaultTriageWindowMs);
    timer.unref?.();
    this.triageTimers.set(requestId, timer);
  }


  clearTriageTimer(requestId: string): void {
    const timer = this.triageTimers.get(requestId);
    if (timer) {
      clearTimeout(timer);
      this.triageTimers.delete(requestId);
    }
    this.store.deleteTriageSchedule(requestId);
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
    intent?: RequestIntent;
    handoffMode?: HandoffTransferMode;
    handoffBatchId?: string;
    retainPreviousOwner?: boolean;
    priority?: PriorityLevel;
    blocking?: boolean;
    requiresBusinessAcceptance?: boolean;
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
    const reqProject = this.store.getProject(node.projectId);
    this.host.access.assertMembersInWorkspace(
      reqProject?.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.authorMemberId),
      input.targetMemberIds ?? [],
    );
    this.host.projects.assertRefsInProject(node.projectId, {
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
    const targets = Array.from(new Set((input.targetMemberIds ?? []).filter(Boolean)));
    if (
      input.requiresBusinessAcceptance === true &&
      input.intent !== undefined &&
      input.intent !== "accept"
    ) {
      throw this.host.access.httpError(
        "“需业务验收”不能与请答复、请接手或请产出前置同时生效；请直接选择“请业务验收”，如需先移交再验收请分两条请求发起",
        400,
      );
    }
    const effectiveIntent: RequestIntent =
      input.intent ?? (input.requiresBusinessAcceptance ? "accept" : "ask");
    const effectiveRequiresBusinessAcceptance =
      effectiveIntent === "accept" || Boolean(input.requiresBusinessAcceptance);
    const handoffMode: HandoffTransferMode | undefined =
      effectiveIntent === "handoff" ? (input.handoffMode ?? "replace_primary") : undefined;
    const batchId = handoffMode === "add_co_owner" ? input.handoffBatchId : undefined;
    if (batchId !== undefined && !/^[A-Za-z0-9_-]{1,80}$/.test(batchId)) {
      throw this.host.access.httpError("共同交付邀请批次无效", 400);
    }

    // Permission boundary: asking or handing off MUST NOT implicitly grant access to a group_only node.
    if (reqProject && targets.length > 0) {
      const groups = this.store.listGroupsForProject(node.projectId);
      for (const targetId of targets) {
        const viewer = this.store.getMember(targetId);
        if (!viewer || !canViewNode({ node, project: reqProject, groups, viewer })) {
          throw this.host.access.httpError(
            "目标成员无权查看该节点（可能为私密小组节点），请先将其加入协作范围后再发起请求",
            403,
          );
        }
      }
    }

    if (effectiveIntent === "handoff") {
      if (targets.length > 1) {
        throw this.host.access.httpError(
          "每张接手邀请只面向 1 位目标成员；如需邀请多位共同交付人，请分别发起邀请",
          400,
        );
      }
      if (
        handoffMode === "replace_primary" &&
        targets.length === 1 &&
        node.primaryOwnerMemberId === targets[0] &&
        node.ownerMemberIds.length === 1
      ) {
        throw this.host.access.httpError("目标成员已是当前节点的唯一主责人", 400);
      }
    }

    const originalOwnerIds = [...node.ownerMemberIds];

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
        intent: effectiveIntent,
        ...(handoffMode ? { handoffMode } : {}),
        ...(batchId ? { handoffBatchId: batchId } : {}),
        ...(effectiveIntent === "handoff" && input.retainPreviousOwner === true
          ? { retainPreviousOwner: true }
          : {}),
        ...(effectiveIntent === "handoff"
          ? {
              handoffDecision: "pending" as const,
              baseOwnerFingerprint: computeOwnerFingerprint(node),
            }
          : {}),
        targetMemberIds: targets,
        priority: input.priority ?? inferPriorityFromText(input.body),
        blocking: Boolean(input.blocking),
        ...(effectiveRequiresBusinessAcceptance ? { requiresBusinessAcceptance: true } : {}),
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

    // P0 accountability separation: creating a request NEVER mutates node.ownerMemberIds directly.
    // 'ask' / 'accept' never transfer ownership; 'handoff' only takes effect after explicit recipient acceptance.
    if (targets.length === 0 && input.autoScheduleTriage !== false) {
      // Open persistent silent triage window for unassigned request (survives server restarts).
      this.scheduleTriageTimer(requestId, node.id, node.projectId);
    }

    const createdDispatches = this.host.handoff.enqueueRequestDispatches(node, item);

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
        dispatchIds: createdDispatches.map((d) => d.id),
      },
    });

    // Fire outbound signed webhooks asynchronously to OpenClaw / LangGraph agents.
    void dispatchAgentWebhooks(
      this.store,
      this.host.access.webhookRecipients(node.projectId, node.id),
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
      { policy: this.host.access.webhookPolicy() },
    );

    if (!node.id.startsWith("node_sim_") && node.groupVisibility !== "group_only") {
      const proj = this.store.getProject(node.projectId);
      const authorName = this.store.getMember(item.authorMemberId)?.displayName ?? item.authorMemberId;
      const targetNames = targets
        .map((id) => this.store.getMember(id)?.displayName ?? id)
        .join("、");
      const linkUrl = this.host.access.buildNodeDeepLink(node.projectId, node.id);
      void dispatchProjectChatBots(
        this.store,
        node.projectId,
        {
          eventType: "request.created",
          projectName: proj?.name ?? node.projectId,
          title: input.blocking ? "收到阻塞协作请求" : "收到新协作请求",
          headline: targetNames ? `${authorName} @ ${targetNames}` : `${authorName} 发起了协作请求`,
          summary: item.body.slice(0, 260),
          actorName: authorName,
          nodeTitle: node.title,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.host.access.webhookPolicy() },
      );
    }

    if (targets.length > 0 && effectiveIntent === "deliver") {
      this.host.graph.onRequestTargetsKnown(requestId, targets, input.authorMemberId, originalOwnerIds);
    }

    return item;
  }

  /**
   * Explicit human decision flow for `intent === "handoff"` invitations.
   * Decision 1A: accepting `replace_primary` transfers primary ownership and removes the previous
   * primary owner from `ownerMemberIds` unless `retainPreviousOwner === true`.
   * Accepting business ownership NEVER implicitly authorizes the recipient's personal Agent to read artifacts.
   */
  respondHandoffRequest(input: {
    auth: AgentAuthContext;
    requestId: string;
    decision: "accept" | "decline" | "cancel";
    reason?: string;
  }): { node: StoredWorkNode; requestItem: ThreadItem } {
    if (input.auth.agentId || input.auth.principalKind === "agent_token") {
      throw this.host.access.httpError("接手或拒绝移交必须由本人亲自确认，Agent 不可代签", 403);
    }
    const reqItem = this.store.findRequestThreadItem(input.requestId);
    if (!reqItem || !reqItem.request) {
      throw this.host.access.httpError(`请求不存在：${input.requestId}`, 404);
    }
    const req = reqItem.request;
    if (req.intent !== "handoff") {
      throw this.host.access.httpError("该请求不是接手邀请，无需执行接手确认", 400);
    }
    if (req.status === "resolved" || (req.handoffDecision && req.handoffDecision !== "pending")) {
      throw this.host.access.httpError("这条接手邀请已处理，不能重复操作", 409);
    }

    const node = this.host.access.assertCanAccessNode(
      { memberId: input.auth.memberId, principalKind: "user_session" },
      reqItem.nodeId,
    );
    const project = this.store.getProject(node.projectId)!;
    const actor = this.store.getMember(input.auth.memberId)!;

    if (input.decision === "cancel") {
      const accountability = resolveNodeAccountability(node);
      const canCancel =
        reqItem.authorMemberId === actor.id ||
        accountability.primaryOwnerId === actor.id ||
        node.ownerMemberIds.includes(actor.id) ||
        isProjectAdmin(project, actor);
      if (!canCancel) {
        throw this.host.access.httpError("仅发起人、当前负责人或项目管理员可撤回接手邀请", 403);
      }
    } else {
      if (!req.targetMemberIds.includes(actor.id)) {
        throw this.host.access.httpError("仅受邀接手的成员本人可接受或拒绝此次移交", 403);
      }
      if (input.decision === "decline" && !(input.reason ?? "").trim()) {
        throw this.host.access.httpError("拒绝接手时请填写简短原因，方便原负责人安排", 400);
      }
    }

    const now = new Date().toISOString();
    const reasonClean = (input.reason ?? "").trim().slice(0, 320);

    const updatedNode = this.store.transaction(() => {
      const latest = this.store.findRequestThreadItem(input.requestId)?.request;
      if (!latest || latest.status === "resolved" ||
          (latest.handoffDecision && latest.handoffDecision !== "pending")) {
        throw this.host.access.httpError("接手邀请已处理，请刷新待办", 409);
      }
      const fresh = this.store.getNode(node.id);
      if (!fresh) throw this.host.access.httpError("节点已不存在", 404);
      let nextNode = fresh;

      if (input.decision === "accept") {
        const before = computeOwnerFingerprint(fresh);
        if (
          latest.baseOwnerFingerprint &&
          latest.baseOwnerFingerprint !== before &&
          !this.isLegacyTriageAddition(fresh, latest, actor.id)
        ) {
          throw this.host.access.httpError(
            "当前节点负责人已变化，请发起人核对后撤回并重新邀请",
            409,
          );
        }
        const mode: HandoffTransferMode = latest.handoffMode ?? "replace_primary";
        const accountability = resolveNodeAccountability(fresh);
        let nextOwnerIds = [...fresh.ownerMemberIds];
        let nextPrimary: string | null | undefined = fresh.primaryOwnerMemberId;

        if (mode === "replace_primary") {
          const prevPrimary = accountability.primaryOwnerId;
          if (!latest.retainPreviousOwner) {
            if (prevPrimary && prevPrimary !== actor.id) {
              nextOwnerIds = nextOwnerIds.filter((id) => id !== prevPrimary);
            } else if (!prevPrimary && reqItem.authorMemberId !== actor.id) {
              nextOwnerIds = nextOwnerIds.filter((id) => id !== reqItem.authorMemberId);
            }
          }
          if (!nextOwnerIds.includes(actor.id)) nextOwnerIds.unshift(actor.id);
          nextPrimary = actor.id;
        } else {
          if (!nextOwnerIds.includes(actor.id)) nextOwnerIds.push(actor.id);
          nextPrimary = accountability.primaryOwnerId ?? (nextOwnerIds.length === 1 ? actor.id : null);
        }

        const normalized = normalizeNodeOwnership({
          ownerMemberIds: nextOwnerIds,
          primaryOwnerMemberId: nextPrimary,
        });
        nextNode = {
          ...fresh,
          ownerMemberIds: normalized.ownerMemberIds,
          ...(normalized.primaryOwnerMemberId
            ? { primaryOwnerMemberId: normalized.primaryOwnerMemberId }
            : {}),
          pendingOwnerMemberIds: (fresh.pendingOwnerMemberIds ?? []).filter((id) => id !== actor.id),
          updatedAt: now,
        };
        if (!normalized.primaryOwnerMemberId) {
          delete nextNode.primaryOwnerMemberId;
        }
        this.store.upsertNode(nextNode);
        // A legacy sole owner can confirm without changing the owner list.
        // Persisting their implicit primary still changes the fingerprint.
        const after = computeOwnerFingerprint(nextNode);
        if (mode === "add_co_owner" && before !== after && latest.baseOwnerFingerprint === before) {
          this.store.advanceCoOwnerInvitations(reqItem, before, after);
        }
      }

      const decisionState =
        input.decision === "accept"
          ? "accepted"
          : input.decision === "decline"
            ? "declined"
            : "cancelled";

      this.store.updateRequestHandoffMetadata(input.requestId, {
        handoffDecision: decisionState,
        handoffDecidedBy: actor.id,
        handoffDecidedAt: now,
        ...(reasonClean ? { handoffDeclineReason: reasonClean } : {}),
      });
      this.host.graph.setRequestStatus(input.requestId, "resolved", undefined, actor.id, {
        handoffDecided: true,
      });
      this.store.closeElicitationForRequest(input.requestId, actor.id);
      this.clearTriageTimer(input.requestId);

      const modeLabel =
        (req.handoffMode ?? "replace_primary") === "replace_primary" ? "接任主责" : "加入共同交付";
      const auditBody =
        input.decision === "accept"
          ? `${actor.displayName} 已确认${modeLabel}${reasonClean ? `（备注：${reasonClean}）` : ""}`
          : input.decision === "decline"
            ? `${actor.displayName} 婉拒了接手邀请：${reasonClean}`
            : `${actor.displayName} 撤回了接手邀请${reasonClean ? `（${reasonClean}）` : ""}`;

      this.store.insertThreadItem({
        id: `ti_${randomUUID().slice(0, 8)}`,
        nodeId: fresh.id,
        kind: input.decision === "accept" ? "claim" : "comment",
        visibility: "public",
        authorMemberId: actor.id,
        approvedByOwner: true,
        body: auditBody,
        chainDepth: reqItem.chainDepth,
        idempotencyKey: `handoff_${decisionState}_${input.requestId}_${actor.id}`,
        ...(input.decision === "accept"
          ? { claim: { requestId: input.requestId, claimedByMemberId: actor.id, scope: modeLabel } }
          : {}),
        createdAt: now,
      });
      this.store.bumpThreadVersion(fresh.id, now);
      return this.store.getNode(fresh.id) ?? nextNode;
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: {
        reason: `handoff.${input.decision}`,
        requestId: input.requestId,
        nodeId: node.id,
      },
    });

    return {
      node: updatedNode,
      requestItem: this.store.findRequestThreadItem(input.requestId) ?? reqItem,
    };
  }


  // Before beta.5, triage itself added the nominee. Require the matching
  // historical event and an exact reconstruction of the original owner set.
  // This only lets the invited human accept; never rewrite owners on read.
  private isLegacyTriageAddition(
    node: StoredWorkNode, req: NonNullable<ThreadItem["request"]>, memberId: string,
  ): boolean {
    if (req.targetMemberIds.length !== 1 || req.targetMemberIds[0] !== memberId ||
        !node.ownerMemberIds.includes(memberId)) return false;
    const previous = node.ownerMemberIds.filter(id => id !== memberId);
    if (computeOwnerFingerprint({
      ownerMemberIds: previous,
      ...(previous.length && node.primaryOwnerMemberId ? { primaryOwnerMemberId: node.primaryOwnerMemberId } : {}),
    }) !== req.baseOwnerFingerprint) return false;
    const claim = this.store.getThreadItemByIdempotencyKey(`claim_${req.requestId}_${memberId}`);
    if (claim?.kind === "claim" && claim.nodeId === node.id &&
        claim.claim?.requestId === req.requestId && claim.claim.claimedByMemberId === memberId) return true;
    const el = this.store.getElicitation(`el_${req.requestId}`);
    return el?.status === "resolved" && this.store.listThreadItemsForNode(node.id).some(item =>
      item.kind === "elicitation_answer" && item.idempotencyKey.startsWith(`el_ans_${el.id}_`) &&
      item.body.startsWith("已统一确认负责人：") && item.createdAt === node.updatedAt);
  }

  submitOwnershipVote(input: {
    requestId: string;
    agentId: string;
    ownerMemberId: string;
    verdict: OwnershipVerdict;
    confidence: number;
    suggestedScope?: string;
    reason: string;
  }): { vote: OwnershipVote; finalized?: ReturnType<CollaborationService["finalizeTriage"]> } {
    const reqItem = this.store.findRequestThreadItem(input.requestId);
    if (!reqItem || !reqItem.request) {
      throw this.host.access.httpError(`Request not found: ${input.requestId}`, 404);
    }
    if (!Number.isFinite(input.confidence)) {
      throw this.host.access.httpError("confidence 必须是有效数值", 400);
    }
    const allowedVerdicts: OwnershipVerdict[] = ["mine", "partial", "not_mine", "unsure"];
    if (!allowedVerdicts.includes(input.verdict)) {
      throw this.host.access.httpError(`verdict 无效：${String(input.verdict)}`, 400);
    }
    if (reqItem.request.status !== "triaging" && reqItem.request.status !== "open") {
      throw this.host.access.httpError("这条请求已结束分配，不再接受投票", 409);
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

    // Check early convergence: if all online agents in this project's workspace have voted, finalize immediately!
    const voteReqItem = this.store.findRequestThreadItem(input.requestId);
    const voteNode = voteReqItem ? this.store.getNode(voteReqItem.nodeId) : undefined;
    const voteProject = voteNode ? this.store.getProject(voteNode.projectId) : undefined;
    const voteWsId = voteProject?.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(input.ownerMemberId);
    const onlineAgents = this.store
      .listAgentsForWorkspace(voteWsId)
      .filter((a) => a.presence === "online" && !a.revokedAt);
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


  finalizeTriage(requestId: string) {
    // S13: whoever finalizes first wins; the pending window timer must never fire afterwards.
    this.clearTriageTimer(requestId);
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem || !reqItem.request) {
      throw this.host.access.httpError(`Request not found: ${requestId}`, 404);
    }
    if (reqItem.request.status !== "triaging" && reqItem.request.status !== "open") {
      throw this.host.access.httpError(
        `这条请求当前状态为 ${reqItem.request.status}，无法继续分配`,
        409,
      );
    }
    const existingEl = this.store.getElicitation(`el_${requestId}`);
    if (existingEl && existingEl.status !== "open") {
      throw this.host.access.httpError("这条请求已由人工确认分工，不会重新分配", 409);
    }
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) throw new Error(`Node not found: ${reqItem.nodeId}`);
    const project = this.store.getProject(node.projectId);
    const wsId = project?.workspaceId ?? "ws_default";

    const votes = this.store.listOwnershipVotes(requestId);
    const members = this.store.listMembersForWorkspace(wsId);
    const agents = this.store.listAgentsForWorkspace(wsId);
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
      const originalOwnerIds = [...node.ownerMemberIds];
      const isHandoff = reqItem.request.intent === "handoff";
      // R2 invariant: handoff invitations NEVER mutate node.ownerMemberIds before explicit human acceptance.
      const shouldMutateOwners =
        !isHandoff &&
        reqItem.request.intent === undefined &&
        node.ownerMemberIds.length === 0;
      const assignedIds = isHandoff
        ? outcome.assignedMemberIds.slice(0, 1)
        : outcome.assignedMemberIds;
      if (shouldMutateOwners) {
        const merged = normalizeNodeOwnership({
          ownerMemberIds: [...node.ownerMemberIds, ...assignedIds],
          primaryOwnerMemberId:
            node.primaryOwnerMemberId ??
            (assignedIds.length === 1 && node.ownerMemberIds.length === 0
              ? (assignedIds[0] ?? null)
              : null),
        });
        const nextNode: StoredWorkNode = {
          ...node,
          ownerMemberIds: merged.ownerMemberIds,
          ...(merged.primaryOwnerMemberId
            ? { primaryOwnerMemberId: merged.primaryOwnerMemberId }
            : {}),
          updatedAt: now,
        };
        if (!merged.primaryOwnerMemberId) delete nextNode.primaryOwnerMemberId;
        this.store.upsertNode(nextNode);
      }
      this.host.graph.setRequestStatus(
        requestId,
        "assigned",
        assignedIds,
        assignedIds[0] ?? reqItem.authorMemberId,
        { originalNodeOwnerIds: originalOwnerIds },
      );
      if (isHandoff) {
        const candidateName =
          members.find((m) => m.id === assignedIds[0])?.displayName ?? assignedIds[0] ?? "候选成员";
        this.store.insertThreadItem({
          id: `ti_${randomUUID().slice(0, 8)}`,
          nodeId: node.id,
          kind: "comment",
          visibility: "public",
          authorMemberId: reqItem.authorMemberId,
          approvedByOwner: true,
          body: `已推荐由 ${candidateName} 接手（等待本人确认）：${outcome.reason}`,
          chainDepth: reqItem.chainDepth,
          idempotencyKey: `handoff_candidate_${requestId}_${assignedIds.join("_")}`,
          createdAt: now,
        });
      } else {
        this.store.insertThreadItem({
          id: `ti_${randomUUID().slice(0, 8)}`,
          nodeId: node.id,
          kind: "claim",
          visibility: "public",
          authorMemberId: assignedIds[0] ?? reqItem.authorMemberId,
          approvedByOwner: true,
          body: outcome.reason,
          chainDepth: reqItem.chainDepth,
          idempotencyKey: `claim_${requestId}_${assignedIds.join("_")}`,
          claim: {
            requestId,
            claimedByMemberId: assignedIds[0] ?? reqItem.authorMemberId,
          },
          createdAt: now,
        });
      }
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
        this.host.access.webhookRecipients(node.projectId, node.id),
        {
          eventId: `evt_${randomUUID().slice(0, 8)}`,
          type: "elicitation.opened",
          projectId: node.projectId,
          nodeId: node.id,
          occurredAt: now,
          payload: { elicitation: outcome.elicitation },
        },
        { policy: this.host.access.webhookPolicy() },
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
    if (!el) throw this.host.access.httpError(`Elicitation not found: ${input.elicitationId}`, 404);
    if (el.status !== "open") {
      throw this.host.access.httpError(`这条待确认项当前状态为 ${el.status}，不能重复处理`, 409);
    }
    const node = this.store.getNode(el.nodeId);
    if (!node) throw new Error(`Node not found: ${el.nodeId}`);
    const assignedIds =
      input.splitPlan && input.splitPlan.length > 0
        ? Array.from(new Set(input.splitPlan.map((s) => s.memberId)))
        : input.assignedMemberIds ?? [];

    const originalOwnerIds = [...node.ownerMemberIds];
    const isMultiSplit = Boolean(input.splitPlan && input.splitPlan.length > 1);
    const sourceReq = this.store.findRequestThreadItem(el.requestId)?.request;
    const isHandoff = sourceReq?.intent === "handoff";
    if (!sourceReq || sourceReq.status === "resolved" ||
        (isHandoff && sourceReq.handoffDecision && sourceReq.handoffDecision !== "pending")) {
      throw this.host.access.httpError("原请求已结束，无法继续分配", 409);
    }
    if (isHandoff && (assignedIds.length !== 1 || isMultiSplit)) {
      throw this.host.access.httpError(
        "每张接手邀请只面向 1 位目标成员，请只选定 1 位接手人",
        400,
      );
    }

    // S13: a manual decision cancels the pending silent-triage window.
    this.clearTriageTimer(el.requestId);

    const now = new Date().toISOString();
    const resolved: UnifiedElicitation = {
      ...el,
      status: "resolved",
      resolvedByMemberId: input.resolvedByMemberId,
    };
    this.store.upsertElicitation(resolved);

    // R2 invariant: handoff invitations NEVER mutate node.ownerMemberIds before explicit human acceptance.
    const shouldMutateOwners = sourceReq.intent === undefined && node.ownerMemberIds.length === 0;
    if (assignedIds.length > 0) {
      if (shouldMutateOwners) {
        const merged = normalizeNodeOwnership({
          ownerMemberIds: [...node.ownerMemberIds, ...assignedIds],
          primaryOwnerMemberId:
            node.primaryOwnerMemberId ??
            (assignedIds.length === 1 && node.ownerMemberIds.length === 0
              ? (assignedIds[0] ?? null)
              : null),
        });
        const nextNode: StoredWorkNode = {
          ...node,
          ownerMemberIds: merged.ownerMemberIds,
          ...(merged.primaryOwnerMemberId
            ? { primaryOwnerMemberId: merged.primaryOwnerMemberId }
            : {}),
          updatedAt: now,
        };
        if (!merged.primaryOwnerMemberId) delete nextNode.primaryOwnerMemberId;
        this.store.upsertNode(nextNode);
      }
      this.host.graph.setRequestStatus(el.requestId, "assigned", assignedIds, input.resolvedByMemberId, {
        originalNodeOwnerIds: originalOwnerIds,
        skipBlockingGraphHook: isMultiSplit,
      });
    }

    const members = this.store.listMembers();
    const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? id;
    const summaryText =
      input.splitPlan && input.splitPlan.length > 0
        ? `已统一确认拆分指派：${input.splitPlan
            .map((s) => `${nameOf(s.memberId)}（${s.scope}）`)
            .join("；")}${input.note ? `。备注：${input.note}` : ""}`
        : isHandoff
          ? `已选定接手候选人：${assignedIds.map(nameOf).join("、")}（等待本人确认接手）${input.note ? `。备注：${input.note}` : ""}`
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
    if (isMultiSplit && input.splitPlan) {
      this.host.graph.setRequestStatus(el.requestId, "resolved", assignedIds, input.resolvedByMemberId);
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
      throw this.host.access.httpError("confidence 必须是有效数值", 400);
    }
    if (!Number.isFinite(input.baseThreadVersion)) {
      throw this.host.access.httpError("baseThreadVersion 必须是有效数值", 400);
    }
    if (input.completionPercent !== undefined && !Number.isFinite(input.completionPercent)) {
      throw this.host.access.httpError("completionPercent 必须是有效数值", 400);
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
        throw this.host.access.httpError(`Request not found: ${input.inReplyToRequestId}`, 404);
      }
      if (repliedTo.nodeId !== node.id) {
        throw this.host.access.httpError("inReplyToRequestId 必须属于当前节点上的 Request", 400);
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
      ...(input.inReplyToRequestId !== undefined ? { inReplyToRequestId: input.inReplyToRequestId } : {}),
      ...(input.replyBody !== undefined ? { replyBody: input.replyBody } : {}),
      ...(input.completionPercent !== undefined ? { completionPercent: input.completionPercent } : {}),
      ...(input.marksNodeComplete !== undefined ? { marksNodeComplete: input.marksNodeComplete } : {}),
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
        this.host.graph.setRequestStatus(input.inReplyToRequestId, "resolved", undefined, input.authorMemberId);
        if (input.approvedByOwner) {
          const materialized = this.store
            .listNodes(input.node.projectId)
            .find((n) => n.originRequestId === input.inReplyToRequestId);
          if (materialized) {
            this.host.graph.promotePendingOwnerInternal(materialized.id, input.authorMemberId, "request_reply");
          }
        }
      }
      if (input.approvedByOwner) {
        this.host.graph.promotePendingOwnerInternal(input.node.id, input.authorMemberId, "reply");
      }
      if (input.marksNodeComplete) {
        this.host.graph.onOriginRequestNodeCompleted(input.node.id, input.authorMemberId);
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
        ...(req.intent ? { intent: req.intent } : {}),
        ...(req.handoffMode ? { handoffMode: req.handoffMode } : {}),
        ...(req.retainPreviousOwner !== undefined
          ? { retainPreviousOwner: req.retainPreviousOwner }
          : {}),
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
      throw this.host.access.httpError(`这份草稿当前状态为 ${draft.status}，不能重复处理`, 409);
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
      throw this.host.access.httpError("发布前请先回答 Agent 提出的问题", 400);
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
        ...(draft.requestId !== undefined ? { inReplyToRequestId: draft.requestId } : {}),
        replyBody: finalReplyBody,
        ...(draft.completionPercent !== undefined ? { completionPercent: draft.completionPercent } : {}),
        ...(draft.marksNodeComplete !== undefined ? { marksNodeComplete: draft.marksNodeComplete } : {}),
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
    this.host.graph.promotePendingOwnerInternal(node.id, input.authorMemberId, "progress");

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


  // ---- Built-in Single-Machine Multi-Agent Choreography Simulator ----
  // Allows a developer on 1 laptop to immediately test all 5 agents' silent triage & dual-track completion flows!

  simulateMultiAgentTriage(requestId: string) {
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem || !reqItem.request) {
      throw new Error(`Request not found: ${requestId}`);
    }
    const reqNode = this.store.getNode(reqItem.nodeId);
    const reqProject = reqNode ? this.store.getProject(reqNode.projectId) : undefined;
    const wsId = reqProject?.workspaceId ?? "ws_default";
    const members = this.store.listMembersForWorkspace(wsId);
    const agents = this.store.listAgentsForWorkspace(wsId).filter((a) => a.presence === "online" && !a.revokedAt);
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
}
