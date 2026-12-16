import type {
  FileConflictAdvisory,
  PrivateDraft,
  ProjectSnapshot,
  ThreadItem,
  UnifiedElicitation,
} from "../types";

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
  hasBlockingRequest: boolean;
  relevantElicitations: UnifiedElicitation[];
  allOpenElicitations: UnifiedElicitation[];
  pendingDrafts: PrivateDraft[];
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
      hasBlockingRequest: false,
      relevantElicitations: [],
      allOpenElicitations: [],
      pendingDrafts: [],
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
  const hasBlockingRequest = incomingRequests.some((ti) => Boolean(ti.request?.blocking));

  const allOpenElicitations = snapshot.elicitations.filter((e) => e.status === "open");
  const relevantElicitations = allOpenElicitations.filter((e) =>
    isElicitationRelevantToMember(e, currentMemberId, snapshot.threadItems),
  );

  const pendingDrafts = snapshot.ownerDrafts.filter(
    (d) => d.status === "pending_owner" && d.ownerMemberId === currentMemberId,
  );

  const conflicts = snapshot.conflicts;
  const myConflicts = conflicts.filter((c) =>
    c.participants.some((p) => p.memberId === currentMemberId),
  );

  const inboxCount =
    incomingRequests.length + relevantElicitations.length + pendingDrafts.length;

  return {
    incomingRequests,
    hasBlockingRequest,
    relevantElicitations,
    allOpenElicitations,
    pendingDrafts,
    conflicts,
    myConflicts,
    inboxCount,
    conflictCount: conflicts.length,
  };
}
