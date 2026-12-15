import type {
  AgentIdentity,
  ElicitationCandidate,
  Member,
  OfflineMemberHint,
  OwnershipVote,
  UnifiedElicitation,
} from "./types.ts";

export interface TriageInput {
  elicitationId: string;
  requestId: string;
  nodeId: string;
  requestText: string;
  explicitTargetMemberIds?: string[];
  votes: OwnershipVote[];
  members: Member[];
  agents: AgentIdentity[];
  nowIso?: string;
  /** Confidence threshold for silent single-owner auto-routing (default 0.8). */
  autoRouteThreshold?: number;
  /** Minimum confidence for an unsure/partial vote to trigger unified clarification (default 0.45). */
  ambiguityThreshold?: number;
}

export type TriageOutcome =
  | {
      decision: "auto_assigned";
      assignedMemberIds: string[];
      reason: string;
      offlineHints: OfflineMemberHint[];
    }
  | {
      decision: "needs_unified_elicitation";
      elicitation: UnifiedElicitation;
    };

function findOfflineHints(
  requestText: string,
  members: Member[],
  agents: AgentIdentity[],
  votedMemberIds: Set<string>,
): OfflineMemberHint[] {
  const normalizedText = requestText.toLowerCase();
  const hints: OfflineMemberHint[] = [];

  for (const member of members) {
    if (votedMemberIds.has(member.id)) {
      continue;
    }
    const memberAgents = agents.filter((a) => a.ownerMemberId === member.id);
    const hasOnlineAgent = memberAgents.some((a) => a.presence === "online");
    if (hasOnlineAgent) {
      continue;
    }

    const terms = [
      ...member.manifest.keywords,
      ...member.manifest.roles,
      ...member.manifest.ownedPaths,
    ];
    const matchedTerms = terms.filter(
      (term) => term.trim().length > 0 && normalizedText.includes(term.toLowerCase()),
    );

    if (matchedTerms.length > 0) {
      hints.push({
        memberId: member.id,
        matchedTerms,
        reason: `${member.displayName} 当前无在线 Agent，但其职责画像命中关键词：${matchedTerms.join("、")}`,
      });
    }
  }

  return hints;
}

/**
 * Phase 2 of Rossy's Two-Phase Triage protocol.
 * Aggregates silent ownership votes from all heterogeneous agents into either:
 * - A silent, zero-spam auto-assignment (when ownership is crystal clear), OR
 * - A SINGLE coalesced UnifiedElicitation card (preventing N agents from spamming the thread).
 */
