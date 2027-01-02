import {
  isQuoteGroundedInCorpus,
  mergeVisibilityScopes,
  type CoordinatorEvidenceItem,
  type CoordinatorProposal,
  type CoordinatorProposalActionPayload,
  type CoordinatorProposalKind,
  type CoordinatorScenario,
  type CoordinatorSeverity,
  type CoordinatorSteeringTarget,
  type CoordinatorVisibilityScope,
} from "../../../../packages/protocol/src/index.ts";
import type { StoredWorkNode } from "../store.ts";

export interface CandidateProposalDraft {
  scenario: CoordinatorScenario;
  kind: CoordinatorProposalKind;
  severity: CoordinatorSeverity;
  title: string;
  rationale: string;
  confidence: number;
  targetMemberIds: string[];
  relatedNodeIds: string[];
  evidence: CoordinatorEvidenceItem[];
  actionPayload: CoordinatorProposalActionPayload;
  needsLocalVerification?: boolean;
}

export interface PostValidationContext {
  projectId: string;
  allowedNodeIds: Set<string>;
  validMemberIds: Set<string>;
  touchedNodes: StoredWorkNode[];
  rawToolCorpora: string[];
  recentProposals: CoordinatorProposal[];
  todayCardsUsed: number;
  maxProactiveCardsPerDay: number;
  minConfidence?: number;
  cooldownHours?: number;
  skipQuoteGrounding?: boolean;
}

export type PostValidationDecision =
  | {
      accepted: true;
      sanitized: CandidateProposalDraft;
      visibilityScope: CoordinatorVisibilityScope;
      refreshProposalId?: string;
    }
  | {
      accepted: false;
      outcome: "noop_low_confidence" | "guardrail_rejected";
      reason: string;
    };

function normalizeKeyText(raw: string): string {
  return raw.toLowerCase().replace(/\s+/g, " ").trim();
}

function jaccardTokens(a: string, b: string): number {
  const split = (s: string) =>
    new Set(
      normalizeKeyText(s)
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(" ")
        .filter((t) => t.length >= 2),
    );
  const sa = split(a);
  const sb = split(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) {
    if (sb.has(t)) inter++;
  }
  return inter / (sa.size + sb.size - inter);
}

/**
 * Six-gate deterministic post-validator protecting humans from hallucinations, leaks, and noise:
 * 1. Confidence threshold (>= 0.78 by default)
 * 2. Verbatim quote grounding check against read-only tool corpora
 * 3. Entity validity & allowedNodeIds boundary enforcement
 * 4. Strictest `group_only` visibility inheritance
 * 5. Cooldown deduplication against pending/dismissed proposals (6h default)
 * 6. Daily proactive attention budget (urgent bypasses soft cap)
 */
