import { randomBytes } from "node:crypto";
import type { AgentDispatchItem, AgentExecutionMode, AgentExecutionRun, AgentExecutionStatus, AgentKind, AgentScope, ArtifactRef, ArtifactRole, AuthenticatedUser, AutonomyLevel, ChatBotEventType, ChatBotPlatform, FileConflictAdvisory, GitHubPrInfo, GraphChangeSet, GraphChangeSetSource, GraphChangeSetStatus, GraphMetricsSummary, GraphOp, GraphOpApproval, GraphOpValidationIssue, GroupColor, InferredNodeStatus, McpAuditStatus, Member, MemberAssignRecommendation, NodeGroupVisibility, OwnershipVerdict, OwnershipVote, PriorityLevel, Project, ProjectChatBotChannel, ProjectCollabPolicy, ProjectGroup, ProjectTrack, ProposedDownstreamRequest, RiskFlag, SimilarItemMatch, SimulateHandoffResult, ThreadItem, UnifiedElicitation, UserSessionInfo, Workspace, WorkspaceInvite, WorkspaceRole, WorktreeSnapshot } from "../../../packages/protocol/src/index.ts";
import type { AuthChallenge, AuthChallengeProof } from "./auth.ts";
import { createTurnstileVerifier, ResendEmailSender, type EmailSender, type EmailVerificationPurpose, type RossyLocale, type TurnstileVerifier } from "./email.ts";
import { GitHubHttpOAuthClient, GitHubOAuthSessionManager, type GitHubOAuthClient, type GitHubOAuthStatePayload } from "./githubOAuth.ts";
import type { RealtimeHub } from "./realtime.ts";
import type { AdminFunnelMetricsSnapshot, RossyStore, StoredAgentIdentity, StoredWorkNode } from "./store.ts";
import type { ChatBotSendResult } from "./chatBots.ts";
import type { WebhookUrlPolicy } from "./webhooks.ts";
import type { RealtimeMessage } from "./realtime.ts";
import { AccessControlService } from "./services/access.service.ts";
import { SnapshotService } from "./services/snapshot.service.ts";
import { ProjectNodeService } from "./services/project-node.service.ts";
import { HandoffService } from "./services/handoff.service.ts";
import { CollaborationService } from "./services/collaboration.service.ts";
import { GitHubService } from "./services/github.service.ts";
import { McpService } from "./services/mcp.service.ts";
import { AuthWorkspaceService } from "./services/auth-workspace.service.ts";
import { GraphChangeSetService } from "./services/graph-changeset.service.ts";
import { ChatBotService } from "./services/chatbot.service.ts";
import { ImChannelService } from "./services/im-channel.service.ts";
import { AcceptanceBriefService } from "./services/acceptance.service.ts";
import { CollaborationIntelService } from "./services/collaboration-intel.service.ts";
import { CoordinatorService } from "./services/coordinator.service.ts";
import type {
  AgentAuthContext,
  EnrichedWorkNode,
  ProjectChangeEvent,
  ProjectChangesResponse,
  ProjectSnapshot,
  RossyServiceOptions,
} from "./services/types.ts";

export type {
  AgentAuthContext,
  EnrichedWorkNode,
  ProjectChangeEvent,
  ProjectChangesResponse,
  ProjectSnapshot,
  RossyServiceOptions,
};

/**
 * RossyService — Modular Composition Root & Facade.
 *
 * Domain logic is decomposed into cohesive services under `./services/`:
 * - `access`    (AccessControlService): visibility, guards, SSE tickets, webhook policy
 * - `snapshot`  (SnapshotService): snapshot inference, ETag cache, incremental /changes, search
 * - `projects`  (ProjectNodeService): projects, nodes, members, agents, runs, peer groups
 * - `handoff`   (HandoffService): artifacts, consent-first dispatches, onboarding handoff drill
 * - `collab`    (CollaborationService): requests, persistent triage, elicitations, autonomy drafts, worktrees
 * - `github`    (GitHubService): local gh PR sync & signed GitHub webhooks
 * - `mcp`       (McpService): 17 MCP tools, resources, prompts & JSON-RPC audit loop
 * - `auth`      (AuthWorkspaceService): accounts, OTP, PoW, GitHub OAuth, invites & admin metrics
 * - `graph`     (GraphChangeSetService): GraphChangeSets, edge origins, Scheme B & graph metrics
 * - `chatBots`  (ChatBotService): Feishu / DingTalk / WeCom / Slack channel dispatch
 */
export class RossyService {
  readonly store: RossyStore;
  readonly realtime: RealtimeHub;

  readonly defaultTriageWindowMs: number;
  readonly authMode: "strict" | "demo";
  readonly bootstrapToken: string | undefined;
  readonly publicSignupEnabled: boolean;
  readonly emailVerificationEnabled: boolean;
  readonly turnstileSiteKey: string | undefined;
  readonly emailSender: EmailSender;
  readonly verifyTurnstile: TurnstileVerifier;
  readonly turnstileRequired: boolean;
  readonly antiAbuseChallengeRequired: boolean;
  readonly antiAbuseChallengeDifficulty: number;
  readonly challengeSecret: string;
  readonly maxTotalWorkspaces: number;
  readonly maxProjectsPerWorkspace: number;
  readonly maxNodesPerProject: number;
  readonly maxUploadBytesPerWorkspace: number;
  readonly githubOAuth: GitHubOAuthClient;
  readonly githubOAuthSessions: GitHubOAuthSessionManager;
  readonly resendDailyLimit: number;
  readonly resendAlertThreshold: number;
  readonly adminAlertWebhookUrl: string | undefined;
  readonly adminAlertEmail: string | undefined;
  readonly adminAlertWebhookSender:
    | ((url: string, payload: Record<string, unknown>) => Promise<void>)
    | undefined;

  // Domain Services
  readonly access: AccessControlService;
  readonly snapshot: SnapshotService;
  readonly projects: ProjectNodeService;
  readonly handoff: HandoffService;
  readonly collab: CollaborationService;
  readonly github: GitHubService;
  readonly mcp: McpService;
  readonly auth: AuthWorkspaceService;
  readonly graph: GraphChangeSetService;
  readonly chatBots: ChatBotService;
  readonly imChannels: ImChannelService;
  readonly acceptance: AcceptanceBriefService;
  readonly intel: CollaborationIntelService;
  readonly coordinator: CoordinatorService;

