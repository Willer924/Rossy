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
  createdAt: string;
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
  | "owner_private";

export const DEFAULT_AGENT_SCOPES: AgentScope[] = [
  "read",
  "triage",
  "write_progress",
  "write_collab",
  "owner_private",
];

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

export interface ArtifactRef {
  id: string;
  kind: "git_pr" | "git_commit" | "doc" | "sheet" | "slide" | "design" | "file" | "url";
  title: string;
  uri: string;
  mimeType?: string;
  sizeBytes?: number;
  provider?: ArtifactProvider;
  uploadedByMemberId?: string;
  uploadedByAgentId?: string;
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
  ownerMemberIds: string[];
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
  lastHeartbeatAt?: string;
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

export interface RequestPayload {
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
  | "elicitation.opened"
  | "elicitation.resolved"
  | "draft.created"
  | "draft.approved"
  | "reply.published"
  | "worktree.conflict_detected"
  | "github.pr_synced"
  | "run.started"
  | "run.finished";

export interface RossyWebhookEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  type: RossyWebhookEventType;
  projectId: string;
  nodeId: string;
  occurredAt: string;
  payload: TPayload;
}