export function validateCoordinatorProposalDraft(
  draft: CandidateProposalDraft,
  ctx: PostValidationContext,
): PostValidationDecision {
  const minConfidence = ctx.minConfidence ?? 0.78;
  const cooldownHours = ctx.cooldownHours ?? 6;

  // Gate 1: Confidence threshold
  const confidence = Number.isFinite(draft.confidence)
    ? Math.max(0, Math.min(1, draft.confidence))
    : 0;
  if (confidence < minConfidence) {
    return {
      accepted: false,
      outcome: "noop_low_confidence",
      reason: `置信度 ${confidence.toFixed(2)} 低于门槛 ${minConfidence.toFixed(2)}，已自动静默过滤`,
    };
  }

  const title = draft.title.trim().slice(0, 120);
  const rationale = draft.rationale.trim().slice(0, 1000);
  if (title.length < 4 || rationale.length < 8) {
    return {
      accepted: false,
      outcome: "guardrail_rejected",
      reason: "提案标题或依据说明过于空泛，已被护栏拦截",
    };
  }

  // Gate 2: Anti-hallucination verbatim quote grounding
  const validEvidence: CoordinatorEvidenceItem[] = [];
  for (const ev of draft.evidence) {
    const quote = String(ev.quote ?? "").trim().slice(0, 400);
    if (!quote) continue;
    if (ctx.skipQuoteGrounding || isQuoteGroundedInCorpus(quote, ctx.rawToolCorpora)) {
      validEvidence.push({
        sourceKind: ev.sourceKind,
        sourceId: String(ev.sourceId ?? "").trim().slice(0, 120) || "unknown",
        ...(ev.label ? { label: String(ev.label).trim().slice(0, 120) } : {}),
        quote,
      });
    }
  }
  if (validEvidence.length === 0) {
    return {
      accepted: false,
      outcome: "guardrail_rejected",
      reason: "反幻觉护栏拦截：提案缺少可在本次调查原文中核实的逐字引用（quote）",
    };
  }

  // Gate 3: Entity validity & visibility scope boundary
  const relatedNodeIds = Array.from(
    new Set(draft.relatedNodeIds.filter((id) => ctx.allowedNodeIds.has(id))),
  );
  if (relatedNodeIds.length === 0) {
    return {
      accepted: false,
      outcome: "guardrail_rejected",
      reason: "提案引用的节点不在本次允许审查的可见范围内",
    };
  }

  const sanitizedTargets: CoordinatorSteeringTarget[] = [];
  for (const t of draft.actionPayload.steeringTargets ?? []) {
    if (!ctx.allowedNodeIds.has(t.targetNodeId)) continue;
    if (!ctx.validMemberIds.has(t.targetMemberId)) continue;
    const body = String(t.suggestedSteeringBody ?? "").trim().slice(0, 1200);
    if (body.length < 4) continue;
    sanitizedTargets.push({
      targetNodeId: t.targetNodeId,
      targetMemberId: t.targetMemberId,
      ...(t.targetAgentId ? { targetAgentId: t.targetAgentId } : {}),
      suggestedSteeringBody: body,
      priority: t.priority === "urgent" ? "urgent" : "normal",
      ...(t.artifactId ? { artifactId: t.artifactId } : {}),
      ...(typeof t.artifactVersion === "number" ? { artifactVersion: t.artifactVersion } : {}),
      ...(t.quote ? { quote: t.quote.trim().slice(0, 400) } : {}),
    });
  }

  const isUnknownScopeAssist =
    draft.actionPayload.driftRole === "unknown_scope_assist" &&
    (draft.actionPayload.linkedImpactReviewIds?.length ?? 0) > 0;
  const sanitizedScopeSuggestions = (draft.actionPayload.scopeSuggestions ?? []).filter((s) =>
    ctx.allowedNodeIds.has(s.nodeId),
  );

  if (
    draft.kind === "steering_suggestion" &&
    sanitizedTargets.length === 0 &&
    !isUnknownScopeAssist
  ) {
    return {
      accepted: false,
      outcome: "guardrail_rejected",
      reason: "纠偏提案缺少合法的目标节点或目标成员",
    };
  }

  const targetMemberIds = Array.from(
    new Set(
      [
        ...draft.targetMemberIds,
        ...sanitizedTargets.map((t) => t.targetMemberId),
      ].filter((id) => ctx.validMemberIds.has(id)),
    ),
  );
  if (isUnknownScopeAssist && targetMemberIds.length === 0) {
    return {
      accepted: false,
      outcome: "guardrail_rejected",
      reason: "范围辅助提案缺少合法发布者目标成员",
    };
  }

  // Gate 4: Strictest group_only visibility inheritance across all touched & related nodes
  let visibilityScope = mergeVisibilityScopes(ctx.touchedNodes);

  // Gate 5: Cooldown deduplication against recent pending/dismissed proposals
  let refreshProposalId: string | undefined;
  const cutoffMs = Date.now() - cooldownHours * 60 * 60 * 1000;
  for (const prev of ctx.recentProposals) {
    if (prev.scenario !== draft.scenario) continue;
    if (prev.status !== "pending" && prev.status !== "dismissed") continue;
    // R8: publisher-only `unknown_scope_assist` and downstream `session_steering` are independent roles;
    // an existing or auto-dismissed scope-assist card must never suppress downstream session steering.
    if (
      draft.scenario === "handoff_drift" &&
      (prev.actionPayload.driftRole ?? "session_steering") !==
        (draft.actionPayload.driftRole ?? "session_steering")
    ) {
      continue;
    }
    const sharesNode = prev.relatedNodeIds.some((nid) => relatedNodeIds.includes(nid));
    if (!sharesNode) continue;
    const sameArtifactVersion =
      draft.actionPayload.artifactId &&
      prev.actionPayload.artifactId &&
      draft.actionPayload.artifactId === prev.actionPayload.artifactId;
    // A scope confirmation changes the set of live review rows. Reuse the
    // pending card for that exact release. Don't resurrect a manual dismissal.
    if (
      sameArtifactVersion && draft.scenario === "handoff_drift" &&
      draft.actionPayload.driftRole === "session_steering" &&
      prev.actionPayload.driftRole === "session_steering" &&
      prev.actionPayload.sourceNodeId === draft.actionPayload.sourceNodeId &&
      draft.actionPayload.linkedImpactReviewIds?.some(
        id => !prev.actionPayload.linkedImpactReviewIds?.includes(id),
      )
    ) {
      if (prev.status === "pending") {
        refreshProposalId = prev.id;
        visibilityScope = mergeVisibilityScopes([prev, ...ctx.touchedNodes]);
        break;
      }
      if (prev.resolvedActionNote === "auto_resolved_impact_review_closed") continue;
    }
    const prevTs = Date.parse(prev.createdAt);
    if (!Number.isFinite(prevTs) || prevTs < cutoffMs) continue;
    const similarTitle =
      normalizeKeyText(prev.title) === normalizeKeyText(title) ||
      jaccardTokens(prev.title, title) >= 0.65;
    if (sameArtifactVersion || similarTitle) {
      return {
        accepted: false,
        outcome: "guardrail_rejected",
        reason: `冷却去重拦截：过去 ${cooldownHours} 小时内已存在同类提案（${prev.id}）`,
      };
    }
  }

  // Gate 6: Daily attention budget
  if (!refreshProposalId && draft.severity !== "urgent" && ctx.todayCardsUsed >= ctx.maxProactiveCardsPerDay) {
    return {
      accepted: false,
      outcome: "guardrail_rejected",
      reason: `注意力预算已达上限（今日已产生 ${ctx.todayCardsUsed}/${ctx.maxProactiveCardsPerDay} 张主动卡片），已静默归档`,
    };
  }

  const sanitizedActionPayload: CoordinatorProposalActionPayload = {
    ...draft.actionPayload,
    ...(draft.needsLocalVerification || draft.actionPayload.needsLocalVerification
      ? { needsLocalVerification: true }
      : {}),
    ...(sanitizedTargets.length > 0 ? { steeringTargets: sanitizedTargets } : {}),
    ...(sanitizedScopeSuggestions.length > 0
      ? { scopeSuggestions: sanitizedScopeSuggestions }
      : {}),
    ...(draft.actionPayload.suggestedCommentNodeId &&
    ctx.allowedNodeIds.has(draft.actionPayload.suggestedCommentNodeId)
      ? {
          suggestedCommentNodeId: draft.actionPayload.suggestedCommentNodeId,
          ...(draft.actionPayload.suggestedCommentBody
            ? {
                suggestedCommentBody: draft.actionPayload.suggestedCommentBody
                  .trim()
                  .slice(0, 1200),
              }
            : {}),
        }
      : {}),
  };

  return {
    accepted: true,
    visibilityScope,
    ...(refreshProposalId ? { refreshProposalId } : {}),
    sanitized: {
      scenario: draft.scenario,
      kind: draft.kind,
      severity: draft.severity,
      title,
      rationale,
      confidence: Math.round(confidence * 100) / 100,
      targetMemberIds,
      relatedNodeIds,
      evidence: validEvidence.slice(0, 6),
      actionPayload: sanitizedActionPayload,
      ...(draft.needsLocalVerification || draft.actionPayload.needsLocalVerification
        ? { needsLocalVerification: true }
        : {}),
    },
  };
}
