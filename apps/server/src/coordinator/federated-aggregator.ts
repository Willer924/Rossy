import type {
  CoordinationAssessment,
  CoordinationTicket,
  CoordinatorConflictKind,
  CoordinatorEvidenceItem,
  CoordinatorProposal,
  CoordinatorProposalActionPayload,
  CoordinatorProposalEnrichment,
  CoordinatorProposalKind,
  CoordinatorSeverity,
  CoordinatorSourceTier,
  CoordinatorSteeringTarget,
} from "../../../../packages/protocol/src/index.ts";
import type { StoredWorkNode } from "../store.ts";
import type { CandidateProposalDraft } from "./post-validator.ts";

export interface FederatedConvergenceResult {
  outcome: "noop" | "proposal";
  reason: string;
  sourceTier: CoordinatorSourceTier;
  engine: string;
  draft?: CandidateProposalDraft;
}

function clampConfidence(v: number): number {
  if (!Number.isFinite(v)) return 0.8;
  return Math.max(0, Math.min(1, Math.round(v * 100) / 100));
}

function pickHighestSeverity(
  assessments: CoordinationAssessment[],
  isConflict: boolean,
): CoordinatorSeverity {
  if (assessments.some((a) => a.suggestedPriority === "urgent")) return "urgent";
  if (isConflict && assessments.some((a) => a.confidence >= 0.88)) return "warn";
  if (assessments.some((a) => a.verdict === "conflict" || a.verdict === "impacted")) return "warn";
  return "info";
}

function inferConflictKind(
  assessments: CoordinationAssessment[],
): CoordinatorConflictKind {
  for (const a of assessments) {
    if (a.conflictKind) return a.conflictKind;
  }
  return "contract_mismatch";
}

/**
 * Layer 2 Deterministic Federated Aggregator (Zero Agent-to-Agent Ping-Pong Loops):
 *
 * Takes 1-round back-to-back structured assessments submitted by participating members' own Agents
 * and deterministically converges them into either:
 * - `noop`: everyone confirmed `aligned`/`abstain` with zero detected risk (stays completely silent)
 * - `proposal`: a single coalesced human-reviewable CoordinatorProposal preserving Consent-First
 *   and noting any offline/non-responding teammates when partial convergence occurred.
 */