  constructor(store: RossyStore, realtime: RealtimeHub, options: RossyServiceOptions = {}) {
    this.store = store;
    this.realtime = realtime;
    this.defaultTriageWindowMs = options.triageWindowMs ?? 4500;
    this.authMode =
      options.authMode ?? (process.env.ROSSY_AUTH_MODE === "strict" ? "strict" : "demo");
    this.bootstrapToken = options.bootstrapToken ?? (process.env.ROSSY_BOOTSTRAP_TOKEN || undefined);
    this.publicSignupEnabled =
      options.publicSignupEnabled ??
      /^(1|true|yes|on)$/i.test(process.env.ROSSY_PUBLIC_SIGNUP ?? "");
    this.emailSender = options.emailSender ?? new ResendEmailSender();
    const explicitEmailVerify = process.env.ROSSY_EMAIL_VERIFICATION;
    this.emailVerificationEnabled =
      options.emailVerificationEnabled ??
      (explicitEmailVerify !== undefined && explicitEmailVerify.trim() !== ""
        ? /^(1|true|yes|on)$/i.test(explicitEmailVerify)
        : this.emailSender.isConfigured());
    const siteKey = (options.turnstileSiteKey ?? process.env.ROSSY_TURNSTILE_SITE_KEY ?? "").trim();
    const secretKey = (
      options.turnstileSecretKey ??
      process.env.ROSSY_TURNSTILE_SECRET_KEY ??
      ""
    ).trim();
    if (options.turnstileVerifier) {
      this.turnstileSiteKey = siteKey || "test-turnstile-site-key";
      this.verifyTurnstile = options.turnstileVerifier;
      this.turnstileRequired = true;
    } else if (siteKey && secretKey) {
      this.turnstileSiteKey = siteKey;
      this.verifyTurnstile = createTurnstileVerifier(secretKey);
      this.turnstileRequired = true;
    } else {
      this.verifyTurnstile = async () => true;
      this.turnstileRequired = false;
    }
    const explicitChallenge = process.env.ROSSY_ANTI_ABUSE_CHALLENGE;
    this.antiAbuseChallengeRequired =
      options.antiAbuseChallengeEnabled ??
      (explicitChallenge !== undefined && explicitChallenge.trim() !== ""
        ? /^(1|true|yes|on)$/i.test(explicitChallenge)
        : false);
    const rawDiff =
      options.antiAbuseChallengeDifficulty ??
      Number(process.env.ROSSY_ANTI_ABUSE_DIFFICULTY ?? 15);
    this.antiAbuseChallengeDifficulty = Number.isFinite(rawDiff)
      ? Math.max(8, Math.min(20, Math.floor(rawDiff)))
      : 15;
    this.challengeSecret =
      (process.env.ROSSY_CHALLENGE_SECRET ?? "").trim() || randomBytes(32).toString("hex");
    const envNum = (name: string, fallback: number): number => {
      const raw = Number(process.env[name]);
      return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
    };
    this.maxTotalWorkspaces =
      options.maxTotalWorkspaces ??
      envNum("ROSSY_MAX_TOTAL_WORKSPACES", this.publicSignupEnabled ? 2000 : 100_000);
    this.maxProjectsPerWorkspace =
      options.maxProjectsPerWorkspace ??
      envNum("ROSSY_MAX_PROJECTS_PER_WORKSPACE", this.publicSignupEnabled ? 10 : 500);
    this.maxNodesPerProject =
      options.maxNodesPerProject ??
      envNum("ROSSY_MAX_NODES_PER_PROJECT", this.publicSignupEnabled ? 200 : 5000);
    this.maxUploadBytesPerWorkspace =
      options.maxUploadBytesPerWorkspace ??
      envNum(
        "ROSSY_MAX_UPLOAD_BYTES_PER_WORKSPACE",
        this.publicSignupEnabled ? 50 * 1024 * 1024 : 500 * 1024 * 1024,
      );
    this.githubOAuth = options.githubOAuthClient ?? new GitHubHttpOAuthClient();
    this.githubOAuthSessions = new GitHubOAuthSessionManager(this.challengeSecret);
    this.resendDailyLimit = options.resendDailyLimit ?? envNum("ROSSY_RESEND_DAILY_LIMIT", 100);
    this.resendAlertThreshold =
      options.resendAlertThreshold ?? envNum("ROSSY_RESEND_ALERT_THRESHOLD", 80);
    const alertWebhookRaw = (
      options.adminAlertWebhookUrl ??
      process.env.ROSSY_ADMIN_ALERT_WEBHOOK_URL ??
      ""
    ).trim();
    this.adminAlertWebhookUrl = alertWebhookRaw || undefined;
    const alertEmailRaw = (
      options.adminAlertEmail ??
      process.env.ROSSY_ADMIN_ALERT_EMAIL ??
      ""
    ).trim();
    this.adminAlertEmail = alertEmailRaw || undefined;
    this.adminAlertWebhookSender = options.adminAlertWebhookSender;

    // Compose domain services
    this.access = new AccessControlService(this);
    this.snapshot = new SnapshotService(this);
    this.projects = new ProjectNodeService(this);
    this.handoff = new HandoffService(this);
    this.collab = new CollaborationService(this);
    this.github = new GitHubService(this);
    this.mcp = new McpService(this);
    this.auth = new AuthWorkspaceService(this);
    this.graph = new GraphChangeSetService(this);
    this.chatBots = new ChatBotService(this);
    this.imChannels = new ImChannelService(this, options.imChannelOptions);
    this.acceptance = new AcceptanceBriefService(this);
    this.intel = new CollaborationIntelService(this);
    this.coordinator = new CoordinatorService(this, options.coordinatorOptions);

    // Initialize runtime lifecycle hooks
    this.snapshot.initBroadcastTracking();
    this.graph.startStaleSweeper();
    this.collab.recoverPendingTriages();
    this.coordinator.start();
    this.imChannels.start();
  }

  dispose(): void {
    this.imChannels.dispose();
    this.coordinator.dispose();
    this.snapshot.dispose();
    this.collab.dispose();
    this.graph.dispose();
    this.intel.dispose();
  }

  // ---- AccessControlService Facade ----

  setPublicBaseUrlHint(rawOrigin?: string): void {
    return this.access.setPublicBaseUrlHint(rawOrigin);
  }

  shouldEnforceVisibility(auth: AgentAuthContext): boolean {
    return this.access.shouldEnforceVisibility(auth);
  }

  resolveWorkspaceIdForMember(memberId?: string): string {
    return this.access.resolveWorkspaceIdForMember(memberId);
  }

  resolveWorkspaceForMember(memberId?: string): Workspace | undefined {
    return this.access.resolveWorkspaceForMember(memberId);
  }

  enforceUploadQuota(workspaceId: string, incomingBytes: number): void {
    return this.access.enforceUploadQuota(workspaceId, incomingBytes);
  }

  assertCanAccessProject(auth: AgentAuthContext, projectId: string): Project {
    return this.access.assertCanAccessProject(auth, projectId);
  }

  assertCanAccessNode(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    return this.access.assertCanAccessNode(auth, nodeId);
  }

  assertCanAccessRequest(auth: AgentAuthContext, requestId: string): StoredWorkNode {
    return this.access.assertCanAccessRequest(auth, requestId);
  }

  assertCanAccessElicitation(auth: AgentAuthContext, elicitationId: string): StoredWorkNode {
    return this.access.assertCanAccessElicitation(auth, elicitationId);
  }

  assertCanManageAgent(actorMemberId: string, agentOwnerMemberId: string, action: "manage" | "revoke"): void {
    return this.access.assertCanManageAgent(actorMemberId, agentOwnerMemberId, action);
  }

  resolveActingAgentId(auth: AgentAuthContext, bodyAgentId: unknown): string | undefined {
    return this.access.resolveActingAgentId(auth, bodyAgentId);
  }

  canReceiveRealtime(subscriber: { memberId?: string; agentId?: string; workspaceId?: string; enforceVisibility: boolean }, message: RealtimeMessage): boolean {
    return this.access.canReceiveRealtime(subscriber, message);
  }

  webhookPolicy(): WebhookUrlPolicy {
    return this.access.webhookPolicy();
  }

