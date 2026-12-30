import type {
  AcceptanceBrief,
  AgentDispatchItem,
  CoordinatorProposal,
  EnrichedWorkNode,
  FileConflictAdvisory,
  GraphChangeSet,
  PrivateDraft,
  ProjectSnapshot,
  ThreadItem,
  UnifiedElicitation,
} from "../types";
import { canMemberApproveChangeSetOp } from "./workflow.ts";

/**
 * Checks whether a pending/partially-applied GraphChangeSet has at least one op
 * that the given member is authorized to review and apply.
 */
export function isChangeSetActionableForMember(
  cs: GraphChangeSet,
  snapshot: ProjectSnapshot,
  memberId: string,
): boolean {
  if (cs.status !== "pending" && cs.status !== "partially_applied") return false;
  const member = snapshot.members.find((m) => m.id === memberId);
  const isAdmin = Boolean(
    member?.workspaceRole === "admin" ||
      snapshot.project.adminMemberIds?.includes(memberId),
  );
  return cs.ops.some((_, idx) => {
    const st = cs.opStates[idx];
    if (st !== "pending" && st !== "awaiting_others") return false;
    const appr = cs.approvals.find((a) => a.opIndex === idx);
    return canMemberApproveChangeSetOp(memberId, appr, isAdmin);
  });
}

/**
 * B-11 fix: Determines whether an open elicitation card should appear in a member's
 * personal Inbox and trigger desktop notifications (prevents spamming unrelated members).
 */
export function isElicitationRelevantToMember(
  el: UnifiedElicitation,
  memberId: string,
  threadItems: ThreadItem[],
): boolean {
  if (el.status !== "open") return false;
  if (el.candidates.some((c) => c.memberId === memberId)) return true;
  if (el.offlineHints.some((h) => h.memberId === memberId)) return true;
  const sourceReq = threadItems.find(
    (ti) => ti.kind === "request" && ti.request?.requestId === el.requestId,
  );
  if (sourceReq?.authorMemberId === memberId) return true;
  // Unclaimed requests with zero identified candidates still surface so someone can pick them up.
  if (el.mode === "unclaimed_request" && el.candidates.length === 0) return true;
  return false;
}

export interface InboxSummary {
  incomingRequests: ThreadItem[];
  outgoingPendingHandoffs: ThreadItem[];
  hasBlockingRequest: boolean;
  relevantElicitations: UnifiedElicitation[];
  allOpenElicitations: UnifiedElicitation[];
  pendingDrafts: PrivateDraft[];
  pendingGraphChangeSets: GraphChangeSet[];
  pendingClaimNodes: EnrichedWorkNode[];
  pendingHandoffDispatches: AgentDispatchItem[];
  pendingCoordinatorProposals: CoordinatorProposal[];
  pendingAcceptanceBriefs: AcceptanceBrief[];
  conflicts: FileConflictAdvisory[];
  myConflicts: FileConflictAdvisory[];
  /** Unified count for Left Sidebar "待处理", Inbox page, and Right Inspector summary (excludes conflicts). */
  inboxCount: number;
  /** Separate count for Left Sidebar "分支和冲突". */
  conflictCount: number;
}

/**
 * Single source of truth for all "待处理" and "分支和冲突" counts and lists across the entire UI.
 */