export function aggregateOwnershipVotes(input: TriageInput): TriageOutcome {
  const {
    elicitationId,
    requestId,
    nodeId,
    requestText,
    explicitTargetMemberIds = [],
    votes,
    members,
    agents,
    nowIso = new Date().toISOString(),
    autoRouteThreshold = 0.8,
    ambiguityThreshold = 0.45,
  } = input;

  // Deduplicate by ownerMemberId, keeping the highest-confidence non-decline vote per human member.
  const bestVoteByMember = new Map<string, OwnershipVote>();
  for (const vote of votes) {
    const existing = bestVoteByMember.get(vote.ownerMemberId);
    if (!existing) {
      bestVoteByMember.set(vote.ownerMemberId, vote);
      continue;
    }
    const existingPriority = existing.verdict === "not_mine" ? 0 : 1;
    const nextPriority = vote.verdict === "not_mine" ? 0 : 1;
    if (
      nextPriority > existingPriority ||
      (nextPriority === existingPriority && vote.confidence > existing.confidence)
    ) {
      bestVoteByMember.set(vote.ownerMemberId, vote);
    }
  }

  const votedMemberIds = new Set(bestVoteByMember.keys());
  const offlineHints = findOfflineHints(requestText, members, agents, votedMemberIds);

  const memberName = (memberId: string): string =>
    members.find((m) => m.id === memberId)?.displayName ?? memberId;

  const dedupedVotes = Array.from(bestVoteByMember.values());
  const strongMines = dedupedVotes.filter(
    (v) => v.verdict === "mine" && v.confidence >= autoRouteThreshold,
  );
  const partials = dedupedVotes.filter(
    (v) => v.verdict === "partial" && v.confidence >= ambiguityThreshold,
  );
  const unsures = dedupedVotes.filter(
    (v) =>
      (v.verdict === "unsure" && v.confidence >= ambiguityThreshold) ||
      (v.verdict === "mine" && v.confidence >= ambiguityThreshold && v.confidence < autoRouteThreshold),
  );

  // Case A: Explicit single @mention AND no other member raised partial/mine conflict or strong unsure.
  if (
    explicitTargetMemberIds.length > 0 &&
    partials.length === 0 &&
    strongMines.every((v) => explicitTargetMemberIds.includes(v.ownerMemberId)) &&
    unsures.every((v) => explicitTargetMemberIds.includes(v.ownerMemberId))
  ) {
    const explicitlyDeclined = explicitTargetMemberIds.filter(
      (id) => bestVoteByMember.get(id)?.verdict === "not_mine",
    );
    if (explicitlyDeclined.length === 0) {
      return {
        decision: "auto_assigned",
        assignedMemberIds: explicitTargetMemberIds,
        reason: `已按显式指定路由给 ${explicitTargetMemberIds.map(memberName).join("、")}`,
        offlineHints,
      };
    }
  }

  // Case B: Exactly one high-confidence `mine`, no partials/unsures, and no offline overlap hints.
  if (
    strongMines.length === 1 &&
    partials.length === 0 &&
    unsures.length === 0 &&
    offlineHints.length === 0
  ) {
    const winner = strongMines[0]!;
    return {
      decision: "auto_assigned",
      assignedMemberIds: [winner.ownerMemberId],
      reason: `${memberName(winner.ownerMemberId)} 的 Agent 高置信认领（${Math.round(winner.confidence * 100)}%）：${winner.reason}`,
      offlineHints: [],
    };
  }

  // Otherwise coalesce all relevant signals into ONE Unified Elicitation card.
  const relevantVotes = [...strongMines, ...partials, ...unsures].sort(
    (a, b) => b.confidence - a.confidence,
  );
  const candidates: ElicitationCandidate[] = relevantVotes.map((v) => ({
    memberId: v.ownerMemberId,
    agentId: v.agentId,
    verdict: v.verdict,
    confidence: v.confidence,
    ...(v.suggestedScope ? { suggestedScope: v.suggestedScope } : {}),
    reason: v.reason,
  }));

  const isMultiSplit =
    partials.length > 0 || strongMines.length >= 2 || (strongMines.length === 1 && unsures.length >= 1);

  if (isMultiSplit) {
    const summaryParts = candidates.map((c) => {
      const scopeHint = c.suggestedScope ? `（${c.suggestedScope}）` : "";
      return `${memberName(c.memberId)}${scopeHint} ${Math.round(c.confidence * 100)}%`;
    });
    return {
      decision: "needs_unified_elicitation",
      elicitation: {
        id: elicitationId,
        requestId,
        nodeId,
        mode: "confirm_split",
        question: `该 Request 可能涉及多位成员协作：${summaryParts.join("；")}。请确认是否拆分指派或指定单一负责人？`,
        candidates,
        offlineHints,
        status: "open",
        createdAt: nowIso,
      },
    };
  }

  if (candidates.length > 0) {
    const names = candidates.map((c) => memberName(c.memberId)).join("、");
    return {
      decision: "needs_unified_elicitation",
      elicitation: {
        id: elicitationId,
        requestId,
        nodeId,
        mode: "resolve_ambiguity",
        question: `${names} 的 Agent 对该 Request 的归属尚不确定，请统一确认负责人。`,
        candidates,
        offlineHints,
        status: "open",
        createdAt: nowIso,
      },
    };
  }

  // Nobody claimed or was unsure (all declined or no online votes).
  const offlineSuffix =
    offlineHints.length > 0
      ? `（检测到离线成员可能相关：${offlineHints.map((h) => memberName(h.memberId)).join("、")}）`
      : "";
  return {
    decision: "needs_unified_elicitation",
    elicitation: {
      id: elicitationId,
      requestId,
      nodeId,
      mode: "unclaimed_request",
      question: `目前在线 Agent 均未认领该 Request${offlineSuffix}，请手动指派负责人或补充上下文。`,
      candidates: [],
      offlineHints,
      status: "open",
      createdAt: nowIso,
    },
  };
}
