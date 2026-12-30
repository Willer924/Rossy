/** Single canonical logicalKey normalizer shared by DeliveryService, HandoffService, and Steward. */
export function normalizeArtifactLogicalKey(raw?: string, fallback?: string): string {
  const base = (raw?.trim() || fallback?.trim() || "deliverable")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .slice(0, 80);
  return base || "deliverable";
}

/** Optional on older records. Permissions here describe the Rossy token only. */
export type DispatchPurpose = "collaboration" | "analysis" | "private_draft";
export interface DispatchGrant {
  agentId?: string;
  purpose: DispatchPurpose;
}
export type DispatchAgent = {
  id: string;
  ownerMemberId: string;
  scopes: readonly string[];
  allowedProjectIds: readonly string[];
  revokedAt?: string;
};
export function canReceiveGrant(agent: DispatchAgent, memberId: string, projectId: string, purpose: DispatchPurpose) {
  if (agent.ownerMemberId !== memberId || agent.revokedAt ||
    (agent.allowedProjectIds.length && !agent.allowedProjectIds.includes(projectId))) return false;
  if (!agent.scopes.length) return purpose === "collaboration"; // Legacy tokens have default write scopes.
  if (!agent.scopes.includes("read")) return false;
  if (purpose === "analysis") return agent.scopes.every(s => s === "read");
  if (purpose === "private_draft") return agent.scopes.includes("owner_private") &&
    agent.scopes.every(s => s === "read" || s === "owner_private");
  return purpose === "collaboration";
}

export interface DeliveryReference {
  projectId: string;
  nodeId: string;
  outputId: string;
  sourceNodeId: string;
  artifactId: string;
  ruleIds: string[];
  confirmedBy: string;
  confirmedAt: string;
}
export interface DeliveryRule {
  id: string;
  label: string;
}
export type ImpactReason = "rule" | "unknown" | "unchanged" | "confirmed";
export interface ImpactRow {
  nodeId: string;
  title: string;
  memberIds: string[];
  outputId?: string;
  citedVersion?: number;
  ruleIds: string[];
  reason: ImpactReason;
  decision: "review" | "unknown" | "keep";
}
export interface ImpactPreview {
  baseId: string;
  version: number;
  rows: ImpactRow[];
  revision: string;
}
export interface ImpactSelection {
  baseId: string;
  changedRuleIds: string[];
  formattingOnly?: boolean;
}
export interface ImpactPublication extends ImpactSelection {
  revision: string;
  overrides?: { nodeId: string; outputId?: string; decision: "review" | "keep"; note: string }[];
}
export interface ImpactReview {
  id: string;
  projectId: string;
  nodeId: string;
  sourceNodeId: string;
  artifactId: string;
  previousId: string;
  outputId?: string;
  changedRuleIds: string[];
  reason: ImpactReason;
  decision: "review" | "unknown" | "keep";
  note?: string;
  createdBy: string;
  createdAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
  resolution?: "adopted" | "unaffected" | "superseded";
  resultId?: string;
}

export interface SessionContinuation {
  sessionId: string;
  nodeId: string;
  memberId: string;
  revision: string;
  note: string;
  lastConfirmed: string;
  releasedAt?: string;
  receivedAt?: string;
  externalResult: "unknown" | "verified" | "none";
  targetAgentId?: string;
  status: "saved" | "manual" | "delegated";
  savedAt: string;
  directiveId?: string;
}

export interface ContinuationView {
  revision: string;
  versions: { id: string; title: string; version: number }[];
  record?: SessionContinuation;
}

export interface EvidenceMark {
  x: number;
  y: number;
  width: number;
  height: number;
  note: string;
}
export interface ItemEvidence {
  target: string;
  imageId?: string;
  marks?: EvidenceMark[];
  ruleIds?: string[];
  sourceArtifactId?: string;
}
export interface PriorCheck {
  briefId: string;
  version: number;
  itemId: string;
  status: "pending" | "passed" | "failed" | "na";
  carried: boolean;
}
