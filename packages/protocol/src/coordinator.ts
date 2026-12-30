import type { NodeGroupVisibility } from "./types.ts";

// ============================================================================
// Rossy Steward — Built-in Lightweight Coordinator Agent Protocol Types
// ============================================================================

export type CoordinatorMode =
  | "federated_agents"
  | "rules_only"
  | "byok_llm"
  | "trial_llm";

export type CoordinatorFallbackPolicy = "cloud_then_rules" | "rules_only";

export type CoordinatorSourceTier =
  | "federated_agents"
  | "federated_partial"
  | "cloud_llm"
  | "trial_llm"
  | "rules";

export type CoordinatorCompatMode = "auto" | "tool_calls" | "json_react";

export type CoordinatorScenario =
  | "handoff_drift"
  | "plan_alignment"
  | "blocker_cascade";

export const ALL_COORDINATOR_SCENARIOS: CoordinatorScenario[] = [
  "handoff_drift",
  "plan_alignment",
  "blocker_cascade",
];

export type CoordinatorProposalKind =
  | "steering_suggestion"
  | "plan_alignment_alert"
  | "blocker_cascade"
  | "negotiation_consensus"
  | "negotiation_decision_matrix";

export type CoordinatorSeverity = "info" | "warn" | "urgent";

export type CoordinatorProposalStatus =
  | "pending"
  | "accepted"
  | "edited_and_accepted"
  | "dismissed"
  | "expired";

export type CoordinatorJobStatus =
  | "pending"
  | "running"
  | "done"
  | "skipped"
  | "failed";

export type CoordinatorRunOutcome =
  | "proposed"
  | "awaiting_agents"
  | "noop"
  | "noop_low_confidence"
  | "guardrail_rejected"
  | "rules_fallback"
  | "aborted_budget"
  | "error";

export type CoordinatorEvidenceSourceKind =
  | "artifact_diff"
  | "plan_summary"
  | "file_lease"
  | "thread"
  | "lore"
  | "dag_blocker"
  | "local_code"
  | "contract_snapshot";

export interface CoordinatorQuietHours {
  enabled: boolean;
  /** HH:MM in 24h format */
  start: string;
  /** HH:MM in 24h format */
  end: string;
  timezone: string;
}

export interface CoordinatorReusableLlmSource {
  projectId: string;
  projectName: string;
  llmProvider: string;
  model: string;
  apiKeyHint: string;
}

export interface CoordinatorOllamaDetectResult {
  available: boolean;
  baseUrl: string;
  models: string[];
  reason: "ok" | "cloud_hosted" | "unreachable" | "no_models";
}

export interface CoordinatorSettings {
  projectId: string;
  workspaceId: string;
  enabled: boolean;
  mode: CoordinatorMode;
  /** Fallback cascade used in `federated_agents` mode when user Agents are offline or time out. */
  fallbackPolicy: CoordinatorFallbackPolicy;
  /** Wait window (seconds) for user Agents to reply to a coordination ticket before falling back. */
  federatedTimeoutSeconds: number;
  /** Maximum bounded negotiation rounds for conflicting assessments (1 = single-round, 2-3 = multi-round). */
  maxNegotiationRounds?: number;
  /** Whether non-admin project members may click "Let my AI deep-review" on fallback proposals (default true). */
  allowMemberAgentReview?: boolean;
  llmProvider: string;
  apiBaseUrl: string;
  model: string;
  compatMode: CoordinatorCompatMode;
  hasApiKey: boolean;
  apiKeyHint: string;
  enabledScenarios: CoordinatorScenario[];
  dailyTokenLimit: number;
  maxProactiveCardsPerDay: number;
  quietHours: CoordinatorQuietHours;
  /** Whether server-level optional Trial LLM pool is configured and available. */
  trialAvailable?: boolean;
  trialDailyTokenLimit?: number;
  /** Whether private/local LLM hosts such as local Ollama are permitted by this server. */
  allowPrivateLlmHosts?: boolean;
  /** Other projects in the same workspace administered by the caller that have an AI model configured. */
  reusableLlmSources?: CoordinatorReusableLlmSource[];
  updatedByMemberId: string;
  updatedAt: string;
}

export interface CoordinatorEvidenceItem {
  sourceKind: CoordinatorEvidenceSourceKind;
  sourceId: string;
  label?: string;
  quote: string;
}

export interface CoordinatorSteeringTarget {
  targetNodeId: string;
  targetMemberId: string;
  targetAgentId?: string;
  suggestedSteeringBody: string;
  priority: "normal" | "urgent";
  artifactId?: string;
  artifactVersion?: number;
  quote?: string;
}

