import type {
  AcceptanceBrief,
  AgentDispatchItem,
  AgentExecutionRun,
  AgentSession,
  CoordinatorProposal,
  CoordinatorStatusSummary,
  DerivedNodeState,
  EdgeOriginRecord,
  FileConflictAdvisory,
  FileLease,
  GraphChangeSet,
  McpAuditLogEntry,
  Member,
  MemberImIdentityBinding,
  PrivateDraft,
  Project,
  ProjectChatBotChannel,
  ProjectGroup,
  ProjectImAppIntegration,
  ProjectLoreEntry,
  ProjectPresenceMember,
  SteeringDirective,
  ThreadItem,
  UnifiedElicitation,
  Workspace,
  WorktreeSnapshot,
} from "../../../../packages/protocol/src/index.ts";
import type { EmailSender, TurnstileVerifier } from "../email.ts";
import type { GitHubOAuthClient } from "../githubOAuth.ts";
import type { CoordinatorServiceOptions } from "./coordinator.service.ts";
import type { StoredAgentIdentity, StoredWorkNode, WebhookDeliveryLog } from "../store.ts";

export interface EnrichedWorkNode extends StoredWorkNode {
  demo?: boolean;
  derivedState: DerivedNodeState;
}

export interface ProjectSnapshot {
  deliveryReferences?: import("../../../../packages/protocol/src/delivery.ts").DeliveryReference[];
  impactReviews?: import("../../../../packages/protocol/src/delivery.ts").ImpactReview[];
  workspace?: Workspace;
  serverPluginVersion?: string;
  project: Project;
  members: Member[];
  groups: ProjectGroup[];
  agents: Array<Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret">>;
  nodes: EnrichedWorkNode[];
  threadItems: ThreadItem[];
  elicitations: UnifiedElicitation[];
  /** Strictly scoped to viewerMemberId only (owner-private isolation). */
  ownerDrafts: PrivateDraft[];
  worktrees: WorktreeSnapshot[];
  conflicts: FileConflictAdvisory[];
  recentWebhooks: WebhookDeliveryLog[];
  recentAuditLogs: McpAuditLogEntry[];
  agentRuns: AgentExecutionRun[];
  /** Strictly scoped to viewerMemberId only (consent queue & Agent read receipts). */
  agentDispatches: AgentDispatchItem[];
  chatBotChannels: ProjectChatBotChannel[];
  imIntegrations?: ProjectImAppIntegration[];
  imIdentityBindings?: MemberImIdentityBinding[];
  acceptanceBriefs?: AcceptanceBrief[];
  pendingGraphChangeSets: GraphChangeSet[];
  edgeOrigins: EdgeOriginRecord[];
  fileLeases: FileLease[];
  projectLore: ProjectLoreEntry[];
  agentSessions: AgentSession[];
  steeringDirectives: SteeringDirective[];
  presence: ProjectPresenceMember[];
  coordinatorProposals: CoordinatorProposal[];
  coordinatorStatus: CoordinatorStatusSummary;
}

export interface ProjectChangeEvent {
  revision: number;
  event: string;
  nodeId?: string;
  reason?: string;
  occurredAt: string;
}

export interface ProjectChangesResponse {
  projectId: string;
  revision: number;
  etag: string;
  changed: boolean;
  requiresFullSync: boolean;
  events: ProjectChangeEvent[];
}

export interface AgentAuthContext {
  memberId: string;
  agentId?: string;
  sessionId?: string;
  principalKind?: "user_session" | "agent_token" | "demo_fallback";
}

export interface RossyServiceOptions {
  triageWindowMs?: number;
  authMode?: "strict" | "demo";
  bootstrapToken?: string;
  publicSignupEnabled?: boolean;
  emailVerificationEnabled?: boolean;
  emailSender?: EmailSender;
  githubOAuthClient?: GitHubOAuthClient;
  resendDailyLimit?: number;
  resendAlertThreshold?: number;
  adminAlertWebhookUrl?: string;
  adminAlertEmail?: string;
  adminAlertWebhookSender?: (url: string, payload: Record<string, unknown>) => Promise<void>;
  turnstileSiteKey?: string;
  turnstileSecretKey?: string;
  turnstileVerifier?: TurnstileVerifier;
  antiAbuseChallengeEnabled?: boolean;
  antiAbuseChallengeDifficulty?: number;
  maxTotalWorkspaces?: number;
  maxProjectsPerWorkspace?: number;
  maxNodesPerProject?: number;
  maxUploadBytesPerWorkspace?: number;
  coordinatorOptions?: CoordinatorServiceOptions;
  imChannelOptions?: {
    fetchImpl?: typeof fetch;
    secretEncryptionKey?: string;
    allowPrivateApiHosts?: boolean;
  };
}
