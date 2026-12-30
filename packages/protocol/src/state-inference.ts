import type {
  InferredNodeStatus,
  PrivateDraft,
  ThreadItem,
  UnifiedElicitation,
  WorkNode,
  WorktreeSnapshot,
} from "./types.ts";

export interface NodeStatusInput {
  node: WorkNode;
  dependencyStatuses: Record<string, InferredNodeStatus>;
  threadItems: ThreadItem[];
  elicitations: UnifiedElicitation[];
  privateDrafts: PrivateDraft[];
  worktrees: WorktreeSnapshot[];
  /** An explicit acceptance condition on the request that created this node. */
  originBusinessPending?: boolean;
  /** Optional derived states of child sub-nodes attached to this node. */
  childStates?: Array<{
    id: string;
    title: string;
    status: InferredNodeStatus;
    completionPercent: number;
  }>;
  /** Reference ISO timestamp for recency calculations; defaults to current time. */
  nowIso?: string;
  /** Milliseconds within which a worktree/progress update counts as active (default 4h). */
  activeWindowMs?: number;
}

export interface DerivedNodeState {
  businessAcceptance?: "merged" | "pending";
  status: InferredNodeStatus;
  isManualOverride: boolean;
  reasons: string[];
  /** Machine-readable flag: true whenever any upstream dependency is not yet completed. */
  hasUnmetDependencies?: boolean;
  /** Machine-readable flag: true when blocked solely by unfinished upstream dependencies. */
  waitingOnPredecessorsOnly?: boolean;
  /** Visible IDs of unfinished upstream dependencies (filtered for viewer privacy). */
  unmetDependencyIds: string[];
  openRequestIds: string[];
  openElicitationIds: string[];
  pendingOwnerDraftCount: number;
  completionPercent: number;
}

const DEFAULT_ACTIVE_WINDOW_MS = 4 * 60 * 60 * 1000;

function isRecent(isoTimestamp: string, nowMs: number, windowMs: number): boolean {
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) {
    return false;
  }
  return nowMs - parsed <= windowMs;
}

/**
 * Deterministically infers a WorkNode's live status from immutable thread events,
 * dependency states, unified elicitations, pending owner drafts, and worktree telemetry.
 * Eliminates manual status dropdown selection while retaining a clear override escape hatch.
 */