export type CoordinatorConflictKind =
  | "file_overlap"
  | "contract_mismatch"
  | "lore_violation"
  | "duplicate_work";

export interface StructuredContractSpec {
  /** Short title of the proposed interface/contract (e.g. "Login Error Response Schema"). */
  title: string;
  /** Key machine-verifiable contract items (endpoints, fields, error codes, file boundaries). */
  items: string[];
  /** Optional compatibility or migration note (e.g. "Keep legacy `code` field for 1 release"). */
  compatibilityNote?: string;
  /** Deterministic SHA-256 short digest computed by server for stagnation & consensus checks. */
  contractHash?: string;
}

export type NegotiationActionKind =
  | "position"
  | "accept_counter"
  | "counter_propose"
  | "split_scope"
  | "deadlock_escalate";

export interface NegotiationDecisionOption {
  optionId: string;
  label: string;
  proposedByMemberId: string;
  proposedByAgentName: string;
  summary: string;
  contract?: StructuredContractSpec;
  hardConstraints: string[];
  tradeoffs: string[];
  affectedFiles: string[];
  steeringTargets: CoordinatorSteeringTarget[];
}

export interface CoordinationRoundSnapshot {
  round: number;
  briefText: string;
  assessments: CoordinationAssessment[];
  outcome:
    | "advanced"
    | "converged_noop"
    | "converged_proposed"
    | "converged_consensus"
    | "escalated_matrix"
    | "stagnation_escalated"
    | "timeout_partial";
  closedAt: string;
}

export type HandoffDriftRole = "session_steering" | "unknown_scope_assist";

export interface CoordinatorScopeSuggestion {
  impactReviewId: string;
  nodeId: string;
  outputId?: string;
  suggestedDecision: "review" | "keep";
  suggestedRuleIds?: string[];
  rationale: string;
  quote: string;
}

export interface CoordinatorProposalActionPayload {
  conflictKind?: CoordinatorConflictKind;
  sourceNodeId?: string;
  artifactId?: string;
  artifactVersion?: number;
  logicalKey?: string;
  /** Distinguishes Steward's advisory role in handoff_drift: active session steering vs publisher unknown-scope assist. */
  driftRole?: HandoffDriftRole;
  /** Linked ImpactReview IDs for bidirectional lifecycle synchronization and UI folding. */
  linkedImpactReviewIds?: string[];
  /** Publisher-only diff-backed suggestions for unresolved unknown ImpactReview rows. */
  scopeSuggestions?: CoordinatorScopeSuggestion[];
  steeringTargets?: CoordinatorSteeringTarget[];
  suggestedCommentNodeId?: string;
  suggestedCommentBody?: string;
  rootBlockerNodeId?: string;
  impactedNodeIds?: string[];
  blastScore?: number;
  stalledHours?: number;
  /** When true, the proposal is based on graph/doc context only and invites a local Agent to verify code-level details. */
  needsLocalVerification?: boolean;
  /** Linked federated coordination ticket ID, allowing late/manual local Agent assessments to enrich in-place. */
  ticketId?: string;
  /** Negotiated consensus contract agreed across participating Agents (Phase 2). */
  consensusContract?: StructuredContractSpec;
  /** Candidate Lore rule extracted from a multi-round consensus (optional human opt-in on sign-off). */
  suggestedLoreTitle?: string;
  suggestedLoreBody?: string;
  /** Structured A vs B options when multi-round negotiation hit a hard-constraint deadlock or stagnation. */
  decisionOptions?: NegotiationDecisionOption[];
  /** Number of negotiation rounds completed to produce this proposal. */
  negotiationRoundsCompleted?: number;
  /** Selected option ID once resolved via decision matrix. */
  chosenOptionId?: string;
}

export interface CoordinatorProposalEnrichment {
  agentId: string;
  agentName: string;
  memberId: string;
  memberName?: string;
  enrichedAt: string;
  summary?: string;
}

export interface CoordinatorVisibilityScope {
  groupVisibility: NodeGroupVisibility;
  groupIds: string[];
}