  webhookRecipients(projectId: string, nodeId?: string): StoredAgentIdentity[] {
    return this.access.webhookRecipients(projectId, nodeId);
  }

  rejectRevokedAgent(agent: StoredAgentIdentity, target: string): never {
    return this.access.rejectRevokedAgent(agent, target);
  }

  issueSseTicket(auth: AgentAuthContext, projectId?: string): { ticket: string; expiresInSeconds: number } {
    return this.access.issueSseTicket(auth, projectId);
  }

  consumeSseTicket(ticket: string, requestedProjectId?: string): AgentAuthContext | null {
    return this.access.consumeSseTicket(ticket, requestedProjectId);
  }

  // ---- SnapshotService Facade ----

  getProjectRevision(projectId: string): number {
    return this.snapshot.getProjectRevision(projectId);
  }

  getProjectSnapshotMeta(projectId: string, viewerMemberId?: string): { etag: string; revision: number } {
    return this.snapshot.getProjectSnapshotMeta(projectId, viewerMemberId);
  }

  getProjectSnapshotSerialized(projectId: string, viewerMemberId?: string): { raw: Buffer; etag: string; revision: number } {
    return this.snapshot.getProjectSnapshotSerialized(projectId, viewerMemberId);
  }

  getProjectChanges(projectId: string, sinceRevision: number, viewerMemberId?: string): ProjectChangesResponse {
    return this.snapshot.getProjectChanges(projectId, sinceRevision, viewerMemberId);
  }

  getProjectSnapshot(projectId: string, viewerMemberId?: string): ProjectSnapshot {
    return this.snapshot.getProjectSnapshot(projectId, viewerMemberId);
  }

  listDeletedNodes(auth: AgentAuthContext, projectId: string): Array<{
    id: string;
    projectId: string;
    title: string;
    track: ProjectTrack;
    priority: PriorityLevel;
    ownerMemberIds: string[];
    deletedAt: string;
    deletedByMemberId?: string;
  }> {
    return this.snapshot.listDeletedNodes(auth, projectId);
  }

  checkSimilarNodes(projectId: string, text: string, excludeNodeId?: string, viewerMemberId?: string): SimilarItemMatch[] {
    return this.snapshot.checkSimilarNodes(projectId, text, excludeNodeId, viewerMemberId);
  }

  getAssignRecommendations(projectId: string, nodeId: string): MemberAssignRecommendation[] {
    return this.snapshot.getAssignRecommendations(projectId, nodeId);
  }

  searchProject(projectId: string, query: {
      q?: string;
      memberId?: string;
      priority?: PriorityLevel | "P0_P1" | "all";
      timeRange?: "all" | "today" | "7d" | "stale_48h";
      track?: ProjectTrack | "all";
      status?: InferredNodeStatus | "all";
      viewerMemberId?: string;
    }): EnrichedWorkNode[] {
    return this.snapshot.searchProject(projectId, query);
  }

  // ---- ProjectNodeService Facade ----

  createProject(input: {
    name: string;
    description?: string;
    defaultTrack?: ProjectTrack;
    repoUrls?: string[];
    workspaceId?: string;
    creatorMemberId?: string;
    adminMemberIds?: string[];
    memberIds?: string[];
    skipQuota?: boolean;
  }): Project {
    return this.projects.createProject(input);
  }

  createNode(input: {
    projectId: string;
    title: string;
    description?: string;
    track: ProjectTrack;
    priority?: PriorityLevel;
    parentId?: string;
    linkedParentIds?: string[];
    promotedToCanvas?: boolean;
    groundedInEventIds?: string[];
    authorAgentId?: string;
    forceCreate?: boolean;
    dependsOn?: string[];
    ownerMemberIds?: string[];
    groupIds?: string[];
    groupVisibility?: NodeGroupVisibility;
    autonomyOverride?: AutonomyLevel;
    posX?: number;
    posY?: number;
  }): StoredWorkNode {
    return this.projects.createNode(input);
  }

  createNodeWithInitialRequest(nodeInput: Parameters<RossyService["createNode"]>[0], initialRequest?: {
      authorMemberId: string;
      authorAgentId?: string;
      body: string;
      targetMemberIds?: string[];
      blocking?: boolean;
      acceptanceCriteria?: string[];
    }): { node: StoredWorkNode; initialRequest?: ThreadItem } {
    return this.projects.createNodeWithInitialRequest(nodeInput, initialRequest);
  }

  updateNode(nodeId: string, patch: {
      title?: string;
      description?: string;
      priority?: PriorityLevel;
      track?: ProjectTrack;
      ownerMemberIds?: string[];
      groupIds?: string[];
      groupVisibility?: NodeGroupVisibility;
      autonomyOverride?: AutonomyLevel | null;
      dependsOn?: string[];
      promotedToCanvas?: boolean;
    }): StoredWorkNode {
    return this.projects.updateNode(nodeId, patch);
  }

  deleteNode(auth: AgentAuthContext, nodeId: string): {
    deletedNodeId: string;
    title: string;
    detachedDownstreamCount: number;
    detachedChildCount: number;
  } {
    return this.projects.deleteNode(auth, nodeId);
  }

  restoreNode(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    return this.projects.restoreNode(auth, nodeId);
  }

  assignNode(input: {
    nodeId: string;
    memberIds: string[];
    actorMemberId: string;
    mode: "assign" | "claim" | "takeover" | "triage";
  }): { node: StoredWorkNode; triageOutcome?: ReturnType<RossyService["finalizeTriage"]> } {
    return this.projects.assignNode(input);
  }

  linkSharedSubNode(input: {
    subNodeId: string;
    targetParentId: string;
    actorMemberId: string;
  }): StoredWorkNode {
    return this.projects.linkSharedSubNode(input);
  }

  unlinkSharedSubNode(input: {
    subNodeId: string;
    targetParentId: string;
  }): StoredWorkNode {
    return this.projects.unlinkSharedSubNode(input);
  }

  autoLayoutProject(projectId: string): StoredWorkNode[] {
    return this.projects.autoLayoutProject(projectId);
  }

  addNodeDependency(nodeId: string, depNodeId: string, actorMemberId = "system"): StoredWorkNode {
    return this.projects.addNodeDependency(nodeId, depNodeId, actorMemberId);
  }

  removeNodeDependency(nodeId: string, depNodeId: string, actorMemberId = "system"): StoredWorkNode {
    return this.projects.removeNodeDependency(nodeId, depNodeId, actorMemberId);
  }

  batchUpdateNodePositions(projectId: string, positions: Array<{ nodeId: string; posX: number; posY: number }>): StoredWorkNode[] {
    return this.projects.batchUpdateNodePositions(projectId, positions);
  }

  resolveRequest(input: {
    requestId: string;
    actorMemberId: string;
    replyBody?: string;
    marksNodeComplete?: boolean;
  }): { requestItem: ThreadItem; replyItem?: ThreadItem } {
    return this.projects.resolveRequest(input);
  }

  updateNodePosition(nodeId: string, posX: number, posY: number): StoredWorkNode {
    return this.projects.updateNodePosition(nodeId, posX, posY);
  }

  setManualStatusOverride(nodeId: string, memberId: string, status: InferredNodeStatus | null, reason?: string): StoredWorkNode {
    return this.projects.setManualStatusOverride(nodeId, memberId, status, reason);
  }

  upsertMember(member: Member): Member {
    return this.projects.upsertMember(member);
  }