export function deriveNodeStatus(input: NodeStatusInput): DerivedNodeState {
  const {
    node,
    dependencyStatuses,
    threadItems,
    elicitations,
    privateDrafts,
    worktrees,
    childStates = [],
    nowIso = new Date().toISOString(),
    activeWindowMs = DEFAULT_ACTIVE_WINDOW_MS,
  } = input;

  const nowMs = Date.parse(nowIso);
  const publicItems = threadItems.filter((item) => item.visibility === "public");

  // Track requests and which requests have been resolved by a public reply.
  const resolvedRequestIds = new Set<string>();
  let hasNodeCompletionReply = false;
  let latestCompletionPercent = 0;
  let hasBlockingProgressIssue = false;
  let latestBlockingIssueText: string | undefined;

  for (const item of publicItems) {
    if (item.kind === "reply" && item.reply) {
      if (item.reply.inReplyToRequestId) {
        resolvedRequestIds.add(item.reply.inReplyToRequestId);
      }
      if (item.reply.marksNodeComplete) {
        hasNodeCompletionReply = true;
      }
      if (typeof item.reply.completionPercent === "number") {
        latestCompletionPercent = Math.max(
          0,
          Math.min(100, item.reply.completionPercent),
        );
      }
    }
    if (item.kind === "progress_signal" && item.progress) {
      latestCompletionPercent = Math.max(
        0,
        Math.min(100, item.progress.completionPercent),
      );
      if (item.progress.blockingIssue) {
        hasBlockingProgressIssue = true;
        latestBlockingIssueText = item.progress.blockingIssue;
      } else {
        hasBlockingProgressIssue = false;
        latestBlockingIssueText = undefined;
      }
    }
  }

  const openRequests: ThreadItem[] = [];
  const openBlockingRequests: ThreadItem[] = [];
  const claimedRequestIds = new Set<string>();

  for (const item of publicItems) {
    if (item.kind === "claim" && item.claim) {
      claimedRequestIds.add(item.claim.requestId);
    }
  }

  for (const item of publicItems) {
    if (item.kind === "request" && item.request) {
      const isPendingHandoff =
        item.request.intent === "handoff" &&
        (!item.request.handoffDecision || item.request.handoffDecision === "pending");
      const isResolved = isPendingHandoff
        ? false
        : item.request.status === "resolved" ||
          (!item.request.requiresBusinessAcceptance &&
            resolvedRequestIds.has(item.request.requestId));
      if (!isResolved) {
        openRequests.push(item);
        if (item.request.blocking) {
          openBlockingRequests.push(item);
        }
      }
    }
  }

  const openRequestIds = openRequests
    .map((item) => item.request?.requestId)
    .filter((id): id is string => Boolean(id));

  const openElicitations = elicitations.filter(
    (item) => item.nodeId === node.id && item.status === "open",
  );
  const openElicitationIds = openElicitations.map((item) => item.id);

  const pendingDrafts = privateDrafts.filter(
    (draft) => draft.nodeId === node.id && draft.status === "pending_owner",
  );

  // Escape hatch: explicit manual status override takes precedence when present.
  const businessPending = input.originBusinessPending || openRequests.some(t => t.request?.requiresBusinessAcceptance);
  if (node.manualStatusOverride && !(businessPending && node.manualStatusOverride.status === "completed")) {
    return {
      status: node.manualStatusOverride.status,
      isManualOverride: true,
      reasons: [`人工纠正状态：${node.manualStatusOverride.reason}`],
      hasUnmetDependencies: false,
      unmetDependencyIds: [],
      openRequestIds,
      openElicitationIds,
      pendingOwnerDraftCount: pendingDrafts.length,
      completionPercent:
        node.manualStatusOverride.status === "completed"
          ? 100
          : latestCompletionPercent,
    };
  }

  const reasons: string[] = [];

  // 1. Blocked check: incomplete upstream dependencies, blocking progress signal, or failing engineering tests.
  const unmetDeps = node.dependsOn.filter(
    (depId) => dependencyStatuses[depId] !== "completed",
  );
  if (unmetDeps.length > 0) {
    reasons.push(`等待前置：${unmetDeps.join("、")}`);
  }
  if (hasBlockingProgressIssue && latestBlockingIssueText) {
    reasons.push(`阻塞：${latestBlockingIssueText}`);
  }
  const failingWorktree =
    node.track === "engineering"
      ? worktrees.find((wt) => wt.nodeId === node.id && wt.testStatus === "failing")
      : undefined;
  if (failingWorktree) {
    reasons.push(`分支 ${failingWorktree.branch} 测试未通过`);
  }
  const failingCiWorktree =
    node.track === "engineering"
      ? worktrees.find(
          (wt) => wt.nodeId === node.id && wt.githubPr?.ciStatus === "failing",
        )
      : undefined;
  if (failingCiWorktree?.githubPr) {
    const checks = failingCiWorktree.githubPr.failingChecks?.slice(0, 2).join("、");
    reasons.push(
      `PR #${failingCiWorktree.githubPr.number} CI 未通过${checks ? `（${checks}）` : ""}`,
    );
  }
  const conflictingPrWorktree =
    node.track === "engineering"
      ? worktrees.find(
          (wt) => wt.nodeId === node.id && wt.githubPr?.mergeable === "CONFLICTING",
        )
      : undefined;
  if (conflictingPrWorktree?.githubPr) {
    reasons.push(`PR #${conflictingPrWorktree.githubPr.number} 存在合并冲突`);
  }
  const blockedChildren = childStates.filter((c) => c.status === "blocked");
  if (blockedChildren.length > 0) {
    reasons.push(`子项受阻：${blockedChildren.map((c) => c.title).join("、")}`);
  }
  if (reasons.length > 0) {
    return {
      status: "blocked",
      isManualOverride: false,
      reasons,
      hasUnmetDependencies: unmetDeps.length > 0,
      waitingOnPredecessorsOnly: unmetDeps.length > 0 && reasons.length === 1,
      unmetDependencyIds: unmetDeps,
      openRequestIds,
      openElicitationIds,
      pendingOwnerDraftCount: pendingDrafts.length,
      completionPercent: latestCompletionPercent,
    };
  }

  // 2. Unified clarification waiting for human decision.
  if (openElicitations.length > 0) {
    return {
      status: "needs_clarification",
      isManualOverride: false,
      reasons: [
        openElicitations.length === 1
          ? "待确认负责人"
          : `${openElicitations.length} 项分工待确认`,
      ],
      unmetDependencyIds: [],
      openRequestIds,
      openElicitationIds,
      pendingOwnerDraftCount: pendingDrafts.length,
      completionPercent: latestCompletionPercent,
    };
  }

  // 3. Agent completed or drafted a reply/request waiting for owner's private pre-flight sign-off.
  if (pendingDrafts.length > 0) {
    const highestDraftPct = pendingDrafts.reduce(
      (max, d) => Math.max(max, d.completionPercent ?? 0),
      latestCompletionPercent,
    );
    return {
      status: "pending_owner_confirm",
      isManualOverride: false,
      reasons: [`${pendingDrafts.length} 份回复草稿待确认`],
      unmetDependencyIds: [],
      openRequestIds,
      openElicitationIds,
      pendingOwnerDraftCount: pendingDrafts.length,
      completionPercent: highestDraftPct,
    };
  }

  // 4. Completed: explicit completion reply, objective merged GitHub PR (engineering), or all requests resolved at 100%.
  const mergedPrWorktree =
    node.track === "engineering"
      ? worktrees.find(
          (wt) => wt.nodeId === node.id && wt.githubPr?.state === "MERGED",
        )
      : undefined;
  if (businessPending && (mergedPrWorktree || hasNodeCompletionReply || latestCompletionPercent >= 100 ||
      node.manualStatusOverride?.status === "completed")) {
    return {
      status: "active", isManualOverride: false,
      businessAcceptance: mergedPrWorktree ? "merged" : "pending",
      reasons: [mergedPrWorktree ? "工程已合并，业务待验收" : "工作已提交，业务待验收"],
      unmetDependencyIds: [], openRequestIds, openElicitationIds,
      pendingOwnerDraftCount: 0, completionPercent: latestCompletionPercent,
    };
  }
  if (
    openRequests.length === 0 &&
    (hasNodeCompletionReply ||
      Boolean(mergedPrWorktree?.githubPr) ||
      (resolvedRequestIds.size > 0 && latestCompletionPercent >= 100))
  ) {
    return {
      status: "completed",
      isManualOverride: false,
      reasons: [
        mergedPrWorktree?.githubPr
          ? `PR #${mergedPrWorktree.githubPr.number} 已合并`
          : "已完成",
      ],
      unmetDependencyIds: [],
      openRequestIds,
      openElicitationIds,
      pendingOwnerDraftCount: 0,
      completionPercent: 100,
    };
  }

  // 5. Active: has owners/claims with open requests, or recent worktree/progress telemetry.
  const hasRecentWorktree = worktrees.some(
    (wt) => wt.nodeId === node.id && isRecent(wt.updatedAt, nowMs, activeWindowMs),
  );
  const hasRecentProgress = publicItems.some(
    (item) =>
      item.kind === "progress_signal" &&
      isRecent(item.createdAt, nowMs, activeWindowMs),
  );
  const hasAssignedOpenRequest = openRequests.some((item) => {
    const req = item.request;
    if (!req) return false;
    return (
      req.status === "assigned" ||
      req.targetMemberIds.length > 0 ||
      claimedRequestIds.has(req.requestId)
    );
  });

  if (
    hasAssignedOpenRequest ||
    (node.ownerMemberIds.length > 0 && (openRequests.length > 0 || hasRecentWorktree || hasRecentProgress))
  ) {
    const activeReasons: string[] = [];
    if (openBlockingRequests.length > 0) {
      activeReasons.push(`${openBlockingRequests.length} 条阻塞请求处理中`);
    } else if (openRequests.length > 0) {
      activeReasons.push(`${openRequests.length} 条请求处理中`);
    }
    if (hasRecentWorktree) {
      const prWt = worktrees.find((wt) => wt.nodeId === node.id && wt.githubPr);
      if (prWt?.githubPr) {
        const reviewTag =
          prWt.githubPr.reviewDecision === "CHANGES_REQUESTED"
            ? "（待修改）"
            : prWt.githubPr.reviewDecision === "APPROVED"
              ? "（已通过）"
              : "";
        activeReasons.push(`关联 PR #${prWt.githubPr.number}${reviewTag}`);
      } else {
        activeReasons.push("关联分支活跃");
      }
    }
    if (hasRecentProgress) {
      activeReasons.push("近期有进度更新");
    }
    return {
      status: "active",
      isManualOverride: false,
      reasons: activeReasons.length > 0 ? activeReasons : ["推进中"],
      unmetDependencyIds: [],
      openRequestIds,
      openElicitationIds,
      pendingOwnerDraftCount: 0,
      completionPercent: latestCompletionPercent,
    };
  }

  // 6. Unassigned: open request exists or pending suggested owners await claim.
  if (
    openRequests.length > 0 ||
    (node.ownerMemberIds.length === 0 && (node.pendingOwnerMemberIds?.length ?? 0) > 0)
  ) {
    return {
      status: "unassigned",
      isManualOverride: false,
      reasons:
        openRequests.length > 0
          ? [`${openRequests.length} 条请求待认领`]
          : ["待认领"],
      unmetDependencyIds: [],
      openRequestIds,
      openElicitationIds,
      pendingOwnerDraftCount: 0,
      completionPercent: latestCompletionPercent,
    };
  }

  // 7. Idle fallback.
  return {
    status: "idle",
    isManualOverride: false,
    reasons: ["暂无进行中的请求"],
    unmetDependencyIds: [],
    openRequestIds: [],
    openElicitationIds: [],
    pendingOwnerDraftCount: 0,
    completionPercent: latestCompletionPercent,
  };
}