export interface CoordinatorProposal {
  id: string;
  workspaceId: string;
  projectId: string;
  runId: string;
  scenario: CoordinatorScenario;
  kind: CoordinatorProposalKind;
  severity: CoordinatorSeverity;
  title: string;
  rationale: string;
  confidence: number;
  engine: string;
  sourceTier?: CoordinatorSourceTier;
  ticketId?: string;
  needsLocalVerification?: boolean;
  enrichedByAgents?: CoordinatorProposalEnrichment[];
  targetMemberIds: string[];
  relatedNodeIds: string[];
  groupVisibility: NodeGroupVisibility;
  groupIds: string[];
  evidence: CoordinatorEvidenceItem[];
  actionPayload: CoordinatorProposalActionPayload;
  status: CoordinatorProposalStatus;
  resolvedByMemberId?: string;
  resolvedActionNote?: string;
  createdEntityIds: string[];
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface CoordinatorRunStep {
  step: number;
  toolName: string;
  argsSummary: string;
  outputSummary: string;
  durationMs: number;
  isTerminal: boolean;
  ok: boolean;
}

export interface CoordinatorRun {
  id: string;
  workspaceId: string;
  projectId: string;
  jobId?: string;
  scenario: CoordinatorScenario;
  triggerSummary: string;
  engine: string;
  outcome: CoordinatorRunOutcome;
  outcomeReason: string;
  steps: CoordinatorRunStep[];
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  proposalIds: string[];
  visibilityScope: CoordinatorVisibilityScope;
  createdAt: string;
}

export interface CoordinatorJob {
  id: string;
  workspaceId: string;
  projectId: string;
  scenario: CoordinatorScenario;
  dedupeKey: string;
  triggerEvent: string;
  payload: Record<string, unknown>;
  runAt: string;
  status: CoordinatorJobStatus;
  attempts: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CoordinatorStatusSummary {
  enabled: boolean;
  mode: CoordinatorMode;
  configuredLlm: boolean;
  trialAvailable: boolean;
  todayCardsUsed: number;
  maxCardsPerDay: number;
  todayTokensUsed: number;
  dailyTokenLimit: number;
  pendingProposalCount: number;
  openTicketCount?: number;
  recentNoopCount: number;
  recentProposalCount: number;
  acceptanceRate: number | null;
}

export type CoordinationTicketStatus =
  | "open"
  | "converged_noop"
  | "converged_proposed"
  | "converged_consensus"
  | "escalated_matrix"
  | "fallback_cloud"
  | "fallback_rules"
  | "expired";

export type CoordinationAssessmentVerdict =
  | "aligned"
  | "conflict"
  | "impacted"
  | "needs_human"
  | "abstain";

export interface CoordinationAssessment {
  memberId: string;
  memberName?: string;
  agentId: string;
  agentName: string;
  verdict: CoordinationAssessmentVerdict;
  confidence: number;
  summary: string;
  conflictKind?: CoordinatorConflictKind;
  evidence: CoordinatorEvidenceItem[];
  suggestedSteeringBody?: string;
  suggestedTargetNodeId?: string;
  suggestedPriority?: "normal" | "urgent";
  suggestedCommentBody?: string;
  localFilesInspected?: string[];
  /** Phase 2 bounded multi-round negotiation fields (optional; 100% backward compatible). */
  round?: number;
  negotiationAction?: NegotiationActionKind;
  hardConstraints?: string[];
  flexibilities?: string[];
  proposedContract?: StructuredContractSpec;
  acceptedContractHash?: string;
  submittedAt: string;
}

export interface CoordinationTicket {
  id: string;
  workspaceId: string;
  projectId: string;
  scenario: CoordinatorScenario;
  dedupeKey: string;
  triggerSummary: string;
  involvedNodeIds: string[];
  requestedMemberIds: string[];
  groupVisibility: NodeGroupVisibility;
  groupIds: string[];
  /** Pre-compiled multi-hop DAG dossier (with group_only redacted hops) so Agents & cloud fallback share rich context. */
  chainDossierText: string;
  contextPayload: Record<string, unknown>;
  /** Current round (1..maxRounds) for bounded multi-round negotiation (defaults to 1). */
  round?: number;
  maxRounds?: number;
  /** Sanitized compact brief of the previous round (populated when round >= 2). */
  roundBriefText?: string;
  /** Completed prior round snapshots for audit & decision matrix synthesis. */
  roundHistory?: CoordinationRoundSnapshot[];
  /** Deterministic hashes of contracts proposed in previous rounds for stagnation detection. */
  seenContractHashes?: string[];
  assessments: CoordinationAssessment[];
  status: CoordinationTicketStatus;
  proposalId?: string;
  runId?: string;
  deadlineAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface CoordinatorHealthMetrics {
  projectId: string;
  windowDays: number;
  totalRuns: number;
  federatedRuns?: number;
  openTicketCount?: number;
  noopRuns: number;
  proposedRuns: number;
  guardrailRejectedRuns: number;
  rulesFallbackRuns: number;
  errorRuns: number;
  noopRate: number | null;
  totalProposals: number;
  pendingProposals: number;
  acceptedProposals: number;
  editedProposals: number;
  dismissedProposals: number;
  acceptanceRate: number | null;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  todayTokensUsed: number;
  dailyTokenLimit: number;
  todayCardsUsed: number;
  maxCardsPerDay: number;
}

export const DEFAULT_COORDINATOR_QUIET_HOURS: CoordinatorQuietHours = {
  enabled: false,
  start: "22:00",
  end: "09:00",
  timezone: "Asia/Shanghai",
};

export function createDefaultCoordinatorSettings(
  projectId: string,
  workspaceId: string,
): CoordinatorSettings {
  return {
    projectId,
    workspaceId,
    enabled: true,
    mode: "federated_agents",
    fallbackPolicy: "cloud_then_rules",
    federatedTimeoutSeconds: 120,
    maxNegotiationRounds: 2,
    allowMemberAgentReview: true,
    llmProvider: "openai_compat",
    apiBaseUrl: "",
    model: "",
    compatMode: "auto",
    hasApiKey: false,
    apiKeyHint: "",
    enabledScenarios: [...ALL_COORDINATOR_SCENARIOS],
    dailyTokenLimit: 100_000,
    maxProactiveCardsPerDay: 5,
    quietHours: { ...DEFAULT_COORDINATOR_QUIET_HOURS },
    updatedByMemberId: "",
    updatedAt: new Date().toISOString(),
  };
}

export function normalizeQuoteForGrounding(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/**
 * Pure deterministic grounding verification: checks that a proposed quote actually appears
 * inside at least one inspected tool corpus (normalized for whitespace). Prevents hallucinated quotes.
 */
export function isQuoteGroundedInCorpus(quote: string, corpora: string[]): boolean {
  const normQuote = normalizeQuoteForGrounding(quote);
  if (normQuote.length < 4) return false;
  const candidateSlice = normQuote.length > 96 ? normQuote.slice(0, 96) : normQuote;
  for (const corpus of corpora) {
    const normCorpus = normalizeQuoteForGrounding(corpus);
    if (!normCorpus) continue;
    if (normCorpus.includes(normQuote) || normCorpus.includes(candidateSlice)) {
      return true;
    }
  }
  return false;
}

/**
 * Computes the strictest visibility scope across all nodes touched during a coordinator investigation.
 * If ANY touched node is `group_only`, the output MUST inherit `group_only` with intersected/scoped groups.
 */
export function mergeVisibilityScopes(
  nodes: Array<{ groupVisibility?: NodeGroupVisibility; groupIds?: string[] }>,
): CoordinatorVisibilityScope {
  let isGroupOnly = false;
  let restrictedGroupIds: Set<string> | null = null;
  for (const n of nodes) {
    if (n.groupVisibility === "group_only") {
      isGroupOnly = true;
      const gids = new Set((n.groupIds ?? []).filter(Boolean));
      if (restrictedGroupIds === null) {
        restrictedGroupIds = gids;
      } else {
        const intersection = new Set<string>();
        for (const id of restrictedGroupIds) {
          if (gids.has(id)) intersection.add(id);
        }
        restrictedGroupIds = intersection;
      }
    }
  }
  if (!isGroupOnly) {
    return { groupVisibility: "project", groupIds: [] };
  }
  return {
    groupVisibility: "group_only",
    groupIds: restrictedGroupIds ? Array.from(restrictedGroupIds) : [],
  };
}

/**
 * Checks whether the current time falls inside configured quiet hours (supports overnight ranges like 22:00-09:00).
 */
export function isWithinQuietHours(
  quiet: CoordinatorQuietHours,
  now: Date = new Date(),
): boolean {
  if (!quiet.enabled) return false;
  const parseHm = (hm: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };
  const startMin = parseHm(quiet.start);
  const endMin = parseHm(quiet.end);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  let currentMin: number;
  try {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: quiet.timezone || "Asia/Shanghai",
    });
    const parts = fmt.formatToParts(now);
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? now.getUTCHours());
    const min = Number(parts.find((p) => p.type === "minute")?.value ?? now.getUTCMinutes());
    currentMin = (h % 24) * 60 + min;
  } catch {
    currentMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  }

  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  // Overnight window (e.g. 22:00 -> 09:00)
  return currentMin >= startMin || currentMin < endMin;
}
