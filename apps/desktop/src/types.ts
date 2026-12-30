import type { DeliveryRule, DispatchGrant, ItemEvidence, PriorCheck } from "../../../packages/protocol/src/delivery.ts";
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

export interface WorkspaceSecuritySummary {
  authMode: "strict" | "demo";
  publicSignupEnabled: boolean;
  githubOAuthEnabled: boolean;
  githubWebhookConfigured: boolean;
  secretEncryptionKeyConfigured: boolean;
  allowPrivateLlmHosts: boolean;
  trialLlmAvailable: boolean;
}

export interface ProjectCollabPolicy {
  defaultLeaseTtlMinutes: number;
  defaultLeaseExclusive: boolean;
  protectedGlobs: string[];
  sessionStaleMinutes: number;
  requirePlanReviewForHighPriority: boolean;
  defaultHandoffRequireAck: boolean;
  defaultNodeVisibility: NodeGroupVisibility;
  loreMaxInjected: number;
  dossierMaxHops: number;
  dossierMaxNodes: number;
  dossierMaxChars: number;
}

export interface ProjectGroup {
  id: string;
  projectId: string;
  name: string;
  description: string;
  color: GroupColor;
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

export interface AuthenticatedUser {
  member: Member;
  workspace: Workspace;
  authMode: "strict" | "demo";
  sessionId: string;
}

export interface AuthStatusResponse {
  authMode: "strict" | "demo";
  initialized: boolean;
  requiresBootstrapToken: boolean;
  publicSignupEnabled?: boolean;
  emailVerificationRequired?: boolean;
  passwordResetEnabled?: boolean;
  turnstileSiteKey?: string;
  antiAbuseChallengeRequired?: boolean;
  githubOAuthEnabled?: boolean;
  workspace: Workspace | null;
  demoAccounts?: Array<{
    memberId: string;
    email: string;
    displayName: string;
    workspaceRole: WorkspaceRole;
    defaultPassword: string;
  }>;
}

export interface AuthChallenge {
  challengeId: string;
  salt: string;
  difficulty: number;
  expiresAt: string;
  signature: string;
}

export interface AuthChallengeProof extends AuthChallenge {
  nonce: string;
}

export interface InvitePreviewResponse {
  valid: boolean;
  code: string;
  workspaceName?: string;
  role?: WorkspaceRole;
  projectCount?: number;
  expiresAt?: string;
  reason?: string;
}

export interface SavedAccountProfile {
  id: string;
  serverUrl: string;
  workspaceId: string;
  workspaceName: string;
  memberId: string;
  email: string;
  displayName: string;
  workspaceRole: WorkspaceRole;
  githubLogin?: string;
  sessionToken: string;
  expired?: boolean;
  authMode: "strict" | "demo";
  addedAt: string;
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

export type AgentScope =
  | "read"
  | "triage"
  | "write_progress"
  | "write_collab"
  | "write_graph"
  | "owner_private";

export type McpAuditStatus =
  | "ok"
  | "denied_revoked"
  | "denied_scope"
  | "denied_project"
  | "error";

export type InferredNodeStatus =
  | "blocked"
  | "needs_clarification"
  | "pending_owner_confirm"
  | "completed"
  | "active"
  | "unassigned"
  | "idle";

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
  nodeId: string;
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
  kind: string;
  title: string;
  uri: string;
  mimeType?: string;
  sizeBytes?: number;
  provider?: ArtifactProvider;
  role?: ArtifactRole;
  status?: ArtifactStatus;
  logicalKey?: string;
  version?: number;
  summary?: string;
  handoffToMemberIds?: string[];
  acknowledgedBy?: Record<string, ArtifactAckRecord>;
  agentReadBy?: Record<string, ArtifactAgentReadRecord>;
  /** Latest receipt per agent and member for this exact revision. */
  agentReads?: Record<string, ArtifactAgentReadRecord[]>;
  uploadedByMemberId?: string;
  uploadedByAgentId?: string;
  sourceUrl?: string;
  externalDocToken?: string;
  externalRevision?: string;
  lastSyncedAt?: string;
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
  adminMemberIds?: string[];
  memberIds?: string[];
  graphVersion?: number;
  autoGraphFromBlockingRequest?: boolean;
  archivedAt?: string;
  collabPolicy?: ProjectCollabPolicy;
  createdAt: string;
}

export interface Member {
  id: string;
  workspaceId?: string;
  displayName: string;
  email?: string;
  workspaceRole?: WorkspaceRole;
  githubLogin?: string;
  defaultAutonomy: AutonomyLevel;
  manifest: {
    roles: string[];
    keywords: string[];
    ownedPaths: string[];
    summary: string;
  };
  createdAt?: string;
}

export interface AgentInfo {
  id: string;
  name: string;
  ownerMemberId: string;
  kind: AgentKind;
  transport: string;
  autonomyCap: AutonomyLevel;
  presence: "online" | "idle" | "offline";
  scopes: AgentScope[];
  allowedProjectIds: string[];
  revokedAt?: string;
  tokenIssuedAt?: string;
  webhookUrl?: string;
  federatedReviewEnabled?: boolean;
  lastHeartbeatAt?: string;
  pluginVersion?: string;
}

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

export interface DerivedNodeState {
  businessAcceptance?: "merged" | "pending";
  status: InferredNodeStatus;
  isManualOverride: boolean;
  reasons: string[];
  hasUnmetDependencies?: boolean;
  waitingOnPredecessorsOnly?: boolean;
  unmetDependencyIds?: string[];
  openRequestIds: string[];
  openElicitationIds: string[];
  pendingOwnerDraftCount: number;
  completionPercent: number;
}

export interface EnrichedWorkNode {
  demo?: boolean;
  id: string;
  projectId: string;
  title: string;
  description: string;
  track: ProjectTrack;
  priority: PriorityLevel;
  parentId?: string;
  linkedParentIds: string[];
  promotedToCanvas: boolean;
  groundedInEventIds: string[];
  dependsOn: string[];
  relatedTo?: string[];
  primaryOwnerMemberId?: string;
  ownerMemberIds: string[];
  pendingOwnerMemberIds?: string[];
  originRequestId?: string;
  createdByChangeSetId?: string;
  groupIds: string[];
  groupVisibility: NodeGroupVisibility;
  autonomyOverride?: AutonomyLevel;
  artifactRefs: ArtifactRef[];
  threadVersion: number;
  posX: number;
  posY: number;
  derivedState: DerivedNodeState;
  createdAt: string;
  updatedAt: string;
}

export interface ThreadItem {
  id: string;
  nodeId: string;
  kind:
    | "comment"
    | "request"
    | "reply"
    | "elicitation"
    | "elicitation_answer"
    | "claim"
    | "progress_signal"
    | "status_override";
  visibility: "public" | "owner_private";
  authorMemberId: string;
  authorAgentId?: string;
  approvedByOwner: boolean;
  body: string;
  chainDepth: number;
  request?: {
    requestId: string;
    intent?: "ask" | "handoff" | "accept" | "deliver";
    handoffMode?: "replace_primary" | "add_co_owner";
    retainPreviousOwner?: boolean;
    handoffDecision?: "pending" | "accepted" | "declined" | "cancelled";
    handoffDecidedBy?: string;
    handoffDecidedAt?: string;
    handoffDeclineReason?: string;
    targetMemberIds: string[];
    priority?: PriorityLevel;
    blocking: boolean;
    requiresBusinessAcceptance?: boolean;
    acceptanceCriteria: string[];
    status: "open" | "triaging" | "assigned" | "resolved";
    primaryParentRequestId?: string;
    linkedParentRequestIds?: string[];
    groundedInEventIds?: string[];
  };
  reply?: {
    inReplyToRequestId?: string;
    completionPercent?: number;
    marksNodeComplete?: boolean;
    evidence: string[];
  };
  progress?: {
    completionPercent: number;
    summary: string;
    blockingIssue?: string;
  };
  createdAt: string;
}

export interface ElicitationCandidate {
  memberId: string;
  agentId?: string;
  verdict: "mine" | "not_mine" | "unsure" | "partial";
  confidence: number;
  suggestedScope?: string;
  reason: string;
}

export interface UnifiedElicitation {
  id: string;
  requestId: string;
  nodeId: string;
  mode: "confirm_split" | "resolve_ambiguity" | "unclaimed_request";
  question: string;
  candidates: ElicitationCandidate[];
  offlineHints: Array<{
    memberId: string;
    matchedTerms: string[];
    reason: string;
  }>;
  status: "open" | "resolved";
  resolvedByMemberId?: string;
  createdAt: string;
}

export interface ProposedDownstreamRequest {
  title: string;
  body: string;
  targetMemberIds: string[];
  track?: ProjectTrack;
  intent?: "ask" | "handoff" | "accept" | "deliver";
  handoffMode?: "replace_primary" | "add_co_owner";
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
  riskFlags: string[];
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

export interface WebhookDeliveryLog {
  id: string;
  agentId: string;
  eventType: string;
  targetUrl: string;
  statusCode?: number;
  ok: boolean;
  error?: string;
  createdAt: string;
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

export interface ExecutionRunnerInfo {
  id: string;
  label: string;
  installed: boolean;
  binaryPath: string;
}

export interface ExecutionStartResponse {
  runId: string;
  runner: string;
  mode: string;
  branch?: string | null;
  worktreePath?: string | null;
  workingDir: string;
}

export interface ExecutionFinishEvent {
  runId: string;
  ok: boolean;
  exitCode?: number;
  branch?: string | null;
  worktreePath?: string | null;
  repoName?: string | null;
  changedFiles?: string[];
  latestCommit?: string;
  outputText?: string;
  deliverablePath?: string | null;
  deliverableContent?: string | null;
  error?: string | null;
}

export type GraphEdgeKind = "blocks" | "related";

export type EdgeOriginType = "manual" | "changeset" | "request_rule";

export interface EdgeOriginRecord {
  id?: string;
  projectId: string;
  nodeId: string;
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
      fromRef: string;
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
  requiredApproverGroups: string[][];
  satisfiedGroupIndexes: number[];
}

export interface GraphApplyBatch {
  batchId: string;
  actorMemberId: string;
  opIndexes: number[];
  editedOpIndexes: number[];
  idMap: Record<string, string>;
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

export type ImChannelPlatform = "feishu" | "dingtalk" | "wecom";

export interface ProjectImAppIntegration {
  id: string;
  projectId: string;
  workspaceId: string;
  platform: ImChannelPlatform;
  name: string;
  enabled: boolean;
  appId: string;
  agentId?: string;
  defaultChatId?: string;
  apiBaseUrl?: string;
  hasAppSecret: boolean;
  hasVerificationToken: boolean;
  hasEncryptKey: boolean;
  secretHint?: string;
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
  externalUserId: string;
  externalEmail?: string;
  externalDisplayName?: string;
  boundBy: "auto_email" | "inbound_claim" | "admin_manual" | "self_manual";
  createdAt: string;
  updatedAt: string;
}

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

export interface ProjectSnapshot {
  deliveryReferences?: import("../../../packages/protocol/src/delivery.ts").DeliveryReference[];
  impactReviews?: import("../../../packages/protocol/src/delivery.ts").ImpactReview[];
  workspace?: Workspace;
  serverPluginVersion?: string;
  project: Project;
  members: Member[];
  groups: ProjectGroup[];
  agents: AgentInfo[];
  nodes: EnrichedWorkNode[];
  threadItems: ThreadItem[];
  elicitations: UnifiedElicitation[];
  ownerDrafts: PrivateDraft[];
  worktrees: WorktreeSnapshot[];
  conflicts: FileConflictAdvisory[];
  recentWebhooks: WebhookDeliveryLog[];
  recentAuditLogs: McpAuditLogEntry[];
  agentRuns?: AgentExecutionRun[];
  agentDispatches?: AgentDispatchItem[];
  chatBotChannels?: ProjectChatBotChannel[];
  imIntegrations?: ProjectImAppIntegration[];
  imIdentityBindings?: MemberImIdentityBinding[];
  acceptanceBriefs?: AcceptanceBrief[];
  pendingGraphChangeSets?: GraphChangeSet[];
  edgeOrigins?: EdgeOriginRecord[];
  fileLeases?: FileLease[];
  projectLore?: ProjectLoreEntry[];
  agentSessions?: AgentSession[];
  steeringDirectives?: SteeringDirective[];
  presence?: ProjectPresenceMember[];
  coordinatorProposals?: CoordinatorProposal[];
  coordinatorStatus?: CoordinatorStatusSummary;
}

export interface DetectedLocalAgent {
  kind: AgentKind;
  displayName: string;
  installed: boolean;
  rossyConfigured: boolean;
  configPath: string;
  skillPath: string;
  note: string;
}

export interface LocalWorktreeEntry {
  repoName: string;
  branch: string;
  worktreePath: string;
  changedFiles: string[];
  latestCommit: string;
}

export interface GitHubCliStatus {
  installed: boolean;
  authenticated: boolean;
  account: string;
  note: string;
}

export interface LocalGitHubPrEntry {
  repo: string;
  branch: string;
  worktreePath: string;
  changedFiles: string[];
  latestCommit: string;
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  reviewDecision?: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  ciStatus: "passing" | "failing" | "pending" | "unknown";
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  failingChecks: string[];
}

export interface SimilarItemMatch {
  nodeId: string;
  title: string;
  score: number;
  isSubNode: boolean;
  parentIds: string[];
  severity: "block" | "warn";
  reason: string;
}

export interface MemberAssignRecommendation {
  memberId: string;
  displayName: string;
  agentName?: string;
  agentKind?: AgentKind;
  online: boolean;
  score: number;
  reasons: string[];
}

export interface WorkflowFilterState {
  q: string;
  memberId: string;
  groupId: string;
  priority: PriorityLevel | "P0_P1" | "all";
  timeRange: "all" | "today" | "7d" | "stale_48h";
  track: ProjectTrack | "all";
  /** How filtered-out nodes appear on canvas: dim (preserves upstream/downstream context) or hide. */
  unmatchedDisplay?: "dim" | "hide";
}

export type NotificationSoundMode = "off" | "subtle" | "crisp";

export type PresencePrivacyMode = "full" | "online_only" | "invisible";

export type UiDensityMode = "comfortable" | "compact";

export interface NotificationPrefs {
  desktopEnabled: boolean;
  requests: boolean;
  elicitations: boolean;
  drafts: boolean;
  conflicts: boolean;
  handoffs?: boolean;
  annotations?: boolean;
  coordinatorProposals?: boolean;
  coordinationTickets?: boolean;
  planReviews?: boolean;
  agentErrors?: boolean;
  leaseConflicts?: boolean;
  steering?: boolean;
  soundMode?: NotificationSoundMode;
  allowUrgentBypassDnd?: boolean;
  mutedProjectIds?: string[];
  dndEnabled: boolean;
  dndStart: string;
  dndEnd: string;
}

export type CanvasInputMode = "auto" | "trackpad" | "mouse";

export type CanvasLayoutMode = "free" | "member" | "track";

export type ThemeMode = "light" | "dark" | "system";

export interface AdminMetricsSnapshot {
  generatedAt: string;
  overview: {
    totalWorkspaces: number;
    totalUsers: number;
    totalProjects: number;
    activeProjects: number;
    githubLinkedUsers: number;
    signupsLast24h: number;
    signupsLast7d: number;
    workspacesCreatedLast24h: number;
    workspacesCreatedLast7d: number;
  };
  dailyNewWorkspaces: Array<{
    date: string;
    workspaces: number;
    signups: number;
  }>;
  funnel: {
    workspacesCreated: number;
    workspacesWithConnectedAgent: number;
    workspacesWithCompletedHandoff: number;
    workspacesWithSecondTeammate: number;
    workspacesWithFormalProject: number;
    rates: {
      connectedAgentPercent: number;
      completedHandoffPercent: number;
      secondTeammatePercent: number;
      formalProjectPercent: number;
    };
  };
  agentsByKind: {
    totalAgents: number;
    total: Record<string, number>;
    activeLast24h: Record<string, number>;
    shares: Record<string, number>;
  };
  recentWorkspaces: Array<{
    workspaceId: string;
    name: string;
    createdAt: string;
    memberCount: number;
    agentKinds: string[];
    hasFormalProject: boolean;
  }>;
  emailQuota: {
    sentTodayUtc: number;
    dailyLimit: number;
    alertThreshold: number;
    utilizationPercent: number;
    alertTriggeredToday: boolean;
    sentLast7d: number;
    alertChannels: {
      webhookConfigured: boolean;
      emailConfigured: boolean;
    };
  };
}

export interface AdminQuotaTestAlertResult {
  ok: boolean;
  sentTodayUtc: number;
  dailyLimit: number;
  alertThreshold: number;
  utilizationPercent: number;
  channels: {
    webhook: { configured: boolean; ok?: boolean; error?: string };
    email: { configured: boolean; ok?: boolean; error?: string };
  };
}

export interface WeeklyReportPushResult {
  deliveredCount: number;
  failedCount: number;
  results: Array<{
    botId: string;
    name: string;
    platform: ChatBotPlatform;
    ok: boolean;
    error?: string;
  }>;
}

export interface DeletedWorkNodeSummary {
  id: string;
  projectId: string;
  title: string;
  track: ProjectTrack;
  priority: PriorityLevel;
  ownerMemberIds: string[];
  deletedAt: string;
  deletedByMemberId?: string;
}

export interface DeviceSettingsV2 {
  version: 2;
  repoPath: string;
  /** Per-project local Git repository paths; takes precedence over legacy repoPath when set. */
  repoPathsByProject?: Record<string, string>;
  autoWatchEnabled: boolean;
  autoWatchTargetNodeId: string;
  autoWatchIntervalSec?: number;
  tier1Enabled: boolean;
  tier1ApiBase: string;
  tier1Model: string;
  tier1HasKeychainKey: boolean;
  preferredRunner: "auto" | "codex" | "claude" | "agy";
  customRunnerPaths?: Partial<Record<"agy" | "codex" | "claude", string>>;
  preferredReviewAgentId?: string;
  canvasInputMode: CanvasInputMode;
  themeMode?: ThemeMode;
  uiDensity?: UiDensityMode;
  defaultCanvasLayout?: CanvasLayoutMode;
  defaultUnmatchedDisplay?: "dim" | "hide";
  canvasOverlays?: {
    showLeases: boolean;
    showPresence: boolean;
    showCoordinatorBadges: boolean;
  };
  presencePrivacy?: PresencePrivacyMode;
  /** Whether the left navigation sidebar is shown on desktop viewports (>= 1080px). Defaults to true. */
  sidebarVisible?: boolean;
  /** @deprecated Superseded by explicit toggle `sidebarVisible`. */
  sidebarPinned?: boolean;
  /** Phase 3: Opt-in local read-only background responder settings (default OFF). */
  proactiveResponder?: {
    enabled: boolean;
    runner: "auto" | "codex" | "claude" | "agy" | "tier1_only";
    timeoutSeconds: number;
    maxRunsPerHour: number;
    autoVoteTriage: boolean;
    autoEvalTickets: boolean;
    respectDnd: boolean;
    activeCodexThreadId?: string;
  };
  notifications: NotificationPrefs;
}

export interface ReadonlyEvalResult {
  ok: boolean;
  runner: string;
  output: string;
  stderr?: string;
  durationMs: number;
  dirtyWorkspaceDetected: boolean;
  error?: string;
}

export interface ProactiveResponderLogEntry {
  id: string;
  timestamp: string;
  eventKind: "ticket" | "round" | "triage" | "hot_inject";
  targetId: string;
  runner: string;
  status: "submitted" | "skipped" | "failed" | "dirty_blocked";
  summary: string;
  durationMs: number;
}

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

export type ProjectLoreCategory = "architecture" | "convention" | "decision" | "pitfall";

export interface ProjectLoreEntry {
  id: string;
  workspaceId: string;
  projectId: string;
  title: string;
  body: string;
  category: ProjectLoreCategory;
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

export type AgentSessionState =
  | "pending"
  | "active"
  | "awaiting_input"
  | "error"
  | "complete"
  | "stale";

export type AgentPlanReviewStatus = "none" | "proposed" | "approved" | "changes_requested";

export interface AgentSession {
  continuation?: { status: "saved" | "manual" | "delegated"; savedAt: string; releasedAt?: string; receivedAt?: string; obsolete?: boolean };
  blockerReason?: string;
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

// ---- Built-in Lightweight Coordinator Agent (Rossy Steward) ----

export type CoordinatorMode = "federated_agents" | "rules_only" | "byok_llm" | "trial_llm";
export type CoordinatorFallbackPolicy = "cloud_then_rules" | "rules_only";
export type CoordinatorSourceTier =
  | "federated_agents"
  | "federated_partial"
  | "cloud_llm"
  | "trial_llm"
  | "rules";
export type CoordinatorCompatMode = "auto" | "tool_calls" | "json_react";
export type CoordinatorScenario = "handoff_drift" | "plan_alignment" | "blocker_cascade";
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
export type CoordinatorRunOutcome =
  | "proposed"
  | "awaiting_agents"
  | "noop"
  | "noop_low_confidence"
  | "guardrail_rejected"
  | "rules_fallback"
  | "aborted_budget"
  | "error";

export interface CoordinatorQuietHours {
  enabled: boolean;
  start: string;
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
  fallbackPolicy: CoordinatorFallbackPolicy;
  federatedTimeoutSeconds: number;
  maxNegotiationRounds?: number;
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
  trialAvailable?: boolean;
  trialDailyTokenLimit?: number;
  allowPrivateLlmHosts?: boolean;
  reusableLlmSources?: CoordinatorReusableLlmSource[];
  updatedByMemberId: string;
  updatedAt: string;
}

export interface CoordinatorEvidenceItem {
  sourceKind:
    | "artifact_diff"
    | "plan_summary"
    | "file_lease"
    | "thread"
    | "lore"
    | "dag_blocker"
    | "local_code"
    | "contract_snapshot";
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

export interface StructuredContractSpec {
  title: string;
  items: string[];
  compatibilityNote?: string;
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

export interface CoordinatorProposalActionPayload {
  conflictKind?: "file_overlap" | "contract_mismatch" | "lore_violation" | "duplicate_work";
  sourceNodeId?: string;
  artifactId?: string;
  artifactVersion?: number;
  logicalKey?: string;
  driftRole?: "session_steering" | "unknown_scope_assist";
  linkedImpactReviewIds?: string[];
  scopeSuggestions?: Array<{
    impactReviewId: string;
    nodeId: string;
    outputId?: string;
    suggestedDecision: "review" | "keep";
    suggestedRuleIds?: string[];
    rationale: string;
    quote: string;
  }>;
  steeringTargets?: CoordinatorSteeringTarget[];
  suggestedCommentNodeId?: string;
  suggestedCommentBody?: string;
  rootBlockerNodeId?: string;
  impactedNodeIds?: string[];
  blastScore?: number;
  stalledHours?: number;
  needsLocalVerification?: boolean;
  ticketId?: string;
  consensusContract?: StructuredContractSpec;
  suggestedLoreTitle?: string;
  suggestedLoreBody?: string;
  decisionOptions?: NegotiationDecisionOption[];
  negotiationRoundsCompleted?: number;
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
  createdAt: string;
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
  conflictKind?: "file_overlap" | "contract_mismatch" | "lore_violation" | "duplicate_work";
  evidence: CoordinatorEvidenceItem[];
  suggestedSteeringBody?: string;
  suggestedTargetNodeId?: string;
  suggestedPriority?: "normal" | "urgent";
  suggestedCommentBody?: string;
  localFilesInspected?: string[];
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
  chainDossierText: string;
  contextPayload: Record<string, unknown>;
  round?: number;
  maxRounds?: number;
  roundBriefText?: string;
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