export function aggregateFederatedAssessments(input: {
  ticket: CoordinationTicket;
  nodesById: Map<string, StoredWorkNode>;
  memberNameById: Map<string, string>;
  partialTimeout: boolean;
}): FederatedConvergenceResult {
  const { ticket, nodesById, memberNameById, partialTimeout } = input;
  const assessments = ticket.assessments;

  const engineAgents = Array.from(new Set(assessments.map((a) => a.agentName))).slice(0, 3);
  const engine =
    engineAgents.length > 0
      ? `${partialTimeout ? "federated_partial" : "federated"}:${engineAgents.join("+")}`
      : "federated_agents";
  const sourceTier: CoordinatorSourceTier = partialTimeout
    ? "federated_partial"
    : "federated_agents";

  const missingMembers = ticket.requestedMemberIds.filter(
    (mid) => !assessments.some((a) => a.memberId === mid),
  );
  const missingLabel =
    missingMembers.length > 0
      ? `（${missingMembers.map((m) => memberNameById.get(m) ?? m).join("、")} 的本地 Agent 暂未响应，待其上线后可自动补充复核）`
      : "";

  const actionable = assessments.filter(
    (a) => a.verdict === "conflict" || a.verdict === "impacted" || a.verdict === "needs_human",
  );

  // All responded Agents agree there is no issue -> silent NO_OP
  if (actionable.length === 0) {
    const reasons = assessments
      .map((a) => `${a.agentName}：${a.summary}`)
      .join("；")
      .slice(0, 260);
    return {
      outcome: "noop",
      reason: reasons || "各方个人 Agent 复核后确认无实质冲突或漂移，静默结束",
      sourceTier,
      engine,
    };
  }

  // Coalesce actionable perspectives + any disagreeing `aligned` perspective into ONE unified card
  const kind: CoordinatorProposalKind =
    ticket.scenario === "handoff_drift"
      ? "steering_suggestion"
      : ticket.scenario === "plan_alignment"
        ? "plan_alignment_alert"
        : "blocker_cascade";

  const perspectiveLines = assessments.map((a) => {
    const memberLabel = a.memberName ?? memberNameById.get(a.memberId) ?? a.memberId;
    const verdictZh =
      a.verdict === "conflict"
        ? "发现冲突"
        : a.verdict === "impacted"
          ? "确认受影响"
          : a.verdict === "needs_human"
            ? "需人工拍板"
            : a.verdict === "aligned"
              ? "认为兼容"
              : "暂无法判定";
    const filesTag =
      a.localFilesInspected && a.localFilesInspected.length > 0
        ? ` [已核查本地文件: ${a.localFilesInspected.slice(0, 3).join(", ")}]`
        : "";
    return `${memberLabel} 的 ${a.agentName}（${verdictZh}）：${a.summary}${filesTag}`;
  });

  const hasDisagreement =
    assessments.some((a) => a.verdict === "aligned") && actionable.length > 0;

  const primary = [...actionable].sort((a, b) => b.confidence - a.confidence)[0]!;
  const titlePrefix =
    hasDisagreement
      ? "跨 Agent 协同发现分歧："
      : ticket.scenario === "handoff_drift"
        ? "本地 Agent 核实交接变更影响："
        : "跨 Agent 协同预警：";
  const rawTitle =
    primary.summary.length <= 64
      ? `${titlePrefix}${primary.summary}`
      : `${titlePrefix}${primary.summary.slice(0, 62)}…`;

  const rationale = `${perspectiveLines.join("\n")}${missingLabel ? `\n${missingLabel}` : ""}`;

  // Collect evidence items (falling back to agent's own verified summary if no explicit quote provided)
  const evidence: CoordinatorEvidenceItem[] = [];
  for (const a of actionable) {
    if (a.evidence.length > 0) {
      for (const ev of a.evidence.slice(0, 3)) {
        evidence.push({
          sourceKind: ev.sourceKind || "local_code",
          sourceId: ev.sourceId || a.agentId,
          label: ev.label || `${a.agentName} 本地核查`,
          quote: ev.quote,
        });
      }
    } else {
      evidence.push({
        sourceKind: a.localFilesInspected?.length ? "local_code" : "plan_summary",
        sourceId: a.localFilesInspected?.[0] ?? a.agentId,
        label: `${a.agentName} 评估结论`,
        quote: a.summary.slice(0, 280),
      });
    }
  }

  // Build Consent-First steering targets:
  // Each member's Agent proposes steering for its own member's node (or valid involved node owned by targetMember).
  const steeringTargets: CoordinatorSteeringTarget[] = [];
  const seenTargetKeys = new Set<string>();

  for (const a of actionable) {
    const body = (a.suggestedSteeringBody ?? "").trim();
    if (!body) continue;
    let targetNodeId = a.suggestedTargetNodeId?.trim() || "";
    if (!targetNodeId || !nodesById.has(targetNodeId)) {
      // Default to an involved node owned by this assessment's member
      const ownedInvolved = ticket.involvedNodeIds.find((nid) =>
        nodesById.get(nid)?.ownerMemberIds.includes(a.memberId),
      );
      targetNodeId = ownedInvolved ?? ticket.involvedNodeIds[0] ?? "";
    }
    const targetNode = nodesById.get(targetNodeId);
    if (!targetNode) continue;
    // Target member MUST own targetNode so Consent-First approval succeeds cleanly for them
    const targetMemberId = targetNode.ownerMemberIds.includes(a.memberId)
      ? a.memberId
      : targetNode.ownerMemberIds[0] ?? a.memberId;
    const dedupeKey = `${targetNode.id}:${targetMemberId}`;
    if (seenTargetKeys.has(dedupeKey)) continue;
    seenTargetKeys.add(dedupeKey);

    steeringTargets.push({
      targetNodeId: targetNode.id,
      targetMemberId,
      ...(targetMemberId === a.memberId ? { targetAgentId: a.agentId } : {}),
      suggestedSteeringBody: body.slice(0, 1000),
      priority: a.suggestedPriority === "urgent" ? "urgent" : "normal",
      ...(typeof ticket.contextPayload.artifactId === "string"
        ? { artifactId: ticket.contextPayload.artifactId }
        : {}),
      ...(typeof ticket.contextPayload.artifactVersion === "number"
        ? { artifactVersion: ticket.contextPayload.artifactVersion }
        : {}),
    });
  }

  // For `steering_suggestion`, ensure at least 1 valid steering target exists
  if (kind === "steering_suggestion" && steeringTargets.length === 0) {
    const fallbackTargetNodeId =
      ticket.involvedNodeIds.find((nid) => {
        const n = nodesById.get(nid);
        return Boolean(n && n.ownerMemberIds.some((m) => ticket.requestedMemberIds.includes(m)));
      }) ?? ticket.involvedNodeIds[ticket.involvedNodeIds.length - 1];
    const targetNode = fallbackTargetNodeId ? nodesById.get(fallbackTargetNodeId) : undefined;
    const targetMemberId =
      targetNode?.ownerMemberIds.find((m) => ticket.requestedMemberIds.includes(m)) ??
      targetNode?.ownerMemberIds[0] ??
      primary.memberId;
    if (targetNode && targetMemberId) {
      steeringTargets.push({
        targetNodeId: targetNode.id,
        targetMemberId,
        ...(targetMemberId === primary.memberId ? { targetAgentId: primary.agentId } : {}),
        suggestedSteeringBody: `根据本地 Agent 协同复核：${primary.summary}。请核对相关接口与代码后调整当前实现。`,
        priority: primary.suggestedPriority === "urgent" ? "urgent" : "normal",
      });
    }
  }

  const relatedNodeIds = Array.from(
    new Set([
      ...ticket.involvedNodeIds,
      ...steeringTargets.map((t) => t.targetNodeId),
    ]),
  );
  const targetMemberIds = Array.from(
    new Set([
      ...ticket.requestedMemberIds,
      ...steeringTargets.map((t) => t.targetMemberId),
      ...assessments.map((a) => a.memberId),
    ]),
  );

  const avgConfidence = clampConfidence(
    actionable.reduce((sum, a) => sum + clampConfidence(a.confidence), 0) / actionable.length,
  );
  const severity = pickHighestSeverity(actionable, hasDisagreement || actionable.length > 0);
  const suggestedCommentNodeId = relatedNodeIds[0];
  const suggestedCommentBody =
    actionable.find((a) => a.suggestedCommentBody?.trim())?.suggestedCommentBody?.trim() ??
    `【跨 Agent 协同对齐】${rawTitle}\n${perspectiveLines.join("\n")}`;

  const actionPayload: CoordinatorProposalActionPayload = {
    ...(kind === "plan_alignment_alert" ? { conflictKind: inferConflictKind(actionable) } : {}),
    ...(typeof ticket.contextPayload.sourceNodeId === "string"
      ? { sourceNodeId: ticket.contextPayload.sourceNodeId }
      : {}),
    ...(typeof ticket.contextPayload.artifactId === "string"
      ? { artifactId: ticket.contextPayload.artifactId }
      : {}),
    ...(typeof ticket.contextPayload.artifactVersion === "number"
      ? { artifactVersion: ticket.contextPayload.artifactVersion }
      : {}),
    ...(typeof ticket.contextPayload.logicalKey === "string"
      ? { logicalKey: ticket.contextPayload.logicalKey }
      : {}),
    ...(steeringTargets.length > 0 ? { steeringTargets } : {}),
    ...(suggestedCommentNodeId ? { suggestedCommentNodeId, suggestedCommentBody } : {}),
    ticketId: ticket.id,
    ...(partialTimeout ? { needsLocalVerification: true } : {}),
  };

  return {
    outcome: "proposal",
    reason: rawTitle,
    sourceTier,
    engine,
    draft: {
      scenario: ticket.scenario,
      kind,
      severity,
      title: rawTitle.slice(0, 120),
      rationale: rationale.slice(0, 1000),
      confidence: Math.max(0.8, avgConfidence),
      targetMemberIds,
      relatedNodeIds,
      evidence: evidence.slice(0, 6),
      actionPayload,
      ...(partialTimeout ? { needsLocalVerification: true } : {}),
    },
  };
}