  registerAgent(input: {
    id?: string;
    name: string;
    ownerMemberId: string;
    kind: StoredAgentIdentity["kind"];
    transport: StoredAgentIdentity["transport"];
    autonomyCap?: AutonomyLevel;
    presence?: StoredAgentIdentity["presence"];
    scopes?: AgentScope[];
    allowedProjectIds?: string[];
    webhookUrl?: string;
    webhookSecret?: string;
    reuseExisting?: boolean;
  }): StoredAgentIdentity {
    return this.projects.registerAgent(input);
  }

  updateAgentPermissions(agentId: string, patch: {
      scopes?: AgentScope[];
      allowedProjectIds?: string[];
      autonomyCap?: AutonomyLevel;
      federatedReviewEnabled?: boolean;
    }): Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret"> {
    return this.projects.updateAgentPermissions(agentId, patch);
  }

  rotateAgentToken(agentId: string): {
    agent: Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret">;
    token: string;
  } {
    return this.projects.rotateAgentToken(agentId);
  }

  revokeAgentToken(agentId: string): Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret"> {
    return this.projects.revokeAgentToken(agentId);
  }

  restoreAgentToken(agentId: string): {
    agent: Omit<StoredAgentIdentity, "token" | "tokenHash" | "webhookSecret">;
    token: string;
  } {
    return this.projects.restoreAgentToken(agentId);
  }

  recordAgentHeartbeat(agent: StoredAgentIdentity): void {
    return this.projects.recordAgentHeartbeat(agent);
  }

  listAuditLogs(options: {
      agentId?: string;
      status?: McpAuditStatus;
      limit?: number;
      memberId?: string;
      workspaceId?: string;
    } = {}) {
    return this.projects.listAuditLogs(options);
  }

  createAgentRun(input: {
    nodeId: string;
    memberId: string;
    agentId?: string;
    agentKind: AgentKind;
    mode: AgentExecutionMode;
    prompt: string;
    repoPath?: string;
    branch?: string;
    worktreePath?: string;
    runnerCli?: string;
  }): AgentExecutionRun {
    return this.projects.createAgentRun(input);
  }

  updateAgentRun(runId: string, actorMemberId: string, patch: {
      status?: AgentExecutionStatus;
      branch?: string;
      worktreePath?: string;
      runnerCli?: string;
      logTail?: string;
      summary?: string;
      error?: string;
      prUrl?: string;
      artifactId?: string;
    }): AgentExecutionRun {
    return this.projects.updateAgentRun(runId, actorMemberId, patch);
  }

  listAgentRunsForNode(nodeId: string): AgentExecutionRun[] {
    return this.projects.listAgentRunsForNode(nodeId);
  }

  createPeerGroup(actorMemberId: string, input: {
      projectId: string;
      name: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    }): ProjectGroup {
    return this.projects.createPeerGroup(actorMemberId, input);
  }

  updatePeerGroup(actorMemberId: string, groupId: string, patch: {
      name?: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    }): ProjectGroup {
    return this.projects.updatePeerGroup(actorMemberId, groupId, patch);
  }

  joinOrLeavePeerGroup(actorMemberId: string, groupId: string, mode: "join" | "leave"): ProjectGroup {
    return this.projects.joinOrLeavePeerGroup(actorMemberId, groupId, mode);
  }

  archivePeerGroup(actorMemberId: string, groupId: string, archive: boolean): ProjectGroup {
    return this.projects.archivePeerGroup(actorMemberId, groupId, archive);
  }

  assignNodeToGroup(input: {
    nodeId: string;
    groupId: string;
    actorMemberId: string;
    triggerTriage?: boolean;
  }): { node: StoredWorkNode; group: ProjectGroup } {
    return this.projects.assignNodeToGroup(input);
  }

  // ---- HandoffService Facade ----

  addNodeArtifact(input: {
    nodeId: string;
    mode: "link" | "file" | "markdown" | "text";
    title: string;
    uri?: string;
    fileName?: string;
    mimeType?: string;
    contentBase64?: string;
    content?: string;
    role?: ArtifactRole;
    logicalKey?: string;
    summary?: string;
    contractHighlights?: string[];
    handoffToMemberIds?: string[];
    uploadedByMemberId: string;
    uploadedByAgentId?: string;
  }): { node: StoredWorkNode; artifact: ArtifactRef } {
    return this.handoff.addNodeArtifact(input);
  }

  approveAgentDispatch(auth: AgentAuthContext, dispatchId: string): { dispatch: AgentDispatchItem; artifact?: ArtifactRef } {
    return this.handoff.approveAgentDispatch(auth, dispatchId);
  }

  dismissAgentDispatch(auth: AgentAuthContext, dispatchId: string): { dispatch: AgentDispatchItem } {
    return this.handoff.dismissAgentDispatch(auth, dispatchId);
  }

  approveArtifactForAgent(auth: AgentAuthContext, sourceNodeId: string, artifactId: string, targetNodeId?: string): { dispatch: AgentDispatchItem; artifact: ArtifactRef } {
    return this.handoff.approveArtifactForAgent(auth, sourceNodeId, artifactId, targetNodeId);
  }

  approveRequestForAgent(auth: AgentAuthContext, requestId: string): { dispatch: AgentDispatchItem } {
    return this.handoff.approveRequestForAgent(auth, requestId);
  }

  getPendingAgentDispatchesForMcp(auth: AgentAuthContext, opts: { projectId?: string; maxContentChars?: number } = {}) {
    return this.handoff.getPendingAgentDispatchesForMcp(auth, opts);
  }

  consumeAgentDispatchesForMcp(auth: AgentAuthContext, input: { dispatchIds: string[]; agentName?: string }): { consumedIds: string[] } {
    return this.handoff.consumeAgentDispatchesForMcp(auth, input);
  }

  acknowledgeNodeArtifact(auth: AgentAuthContext, nodeId: string, artifactId: string): { node: StoredWorkNode; artifact: ArtifactRef } {
    return this.handoff.acknowledgeNodeArtifact(auth, nodeId, artifactId);
  }

  readArtifactForMcp(auth: AgentAuthContext, input: { artifactId: string; offsetChars?: number; maxChars?: number }) {
    return this.handoff.readArtifactForMcp(auth, input);
  }

  removeNodeArtifact(nodeId: string, artifactId: string): StoredWorkNode {
    return this.handoff.removeNodeArtifact(nodeId, artifactId);
  }

  readArtifactContent(auth: AgentAuthContext, artifactId: string): { buffer: Buffer; mimeType: string; fileName: string } {
    return this.handoff.readArtifactContent(auth, artifactId);
  }

  simulateTeammateHandoff(auth: AgentAuthContext, projectId: string, options?: { locale?: RossyLocale | string }): SimulateHandoffResult {
    return this.handoff.simulateTeammateHandoff(auth, projectId, options);
  }

  clearSimulatedTeammateHandoff(auth: AgentAuthContext, projectId: string): { ok: true; removedNodeIds: string[] } {
    return this.handoff.clearSimulatedTeammateHandoff(auth, projectId);
  }

  // ---- CollaborationService Facade ----

  recoverPendingTriages(): number {
    return this.collab.recoverPendingTriages();
  }

  addComment(input: {
    nodeId: string;
    authorMemberId: string;
    authorAgentId?: string;
    body: string;
    idempotencyKey?: string;
  }): ThreadItem {
    return this.collab.addComment(input);
  }

  createRequest(input: {
    nodeId: string;
    authorMemberId: string;
    authorAgentId?: string;
    approvedByOwner?: boolean;
    body: string;
    targetMemberIds?: string[];
    priority?: PriorityLevel;
    blocking?: boolean;
    acceptanceCriteria?: string[];
    primaryParentRequestId?: string;
    linkedParentRequestIds?: string[];
    groundedInEventIds?: string[];
    chainDepth?: number;
    idempotencyKey?: string;
    autoScheduleTriage?: boolean;
  }): ThreadItem {
    return this.collab.createRequest(input);
  }

  submitOwnershipVote(input: {
    requestId: string;
    agentId: string;
    ownerMemberId: string;
    verdict: OwnershipVerdict;
    confidence: number;
    suggestedScope?: string;
    reason: string;
  }): { vote: OwnershipVote; finalized?: ReturnType<RossyService["finalizeTriage"]> } {
    return this.collab.submitOwnershipVote(input);
  }

  finalizeTriage(requestId: string) {
    return this.collab.finalizeTriage(requestId);
  }

  resolveElicitation(input: {
    elicitationId: string;
    resolvedByMemberId: string;
    assignedMemberIds?: string[];
    splitPlan?: Array<{ memberId: string; scope: string }>;
    note?: string;
  }): UnifiedElicitation {
    return this.collab.resolveElicitation(input);
  }

  submitAgentAction(input: {
    nodeId: string;
    agentId: string;
    ownerMemberId: string;
    actionType: "reply" | "request" | "reply_and_request";
    inReplyToRequestId?: string;
    replyBody?: string;
    completionPercent?: number;
    marksNodeComplete?: boolean;
    evidence?: string[];
    proposedRequests?: ProposedDownstreamRequest[];
    confidence: number;
    questionsForOwner?: string[];
    riskFlags?: RiskFlag[];
    baseThreadVersion: number;
    chainDepth?: number;
    idempotencyKey: string;
  }) {
    return this.collab.submitAgentAction(input);
  }

  decidePrivateDraft(input: {
    draftId: string;
    actorMemberId: string;
    decision: "approve" | "dismiss";
    editedReplyBody?: string;
    ownerAnswerNote?: string;
    editedRequests?: ProposedDownstreamRequest[];
  }) {
    return this.collab.decidePrivateDraft(input);
  }

  reportProgress(input: {
    nodeId: string;
    authorMemberId: string;
    authorAgentId?: string;
    completionPercent: number;
    summary: string;
    blockingIssue?: string;
    worktree?: Omit<WorktreeSnapshot, "agentId" | "ownerMemberId" | "nodeId" | "updatedAt">;
  }): { conflicts: FileConflictAdvisory[] } {
    return this.collab.reportProgress(input);
  }

  upsertWorktreeTelemetry(snapshot: WorktreeSnapshot): FileConflictAdvisory[] {
    return this.collab.upsertWorktreeTelemetry(snapshot);
  }

  simulateMultiAgentTriage(requestId: string) {
    return this.collab.simulateMultiAgentTriage(requestId);
  }

  // ---- GitHubService Facade ----

  resolveNodeForPrSync(branch: string, title?: string, nodeId?: string): StoredWorkNode | undefined {
    return this.github.resolveNodeForPrSync(branch, title, nodeId);
  }

  syncGitHubPr(input: {
    nodeId?: string;
    branch: string;
    repoName?: string;
    worktreePath?: string;
    ownerMemberId?: string;
    agentId?: string;
    changedFiles?: string[];
    latestCommit?: string;
    githubPr: GitHubPrInfo;
  }): {
    matched: boolean;
    nodeId?: string;
    automatedAction?: string;
    conflicts: FileConflictAdvisory[];
  } {
    return this.github.syncGitHubPr(input);
  }

  handleGitHubWebhook(input: {
    eventName: string;
    signature256?: string;
    rawBody: string;
    payload: Record<string, unknown>;
    secret?: string;
  }): { handled: boolean; action: string; nodeId?: string } {
    return this.github.handleGitHubWebhook(input);
  }

  // ---- McpService Facade ----

  readMcpResource(uri: string, auth: AgentAuthContext): unknown {
    return this.mcp.readMcpResource(uri, auth);
  }

  getMcpPrompt(name: string, args: Record<string, unknown>): { description: string; messages: Array<{ role: "user"; content: { type: "text"; text: string } }> } {
    return this.mcp.getMcpPrompt(name, args);
  }

  executeMcpTool(toolName: string, args: Record<string, unknown>, auth: AgentAuthContext): unknown {
    return this.mcp.executeMcpTool(toolName, args, auth);
  }

  handleMcpJsonRpc(body: Record<string, unknown>, auth: AgentAuthContext) {
    return this.mcp.handleMcpJsonRpc(body, auth);
  }

  // ---- AuthWorkspaceService Facade ----

  getAuthStatus(): {
    authMode: "strict" | "demo";
    initialized: boolean;
    requiresBootstrapToken: boolean;
    publicSignupEnabled: boolean;
    emailVerificationRequired: boolean;
    passwordResetEnabled: boolean;
    githubOAuthEnabled: boolean;
    turnstileSiteKey?: string;
    antiAbuseChallengeRequired: boolean;
    workspace: Workspace | null;
    demoAccounts?: Array<{
      memberId: string;
      email: string;
      displayName: string;
      workspaceRole: WorkspaceRole;
      defaultPassword: string;
    }>;
  } {
    return this.auth.getAuthStatus();
  }

  isGitHubOAuthEnabled(): boolean {
    return this.auth.isGitHubOAuthEnabled();
  }

  resolveGitHubCallbackUrl(requestOrigin?: string): string {
    return this.auth.resolveGitHubCallbackUrl(requestOrigin);
  }

  getAllowedReturnOrigins(requestOrigin?: string): string[] {
    return this.auth.getAllowedReturnOrigins(requestOrigin);
  }

  startGitHubOAuth(input: {
    inviteCode?: string;
    locale?: string;
    returnOrigin: string;
    redirectUri: string;
  }): { authorizeUrl: string; state: string } {
    return this.auth.startGitHubOAuth(input);
  }

  verifyGitHubOAuthState(rawState: string | null | undefined): { ok: true; payload: GitHubOAuthStatePayload } | { ok: false; reason: string } {
    return this.auth.verifyGitHubOAuthState(rawState);
  }

  async loginOrRegisterWithGithub(input: {
    githubId: string;
    login: string;
    name: string;
    email: string;
    emailVerified?: boolean;
    inviteCode?: string;
    locale?: RossyLocale | string;
    deviceLabel?: string;
    remoteIp?: string;
  }): Promise<{
    user: AuthenticatedUser;
    sessionToken: string;
    isNewUser: boolean;
    project?: Project;
  }> {
    return await this.auth.loginOrRegisterWithGithub(input);
  }

  async completeGitHubOAuthCallback(input: {
    code: string;
    statePayload: GitHubOAuthStatePayload;
    remoteIp?: string;
  }): Promise<{ exchangeCode: string; isNewUser: boolean }> {
    return await this.auth.completeGitHubOAuthCallback(input);
  }

  exchangeGitHubAuthCode(code: string): {
    sessionToken: string;
    user: AuthenticatedUser;
    isNewUser: boolean;
    project?: Project;
  } {
    return this.auth.exchangeGitHubAuthCode(code);
  }

  getAdminMetrics(nowIso = new Date().toISOString()): AdminFunnelMetricsSnapshot & {
    generatedAt: string;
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
  } {
    return this.auth.getAdminMetrics(nowIso);
  }

  async sendTestEmailQuotaAlert(nowIso = new Date().toISOString()): Promise<{
    ok: boolean;
    sentTodayUtc: number;
    dailyLimit: number;
    alertThreshold: number;
    utilizationPercent: number;
    channels: {
      webhook: { configured: boolean; ok?: boolean; error?: string };
      email: { configured: boolean; ok?: boolean; error?: string };
    };
  }> {
    return await this.auth.sendTestEmailQuotaAlert(nowIso);
  }

  authenticateSessionToken(rawToken: string): AuthenticatedUser | undefined {
    return this.auth.authenticateSessionToken(rawToken);
  }

  bootstrapWorkspace(input: {
    workspaceName: string;
    workspaceDescription?: string;
    displayName: string;
    email: string;
    password: string;
    bootstrapToken?: string;
    initialProjectName?: string;
    deviceLabel?: string;
    precomputedPasswordHash?: string;
  }): { user: AuthenticatedUser; sessionToken: string; project: Project } {
    return this.auth.bootstrapWorkspace(input);
  }

  registerPublicWorkspace(input: {
    workspaceName?: string;
    workspaceDescription?: string;
    displayName?: string;
    email: string;
    password: string;
    initialProjectName?: string;
    seedStarterNodes?: boolean;
    deviceLabel?: string;
    verificationCode?: string;
    verifiedCodeId?: string;
    precomputedPasswordHash?: string;
    locale?: RossyLocale | string;
    githubId?: string;
    githubLogin?: string;
    skipEmailVerification?: boolean;
  }): { user: AuthenticatedUser; sessionToken: string; project: Project } {
    return this.auth.registerPublicWorkspace(input);
  }

  async bootstrapWorkspaceAsync(input: {
    workspaceName: string;
    workspaceDescription?: string;
    displayName: string;
    email: string;
    password: string;
    bootstrapToken?: string;
    initialProjectName?: string;
    deviceLabel?: string;
  }): Promise<{ user: AuthenticatedUser; sessionToken: string; project: Project }> {
    return await this.auth.bootstrapWorkspaceAsync(input);
  }

  async registerPublicWorkspaceAsync(input: {
    workspaceName?: string;
    workspaceDescription?: string;
    displayName?: string;
    email: string;
    password: string;
    initialProjectName?: string;
    seedStarterNodes?: boolean;
    deviceLabel?: string;
    verificationCode?: string;
    turnstileToken?: string;
    honeypot?: string;
    remoteIp?: string;
    locale?: RossyLocale | string;
  }): Promise<{ user: AuthenticatedUser; sessionToken: string; project: Project }> {
    return await this.auth.registerPublicWorkspaceAsync(input);
  }

  issueAuthChallenge(): AuthChallenge {
    return this.auth.issueAuthChallenge();
  }

  async sendEmailVerificationCode(input: {
    email: string;
    purpose: EmailVerificationPurpose;
    turnstileToken?: string;
    challengeProof?: Partial<AuthChallengeProof>;
    honeypot?: string;
    remoteIp?: string;
    locale?: RossyLocale | string;
  }): Promise<{
    ok: true;
    cooldownSeconds: number;
    expiresInMinutes: number;
    message: string;
  }> {
    return await this.auth.sendEmailVerificationCode(input);
  }

  async resetPasswordWithCodeAsync(input: {
    email: string;
    code: string;
    newPassword: string;
  }): Promise<{ ok: true; revokedSessions: number }> {
    return await this.auth.resetPasswordWithCodeAsync(input);
  }

  async changePasswordAsync(input: {
    memberId: string;
    currentSessionId?: string;
    currentPassword: string;
    newPassword: string;
  }): Promise<{ ok: true; revokedOtherSessions: number }> {
    return await this.auth.changePasswordAsync(input);
  }

  loginWithPassword(input: {
    email: string;
    password: string;
    deviceLabel?: string;
  }): { user: AuthenticatedUser; sessionToken: string } {
    return this.auth.loginWithPassword(input);
  }

  async loginWithPasswordAsync(input: {
    email: string;
    password: string;
    deviceLabel?: string;
  }): Promise<{ user: AuthenticatedUser; sessionToken: string }> {
    return await this.auth.loginWithPasswordAsync(input);
  }

  previewInvite(inviteCode: string): {
    valid: boolean;
    code: string;
    workspaceName?: string;
    role?: WorkspaceRole;
    projectCount?: number;
    expiresAt?: string;
    reason?: string;
  } {
    return this.auth.previewInvite(inviteCode);
  }

  joinWithInvite(input: {
    inviteCode: string;
    email: string;
    password: string;
    displayName: string;
    roles?: string[];
    keywords?: string[];
    summary?: string;
    defaultAutonomy?: AutonomyLevel;
    deviceLabel?: string;
    precomputedPasswordHash?: string;
    locale?: RossyLocale | string;
    githubId?: string;
    githubLogin?: string;
  }): { user: AuthenticatedUser; sessionToken: string } {
    return this.auth.joinWithInvite(input);
  }

  async joinWithInviteAsync(input: {
    inviteCode: string;
    email: string;
    password: string;
    displayName: string;
    roles?: string[];
    keywords?: string[];
    summary?: string;
    defaultAutonomy?: AutonomyLevel;
    deviceLabel?: string;
  }): Promise<{ user: AuthenticatedUser; sessionToken: string }> {
    return await this.auth.joinWithInviteAsync(input);
  }

  logoutSession(sessionId?: string): void {
    return this.auth.logoutSession(sessionId);
  }

  updateMyProfile(memberId: string, patch: {
      displayName?: string;
      githubLogin?: string | null;
      defaultAutonomy?: AutonomyLevel;
      manifest?: Partial<Member["manifest"]>;
    }): Member {
    return this.auth.updateMyProfile(memberId, patch);
  }

  createWorkspaceInvite(actorMemberId: string, input: {
      role?: WorkspaceRole;
      projectIds?: string[];
      maxUses?: number;
      expiresInHours?: number;
    }): WorkspaceInvite {
    return this.auth.createWorkspaceInvite(actorMemberId, input);
  }

  revokeWorkspaceInvite(actorMemberId: string, code: string): WorkspaceInvite {
    return this.auth.revokeWorkspaceInvite(actorMemberId, code);
  }

  updateMemberWorkspaceRole(actorMemberId: string, targetMemberId: string, role: WorkspaceRole): Member {
    return this.auth.updateMemberWorkspaceRole(actorMemberId, targetMemberId, role);
  }

  updateProjectGovernance(actorMemberId: string, projectId: string, patch: { adminMemberIds?: string[]; memberIds?: string[] }): Project {
    return this.auth.updateProjectGovernance(actorMemberId, projectId, patch);
  }

  updateWorkspaceSettings(actorMemberId: string, patch: {
      name?: string;
      description?: string;
      autonomyCap?: AutonomyLevel | null;
    }): Workspace {
    return this.auth.updateWorkspaceSettings(actorMemberId, patch);
  }

  listMyUserSessions(memberId: string, currentSessionId?: string): UserSessionInfo[] {
    return this.auth.listMyUserSessions(memberId, currentSessionId);
  }

  revokeMyUserSession(
    memberId: string,
    targetSessionId: string,
    currentSessionId?: string,
  ): { ok: true; revoked: boolean } {
    return this.auth.revokeMyUserSession(memberId, targetSessionId, currentSessionId);
  }

  revokeOtherUserSessions(
    memberId: string,
    currentSessionId?: string,
  ): { ok: true; revokedCount: number } {
    return this.auth.revokeOtherUserSessions(memberId, currentSessionId);
  }

  getSecurityPosture(): {
    authMode: "strict" | "demo";
    publicSignupEnabled: boolean;
    githubOAuthEnabled: boolean;
    githubWebhookConfigured: boolean;
    secretEncryptionKeyConfigured: boolean;
    allowPrivateLlmHosts: boolean;
    trialLlmAvailable: boolean;
  } {
    const flags = this.coordinator.getRuntimeFlags();
    return {
      authMode: this.authMode,
      publicSignupEnabled: this.publicSignupEnabled,
      githubOAuthEnabled: this.isGitHubOAuthEnabled(),
      githubWebhookConfigured: Boolean(process.env.ROSSY_GITHUB_WEBHOOK_SECRET?.trim()),
      secretEncryptionKeyConfigured: Boolean(process.env.ROSSY_SECRET_ENCRYPTION_KEY?.trim()),
      allowPrivateLlmHosts: flags.allowPrivateLlmHosts,
      trialLlmAvailable: flags.trialLlmAvailable,
    };
  }

  updateProjectSettings(actorMemberId: string, projectId: string, patch: {
      name?: string;
      description?: string;
      defaultTrack?: ProjectTrack;
      maxAutoHops?: number;
      autoGraphFromBlockingRequest?: boolean;
      repoUrls?: string[];
      collabPolicy?: Partial<ProjectCollabPolicy>;
    }): Project {
    return this.auth.updateProjectSettings(actorMemberId, projectId, patch);
  }

  archiveProject(actorMemberId: string, projectId: string, archived: boolean): Project {
    return this.auth.archiveProject(actorMemberId, projectId, archived);
  }

  deleteProject(actorMemberId: string, projectId: string): { deletedProjectId: string; removedNodeIds: string[] } {
    return this.auth.deleteProject(actorMemberId, projectId);
  }

  // ---- GraphChangeSetService Facade ----

  isGraphChangeSetsEnabled(): boolean {
    return this.graph.isGraphChangeSetsEnabled();
  }

  sweepStaleChangeSets(): void {
    return this.graph.sweepStaleChangeSets();
  }

  addNodeRelated(auth: AgentAuthContext, nodeId: string, relatedNodeId: string): StoredWorkNode {
    return this.graph.addNodeRelated(auth, nodeId, relatedNodeId);
  }

  removeNodeRelated(auth: AgentAuthContext, nodeId: string, relatedNodeId: string): StoredWorkNode {
    return this.graph.removeNodeRelated(auth, nodeId, relatedNodeId);
  }

  flagWrongEdge(auth: AgentAuthContext, nodeId: string, depNodeId: string, reason?: string): StoredWorkNode {
    return this.graph.flagWrongEdge(auth, nodeId, depNodeId, reason);
  }

  declinePendingOwner(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    return this.graph.declinePendingOwner(auth, nodeId);
  }

  getGraphContext(auth: AgentAuthContext, input: {
      projectId: string;
      groupId?: string;
      includeCompleted?: boolean;
      focusNodeId?: string;
    }): {
    graphVersion: number;
    groups: Array<{ id: string; name: string }>;
    members: Array<{ id: string; displayName: string; roles: string[]; keywords: string[] }>;
    nodes: Array<{
      id: string;
      title: string;
      track: ProjectTrack;
      priority: PriorityLevel;
      status: InferredNodeStatus;
      ownerMemberIds: string[];
      pendingOwnerMemberIds: string[];
      groupIds: string[];
      parentId: string | null;
      dependsOn: string[];
      relatedTo: string[];
      artifacts: Array<ReturnType<HandoffService["formatHandoffArtifactDigest"]>>;
      upstreamHandoffArtifacts: Array<ReturnType<HandoffService["formatHandoffArtifactDigest"]>>;
    }>;
    truncated: boolean;
    guidance: string;
  } {
    return this.graph.getGraphContext(auth, input);
  }

  listGraphChangeSetsForViewer(auth: AgentAuthContext, projectId: string, options: { statuses?: GraphChangeSetStatus[]; mineOnly?: boolean; limit?: number } = {}): GraphChangeSet[] {
    return this.graph.listGraphChangeSetsForViewer(auth, projectId, options);
  }

  getGraphChangeSetForViewer(auth: AgentAuthContext, changeSetId: string): GraphChangeSet {
    return this.graph.getGraphChangeSetForViewer(auth, changeSetId);
  }

  proposeGraphChangeSet(auth: AgentAuthContext, input: {
      projectId: string;
      source: GraphChangeSetSource;
      summary: string;
      ops: GraphOp[];
      perOpConfidence: number[];
      groundedInEventIds?: string[];
      groundedInArtifactIds?: string[];
      baseGraphVersion?: number;
      idempotencyKey?: string;
    }): {
    changeSet: GraphChangeSet;
    changeSetId: string;
    status: GraphChangeSetStatus;
    reviewerMemberIds: string[];
    validationIssues: GraphOpValidationIssue[];
    approvals: GraphOpApproval[];
    hint: string;
  } {
    return this.graph.proposeGraphChangeSet(auth, input);
  }

  applyGraphChangeSet(auth: AgentAuthContext, changeSetId: string, input: {
      acceptedOpIndexes?: number[];
      opOverrides?: Record<number, Record<string, unknown>>;
      acknowledgeNewWarnings?: boolean;
    } = {}): {
    changeSet: GraphChangeSet;
    batchId: string | null;
    idMap: Record<string, string>;
    createdNodes: StoredWorkNode[];
    awaitingOps: number[];
    skippedUnauthorizedOps: number[];
  } {
    return this.graph.applyGraphChangeSet(auth, changeSetId, input);
  }

  rejectGraphChangeSet(auth: AgentAuthContext, changeSetId: string, input: { opIndexes?: number[]; reason?: string } = {}): GraphChangeSet {
    return this.graph.rejectGraphChangeSet(auth, changeSetId, input);
  }

  revertGraphChangeSet(auth: AgentAuthContext, changeSetId: string, input: { batchId?: string; mode?: "full" | "partial" } = {}): {
    changeSet: GraphChangeSet;
    revertedOpIndexes: number[];
    conflicts?: Array<{ nodeId: string; title: string; reason: string }>;
  } {
    return this.graph.revertGraphChangeSet(auth, changeSetId, input);
  }

  getGraphMetrics(auth: AgentAuthContext, projectId: string, days = 28): GraphMetricsSummary {
    return this.graph.getGraphMetrics(auth, projectId, days);
  }

  // ---- ChatBotService Facade ----

  createProjectChatBot(auth: AgentAuthContext, projectId: string, input: {
      platform: ChatBotPlatform;
      name: string;
      webhookUrl: string;
      secret?: string;
      events?: ChatBotEventType[];
      enabled?: boolean;
    }): ProjectChatBotChannel {
    return this.chatBots.createProjectChatBot(auth, projectId, input);
  }

  updateProjectChatBot(auth: AgentAuthContext, projectId: string, botId: string, input: {
      platform?: ChatBotPlatform;
      name?: string;
      webhookUrl?: string;
      secret?: string;
      clearSecret?: boolean;
      events?: ChatBotEventType[];
      enabled?: boolean;
    }): ProjectChatBotChannel {
    return this.chatBots.updateProjectChatBot(auth, projectId, botId, input);
  }

  deleteProjectChatBot(auth: AgentAuthContext, projectId: string, botId: string): { ok: true } {
    return this.chatBots.deleteProjectChatBot(auth, projectId, botId);
  }

  async testProjectChatBot(auth: AgentAuthContext, projectId: string, botId: string, baseUrlOverride?: string): Promise<ChatBotSendResult> {
    return await this.chatBots.testProjectChatBot(auth, projectId, botId, baseUrlOverride);
  }

  async pushWeeklyReportToChatBots(auth: AgentAuthContext, projectId: string, input: {
      title: string;
      headline: string;
      summary: string;
      botIds?: string[];
    }, baseUrlOverride?: string): Promise<{
    deliveredCount: number;
    failedCount: number;
    results: Array<{ botId: string; name: string; platform: ChatBotPlatform; ok: boolean; error?: string }>;
  }> {
    return await this.chatBots.pushWeeklyReportToChatBots(auth, projectId, input, baseUrlOverride);
  }

  // ---- CollaborationIntelService Facade (Leases, Lore, Sessions, Steering, Presence, Efficiency) ----

  reserveFiles(...args: Parameters<CollaborationIntelService["reserveFiles"]>) {
    return this.intel.reserveFiles(...args);
  }

  releaseFileLease(...args: Parameters<CollaborationIntelService["releaseFileLease"]>) {
    return this.intel.releaseFileLease(...args);
  }

  listActiveFileLeases(...args: Parameters<CollaborationIntelService["listActiveFileLeases"]>) {
    return this.intel.listActiveFileLeases(...args);
  }

  listProjectLore(...args: Parameters<CollaborationIntelService["listProjectLore"]>) {
    return this.intel.listProjectLore(...args);
  }

  createProjectLore(...args: Parameters<CollaborationIntelService["createProjectLore"]>) {
    return this.intel.createProjectLore(...args);
  }

  updateProjectLore(...args: Parameters<CollaborationIntelService["updateProjectLore"]>) {
    return this.intel.updateProjectLore(...args);
  }

  deleteProjectLore(...args: Parameters<CollaborationIntelService["deleteProjectLore"]>) {
    return this.intel.deleteProjectLore(...args);
  }

  upsertAgentSession(...args: Parameters<CollaborationIntelService["upsertAgentSession"]>) {
    return this.intel.upsertAgentSession(...args);
  }

  reviewAgentSessionPlan(...args: Parameters<CollaborationIntelService["reviewAgentSessionPlan"]>) {
    return this.intel.reviewAgentSessionPlan(...args);
  }

  dismissAgentSession(...args: Parameters<CollaborationIntelService["dismissAgentSession"]>) {
    return this.intel.dismissAgentSession(...args);
  }

  createSteeringDirective(...args: Parameters<CollaborationIntelService["createSteeringDirective"]>) {
    return this.intel.createSteeringDirective(...args);
  }

  acknowledgeSteeringDirective(
    ...args: Parameters<CollaborationIntelService["acknowledgeSteeringDirective"]>
  ) {
    return this.intel.acknowledgeSteeringDirective(...args);
  }

  dismissSteeringDirective(
    ...args: Parameters<CollaborationIntelService["dismissSteeringDirective"]>
  ) {
    return this.intel.dismissSteeringDirective(...args);
  }

  heartbeatPresence(...args: Parameters<CollaborationIntelService["heartbeatPresence"]>) {
    return this.intel.heartbeatPresence(...args);
  }

  listProjectPresence(...args: Parameters<CollaborationIntelService["listProjectPresence"]>) {
    return this.intel.listProjectPresence(...args);
  }

  getProjectEfficiencyMetrics(
    ...args: Parameters<CollaborationIntelService["getProjectEfficiencyMetrics"]>
  ) {
    return this.intel.getProjectEfficiencyMetrics(...args);
  }

  // ---- Built-in Coordinator Agent (Rossy Steward) Facade ----

  getCoordinatorSettings(...args: Parameters<CoordinatorService["getSettings"]>) {
    return this.coordinator.getSettings(...args);
  }

  updateCoordinatorSettings(...args: Parameters<CoordinatorService["updateSettings"]>) {
    return this.coordinator.updateSettings(...args);
  }

  testCoordinatorConnection(...args: Parameters<CoordinatorService["testConnection"]>) {
    return this.coordinator.testConnection(...args);
  }

  exchangeCoordinatorOpenRouterPkce(
    ...args: Parameters<CoordinatorService["exchangeOpenRouterPkce"]>
  ) {
    return this.coordinator.exchangeOpenRouterPkce(...args);
  }

  detectCoordinatorLocalOllama(...args: Parameters<CoordinatorService["detectLocalOllama"]>) {
    return this.coordinator.detectLocalOllama(...args);
  }

  listCoordinatorProposals(...args: Parameters<CoordinatorService["listProposals"]>) {
    return this.coordinator.listProposals(...args);
  }

  resolveCoordinatorProposal(...args: Parameters<CoordinatorService["resolveProposal"]>) {
    return this.coordinator.resolveProposal(...args);
  }

  listCoordinatorRuns(...args: Parameters<CoordinatorService["listRuns"]>) {
    return this.coordinator.listRuns(...args);
  }

  getCoordinatorHealthMetrics(...args: Parameters<CoordinatorService["getHealthMetrics"]>) {
    return this.coordinator.getHealthMetrics(...args);
  }

  triggerCoordinatorManualCheck(...args: Parameters<CoordinatorService["triggerManualCheck"]>) {
    return this.coordinator.triggerManualCheck(...args);
  }

  listCoordinationTickets(...args: Parameters<CoordinatorService["listCoordinationTickets"]>) {
    return this.coordinator.listCoordinationTickets(...args);
  }

  submitCoordinationAssessment(
    ...args: Parameters<CoordinatorService["submitCoordinationAssessment"]>
  ) {
    return this.coordinator.submitCoordinationAssessment(...args);
  }

  requestCoordinatorAgentReview(
    ...args: Parameters<CoordinatorService["requestAgentReviewForProposal"]>
  ) {
    return this.coordinator.requestAgentReviewForProposal(...args);
  }

  forceConvergeCoordinationTicket(
    ...args: Parameters<CoordinatorService["forceConvergeTicket"]>
  ) {
    return this.coordinator.forceConvergeTicket(...args);
  }

  claimLocalEvalForTicket(
    ...args: Parameters<CoordinatorService["claimLocalEvalForTicket"]>
  ) {
    return this.coordinator.claimLocalEvalForTicket(...args);
  }

  releaseLocalEvalForTicket(
    ...args: Parameters<CoordinatorService["releaseLocalEvalForTicket"]>
  ) {
    return this.coordinator.releaseLocalEvalForTicket(...args);
  }
}
