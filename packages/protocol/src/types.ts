import type { DeliveryRule, DispatchGrant, ItemEvidence, PriorCheck } from "./delivery.ts";
export type ProjectTrack = "engineering" | "general";

export type PriorityLevel = "P0" | "P1" | "P2" | "P3";

export type WorkspaceRole = "admin" | "member";

export type GroupColor =
  | "terracotta"
  | "sage"
  | "ochre"
  | "slate"
  | "plum"
  | "stone";

export type NodeGroupVisibility = "project" | "group_only";

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  description: string;
  /** Optional workspace-wide autonomy ceiling (e.g. cap members at L2_SEMI_AUTO in strict orgs). */
  autonomyCap?: AutonomyLevel;
  createdAt: string;
}

export interface UserSessionInfo {
  id: string;
  deviceLabel: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface ProjectCollabPolicy {
  /** Default TTL (minutes) when reserving file/glob leases without an explicit ttlMinutes (1..240). */
  defaultLeaseTtlMinutes: number;
  /** Default exclusive flag when reserving file/glob leases without an explicit exclusive flag. */
  defaultLeaseExclusive: boolean;
  /** High-risk or sensitive file/glob patterns that trigger heightened advisories on reserve/plan. */
  protectedGlobs: string[];
  /** Minutes of heartbeat inactivity before an active AgentSession is derived as stale (3..60). */
  sessionStaleMinutes: number;
  /** Advisory toggle encouraging P0/P1 nodes to submit a Plan before broad multi-file edits. */
  requirePlanReviewForHighPriority: boolean;
  /** Whether handoff deliverables expect downstream human acknowledgment by default. */
  defaultHandoffRequireAck: boolean;
  /** Default visibility when creating new nodes inside this project. */
  defaultNodeVisibility: NodeGroupVisibility;
  /** Default max Team Lore entries injected per MCP/Hook context window (2..20). */
  loreMaxInjected: number;
  /** Max upstream/downstream hops compiled into the 0-token Task Chain Dossier (1..4). */
  dossierMaxHops: number;
  /** Max nodes compiled into a single Task Chain Dossier (4..18). */
  dossierMaxNodes: number;
  /** Max character budget for a single Task Chain Dossier (800..4200). */
  dossierMaxChars: number;
}

export const DEFAULT_PROJECT_COLLAB_POLICY: ProjectCollabPolicy = {
  defaultLeaseTtlMinutes: 30,
  defaultLeaseExclusive: true,
  protectedGlobs: [],
  sessionStaleMinutes: 10,
  requirePlanReviewForHighPriority: false,
  defaultHandoffRequireAck: true,
  defaultNodeVisibility: "project",
  loreMaxInjected: 8,
  dossierMaxHops: 3,
  dossierMaxNodes: 12,
  dossierMaxChars: 2800,
};

export function normalizeProjectCollabPolicy(
  raw?: Partial<ProjectCollabPolicy> | null,
): ProjectCollabPolicy {
  const src = raw ?? {};
  const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  const protectedGlobs = Array.isArray(src.protectedGlobs)
    ? Array.from(
        new Set(
          src.protectedGlobs
            .map((g) => String(g ?? "").trim())
            .filter((g) => g.length > 0 && g.length <= 200),
        ),
      ).slice(0, 40)
    : [];
  return {
    defaultLeaseTtlMinutes: clampInt(
      src.defaultLeaseTtlMinutes,
      1,
      240,
      DEFAULT_PROJECT_COLLAB_POLICY.defaultLeaseTtlMinutes,
    ),
    defaultLeaseExclusive:
      typeof src.defaultLeaseExclusive === "boolean"
        ? src.defaultLeaseExclusive
        : DEFAULT_PROJECT_COLLAB_POLICY.defaultLeaseExclusive,
    protectedGlobs,
    sessionStaleMinutes: clampInt(
      src.sessionStaleMinutes,
      3,
      60,
      DEFAULT_PROJECT_COLLAB_POLICY.sessionStaleMinutes,
    ),
    requirePlanReviewForHighPriority: Boolean(src.requirePlanReviewForHighPriority),
    defaultHandoffRequireAck:
      typeof src.defaultHandoffRequireAck === "boolean"
        ? src.defaultHandoffRequireAck
        : DEFAULT_PROJECT_COLLAB_POLICY.defaultHandoffRequireAck,
    defaultNodeVisibility:
      src.defaultNodeVisibility === "group_only" ? "group_only" : "project",
    loreMaxInjected: clampInt(
      src.loreMaxInjected,
      2,
      20,
      DEFAULT_PROJECT_COLLAB_POLICY.loreMaxInjected,
    ),
    dossierMaxHops: clampInt(
      src.dossierMaxHops,
      1,
      4,
      DEFAULT_PROJECT_COLLAB_POLICY.dossierMaxHops,
    ),
    dossierMaxNodes: clampInt(
      src.dossierMaxNodes,
      4,
      18,
      DEFAULT_PROJECT_COLLAB_POLICY.dossierMaxNodes,
    ),
    dossierMaxChars: clampInt(
      src.dossierMaxChars,
      800,
      4200,
      DEFAULT_PROJECT_COLLAB_POLICY.dossierMaxChars,
    ),
  };
}

export interface ProjectGroup {
  id: string;
  projectId: string;
  name: string;
  description: string;
  color: GroupColor;
  /** Flat peer membership — deliberately no group leader role. */
  memberIds: string[];
  createdByMemberId: string;
  archivedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceInvite {
  code: string;
  workspaceId: string;
  role: WorkspaceRole;
  projectIds: string[];
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  createdByMemberId: string;
  revokedAt?: string;
  createdAt: string;
}

export type AutonomyLevel =
  | "L1_STRICT_DRAFT"
  | "L2_SEMI_AUTO"
  | "L3_AUTONOMOUS";

export type AgentKind =
  | "codex"
  | "claude_code"
  | "cursor"
  | "antigravity"
  | "workbuddy"
  | "openclaw"
  | "langgraph"
  | "custom";

export type AgentTransport =
  | "mcp_stdio"
  | "mcp_http"
  | "webhook"
  | "cli";

export type AgentPresence = "online" | "idle" | "offline";

export type AgentScope =
  | "read"
  | "triage"
  | "write_progress"
  | "write_collab"
  | "write_graph"
  | "owner_private";

export const DEFAULT_AGENT_SCOPES: AgentScope[] = [
  "read",
  "triage",
  "write_progress",
  "write_collab",
  "write_graph",
  "owner_private",
];

export const ALL_AGENT_SCOPES: AgentScope[] = [...DEFAULT_AGENT_SCOPES];

export type InferredNodeStatus =
  | "blocked"
  | "needs_clarification"
  | "pending_owner_confirm"
  | "completed"
  | "active"
  | "unassigned"
  | "idle";

export type RiskFlag =
  | "external_commitment"
  | "budget_or_spend"
  | "irreversible_action"
  | "policy_or_legal"
  | "cross_team_escalation"
  | "production_deploy";

export type ArtifactProvider =
  | "feishu"
  | "notion"
  | "gdocs"
  | "figma"
  | "yuque"
  | "local"
  | "web";

export type ArtifactRole = "handoff" | "reference" | "working_draft";

export type ArtifactStatus = "draft" | "delivered" | "superseded";

export interface ArtifactAckRecord {
  version: number;
  acknowledgedAt: string;
}

export interface ArtifactAgentReadRecord {
  version: number;
  agentId: string;
  agentName: string;
  readAt: string;
}

export type AgentDispatchTargetKind = "artifact" | "request";

export type AgentDispatchStatus =
  | "awaiting_consent"
  | "approved_for_agent"
  | "consumed_by_agent"
  | "dismissed";

export interface AgentDispatchItem {
  grant?: DispatchGrant;
  releasedAt?: string;
  id: string;
  projectId: string;
  targetKind: AgentDispatchTargetKind;
  /** Target node the recipient owns / works on. */
  nodeId: string;
  /** Source node holding the artifact (or the request's node). */
  sourceNodeId: string;
  artifactId?: string;
  artifactVersion?: number;
  requestId?: string;
  recipientMemberId: string;
  senderMemberId: string;
  senderAgentId?: string;
  title: string;
  summary: string;
  status: AgentDispatchStatus;
  approvedAt?: string;
  consumedAt?: string;
  consumedByAgentId?: string;
  consumedByAgentName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ArtifactRef {
  rules?: DeliveryRule[];
  impactScoped?: boolean;
  id: string;
  kind: "git_pr" | "git_commit" | "doc" | "sheet" | "slide" | "design" | "file" | "url";
  title: string;
  uri: string;
  mimeType?: string;
  sizeBytes?: number;
  provider?: ArtifactProvider;
  role?: ArtifactRole;
  status?: ArtifactStatus;
  /** Stable key grouping multiple revisions (v1 -> v2 -> v3) of the same deliverable. */
  logicalKey?: string;
  version?: number;
  /** Concise executive summary / key changes for human & downstream Agent handoff. */
  summary?: string;
  /** Structured contract highlights (endpoints, payload fields, error codes, exported types) for downstream & on-call coordination. */
  contractHighlights?: string[];
  /** Optional explicit handoff target members (defaults to downstream node owners when omitted). */
  handoffToMemberIds?: string[];
  /** Per-member acknowledgment log for this artifact version. */
  acknowledgedBy?: Record<string, ArtifactAckRecord>;
  /** Per-member latest Agent read receipt (set when Hook or MCP reads this artifact). */
  agentReadBy?: Record<string, ArtifactAgentReadRecord>;
  /** Latest receipt per agent and member for this exact revision. */
  agentReads?: Record<string, ArtifactAgentReadRecord[]>;
  uploadedByMemberId?: string;
  uploadedByAgentId?: string;
  /** Original external cloud doc URL (e.g. Feishu Docx / Wiki) when synced as a readable Markdown snapshot. */
  sourceUrl?: string;
  /** External platform document token (e.g. Feishu docx token) for incremental re-sync. */
  externalDocToken?: string;
  /** External platform document revision identifier recorded during last sync. */
  externalRevision?: string;
  /** ISO timestamp when this cloud doc snapshot was last synced from source. */
  lastSyncedAt?: string;
  /** Optional inline UTF-8 preview snippet for text/markdown/csv deliverables. */
  previewText?: string;
  updatedAt: string;
}

export interface Project {
  id: string;
  workspaceId?: string;
  name: string;
  description: string;
  defaultTrack: ProjectTrack;
  maxAutoHops: number;
  repoUrls: string[];
  /** Supports multiple project admins; workspace admins also hold fallback control. */
  adminMemberIds?: string[];
  /** When non-empty, restricts project access to these members (+ workspace admins). */
  memberIds?: string[];
  /** Structural graph version, incremented automatically by store on topology changes. */
  graphVersion?: number;
  /** Whether human-approved cross-member blocking requests auto-link or materialize upstream nodes (default true). */
  autoGraphFromBlockingRequest?: boolean;
  /** Soft-archived (hidden from active project picker; restorable or permanently deletable in Settings). */
  archivedAt?: string;
  /** Project-scoped collaboration & guardrail policy (leases, protected globs, dossier bounds, lore cap). */
  collabPolicy?: ProjectCollabPolicy;
  createdAt: string;
}

export interface ManualStatusOverride {
  status: InferredNodeStatus;
  reason: string;
  overriddenByMemberId: string;
  overriddenAt: string;
}

export interface WorkNode {
  id: string;
  projectId: string;
  title: string;
  description: string;
  track: ProjectTrack;
  priority?: PriorityLevel;
  parentId?: string;
  /** Additional shared parent node IDs (Single Canonical Entity + Multi-Parent DAG). */
  linkedParentIds?: string[];
  /** Explicit user toggle to always display this sub-node as a canvas satellite node. */
  promotedToCanvas?: boolean;
  /** Source thread item / event IDs justifying agent-created sub-nodes (anti-hallucination grounding). */
  groundedInEventIds?: string[];
  dependsOn: string[];
  /** Soft non-blocking related node IDs (visual hint only, NEVER affects derived blocked status). */
  relatedTo?: string[];
  /** Explicit primary accountable owner (never inferred from ownerMemberIds[0] for multi-owner legacy nodes). */
  primaryOwnerMemberId?: string;
  ownerMemberIds: string[];
  /** Suggested owners awaiting individual claim; moved into ownerMemberIds once claimed. */
  pendingOwnerMemberIds?: string[];
  /** Optional origin request ID when materialized by Scheme B (blocking request rule). */
  originRequestId?: string;
  /** Optional changeset ID that created this node (for revert conflict inspection & metrics). */
  createdByChangeSetId?: string;
  /** Collaborative peer groups this node belongs to (Group belongs to Node, not stamped onto all cards of a person). */
  groupIds?: string[];
  /** Optional light visibility restriction: project-wide (default) or only group peers + admins. */
  groupVisibility?: NodeGroupVisibility;
  autonomyOverride?: AutonomyLevel;
  artifactRefs: ArtifactRef[];
  manualStatusOverride?: ManualStatusOverride;
  /** Optional external issue/doc link so Rossy can sync cleanly with Linear/GitHub/Feishu. */
  externalRef?: {
    provider: "linear" | "github" | "feishu" | "custom";
    id: string;
    url?: string;
  };
  threadVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResponsibilityManifest {
  roles: string[];
  keywords: string[];
  ownedPaths: string[];
  summary: string;
}

export interface Member {
  id: string;
  workspaceId?: string;
  displayName: string;
  email?: string;
  workspaceRole?: WorkspaceRole;
  githubLogin?: string;
  manifest: ResponsibilityManifest;
  defaultAutonomy: AutonomyLevel;
  createdAt?: string;
}

export interface AuthenticatedUser {
  member: Member;
  workspace: Workspace;
  authMode: "strict" | "demo";
  sessionId: string;
}

export const CURRENT_ROSSY_PLUGIN_VERSION = "0.7.0";

function parseSemverParts(version: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isRossyPluginOutdated(
  reportedVersion?: string | null,
  minVersion = CURRENT_ROSSY_PLUGIN_VERSION,
): boolean {
  const raw = (reportedVersion ?? "").trim();
  if (!raw) return false;
  if (raw.toLowerCase() === "legacy") return true;
  const cur = parseSemverParts(raw);
  const req = parseSemverParts(minVersion);
  if (!cur || !req) return false;
  for (let i = 0; i < 3; i += 1) {
    if (cur[i]! < req[i]!) return true;
    if (cur[i]! > req[i]!) return false;
  }
  return false;
}

export interface AgentIdentity {
  id: string;
  name: string;
  ownerMemberId: string;
  kind: AgentKind;
  transport: AgentTransport;
  autonomyCap: AutonomyLevel;
  presence: AgentPresence;
  scopes?: AgentScope[];
  /** When non-empty, restricts this agent's token exclusively to listed project IDs. */
  allowedProjectIds?: string[];
  /** When set, all MCP/API calls using this agent's token are immediately rejected (401). */
  revokedAt?: string;
  tokenIssuedAt?: string;
  webhookUrl?: string;
  /** Whether this Agent participates in federated cross-member coordination tickets (default true). */
  federatedReviewEnabled?: boolean;
  lastHeartbeatAt?: string;
  /** Last reported local plugin bundle version (e.g. "0.6.0", or "legacy" for pre-0.6.0 local plugins). */
  pluginVersion?: string;
}

export type McpAuditStatus =
  | "ok"
  | "denied_revoked"
  | "denied_scope"
  | "denied_project"
  | "error";

export interface McpAuditLogEntry {
  id: string;
  agentId: string;
  agentName: string;
  memberId: string;
  method: "tools/call" | "resources/read" | "prompts/get";
  target: string;
  projectId?: string;
  nodeId?: string;
  status: McpAuditStatus;
  summary: string;
  durationMs: number;
  createdAt: string;
}

export type ThreadVisibility = "public" | "owner_private";

export type ThreadItemKind =
  | "comment"
  | "request"
  | "reply"
  | "elicitation"
  | "elicitation_answer"
  | "claim"
  | "progress_signal"
  | "status_override";

export type RequestIntent = "ask" | "handoff" | "accept" | "deliver";

export type HandoffTransferMode = "replace_primary" | "add_co_owner";

export type HandoffDecision = "pending" | "accepted" | "declined" | "cancelled";

export interface RequestPayload {
  requiresBusinessAcceptance?: boolean;
  /** Collaboration intent: 'ask' never mutates node owners; 'handoff' requires explicit recipient acceptance. */
  intent?: RequestIntent;
  handoffMode?: HandoffTransferMode;
  /** Identifies independent co-owner invitations sent together by the same author. */
  handoffBatchId?: string;
  retainPreviousOwner?: boolean;
  handoffDecision?: HandoffDecision;
  handoffDecidedBy?: string;
  handoffDecidedAt?: string;
  handoffDeclineReason?: string;
  baseOwnerFingerprint?: string;
  requestId: string;
  targetMemberIds: string[];
  priority?: PriorityLevel;
  blocking: boolean;
  acceptanceCriteria: string[];
  status: "open" | "triaging" | "assigned" | "resolved";
  primaryParentRequestId?: string;
  linkedParentRequestIds?: string[];
  groundedInEventIds?: string[];
}

export interface ReplyPayload {
  inReplyToRequestId?: string;
  completionPercent?: number;
  marksNodeComplete?: boolean;
  evidence: string[];
  artifactRefs?: ArtifactRef[];
}

export interface ProgressSignalPayload {
  completionPercent: number;
  summary: string;
  blockingIssue?: string;
}

export interface ClaimPayload {
  requestId: string;
  claimedByMemberId: string;
  scope?: string;
}

export interface ThreadItem {
  id: string;
  nodeId: string;
  kind: ThreadItemKind;
  visibility: ThreadVisibility;
  authorMemberId: string;
  authorAgentId?: string;
  approvedByOwner: boolean;
  body: string;
  chainDepth: number;
  idempotencyKey: string;
  request?: RequestPayload;
  reply?: ReplyPayload;
  progress?: ProgressSignalPayload;
  claim?: ClaimPayload;
  createdAt: string;
}

export type OwnershipVerdict = "mine" | "not_mine" | "unsure" | "partial";

export interface OwnershipVote {
  requestId: string;
  agentId: string;
  ownerMemberId: string;
  verdict: OwnershipVerdict;
  confidence: number;
  suggestedScope?: string;
  reason: string;
  submittedAt: string;
}

export interface ElicitationCandidate {
  memberId: string;
  agentId?: string;
  verdict: OwnershipVerdict;
  confidence: number;
  suggestedScope?: string;
  reason: string;
}

export interface OfflineMemberHint {
  memberId: string;
  matchedTerms: string[];
  reason: string;
}

export interface UnifiedElicitation {
  id: string;
  requestId: string;
  nodeId: string;
  mode: "confirm_split" | "resolve_ambiguity" | "unclaimed_request";
  question: string;
  candidates: ElicitationCandidate[];
  offlineHints: OfflineMemberHint[];
  status: "open" | "resolved";
  resolvedByMemberId?: string;
  createdAt: string;
}

export interface ProposedDownstreamRequest {
  title: string;
  body: string;
  targetMemberIds: string[];
  track?: ProjectTrack;
  intent?: RequestIntent;
  handoffMode?: HandoffTransferMode;
  retainPreviousOwner?: boolean;
  blocking: boolean;
  acceptanceCriteria: string[];
}

export interface PrivateDraft {
  id: string;
  nodeId: string;
  requestId?: string;
  ownerMemberId: string;
  agentId: string;
  actionType: "reply" | "request" | "reply_and_request";
  completionPercent?: number;
  confidence: number;
  evidence: string[];
  questionsForOwner: string[];
  proposedReplyBody?: string;
  marksNodeComplete?: boolean;
  proposedRequests: ProposedDownstreamRequest[];
  riskFlags: RiskFlag[];
  baseThreadVersion: number;
  chainDepth: number;
  status: "pending_owner" | "approved" | "edited_and_sent" | "dismissed" | "stale";
  createdAt: string;
}

export interface GitHubPrInfo {
  repo: string;
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  ciStatus: "passing" | "failing" | "pending" | "unknown";
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  failingChecks?: string[];
  updatedAt?: string;
}

export interface WorktreeSnapshot {
  agentId: string;
  ownerMemberId: string;
  nodeId: string;
  repoName: string;
  branch: string;
  worktreePath: string;
  changedFiles: string[];
  latestCommit?: string;
  testStatus: "unknown" | "passing" | "failing";
  githubPr?: GitHubPrInfo;
  updatedAt: string;
}

export interface FileConflictAdvisory {
  repoName: string;
  filePath: string;
  participants: Array<{
    memberId: string;
    agentId: string;
    nodeId: string;
    branch: string;
  }>;
  severity: "warning" | "high";
}

export type AgentExecutionStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type AgentExecutionMode = "engineering_worktree" | "general_task";

export interface AgentExecutionRun {
  id: string;
  projectId: string;
  nodeId: string;
  memberId: string;
  agentId?: string;
  agentKind: AgentKind;
  mode: AgentExecutionMode;
  status: AgentExecutionStatus;
  prompt: string;
  repoPath?: string;
  branch?: string;
  worktreePath?: string;
  runnerCli?: string;
  logTail: string;
  summary?: string;
  error?: string;
  prUrl?: string;
  artifactId?: string;
  startedAt: string;
  finishedAt?: string;
  updatedAt: string;
}

export type RossyWebhookEventType =
  | "request.created"
  | "artifact.handoff_delivered"
  | "agent_dispatch.updated"
  | "elicitation.opened"
  | "elicitation.resolved"
  | "draft.created"
  | "draft.approved"
  | "reply.published"
  | "worktree.conflict_detected"
  | "github.pr_synced"
  | "run.started"
  | "run.finished"
  | "graph_changeset.created"
  | "graph_changeset.applied";

export type GraphEdgeKind = "blocks" | "related";

export type EdgeOriginType = "manual" | "changeset" | "request_rule";

export interface EdgeOriginRecord {
  id?: string;
  projectId: string;
  /** Downstream node ID (holds dependsOn / relatedTo). */
  nodeId: string;
  /** Upstream / related target node ID. */
  depNodeId: string;
  kind: GraphEdgeKind;
  originType: EdgeOriginType;
  changeSetId?: string;
  originRequestId?: string;
  createdByMemberId: string;
  createdAt: string;
}

export type GraphOp =
  | {
      op: "add_node";
      tempId: string;
      title: string;
      description?: string;
      track: ProjectTrack;
      priority?: PriorityLevel;
      parentRef?: string;
      suggestedOwnerMemberIds?: string[];
      groupIds?: string[];
      reuseExistingNodeId?: string;
      rationale?: string;
      quote?: string;
    }
  | {
      op: "add_edge";
      /** Upstream predecessor ref (existing nodeId or same-changeset tempId). */
      fromRef: string;
      /** Downstream dependent ref (toRef.dependsOn includes fromRef). */
      toRef: string;
      kind: GraphEdgeKind;
      reason: string;
      quote?: string;
    }
  | {
      op: "link_parent";
      childRef: string;
      parentRef: string;
      reason?: string;
    }
  | {
      op: "remove_edge";
      fromNodeId: string;
      toNodeId: string;
      kind: GraphEdgeKind;
      reason: string;
    };

export interface GraphOpOverride {
  title?: string;
  description?: string;
  track?: ProjectTrack;
  priority?: PriorityLevel;
  reuseExistingNodeId?: string | null;
  suggestedOwnerMemberIds?: string[];
  /** Strictly one-way downgrade only: blocks -> related. */
  kind?: "related";
}

export type GraphChangeSetSource =
  | "agent_proposal"
  | "request_rule"
  | "doc_plan_agent"
  | "doc_plan_local";

export type GraphChangeSetStatus =
  | "pending"
  | "partially_applied"
  | "applied"
  | "rejected"
  | "stale"
  | "reverted";

export type GraphOpState =
  | "pending"
  | "awaiting_others"
  | "applied"
  | "rejected"
  | "invalid"
  | "reverted";

export interface GraphOpValidationIssue {
  opIndex: number;
  severity: "error" | "warn";
  code:
    | "duplicate_node"
    | "cycle_detected"
    | "missing_ref"
    | "depth_exceeded"
    | "fanout_exceeded"
    | "missing_grounding"
    | "self_edge"
    | "edge_exists"
    | "downgraded_to_related"
    | "new_since_proposal";
  message: string;
  suggestedExistingNodeId?: string;
  suggestedExistingTitle?: string;
}

export interface GraphOpApproval {
  opIndex: number;
  /** Every group must be satisfied; any member in a group (or project/workspace admin) satisfies that group. */
  requiredApproverGroups: string[][];
  satisfiedGroupIndexes: number[];
}

export interface GraphChangeSetUndoRecord {
  createdNodeIds: string[];
  addedBlocksEdges: Array<{ nodeId: string; depNodeId: string }>;
  addedRelatedEdges: Array<{ nodeId: string; relatedNodeId: string }>;
  removedBlocksEdges: Array<{ nodeId: string; depNodeId: string }>;
  removedRelatedEdges: Array<{ nodeId: string; relatedNodeId: string }>;
  addedParentLinks: Array<{ childId: string; parentId: string; wasPrimary: boolean }>;
  removedEdgeOrigins: EdgeOriginRecord[];
}

export interface GraphApplyBatch {
  batchId: string;
  actorMemberId: string;
  opIndexes: number[];
  editedOpIndexes: number[];
  idMap: Record<string, string>;
  undoRecord: GraphChangeSetUndoRecord;
  appliedAt: string;
  revertedAt?: string;
  revertedByMemberId?: string;
}

export interface GraphChangeSet {
  id: string;
  projectId: string;
  source: GraphChangeSetSource;
  summary: string;
  proposedByMemberId: string;
  proposedByAgentId?: string;
  originRequestId?: string;
  idempotencyKey?: string;
  ops: GraphOp[];
  perOpConfidence: number[];
  opStates: GraphOpState[];
  approvals: GraphOpApproval[];
  groundedInEventIds: string[];
  groundedInArtifactIds: string[];
  reviewerMemberIds: string[];
  validationIssues: GraphOpValidationIssue[];
  status: GraphChangeSetStatus;
  baseGraphVersion: number;
  batches: GraphApplyBatch[];
  createdAt: string;
  updatedAt: string;
}

export type GraphMetricEventType =
  | "proposed"
  | "applied"
  | "partially_applied"
  | "rejected"
  | "reverted"
  | "request_rule_auto_applied"
  | "request_rule_downgraded"
  | "edge_flagged_wrong"
  | "pending_owner_claimed"
  | "pending_owner_declined"
  | "stale";

export interface GraphMetricEvent {
  id: string;
  projectId: string;
  changeSetId?: string;
  source?: string;
  event: GraphMetricEventType;
  opCount: number;
  editedOpCount: number;
  actorMemberId?: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface GraphMetricsSummary {
  days: number;
  bySource: Record<
    string,
    {
      proposedOps: number;
      appliedOps: number;
      appliedUnedited: number;
      rejectedOps: number;
      revertedOps: number;
      autoApplied?: number;
      downgraded?: number;
      flaggedWrong?: number;
    }
  >;
  autoShareOfNewNodes: number;
  autoShareOfNewEdges: number;
  autoCreatedNodesPerWeek: number;
  crossTrackEdges: { blocks: number; related: number };
  pendingOwner: {
    claimed: number;
    declined: number;
    medianHoursToClaim: number | null;
  };
  recentFlaggedWrong: Array<{
    id: string;
    nodeId?: string;
    depNodeId?: string;
    originType?: string;
    reason?: string;
    actorMemberId?: string;
    createdAt: string;
  }>;
}

export type ChatBotPlatform = "feishu" | "dingtalk" | "wecom" | "slack";

export type ChatBotEventType =
  | "request.created"
  | "artifact.handoff_delivered"
  | "graph_changeset.proposed"
  | "coordinator.proposal_created"
  | "file_lease.conflict"
  | "agent_session.plan_proposed"
  | "steering.urgent";

export interface ProjectChatBotChannel {
  id: string;
  projectId: string;
  platform: ChatBotPlatform;
  name: string;
  /** Visible to project/workspace admins; omitted or masked for non-admins. */
  webhookUrl: string;
  hasSecret: boolean;
  events: ChatBotEventType[];
  enabled: boolean;
  lastStatus?: string;
  lastError?: string;
  lastDeliveredAt?: string;
  createdByMemberId: string;
  createdAt: string;
  updatedAt: string;
}

export interface SimulateHandoffResult {
  upstreamNodeId: string;
  downstreamNodeId: string;
  artifactId: string;
  dispatchId?: string;
  changeSetId?: string;
  demoMemberId: string;
}

export interface RossyWebhookEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  type: RossyWebhookEventType;
  projectId: string;
  nodeId: string;
  occurredAt: string;
  payload: TPayload;
}

// ---- Advisory File & Glob Leases (Pre-edit Collision Prevention) ----

export interface FileLease {
  id: string;
  workspaceId: string;
  projectId: string;
  nodeId: string;
  holderMemberId: string;
  holderAgentId?: string;
  patterns: string[];
  reason: string;
  exclusive: boolean;
  createdAt: string;
  expiresAt: string;
  releasedAt?: string;
}

export interface FileLeaseConflict {
  requestedPattern: string;
  existingLeaseId: string;
  existingPattern: string;
  holderMemberId: string;
  holderAgentId?: string;
  nodeId: string;
  reason: string;
  expiresAt: string;
}

// ---- Project Team Lore / Auditable Decision Memory ----

export type ProjectLoreCategory = "architecture" | "convention" | "decision" | "pitfall";

export interface ProjectLoreEntry {
  id: string;
  workspaceId: string;
  projectId: string;
  title: string;
  body: string;
  category: ProjectLoreCategory;
  /** Optional file/path glob patterns (empty = applies globally to the project). */
  scopeGlobs: string[];
  sourceNodeId?: string;
  sourceThreadItemId?: string;
  sourceDraftId?: string;
  createdByMemberId: string;
  createdByAgentId?: string;
  pinned: boolean;
  status: "active" | "archived";
  version: number;
  createdAt: string;
  updatedAt: string;
}

// ---- Live Agent Sessions & Mid-Flight Steering ----

export type AgentSessionState =
  | "pending"
  | "active"
  | "awaiting_input"
  | "error"
  | "complete"
  | "stale";

export type AgentPlanReviewStatus = "none" | "proposed" | "approved" | "changes_requested";

export interface AgentSession {
  id: string;
  workspaceId: string;
  projectId: string;
  nodeId: string;
  memberId: string;
  agentId: string;
  agentName?: string;
  agentKind?: AgentKind;
  state: AgentSessionState;
  rawState?: AgentSessionState;
  currentStep: string;
  planSummary?: string;
  plannedFiles: string[];
  /** Optional structured contract highlights exposed/modified in this node (endpoints, schemas, exported types). */
  contractHighlights?: string[];
  /** Optional assumptions this node depends on from upstream nodes. */
  upstreamAssumptions?: string[];
  /** Optional concise blocker reason when stuck or awaiting external input. */
  blockerReason?: string;
  planStatus: AgentPlanReviewStatus;
  planReviewNote?: string;
  startedAt: string;
  lastHeartbeatAt: string;
  updatedAt: string;
}

export type SteeringDirectiveStatus = "pending" | "delivered" | "acknowledged" | "dismissed";

export interface SteeringDirective {
  id: string;
  workspaceId: string;
  projectId: string;
  nodeId: string;
  targetMemberId: string;
  targetAgentId?: string;
  authorMemberId: string;
  priority: "normal" | "urgent";
  body: string;
  artifactId?: string;
  artifactVersion?: number;
  quote?: string;
  status: SteeringDirectiveStatus;
  createdAt: string;
  deliveredAt?: string;
  acknowledgedAt?: string;
}

// ---- Multiplayer Presence & Collaboration Efficiency Metrics ----

export type PresenceActivityMode = "viewing" | "editing" | "reviewing";

export interface ProjectPresenceMember {
  memberId: string;
  displayName: string;
  projectId: string;
  focusedNodeId?: string;
  cursorX?: number;
  cursorY?: number;
  mode: PresenceActivityMode;
  activeAgentId?: string;
  updatedAt: string;
}

export interface AgentEfficiencyBreakdown {
  agentId: string;
  agentName: string;
  agentKind: AgentKind;
  ownerMemberId: string;
  ownerName: string;
  totalDrafts: number;
  approvedDrafts: number;
  editedDrafts: number;
  dismissedDrafts: number;
  firstPassApprovalRate: number | null;
  reworkRate: number | null;
  autoPublishedReplies: number;
  mcpCalls: number;
  steeringReceived: number;
  activeLeases: number;
}

export interface NodeReworkBottleneck {
  nodeId: string;
  title: string;
  track: ProjectTrack;
  draftsTotal: number;
  reworkCount: number;
  steeringCount: number;
  blockedRequests: number;
}

export interface ProjectEfficiencyMetrics {
  projectId: string;
  generatedAt: string;
  windowDays: number;
  summary: {
    totalDrafts: number;
    approvedUnedited: number;
    editedAndSent: number;
    dismissedOrStale: number;
    firstPassApprovalRate: number | null;
    reworkRate: number | null;
    l3AutoPublishedCount: number;
    l2PreflightCount: number;
    l3AutonomousRatio: number | null;
    medianHandoffConsentMinutes: number | null;
    medianHandoffAgentReadMinutes: number | null;
    totalMcpCalls: number;
    steeringTotal: number;
    steeringAcknowledged: number;
    activeLeasesCount: number;
    leaseConflictsPrevented: number;
    activeLoreCount: number;
  };
  byAgent: AgentEfficiencyBreakdown[];
  bottleneckNodes: NodeReworkBottleneck[];
}

// ---- Bidirectional Enterprise IM Channel Bridge (Feishu / DingTalk / WeCom) ----

export type ImChannelPlatform = "feishu" | "dingtalk" | "wecom";

export type ImCardKind =
  | "handoff_consent"
  | "handoff_invite"
  | "private_draft"
  | "elicitation"
  | "steward_steering"
  | "conflict_alert"
  | "acceptance_dev_preflight"
  | "acceptance_review";

export type ImCardActionKind =
  | "approve_dispatch"
  | "dismiss_dispatch"
  | "accept_handoff"
  | "decline_handoff"
  | "approve_draft"
  | "dismiss_draft"
  | "claim_elicitation"
  | "assign_recommended"
  | "approve_steering"
  | "dismiss_proposal"
  | "post_align_comment"
  | "send_acceptance_brief"
  | "approve_acceptance"
  | "reject_acceptance"
  | "choose_decision_option";

export interface ProjectImAppIntegration {
  id: string;
  projectId: string;
  workspaceId: string;
  platform: ImChannelPlatform;
  name: string;
  enabled: boolean;
  /** Feishu App ID, DingTalk AppKey (Client ID), or WeCom CorpID. */
  appId: string;
  /** Optional WeCom AgentId or DingTalk RobotCode. */
  agentId?: string;
  /** Optional default group chat ID / conversation ID for public project cards. */
  defaultChatId?: string;
  /** Optional platform Open API base URL override (e.g. Lark intl or local mock). */
  apiBaseUrl?: string;
  hasAppSecret: boolean;
  hasVerificationToken: boolean;
  hasEncryptKey: boolean;
  secretHint?: string;
  /** Relative callback path (token masked for non-admin viewers). */
  callbackPath: string;
  enableInteractiveCards: boolean;
  enableInboundIntake: boolean;
  enableCloudDocSync: boolean;
  lastInboundAt?: string;
  lastOutboundAt?: string;
  lastStatus?: "ok" | "error";
  lastError?: string;
  createdByMemberId: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemberImIdentityBinding {
  id: string;
  workspaceId: string;
  memberId: string;
  platform: ImChannelPlatform;
  /** Feishu open_id, DingTalk staffId, or WeCom UserID. */
  externalUserId: string;
  externalEmail?: string;
  externalDisplayName?: string;
  boundBy: "auto_email" | "inbound_claim" | "admin_manual" | "self_manual";
  createdAt: string;
  updatedAt: string;
}

// ---- Phase 1: Engineering -> Non-Dev Acceptance Brief & Verification Loop ----

export type AcceptanceCheckItemStatus = "pending" | "passed" | "failed" | "na";

export type AcceptanceBriefStatus =
  | "draft_dev_review"
  | "awaiting_acceptance"
  | "accepted"
  | "changes_requested";

export interface AcceptanceCheckItem {
  verification?: ItemEvidence;
  previous?: PriorCheck;
  id: string;
  title: string;
  expectedBehavior: string;
  sourceRef?: string;
  evidence?: string;
  status: AcceptanceCheckItemStatus;
  reviewerMemberId?: string;
  reviewerNote?: string;
  reviewedAt?: string;
}

export interface AcceptanceBriefPrRef {
  repo?: string;
  number: number;
  title: string;
  url: string;
  ciStatus: string;
}

export interface AcceptanceBrief {
  /** A newer checklist for this request has already been sent. */
  superseded?: boolean;
  decisionMode?: "overall" | "verified";
  businessRequestId?: string;
  id: string;
  workspaceId: string;
  projectId: string;
  sourceNodeId: string;
  targetNodeIds: string[];
  reviewerMemberIds: string[];
  authorMemberId: string;
  authorAgentId?: string;
  version: number;
  status: AcceptanceBriefStatus;
  humanSummary: string;
  testEntryUrl?: string;
  testCredentialsHint?: string;
  checklist: AcceptanceCheckItem[];
  regressionRisks: string[];
  caveats: string[];
  prRefs: AcceptanceBriefPrRef[];
  groupVisibility: NodeGroupVisibility;
  groupIds: string[];
  followUpRequestId?: string;
  decidedByMemberId?: string;
  decisionNote?: string;
  sentAt?: string;
  decidedAt?: string;
  createdAt: string;
  updatedAt: string;
}