export function selectInboxSummary(
  snapshot: ProjectSnapshot | null | undefined,
  currentMemberId: string,
): InboxSummary {
  if (!snapshot) {
    return {
      incomingRequests: [],
      outgoingPendingHandoffs: [],
      hasBlockingRequest: false,
      relevantElicitations: [],
      allOpenElicitations: [],
      pendingDrafts: [],
      pendingGraphChangeSets: [],
      pendingClaimNodes: [],
      pendingHandoffDispatches: [],
      pendingCoordinatorProposals: [],
      pendingAcceptanceBriefs: [],
      conflicts: [],
      myConflicts: [],
      inboxCount: 0,
      conflictCount: 0,
    };
  }

  const incomingRequests = snapshot.threadItems.filter(
    (ti) =>
      ti.kind === "request" &&
      ti.request?.status !== "resolved" &&
      (ti.request?.targetMemberIds ?? []).includes(currentMemberId),
  );
  const outgoingPendingHandoffs = snapshot.threadItems.filter(
    (ti) =>
      ti.kind === "request" &&
      ti.request?.intent === "handoff" &&
      ti.request.status !== "resolved" &&
      (!ti.request.handoffDecision || ti.request.handoffDecision === "pending") &&
      ti.authorMemberId === currentMemberId &&
      !(ti.request.targetMemberIds ?? []).includes(currentMemberId),
  );
  const hasBlockingRequest = incomingRequests.some((ti) => Boolean(ti.request?.blocking));

  const allOpenElicitations = snapshot.elicitations.filter((e) => e.status === "open");
  const relevantElicitations = allOpenElicitations.filter((e) =>
    isElicitationRelevantToMember(e, currentMemberId, snapshot.threadItems),
  );

  const pendingDrafts = snapshot.ownerDrafts.filter(
    (d) => d.status === "pending_owner" && d.ownerMemberId === currentMemberId,
  );

  const pendingGraphChangeSets = (snapshot.pendingGraphChangeSets ?? []).filter((cs) =>
    isChangeSetActionableForMember(cs, snapshot, currentMemberId),
  );

  const pendingClaimNodes = snapshot.nodes.filter(
    (n) =>
      !n.ownerMemberIds.includes(currentMemberId) &&
      (n.pendingOwnerMemberIds ?? []).includes(currentMemberId),
  );

  // Only count artifact handoffs in inboxCount (request dispatches mirror incomingRequests so we don't double-count).
  const pendingHandoffDispatches = (snapshot.agentDispatches ?? []).filter(
    (d) =>
      d.recipientMemberId === currentMemberId &&
      (d.status === "awaiting_consent" || d.status === "approved_for_agent"),
  );
  const awaitingArtifactDispatchesCount = pendingHandoffDispatches.filter(
    (d) => d.targetKind === "artifact" && d.status === "awaiting_consent",
  ).length;

  const ownedNodeIds = new Set(
    snapshot.nodes
      .filter((n) => n.ownerMemberIds.includes(currentMemberId))
      .map((n) => n.id),
  );
  const pendingCoordinatorProposals = (snapshot.coordinatorProposals ?? []).filter((p) => {
    if (p.status !== "pending") return false;
    // R4: unknown_scope_assist is strictly publisher-only (targetMemberIds), never downstream node owners.
    if (p.actionPayload.driftRole === "unknown_scope_assist") {
      return p.targetMemberIds.includes(currentMemberId);
    }
    return (
      p.targetMemberIds.includes(currentMemberId) ||
      p.relatedNodeIds.some((nid) => ownedNodeIds.has(nid))
    );
  });

  const pendingAcceptanceBriefs = (snapshot.acceptanceBriefs ?? []).filter((b) => {
    if (b.superseded) return false;
    if (b.status === "draft_dev_review") {
      return b.authorMemberId === currentMemberId || ownedNodeIds.has(b.sourceNodeId);
    }
    if (b.status === "awaiting_acceptance") {
      return b.reviewerMemberIds.includes(currentMemberId);
    }
    return false;
  });

  const conflicts = snapshot.conflicts;
  const myConflicts = conflicts.filter((c) =>
    c.participants.some((p) => p.memberId === currentMemberId),
  );

  const inboxCount =
    incomingRequests.length +
    relevantElicitations.length +
    pendingDrafts.length +
    pendingGraphChangeSets.length +
    pendingClaimNodes.length +
    awaitingArtifactDispatchesCount +
    pendingCoordinatorProposals.length +
    pendingAcceptanceBriefs.length;

  return {
    incomingRequests,
    outgoingPendingHandoffs,
    hasBlockingRequest,
    relevantElicitations,
    allOpenElicitations,
    pendingDrafts,
    pendingGraphChangeSets,
    pendingClaimNodes,
    pendingHandoffDispatches,
    pendingCoordinatorProposals,
    pendingAcceptanceBriefs,
    conflicts,
    myConflicts,
    inboxCount,
    conflictCount: conflicts.length,
  };
}
