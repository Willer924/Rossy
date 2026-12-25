import { createHash } from "node:crypto";
import type {
  CoordinationAssessment,
  CoordinationRoundSnapshot,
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
  NegotiationDecisionOption,
  StructuredContractSpec,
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

export type NegotiationRoundDecision =
  | {
      action: "advance_round";
      nextRound: number;
      roundBriefText: string;
      seenContractHashes: string[];
      archivedRound: CoordinationRoundSnapshot;
      reason: string;
    }
  | {
      action: "converge_noop";
      archivedRound?: CoordinationRoundSnapshot;
      result: FederatedConvergenceResult;
    }
  | {
      action: "converge_single_round";
      archivedRound?: CoordinationRoundSnapshot;
      result: FederatedConvergenceResult;
    }
  | {
      action: "converge_consensus";
      archivedRound: CoordinationRoundSnapshot;
      result: FederatedConvergenceResult;
    }
  | {
      action: "escalate_matrix";
      stagnation: boolean;
      archivedRound: CoordinationRoundSnapshot;
      result: FederatedConvergenceResult;
    };

/**
 * Deterministic short digest for a structured contract proposal so R2/R3 agents can
 * accept a specific proposal by hash and the server can immediately detect stagnation.
 */
export function computeContractHash(spec: StructuredContractSpec): string {
  const canonical = JSON.stringify({
    title: spec.title.trim().toLowerCase().replace(/\s+/g, " "),
    items: spec.items
      .map((s) => s.trim().toLowerCase().replace(/\s+/g, " "))
      .filter(Boolean)
      .sort(),
    compatibilityNote: (spec.compatibilityNote ?? "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " "),
  });
  return `ctr_${createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 10)}`;
}

export function normalizeStructuredContract(
  raw?: StructuredContractSpec,
): StructuredContractSpec | undefined {
  if (!raw) return undefined;
  const title = String(raw.title ?? "").trim().slice(0, 140);
  const items = Array.isArray(raw.items)
    ? raw.items.map((s) => String(s).trim().slice(0, 220)).filter(Boolean).slice(0, 12)
    : [];
  if (!title || items.length === 0) return undefined;
  const compatibilityNote = raw.compatibilityNote?.trim().slice(0, 240) || undefined;
  const base: StructuredContractSpec = {
    title,
    items,
    ...(compatibilityNote ? { compatibilityNote } : {}),
  };
  return {
    ...base,
    contractHash: computeContractHash(base),
  };
}

function hasCrossGroupPrivacySplit(
  ticket: CoordinationTicket,
  nodesById: Map<string, StoredWorkNode>,
): boolean {
  const privateSignatures = new Set<string>();
  let hasPublic = false;
  for (const nid of ticket.involvedNodeIds) {
    const n = nodesById.get(nid);
    if (!n) continue;
    if (n.groupVisibility === "group_only") {
      privateSignatures.add([...(n.groupIds ?? [])].sort().join(","));
    } else {
      hasPublic = true;
    }
  }
  return privateSignatures.size > 1 || (privateSignatures.size === 1 && hasPublic);
}

export function compileRoundBrief(input: {
  round: number;
  nextRound: number;
  maxRounds: number;
  assessments: CoordinationAssessment[];
  memberNameById: Map<string, string>;
  redactLocalFiles?: boolean;
}): string {
  const { round, nextRound, maxRounds, assessments, memberNameById, redactLocalFiles } = input;
  const isFinalVote = nextRound >= maxRounds && nextRound >= 3;
  const lines: string[] = [
    `[多轮协商简报 · 第 ${round} 轮汇总 -> 进入第 ${nextRound}/${maxRounds} 轮]`,
    isFinalVote
      ? "规则（最终表决轮）：本轮禁止提出新方案，请仅返回 negotiationAction='accept_counter'(附 acceptedContractHash) 或 'deadlock_escalate'。"
      : "规则（交叉反提案轮）：请结合以下各方硬约束与契约哈希，返回 accept_counter / counter_propose / split_scope / deadlock_escalate。",
  ];

  for (const a of assessments) {
    const member = a.memberName ?? memberNameById.get(a.memberId) ?? a.memberId;
    lines.push(`- ${member} (${a.agentName}) [${a.verdict}]: ${a.summary.slice(0, 180)}`);
    if (a.hardConstraints && a.hardConstraints.length > 0) {
      lines.push(`  硬约束: ${a.hardConstraints.slice(0, 4).join("；")}`);
    }
    if (a.flexibilities && a.flexibilities.length > 0) {
      lines.push(`  可妥协: ${a.flexibilities.slice(0, 3).join("；")}`);
    }
    if (a.proposedContract) {
      const c = normalizeStructuredContract(a.proposedContract) ?? a.proposedContract;
      lines.push(
        `  契约方案 [${c.contractHash ?? "no_hash"}] ${c.title}: ${c.items.slice(0, 5).join(" | ")}${c.compatibilityNote ? `（兼容：${c.compatibilityNote}）` : ""}`,
      );
    }
    if (!redactLocalFiles && a.localFilesInspected && a.localFilesInspected.length > 0) {
      lines.push(`  已查文件: ${a.localFilesInspected.slice(0, 3).join(", ")}`);
    }
  }
  return lines.join("\n").slice(0, 1500);
}

function buildSteeringTargetsFromAssessments(
  ticket: CoordinationTicket,
  assessments: CoordinationAssessment[],
  nodesById: Map<string, StoredWorkNode>,
  fallbackBodyBuilder: (a: CoordinationAssessment) => string,
): CoordinatorSteeringTarget[] {
  const targets: CoordinatorSteeringTarget[] = [];
  const seen = new Set<string>();
  for (const a of assessments) {
    let targetNodeId = a.suggestedTargetNodeId?.trim() || "";
    if (!targetNodeId || !nodesById.has(targetNodeId)) {
      const owned = ticket.involvedNodeIds.find((nid) =>
        nodesById.get(nid)?.ownerMemberIds.includes(a.memberId),
      );
      targetNodeId = owned ?? ticket.involvedNodeIds[0] ?? "";
    }
    const targetNode = nodesById.get(targetNodeId);
    if (!targetNode) continue;
    const targetMemberId = targetNode.ownerMemberIds.includes(a.memberId)
      ? a.memberId
      : targetNode.ownerMemberIds[0] ?? a.memberId;
    const key = `${targetNode.id}:${targetMemberId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const body = (a.suggestedSteeringBody ?? "").trim() || fallbackBodyBuilder(a);
    targets.push({
      targetNodeId: targetNode.id,
      targetMemberId,
      ...(targetMemberId === a.memberId ? { targetAgentId: a.agentId } : {}),
      suggestedSteeringBody: body.slice(0, 1000),
      priority: a.suggestedPriority === "urgent" ? "urgent" : "normal",
    });
  }
  return targets;
}

function buildConsensusProposalResult(input: {
  ticket: CoordinationTicket;
  consensusContract: StructuredContractSpec;
  assessments: CoordinationAssessment[];
  nodesById: Map<string, StoredWorkNode>;
  memberNameById: Map<string, string>;
}): FederatedConvergenceResult {
  const { ticket, consensusContract, assessments, nodesById, memberNameById } = input;
  const engineAgents = Array.from(new Set(assessments.map((a) => a.agentName))).slice(0, 3);
  const engine = `federated_negotiated_r${ticket.round}:${engineAgents.join("+") || "agents"}`;
  const title = `多轮协商已达成共识（第 ${ticket.round} 轮）：${consensusContract.title}`.slice(0, 120);
  const participantNames = assessments
    .map((a) => `${a.memberName ?? memberNameById.get(a.memberId) ?? a.memberId}(${a.agentName})`)
    .join("、");
  const contractLines = consensusContract.items.map((item, i) => `${i + 1}. ${item}`).join("\n");
  const rationale = [
    `参与方 ${participantNames} 经过 ${ticket.round} 轮结构化协商，已就统一契约 [${consensusContract.contractHash}] 达成一致：`,
    contractLines,
    consensusContract.compatibilityNote ? `兼容过渡方案：${consensusContract.compatibilityNote}` : "",
  ]
    .filter(Boolean)
    .join("\n")
    .slice(0, 1000);

  const steeringTargets = buildSteeringTargetsFromAssessments(
    ticket,
    assessments,
    nodesById,
    () =>
      `按多轮协商共识契约「${consensusContract.title}」(${consensusContract.contractHash}) 落地：${consensusContract.items.join("；")}${consensusContract.compatibilityNote ? `。兼容说明：${consensusContract.compatibilityNote}` : ""}`,
  );

  const evidence: CoordinatorEvidenceItem[] = [];
  for (const a of assessments) {
    if (a.evidence.length > 0) {
      evidence.push(...a.evidence.slice(0, 2));
    } else {
      evidence.push({
        sourceKind: "contract_snapshot",
        sourceId: consensusContract.contractHash ?? a.agentId,
        label: `${a.agentName} 第 ${ticket.round} 轮共识确认`,
        quote: a.summary.slice(0, 260),
      });
    }
  }

  const relatedNodeIds = Array.from(
    new Set([...ticket.involvedNodeIds, ...steeringTargets.map((t) => t.targetNodeId)]),
  );
  const targetMemberIds = Array.from(
    new Set([
      ...ticket.requestedMemberIds,
      ...assessments.map((a) => a.memberId),
      ...steeringTargets.map((t) => t.targetMemberId),
    ]),
  );

  return {
    outcome: "proposal",
    reason: title,
    sourceTier: "federated_agents",
    engine,
    draft: {
      scenario: ticket.scenario,
      kind: "negotiation_consensus",
      severity: "info",
      title,
      rationale,
      confidence: 0.94,
      targetMemberIds,
      relatedNodeIds,
      evidence: evidence.slice(0, 6),
      actionPayload: {
        ticketId: ticket.id,
        consensusContract,
        negotiationRoundsCompleted: ticket.round ?? 1,
        suggestedLoreTitle: `协商共识：${consensusContract.title}`.slice(0, 120),
        suggestedLoreBody: `${consensusContract.items.join("；")}${consensusContract.compatibilityNote ? `（兼容：${consensusContract.compatibilityNote}）` : ""}`.slice(
          0,
          600,
        ),
        steeringTargets,
        ...(relatedNodeIds[0]
          ? {
              suggestedCommentNodeId: relatedNodeIds[0],
              suggestedCommentBody: `【多轮协商共识 · ${consensusContract.contractHash}】${consensusContract.title}\n${contractLines}`,
            }
          : {}),
      },
    },
  };
}

function buildDecisionMatrixProposalResult(input: {
  ticket: CoordinationTicket;
  allAssessmentsAcrossRounds: CoordinationAssessment[];
  latestAssessments: CoordinationAssessment[];
  nodesById: Map<string, StoredWorkNode>;
  memberNameById: Map<string, string>;
  reasonTag: string;
  partialTimeout: boolean;
}): FederatedConvergenceResult {
  const {
    ticket,
    allAssessmentsAcrossRounds,
    latestAssessments,
    nodesById,
    memberNameById,
    reasonTag,
    partialTimeout,
  } = input;

  // Deduplicate candidate options by contractHash or memberId (keep latest position per side)
  const latestByMember = new Map<string, CoordinationAssessment>();
  for (const a of allAssessmentsAcrossRounds) {
    latestByMember.set(a.memberId, a);
  }
  const distinctOptions: NegotiationDecisionOption[] = [];
  const seenOptionHashes = new Set<string>();
  const labels = ["方案 A", "方案 B", "方案 C"];

  for (const a of latestByMember.values()) {
    if (distinctOptions.length >= 3) break;
    const contract = normalizeStructuredContract(a.proposedContract);
    const dedupeKey = contract?.contractHash ?? `member:${a.memberId}`;
    if (seenOptionHashes.has(dedupeKey)) continue;
    seenOptionHashes.add(dedupeKey);
    const memberLabel = a.memberName ?? memberNameById.get(a.memberId) ?? a.memberId;
    const idx = distinctOptions.length;
    const optionLabel = `${labels[idx] ?? `方案 ${idx + 1}`}（${memberLabel}）`;
    const optionId = `opt_${String.fromCharCode(97 + idx)}`;
    const optTargets = buildSteeringTargetsFromAssessments(
      ticket,
      Array.from(latestByMember.values()),
      nodesById,
      () =>
        contract
          ? `人工已拍板采用 ${optionLabel}「${contract.title}」：${contract.items.join("；")}`
          : `人工已拍板采用 ${optionLabel}：${a.summary}`,
    );
    distinctOptions.push({
      optionId,
      label: optionLabel,
      proposedByMemberId: a.memberId,
      proposedByAgentName: a.agentName,
      summary: contract
        ? `${contract.title}：${contract.items.join("；")}`
        : a.summary.slice(0, 240),
      ...(contract ? { contract } : {}),
      hardConstraints: (a.hardConstraints ?? []).slice(0, 4),
      tradeoffs: (a.flexibilities ?? []).slice(0, 3),
      affectedFiles: (a.localFilesInspected ?? []).slice(0, 4),
      steeringTargets: optTargets,
    });
  }

  const engineAgents = Array.from(new Set(latestAssessments.map((a) => a.agentName))).slice(0, 3);
  const engine = `federated_matrix_r${ticket.round}:${engineAgents.join("+") || "agents"}`;
  const title = `多轮协商需人工拍板（${reasonTag}）`.slice(0, 120);
  const matrixLines = distinctOptions.map((opt) => {
    const hc = opt.hardConstraints.length > 0 ? ` | 硬约束：${opt.hardConstraints.join("、")}` : "";
    return `${opt.label}：${opt.summary}${hc}`;
  });
  const rationale = [
    `经过 ${ticket.round} 轮结构化协商，各方仍存在硬约束分歧（${reasonTag}），请直接二选一拍板：`,
    ...matrixLines,
  ]
    .join("\n")
    .slice(0, 1000);

  const evidence: CoordinatorEvidenceItem[] = [];
  for (const a of latestAssessments) {
    if (a.evidence.length > 0) {
      evidence.push(...a.evidence.slice(0, 2));
    } else {
      evidence.push({
        sourceKind: a.localFilesInspected?.length ? "local_code" : "contract_snapshot",
        sourceId: a.localFilesInspected?.[0] ?? a.agentId,
        label: `${a.agentName} 第 ${ticket.round} 轮立场`,
        quote: a.summary.slice(0, 260),
      });
    }
  }

  const relatedNodeIds = Array.from(new Set(ticket.involvedNodeIds));
  const targetMemberIds = Array.from(
    new Set([
      ...ticket.requestedMemberIds,
      ...Array.from(latestByMember.keys()),
    ]),
  );

  return {
    outcome: "proposal",
    reason: title,
    sourceTier: partialTimeout ? "federated_partial" : "federated_agents",
    engine,
    draft: {
      scenario: ticket.scenario,
      kind: "negotiation_decision_matrix",
      severity: "urgent",
      title,
      rationale,
      confidence: 0.92,
      targetMemberIds,
      relatedNodeIds,
      evidence: evidence.slice(0, 6),
      actionPayload: {
        ticketId: ticket.id,
        decisionOptions: distinctOptions,
        negotiationRoundsCompleted: ticket.round ?? 1,
        ...(relatedNodeIds[0]
          ? {
              suggestedCommentNodeId: relatedNodeIds[0],
              suggestedCommentBody: `【多轮协商待拍板】\n${matrixLines.join("\n")}`,
            }
          : {}),
      },
    },
  };
}

/**
 * Phase 2 Bounded 3-Round Multi-Agent Negotiation State Machine:
 * - Round 1: Independent back-to-back positions; fast-paths aligned (noop) or 1-sided drift (single-round proposal).
 *   Advances to Round 2 ONLY when >=2 members surface opposing contracts/hard constraints and maxRounds >= 2.
 * - Round 2: Cross-proposal & tradeoff; converges immediately on unanimous contractHash, escalates on
 *   deadlock or stagnation (no unseen contractHash), or advances to Round 3 (final vote) if maxRounds >= 3.
 * - Round 3: Final vote only (no new counter-proposals allowed) — mathematically guaranteed to halt.
 */
export function evaluateNegotiationRound(input: {
  ticket: CoordinationTicket;
  nodesById: Map<string, StoredWorkNode>;
  memberNameById: Map<string, string>;
  partialTimeout: boolean;
}): NegotiationRoundDecision {
  const { ticket, nodesById, memberNameById, partialTimeout } = input;
  const nowIso = new Date().toISOString();
  const round = Math.max(1, ticket.round || 1);
  const maxRounds = Math.max(1, Math.min(3, ticket.maxRounds || 2));
  const currentAssessments = ticket.assessments;
  const priorAssessments = (ticket.roundHistory ?? []).flatMap((h) => h.assessments);
  const allAssessments = [...priorAssessments, ...currentAssessments];

  // Collect all contracts indexed by hash across all rounds
  const contractByHash = new Map<string, StructuredContractSpec>();
  for (const a of allAssessments) {
    const norm = normalizeStructuredContract(a.proposedContract);
    if (norm?.contractHash) {
      contractByHash.set(norm.contractHash, norm);
    }
  }

  // Helper: detect unanimous consensus on a single contractHash among current round's responding members (>=2)
  const detectUnanimousConsensus = (): StructuredContractSpec | null => {
    if (currentAssessments.length < 2) return null;
    if (currentAssessments.some((a) => a.negotiationAction === "deadlock_escalate")) return null;
    const chosenHashes = new Set<string>();
    for (const a of currentAssessments) {
      const accepted = a.acceptedContractHash?.trim();
      const ownHash = normalizeStructuredContract(a.proposedContract)?.contractHash;
      if (a.negotiationAction === "accept_counter" && accepted && contractByHash.has(accepted)) {
        chosenHashes.add(accepted);
      } else if (ownHash) {
        chosenHashes.add(ownHash);
      } else if (accepted && contractByHash.has(accepted)) {
        chosenHashes.add(accepted);
      } else {
        return null;
      }
    }
    if (chosenHashes.size === 1) {
      const onlyHash = Array.from(chosenHashes)[0]!;
      return contractByHash.get(onlyHash) ?? null;
    }
    return null;
  };

  // --- Partial Timeout Handling ---
  if (partialTimeout) {
    if (round === 1) {
      const single = aggregateFederatedAssessments({
        ticket,
        nodesById,
        memberNameById,
        partialTimeout: true,
      });
      return single.outcome === "noop"
        ? { action: "converge_noop", result: single }
        : { action: "converge_single_round", result: single };
    }
    const consensus = detectUnanimousConsensus();
    if (consensus) {
      return {
        action: "converge_consensus",
        archivedRound: {
          round,
          briefText: ticket.roundBriefText ?? "",
          assessments: currentAssessments,
          outcome: "converged_consensus",
          closedAt: nowIso,
        },
        result: buildConsensusProposalResult({
          ticket,
          consensusContract: consensus,
          assessments: currentAssessments,
          nodesById,
          memberNameById,
        }),
      };
    }
    return {
      action: "escalate_matrix",
      stagnation: false,
      archivedRound: {
        round,
        briefText: ticket.roundBriefText ?? "",
        assessments: currentAssessments,
        outcome: "timeout_partial",
        closedAt: nowIso,
      },
      result: buildDecisionMatrixProposalResult({
        ticket,
        allAssessmentsAcrossRounds: allAssessments,
        latestAssessments: currentAssessments,
        nodesById,
        memberNameById,
        reasonTag: `第 ${round} 轮部分成员超时`,
        partialTimeout: true,
      }),
    };
  }

  // --- Round 1 Logic ---
  if (round === 1) {
    const actionable = currentAssessments.filter(
      (a) => a.verdict === "conflict" || a.verdict === "impacted" || a.verdict === "needs_human",
    );
    if (actionable.length === 0) {
      const noopRes = aggregateFederatedAssessments({
        ticket,
        nodesById,
        memberNameById,
        partialTimeout: false,
      });
      return { action: "converge_noop", result: noopRes };
    }

    // Check if Round 1 already reached unanimous identical contract
    const r1Consensus = detectUnanimousConsensus();
    if (r1Consensus) {
      return {
        action: "converge_consensus",
        archivedRound: {
          round: 1,
          briefText: "",
          assessments: currentAssessments,
          outcome: "converged_consensus",
          closedAt: nowIso,
        },
        result: buildConsensusProposalResult({
          ticket,
          consensusContract: r1Consensus,
          assessments: currentAssessments,
          nodesById,
          memberNameById,
        }),
      };
    }

    const r1ContractHashes = new Set<string>();
    let hasHardConstraints = false;
    let hasCounterIntent = false;
    let hasExplicitDeadlock = false;
    for (const a of currentAssessments) {
      const h = normalizeStructuredContract(a.proposedContract)?.contractHash;
      if (h) r1ContractHashes.add(h);
      if ((a.hardConstraints?.length ?? 0) > 0) hasHardConstraints = true;
      if (a.negotiationAction === "counter_propose" || a.negotiationAction === "split_scope") {
        hasCounterIntent = true;
      }
      if (a.negotiationAction === "deadlock_escalate") hasExplicitDeadlock = true;
    }

    const multiPartyConflict =
      currentAssessments.length >= 2 &&
      (r1ContractHashes.size >= 2 ||
        (hasHardConstraints && (r1ContractHashes.size >= 1 || actionable.length >= 2)) ||
        hasCounterIntent ||
        hasExplicitDeadlock);

    // Fast path: 1-round mode OR ordinary single-sided handoff drift -> zero extra latency!
    if (!multiPartyConflict || maxRounds <= 1) {
      const single = aggregateFederatedAssessments({
        ticket,
        nodesById,
        memberNameById,
        partialTimeout: false,
      });
      return single.outcome === "noop"
        ? { action: "converge_noop", result: single }
        : { action: "converge_single_round", result: single };
    }

    // Immediate deadlock or cross-group privacy split -> escalate directly to Decision Matrix
    if (hasExplicitDeadlock || hasCrossGroupPrivacySplit(ticket, nodesById)) {
      const reasonTag = hasExplicitDeadlock
        ? "存在互斥硬约束"
        : "跨私密小组边界，交由管理员拍板";
      return {
        action: "escalate_matrix",
        stagnation: false,
        archivedRound: {
          round: 1,
          briefText: "",
          assessments: currentAssessments,
          outcome: "escalated_matrix",
          closedAt: nowIso,
        },
        result: buildDecisionMatrixProposalResult({
          ticket,
          allAssessmentsAcrossRounds: allAssessments,
          latestAssessments: currentAssessments,
          nodesById,
          memberNameById,
          reasonTag,
          partialTimeout: false,
        }),
      };
    }

    // Advance R1 -> R2!
    const roundBriefText = compileRoundBrief({
      round: 1,
      nextRound: 2,
      maxRounds,
      assessments: currentAssessments,
      memberNameById,
      redactLocalFiles: ticket.groupVisibility === "group_only",
    });
    const seenContractHashes = Array.from(
      new Set([...(ticket.seenContractHashes ?? []), ...r1ContractHashes]),
    );
    return {
      action: "advance_round",
      nextRound: 2,
      roundBriefText,
      seenContractHashes,
      archivedRound: {
        round: 1,
        briefText: roundBriefText,
        assessments: currentAssessments,
        outcome: "advanced",
        closedAt: nowIso,
      },
      reason: `第 1 轮检测到多方契约/硬约束分歧，已自动推进至第 2/${maxRounds} 轮交叉协商`,
    };
  }

  // --- Round 2 & Round 3 Logic ---
  const consensus = detectUnanimousConsensus();
  if (consensus) {
    return {
      action: "converge_consensus",
      archivedRound: {
        round,
        briefText: ticket.roundBriefText ?? "",
        assessments: currentAssessments,
        outcome: "converged_consensus",
        closedAt: nowIso,
      },
      result: buildConsensusProposalResult({
        ticket,
        consensusContract: consensus,
        assessments: currentAssessments,
        nodesById,
        memberNameById,
      }),
    };
  }

  const anyDeadlock = currentAssessments.some((a) => a.negotiationAction === "deadlock_escalate");
  if (anyDeadlock) {
    return {
      action: "escalate_matrix",
      stagnation: false,
      archivedRound: {
        round,
        briefText: ticket.roundBriefText ?? "",
        assessments: currentAssessments,
        outcome: "escalated_matrix",
        closedAt: nowIso,
      },
      result: buildDecisionMatrixProposalResult({
        ticket,
        allAssessmentsAcrossRounds: allAssessments,
        latestAssessments: currentAssessments,
        nodesById,
        memberNameById,
        reasonTag: `第 ${round} 轮确认硬约束无法自动妥协`,
        partialTimeout: false,
      }),
    };
  }

  // Hard cap reached (round >= maxRounds, including R3 final vote) -> halt and escalate!
  if (round >= maxRounds) {
    return {
      action: "escalate_matrix",
      stagnation: false,
      archivedRound: {
        round,
        briefText: ticket.roundBriefText ?? "",
        assessments: currentAssessments,
        outcome: "escalated_matrix",
        closedAt: nowIso,
      },
      result: buildDecisionMatrixProposalResult({
        ticket,
        allAssessmentsAcrossRounds: allAssessments,
        latestAssessments: currentAssessments,
        nodesById,
        memberNameById,
        reasonTag: `已完成全部 ${maxRounds} 轮协商未达成全员一致`,
        partialTimeout: false,
      }),
    };
  }

  // Stagnation circuit breaker before advancing R2 -> R3:
  // R2 MUST introduce at least ONE genuinely unseen contractHash; otherwise halt immediately!
  const priorSeen = new Set(ticket.seenContractHashes ?? []);
  const newHashes: string[] = [];
  for (const a of currentAssessments) {
    const h = normalizeStructuredContract(a.proposedContract)?.contractHash;
    if (h && !priorSeen.has(h)) {
      newHashes.push(h);
    }
  }
  if (newHashes.length === 0) {
    return {
      action: "escalate_matrix",
      stagnation: true,
      archivedRound: {
        round,
        briefText: ticket.roundBriefText ?? "",
        assessments: currentAssessments,
        outcome: "stagnation_escalated",
        closedAt: nowIso,
      },
      result: buildDecisionMatrixProposalResult({
        ticket,
        allAssessmentsAcrossRounds: allAssessments,
        latestAssessments: currentAssessments,
        nodesById,
        memberNameById,
        reasonTag: "停滞熔断：第 2 轮未产生新折中契约",
        partialTimeout: false,
      }),
    };
  }

  // Advance R2 -> R3 (Final Vote Only)
  const nextRound = round + 1;
  const roundBriefText = compileRoundBrief({
    round,
    nextRound,
    maxRounds,
    assessments: currentAssessments,
    memberNameById,
    redactLocalFiles: ticket.groupVisibility === "group_only",
  });
  const seenContractHashes = Array.from(new Set([...priorSeen, ...newHashes]));
  return {
    action: "advance_round",
    nextRound,
    roundBriefText,
    seenContractHashes,
    archivedRound: {
      round,
      briefText: roundBriefText,
      assessments: currentAssessments,
      outcome: "advanced",
      closedAt: nowIso,
    },
    reason: `第 ${round} 轮产生新折中契约，进入第 ${nextRound}/${maxRounds} 轮最终表决`,
  };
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