/**
 * Builds an in-place upgrade patch when an offline/requested member's local Agent submits
 * a code-level assessment for a proposal previously emitted by rules / cloud fallback / partial review.
 * Never spawns a duplicate proposal card!
 */
export function buildInPlaceProposalEnrichment(input: {
  existing: CoordinatorProposal;
  ticket: CoordinationTicket;
  assessment: CoordinationAssessment;
  nodesById: Map<string, StoredWorkNode>;
  memberNameById: Map<string, string>;
}): {
  severity: CoordinatorSeverity;
  title: string;
  rationale: string;
  confidence: number;
  engine: string;
  sourceTier: CoordinatorSourceTier;
  ticketId: string;
  needsLocalVerification: boolean;
  enrichedByAgents: CoordinatorProposalEnrichment[];
  evidence: CoordinatorEvidenceItem[];
  actionPayload: CoordinatorProposalActionPayload;
  targetMemberIds: string[];
  relatedNodeIds: string[];
} {
  const { existing, ticket, assessment, nodesById, memberNameById } = input;
  const nowIso = new Date().toISOString();
  const memberName = assessment.memberName ?? memberNameById.get(assessment.memberId) ?? assessment.memberId;

  const prevEnrichments = (existing.enrichedByAgents ?? []).filter(
    (e) => !(e.memberId === assessment.memberId && e.agentId === assessment.agentId),
  );
  const enrichedByAgents: CoordinatorProposalEnrichment[] = [
    ...prevEnrichments,
    {
      agentId: assessment.agentId,
      agentName: assessment.agentName,
      memberId: assessment.memberId,
      memberName,
      enrichedAt: nowIso,
      summary: assessment.summary.slice(0, 220),
    },
  ];

  // If the local Agent explicitly verified NO real conflict/impact -> downgrade cleanly with audit note
  if (assessment.verdict === "aligned") {
    const filesNote = assessment.localFilesInspected?.length
      ? `（已核查 ${assessment.localFilesInspected.slice(0, 3).join(", ")}）`
      : "";
    const noteLine = `[本地 Agent 复核完成 · ${memberName} / ${assessment.agentName}] 未发现实质代码级冲突${filesNote}：${assessment.summary}`;
    return {
      severity: "info",
      title: existing.title.startsWith("已复核：")
        ? existing.title
        : `已复核：${existing.title}`.slice(0, 120),
      rationale: `${noteLine}\n\n原始提示：${existing.rationale}`.slice(0, 1000),
      confidence: clampConfidence(Math.max(existing.confidence, assessment.confidence)),
      engine: `federated_enriched:${assessment.agentName}`,
      sourceTier: "federated_agents",
      ticketId: ticket.id,
      needsLocalVerification: false,
      enrichedByAgents,
      evidence: [
        ...existing.evidence,
        ...(assessment.evidence.length > 0
          ? assessment.evidence
          : [
              {
                sourceKind: "local_code" as const,
                sourceId: assessment.localFilesInspected?.[0] ?? assessment.agentId,
                label: `${assessment.agentName} 本地代码复核`,
                quote: assessment.summary.slice(0, 280),
              },
            ]),
      ].slice(0, 6),
      actionPayload: {
        ...existing.actionPayload,
        ticketId: ticket.id,
        needsLocalVerification: false,
      },
      targetMemberIds: existing.targetMemberIds,
      relatedNodeIds: existing.relatedNodeIds,
    };
  }

  // Actionable local-code enrichment -> upgrade existing card with precise local findings
  const converged = aggregateFederatedAssessments({
    ticket,
    nodesById,
    memberNameById,
    partialTimeout: false,
  });

  if (converged.outcome === "proposal" && converged.draft) {
    const mergedEvidence = [...converged.draft.evidence, ...existing.evidence].slice(0, 6);
    const mergedTargets =
      converged.draft.actionPayload.steeringTargets &&
      converged.draft.actionPayload.steeringTargets.length > 0
        ? converged.draft.actionPayload.steeringTargets
        : existing.actionPayload.steeringTargets;
    return {
      severity: converged.draft.severity,
      title: converged.draft.title,
      rationale: converged.draft.rationale,
      confidence: Math.max(existing.confidence, converged.draft.confidence),
      engine: `federated_enriched:${assessment.agentName}`,
      sourceTier: "federated_agents",
      ticketId: ticket.id,
      needsLocalVerification: false,
      enrichedByAgents,
      evidence: mergedEvidence,
      actionPayload: {
        ...existing.actionPayload,
        ...converged.draft.actionPayload,
        ...(mergedTargets ? { steeringTargets: mergedTargets } : {}),
        ticketId: ticket.id,
        needsLocalVerification: false,
      },
      targetMemberIds: Array.from(
        new Set([...existing.targetMemberIds, ...converged.draft.targetMemberIds]),
      ),
      relatedNodeIds: Array.from(
        new Set([...existing.relatedNodeIds, ...converged.draft.relatedNodeIds]),
      ),
    };
  }

  // Fallback enrichment if verdict was `abstain`
  return {
    severity: existing.severity,
    title: existing.title,
    rationale: `${existing.rationale}\n\n[${memberName} / ${assessment.agentName} 补充] ${assessment.summary}`.slice(
      0,
      1000,
    ),
    confidence: existing.confidence,
    engine: existing.engine,
    sourceTier: existing.sourceTier ?? "rules",
    ticketId: ticket.id,
    needsLocalVerification: true,
    enrichedByAgents,
    evidence: existing.evidence,
    actionPayload: { ...existing.actionPayload, ticketId: ticket.id },
    targetMemberIds: existing.targetMemberIds,
    relatedNodeIds: existing.relatedNodeIds,
  };
}
