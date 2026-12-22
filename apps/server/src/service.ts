import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  CHANGESET_STALE_AFTER_DAYS,
  DEFAULT_AGENT_SCOPES,
  MAX_AGENT_PROPOSALS_PER_HOUR,
  MAX_PENDING_CHANGESETS_PER_PROJECT,
  REQUEST_MATCH_THRESHOLD,
  REQUEST_PARENT_MATCH_THRESHOLD,
  UNDO_WINDOW_MS,
  agentHasScope,
  aggregateOwnershipVotes,
  applyAllowedOpOverride,
  canArchivePeerGroup,
  canEditPeerGroup,
  canViewNode,
  canViewProject,
  computeIncrementalLayout,
  computeOpApprovals,
  computeReviewerMemberIds,
  computeTextSimilarity,
  deriveNodeStatus,
  detectWorktreeConflicts,
  evaluateActionGate,
  evaluateAgentAccess,
  findSimilarNodes,
  getAllParentIds,
  inferPriorityFromText,
  inferTrackForMember,
  isProjectAdmin,
  isWorkspaceAdmin,
  memberCanSatisfyGroup,
  recommendMembersForNode,
  requiredScopeForMcpResource,
  requiredScopeForMcpTool,
  resolveOpRefsWithIdMap,
  validateGraphChangeSet,
  validateSubNodeCreation,
  wouldCreateDependencyCycle,
  wouldCreateParentCycle,
  type AgentDispatchItem,
  type AgentDispatchStatus,
  type AgentExecutionMode,
  type AgentExecutionRun,
  type AgentExecutionStatus,
  type AgentKind,
  type AgentScope,
  type ArtifactProvider,
  type ArtifactRef,
  type ArtifactRole,
  type AuthenticatedUser,
  type AutonomyLevel,
  type ChatBotEventType,
  type ChatBotPlatform,
  type DerivedNodeState,
  type EdgeOriginRecord,
  type EdgeOriginType,
  type FileConflictAdvisory,
  type GitHubPrInfo,
  type GraphApplyBatch,
  type GraphChangeSet,
  type GraphChangeSetSource,
  type GraphChangeSetStatus,
  type GraphChangeSetUndoRecord,
  type GraphEdgeKind,
  type GraphMetricsSummary,
  type GraphOp,
  type GraphOpApproval,
  type GraphOpOverride,
  type GraphOpState,
  type GraphOpValidationIssue,
  type GroupColor,
  type InferredNodeStatus,
  type McpAuditLogEntry,
  type McpAuditStatus,
  type Member,
  type MemberAssignRecommendation,
  type NodeGroupVisibility,
  type OwnershipVerdict,
  type OwnershipVote,
  type PriorityLevel,
  type PrivateDraft,
  type Project,
  type ProjectChatBotChannel,
  type ProjectGroup,
  type ProjectTrack,
  type ProposedDownstreamRequest,
  type RiskFlag,
  type SimilarItemMatch,
  type SimulateHandoffResult,
  type ThreadItem,
  type UnifiedElicitation,
  type Workspace,
  type WorkspaceInvite,
  type WorkspaceRole,
  type WorktreeSnapshot,
} from "../../../packages/protocol/src/index.ts";
import {
  ROSSY_MCP_PROMPTS,
  ROSSY_MCP_RESOURCES,
  ROSSY_MCP_RESOURCE_TEMPLATES,
  ROSSY_MCP_TOOLS,
} from "../../../packages/mcp-server/src/tools.ts";
import {
  createSignedAuthChallenge,
  generateInviteCode,
  generateNumericOtpCode,
  generateUserSessionToken,
  hashPassword,
  hashPasswordAsync,
  hashSessionToken,
  hashVerificationCode,
  normalizeEmail,
  verifyAuthChallengeProof,
  verifyPassword,
  verifyPasswordAsync,
  verifyVerificationCodeHash,
  type AuthChallenge,
  type AuthChallengeProof,
} from "./auth.ts";
import {
  createTurnstileVerifier,
  normalizeLocale,
  ResendEmailSender,
  type EmailSender,
  type EmailVerificationPurpose,
  type RossyLocale,
  type TurnstileVerifier,
} from "./email.ts";
import {
  GitHubHttpOAuthClient,
  GitHubOAuthSessionManager,
  type GitHubOAuthClient,
  type GitHubOAuthStatePayload,
} from "./githubOAuth.ts";
import { DEMO_DEFAULT_PASSWORD } from "./seed.ts";
import type { RealtimeHub } from "./realtime.ts";
import type {
  AdminFunnelMetricsSnapshot,
  RossyStore,
  StoredAgentIdentity,
  StoredProjectChatBot,
  StoredWorkNode,
  WebhookDeliveryLog,
} from "./store.ts";
import {
  dispatchProjectChatBots,
  sendChatBotNotification,
  type ChatBotSendResult,
} from "./chatBots.ts";
import { dispatchAgentWebhooks, validateWebhookUrl, type WebhookUrlPolicy } from "./webhooks.ts";
import type { RealtimeMessage } from "./realtime.ts";

export interface EnrichedWorkNode extends StoredWorkNode {
  derivedState: DerivedNodeState;
}

export interface ProjectSnapshot {
  workspace?: Workspace;
  project: Project;
  members: Member[];
  groups: ProjectGroup[];
  agents: Array<Omit<StoredAgentIdentity, "token" | "webhookSecret">>;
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
  pendingGraphChangeSets: GraphChangeSet[];
  edgeOrigins: EdgeOriginRecord[];
}

export interface AgentAuthContext {
  memberId: string;
  agentId?: string;
  sessionId?: string;
  principalKind?: "user_session" | "agent_token" | "demo_fallback";
}

export class RossyService {
  readonly store: RossyStore;
  readonly realtime: RealtimeHub;
  private readonly triageTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private staleTimer?: ReturnType<typeof setInterval>;
  private publicBaseUrlHint?: string;

  setPublicBaseUrlHint(rawOrigin?: string): void {
    if (!rawOrigin) return;
    try {
      const u = new URL(rawOrigin.trim());
      if (u.protocol === "http:" || u.protocol === "https:") {
        this.publicBaseUrlHint = u.origin;
      }
    } catch {
      // ignore invalid origin hints
    }
  }

  private resolvePublicBaseUrl(override?: string): string | undefined {
    const raw = (override || process.env.ROSSY_PUBLIC_URL || this.publicBaseUrlHint || "").trim();
    if (!raw) return undefined;
    return raw.replace(/\/+$/, "");
  }

  private buildNodeDeepLink(projectId: string, nodeId?: string, baseOverride?: string): string | undefined {
    const base = this.resolvePublicBaseUrl(baseOverride);
    if (!base) return undefined;
    if (nodeId) {
      return `${base}/?project=${encodeURIComponent(projectId)}&node=${encodeURIComponent(nodeId)}`;
    }
    return `${base}/?project=${encodeURIComponent(projectId)}`;
  }

  private sanitizeChatBotChannel(
    bot: StoredProjectChatBot,
    canSeeFullUrl: boolean,
  ): ProjectChatBotChannel {
    let displayUrl = bot.webhookUrl;
    if (!canSeeFullUrl) {
      try {
        const u = new URL(bot.webhookUrl);
        displayUrl = `${u.origin}/••••••`;
      } catch {
        displayUrl = "已配置（仅管理员可见完整地址）";
      }
    }
    return {
      id: bot.id,
      projectId: bot.projectId,
      platform: bot.platform,
      name: bot.name,
      webhookUrl: displayUrl,
      hasSecret: Boolean(bot.secret),
      events: bot.events,
      enabled: bot.enabled,
      ...(bot.lastStatus ? { lastStatus: bot.lastStatus } : {}),
      ...(bot.lastError ? { lastError: bot.lastError } : {}),
      ...(bot.lastDeliveredAt ? { lastDeliveredAt: bot.lastDeliveredAt } : {}),
      createdByMemberId: bot.createdByMemberId,
      createdAt: bot.createdAt,
      updatedAt: bot.updatedAt,
    };
  }
  private readonly sseTickets = new Map<
    string,
    { auth: AgentAuthContext; projectId?: string; expiresAt: number }
  >();
  private readonly agentHeartbeatTouchMs = new Map<string, number>();
  readonly defaultTriageWindowMs: number;
  readonly authMode: "strict" | "demo";
  readonly bootstrapToken?: string;
  readonly publicSignupEnabled: boolean;
  readonly emailVerificationEnabled: boolean;
  readonly turnstileSiteKey?: string;
  private readonly emailSender: EmailSender;
  private readonly verifyTurnstile: TurnstileVerifier;
  private readonly turnstileRequired: boolean;
  readonly antiAbuseChallengeRequired: boolean;
  readonly antiAbuseChallengeDifficulty: number;
  private readonly challengeSecret: string;
  private readonly usedChallengeIds = new Map<string, number>();
  readonly maxTotalWorkspaces: number;
  readonly maxProjectsPerWorkspace: number;
  readonly maxNodesPerProject: number;
  readonly maxUploadBytesPerWorkspace: number;
  private readonly githubOAuth: GitHubOAuthClient;
  private readonly githubOAuthSessions: GitHubOAuthSessionManager;
  readonly resendDailyLimit: number;
  readonly resendAlertThreshold: number;
  private readonly adminAlertWebhookUrl?: string;
  private readonly adminAlertEmail?: string;
  private readonly adminAlertWebhookSender?: (
    url: string,
    payload: Record<string, unknown>,
  ) => Promise<void>;
  private lastQuotaAlertUtcDate?: string;

  constructor(
    store: RossyStore,
    realtime: RealtimeHub,
    options: {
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
    } = {},
  ) {
    this.store = store;
    this.realtime = realtime;
    this.defaultTriageWindowMs = options.triageWindowMs ?? 4500;
    this.authMode =
      options.authMode ??
      (process.env.ROSSY_AUTH_MODE === "strict" ? "strict" : "demo");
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
    const envNum = (key: string, fallback: number): number => {
      const v = Number(process.env[key]);
      return Number.isFinite(v) && v > 0 ? Math.floor(v) : fallback;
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
    this.resendDailyLimit =
      options.resendDailyLimit ?? envNum("ROSSY_RESEND_DAILY_LIMIT", 100);
    this.resendAlertThreshold =
      options.resendAlertThreshold ?? envNum("ROSSY_RESEND_ALERT_THRESHOLD", 80);
    const alertWebhookRaw = (
      options.adminAlertWebhookUrl ??
      process.env.ROSSY_ADMIN_ALERT_WEBHOOK_URL ??
      ""
    ).trim();
    if (alertWebhookRaw) {
      this.adminAlertWebhookUrl = alertWebhookRaw;
    }
    const alertEmailRaw = (
      options.adminAlertEmail ??
      process.env.ROSSY_ADMIN_ALERT_EMAIL ??
      ""
    ).trim();
    if (alertEmailRaw) {
      this.adminAlertEmail = alertEmailRaw;
    }
    if (options.adminAlertWebhookSender) {
      this.adminAlertWebhookSender = options.adminAlertWebhookSender;
    }
    this.sweepStaleChangeSets();
    this.staleTimer = setInterval(() => this.sweepStaleChangeSets(), 6 * 60 * 60 * 1000);
    this.staleTimer.unref?.();
  }

  dispose(): void {
    for (const timer of this.triageTimers.values()) {
      clearTimeout(timer);
    }
    this.triageTimers.clear();
    if (this.staleTimer) {
      clearInterval(this.staleTimer);
      this.staleTimer = undefined;
    }
  }

  isGraphChangeSetsEnabled(): boolean {
    return !/^(0|false|off|no)$/i.test(process.env.ROSSY_FEATURE_GRAPH_CHANGESETS ?? "true");
  }

  sweepStaleChangeSets(): void {
    try {
      const now = new Date();
      const cutoff = new Date(now.getTime() - CHANGESET_STALE_AFTER_DAYS * 24 * 60 * 60 * 1000);
      const staled = this.store.markStaleChangeSets(cutoff.toISOString(), now.toISOString());
      for (const cs of staled) {
        this.store.insertGraphMetricEvent({
          projectId: cs.projectId,
          changeSetId: cs.id,
          source: cs.source,
          event: "stale",
          opCount: cs.ops.length,
          editedOpCount: 0,
          detail: {},
          createdAt: now.toISOString(),
        });
      }
      const otpCutoff = new Date(now.getTime() - 48 * 60 * 60 * 1000).toISOString();
      this.store.purgeExpiredEmailCodes(otpCutoff);
    } catch {
      // ignore startup sweep issues on closed DBs
    }
  }

  private sanitizeAgent(
    agent: StoredAgentIdentity,
  ): Omit<StoredAgentIdentity, "token" | "webhookSecret"> {
    const { token: _t, webhookSecret: _s, ...publicAgent } = agent;
    return publicAgent;
  }

  // ---- Central Access Control Helpers (S3 / S4 / S5 / S6 / S15) ----

  /**
   * Project / node visibility is enforced for real identities: always in strict mode, and for
   * logged-in user sessions in demo mode (same rule as the existing viewerMemberId handling).
   */
  shouldEnforceVisibility(auth: AgentAuthContext): boolean {
    return this.authMode === "strict" || auth.principalKind === "user_session";
  }

  resolveWorkspaceIdForMember(memberId?: string): string {
    if (memberId) {
      const member = this.store.getMember(memberId);
      if (member?.workspaceId) return member.workspaceId;
      const account = this.store.getUserAccountByMemberId(memberId);
      if (account?.workspaceId) return account.workspaceId;
    }
    return this.store.listWorkspaces()[0]?.id ?? "ws_default";
  }

  resolveWorkspaceForMember(memberId?: string): Workspace | undefined {
    const wsId = this.resolveWorkspaceIdForMember(memberId);
    return this.store.getWorkspace(wsId) ?? (memberId ? undefined : this.store.listWorkspaces()[0]);
  }

  private assertMembersInWorkspace(workspaceId: string, memberIds: string[]): void {
    for (const id of memberIds) {
      const m = this.store.getMember(id);
      if (!m) continue;
      const mWs = m.workspaceId ?? this.resolveWorkspaceIdForMember(id);
      if (mWs !== workspaceId) {
        throw this.httpError("权限不足：不能引用其他工作空间的成员", 403);
      }
    }
  }

  enforceUploadQuota(workspaceId: string, incomingBytes: number): void {
    if (this.maxUploadBytesPerWorkspace <= 0) return;
    const current = this.store.sumArtifactBlobBytesForWorkspace(workspaceId);
    if (current + incomingBytes > this.maxUploadBytesPerWorkspace) {
      const limitMb = Math.max(1, Math.round(this.maxUploadBytesPerWorkspace / (1024 * 1024)));
      throw this.httpError(`当前工作空间附件存储已达上限（${limitMb} MB）`, 413);
    }
  }

  private tokenAgent(auth: AgentAuthContext): StoredAgentIdentity | undefined {
    if (auth.principalKind !== "agent_token" || !auth.agentId) return undefined;
    return this.store.getAgent(auth.agentId);
  }

  /** Throws 404 / 403 unless `auth` may access the project. Returns the project. */
  assertCanAccessProject(auth: AgentAuthContext, projectId: string): Project {
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError(`Project not found: ${projectId}`, 404);
    const agent = this.tokenAgent(auth);
    if (
      agent &&
      agent.allowedProjectIds.length > 0 &&
      !agent.allowedProjectIds.includes(project.id)
    ) {
      throw this.httpError(
        `无权访问该项目：${agent.name} 仅授权访问 ${agent.allowedProjectIds.join("、")}`,
        403,
      );
    }
    if (this.shouldEnforceVisibility(auth)) {
      const member = this.store.getMember(auth.memberId);
      if (!member || !canViewProject(project, member)) {
        throw this.httpError("权限不足：你尚未被加入此项目", 403);
      }
    }
    return project;
  }

  /** Throws 404 / 403 unless `auth` may access the node (project membership + group_only). */
  assertCanAccessNode(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const project = this.assertCanAccessProject(auth, node.projectId);
    if (this.shouldEnforceVisibility(auth)) {
      const member = this.store.getMember(auth.memberId);
      const groups = this.store.listGroupsForProject(project.id, false);
      if (!canViewNode({ node, project, groups, ...(member ? { viewer: member } : {}) })) {
        throw this.httpError("权限不足：该节点仅对所属协作小组可见", 403);
      }
    }
    return node;
  }

  assertCanAccessRequest(auth: AgentAuthContext, requestId: string): StoredWorkNode {
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem) throw this.httpError(`Request not found: ${requestId}`, 404);
    return this.assertCanAccessNode(auth, reqItem.nodeId);
  }

  assertCanAccessElicitation(auth: AgentAuthContext, elicitationId: string): StoredWorkNode {
    const el = this.store.getElicitation(elicitationId);
    if (!el) throw this.httpError(`Elicitation not found: ${elicitationId}`, 404);
    return this.assertCanAccessNode(auth, el.nodeId);
  }

  /**
   * S15: the acting agent id. An agent token always acts as itself; a human may only name
   * one of their own agents (enforced for real identities).
   */
  resolveActingAgentId(auth: AgentAuthContext, bodyAgentId: unknown): string | undefined {
    if (auth.principalKind === "agent_token" && auth.agentId) return auth.agentId;
    const requested =
      typeof bodyAgentId === "string" && bodyAgentId.trim() ? bodyAgentId.trim() : undefined;
    if (!requested) return auth.agentId;
    // A human without a registered agent reports as the pseudo-agent `local_<memberId>`
    // (desktop client + server defaults). Allow only their own pseudo id.
    if (requested === `local_${auth.memberId}`) return requested;
    if (this.shouldEnforceVisibility(auth)) {
      const agent = this.store.getAgent(requested);
      if (!agent) throw this.httpError(`Agent not found: ${requested}`, 404);
      if (agent.ownerMemberId !== auth.memberId) {
        throw this.httpError("权限不足：只能以自己名下的 Agent 身份提交", 403);
      }
      if (agent.revokedAt) {
        throw this.httpError(`${agent.name} 的令牌已吊销`, 401);
      }
    }
    return requested;
  }

  /** S4: can an SSE subscriber (member / agent) receive this realtime message? */
  canReceiveRealtime(
    subscriber: { memberId?: string; agentId?: string; workspaceId?: string; enforceVisibility: boolean },
    message: RealtimeMessage,
  ): boolean {
    const agent = subscriber.agentId ? this.store.getAgent(subscriber.agentId) : undefined;
    if (agent?.revokedAt) return false;
    const subWsId =
      subscriber.workspaceId ??
      (subscriber.memberId ? this.resolveWorkspaceIdForMember(subscriber.memberId) : undefined);
    if (message.workspaceId && subWsId && message.workspaceId !== subWsId) {
      return false;
    }
    if (!message.projectId) return true;
    const project = this.store.getProject(message.projectId);
    if (!project) return true;
    if (subWsId && project.workspaceId && project.workspaceId !== subWsId) {
      return false;
    }
    if (
      agent &&
      agent.allowedProjectIds.length > 0 &&
      !agent.allowedProjectIds.includes(project.id)
    ) {
      return false;
    }
    const member = subscriber.memberId ? this.store.getMember(subscriber.memberId) : undefined;
    if (subscriber.enforceVisibility && !member) return false;
    if (member && !canViewProject(project, member)) return false;
    const nodeId = typeof message.data.nodeId === "string" ? message.data.nodeId : undefined;
    if (nodeId) {
      const node = this.store.getNode(nodeId);
      if (node && node.groupVisibility === "group_only") {
        const groups = this.store.listGroupsForProject(project.id, false);
        if (!canViewNode({ node, project, groups, ...(member ? { viewer: member } : {}) })) {
          return false;
        }
      }
    }
    return true;
  }

  /** S5: outbound webhook URL policy (private hosts only allowed in demo or by explicit opt-in). */
  webhookPolicy(): WebhookUrlPolicy {
    const optIn = /^(1|true|yes)$/i.test(process.env.ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS ?? "");
    return { allowPrivateHosts: this.authMode !== "strict" || optIn };
  }

  /**
   * S5: agents that may receive a webhook for an event in `projectId` / `nodeId`:
   * webhook configured, not revoked, project allow-listed, and owner can see the project / node.
   */
  webhookRecipients(projectId: string, nodeId?: string): StoredAgentIdentity[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const node = nodeId ? this.store.getNode(nodeId) : undefined;
    const groups = this.store.listGroupsForProject(projectId, false);
    const wsId = project.workspaceId ?? "ws_default";
    return this.store.listAgentsForWorkspace(wsId).filter((agent) => {
      if (!agent.webhookUrl || agent.revokedAt) return false;
      // Webhook payloads carry request bodies: only agents with read scope may receive them.
      if (!agentHasScope(agent, "read")) return false;
      if (agent.allowedProjectIds.length > 0 && !agent.allowedProjectIds.includes(projectId)) {
        return false;
      }
      const owner = this.store.getMember(agent.ownerMemberId);
      if (!owner) return false;
      if (!canViewProject(project, owner)) return false;
      if (node && !canViewNode({ node, project, groups, viewer: owner })) return false;
      return true;
    });
  }

  /** S3: a revoked agent token is rejected everywhere (audited like MCP denials). */
  rejectRevokedAgent(agent: StoredAgentIdentity, target: string): never {
    this.recordMcpAudit({
      agentId: agent.id,
      agentName: agent.name,
      memberId: agent.ownerMemberId,
      method: target.startsWith("/api/v1/mcp/resources") ? "resources/read" : "tools/call",
      target,
      status: "denied_revoked",
      summary: `${agent.name} 的令牌已吊销，请重新签发`,
      durationMs: 0,
    });
    throw this.httpError(
      `Unauthorized: ${agent.name} 的令牌已吊销，请重新签发`,
      401,
    );
  }

  /** Default project for MCP calls that omit projectId (S8): first project this caller may access. */
  private defaultProjectIdFor(auth: AgentAuthContext): string | undefined {
    const wsId = this.resolveWorkspaceIdForMember(auth.memberId);
    for (const p of this.store.listProjectsForWorkspace(wsId)) {
      try {
        this.assertCanAccessProject(auth, p.id);
        return p.id;
      } catch {
        // not accessible -> try next
      }
    }
    return undefined;
  }

  // ---- Snapshot & Live State Inference ----

  getProjectSnapshot(projectId: string, viewerMemberId?: string): ProjectSnapshot {
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new Error(`Project not found: ${projectId}`);
    }

    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    if (viewer && !canViewProject(project, viewer)) {
      const err = new Error("权限不足：你尚未被加入此项目") as Error & { statusCode?: number };
      err.statusCode = 403;
      throw err;
    }

    const wsId = project.workspaceId ?? this.store.listWorkspaces()[0]?.id ?? "ws_default";
    const workspace = this.store.getWorkspace(wsId);
    const members = this.store.listMembersForWorkspace(wsId);
    const includeArchived = Boolean(viewer && isProjectAdmin(project, viewer));
    const groups = this.store.listGroupsForProject(projectId, includeArchived);
    const activeGroups = groups.filter((g) => !g.archivedAt);
    const isAdminViewer = Boolean(viewer && isProjectAdmin(project, viewer));
    // S21: only agents usable in this project (and in this workspace); webhookUrl only visible to the agent's owner.
    const workspaceAgents = this.store.listAgentsForWorkspace(wsId);
    const agents = workspaceAgents
      .filter((a) => a.allowedProjectIds.length === 0 || a.allowedProjectIds.includes(projectId))
      .map((a) => {
        const pub = this.sanitizeAgent(a);
        if (viewer && pub.ownerMemberId === viewer.id) return pub;
        const { webhookUrl: _w, ...rest } = pub;
        return rest;
      });
    const allRawNodes = this.store.listNodes(projectId);
    const rawNodes = allRawNodes.filter((n) =>
      canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }),
    );
    const visibleNodeIds = new Set(rawNodes.map((n) => n.id));
    const allPublicThreadItems = this.store
      .listThreadItemsForProject(projectId)
      .filter((t) => t.visibility === "public");
    const threadItems = allPublicThreadItems.filter((t) => visibleNodeIds.has(t.nodeId));
    const allElicitations = this.store.listElicitationsForProject(projectId);
    const elicitations = allElicitations.filter((e) => visibleNodeIds.has(e.nodeId));
    const allDraftsInternal = this.store.listAllDraftsForProjectInternal(projectId);
    const ownerDrafts = viewerMemberId
      ? this.store
          .listOwnerDrafts(projectId, viewerMemberId)
          .filter((d) => visibleNodeIds.has(d.nodeId))
      : [];
    const allWorktrees = this.store.listWorktreesForProject(projectId);
    const worktrees = allWorktrees.filter((w) => visibleNodeIds.has(w.nodeId));
    const conflicts = detectWorktreeConflicts(worktrees);
    // S21: deliveries / audit logs are scoped to this project; non-admin viewers only see
    // entries of their own agents.
    const ownAgentIds = viewer
      ? workspaceAgents
          .filter((a) => a.ownerMemberId === viewer.id)
          .map((a) => a.id)
      : [];
    const recentWebhooks = this.store.listRecentWebhookDeliveries(15, {
      projectId,
      ...(viewer && !isAdminViewer ? { agentIds: ownAgentIds } : {}),
    });
    const recentAuditLogs = this.store.listAuditLogs({
      limit: 40,
      projectId,
      ...(viewer && !isAdminViewer ? { memberId: viewer.id } : {}),
    });
    const agentRuns = this.store
      .listAgentRunsForProject(projectId, 60)
      .filter((r) => visibleNodeIds.has(r.nodeId));

    // Derive node statuses in topological order (fallback to iterative fixed-point for safety).
    // S23: derive over ALL nodes of the project (internally) so that a dependency the viewer
    // cannot see still contributes its real status; only visible nodes are returned.
    const derivedMap = new Map<string, DerivedNodeState>();
    const statusRecord: Record<string, InferredNodeStatus> = {};
    const nowIso = new Date().toISOString();

    for (let pass = 0; pass < Math.max(3, allRawNodes.length + 1); pass++) {
      let changed = false;
      for (const node of allRawNodes) {
        const nodeItems = allPublicThreadItems.filter((ti) => ti.nodeId === node.id);
        const childNodes = allRawNodes.filter((candidate) =>
          getAllParentIds(candidate).includes(node.id),
        );
        const childStates = childNodes
          .map((c) => {
            const st = derivedMap.get(c.id);
            return st
              ? {
                  id: c.id,
                  title: visibleNodeIds.has(c.id) ? c.title : "无权查看的子项",
                  status: st.status,
                  completionPercent: st.completionPercent,
                }
              : null;
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        const derived = deriveNodeStatus({
          node,
          dependencyStatuses: statusRecord,
          threadItems: nodeItems,
          elicitations: allElicitations,
          privateDrafts: allDraftsInternal,
          worktrees: allWorktrees,
          childStates,
          nowIso,
        });
        if (statusRecord[node.id] !== derived.status) {
          changed = true;
        }
        statusRecord[node.id] = derived.status;
        derivedMap.set(node.id, derived);
      }
      if (!changed) break;
    }

    const titleById = new Map(rawNodes.map((n) => [n.id, n.title]));
    const hiddenNodeIds = allRawNodes.filter((n) => !visibleNodeIds.has(n.id)).map((n) => n.id);
    const nodes: EnrichedWorkNode[] = rawNodes.map((n) => {
      const derived = derivedMap.get(n.id)!;
      const readableReasons = derived.reasons.map((r) => {
        let next = r;
        // Replace longer ids first so that an id which is a prefix of another is not mangled.
        const replacements: Array<[string, string]> = [
          ...Array.from(titleById.entries()).map(
            ([id, title]) => [id, title] as [string, string],
          ),
          // S23: never leak ids of nodes the viewer cannot see.
          ...hiddenNodeIds.map((id) => [id, "无权查看的节点"] as [string, string]),
        ].sort((a, b) => b[0].length - a[0].length);
        for (const [id, label] of replacements) {
          if (next.includes(id)) {
            next = next.replaceAll(id, label);
          }
        }
        return next;
      });
      return {
        ...n,
        derivedState: {
          ...derived,
          reasons: readableReasons,
          hasUnmetDependencies: derived.unmetDependencyIds.length > 0,
          // S23: never leak ids of hidden dependencies to viewers who cannot see them.
          unmetDependencyIds: derived.unmetDependencyIds.filter((id) => visibleNodeIds.has(id)),
        },
      };
    });

    const pendingGraphChangeSets = this.isGraphChangeSetsEnabled()
      ? this.store
          .listGraphChangeSets(projectId, {
            statuses: ["pending", "partially_applied"],
            limit: 50,
          })
          .filter((cs) => {
            if (!viewer) return true;
            if (isAdminViewer) return true;
            return (
              cs.proposedByMemberId === viewer.id ||
              cs.reviewerMemberIds.includes(viewer.id)
            );
          })
      : [];

    // v1.2 §8.9: strictly filter edgeOrigins so BOTH endpoints are visible to viewer (no group_only leak)
    const edgeOrigins = this.store
      .listEdgeOrigins({ projectId, originTypes: ["request_rule", "changeset"] })
      .filter((eo) => visibleNodeIds.has(eo.nodeId) && visibleNodeIds.has(eo.depNodeId));

    const agentDispatches = viewer
      ? this.store
          .listAgentDispatches({
            projectId,
            recipientMemberId: viewer.id,
            statuses: ["awaiting_consent", "approved_for_agent", "consumed_by_agent"],
            limit: 80,
          })
          .filter(
            (d) => visibleNodeIds.has(d.nodeId) && visibleNodeIds.has(d.sourceNodeId),
          )
      : [];

    const chatBotChannels = this.store
      .listProjectChatBots(projectId)
      .map((bot) =>
        this.sanitizeChatBotChannel(
          bot,
          Boolean(!viewer || isAdminViewer || bot.createdByMemberId === viewer.id),
        ),
      );

    return {
      ...(workspace ? { workspace } : {}),
      project,
      members,
      groups,
      agents,
      nodes,
      threadItems,
      elicitations,
      ownerDrafts,
      worktrees,
      conflicts,
      recentWebhooks,
      recentAuditLogs,
      agentRuns,
      agentDispatches,
      chatBotChannels,
      pendingGraphChangeSets,
      edgeOrigins,
    };
  }

  // ---- Short-Lived Single-Use SSE Tickets (avoid long-lived session tokens in URLs) ----

  issueSseTicket(auth: AgentAuthContext, projectId?: string): { ticket: string; expiresInSeconds: number } {
    const now = Date.now();
    for (const [k, v] of this.sseTickets.entries()) {
      if (v.expiresAt <= now) this.sseTickets.delete(k);
    }
    const ticket = `rsy_sse_${randomUUID().replace(/-/g, "")}`;
    this.sseTickets.set(ticket, {
      auth,
      ...(projectId ? { projectId } : {}),
      expiresAt: now + 60_000,
    });
    return { ticket, expiresInSeconds: 60 };
  }

  consumeSseTicket(
    ticket: string,
    requestedProjectId?: string,
  ): AgentAuthContext | null {
    const entry = this.sseTickets.get(ticket);
    if (!entry) return null;
    this.sseTickets.delete(ticket);
    if (entry.expiresAt <= Date.now()) return null;
    if (entry.projectId && requestedProjectId && entry.projectId !== requestedProjectId) {
      return null;
    }
    return entry.auth;
  }

  // ---- Project / Node / Member / Agent Management ----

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
    const wsId = input.workspaceId ?? this.resolveWorkspaceIdForMember(input.creatorMemberId);
    if (!input.skipQuota && this.maxProjectsPerWorkspace > 0) {
      const existingCount = this.store.listProjectsForWorkspace(wsId).length;
      if (existingCount >= this.maxProjectsPerWorkspace) {
        throw this.httpError(
          `当前工作空间项目数量已达上限（${this.maxProjectsPerWorkspace} 个）`,
          429,
        );
      }
    }
    const admins = Array.from(
      new Set([
        ...(input.adminMemberIds ?? []),
        ...(input.creatorMemberId ? [input.creatorMemberId] : []),
      ]),
    );
    this.assertMembersInWorkspace(wsId, [...admins, ...(input.memberIds ?? [])]);
    const project: Project = {
      id: `proj_${randomUUID().slice(0, 8)}`,
      workspaceId: wsId,
      name: input.name.trim(),
      description: input.description?.trim() ?? "",
      defaultTrack: input.defaultTrack ?? "engineering",
      maxAutoHops: 2,
      repoUrls: input.repoUrls ?? [],
      adminMemberIds: admins,
      memberIds: input.memberIds ?? [],
      createdAt: new Date().toISOString(),
    };
    this.store.upsertProject(project);
    this.realtime.broadcast({
      event: "project.created",
      workspaceId: wsId,
      projectId: project.id,
      data: { project },
    });
    return project;
  }

  /** Rejects references (nodes / groups / requests) that live outside `projectId`. */
  private assertRefsInProject(
    projectId: string,
    refs: { nodeIds?: string[]; groupIds?: string[]; requestIds?: string[] },
  ): void {
    for (const id of refs.nodeIds ?? []) {
      const n = this.store.getNode(id);
      if (!n || n.projectId !== projectId) {
        throw this.httpError(`引用的节点不存在或不属于当前项目：${id}`, 400);
      }
    }
    for (const id of refs.groupIds ?? []) {
      const g = this.store.getGroup(id);
      if (!g || g.projectId !== projectId) {
        throw this.httpError(`引用的小组不存在或不属于当前项目：${id}`, 400);
      }
    }
    for (const id of refs.requestIds ?? []) {
      const r = this.store.findRequestThreadItem(id);
      const rn = r ? this.store.getNode(r.nodeId) : undefined;
      if (!rn || rn.projectId !== projectId) {
        throw this.httpError(`引用的 Request 不存在或不属于当前项目：${id}`, 400);
      }
    }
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
    const project = this.store.getProject(input.projectId);
    if (!project) throw this.httpError(`Project not found: ${input.projectId}`, 404);
    const wsId = project.workspaceId ?? "ws_default";
    if (this.maxNodesPerProject > 0 && this.store.countActiveNodesForProject(input.projectId) >= this.maxNodesPerProject) {
      throw this.httpError(`当前项目节点数已达上限（${this.maxNodesPerProject} 个）`, 429);
    }
    this.assertMembersInWorkspace(wsId, input.ownerMemberIds ?? []);
    this.assertRefsInProject(input.projectId, {
      nodeIds: [
        ...(input.parentId ? [input.parentId] : []),
        ...(input.linkedParentIds ?? []),
        ...(input.dependsOn ?? []),
      ],
      groupIds: input.groupIds ?? [],
    });
    const existingNodes = this.store.listNodes(input.projectId);
    const guard = validateSubNodeCreation({
      existingNodes,
      title: input.title,
      description: input.description,
      parentId: input.parentId,
      linkedParentIds: input.linkedParentIds,
      authorAgentId: input.authorAgentId,
      groundedInEventIds: input.groundedInEventIds,
      forceCreate: input.forceCreate,
    });
    if (!guard.allowed) {
      const err = new Error(guard.blockingError ?? "子项创建校验未通过") as Error & {
        statusCode?: number;
        similarMatches?: SimilarItemMatch[];
      };
      err.statusCode = guard.similarMatches.length > 0 ? 409 : 400;
      err.similarMatches = guard.similarMatches;
      throw err;
    }

    const now = new Date().toISOString();
    const cleanDependsOn = Array.from(new Set((input.dependsOn ?? []).filter(Boolean)));
    const primaryParent = input.parentId
      ? existingNodes.find((n) => n.id === input.parentId)
      : undefined;
    const depNodes = cleanDependsOn
      .map((id) => existingNodes.find((n) => n.id === id))
      .filter((n): n is StoredWorkNode => Boolean(n));
    const siblingCount = input.parentId
      ? existingNodes.filter((n) => getAllParentIds(n).includes(input.parentId!)).length
      : existingNodes.filter((n) => !n.parentId).length;

    let defaultX: number;
    let defaultY: number;
    if (primaryParent) {
      defaultX = primaryParent.posX + 40 + (siblingCount % 2) * 230;
      defaultY = primaryParent.posY + 235 + Math.floor(siblingCount / 2) * 140;
    } else if (depNodes.length > 0) {
      // Place dependent nodes neatly to the right of their latest upstream dependency
      // so the left-to-right flow arrow is immediately readable without manual auto-layout.
      defaultX = Math.max(...depNodes.map((d) => d.posX)) + 360;
      defaultY = Math.round(depNodes.reduce((sum, d) => sum + d.posY, 0) / depNodes.length);
      let safety = 0;
      while (
        safety < 20 &&
        existingNodes.some(
          (n) => Math.abs(n.posX - defaultX) < 240 && Math.abs(n.posY - defaultY) < 180,
        )
      ) {
        defaultY += 220;
        safety++;
      }
    } else {
      defaultX = 100 + (siblingCount % 3) * 340;
      defaultY = 80 + Math.floor(siblingCount / 3) * 240;
    }

    const linkedParents = Array.from(
      new Set((input.linkedParentIds ?? []).filter((id) => id && id !== input.parentId)),
    );

    const node: StoredWorkNode = {
      id: `node_${randomUUID().slice(0, 8)}`,
      projectId: input.projectId,
      title: input.title.trim(),
      description: input.description?.trim() ?? "",
      track: input.track,
      priority:
        input.priority ?? inferPriorityFromText(`${input.title} ${input.description ?? ""}`),
      ...(input.parentId ? { parentId: input.parentId } : {}),
      linkedParentIds: linkedParents,
      promotedToCanvas: Boolean(input.promotedToCanvas),
      groundedInEventIds: input.groundedInEventIds ?? [],
      dependsOn: cleanDependsOn,
      relatedTo: [],
      ownerMemberIds: input.ownerMemberIds ?? [],
      pendingOwnerMemberIds: [],
      groupIds: Array.from(new Set(input.groupIds ?? [])),
      groupVisibility: input.groupVisibility ?? "project",
      ...(input.autonomyOverride ? { autonomyOverride: input.autonomyOverride } : {}),
      artifactRefs: [],
      threadVersion: 1,
      posX: input.posX ?? defaultX,
      posY: input.posY ?? defaultY,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertNode(node);
    for (const depId of cleanDependsOn) {
      this.store.insertEdgeOrigin({
        projectId: node.projectId,
        nodeId: node.id,
        depNodeId: depId,
        kind: "blocks",
        originType: "manual",
        createdByMemberId: input.ownerMemberIds?.[0] ?? "system",
        createdAt: now,
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.created", nodeId: node.id },
    });
    return node;
  }

  /**
   * F16: Atomically creates a node and an optional initial Request in one SQLite transaction.
   * If request creation fails, the node write is rolled back cleanly (no orphan shell node).
   */
  createNodeWithInitialRequest(
    nodeInput: Parameters<RossyService["createNode"]>[0],
    initialRequest?: {
      authorMemberId: string;
      authorAgentId?: string;
      body: string;
      targetMemberIds?: string[];
      blocking?: boolean;
      acceptanceCriteria?: string[];
    },
  ): { node: StoredWorkNode; initialRequest?: ThreadItem } {
    if (!initialRequest || !initialRequest.body.trim()) {
      return { node: this.createNode(nodeInput) };
    }
    return this.store.transaction(() => {
      const node = this.createNode(nodeInput);
      const reqItem = this.createRequest({
        nodeId: node.id,
        authorMemberId: initialRequest.authorMemberId,
        ...(initialRequest.authorAgentId ? { authorAgentId: initialRequest.authorAgentId } : {}),
        body: initialRequest.body.trim(),
        targetMemberIds: initialRequest.targetMemberIds ?? [],
        blocking: Boolean(initialRequest.blocking),
        ...(initialRequest.acceptanceCriteria
          ? { acceptanceCriteria: initialRequest.acceptanceCriteria }
          : {}),
      });
      return { node: this.store.getNode(node.id) ?? node, initialRequest: reqItem };
    });
  }

  private detectArtifactProvider(uri: string): ArtifactProvider {
    try {
      const host = new URL(uri).hostname.toLowerCase();
      if (host.includes("feishu.cn") || host.includes("larksuite.com") || host.includes("larkoffice.com")) {
        return "feishu";
      }
      if (host.includes("notion.so") || host.includes("notion.site")) return "notion";
      if (host.includes("docs.google.com") || host.includes("drive.google.com")) return "gdocs";
      if (host.includes("figma.com")) return "figma";
      if (host.includes("yuque.com")) return "yuque";
      return "web";
    } catch {
      return "local";
    }
  }

  private inferArtifactKindFromExt(ext: string, provider: ArtifactProvider): ArtifactRef["kind"] {
    if (provider === "figma") return "design";
    const lower = ext.toLowerCase();
    if (lower === ".csv") return "sheet";
    if (lower === ".md" || lower === ".txt" || lower === ".pdf" || lower === ".json") return "doc";
    if (lower === ".png" || lower === ".jpg" || lower === ".jpeg" || lower === ".webp") return "design";
    return "file";
  }

  /**
   * P1 Non-Dev Deliverables: attaches a cloud doc URL or an uploaded file (<= 10MB, safe MIME
   * whitelist) to a node. File bytes live on disk outside SQLite; access is guarded per-node.
   */
  private normalizeArtifactLogicalKey(raw?: string, fallback?: string): string {
    const base = (raw?.trim() || fallback?.trim() || "deliverable")
      .toLowerCase()
      .replace(/\s+/g, "-")
      .slice(0, 80);
    return base || "deliverable";
  }

  private deriveArtifactSummary(text: string): string {
    const lines = text
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("```") && !/^[-=_]{3,}$/.test(l));
    const meaningful = lines
      .map((l) => l.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "").trim())
      .filter(Boolean);
    const joined = meaningful.slice(0, 2).join("；");
    return joined.length > 180 ? `${joined.slice(0, 179)}…` : joined;
  }

  private isTextReadableArtifact(art: ArtifactRef): boolean {
    if (art.previewText !== undefined) return true;
    if (!art.uri.startsWith("/api/v1/artifacts/")) return false;
    return Boolean(
      art.mimeType?.startsWith("text/") ||
        art.mimeType?.includes("json") ||
        /\.(md|txt|csv|json)$/i.test(art.title),
    );
  }

  private formatHandoffArtifactDigest(
    art: ArtifactRef,
    sourceNode: { id: string; title: string },
    viewerMemberId?: string,
    priorRevisions?: ArtifactRef[],
  ) {
    const ackRecord = viewerMemberId ? art.acknowledgedBy?.[viewerMemberId] : undefined;
    let priorAckVersion: number | null = null;
    if (viewerMemberId && priorRevisions) {
      for (const prev of priorRevisions) {
        const rec = prev.acknowledgedBy?.[viewerMemberId];
        if (rec && (priorAckVersion === null || rec.version > priorAckVersion)) {
          priorAckVersion = rec.version;
        }
      }
    }
    return {
      artifactId: art.id,
      sourceNodeId: sourceNode.id,
      sourceNodeTitle: sourceNode.title,
      title: art.title,
      kind: art.kind,
      role: art.role ?? "handoff",
      status: art.status ?? "delivered",
      version: art.version ?? 1,
      logicalKey: art.logicalKey ?? art.title,
      provider: art.provider ?? "local",
      uri: art.uri,
      summary: art.summary ?? "",
      uploadedByMemberId: art.uploadedByMemberId ?? null,
      uploadedByAgentId: art.uploadedByAgentId ?? null,
      readableViaMcp: this.isTextReadableArtifact(art),
      acknowledgedByViewer: Boolean(ackRecord),
      priorAcknowledgedVersion: priorAckVersion,
      agentReadByViewer: viewerMemberId ? (art.agentReadBy?.[viewerMemberId] ?? null) : null,
      updatedAt: art.updatedAt,
    };
  }

  private collectUpstreamHandoffArtifacts(
    snap: ProjectSnapshot,
    node: EnrichedWorkNode,
    viewerMemberId?: string,
  ) {
    const nodeById = new Map(snap.nodes.map((n) => [n.id, n]));
    const out: Array<ReturnType<RossyService["formatHandoffArtifactDigest"]>> = [];
    for (const depId of node.dependsOn) {
      const upstream = nodeById.get(depId);
      if (!upstream) continue;
      const byKey = new Map<string, ArtifactRef[]>();
      for (const art of upstream.artifactRefs) {
        if (art.role === "working_draft" || art.status === "draft") continue;
        const key = art.logicalKey ?? art.title;
        const list = byKey.get(key) ?? [];
        list.push(art);
        byKey.set(key, list);
      }
      for (const [, revisions] of byKey) {
        const active = revisions.filter((a) => a.status !== "superseded");
        const latest = (active.length > 0 ? active : revisions).sort(
          (a, b) => (b.version ?? 1) - (a.version ?? 1) || b.updatedAt.localeCompare(a.updatedAt),
        )[0];
        if (!latest) continue;
        out.push(
          this.formatHandoffArtifactDigest(
            latest,
            { id: upstream.id, title: upstream.title },
            viewerMemberId,
            revisions.filter((r) => r.id !== latest.id),
          ),
        );
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private deriveCleanBlockingNodeTitle(rawBody: string): string {
    const firstLine =
      rawBody
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.length > 0) ?? rawBody.trim();
    const stripped = firstLine
      .replace(/^(?:@[^\s@，,：:、]+[\s，,：:、]*)+/, "")
      .trim();
    const candidate = (stripped || firstLine).slice(0, 36).replace(/[，,、；;：:。！？!?\-\s]+$/, "");
    return candidate || "待处理阻塞请求";
  }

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
    handoffToMemberIds?: string[];
    uploadedByMemberId: string;
    uploadedByAgentId?: string;
  }): { node: StoredWorkNode; artifact: ArtifactRef } {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw this.httpError(`Node not found: ${input.nodeId}`, 404);
    const now = new Date().toISOString();
    const artifactId = `art_${randomUUID().slice(0, 10)}`;
    const role: ArtifactRole = input.role ?? "handoff";
    const summaryClean = input.summary?.trim() ? input.summary.trim().slice(0, 500) : undefined;
    const projectForWs = this.store.getProject(node.projectId);
    const wsId = projectForWs?.workspaceId ?? "ws_default";
    const wsMemberIds = new Set(this.store.listMembers(wsId).map((m) => m.id));
    const validTargets = Array.isArray(input.handoffToMemberIds)
      ? Array.from(new Set(input.handoffToMemberIds.filter((id) => wsMemberIds.has(id))))
      : [];

    const resolveVersionAndSupersede = (
      existingRefs: ArtifactRef[],
      logicalKey: string,
    ): { nextRefs: ArtifactRef[]; nextVersion: number } => {
      let maxVersion = 0;
      const nextRefs = existingRefs.map((a) => {
        const existingKey = this.normalizeArtifactLogicalKey(a.logicalKey, a.title);
        if (existingKey === logicalKey) {
          const v = a.version ?? 1;
          if (v > maxVersion) maxVersion = v;
          if (a.status !== "superseded") {
            return { ...a, logicalKey: existingKey, version: v, status: "superseded" as const };
          }
        }
        return a;
      });
      return { nextRefs, nextVersion: maxVersion + 1 };
    };

    if (input.mode === "link") {
      const rawUri = (input.uri ?? "").trim();
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(rawUri);
      } catch {
        throw this.httpError("文档链接格式无效，请输入完整的 http(s) 地址", 400);
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw this.httpError("仅支持 http 或 https 文档链接", 400);
      }
      const provider = this.detectArtifactProvider(rawUri);
      const title = input.title.trim() || parsedUrl.hostname;
      const logicalKey = this.normalizeArtifactLogicalKey(input.logicalKey, title);
      const { nextRefs, nextVersion } = resolveVersionAndSupersede(node.artifactRefs, logicalKey);
      const artifact: ArtifactRef = {
        id: artifactId,
        kind: provider === "figma" ? "design" : "url",
        title,
        uri: rawUri,
        provider,
        role,
        status: "delivered",
        logicalKey,
        version: nextVersion,
        ...(summaryClean ? { summary: summaryClean } : {}),
        ...(validTargets.length > 0 ? { handoffToMemberIds: validTargets } : {}),
        uploadedByMemberId: input.uploadedByMemberId,
        ...(input.uploadedByAgentId ? { uploadedByAgentId: input.uploadedByAgentId } : {}),
        updatedAt: now,
      };
      const updated: StoredWorkNode = {
        ...node,
        artifactRefs: [...nextRefs, artifact],
        updatedAt: now,
      };
      this.store.upsertNode(updated);
      this.enqueueArtifactHandoffDispatches(updated, artifact);
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "artifact.added", nodeId: node.id, artifactId },
      });
      return { node: updated, artifact };
    }

    // Uploaded binary / text / markdown deliverable (strict whitelist; HTML/SVG/JS forbidden against XSS)
    const ALLOWED_EXT_MIME: Record<string, string> = {
      ".md": "text/markdown; charset=utf-8",
      ".txt": "text/plain; charset=utf-8",
      ".csv": "text/csv; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".webp": "image/webp",
      ".pdf": "application/pdf",
    };

    let rawName = (input.fileName ?? input.title ?? "").trim();
    if (input.mode === "markdown") {
      if (!rawName) rawName = "handoff.md";
      if (!/\.(md|txt|json|csv)$/i.test(rawName)) rawName = `${rawName}.md`;
    } else if (input.mode === "text") {
      if (!rawName) rawName = "handoff.txt";
      if (!/\.(md|txt|json|csv)$/i.test(rawName)) rawName = `${rawName}.txt`;
    } else if (!rawName) {
      rawName = "deliverable.txt";
    }

    const safeFileName = rawName.replace(/[/\\?%*:|"<>]/g, "_").slice(0, 120) || "deliverable.txt";
    const dotIdx = safeFileName.lastIndexOf(".");
    const ext = dotIdx >= 0 ? safeFileName.slice(dotIdx).toLowerCase() : "";
    const canonicalMime = ALLOWED_EXT_MIME[ext];
    if (!canonicalMime) {
      throw this.httpError(
        "暂支持上传 .md / .txt / .csv / .json / .png / .jpg / .webp / .pdf 交付物（复杂在线文档请直接贴云文档链接）",
        400,
      );
    }

    let buffer: Buffer;
    if (input.mode === "markdown" || input.mode === "text") {
      const textBody = input.content ?? "";
      if (!textBody.trim()) {
        throw this.httpError("文档正文不能为空", 400);
      }
      buffer = Buffer.from(textBody, "utf8");
    } else {
      const base64 = (input.contentBase64 ?? "").trim();
      if (!base64) {
        throw this.httpError("文件内容不能为空", 400);
      }
      buffer = Buffer.from(base64, "base64");
    }

    const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;
    if (buffer.length === 0 || buffer.length > MAX_ARTIFACT_BYTES) {
      throw this.httpError("单个交付物文件需小于 10 MB", 413);
    }

    let previewText: string | undefined;
    let derivedSummary: string | undefined = summaryClean;
    if (ext === ".md" || ext === ".txt" || ext === ".csv" || ext === ".json") {
      const utf8 = buffer.toString("utf8");
      previewText = utf8.slice(0, 16000);
      if (!derivedSummary) {
        const autoSum = this.deriveArtifactSummary(utf8);
        if (autoSum) derivedSummary = autoSum;
      }
    }

    const title = input.title.trim() || safeFileName;
    const logicalKey = this.normalizeArtifactLogicalKey(input.logicalKey, safeFileName);
    const { nextRefs, nextVersion } = resolveVersionAndSupersede(node.artifactRefs, logicalKey);

    const artifact: ArtifactRef = {
      id: artifactId,
      kind: this.inferArtifactKindFromExt(ext, "local"),
      title,
      uri: `/api/v1/artifacts/${artifactId}/content`,
      mimeType: canonicalMime,
      sizeBytes: buffer.length,
      provider: "local",
      role,
      status: "delivered",
      logicalKey,
      version: nextVersion,
      ...(derivedSummary ? { summary: derivedSummary } : {}),
      ...(validTargets.length > 0 ? { handoffToMemberIds: validTargets } : {}),
      uploadedByMemberId: input.uploadedByMemberId,
      ...(input.uploadedByAgentId ? { uploadedByAgentId: input.uploadedByAgentId } : {}),
      ...(previewText !== undefined ? { previewText } : {}),
      updatedAt: now,
    };

    this.enforceUploadQuota(wsId, buffer.length);

    const updated = this.store.transaction(() => {
      this.store.saveArtifactBlob(
        {
          artifactId,
          nodeId: node.id,
          projectId: node.projectId,
          fileName: safeFileName,
          mimeType: canonicalMime,
          sizeBytes: buffer.length,
          uploadedByMemberId: input.uploadedByMemberId,
          createdAt: now,
        },
        ext,
        buffer,
      );
      const nextNode: StoredWorkNode = {
        ...node,
        artifactRefs: [...nextRefs, artifact],
        updatedAt: now,
      };
      this.store.upsertNode(nextNode);
      return nextNode;
    });

    this.enqueueArtifactHandoffDispatches(updated, artifact);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "artifact.added", nodeId: node.id, artifactId },
    });
    return { node: updated, artifact };
  }

  private enqueueArtifactHandoffDispatches(sourceNode: StoredWorkNode, artifact: ArtifactRef): void {
    if (artifact.role === "working_draft" || artifact.status === "draft") return;
    const senderId = artifact.uploadedByMemberId ?? "";
    const project = this.store.getProject(sourceNode.projectId);
    const groups = this.store.listGroupsForProject(sourceNode.projectId);
    const allNodes = this.store.listNodes(sourceNode.projectId);
    const downstreamNodes = allNodes.filter((n) => n.dependsOn.includes(sourceNode.id));

    // Map recipientMemberId -> preferred targetNodeId
    const recipientTargets = new Map<string, string>();
    for (const dn of downstreamNodes) {
      const owners = [...dn.ownerMemberIds, ...(dn.pendingOwnerMemberIds ?? [])];
      for (const memberId of owners) {
        if (!memberId || memberId === senderId) continue;
        if (!recipientTargets.has(memberId)) {
          recipientTargets.set(memberId, dn.id);
        }
      }
    }
    for (const explicitMemberId of artifact.handoffToMemberIds ?? []) {
      if (!explicitMemberId || explicitMemberId === senderId) continue;
      if (!recipientTargets.has(explicitMemberId)) {
        const ownedDownstream = downstreamNodes.find((dn) =>
          dn.ownerMemberIds.includes(explicitMemberId),
        );
        recipientTargets.set(explicitMemberId, ownedDownstream?.id ?? sourceNode.id);
      }
    }
    if (recipientTargets.size === 0) return;

    const now = new Date().toISOString();
    const logicalKey = this.normalizeArtifactLogicalKey(artifact.logicalKey, artifact.title);
    const created: AgentDispatchItem[] = [];

    for (const [recipientId, targetNodeId] of recipientTargets) {
      const recipientMember = this.store.getMember(recipientId);
      if (!recipientMember) continue;
      // Enforce group_only visibility so private group artifacts never leak dispatches to non-members.
      if (project && !canViewNode({ node: sourceNode, project, groups, viewer: recipientMember })) continue;
      const targetNode = allNodes.find((n) => n.id === targetNodeId);
      if (project && targetNode && !canViewNode({ node: targetNode, project, groups, viewer: recipientMember })) {
        continue;
      }

      // Supersede older pending dispatches for the same logicalKey when a new revision arrives.
      const priorForMember = this.store.listAgentDispatches({
        projectId: sourceNode.projectId,
        recipientMemberId: recipientId,
        statuses: ["awaiting_consent", "approved_for_agent"],
      });
      for (const prev of priorForMember) {
        if (prev.targetKind !== "artifact" || prev.sourceNodeId !== sourceNode.id) continue;
        const prevArt = sourceNode.artifactRefs.find((a) => a.id === prev.artifactId);
        const prevKey = prevArt
          ? this.normalizeArtifactLogicalKey(prevArt.logicalKey, prevArt.title)
          : this.normalizeArtifactLogicalKey(undefined, prev.title);
        if (prevKey === logicalKey && prev.artifactId !== artifact.id) {
          this.store.upsertAgentDispatch({
            ...prev,
            status: "dismissed",
            updatedAt: now,
          });
        }
      }

      const dispatch: AgentDispatchItem = {
        id: `dsp_${randomUUID().slice(0, 10)}`,
        projectId: sourceNode.projectId,
        targetKind: "artifact",
        nodeId: targetNodeId,
        sourceNodeId: sourceNode.id,
        artifactId: artifact.id,
        artifactVersion: artifact.version ?? 1,
        recipientMemberId: recipientId,
        senderMemberId: senderId || "system",
        ...(artifact.uploadedByAgentId ? { senderAgentId: artifact.uploadedByAgentId } : {}),
        title: artifact.title,
        summary: artifact.summary ?? `来自前置节点 ${sourceNode.title} 的交接文档（v${artifact.version ?? 1}）`,
        status: "awaiting_consent",
        createdAt: now,
        updatedAt: now,
      };
      this.store.upsertAgentDispatch(dispatch);
      created.push(dispatch);
    }

    if (created.length === 0) return;

    this.realtime.broadcast({
      event: "artifact.handoff_delivered",
      projectId: sourceNode.projectId,
      data: {
        nodeId: sourceNode.id,
        sourceNodeTitle: sourceNode.title,
        artifactId: artifact.id,
        title: artifact.title,
        version: artifact.version ?? 1,
        summary: artifact.summary ?? "",
        senderMemberId: senderId,
        recipientMemberIds: created.map((c) => c.recipientMemberId),
        dispatchIds: created.map((c) => c.id),
      },
    });

    void dispatchAgentWebhooks(
      this.store,
      this.webhookRecipients(sourceNode.projectId, sourceNode.id),
      {
        eventId: `evt_${randomUUID().slice(0, 8)}`,
        type: "artifact.handoff_delivered",
        projectId: sourceNode.projectId,
        nodeId: sourceNode.id,
        occurredAt: now,
        payload: {
          artifactId: artifact.id,
          title: artifact.title,
          version: artifact.version ?? 1,
          summary: artifact.summary ?? "",
          senderMemberId: senderId,
          recipientMemberIds: created.map((c) => c.recipientMemberId),
          dispatchIds: created.map((c) => c.id),
        },
      },
    );

    if (!sourceNode.id.startsWith("node_sim_") && sourceNode.groupVisibility !== "group_only") {
      const senderName = this.store.getMember(senderId)?.displayName ?? senderId;
      const recipientNames = created
        .map((c) => this.store.getMember(c.recipientMemberId)?.displayName ?? c.recipientMemberId)
        .join("、");
      const firstTargetNodeId = created[0]?.nodeId ?? sourceNode.id;
      const linkUrl = this.buildNodeDeepLink(sourceNode.projectId, firstTargetNodeId);
      void dispatchProjectChatBots(
        this.store,
        sourceNode.projectId,
        {
          eventType: "artifact.handoff_delivered",
          projectName: project?.name ?? sourceNode.projectId,
          title: "收到新 AI 交接文档",
          headline: `${artifact.title} (v${artifact.version ?? 1}) → 交接给 ${recipientNames}`,
          summary:
            artifact.summary ||
            `来自上游节点 ${sourceNode.title}，前往 Rossy 点击「同意并推给 Agent」即可让个人 Agent 零复制直读。`,
          actorName: senderName,
          nodeTitle: sourceNode.title,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.webhookPolicy() },
      );
    }
  }

  private enqueueRequestDispatches(node: StoredWorkNode, item: ThreadItem): AgentDispatchItem[] {
    const req = item.request;
    if (!req || req.targetMemberIds.length === 0) return [];
    const project = this.store.getProject(node.projectId);
    const groups = this.store.listGroupsForProject(node.projectId);
    const now = new Date().toISOString();
    const created: AgentDispatchItem[] = [];

    for (const recipientId of req.targetMemberIds) {
      if (!recipientId || recipientId === item.authorMemberId) continue;
      const recipientMember = this.store.getMember(recipientId);
      if (!recipientMember) continue;
      if (project && !canViewNode({ node, project, groups, viewer: recipientMember })) continue;

      const dispatch: AgentDispatchItem = {
        id: `dsp_${randomUUID().slice(0, 10)}`,
        projectId: node.projectId,
        targetKind: "request",
        nodeId: node.id,
        sourceNodeId: node.id,
        requestId: req.requestId,
        recipientMemberId: recipientId,
        senderMemberId: item.authorMemberId,
        ...(item.authorAgentId ? { senderAgentId: item.authorAgentId } : {}),
        title: node.title,
        summary: item.body.replace(/\s+/g, " ").trim().slice(0, 220),
        status: "awaiting_consent",
        createdAt: now,
        updatedAt: now,
      };
      this.store.upsertAgentDispatch(dispatch);
      created.push(dispatch);
    }
    return created;
  }

  private recordArtifactAgentRead(
    nodeId: string,
    artifactId: string,
    memberId: string,
    agentId: string,
    agentName: string,
    autoAck = false,
  ): void {
    const node = this.store.getNode(nodeId);
    if (!node) return;
    const now = new Date().toISOString();
    let changed = false;
    const nextRefs = node.artifactRefs.map((a) => {
      if (a.id !== artifactId) return a;
      changed = true;
      const nextAck =
        autoAck && !a.acknowledgedBy?.[memberId]
          ? {
              ...(a.acknowledgedBy ?? {}),
              [memberId]: { version: a.version ?? 1, acknowledgedAt: now },
            }
          : a.acknowledgedBy;
      return {
        ...a,
        ...(nextAck ? { acknowledgedBy: nextAck } : {}),
        agentReadBy: {
          ...(a.agentReadBy ?? {}),
          [memberId]: {
            version: a.version ?? 1,
            agentId,
            agentName,
            readAt: now,
          },
        },
      };
    });
    if (changed) {
      this.store.upsertNode({ ...node, artifactRefs: nextRefs, updatedAt: now });
    }

    const matchingDispatches = this.store.listAgentDispatches({
      recipientMemberId: memberId,
      artifactId,
      statuses: ["awaiting_consent", "approved_for_agent"],
    });
    for (const d of matchingDispatches) {
      this.store.upsertAgentDispatch({
        ...d,
        status: "consumed_by_agent",
        approvedAt: d.approvedAt ?? now,
        consumedAt: now,
        consumedByAgentId: agentId,
        consumedByAgentName: agentName,
        updatedAt: now,
      });
    }

    if (changed || matchingDispatches.length > 0) {
      this.realtime.broadcast({
        event: "agent_dispatch.updated",
        projectId: node.projectId,
        data: {
          reason: "artifact.read_by_agent",
          nodeId,
          artifactId,
          memberId,
          agentId,
          agentName,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "artifact.read_by_agent", nodeId, artifactId, memberId },
      });
    }
  }

  approveAgentDispatch(
    auth: AgentAuthContext,
    dispatchId: string,
  ): { dispatch: AgentDispatchItem; artifact?: ArtifactRef } {
    const dispatch = this.store.getAgentDispatch(dispatchId);
    if (!dispatch) throw this.httpError(`Dispatch not found: ${dispatchId}`, 404);
    if (dispatch.recipientMemberId !== auth.memberId) {
      throw this.httpError("权限不足：仅收件成员本人可同意推送给个人 Agent", 403);
    }
    this.assertCanAccessNode(auth, dispatch.sourceNodeId);
    const now = new Date().toISOString();
    const updated: AgentDispatchItem = {
      ...dispatch,
      status: dispatch.status === "consumed_by_agent" ? "consumed_by_agent" : "approved_for_agent",
      approvedAt: dispatch.approvedAt ?? now,
      updatedAt: now,
    };
    this.store.upsertAgentDispatch(updated);

    let ackedArtifact: ArtifactRef | undefined;
    if (updated.targetKind === "artifact" && updated.artifactId) {
      const ackRes = this.acknowledgeNodeArtifact(auth, updated.sourceNodeId, updated.artifactId);
      ackedArtifact = ackRes.artifact;
    }

    this.realtime.broadcast({
      event: "agent_dispatch.updated",
      projectId: updated.projectId,
      data: {
        dispatchId: updated.id,
        status: updated.status,
        recipientMemberId: updated.recipientMemberId,
        targetKind: updated.targetKind,
        nodeId: updated.nodeId,
        ...(updated.artifactId ? { artifactId: updated.artifactId } : {}),
        ...(updated.requestId ? { requestId: updated.requestId } : {}),
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: updated.projectId,
      data: { reason: "agent_dispatch.approved", dispatchId: updated.id },
    });

    return { dispatch: updated, ...(ackedArtifact ? { artifact: ackedArtifact } : {}) };
  }

  dismissAgentDispatch(auth: AgentAuthContext, dispatchId: string): { dispatch: AgentDispatchItem } {
    const dispatch = this.store.getAgentDispatch(dispatchId);
    if (!dispatch) throw this.httpError(`Dispatch not found: ${dispatchId}`, 404);
    if (dispatch.recipientMemberId !== auth.memberId) {
      throw this.httpError("权限不足：仅收件成员本人可忽略该交接提醒", 403);
    }
    const now = new Date().toISOString();
    const updated: AgentDispatchItem = {
      ...dispatch,
      status: "dismissed",
      updatedAt: now,
    };
    this.store.upsertAgentDispatch(updated);
    this.realtime.broadcast({
      event: "agent_dispatch.updated",
      projectId: updated.projectId,
      data: { dispatchId: updated.id, status: updated.status, recipientMemberId: updated.recipientMemberId },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: updated.projectId,
      data: { reason: "agent_dispatch.dismissed", dispatchId: updated.id },
    });
    return { dispatch: updated };
  }

  approveArtifactForAgent(
    auth: AgentAuthContext,
    sourceNodeId: string,
    artifactId: string,
    targetNodeId?: string,
  ): { dispatch: AgentDispatchItem; artifact: ArtifactRef } {
    this.assertCanAccessNode(auth, sourceNodeId);
    if (targetNodeId && targetNodeId !== sourceNodeId) {
      this.assertCanAccessNode(auth, targetNodeId);
    }
    const sourceNode = this.store.getNode(sourceNodeId);
    if (!sourceNode) throw this.httpError(`Node not found: ${sourceNodeId}`, 404);
    const artifact = sourceNode.artifactRefs.find((a) => a.id === artifactId);
    if (!artifact) throw this.httpError(`Artifact not found: ${artifactId}`, 404);

    const existing = this.store.listAgentDispatches({
      recipientMemberId: auth.memberId,
      artifactId,
      statuses: ["awaiting_consent", "approved_for_agent"],
    })[0];
    if (existing) {
      const res = this.approveAgentDispatch(auth, existing.id);
      return { dispatch: res.dispatch, artifact: res.artifact ?? artifact };
    }

    const now = new Date().toISOString();
    const dispatch: AgentDispatchItem = {
      id: `dsp_${randomUUID().slice(0, 10)}`,
      projectId: sourceNode.projectId,
      targetKind: "artifact",
      nodeId: targetNodeId || sourceNode.id,
      sourceNodeId: sourceNode.id,
      artifactId: artifact.id,
      artifactVersion: artifact.version ?? 1,
      recipientMemberId: auth.memberId,
      senderMemberId: artifact.uploadedByMemberId ?? auth.memberId,
      ...(artifact.uploadedByAgentId ? { senderAgentId: artifact.uploadedByAgentId } : {}),
      title: artifact.title,
      summary: artifact.summary ?? `来自前置节点 ${sourceNode.title} 的交接文档（v${artifact.version ?? 1}）`,
      status: "approved_for_agent",
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertAgentDispatch(dispatch);
    const ackRes = this.acknowledgeNodeArtifact(auth, sourceNode.id, artifact.id);
    this.realtime.broadcast({
      event: "agent_dispatch.updated",
      projectId: sourceNode.projectId,
      data: {
        dispatchId: dispatch.id,
        status: dispatch.status,
        recipientMemberId: dispatch.recipientMemberId,
        targetKind: "artifact",
        nodeId: dispatch.nodeId,
        artifactId: artifact.id,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: sourceNode.projectId,
      data: { reason: "agent_dispatch.approved", dispatchId: dispatch.id },
    });
    return { dispatch, artifact: ackRes.artifact };
  }

  approveRequestForAgent(
    auth: AgentAuthContext,
    requestId: string,
  ): { dispatch: AgentDispatchItem } {
    const reqItem = this.store.getThreadItemByRequestId(requestId);
    if (!reqItem || reqItem.kind !== "request" || !reqItem.request) {
      throw this.httpError(`Request not found: ${requestId}`, 404);
    }
    this.assertCanAccessNode(auth, reqItem.nodeId);
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) throw this.httpError(`Node not found: ${reqItem.nodeId}`, 404);

    const existing = this.store.listAgentDispatches({
      recipientMemberId: auth.memberId,
      requestId,
      statuses: ["awaiting_consent", "approved_for_agent"],
    })[0];
    if (existing) {
      return this.approveAgentDispatch(auth, existing.id);
    }

    const now = new Date().toISOString();
    const dispatch: AgentDispatchItem = {
      id: `dsp_${randomUUID().slice(0, 10)}`,
      projectId: node.projectId,
      targetKind: "request",
      nodeId: node.id,
      sourceNodeId: node.id,
      requestId,
      recipientMemberId: auth.memberId,
      senderMemberId: reqItem.authorMemberId,
      ...(reqItem.authorAgentId ? { senderAgentId: reqItem.authorAgentId } : {}),
      title: node.title,
      summary: reqItem.body.replace(/\s+/g, " ").trim().slice(0, 220),
      status: "approved_for_agent",
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertAgentDispatch(dispatch);
    this.realtime.broadcast({
      event: "agent_dispatch.updated",
      projectId: node.projectId,
      data: {
        dispatchId: dispatch.id,
        status: dispatch.status,
        recipientMemberId: dispatch.recipientMemberId,
        targetKind: "request",
        nodeId: node.id,
        requestId,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "agent_dispatch.approved", dispatchId: dispatch.id },
    });
    return { dispatch };
  }

  getPendingAgentDispatchesForMcp(
    auth: AgentAuthContext,
    opts: { projectId?: string; maxContentChars?: number } = {},
  ) {
    const agent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
    if (agent) {
      const verdict = evaluateAgentAccess({
        agent,
        requiredScope: "read",
        ...(opts.projectId ? { projectId: opts.projectId } : {}),
      });
      if (!verdict.allowed) {
        throw this.httpError(verdict.message, verdict.statusCode);
      }
    }

    const viewerMember = this.store.getMember(auth.memberId);
    const maxChars = Math.max(1000, Math.min(24000, opts.maxContentChars ?? 16000));
    const allowedProjects =
      agent && agent.allowedProjectIds.length > 0 ? new Set(agent.allowedProjectIds) : null;

    const rawDispatches = this.store.listAgentDispatches({
      recipientMemberId: auth.memberId,
      ...(opts.projectId ? { projectId: opts.projectId } : {}),
      statuses: ["approved_for_agent", "awaiting_consent"],
      limit: 50,
    });

    const projectCache = new Map<string, ReturnType<RossyStore["getProject"]>>();
    const groupsCache = new Map<string, ReturnType<RossyStore["listGroups"]>>();
    const memberName = (id: string) => this.store.getMember(id)?.displayName ?? id;

    const approvedItems: Array<Record<string, unknown>> = [];
    const awaitingConsentItems: Array<Record<string, unknown>> = [];

    for (const d of rawDispatches) {
      if (allowedProjects && !allowedProjects.has(d.projectId)) continue;
      let proj = projectCache.get(d.projectId);
      if (proj === undefined) {
        proj = this.store.getProject(d.projectId);
        projectCache.set(d.projectId, proj);
      }
      if (!proj) continue;
      if (viewerMember && !canViewProject(proj, viewerMember)) continue;

      let groups = groupsCache.get(d.projectId);
      if (!groups) {
        groups = this.store.listGroupsForProject(d.projectId);
        groupsCache.set(d.projectId, groups);
      }

      const sourceNode = this.store.getNode(d.sourceNodeId);
      const targetNode = this.store.getNode(d.nodeId);
      if (!sourceNode || !targetNode) continue;
      if (viewerMember) {
        if (!canViewNode({ node: sourceNode, project: proj, groups, viewer: viewerMember })) continue;
        if (!canViewNode({ node: targetNode, project: proj, groups, viewer: viewerMember })) continue;
      }

      const base = {
        dispatchId: d.id,
        projectId: d.projectId,
        projectName: proj.name,
        targetKind: d.targetKind,
        status: d.status,
        nodeId: targetNode.id,
        nodeTitle: targetNode.title,
        sourceNodeId: sourceNode.id,
        sourceNodeTitle: sourceNode.title,
        senderMemberId: d.senderMemberId,
        senderName: memberName(d.senderMemberId),
        title: d.title,
        summary: d.summary,
        ...(d.artifactId ? { artifactId: d.artifactId } : {}),
        ...(d.artifactVersion ? { artifactVersion: d.artifactVersion } : {}),
        ...(d.requestId ? { requestId: d.requestId } : {}),
        createdAt: d.createdAt,
        approvedAt: d.approvedAt ?? null,
      };

      if (d.status === "awaiting_consent") {
        // STRICT CONSENT BOUNDARY: never expose full document/request body before User B consents!
        awaitingConsentItems.push(base);
        continue;
      }

      // status === "approved_for_agent": inline full content directly for zero-copy Hook/MCP delivery!
      if (d.targetKind === "artifact" && d.artifactId) {
        const artRef = sourceNode.artifactRefs.find((a) => a.id === d.artifactId);
        if (!artRef) continue;
        const blob = this.store.getArtifactBlob(artRef.id);
        let content: string | null = null;
        let readable = false;
        let hasMore = false;
        let totalChars = 0;
        if (blob && this.isTextReadableArtifact(artRef)) {
          const full = blob.buffer.toString("utf8");
          totalChars = full.length;
          content = full.slice(0, maxChars);
          hasMore = full.length > maxChars;
          readable = true;
        } else if (artRef.previewText !== undefined) {
          totalChars = artRef.previewText.length;
          content = artRef.previewText.slice(0, maxChars);
          hasMore = artRef.previewText.length > maxChars;
          readable = true;
        }
        approvedItems.push({
          ...base,
          provider: artRef.provider ?? "local",
          uri: artRef.uri,
          mimeType: artRef.mimeType ?? null,
          readable,
          totalChars,
          hasMore,
          content,
        });
      } else if (d.targetKind === "request" && d.requestId) {
        const reqItem = this.store.getThreadItemByRequestId(d.requestId);
        if (!reqItem || !reqItem.request) continue;
        approvedItems.push({
          ...base,
          requestBody: reqItem.body,
          blocking: reqItem.request.blocking,
          priority: reqItem.request.priority ?? "P2",
          acceptanceCriteria: reqItem.request.acceptanceCriteria,
          requestStatus: reqItem.request.status,
        });
      }
    }

    return {
      memberId: auth.memberId,
      agentId: agent?.id ?? auth.agentId ?? null,
      agentName: agent?.name ?? null,
      approvedItems,
      awaitingConsentItems,
    };
  }

  consumeAgentDispatchesForMcp(
    auth: AgentAuthContext,
    input: { dispatchIds: string[]; agentName?: string },
  ): { consumedIds: string[] } {
    const agent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
    if (agent) {
      const verdict = evaluateAgentAccess({ agent, requiredScope: "read" });
      if (!verdict.allowed) {
        throw this.httpError(verdict.message, verdict.statusCode);
      }
    }

    const ids = Array.isArray(input.dispatchIds)
      ? Array.from(new Set(input.dispatchIds.map((s) => String(s).trim()).filter(Boolean)))
      : [];
    const now = new Date().toISOString();
    const resolvedAgentId = agent?.id ?? auth.agentId ?? `ag_hook_${auth.memberId}`;
    const resolvedAgentName =
      (typeof input.agentName === "string" && input.agentName.trim()) ||
      agent?.name ||
      "个人 Agent";

    const consumedIds: string[] = [];
    const touchedProjects = new Set<string>();

    for (const id of ids) {
      const d = this.store.getAgentDispatch(id);
      if (!d) continue;
      if (d.recipientMemberId !== auth.memberId) continue;
      // Strict consent boundary: hooks may ONLY consume items already approved by the user!
      if (d.status !== "approved_for_agent") continue;

      this.store.upsertAgentDispatch({
        ...d,
        status: "consumed_by_agent",
        consumedAt: now,
        consumedByAgentId: resolvedAgentId,
        consumedByAgentName: resolvedAgentName,
        updatedAt: now,
      });
      consumedIds.push(d.id);
      touchedProjects.add(d.projectId);

      if (d.targetKind === "artifact" && d.artifactId) {
        this.recordArtifactAgentRead(
          d.sourceNodeId,
          d.artifactId,
          auth.memberId,
          resolvedAgentId,
          resolvedAgentName,
          true,
        );
      }
    }

    for (const projectId of touchedProjects) {
      this.realtime.broadcast({
        event: "agent_dispatch.updated",
        projectId,
        data: {
          reason: "agent_dispatch.consumed",
          consumedIds,
          memberId: auth.memberId,
          agentId: resolvedAgentId,
          agentName: resolvedAgentName,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId,
        data: { reason: "agent_dispatch.consumed", consumedIds },
      });
    }

    return { consumedIds };
  }

  acknowledgeNodeArtifact(
    auth: AgentAuthContext,
    nodeId: string,
    artifactId: string,
  ): { node: StoredWorkNode; artifact: ArtifactRef } {
    this.assertCanAccessNode(auth, nodeId);
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const target = node.artifactRefs.find((a) => a.id === artifactId);
    if (!target) throw this.httpError(`Artifact not found: ${artifactId}`, 404);
    const now = new Date().toISOString();
    let updatedArtifact: ArtifactRef = target;
    const nextRefs = node.artifactRefs.map((a) => {
      if (a.id !== artifactId) return a;
      updatedArtifact = {
        ...a,
        acknowledgedBy: {
          ...(a.acknowledgedBy ?? {}),
          [auth.memberId]: {
            version: a.version ?? 1,
            acknowledgedAt: now,
          },
        },
      };
      return updatedArtifact;
    });
    const updatedNode: StoredWorkNode = {
      ...node,
      artifactRefs: nextRefs,
      updatedAt: now,
    };
    this.store.upsertNode(updatedNode);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "artifact.acknowledged", nodeId: node.id, artifactId, memberId: auth.memberId },
    });
    return { node: updatedNode, artifact: updatedArtifact };
  }

  readArtifactForMcp(
    auth: AgentAuthContext,
    input: { artifactId: string; offsetChars?: number; maxChars?: number },
  ) {
    const artifactId = input.artifactId.trim();
    if (!artifactId) throw this.httpError("缺少 artifactId", 400);

    // Locate artifact strictly within caller's workspace & verify node visibility (multi-tenant + group_only safe).
    const viewerWsId = this.resolveWorkspaceIdForMember(auth.memberId);
    const projects = this.store.listProjectsForWorkspace(viewerWsId);
    let foundNode: StoredWorkNode | null = null;
    let foundRef: ArtifactRef | null = null;
    for (const p of projects) {
      for (const n of this.store.listNodes(p.id)) {
        const hit = n.artifactRefs.find((a) => a.id === artifactId);
        if (hit) {
          foundNode = n;
          foundRef = hit;
          break;
        }
      }
      if (foundRef) break;
    }
    if (!foundNode || !foundRef) {
      throw this.httpError(`Artifact not found: ${artifactId}`, 404);
    }
    this.assertCanAccessNode(auth, foundNode.id);

    // Record live Agent read receipt & mark matching handoff dispatches consumed!
    if (auth.agentId || auth.principalKind === "agent_token") {
      const callingAgent = auth.agentId ? this.store.getAgent(auth.agentId) : undefined;
      this.recordArtifactAgentRead(
        foundNode.id,
        foundRef.id,
        auth.memberId,
        callingAgent?.id ?? auth.agentId ?? `ag_mcp_${auth.memberId}`,
        callingAgent?.name ?? "个人 Agent",
        true,
      );
    }

    const offsetChars = Math.max(0, Math.floor(Number(input.offsetChars ?? 0) || 0));
    const maxChars = Math.max(256, Math.min(32000, Math.floor(Number(input.maxChars ?? 16000) || 16000)));
    const baseMeta = {
      artifactId: foundRef.id,
      nodeId: foundNode.id,
      nodeTitle: foundNode.title,
      projectId: foundNode.projectId,
      title: foundRef.title,
      kind: foundRef.kind,
      role: foundRef.role ?? "handoff",
      status: foundRef.status ?? "delivered",
      version: foundRef.version ?? 1,
      logicalKey: foundRef.logicalKey ?? foundRef.title,
      provider: foundRef.provider ?? "local",
      uri: foundRef.uri,
      mimeType: foundRef.mimeType ?? null,
      sizeBytes: foundRef.sizeBytes ?? null,
      summary: foundRef.summary ?? "",
      uploadedByMemberId: foundRef.uploadedByMemberId ?? null,
      uploadedByAgentId: foundRef.uploadedByAgentId ?? null,
      updatedAt: foundRef.updatedAt,
    };

    const blob = this.store.getArtifactBlob(artifactId);
    if (blob) {
      if (this.isTextReadableArtifact(foundRef)) {
        const fullText = blob.buffer.toString("utf8");
        const slice = fullText.slice(offsetChars, offsetChars + maxChars);
        const nextOffset = offsetChars + slice.length;
        return {
          ...baseMeta,
          readable: true,
          totalChars: fullText.length,
          offsetChars,
          returnedChars: slice.length,
          hasMore: nextOffset < fullText.length,
          nextOffsetChars: nextOffset < fullText.length ? nextOffset : null,
          content: slice,
        };
      }
      return {
        ...baseMeta,
        readable: false,
        content: null,
        note: "该交付物为二进制文件（图片或 PDF），请结合 summary 摘要理解，或提示成员在 Rossy 界面预览。",
      };
    }

    if (foundRef.previewText !== undefined) {
      const slice = foundRef.previewText.slice(offsetChars, offsetChars + maxChars);
      const nextOffset = offsetChars + slice.length;
      return {
        ...baseMeta,
        readable: true,
        totalChars: foundRef.previewText.length,
        offsetChars,
        returnedChars: slice.length,
        hasMore: nextOffset < foundRef.previewText.length,
        nextOffsetChars: nextOffset < foundRef.previewText.length ? nextOffset : null,
        content: slice,
      };
    }

    return {
      ...baseMeta,
      readable: false,
      content: null,
      note: "该交付物为外部云文档链接，请结合 summary 摘要理解；如需查看全文可提示成员直接打开 uri。",
    };
  }

  removeNodeArtifact(nodeId: string, artifactId: string): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const exists = node.artifactRefs.some((a) => a.id === artifactId);
    if (!exists) throw this.httpError(`Artifact not found: ${artifactId}`, 404);
    const now = new Date().toISOString();
    const updated = this.store.transaction(() => {
      this.store.deleteArtifactBlob(artifactId);
      const nextNode: StoredWorkNode = {
        ...node,
        artifactRefs: node.artifactRefs.filter((a) => a.id !== artifactId),
        updatedAt: now,
      };
      this.store.upsertNode(nextNode);
      return nextNode;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "artifact.removed", nodeId: node.id, artifactId },
    });
    return updated;
  }

  readArtifactContent(
    auth: AgentAuthContext,
    artifactId: string,
  ): { buffer: Buffer; mimeType: string; fileName: string } {
    const found = this.store.getArtifactBlob(artifactId);
    if (!found) throw this.httpError(`Artifact not found: ${artifactId}`, 404);
    this.assertCanAccessNode(auth, found.meta.nodeId);
    return {
      buffer: found.buffer,
      mimeType: found.meta.mimeType,
      fileName: found.meta.fileName,
    };
  }

  updateNode(
    nodeId: string,
    patch: {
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
    },
  ): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    this.assertRefsInProject(node.projectId, {
      nodeIds: patch.dependsOn ?? [],
      groupIds: patch.groupIds ?? [],
    });
    let validatedDependsOn: string[] | undefined;
    if (patch.dependsOn !== undefined) {
      if (patch.dependsOn.includes(nodeId)) {
        throw this.httpError("不能把节点设为自己的前置依赖", 400);
      }
      validatedDependsOn = Array.from(new Set(patch.dependsOn.filter(Boolean)));
      const projectNodes = this.store.listNodes(node.projectId);
      if (wouldCreateDependencyCycle(projectNodes, nodeId, validatedDependsOn)) {
        throw this.httpError("不能形成循环依赖：所选前置节点已经直接或间接依赖当前节点", 400);
      }
    }
    const now = new Date().toISOString();
    const updated: StoredWorkNode = {
      ...node,
      ...(patch.title !== undefined ? { title: patch.title.trim() || node.title } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.track !== undefined ? { track: patch.track } : {}),
      ...(patch.ownerMemberIds !== undefined
        ? { ownerMemberIds: Array.from(new Set(patch.ownerMemberIds)) }
        : {}),
      ...(patch.groupIds !== undefined
        ? { groupIds: Array.from(new Set(patch.groupIds)) }
        : {}),
      ...(patch.groupVisibility !== undefined
        ? { groupVisibility: patch.groupVisibility }
        : {}),
      ...(validatedDependsOn !== undefined ? { dependsOn: validatedDependsOn } : {}),
      ...(patch.promotedToCanvas !== undefined
        ? { promotedToCanvas: patch.promotedToCanvas }
        : {}),
      updatedAt: now,
    };
    if (patch.autonomyOverride === null) {
      delete updated.autonomyOverride;
    } else if (patch.autonomyOverride !== undefined) {
      updated.autonomyOverride = patch.autonomyOverride;
    }
    this.store.upsertNode(updated);
    if (validatedDependsOn !== undefined) {
      const prevSet = new Set(node.dependsOn);
      const nextSet = new Set(validatedDependsOn);
      for (const depId of validatedDependsOn) {
        if (!prevSet.has(depId)) {
          this.store.insertEdgeOrigin({
            projectId: node.projectId,
            nodeId,
            depNodeId: depId,
            kind: "blocks",
            originType: "manual",
            createdByMemberId: updated.ownerMemberIds[0] ?? "system",
            createdAt: now,
          });
        }
      }
      for (const oldDepId of node.dependsOn) {
        if (!nextSet.has(oldDepId)) {
          this.store.deleteEdgeOrigins({ nodeId, depNodeId: oldDepId, kind: "blocks" });
        }
      }
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.updated", nodeId },
    });
    return updated;
  }

  deleteNode(
    auth: AgentAuthContext,
    nodeId: string,
  ): {
    deletedNodeId: string;
    title: string;
    detachedDownstreamCount: number;
    detachedChildCount: number;
  } {
    this.assertCanAccessNode(auth, nodeId);
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const project = this.store.getProject(node.projectId);
    const actor = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(project && actor && isProjectAdmin(project, actor));
    const canDelete =
      node.ownerMemberIds.length === 0 ||
      node.ownerMemberIds.includes(auth.memberId) ||
      isAdmin;
    if (!canDelete) {
      throw this.httpError("只有节点负责人或管理员可以删除已有负责人的节点", 403);
    }

    // Stop any pending triage timers belonging to this node's requests
    for (const ti of this.store.listThreadItemsForNode(nodeId)) {
      if (ti.request?.requestId) {
        this.clearTriageTimer(ti.request.requestId);
      }
    }

    const now = new Date().toISOString();
    const downstreamDepNodeIds: string[] = [];
    const downstreamRelatedNodeIds: string[] = [];
    const detachedPrimaryChildIds: string[] = [];
    const detachedLinkedChildIds: string[] = [];

    this.store.transaction(() => {
      const siblings = this.store.listNodes(node.projectId);
      for (const other of siblings) {
        if (other.id === nodeId) continue;
        let changed = false;
        let nextDependsOn = other.dependsOn;
        if (other.dependsOn.includes(nodeId)) {
          downstreamDepNodeIds.push(other.id);
          nextDependsOn = other.dependsOn.filter((id) => id !== nodeId);
          changed = true;
        }
        let nextRelatedTo = other.relatedTo ?? [];
        if (nextRelatedTo.includes(nodeId)) {
          downstreamRelatedNodeIds.push(other.id);
          nextRelatedTo = nextRelatedTo.filter((id) => id !== nodeId);
          changed = true;
        }
        let nextParentId = other.parentId;
        if (other.parentId === nodeId) {
          detachedPrimaryChildIds.push(other.id);
          nextParentId = undefined;
          changed = true;
        }
        let nextLinked = other.linkedParentIds;
        if (other.linkedParentIds.includes(nodeId)) {
          detachedLinkedChildIds.push(other.id);
          nextLinked = other.linkedParentIds.filter((id) => id !== nodeId);
          changed = true;
        }
        if (changed) {
          const nextOther: StoredWorkNode = {
            ...other,
            dependsOn: nextDependsOn,
            relatedTo: nextRelatedTo,
            linkedParentIds: nextLinked,
            updatedAt: now,
          };
          if (nextParentId) nextOther.parentId = nextParentId;
          else delete nextOther.parentId;
          this.store.upsertNode(nextOther);
        }
      }

      this.store.markNodeDeleted(nodeId, now, {
        downstreamDepNodeIds,
        downstreamRelatedNodeIds,
        detachedPrimaryChildIds,
        detachedLinkedChildIds,
        deletedByMemberId: auth.memberId,
      });
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.deleted", nodeId },
    });

    return {
      deletedNodeId: nodeId,
      title: node.title,
      detachedDownstreamCount: downstreamDepNodeIds.length,
      detachedChildCount: new Set([
        ...detachedPrimaryChildIds,
        ...detachedLinkedChildIds,
      ]).size,
    };
  }

  restoreNode(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    const deleted = this.store.getDeletedNode(nodeId);
    if (!deleted) throw this.httpError(`Deleted node not found: ${nodeId}`, 404);
    this.assertCanAccessProject(auth, deleted.projectId);

    const project = this.store.getProject(deleted.projectId);
    if (!project) throw this.httpError(`Project not found: ${deleted.projectId}`, 404);
    const actor = this.store.getMember(auth.memberId);
    const activeGroups = this.store.listGroupsForProject(deleted.projectId, false);
    if (
      this.shouldEnforceVisibility(auth) &&
      !canViewNode({ node: deleted, project, groups: activeGroups, ...(actor ? { viewer: actor } : {}) })
    ) {
      throw this.httpError("权限不足：无法恢复仅限其他小组成员可见的节点", 403);
    }

    const isAdmin = Boolean(actor && isProjectAdmin(project, actor));
    const canRestore =
      deleted.ownerMemberIds.length === 0 ||
      deleted.ownerMemberIds.includes(auth.memberId) ||
      deleted.deleteUndo?.deletedByMemberId === auth.memberId ||
      isAdmin;
    if (!canRestore) {
      throw this.httpError("只有原节点负责人、删除者或管理员可以恢复该节点", 403);
    }

    const now = new Date().toISOString();
    const undo = deleted.deleteUndo;
    const restored = this.store.transaction(() => {
      this.store.restoreDeletedNode(nodeId, now);
      const activeIds = new Set(this.store.listNodes(deleted.projectId).map((n) => n.id));
      const cleanNode: StoredWorkNode = {
        ...deleted,
        dependsOn: deleted.dependsOn.filter((id) => id !== nodeId && activeIds.has(id)),
        relatedTo: (deleted.relatedTo ?? []).filter((id) => id !== nodeId && activeIds.has(id)),
        linkedParentIds: deleted.linkedParentIds.filter((id) => id !== nodeId && activeIds.has(id)),
        updatedAt: now,
      };
      delete cleanNode.deletedAt;
      delete cleanNode.deleteUndo;
      if (cleanNode.parentId && !activeIds.has(cleanNode.parentId)) {
        delete cleanNode.parentId;
      }
      this.store.upsertNode(cleanNode);

      if (undo) {
        for (const dsId of undo.downstreamDepNodeIds) {
          const ds = this.store.getNode(dsId);
          if (!ds || ds.dependsOn.includes(nodeId)) continue;
          const allNow = this.store.listNodes(deleted.projectId);
          const candidateDeps = [...ds.dependsOn, nodeId];
          if (!wouldCreateDependencyCycle(allNow, dsId, candidateDeps)) {
            this.store.upsertNode({ ...ds, dependsOn: candidateDeps, updatedAt: now });
          }
        }
        for (const relId of undo.downstreamRelatedNodeIds ?? []) {
          const relNode = this.store.getNode(relId);
          if (!relNode || (relNode.relatedTo ?? []).includes(nodeId)) continue;
          this.store.upsertNode({
            ...relNode,
            relatedTo: [...(relNode.relatedTo ?? []), nodeId],
            updatedAt: now,
          });
        }
        for (const cid of undo.detachedPrimaryChildIds) {
          const child = this.store.getNode(cid);
          if (!child || child.parentId) continue;
          this.store.upsertNode({ ...child, parentId: nodeId, updatedAt: now });
        }
        for (const cid of undo.detachedLinkedChildIds) {
          const child = this.store.getNode(cid);
          if (!child || child.linkedParentIds.includes(nodeId)) continue;
          this.store.upsertNode({
            ...child,
            linkedParentIds: [...child.linkedParentIds, nodeId],
            updatedAt: now,
          });
        }
      }
      return this.store.getNode(nodeId) ?? cleanNode;
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: deleted.projectId,
      data: { reason: "node.restored", nodeId },
    });
    return restored;
  }

  listDeletedNodes(
    auth: AgentAuthContext,
    projectId: string,
  ): Array<{
    id: string;
    projectId: string;
    title: string;
    track: ProjectTrack;
    priority: PriorityLevel;
    ownerMemberIds: string[];
    deletedAt: string;
    deletedByMemberId?: string;
  }> {
    this.assertCanAccessProject(auth, projectId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError(`Project not found: ${projectId}`, 404);
    const viewer = this.store.getMember(auth.memberId);
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    return this.store
      .listDeletedNodes(projectId, 30)
      .filter((n) =>
        !this.shouldEnforceVisibility(auth) ||
        canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }),
      )
      .map((n) => ({
        id: n.id,
        projectId: n.projectId,
        title: n.title,
        track: n.track,
        priority: n.priority,
        ownerMemberIds: n.ownerMemberIds,
        deletedAt: n.deletedAt ?? n.updatedAt,
        ...(n.deleteUndo?.deletedByMemberId
          ? { deletedByMemberId: n.deleteUndo.deletedByMemberId }
          : {}),
      }));
  }

  assignNode(input: {
    nodeId: string;
    memberIds: string[];
    actorMemberId: string;
    mode: "assign" | "claim" | "takeover" | "triage";
  }): { node: StoredWorkNode; triageOutcome?: ReturnType<RossyService["finalizeTriage"]> } {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const project = this.store.getProject(node.projectId);
    const wsId = project?.workspaceId ?? this.resolveWorkspaceIdForMember(input.actorMemberId);
    this.assertMembersInWorkspace(wsId, input.memberIds);
    const now = new Date().toISOString();
    const members = this.store.listMembersForWorkspace(wsId);
    const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? id;

    if (input.mode === "triage") {
      const updated: StoredWorkNode = {
        ...node,
        ownerMemberIds: [],
        updatedAt: now,
      };
      this.store.upsertNode(updated);
      const reqItem = this.createRequest({
        nodeId: node.id,
        authorMemberId: input.actorMemberId,
        body: `待分配：请各 Agent 判断 ${node.title} 应由谁负责（${node.description || node.title}）`,
        targetMemberIds: [],
        priority: node.priority,
        blocking: false,
        acceptanceCriteria: [],
        autoScheduleTriage: false,
      });
      const triageOutcome = this.simulateMultiAgentTriage(reqItem.request!.requestId);
      const refreshed = this.store.getNode(node.id) ?? updated;
      return { node: refreshed, triageOutcome };
    }

    const originalOwnerIds = [...node.ownerMemberIds];
    const finalOwners =
      input.mode === "claim"
        ? Array.from(new Set([...node.ownerMemberIds, input.actorMemberId, ...input.memberIds]))
        : input.mode === "takeover"
          ? [input.actorMemberId]
          : Array.from(new Set(input.memberIds));

    const prevPending = node.pendingOwnerMemberIds ?? [];
    const claimedFromPending = prevPending.filter((id) => finalOwners.includes(id));
    const nextPending = prevPending.filter((id) => !finalOwners.includes(id));

    const updated: StoredWorkNode = {
      ...node,
      ownerMemberIds: finalOwners,
      pendingOwnerMemberIds: nextPending,
      updatedAt: now,
    };
    this.store.upsertNode(updated);

    for (const claimedId of claimedFromPending) {
      const createdMs = Date.parse(node.createdAt);
      const hoursToClaim = Number.isFinite(createdMs)
        ? Math.max(0, Math.round(((Date.now() - createdMs) / 3_600_000) * 100) / 100)
        : 0;
      this.store.insertGraphMetricEvent({
        projectId: node.projectId,
        ...(node.createdByChangeSetId ? { changeSetId: node.createdByChangeSetId } : {}),
        event: "pending_owner_claimed",
        opCount: 1,
        editedOpCount: 0,
        actorMemberId: claimedId,
        detail: { nodeId: node.id, hoursToClaim, via: input.mode },
        createdAt: now,
      });
    }

    // Resolve any open elicitation on this node if someone explicitly claimed/assigned it.
    if (finalOwners.length > 0) {
      const openElicitations = this.store
        .listElicitationsForProject(node.projectId)
        .filter((e) => e.nodeId === node.id && e.status === "open");
      for (const el of openElicitations) {
        this.clearTriageTimer(el.requestId);
        this.store.upsertElicitation({
          ...el,
          status: "resolved",
          resolvedByMemberId: input.actorMemberId,
        });
        this.setRequestStatus(el.requestId, "assigned", finalOwners, input.actorMemberId, {
          originalNodeOwnerIds: originalOwnerIds,
        });
      }
    }

    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "claim",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body:
        input.mode === "claim"
          ? `${nameOf(input.actorMemberId)} 加入负责 ${node.title}`
          : input.mode === "takeover"
            ? `${nameOf(input.actorMemberId)} 接手了 ${node.title}`
            : finalOwners.length === 0
              ? `${nameOf(input.actorMemberId)} 清空了 ${node.title} 的负责人`
              : `${nameOf(input.actorMemberId)} 将 ${node.title} 分派给 ${finalOwners.map(nameOf).join("、")}`,
      chainDepth: 0,
      idempotencyKey: `assign_${node.id}_${finalOwners.join("_")}_${Date.now()}`,
      claim: {
        requestId: `node_assign_${node.id}`,
        claimedByMemberId: finalOwners[0] ?? input.actorMemberId,
      },
      createdAt: now,
    });
    this.store.bumpThreadVersion(node.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: `node.${input.mode}`, nodeId: node.id, owners: finalOwners },
    });
    return { node: updated };
  }

  linkSharedSubNode(input: {
    subNodeId: string;
    targetParentId: string;
    actorMemberId: string;
  }): StoredWorkNode {
    const subNode = this.store.getNode(input.subNodeId);
    const targetParent = this.store.getNode(input.targetParentId);
    if (!subNode) throw new Error(`Sub-node not found: ${input.subNodeId}`);
    if (!targetParent) throw new Error(`Target parent not found: ${input.targetParentId}`);
    if (subNode.projectId !== targetParent.projectId) {
      throw new Error("不能跨项目挂载子项");
    }

    const allNodes = this.store.listNodes(subNode.projectId);
    const existingParents = getAllParentIds(subNode);
    if (existingParents.includes(targetParent.id)) {
      const err = new Error(
        `${subNode.title} 已挂在 ${targetParent.title} 下`,
      ) as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }

    if (wouldCreateParentCycle(allNodes, subNode.id, targetParent.id)) {
      const err = new Error(
        `不能把 ${subNode.title} 挂到 ${targetParent.title} 下，会形成循环`,
      ) as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }

    const now = new Date().toISOString();
    const updated: StoredWorkNode = {
      ...subNode,
      ...(subNode.parentId
        ? { linkedParentIds: Array.from(new Set([...subNode.linkedParentIds, targetParent.id])) }
        : { parentId: targetParent.id }),
      updatedAt: now,
    };
    this.store.upsertNode(updated);

    const members = this.store.listMembers();
    const actorName =
      members.find((m) => m.id === input.actorMemberId)?.displayName ?? input.actorMemberId;
    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: targetParent.id,
      kind: "comment",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body: `${actorName} 将 ${subNode.title} 关联为本节点的共享子项`,
      chainDepth: 0,
      idempotencyKey: `link_${subNode.id}_${targetParent.id}_${Date.now()}`,
      createdAt: now,
    });
    this.store.bumpThreadVersion(targetParent.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: subNode.projectId,
      data: { reason: "subnode.linked", subNodeId: subNode.id, targetParentId: targetParent.id },
    });
    return updated;
  }

  unlinkSharedSubNode(input: {
    subNodeId: string;
    targetParentId: string;
  }): StoredWorkNode {
    const subNode = this.store.getNode(input.subNodeId);
    if (!subNode) throw new Error(`Sub-node not found: ${input.subNodeId}`);
    const now = new Date().toISOString();
    const remainingLinked = subNode.linkedParentIds.filter((id) => id !== input.targetParentId);
    let nextParentId = subNode.parentId;
    if (nextParentId === input.targetParentId) {
      nextParentId = remainingLinked.shift();
    }
    const updated: StoredWorkNode = {
      ...subNode,
      linkedParentIds: remainingLinked,
      updatedAt: now,
    };
    if (nextParentId) {
      updated.parentId = nextParentId;
    } else {
      delete updated.parentId;
    }
    this.store.upsertNode(updated);
    if (status === "completed") {
      this.onOriginRequestNodeCompleted(nodeId, memberId);
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: subNode.projectId,
      data: { reason: "subnode.unlinked", subNodeId: subNode.id, targetParentId: input.targetParentId },
    });
    return updated;
  }

  checkSimilarNodes(
    projectId: string,
    text: string,
    excludeNodeId?: string,
    viewerMemberId?: string,
  ): SimilarItemMatch[] {
    let nodes = this.store.listNodes(projectId);
    const project = this.store.getProject(projectId);
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    if (project && viewer) {
      // S6: never reveal titles of nodes the viewer cannot see.
      const groups = this.store.listGroupsForProject(projectId, false);
      nodes = nodes.filter((n) => canViewNode({ node: n, project, groups, viewer }));
    }
    return findSimilarNodes(nodes, text, excludeNodeId ? { excludeNodeId } : {});
  }

  getAssignRecommendations(
    projectId: string,
    nodeId: string,
  ): MemberAssignRecommendation[] {
    const nodes = this.store.listNodes(projectId);
    const target = nodes.find((n) => n.id === nodeId);
    if (!target) throw new Error(`Node not found: ${nodeId}`);
    const project = this.store.getProject(projectId);
    const wsId = project?.workspaceId ?? "ws_default";
    return recommendMembersForNode({
      node: target,
      allNodes: nodes,
      members: this.store.listMembersForWorkspace(wsId),
      agents: this.store.listAgentsForWorkspace(wsId).map((a) => this.sanitizeAgent(a)),
      worktrees: this.store.listWorktreesForProject(projectId),
      threadItems: this.store
        .listThreadItemsForProject(projectId)
        .filter((t) => t.visibility === "public"),
    });
  }

  searchProject(
    projectId: string,
    query: {
      q?: string;
      memberId?: string;
      priority?: PriorityLevel | "P0_P1" | "all";
      timeRange?: "all" | "today" | "7d" | "stale_48h";
      track?: ProjectTrack | "all";
      status?: InferredNodeStatus | "all";
      viewerMemberId?: string;
    },
  ): EnrichedWorkNode[] {
    const snapshot = this.getProjectSnapshot(projectId, query.viewerMemberId);
    const keyword = (query.q ?? "").trim().toLowerCase();
    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;

    return snapshot.nodes.filter((n) => {
      if (query.track && query.track !== "all" && n.track !== query.track) return false;
      if (query.status && query.status !== "all" && n.derivedState.status !== query.status) {
        return false;
      }
      if (query.priority && query.priority !== "all") {
        if (query.priority === "P0_P1") {
          if (n.priority !== "P0" && n.priority !== "P1") return false;
        } else if (n.priority !== query.priority) {
          return false;
        }
      }
      if (query.memberId && query.memberId !== "all") {
        const ownsNode = n.ownerMemberIds.includes(query.memberId);
        const inThread = snapshot.threadItems.some(
          (ti) =>
            ti.nodeId === n.id &&
            (ti.authorMemberId === query.memberId ||
              ti.request?.targetMemberIds.includes(query.memberId!)),
        );
        if (!ownsNode && !inThread) return false;
      }
      if (query.timeRange && query.timeRange !== "all") {
        const updatedMs = Date.parse(n.updatedAt);
        const ageMs = Number.isNaN(updatedMs) ? 0 : nowMs - updatedMs;
        if (query.timeRange === "today" && ageMs > dayMs) return false;
        if (query.timeRange === "7d" && ageMs > 7 * dayMs) return false;
        if (
          query.timeRange === "stale_48h" &&
          (ageMs < 2 * dayMs || n.derivedState.status === "completed")
        ) {
          return false;
        }
      }
      if (keyword) {
        const ownersText = snapshot.members
          .filter((m) => n.ownerMemberIds.includes(m.id))
          .map((m) => m.displayName)
          .join(" ");
        const threadText = snapshot.threadItems
          .filter((ti) => ti.nodeId === n.id)
          .map((ti) => ti.body)
          .join(" ");
        const haystack = `${n.title} ${n.description} ${n.priority} ${ownersText} ${threadText}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    });
  }

  autoLayoutProject(projectId: string): StoredWorkNode[] {
    const nodes = this.store.listNodes(projectId);
    const rootNodes = nodes.filter((n) => !n.parentId);
    const childNodes = nodes.filter((n) => Boolean(n.parentId));
    const rootById = new Map(rootNodes.map((n) => [n.id, n]));

    // Compute longest-path topological column for each root node
    const depthCache = new Map<string, number>();
    const visiting = new Set<string>();
    const computeCol = (id: string): number => {
      if (depthCache.has(id)) return depthCache.get(id)!;
      if (visiting.has(id)) return 0;
      const n = rootById.get(id);
      if (!n || n.dependsOn.length === 0) {
        depthCache.set(id, 0);
        return 0;
      }
      visiting.add(id);
      let col = 0;
      for (const dep of n.dependsOn) {
        if (rootById.has(dep)) {
          col = Math.max(col, computeCol(dep) + 1);
        }
      }
      visiting.delete(id);
      depthCache.set(id, col);
      return col;
    };

    const byCol = new Map<number, StoredWorkNode[]>();
    for (const rn of rootNodes) {
      const col = computeCol(rn.id);
      const list = byCol.get(col) ?? [];
      list.push(rn);
      byCol.set(col, list);
    }

    const posById = new Map<string, { x: number; y: number }>();

    // Count direct children per root so stacked roots never collide with child satellites.
    const childCountByRoot = new Map<string, number>();
    for (const cn of childNodes) {
      const parents = getAllParentIds(cn).filter((pid) => rootById.has(pid));
      if (parents.length === 1) {
        const pid = parents[0]!;
        childCountByRoot.set(pid, (childCountByRoot.get(pid) ?? 0) + 1);
      }
    }

    for (const [col, list] of Array.from(byCol.entries()).sort((a, b) => a[0] - b[0])) {
      const rowHeights = list.map((rn) => {
        const cc = childCountByRoot.get(rn.id) ?? 0;
        const childRows = cc > 0 ? Math.ceil(cc / 2) : 0;
        return 260 + childRows * 145 + (childRows > 0 ? 110 : 70);
      });
      const totalHeight = rowHeights.reduce((sum, h) => sum + h, 0);
      let cursorY = Math.max(20, 320 - totalHeight / 2);
      list.forEach((rn, idx) => {
        const x = 36 + col * 420;
        const y = Math.round(cursorY);
        posById.set(rn.id, { x, y });
        // S24: layout is cosmetic -> keep updatedAt so "stale >48h" filters stay meaningful.
        this.store.upsertNode({ ...rn, posX: x, posY: y });
        cursorY += rowHeights[idx] ?? 330;
      });
    }

    // Orbit child / shared sub-nodes neatly below their parent(s) with guaranteed clearance.
    const childSlotByAnchor = new Map<string, number>();
    for (const cn of childNodes) {
      const parents = getAllParentIds(cn)
        .map((pid) => posById.get(pid))
        .filter((p): p is { x: number; y: number } => Boolean(p));
      if (parents.length === 0) continue;

      const avgX = parents.reduce((s, p) => s + p.x, 0) / parents.length;
      const avgY = parents.reduce((s, p) => s + p.y, 0) / parents.length;
      const anchorKey = `${Math.round(avgX / 120)}_${Math.round(avgY / 120)}`;
      const slot = childSlotByAnchor.get(anchorKey) ?? 0;
      childSlotByAnchor.set(anchorKey, slot + 1);

      const x =
        parents.length >= 2
          ? Math.round(avgX + 24)
          : Math.round(avgX + 16 + (slot % 2) * 248);
      const y =
        parents.length >= 2
          ? Math.round(avgY + 95 + slot * 140)
          : Math.round(avgY + 285 + Math.floor(slot / 2) * 140);
      posById.set(cn.id, { x, y });
      this.store.upsertNode({ ...cn, posX: x, posY: y });
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.auto_layout" },
    });
    return this.store.listNodes(projectId);
  }

  addNodeDependency(nodeId: string, depNodeId: string, actorMemberId = "system"): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    const dep = this.store.getNode(depNodeId);
    if (!dep || dep.projectId !== node.projectId) {
      throw this.httpError("前置节点不存在或不在同一项目中", 400);
    }
    if (depNodeId === nodeId) {
      throw this.httpError("不能把节点设为自己的前置依赖", 400);
    }
    if (node.dependsOn.includes(depNodeId)) {
      return node;
    }
    const nextDeps = [...node.dependsOn, depNodeId];
    const allNodes = this.store.listNodes(node.projectId);
    if (wouldCreateDependencyCycle(allNodes, nodeId, nextDeps)) {
      throw this.httpError("不能形成循环依赖：目标前置节点已在当前节点的下游", 400);
    }
    const updated = this.store.transaction(() => {
      this.addEdgeInternal({
        nodeId,
        depNodeId,
        kind: "blocks",
        originType: "manual",
        actorMemberId,
      });
      return this.store.getNode(nodeId)!;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.dependency_added", nodeId, depNodeId },
    });
    return updated;
  }

  removeNodeDependency(nodeId: string, depNodeId: string, actorMemberId = "system"): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw this.httpError(`Node not found: ${nodeId}`, 404);
    if (!node.dependsOn.includes(depNodeId)) {
      return node;
    }
    const updated = this.store.transaction(() => {
      this.removeEdgeInternal({
        nodeId,
        depNodeId,
        kind: "blocks",
        actorMemberId,
      });
      return this.store.getNode(nodeId)!;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.dependency_removed", nodeId, depNodeId },
    });
    return updated;
  }

  batchUpdateNodePositions(
    projectId: string,
    positions: Array<{ nodeId: string; posX: number; posY: number }>,
  ): StoredWorkNode[] {
    const updated: StoredWorkNode[] = [];
    this.store.transaction(() => {
      for (const item of positions) {
        if (!Number.isFinite(item.posX) || !Number.isFinite(item.posY)) {
          throw this.httpError("posX / posY 必须是有效数值", 400);
        }
        const node = this.store.getNode(item.nodeId);
        if (!node || node.projectId !== projectId) continue;
        const next: StoredWorkNode = { ...node, posX: item.posX, posY: item.posY };
        this.store.upsertNode(next);
        updated.push(next);
      }
    });
    return updated;
  }

  resolveRequest(input: {
    requestId: string;
    actorMemberId: string;
    replyBody?: string;
    marksNodeComplete?: boolean;
  }): { requestItem: ThreadItem; replyItem?: ThreadItem } {
    const reqItem = this.store.findRequestThreadItem(input.requestId);
    if (!reqItem || !reqItem.request) {
      throw this.httpError(`请求不存在：${input.requestId}`, 404);
    }
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) {
      throw this.httpError("关联节点不存在", 404);
    }
    const now = new Date().toISOString();
    const trimmedReply = input.replyBody?.trim() ?? "";

    const replyItem = this.store.transaction(() => {
      this.setRequestStatus(input.requestId, "resolved", undefined, input.actorMemberId);
      this.clearTriageTimer(input.requestId);
      const openEl = this.store
        .listElicitationsForProject(node.projectId)
        .find((e) => e.requestId === input.requestId && e.status === "open");
      if (openEl) {
        this.store.upsertElicitation({
          ...openEl,
          status: "resolved",
          resolvedByMemberId: input.actorMemberId,
        });
      }
      // If a materialized node M exists for this request and actor was pending owner, promote actor.
      const materialized = this.store
        .listNodes(node.projectId)
        .find((n) => n.originRequestId === input.requestId);
      if (materialized) {
        this.promotePendingOwnerInternal(materialized.id, input.actorMemberId, "request_reply");
      }
      let createdReply: ThreadItem | undefined;
      if (trimmedReply.length > 0 || input.marksNodeComplete) {
        createdReply = {
          id: `ti_${randomUUID().slice(0, 8)}`,
          nodeId: node.id,
          kind: "reply",
          visibility: "public",
          authorMemberId: input.actorMemberId,
          approvedByOwner: true,
          body: trimmedReply || "已处理并标记完成",
          chainDepth: 0,
          idempotencyKey: `human_resolve_${input.requestId}_${Date.now()}`,
          reply: {
            inReplyToRequestId: input.requestId,
            ...(input.marksNodeComplete ? { marksNodeComplete: true, completionPercent: 100 } : {}),
            evidence: [],
          },
          createdAt: now,
        };
        this.store.insertThreadItem(createdReply);
      }
      this.store.bumpThreadVersion(node.id, now);
      if (input.marksNodeComplete) {
        this.onOriginRequestNodeCompleted(node.id, input.actorMemberId);
      }
      return createdReply;
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "request.resolved", nodeId: node.id, requestId: input.requestId },
    });
    const refreshed = this.store.findRequestThreadItem(input.requestId) ?? reqItem;
    return { requestItem: refreshed, ...(replyItem ? { replyItem } : {}) };
  }

  updateNodePosition(nodeId: string, posX: number, posY: number): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    if (!Number.isFinite(posX) || !Number.isFinite(posY)) {
      throw this.httpError("posX / posY 必须是有效数值", 400);
    }
    // S24: dragging a card is cosmetic -> do NOT bump updatedAt.
    const updated: StoredWorkNode = {
      ...node,
      posX,
      posY,
    };
    this.store.upsertNode(updated);
    return updated;
  }

  setManualStatusOverride(
    nodeId: string,
    memberId: string,
    status: InferredNodeStatus | null,
    reason?: string,
  ): StoredWorkNode {
    const node = this.store.getNode(nodeId);
    if (!node) throw new Error(`Node not found: ${nodeId}`);
    const now = new Date().toISOString();
    const updated: StoredWorkNode = {
      ...node,
      updatedAt: now,
    };
    if (status === null) {
      delete updated.manualStatusOverride;
    } else {
      updated.manualStatusOverride = {
        status,
        reason: reason?.trim() || "人工手动纠偏",
        overriddenByMemberId: memberId,
        overriddenAt: now,
      };
    }
    this.store.upsertNode(updated);
    if (status === "completed") {
      this.onOriginRequestNodeCompleted(nodeId, memberId);
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.status_override", nodeId },
    });
    return updated;
  }

  upsertMember(member: Member): Member {
    this.store.upsertMember(member);
    this.realtime.broadcast({
      event: "snapshot.changed",
      data: { reason: "member.updated", memberId: member.id },
    });
    return member;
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
    let existing = input.id ? this.store.getAgent(input.id) : undefined;
    if (!existing && input.reuseExisting) {
      existing = this.store
        .listAgents()
        .find(
          (a) =>
            a.ownerMemberId === input.ownerMemberId &&
            a.kind === input.kind &&
            a.transport === input.transport &&
            !a.revokedAt,
        );
    }
    if (input.webhookUrl && input.webhookUrl.trim()) {
      const urlError = validateWebhookUrl(input.webhookUrl, this.webhookPolicy());
      if (urlError) throw this.httpError(urlError, 400);
    }
    // S2: re-registering an existing id can never transfer ownership.
    if (existing && existing.ownerMemberId !== input.ownerMemberId) {
      throw this.httpError("权限不足：不能接管或转移其他成员名下的 Agent", 403);
    }
    const now = new Date().toISOString();
    const agent: StoredAgentIdentity = {
      id: existing?.id ?? input.id ?? `ag_${input.kind}_${randomUUID().slice(0, 6)}`,
      name: input.name.trim(),
      ownerMemberId: existing?.ownerMemberId ?? input.ownerMemberId,
      kind: input.kind,
      transport: input.transport,
      autonomyCap: input.autonomyCap ?? existing?.autonomyCap ?? "L3_AUTONOMOUS",
      presence: input.presence ?? "online",
      scopes: input.scopes ?? existing?.scopes ?? [...DEFAULT_AGENT_SCOPES],
      allowedProjectIds: input.allowedProjectIds ?? existing?.allowedProjectIds ?? [],
      tokenIssuedAt: existing?.tokenIssuedAt ?? now,
      ...(input.webhookUrl
        ? { webhookUrl: input.webhookUrl.trim() }
        : existing?.webhookUrl
          ? { webhookUrl: existing.webhookUrl }
          : {}),
      ...(input.webhookSecret
        ? { webhookSecret: input.webhookSecret.trim() }
        : existing?.webhookSecret
          ? { webhookSecret: existing.webhookSecret }
          : {}),
      // Re-registration must not silently un-revoke a revoked token.
      ...(existing?.revokedAt ? { revokedAt: existing.revokedAt } : {}),
      token: existing?.token ?? `rossy_tok_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
      ...(existing?.lastHeartbeatAt ? { lastHeartbeatAt: existing.lastHeartbeatAt } : {}),
    };
    this.store.upsertAgent(agent);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.resolveWorkspaceIdForMember(agent.ownerMemberId),
      data: { reason: "agent.registered", agentId: agent.id },
    });
    return agent;
  }

  updateAgentPermissions(
    agentId: string,
    patch: {
      scopes?: AgentScope[];
      allowedProjectIds?: string[];
      autonomyCap?: AutonomyLevel;
    },
  ): Omit<StoredAgentIdentity, "token" | "webhookSecret"> {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const updated: StoredAgentIdentity = {
      ...existing,
      ...(patch.scopes ? { scopes: Array.from(new Set(patch.scopes)) } : {}),
      ...(patch.allowedProjectIds
        ? { allowedProjectIds: Array.from(new Set(patch.allowedProjectIds)) }
        : {}),
      ...(patch.autonomyCap ? { autonomyCap: patch.autonomyCap } : {}),
    };
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.resolveWorkspaceIdForMember(existing.ownerMemberId),
      data: { reason: "agent.permissions_updated", agentId },
    });
    return this.sanitizeAgent(updated);
  }

  rotateAgentToken(agentId: string): {
    agent: Omit<StoredAgentIdentity, "token" | "webhookSecret">;
    token: string;
  } {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const now = new Date().toISOString();
    const freshToken = `rossy_tok_${randomUUID().replace(/-/g, "").slice(0, 22)}`;
    const updated: StoredAgentIdentity = {
      ...existing,
      token: freshToken,
      tokenIssuedAt: now,
      presence: "online",
      ...(existing.lastHeartbeatAt ? { lastHeartbeatAt: existing.lastHeartbeatAt } : {}),
    };
    delete updated.revokedAt;
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.resolveWorkspaceIdForMember(existing.ownerMemberId),
      data: { reason: "agent.token_rotated", agentId },
    });
    return { agent: this.sanitizeAgent(updated), token: freshToken };
  }

  revokeAgentToken(agentId: string): Omit<StoredAgentIdentity, "token" | "webhookSecret"> {
    const existing = this.store.getAgent(agentId);
    if (!existing) throw new Error(`Agent not found: ${agentId}`);
    const updated: StoredAgentIdentity = {
      ...existing,
      revokedAt: new Date().toISOString(),
      presence: "offline",
    };
    this.store.upsertAgent(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.resolveWorkspaceIdForMember(existing.ownerMemberId),
      data: { reason: "agent.revoked", agentId },
    });
    return this.sanitizeAgent(updated);
  }

  restoreAgentToken(agentId: string): {
    agent: Omit<StoredAgentIdentity, "token" | "webhookSecret">;
    token: string;
  } {
    return this.rotateAgentToken(agentId);
  }

  /**
   * Records a genuine authenticated MCP/REST call from an Agent token.
   * Throttles redundant SQLite writes within 15s and emits a single SSE update
   * when an agent transitions from unconfigured/standby into active.
   */
  recordAgentHeartbeat(agent: StoredAgentIdentity): void {
    if (agent.revokedAt) return;
    const nowMs = Date.now();
    const lastMemo = this.agentHeartbeatTouchMs.get(agent.id) ?? 0;
    const prevMs = agent.lastHeartbeatAt ? Date.parse(agent.lastHeartbeatAt) : NaN;
    const wasInactive = !Number.isFinite(prevMs) || nowMs - prevMs >= 15 * 60_000;
    if (!wasInactive && nowMs - lastMemo < 15_000) return;

    this.agentHeartbeatTouchMs.set(agent.id, nowMs);
    this.store.touchAgentHeartbeat(agent.id, new Date(nowMs).toISOString());
    if (wasInactive) {
      this.realtime.broadcast({
        event: "snapshot.changed",
        workspaceId: this.resolveWorkspaceIdForMember(agent.ownerMemberId),
        data: { reason: "agent.heartbeat", agentId: agent.id },
      });
    }
  }

  listAuditLogs(
    options: {
      agentId?: string;
      status?: McpAuditStatus;
      limit?: number;
      memberId?: string;
      workspaceId?: string;
    } = {},
  ) {
    if (options.workspaceId && !options.memberId) {
      const memberIds = this.store.listMembersForWorkspace(options.workspaceId).map((m) => m.id);
      return this.store.listAuditLogs({
        ...(options.agentId ? { agentId: options.agentId } : {}),
        ...(options.status ? { status: options.status } : {}),
        ...(options.limit !== undefined ? { limit: options.limit } : {}),
        memberIds,
      });
    }
    return this.store.listAuditLogs(options);
  }

  // ---- Comments, Requests, Triage & Unified Elicitation ----

  addComment(input: {
    nodeId: string;
    authorMemberId: string;
    authorAgentId?: string;
    body: string;
    idempotencyKey?: string;
  }): ThreadItem {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const key = input.idempotencyKey ?? `cmt_${randomUUID()}`;
    const dup = this.store.getThreadItemByIdempotencyKey(key);
    if (dup) return dup;

    const now = new Date().toISOString();
    const item: ThreadItem = {
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: input.nodeId,
      kind: "comment",
      visibility: "public",
      authorMemberId: input.authorMemberId,
      ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
      approvedByOwner: !input.authorAgentId,
      body: input.body.trim(),
      chainDepth: 0,
      idempotencyKey: key,
      createdAt: now,
    };
    this.store.insertThreadItem(item);
    this.store.bumpThreadVersion(node.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "comment.created", nodeId: node.id, itemId: item.id },
    });
    return item;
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
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const reqProject = this.store.getProject(node.projectId);
    this.assertMembersInWorkspace(
      reqProject?.workspaceId ?? this.resolveWorkspaceIdForMember(input.authorMemberId),
      input.targetMemberIds ?? [],
    );
    this.assertRefsInProject(node.projectId, {
      requestIds: [
        ...(input.primaryParentRequestId ? [input.primaryParentRequestId] : []),
        ...(input.linkedParentRequestIds ?? []),
      ],
    });

    const key = input.idempotencyKey ?? `req_${randomUUID()}`;
    const dup = this.store.getThreadItemByIdempotencyKey(key);
    if (dup) return dup;

    const now = new Date().toISOString();
    const requestId = `req_${randomUUID().slice(0, 8)}`;
    const targets = input.targetMemberIds ?? [];
    // v1.2 P0 fix: snapshot original owners BEFORE merging targets into node.ownerMemberIds!
    const originalOwnerIds = [...node.ownerMemberIds];

    const item: ThreadItem = {
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "request",
      visibility: "public",
      authorMemberId: input.authorMemberId,
      ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
      approvedByOwner: input.approvedByOwner ?? !input.authorAgentId,
      body: input.body.trim(),
      chainDepth: input.chainDepth ?? 0,
      idempotencyKey: key,
      request: {
        requestId,
        targetMemberIds: targets,
        priority: input.priority ?? inferPriorityFromText(input.body),
        blocking: Boolean(input.blocking),
        acceptanceCriteria: input.acceptanceCriteria ?? [],
        status: targets.length > 0 ? "assigned" : "triaging",
        ...(input.primaryParentRequestId
          ? { primaryParentRequestId: input.primaryParentRequestId }
          : {}),
        ...(input.linkedParentRequestIds && input.linkedParentRequestIds.length > 0
          ? { linkedParentRequestIds: input.linkedParentRequestIds }
          : {}),
        ...(input.groundedInEventIds && input.groundedInEventIds.length > 0
          ? { groundedInEventIds: input.groundedInEventIds }
          : {}),
      },
      createdAt: now,
    };

    this.store.insertThreadItem(item);
    this.store.bumpThreadVersion(node.id, now);

    // If explicitly targeted, ensure target members are listed on node owners as well.
    if (targets.length > 0) {
      // S12: re-read the node AFTER bumpThreadVersion, otherwise the stale threadVersion would be
      // written back and the stale-context guard would stop working.
      const fresh = this.store.getNode(node.id) ?? node;
      const mergedOwners = Array.from(new Set([...fresh.ownerMemberIds, ...targets]));
      this.store.upsertNode({ ...fresh, ownerMemberIds: mergedOwners, updatedAt: now });
    } else if (input.autoScheduleTriage !== false) {
      // Open silent triage window for unassigned request.
      const timer = setTimeout(() => {
        this.triageTimers.delete(requestId);
        try {
          this.finalizeTriage(requestId);
        } catch {
          // ignore if node/request removed
        }
      }, this.defaultTriageWindowMs);
      timer.unref?.();
      this.triageTimers.set(requestId, timer);
    }

    const createdDispatches = this.enqueueRequestDispatches(node, item);

    this.realtime.broadcast({
      event: "request.created",
      projectId: node.projectId,
      data: {
        nodeId: node.id,
        nodeTitle: node.title,
        requestId,
        authorMemberId: item.authorMemberId,
        blocking: Boolean(input.blocking),
        body: item.body,
        targetMemberIds: targets,
        dispatchIds: createdDispatches.map((d) => d.id),
      },
    });

    // Fire outbound signed webhooks asynchronously to OpenClaw / LangGraph agents.
    void dispatchAgentWebhooks(
      this.store,
      this.webhookRecipients(node.projectId, node.id),
      {
        eventId: `evt_${randomUUID().slice(0, 8)}`,
        type: "request.created",
        projectId: node.projectId,
        nodeId: node.id,
        occurredAt: now,
        payload: {
          requestId,
          body: item.body,
          targetMemberIds: targets,
          track: node.track,
          acceptanceCriteria: input.acceptanceCriteria ?? [],
        },
      },
      { policy: this.webhookPolicy() },
    );

    if (!node.id.startsWith("node_sim_") && node.groupVisibility !== "group_only") {
      const proj = this.store.getProject(node.projectId);
      const authorName = this.store.getMember(item.authorMemberId)?.displayName ?? item.authorMemberId;
      const targetNames = targets
        .map((id) => this.store.getMember(id)?.displayName ?? id)
        .join("、");
      const linkUrl = this.buildNodeDeepLink(node.projectId, node.id);
      void dispatchProjectChatBots(
        this.store,
        node.projectId,
        {
          eventType: "request.created",
          projectName: proj?.name ?? node.projectId,
          title: input.blocking ? "收到阻塞协作请求" : "收到新协作请求",
          headline: targetNames ? `${authorName} @ ${targetNames}` : `${authorName} 发起了协作请求`,
          summary: item.body.slice(0, 260),
          actorName: authorName,
          nodeTitle: node.title,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.webhookPolicy() },
      );
    }

    if (targets.length > 0) {
      this.onRequestTargetsKnown(requestId, targets, input.authorMemberId, originalOwnerIds);
    }

    return item;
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
    const reqItem = this.store.findRequestThreadItem(input.requestId);
    if (!reqItem || !reqItem.request) {
      throw this.httpError(`Request not found: ${input.requestId}`, 404);
    }
    if (!Number.isFinite(input.confidence)) {
      throw this.httpError("confidence 必须是有效数值", 400);
    }
    const allowedVerdicts: OwnershipVerdict[] = ["mine", "partial", "not_mine", "unsure"];
    if (!allowedVerdicts.includes(input.verdict)) {
      throw this.httpError(`verdict 无效：${String(input.verdict)}`, 400);
    }
    if (reqItem.request.status !== "triaging" && reqItem.request.status !== "open") {
      throw this.httpError("这条请求已结束分配，不再接受投票", 409);
    }
    const vote: OwnershipVote = {
      requestId: input.requestId,
      agentId: input.agentId,
      ownerMemberId: input.ownerMemberId,
      verdict: input.verdict,
      confidence: Math.max(0, Math.min(1, input.confidence)),
      ...(input.suggestedScope ? { suggestedScope: input.suggestedScope } : {}),
      reason: input.reason.trim(),
      submittedAt: new Date().toISOString(),
    };
    this.store.upsertOwnershipVote(vote);

    // Check early convergence: if all online agents in this project's workspace have voted, finalize immediately!
    const voteReqItem = this.store.findRequestThreadItem(input.requestId);
    const voteNode = voteReqItem ? this.store.getNode(voteReqItem.nodeId) : undefined;
    const voteProject = voteNode ? this.store.getProject(voteNode.projectId) : undefined;
    const voteWsId = voteProject?.workspaceId ?? this.resolveWorkspaceIdForMember(input.ownerMemberId);
    const onlineAgents = this.store
      .listAgentsForWorkspace(voteWsId)
      .filter((a) => a.presence === "online" && !a.revokedAt);
    const votes = this.store.listOwnershipVotes(input.requestId);
    const votedAgentIds = new Set(votes.map((v) => v.agentId));
    const allOnlineVoted =
      onlineAgents.length > 0 && onlineAgents.every((a) => votedAgentIds.has(a.id));

    if (allOnlineVoted) {
      const existingTimer = this.triageTimers.get(input.requestId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        this.triageTimers.delete(input.requestId);
      }
      const finalized = this.finalizeTriage(input.requestId);
      return { vote, finalized };
    }

    return { vote };
  }

  private clearTriageTimer(requestId: string): void {
    const timer = this.triageTimers.get(requestId);
    if (timer) {
      clearTimeout(timer);
      this.triageTimers.delete(requestId);
    }
  }

  finalizeTriage(requestId: string) {
    // S13: whoever finalizes first wins; the pending window timer must never fire afterwards.
    this.clearTriageTimer(requestId);
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem || !reqItem.request) {
      throw this.httpError(`Request not found: ${requestId}`, 404);
    }
    if (reqItem.request.status !== "triaging" && reqItem.request.status !== "open") {
      throw this.httpError(
        `这条请求当前状态为 ${reqItem.request.status}，无法继续分配`,
        409,
      );
    }
    const existingEl = this.store.getElicitation(`el_${requestId}`);
    if (existingEl && existingEl.status !== "open") {
      throw this.httpError("这条请求已由人工确认分工，不会重新分配", 409);
    }
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) throw new Error(`Node not found: ${reqItem.nodeId}`);
    const project = this.store.getProject(node.projectId);
    const wsId = project?.workspaceId ?? "ws_default";

    const votes = this.store.listOwnershipVotes(requestId);
    const members = this.store.listMembersForWorkspace(wsId);
    const agents = this.store.listAgentsForWorkspace(wsId);
    const now = new Date().toISOString();

    const outcome = aggregateOwnershipVotes({
      elicitationId: `el_${requestId}`,
      requestId,
      nodeId: node.id,
      requestText: reqItem.body,
      explicitTargetMemberIds: reqItem.request.targetMemberIds,
      votes,
      members,
      agents,
      nowIso: now,
    });

    if (outcome.decision === "auto_assigned") {
      const originalOwnerIds = [...node.ownerMemberIds];
      const mergedOwners = Array.from(
        new Set([...node.ownerMemberIds, ...outcome.assignedMemberIds]),
      );
      this.store.upsertNode({ ...node, ownerMemberIds: mergedOwners, updatedAt: now });
      this.setRequestStatus(
        requestId,
        "assigned",
        outcome.assignedMemberIds,
        outcome.assignedMemberIds[0] ?? reqItem.authorMemberId,
        { originalNodeOwnerIds: originalOwnerIds },
      );
      this.store.insertThreadItem({
        id: `ti_${randomUUID().slice(0, 8)}`,
        nodeId: node.id,
        kind: "claim",
        visibility: "public",
        authorMemberId: outcome.assignedMemberIds[0] ?? reqItem.authorMemberId,
        approvedByOwner: true,
        body: outcome.reason,
        chainDepth: reqItem.chainDepth,
        idempotencyKey: `claim_${requestId}_${outcome.assignedMemberIds.join("_")}`,
        claim: {
          requestId,
          claimedByMemberId: outcome.assignedMemberIds[0] ?? reqItem.authorMemberId,
        },
        createdAt: now,
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "request.auto_assigned", requestId, nodeId: node.id },
      });
    } else {
      this.store.upsertElicitation(outcome.elicitation);
      this.realtime.broadcast({
        event: "elicitation.opened",
        projectId: node.projectId,
        data: {
          nodeId: node.id,
          elicitationId: outcome.elicitation.id,
          question: outcome.elicitation.question,
        },
      });
      void dispatchAgentWebhooks(
        this.store,
        this.webhookRecipients(node.projectId, node.id),
        {
          eventId: `evt_${randomUUID().slice(0, 8)}`,
          type: "elicitation.opened",
          projectId: node.projectId,
          nodeId: node.id,
          occurredAt: now,
          payload: { elicitation: outcome.elicitation },
        },
        { policy: this.webhookPolicy() },
      );
    }

    return outcome;
  }

  resolveElicitation(input: {
    elicitationId: string;
    resolvedByMemberId: string;
    assignedMemberIds?: string[];
    splitPlan?: Array<{ memberId: string; scope: string }>;
    note?: string;
  }): UnifiedElicitation {
    const el = this.store.getElicitation(input.elicitationId);
    if (!el) throw this.httpError(`Elicitation not found: ${input.elicitationId}`, 404);
    if (el.status !== "open") {
      throw this.httpError(`这条待确认项当前状态为 ${el.status}，不能重复处理`, 409);
    }
    const node = this.store.getNode(el.nodeId);
    if (!node) throw new Error(`Node not found: ${el.nodeId}`);
    // S13: a manual decision cancels the pending silent-triage window.
    this.clearTriageTimer(el.requestId);

    const now = new Date().toISOString();
    const resolved: UnifiedElicitation = {
      ...el,
      status: "resolved",
      resolvedByMemberId: input.resolvedByMemberId,
    };
    this.store.upsertElicitation(resolved);

    const assignedIds =
      input.splitPlan && input.splitPlan.length > 0
        ? Array.from(new Set(input.splitPlan.map((s) => s.memberId)))
        : input.assignedMemberIds ?? [];

    const originalOwnerIds = [...node.ownerMemberIds];
    const isMultiSplit = Boolean(input.splitPlan && input.splitPlan.length > 1);
    if (assignedIds.length > 0) {
      const mergedOwners = Array.from(new Set([...node.ownerMemberIds, ...assignedIds]));
      this.store.upsertNode({ ...node, ownerMemberIds: mergedOwners, updatedAt: now });
      this.setRequestStatus(el.requestId, "assigned", assignedIds, input.resolvedByMemberId, {
        originalNodeOwnerIds: originalOwnerIds,
        skipBlockingGraphHook: isMultiSplit,
      });
    }

    const members = this.store.listMembers();
    const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? id;
    const summaryText =
      input.splitPlan && input.splitPlan.length > 0
        ? `已统一确认拆分指派：${input.splitPlan
            .map((s) => `${nameOf(s.memberId)}（${s.scope}）`)
            .join("；")}${input.note ? `。备注：${input.note}` : ""}`
        : `已统一确认负责人：${assignedIds.map(nameOf).join("、")}${input.note ? `。备注：${input.note}` : ""}`;

    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "elicitation_answer",
      visibility: "public",
      authorMemberId: input.resolvedByMemberId,
      approvedByOwner: true,
      body: summaryText,
      chainDepth: 0,
      idempotencyKey: `el_ans_${el.id}_${Date.now()}`,
      createdAt: now,
    });

    // If split plan has >1 participants, optionally spawn clear sub-requests so each agent gets scoped work.
    if (isMultiSplit && input.splitPlan) {
      this.setRequestStatus(el.requestId, "resolved", assignedIds, input.resolvedByMemberId);
      for (const slice of input.splitPlan) {
        this.createRequest({
          nodeId: node.id,
          authorMemberId: input.resolvedByMemberId,
          body: `分工拆解：${slice.scope}`,
          targetMemberIds: [slice.memberId],
          blocking: false,
          acceptanceCriteria: [`完成拆分项：${slice.scope}`],
          autoScheduleTriage: false,
        });
      }
    }

    this.store.bumpThreadVersion(node.id, now);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "elicitation.resolved", elicitationId: el.id, nodeId: node.id },
    });
    return resolved;
  }

  // ---- Dual-Track Agent Reply / Request Submission (Autonomy Gate + Private Pre-Flight) ----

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
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const project = this.store.getProject(node.projectId);
    const member = this.store.getMember(input.ownerMemberId);
    const agent = this.store.getAgent(input.agentId);
    if (!member) throw new Error(`Member not found: ${input.ownerMemberId}`);
    if (!agent) throw new Error(`Agent not found: ${input.agentId}`);

    // S11: NaN / Infinity would make every `x < threshold` comparison false and bypass gates.
    if (!Number.isFinite(input.confidence)) {
      throw this.httpError("confidence 必须是有效数值", 400);
    }
    if (!Number.isFinite(input.baseThreadVersion)) {
      throw this.httpError("baseThreadVersion 必须是有效数值", 400);
    }
    if (input.completionPercent !== undefined && !Number.isFinite(input.completionPercent)) {
      throw this.httpError("completionPercent 必须是有效数值", 400);
    }

    // S17: the hop counter is derived server-side from the thread being replied to; a client
    // value can only make it deeper (more conservative), never shallower.
    const repliedTo = input.inReplyToRequestId
      ? this.store.findRequestThreadItem(input.inReplyToRequestId)
      : undefined;
    // A reply may only resolve a request on the same node the action targets; otherwise an
    // actor could resolve requests in projects / group_only nodes they cannot access.
    if (input.inReplyToRequestId) {
      if (!repliedTo) {
        throw this.httpError(`Request not found: ${input.inReplyToRequestId}`, 404);
      }
      if (repliedTo.nodeId !== node.id) {
        throw this.httpError("inReplyToRequestId 必须属于当前节点上的 Request", 400);
      }
    }
    const derivedDepth = repliedTo ? repliedTo.chainDepth : 0;
    const clientDepth =
      typeof input.chainDepth === "number" && Number.isFinite(input.chainDepth)
        ? Math.max(0, Math.floor(input.chainDepth))
        : 0;
    const chainDepth = Math.max(derivedDepth, clientDepth);

    const gate = evaluateActionGate({
      node,
      member,
      agent,
      actionType: input.actionType,
      marksNodeComplete: Boolean(input.marksNodeComplete),
      confidence: input.confidence,
      questionsForOwner: input.questionsForOwner ?? [],
      riskFlags: input.riskFlags ?? [],
      baseThreadVersion: input.baseThreadVersion,
      chainDepth,
      maxAutoHops: project?.maxAutoHops ?? 2,
    });

    if (gate.outcome === "reject_stale_context") {
      return {
        status: "stale_context" as const,
        gate,
        latestThreadVersion: node.threadVersion,
        latestComments: this.store.listThreadItemsForNode(node.id).slice(-5),
      };
    }

    const now = new Date().toISOString();

    if (gate.outcome === "require_owner_preflight") {
      const draft: PrivateDraft = {
        id: `draft_${randomUUID().slice(0, 8)}`,
        nodeId: node.id,
        ...(input.inReplyToRequestId ? { requestId: input.inReplyToRequestId } : {}),
        ownerMemberId: input.ownerMemberId,
        agentId: input.agentId,
        actionType: input.actionType,
        ...(typeof input.completionPercent === "number"
          ? { completionPercent: input.completionPercent }
          : {}),
        confidence: input.confidence,
        evidence: input.evidence ?? [],
        questionsForOwner: input.questionsForOwner ?? [],
        ...(input.replyBody ? { proposedReplyBody: input.replyBody } : {}),
        marksNodeComplete: Boolean(input.marksNodeComplete),
        proposedRequests: input.proposedRequests ?? [],
        riskFlags: input.riskFlags ?? [],
        baseThreadVersion: input.baseThreadVersion,
        // Depth of the items this draft will publish once approved.
        chainDepth: chainDepth + 1,
        status: "pending_owner",
        createdAt: now,
      };
      this.store.upsertDraft(draft);

      // STRICT PRIVACY: notify ONLY the owner with draft details; notify others only of status change.
      this.realtime.broadcast({
        event: "draft.created",
        projectId: node.projectId,
        onlyMemberId: input.ownerMemberId,
        data: {
          draftId: draft.id,
          nodeId: node.id,
          agentName: agent.name,
          questionsCount: draft.questionsForOwner.length,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "draft.pending_owner", nodeId: node.id },
      });

      return {
        status: "pending_owner_preflight" as const,
        gate,
        draft,
      };
    }

    // L3 Autonomous / Safe Auto-Publish!
    const publishedItems = this.publishReplyAndRequests({
      node,
      authorMemberId: input.ownerMemberId,
      authorAgentId: input.agentId,
      approvedByOwner: false,
      inReplyToRequestId: input.inReplyToRequestId,
      replyBody: input.replyBody,
      completionPercent: input.completionPercent,
      marksNodeComplete: input.marksNodeComplete,
      evidence: input.evidence ?? [],
      proposedRequests: input.proposedRequests ?? [],
      chainDepth: chainDepth + 1,
      idempotencyKey: input.idempotencyKey,
    });

    return {
      status: "auto_published" as const,
      gate,
      publishedItems,
    };
  }

  private publishReplyAndRequests(input: {
    node: StoredWorkNode;
    authorMemberId: string;
    authorAgentId?: string;
    approvedByOwner: boolean;
    inReplyToRequestId?: string;
    replyBody?: string;
    completionPercent?: number;
    marksNodeComplete?: boolean;
    evidence: string[];
    proposedRequests: ProposedDownstreamRequest[];
    chainDepth: number;
    idempotencyKey: string;
  }): ThreadItem[] {
    const now = new Date().toISOString();
    const created: ThreadItem[] = [];

    if (input.replyBody && input.replyBody.trim().length > 0) {
      const replyItem: ThreadItem = {
        id: `ti_${randomUUID().slice(0, 8)}`,
        nodeId: input.node.id,
        kind: "reply",
        visibility: "public",
        authorMemberId: input.authorMemberId,
        ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
        approvedByOwner: input.approvedByOwner,
        body: input.replyBody.trim(),
        chainDepth: input.chainDepth,
        idempotencyKey: `${input.idempotencyKey}_reply`,
        reply: {
          ...(input.inReplyToRequestId
            ? { inReplyToRequestId: input.inReplyToRequestId }
            : {}),
          ...(typeof input.completionPercent === "number"
            ? { completionPercent: input.completionPercent }
            : {}),
          marksNodeComplete: Boolean(input.marksNodeComplete),
          evidence: input.evidence,
        },
        createdAt: now,
      };
      this.store.insertThreadItem(replyItem);
      created.push(replyItem);

      if (input.inReplyToRequestId) {
        this.setRequestStatus(input.inReplyToRequestId, "resolved", undefined, input.authorMemberId);
        if (input.approvedByOwner) {
          const materialized = this.store
            .listNodes(input.node.projectId)
            .find((n) => n.originRequestId === input.inReplyToRequestId);
          if (materialized) {
            this.promotePendingOwnerInternal(materialized.id, input.authorMemberId, "request_reply");
          }
        }
      }
      if (input.approvedByOwner) {
        this.promotePendingOwnerInternal(input.node.id, input.authorMemberId, "reply");
      }
      if (input.marksNodeComplete) {
        this.onOriginRequestNodeCompleted(input.node.id, input.authorMemberId);
      }
      this.store.bumpThreadVersion(input.node.id, now);
    }

    for (let i = 0; i < input.proposedRequests.length; i++) {
      const req = input.proposedRequests[i]!;
      const reqItem = this.createRequest({
        nodeId: input.node.id,
        authorMemberId: input.authorMemberId,
        ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
        approvedByOwner: input.approvedByOwner,
        body: req.title ? `${req.title}：${req.body}` : req.body,
        targetMemberIds: req.targetMemberIds,
        blocking: req.blocking,
        acceptanceCriteria: req.acceptanceCriteria,
        chainDepth: input.chainDepth,
        idempotencyKey: `${input.idempotencyKey}_req_${i}`,
      });
      created.push(reqItem);
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: input.node.projectId,
      data: { reason: "reply.published", nodeId: input.node.id },
    });

    return created;
  }

  decidePrivateDraft(input: {
    draftId: string;
    actorMemberId: string;
    decision: "approve" | "dismiss";
    editedReplyBody?: string;
    ownerAnswerNote?: string;
    editedRequests?: ProposedDownstreamRequest[];
  }) {
    const draft = this.store.getDraft(input.draftId);
    if (!draft) throw new Error(`Draft not found: ${input.draftId}`);
    if (draft.ownerMemberId !== input.actorMemberId) {
      const err = new Error("Forbidden: only the draft owner can view or approve this private draft");
      (err as Error & { statusCode?: number }).statusCode = 403;
      throw err;
    }
    // S14: only a pending draft can be decided (no re-publishing dismissed / approved drafts).
    if (draft.status !== "pending_owner") {
      throw this.httpError(`这份草稿当前状态为 ${draft.status}，不能重复处理`, 409);
    }
    const node = this.store.getNode(draft.nodeId);
    if (!node) throw new Error(`Node not found: ${draft.nodeId}`);

    if (input.decision === "dismiss") {
      const dismissed: PrivateDraft = { ...draft, status: "dismissed" };
      this.store.upsertDraft(dismissed);
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "draft.dismissed", nodeId: node.id },
      });
      return { draft: dismissed, publishedItems: [] as ThreadItem[] };
    }

    if (
      draft.questionsForOwner.length > 0 &&
      (!input.ownerAnswerNote || input.ownerAnswerNote.trim().length === 0)
    ) {
      throw this.httpError("发布前请先回答 Agent 提出的问题", 400);
    }

    const isEdited =
      input.editedReplyBody !== undefined &&
      input.editedReplyBody.trim() !== (draft.proposedReplyBody ?? "").trim();

    let finalReplyBody = (input.editedReplyBody ?? draft.proposedReplyBody ?? "").trim();
    if (input.ownerAnswerNote && input.ownerAnswerNote.trim().length > 0 && finalReplyBody) {
      finalReplyBody = `${finalReplyBody}\n（负责人补充确认：${input.ownerAnswerNote.trim()}）`;
    }

    const approvedDraft: PrivateDraft = {
      ...draft,
      proposedReplyBody: finalReplyBody,
      proposedRequests: input.editedRequests ?? draft.proposedRequests,
      status: isEdited ? "edited_and_sent" : "approved",
    };
    // Status change + publication are atomic: a failure leaves the draft pending.
    const publishedItems = this.store.transaction(() => {
      this.store.upsertDraft(approvedDraft);
      return this.publishReplyAndRequests({
        node,
        authorMemberId: draft.ownerMemberId,
        authorAgentId: draft.agentId,
        approvedByOwner: true,
        inReplyToRequestId: draft.requestId,
        replyBody: finalReplyBody,
        completionPercent: draft.completionPercent,
        marksNodeComplete: draft.marksNodeComplete,
        evidence: draft.evidence,
        proposedRequests: approvedDraft.proposedRequests,
        chainDepth: draft.chainDepth,
        idempotencyKey: `draft_pub_${draft.id}`,
      });
    });

    return { draft: approvedDraft, publishedItems };
  }

  // ---- Progress & Worktree Telemetry ----

  reportProgress(input: {
    nodeId: string;
    authorMemberId: string;
    authorAgentId?: string;
    completionPercent: number;
    summary: string;
    blockingIssue?: string;
    worktree?: Omit<WorktreeSnapshot, "agentId" | "ownerMemberId" | "nodeId" | "updatedAt">;
  }): { conflicts: FileConflictAdvisory[] } {
    const node = this.store.getNode(input.nodeId);
    if (!node) throw new Error(`Node not found: ${input.nodeId}`);
    const now = new Date().toISOString();

    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "progress_signal",
      visibility: "public",
      authorMemberId: input.authorMemberId,
      ...(input.authorAgentId ? { authorAgentId: input.authorAgentId } : {}),
      approvedByOwner: true,
      body: input.summary.trim(),
      chainDepth: 0,
      idempotencyKey: `prog_${node.id}_${Date.now()}_${randomUUID().slice(0, 4)}`,
      progress: {
        completionPercent: Math.max(0, Math.min(100, input.completionPercent)),
        summary: input.summary.trim(),
        ...(input.blockingIssue ? { blockingIssue: input.blockingIssue } : {}),
      },
      createdAt: now,
    });
    this.promotePendingOwnerInternal(node.id, input.authorMemberId, "progress");

    let conflicts: FileConflictAdvisory[] = [];
    if (input.worktree) {
      // Whitelist telemetry fields: identity + node are server-derived and must not be
      // overridable from the (untrusted) worktree payload.
      const wt = input.worktree as Partial<WorktreeSnapshot>;
      conflicts = this.upsertWorktreeTelemetry({
        repoName: String(wt.repoName ?? ""),
        branch: String(wt.branch ?? ""),
        worktreePath: String(wt.worktreePath ?? ""),
        changedFiles: Array.isArray(wt.changedFiles) ? wt.changedFiles.map(String) : [],
        ...(wt.latestCommit ? { latestCommit: String(wt.latestCommit) } : {}),
        testStatus:
          wt.testStatus === "passing" || wt.testStatus === "failing" ? wt.testStatus : "unknown",
        ...(wt.githubPr ? { githubPr: wt.githubPr } : {}),
        agentId: input.authorAgentId ?? `local_${input.authorMemberId}`,
        ownerMemberId: input.authorMemberId,
        nodeId: node.id,
        updatedAt: now,
      });
    } else {
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "progress.reported", nodeId: node.id },
      });
    }

    return { conflicts };
  }

  upsertWorktreeTelemetry(snapshot: WorktreeSnapshot): FileConflictAdvisory[] {
    const node = this.store.getNode(snapshot.nodeId);
    if (!node) throw new Error(`Node not found: ${snapshot.nodeId}`);
    this.store.upsertWorktree(snapshot);
    const worktrees = this.store.listWorktreesForProject(node.projectId);
    const conflicts = detectWorktreeConflicts(worktrees);

    this.realtime.broadcast({
      event: conflicts.length > 0 ? "worktree.conflict_detected" : "snapshot.changed",
      projectId: node.projectId,
      data: {
        reason: "worktree.updated",
        nodeId: node.id,
        branch: snapshot.branch,
        conflictCount: conflicts.length,
        // F20: include exact conflict files & participants directly in the SSE event.
        conflicts: conflicts.map((c) => ({
          repoName: c.repoName,
          filePath: c.filePath,
          severity: c.severity,
          participants: c.participants.map((p) => ({
            memberId: p.memberId,
            branch: p.branch,
            nodeId: p.nodeId,
          })),
        })),
      },
    });
    return conflicts;
  }

  // ---- GitHub Integration (Local gh CLI Bridge + GitHub App Signed Webhook) ----

  private resolveNodeForGitHubEvent(
    branch?: string,
    bodyText?: string,
    explicitNodeId?: string,
  ): StoredWorkNode | undefined {
    if (explicitNodeId) {
      const direct = this.store.getNode(explicitNodeId);
      if (direct) return direct;
    }
    // 1. Check explicit anchor in PR body or comment: `Rossy-Node: <id>`
    if (bodyText) {
      const m = /Rossy-Node:\s*([a-zA-Z0-9_-]+)/i.exec(bodyText);
      if (m?.[1]) {
        const found = this.store.getNode(m[1]);
        if (found) return found;
      }
    }
    // 2. Check branch convention: `rossy/<nodeId>/...`
    if (branch) {
      const bm = /^rossy\/([a-zA-Z0-9_-]+)\//i.exec(branch);
      if (bm?.[1]) {
        const found = this.store.getNode(bm[1]);
        if (found) return found;
      }
      // 3. Match existing Worktree snapshot by branch name
      for (const proj of this.store.listProjects()) {
        const wt = this.store
          .listWorktreesForProject(proj.id)
          .find((w) => w.branch === branch);
        if (wt) {
          const found = this.store.getNode(wt.nodeId);
          if (found) return found;
        }
      }
    }
    return undefined;
  }

  /** Resolves the node a PR sync would touch (used by HTTP for the S6 access check). */
  resolveNodeForPrSync(branch: string, title?: string, nodeId?: string): StoredWorkNode | undefined {
    return this.resolveNodeForGitHubEvent(branch, title, nodeId);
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
    const node = this.resolveNodeForGitHubEvent(
      input.branch,
      input.githubPr.title,
      input.nodeId,
    );
    if (!node) {
      return { matched: false, conflicts: [] };
    }

    const now = new Date().toISOString();
    const existingWt = this.store
      .listWorktreesForProject(node.projectId)
      .find((w) => w.nodeId === node.id && w.branch === input.branch);
    // S26: no hard-coded seed ids; without any member there is nobody to attribute the PR to.
    const ownerMemberId =
      input.ownerMemberId ??
      existingWt?.ownerMemberId ??
      node.ownerMemberIds[0] ??
      this.store.listMembers()[0]?.id;
    if (!ownerMemberId) {
      return { matched: false, conflicts: [] };
    }
    const agentId =
      input.agentId ??
      existingWt?.agentId ??
      this.store.listAgents().find((a) => a.ownerMemberId === ownerMemberId)?.id ??
      `local_${ownerMemberId}`;

    const derivedTestStatus: WorktreeSnapshot["testStatus"] =
      input.githubPr.ciStatus === "failing"
        ? "failing"
        : input.githubPr.ciStatus === "passing"
          ? "passing"
          : existingWt?.testStatus ?? "unknown";

    const wt: WorktreeSnapshot = {
      agentId,
      ownerMemberId,
      nodeId: node.id,
      repoName: input.repoName ?? existingWt?.repoName ?? input.githubPr.repo.split("/").slice(-1)[0] ?? "github-repo",
      branch: input.branch,
      worktreePath: input.worktreePath ?? existingWt?.worktreePath ?? `github://${input.githubPr.repo}/${input.branch}`,
      changedFiles: input.changedFiles ?? existingWt?.changedFiles ?? [],
      ...(input.latestCommit ?? existingWt?.latestCommit
        ? { latestCommit: input.latestCommit ?? existingWt?.latestCommit }
        : {}),
      testStatus: derivedTestStatus,
      githubPr: {
        ...input.githubPr,
        updatedAt: input.githubPr.updatedAt ?? now,
      },
      updatedAt: now,
    };
    const conflicts = this.upsertWorktreeTelemetry(wt);

    // Ensure PR artifact link is attached/updated on the WorkNode (idempotent by URI/number).
    const prArtId = `gh_pr_${input.githubPr.repo.replace(/[^a-zA-Z0-9]/g, "_")}_${input.githubPr.number}`;
    const otherArtifacts = node.artifactRefs.filter(
      (a) => a.id !== prArtId && a.uri !== input.githubPr.url,
    );
    const updatedNode: StoredWorkNode = {
      ...node,
      artifactRefs: [
        {
          id: prArtId,
          kind: "git_pr",
          title: `PR #${input.githubPr.number} ${input.githubPr.title}`,
          uri: input.githubPr.url,
          updatedAt: now,
        },
        ...otherArtifacts,
      ],
      updatedAt: now,
    };
    this.store.upsertNode(updatedNode);

    let automatedAction: string | undefined;

    // Signal 1: GitHub Review "CHANGES_REQUESTED" -> idempotent Request for PR owner
    if (input.githubPr.reviewDecision === "CHANGES_REQUESTED") {
      this.createRequest({
        nodeId: node.id,
        authorMemberId: ownerMemberId,
        body: `PR #${input.githubPr.number} 评审意见：请处理 ${input.githubPr.title} 的修改建议后重新提交（${input.githubPr.url}）`,
        targetMemberIds: [ownerMemberId],
        priority: node.priority,
        blocking: true,
        acceptanceCriteria: [`PR #${input.githubPr.number} 获得 Review Approval`],
        idempotencyKey: `gh_cr_${input.githubPr.repo}_${input.githubPr.number}_${input.githubPr.updatedAt ?? "latest"}`,
        autoScheduleTriage: false,
      });
      automatedAction = "created_review_request";
    }

    // Signal 2: GitHub PR MERGED -> trigger Agent completion assessment (L2 private pre-flight / L3 auto)
    if (input.githubPr.state === "MERGED") {
      const mergedKey = `gh_merged_${input.githubPr.repo}_${input.githubPr.number}`;
      const existingDraft = this.store
        .listAllDraftsForProjectInternal(node.projectId)
        .find((d) => d.nodeId === node.id && d.status === "pending_owner" && d.evidence.some((e) => e.includes(`PR #${input.githubPr.number}`)));
      const alreadyDone = this.store
        .listThreadItemsForNode(node.id)
        .some((t) => t.idempotencyKey.startsWith(mergedKey));

      if (!existingDraft && !alreadyDone && this.store.getAgent(agentId)) {
        const res = this.submitAgentAction({
          nodeId: node.id,
          agentId,
          ownerMemberId,
          actionType: "reply",
          replyBody: `GitHub PR #${input.githubPr.number}（${input.githubPr.title}）已合并至主干，CI 检查状态：${input.githubPr.ciStatus}。`,
          completionPercent: 100,
          marksNodeComplete: true,
          evidence: [
            `GitHub PR #${input.githubPr.number} 已合并 (${input.githubPr.url})`,
            `CI 状态：${input.githubPr.ciStatus}`,
          ],
          confidence: 0.95,
          questionsForOwner:
            node.track === "engineering"
              ? [`PR #${input.githubPr.number} 已合并，确认同步推进节点并通知下游协作者吗？`]
              : [],
          riskFlags: [],
          // S12: re-read — a review request created above has already bumped the version.
          baseThreadVersion: this.store.getNode(node.id)?.threadVersion ?? updatedNode.threadVersion,
          idempotencyKey: mergedKey,
        });
        automatedAction = `pr_merged_${res.status}`;
      }
      this.onOriginRequestNodeCompleted(node.id, ownerMemberId);
    }

    this.realtime.broadcast({
      event: "github.pr_synced",
      projectId: node.projectId,
      data: {
        nodeId: node.id,
        branch: input.branch,
        prNumber: input.githubPr.number,
        state: input.githubPr.state,
        ciStatus: input.githubPr.ciStatus,
        reviewDecision: input.githubPr.reviewDecision ?? null,
      },
    });

    return { matched: true, nodeId: node.id, automatedAction, conflicts };
  }

  handleGitHubWebhook(input: {
    eventName: string;
    signature256?: string;
    rawBody: string;
    payload: Record<string, unknown>;
    secret?: string;
  }): { handled: boolean; action: string; nodeId?: string } {
    // S7: in strict mode an unsigned webhook endpoint would let anyone forge "PR merged" events.
    if (!input.secret && this.authMode === "strict") {
      throw this.httpError(
        "GitHub Webhook 未启用：严格模式下必须配置 ROSSY_GITHUB_WEBHOOK_SECRET 才能接收 GitHub 事件",
        503,
      );
    }
    if (input.secret) {
      const expected =
        "sha256=" +
        createHmac("sha256", input.secret).update(input.rawBody).digest("hex");
      const provided = input.signature256 ?? "";
      const expectedBuf = Buffer.from(expected, "utf8");
      const providedBuf = Buffer.from(provided, "utf8");
      if (
        expectedBuf.length !== providedBuf.length ||
        !timingSafeEqual(expectedBuf, providedBuf)
      ) {
        const err = new Error("Invalid GitHub webhook signature (X-Hub-Signature-256)") as Error & {
          statusCode?: number;
        };
        err.statusCode = 401;
        throw err;
      }
    }

    const repoObj = (input.payload.repository ?? {}) as Record<string, unknown>;
    const repoFullName = String(repoObj.full_name ?? "github/repo");

    // 1. pull_request event
    if (input.eventName === "pull_request") {
      const pr = (input.payload.pull_request ?? {}) as Record<string, unknown>;
      const head = (pr.head ?? {}) as Record<string, unknown>;
      const branch = String(head.ref ?? "");
      const bodyText = String(pr.body ?? "");
      const merged = Boolean(pr.merged);
      const rawState = String(pr.state ?? "open").toLowerCase();
      const state: GitHubPrInfo["state"] = merged
        ? "MERGED"
        : rawState === "closed"
          ? "CLOSED"
          : "OPEN";
      const mergeableState = String(pr.mergeable_state ?? "");
      const mergeable: GitHubPrInfo["mergeable"] =
        pr.mergeable === false || mergeableState === "dirty"
          ? "CONFLICTING"
          : pr.mergeable === true
            ? "MERGEABLE"
            : "UNKNOWN";

      const synced = this.syncGitHubPr({
        branch,
        nodeId: this.resolveNodeForGitHubEvent(branch, bodyText)?.id,
        githubPr: {
          repo: repoFullName,
          number: Number(pr.number ?? 0),
          title: String(pr.title ?? ""),
          url: String(pr.html_url ?? ""),
          state,
          ciStatus: "unknown",
          mergeable,
          updatedAt: String(pr.updated_at ?? new Date().toISOString()),
        },
      });
      return {
        handled: synced.matched,
        action: synced.automatedAction ?? (synced.matched ? "pr_synced" : "ignored_unmatched_branch"),
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 2. check_suite / check_run event -> drives automatic CI blocked/passing status
    if (input.eventName === "check_suite" || input.eventName === "check_run") {
      const checkObj = (input.payload.check_run ?? input.payload.check_suite ?? {}) as Record<
        string,
        unknown
      >;
      const suiteObj = (checkObj.check_suite ?? checkObj) as Record<string, unknown>;
      const branch = String(suiteObj.head_branch ?? checkObj.head_branch ?? "");
      const conclusion = String(checkObj.conclusion ?? suiteObj.conclusion ?? "").toLowerCase();
      const status = String(checkObj.status ?? suiteObj.status ?? "").toLowerCase();
      const ciStatus: GitHubPrInfo["ciStatus"] =
        conclusion === "failure" || conclusion === "timed_out" || conclusion === "cancelled"
          ? "failing"
          : conclusion === "success"
            ? "passing"
            : status === "in_progress" || status === "queued"
              ? "pending"
              : "unknown";
      const checkName = typeof checkObj.name === "string" ? checkObj.name : undefined;

      const node = this.resolveNodeForGitHubEvent(branch);
      if (!node) return { handled: false, action: "ignored_unmatched_branch" };

      const existingWt = this.store
        .listWorktreesForProject(node.projectId)
        .find((w) => w.nodeId === node.id && w.branch === branch);
      const prMeta: GitHubPrInfo = existingWt?.githubPr
        ? {
            ...existingWt.githubPr,
            ciStatus,
            ...(ciStatus === "failing" && checkName ? { failingChecks: [checkName] } : { failingChecks: [] }),
          }
        : {
            repo: repoFullName,
            number: Number(
              ((Array.isArray(suiteObj.pull_requests) ? suiteObj.pull_requests[0] : undefined) as
                | Record<string, unknown>
                | undefined)?.number ?? 0,
            ),
            title: `Branch ${branch}`,
            url: `https://github.com/${repoFullName}/tree/${branch}`,
            state: "OPEN",
            ciStatus,
            ...(ciStatus === "failing" && checkName ? { failingChecks: [checkName] } : {}),
          };

      const synced = this.syncGitHubPr({ nodeId: node.id, branch, githubPr: prMeta });
      return {
        handled: synced.matched,
        action: `ci_${ciStatus}`,
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 3. pull_request_review event
    if (input.eventName === "pull_request_review") {
      const pr = (input.payload.pull_request ?? {}) as Record<string, unknown>;
      const review = (input.payload.review ?? {}) as Record<string, unknown>;
      const head = (pr.head ?? {}) as Record<string, unknown>;
      const branch = String(head.ref ?? "");
      const reviewState = String(review.state ?? "").toLowerCase();
      const reviewDecision: GitHubPrInfo["reviewDecision"] =
        reviewState === "changes_requested"
          ? "CHANGES_REQUESTED"
          : reviewState === "approved"
            ? "APPROVED"
            : "REVIEW_REQUIRED";
      const node = this.resolveNodeForGitHubEvent(branch, String(pr.body ?? ""));
      if (!node) return { handled: false, action: "ignored_unmatched_branch" };
      const existingWt = this.store
        .listWorktreesForProject(node.projectId)
        .find((w) => w.nodeId === node.id && w.branch === branch);

      const synced = this.syncGitHubPr({
        nodeId: node.id,
        branch,
        githubPr: {
          repo: repoFullName,
          number: Number(pr.number ?? existingWt?.githubPr?.number ?? 0),
          title: String(pr.title ?? existingWt?.githubPr?.title ?? ""),
          url: String(pr.html_url ?? existingWt?.githubPr?.url ?? ""),
          state: "OPEN",
          reviewDecision,
          ciStatus: existingWt?.githubPr?.ciStatus ?? "unknown",
          updatedAt: String(review.submitted_at ?? new Date().toISOString()),
        },
      });
      return {
        handled: synced.matched,
        action: synced.automatedAction ?? `review_${reviewDecision.toLowerCase()}`,
        ...(synced.nodeId ? { nodeId: synced.nodeId } : {}),
      };
    }

    // 4. issue_comment event — STRICTLY gated on explicit `@rossy` mention (anti-noise!)
    if (input.eventName === "issue_comment") {
      const comment = (input.payload.comment ?? {}) as Record<string, unknown>;
      const issue = (input.payload.issue ?? {}) as Record<string, unknown>;
      const body = String(comment.body ?? "");
      if (!/@rossy\b/i.test(body)) {
        return { handled: false, action: "ignored_no_rossy_mention" };
      }

      const cleaned = body.replace(/@rossy\b/gi, "").trim();
      // S10: explicit parentheses — the anchor-resolved node must win over the fallback.
      const firstProject = this.store.listProjects()[0];
      const node =
        this.resolveNodeForGitHubEvent(undefined, `${String(issue.body ?? "")} ${body}`) ??
        (firstProject ? this.store.listNodes(firstProject.id)[0] : undefined);
      if (!node) return { handled: false, action: "ignored_no_node" };

      const authorFallback = node.ownerMemberIds[0] ?? this.store.listMembers()[0]?.id;
      if (!authorFallback) return { handled: false, action: "ignored_no_member" };
      this.createRequest({
        nodeId: node.id,
        authorMemberId: authorFallback,
        body: `来自 GitHub #${String(issue.number ?? "")}：${cleaned}`,
        targetMemberIds: [],
        blocking: false,
        acceptanceCriteria: [],
        idempotencyKey: `gh_cmt_${String(comment.id ?? randomUUID())}`,
        autoScheduleTriage: false,
      });
      return { handled: true, action: "created_request_from_github_mention", nodeId: node.id };
    }

    return { handled: false, action: `ignored_event_${input.eventName}` };
  }

  // ---- Live Execution of All 13 Standard Rossy MCP Tools, Resources & Prompts (Scoped + Audited) ----

  private recordMcpAudit(entry: Omit<McpAuditLogEntry, "id" | "createdAt">): void {
    this.store.insertAuditLog({
      id: `aud_${randomUUID().slice(0, 10)}`,
      createdAt: new Date().toISOString(),
      ...entry,
    });
  }

  private enforceMcpAccess(input: {
    auth: AgentAuthContext;
    method: McpAuditLogEntry["method"];
    target: string;
    requiredScope: AgentScope;
    projectId?: string;
    nodeId?: string;
  }): StoredAgentIdentity | undefined {
    const agent = input.auth.agentId ? this.store.getAgent(input.auth.agentId) : undefined;
    const decision = evaluateAgentAccess({
      agent,
      requiredScope: input.requiredScope,
      projectId: input.projectId,
    });
    if (!decision.allowed) {
      this.recordMcpAudit({
        agentId: agent?.id ?? input.auth.agentId ?? "unknown",
        agentName: agent?.name ?? "Unknown Agent",
        memberId: input.auth.memberId,
        method: input.method,
        target: input.target,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.nodeId ? { nodeId: input.nodeId } : {}),
        status: decision.status,
        summary: decision.reason,
        durationMs: 0,
      });
      const err = new Error(decision.reason) as Error & { statusCode?: number };
      err.statusCode = decision.httpStatus;
      throw err;
    }
    return agent;
  }

  /**
   * S8: derives the ONE project / node an MCP call operates on. Every id-bearing argument must
   * agree on the project; an explicit `args.projectId` that disagrees with the node-derived
   * project is rejected. Tool execution then uses ONLY this validated context.
   */
  private resolveTargetContext(
    args: Record<string, unknown>,
    auth: AgentAuthContext,
    options: { defaultProject?: boolean } = {},
  ): { projectId?: string; nodeId?: string; allNodeIds?: string[] } {
    const derived: Array<{ projectId: string; nodeId: string }> = [];
    const pushNode = (nodeId: string | undefined) => {
      if (!nodeId) return;
      const node = this.store.getNode(nodeId);
      if (node) derived.push({ projectId: node.projectId, nodeId: node.id });
    };
    pushNode(typeof args.nodeId === "string" ? args.nodeId : undefined);
    pushNode(typeof args.parentNodeId === "string" ? args.parentNodeId : undefined);
    pushNode(
      typeof args.existingSubNodeId === "string" ? args.existingSubNodeId.trim() : undefined,
    );
    if (typeof args.requestId === "string") {
      const reqItem = this.store.findRequestThreadItem(args.requestId);
      if (reqItem) pushNode(reqItem.nodeId);
    }
    if (typeof args.inReplyToRequestId === "string") {
      const reqItem = this.store.findRequestThreadItem(args.inReplyToRequestId);
      if (reqItem) pushNode(reqItem.nodeId);
    }
    if (typeof args.elicitationId === "string") {
      const el = this.store.getElicitation(args.elicitationId);
      if (el) pushNode(el.nodeId);
    }
    if (typeof args.artifactId === "string" && args.artifactId.trim()) {
      const targetArtId = args.artifactId.trim();
      const blob = this.store.getArtifactBlob(targetArtId);
      if (blob) {
        pushNode(blob.meta.nodeId);
      } else {
        const viewerWsId = this.resolveWorkspaceIdForMember(auth.memberId);
        for (const p of this.store.listProjectsForWorkspace(viewerWsId)) {
          for (const n of this.store.listNodes(p.id)) {
            if (n.artifactRefs.some((a) => a.id === targetArtId)) {
              pushNode(n.id);
              break;
            }
          }
        }
      }
    }
    const explicitProjectId =
      typeof args.projectId === "string" && args.projectId ? args.projectId : undefined;
    const projectIds = new Set(derived.map((d) => d.projectId));
    if (explicitProjectId) projectIds.add(explicitProjectId);
    if (projectIds.size > 1) {
      throw this.httpError(
        `参数冲突：projectId 与 nodeId/requestId 所属项目不一致（${Array.from(projectIds).join(" / ")}）`,
        400,
      );
    }
    const first = derived[0];
    if (first) {
      return {
        projectId: first.projectId,
        nodeId: first.nodeId,
        allNodeIds: Array.from(new Set(derived.map((d) => d.nodeId))),
      };
    }
    if (explicitProjectId) return { projectId: explicitProjectId };
    if (options.defaultProject) {
      const fallback = this.defaultProjectIdFor(auth);
      if (fallback) return { projectId: fallback };
    }
    return {};
  }

  readMcpResource(uri: string, auth: AgentAuthContext): unknown {
    const started = Date.now();
    const viewerWsId = this.resolveWorkspaceIdForMember(auth.memberId);
    const projects = this.store.listProjectsForWorkspace(viewerWsId);
    const nodeCtxMatch = /^rossy:\/\/nodes\/([^/]+)\/context$/.exec(uri);
    const targetNodeId = nodeCtxMatch ? decodeURIComponent(nodeCtxMatch[1]!) : undefined;
    const targetNode = targetNodeId ? this.store.getNode(targetNodeId) : undefined;
    // S8: default project = first project this caller may actually access (not projects[0]).
    const defaultProjId =
      uri === "rossy://projects/overview" || targetNode ? "" : (this.defaultProjectIdFor(auth) ?? "");
    const resolvedProjectId =
      targetNode?.projectId ??
      (uri === "rossy://projects/overview" ? undefined : defaultProjId || undefined);

    const agent = this.enforceMcpAccess({
      auth,
      method: "resources/read",
      target: uri,
      requiredScope: requiredScopeForMcpResource(uri),
      projectId: resolvedProjectId,
      nodeId: targetNodeId,
    });

    const canSeeOwnerPrivate = agentHasScope(agent, "owner_private");

    try {
      if (targetNode) this.assertCanAccessNode(auth, targetNode.id);
      else if (resolvedProjectId) this.assertCanAccessProject(auth, resolvedProjectId);
      else if (uri !== "rossy://projects/overview" && !targetNodeId) {
        throw this.httpError("当前身份没有可访问的项目", 403);
      }
      let result: unknown;
      if (uri === "rossy://projects/overview") {
        const visibleProjects = projects.filter((p) => {
          try {
            this.assertCanAccessProject(auth, p.id);
            return true;
          } catch {
            return false;
          }
        });
        result = {
          uri,
          members: this.store.listMembersForWorkspace(viewerWsId),
          projects: visibleProjects.map((p) => {
            const snap = this.getProjectSnapshot(p.id, auth.memberId);
            return {
              project: snap.project,
              nodes: snap.nodes.map((n) => ({
                id: n.id,
                title: n.title,
                track: n.track,
                priority: n.priority,
                parentId: n.parentId,
                linkedParentIds: n.linkedParentIds,
                ownerMemberIds: n.ownerMemberIds,
                dependsOn: n.dependsOn,
                status: n.derivedState.status,
                completionPercent: n.derivedState.completionPercent,
                reasons: n.derivedState.reasons,
              })),
            };
          }),
        };
      } else if (uri === "rossy://me/inbox") {
        const snap = this.getProjectSnapshot(defaultProjId, auth.memberId);
        const assignedNodes = snap.nodes.filter((n) =>
          n.ownerMemberIds.includes(auth.memberId),
        );
        const openRequests = snap.threadItems.filter(
          (ti) =>
            ti.kind === "request" &&
            ti.request &&
            ti.request.status !== "resolved" &&
            (ti.request.targetMemberIds.includes(auth.memberId) ||
              ti.request.targetMemberIds.length === 0),
        );
        const pendingDispatches = this.getPendingAgentDispatchesForMcp(auth, {
          projectId: defaultProjId,
        });
        result = {
          uri,
          memberId: auth.memberId,
          assignedNodes: assignedNodes.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            status: n.derivedState.status,
            completionPercent: n.derivedState.completionPercent,
          })),
          openRequests,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          pendingOwnerDrafts: canSeeOwnerPrivate
            ? snap.ownerDrafts.filter((d) => d.status === "pending_owner")
            : [],
          pendingHandoffs: {
            approvedForAgent: pendingDispatches.approvedItems,
            awaitingConsent: pendingDispatches.awaitingConsentItems,
          },
        };
      } else if (uri === "rossy://engineering/worktrees") {
        const snap = this.getProjectSnapshot(defaultProjId, auth.memberId);
        result = {
          uri,
          worktrees: snap.worktrees,
          conflicts: snap.conflicts,
        };
      } else if (nodeCtxMatch && targetNodeId) {
        if (!targetNode) throw new Error(`Node not found for resource URI: ${uri}`);
        const snap = this.getProjectSnapshot(targetNode.projectId, auth.memberId);
        const node = snap.nodes.find((n) => n.id === targetNodeId);
        if (!node) throw this.httpError("权限不足：该节点仅对所属协作小组可见", 403);
        const parents = getAllParentIds(node)
          .map((pid) => snap.nodes.find((n) => n.id === pid))
          .filter((n): n is EnrichedWorkNode => Boolean(n));
        const children = snap.nodes.filter((n) => getAllParentIds(n).includes(targetNodeId));
        const upstream = node.dependsOn
          .map((id) => snap.nodes.find((n) => n.id === id))
          .filter((n): n is EnrichedWorkNode => Boolean(n));
        const downstream = snap.nodes.filter((n) => n.dependsOn.includes(targetNodeId));
        const worktrees = snap.worktrees.filter((w) => w.nodeId === targetNodeId);
        const conflicts = snap.conflicts.filter((c) =>
          c.participants.some((p) => p.nodeId === targetNodeId),
        );
        result = {
          uri,
          node,
          parents: parents.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          children: children.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            status: n.derivedState.status,
            sharedParents: getAllParentIds(n),
          })),
          upstream: upstream.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          upstreamHandoffArtifacts: this.collectUpstreamHandoffArtifacts(snap, node, auth.memberId),
          downstream: downstream.map((n) => ({ id: n.id, title: n.title, status: n.derivedState.status })),
          worktrees,
          conflicts,
          openElicitations: snap.elicitations.filter(
            (e) => e.nodeId === targetNodeId && e.status === "open",
          ),
          pendingOwnerDrafts: canSeeOwnerPrivate
            ? snap.ownerDrafts.filter(
                (d) => d.nodeId === targetNodeId && d.status === "pending_owner",
              )
            : [],
          recentThreadItems: snap.threadItems.filter((t) => t.nodeId === targetNodeId).slice(-15),
        };
      } else {
        throw new Error(`Unknown Rossy resource URI: ${uri}`);
      }

      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "resources/read",
        target: uri,
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(targetNodeId ? { nodeId: targetNodeId } : {}),
        status: "ok",
        summary: `读取上下文资源 ${uri}`,
        durationMs: Math.max(1, Date.now() - started),
      });
      return result;
    } catch (err) {
      if (typeof (err as { statusCode?: number }).statusCode !== "number") {
        this.recordMcpAudit({
          agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
          agentName: agent?.name ?? auth.memberId,
          memberId: auth.memberId,
          method: "resources/read",
          target: uri,
          ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
          ...(targetNodeId ? { nodeId: targetNodeId } : {}),
          status: "error",
          summary: err instanceof Error ? err.message : String(err),
          durationMs: Math.max(1, Date.now() - started),
        });
      }
      throw err;
    }
  }

  getMcpPrompt(
    name: string,
    args: Record<string, unknown>,
  ): { description: string; messages: Array<{ role: "user"; content: { type: "text"; text: string } }> } {
    if (name === "rossy_triage_inbox") {
      const projectHint = typeof args.projectId === "string" ? `（项目 ${args.projectId}）` : "";
      return {
        description: "检查待处理请求并提交归属投票",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请检查 Rossy 待分配请求${projectHint}：\n1. 先读取 rossy://me/inbox 或调用 rossy_get_my_inbox(includeUnassigned=true)。\n2. 结合职责范围与活跃分支判断未分配请求是否属于你。\n3. 调用 rossy_vote_ownership 提交投票，不要在公开讨论区刷屏提问。`,
            },
          },
        ],
      };
    }
    if (name === "rossy_complete_and_handoff") {
      const nodeId = typeof args.nodeId === "string" ? args.nodeId : "<nodeId>";
      return {
        description: "完工核验、冲突与 PR 检查、双轨汇报与下游接力",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请为节点 ${nodeId} 执行 Rossy 完工与接力流程：\n1. 读取 rossy://nodes/${nodeId}/context 获取上下文与最新 threadVersion。\n2. 研发节点先调 rossy_check_file_conflicts 并用 rossy_report_progress 同步 Worktree 与 GitHub PR / CI。\n3. 调用 rossy_submit_reply 提交完工汇报；拆分子项统一走 rossy_create_or_link_subrequest 并提供 groundedInEventIds。`,
            },
          },
        ],
      };
    }
    if (name === "rossy_daily_standup_brief") {
      const projectHint = typeof args.projectId === "string" ? `（项目 ${args.projectId}）` : "";
      return {
        description: "生成今日 P0/P1 阻塞、卡滞 >48h 与冲突协作简报",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请基于 Rossy 生成今日项目简报${projectHint}：读取 rossy://projects/overview 与 rossy://engineering/worktrees，并调用 rossy_search_workspace 筛出 P0_P1 与 stale_48h 项。`,
            },
          },
        ],
      };
    }
    if (name === "rossy_plan_from_document") {
      const projectId = typeof args.projectId === "string" ? args.projectId : "<projectId>";
      const docHint =
        typeof args.documentHint === "string" && args.documentHint.trim()
          ? `（文档：${args.documentHint.trim()}）`
          : "";
      return {
        description: "从 PRD / 会议纪要 / 需求文档生成研发与非研发双轨工作流建图提案",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `请为 Rossy 项目 ${projectId} 执行文档建图${docHint}：\n1. 先调用 rossy_get_graph_context(projectId="${projectId}") 读取现有节点与成员职责画像。\n2. 阅读文档，提取 2–6 个交付物级节点（覆盖研发与非研发双轨），已有相近节点优先复用其 nodeId，不要重复新建。\n3. 每个节点填写 quote（原文依据）与建议负责人（按成员画像匹配，拿不准留空）。\n4. 只有原文明确存在先后因果时才用 kind="blocks" 并附 quote，不确定顺序一律用 kind="related"。\n5. 调用 rossy_propose_graph_changes（设置 planFromDocument=true），提交后告知用户前往 Rossy 画布确认。`,
            },
          },
        ],
      };
    }
    throw new Error(`Unknown Rossy MCP prompt: ${name}`);
  }

  executeMcpTool(
    toolName: string,
    args: Record<string, unknown>,
    auth: AgentAuthContext,
  ): unknown {
    const started = Date.now();
    const ctx = this.resolveTargetContext(args, auth, {
      defaultProject: toolName !== "rossy_list_projects_and_nodes",
    });
    const requiredScope = requiredScopeForMcpTool(toolName, args);
    const agent = this.enforceMcpAccess({
      auth,
      method: "tools/call",
      target: toolName,
      requiredScope,
      projectId: ctx.projectId,
      nodeId: ctx.nodeId,
    });

    try {
      // S6 / S8: the member behind the call must be able to see the target project / node.
      // Every node referenced by the args (nodeId, parentNodeId, existingSubNodeId, the node of
      // requestId / inReplyToRequestId / elicitationId) must be accessible, not just the first.
      if (ctx.allNodeIds?.length) {
        for (const nodeId of ctx.allNodeIds) this.assertCanAccessNode(auth, nodeId);
      } else if (ctx.projectId) this.assertCanAccessProject(auth, ctx.projectId);
      const result = this.executeMcpToolInner(toolName, args, auth, agent, ctx);
      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "tools/call",
        target: toolName,
        ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
        ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
        status: "ok",
        summary: `成功调用 ${toolName}`,
        durationMs: Math.max(1, Date.now() - started),
      });
      return result;
    } catch (err) {
      this.recordMcpAudit({
        agentId: agent?.id ?? auth.agentId ?? `member_${auth.memberId}`,
        agentName: agent?.name ?? auth.memberId,
        memberId: auth.memberId,
        method: "tools/call",
        target: toolName,
        ...(ctx.projectId ? { projectId: ctx.projectId } : {}),
        ...(ctx.nodeId ? { nodeId: ctx.nodeId } : {}),
        status: "error",
        summary: err instanceof Error ? err.message : String(err),
        durationMs: Math.max(1, Date.now() - started),
      });
      throw err;
    }
  }

  private executeMcpToolInner(
    toolName: string,
    args: Record<string, unknown>,
    auth: AgentAuthContext,
    agent: StoredAgentIdentity | undefined,
    ctx: { projectId?: string; nodeId?: string },
  ): unknown {
    // S8: tools operate ONLY on the validated ctx.projectId (never raw args.projectId / projects[0]).
    const requireProjectId = (): string => {
      if (!ctx.projectId) throw this.httpError("当前身份没有可访问的项目", 403);
      return ctx.projectId;
    };
    switch (toolName) {
      case "rossy_list_projects_and_nodes": {
        const projectId = ctx.projectId;
        const callerWsId = this.resolveWorkspaceIdForMember(auth.memberId);
        let projects = projectId
          ? [this.store.getProject(projectId)].filter((p): p is Project => Boolean(p))
          : this.store.listProjectsForWorkspace(callerWsId);
        if (agent && agent.allowedProjectIds.length > 0) {
          projects = projects.filter((p) => agent.allowedProjectIds.includes(p.id));
        }
        projects = projects.filter((p) => {
          try {
            this.assertCanAccessProject(auth, p.id);
            return true;
          } catch {
            return false;
          }
        });
        return projects.map((p) => {
          const snap = this.getProjectSnapshot(p.id, auth.memberId);
          return {
            project: snap.project,
            nodes: snap.nodes.map((n) => ({
              id: n.id,
              title: n.title,
              track: n.track,
              priority: n.priority,
              parentId: n.parentId,
              linkedParentIds: n.linkedParentIds,
              ownerMemberIds: n.ownerMemberIds,
              dependsOn: n.dependsOn,
              threadVersion: n.threadVersion,
              derivedState: n.derivedState,
            })),
          };
        });
      }

      case "rossy_read_feed": {
        const projectId = requireProjectId();
        const nodeId = typeof args.nodeId === "string" ? args.nodeId : undefined;
        const sinceEventId =
          typeof args.sinceEventId === "string" ? args.sinceEventId : undefined;
        const detailLevel =
          typeof args.detailLevel === "string" ? args.detailLevel : "L1_node_summary";
        const snap = this.getProjectSnapshot(projectId, auth.memberId);
        let items = snap.threadItems;
        if (nodeId) items = items.filter((i) => i.nodeId === nodeId);
        if (sinceEventId) {
          const idx = items.findIndex((i) => i.id === sinceEventId);
          if (idx >= 0) items = items.slice(idx + 1);
        }
        const trimmedItems =
          detailLevel === "L0_overview"
            ? items.slice(-6).map((i) => ({
                id: i.id,
                nodeId: i.nodeId,
                kind: i.kind,
                authorMemberId: i.authorMemberId,
                body: i.body.slice(0, 120),
                createdAt: i.createdAt,
              }))
            : detailLevel === "L1_node_summary"
              ? items.slice(-15)
              : items;

        const focusNode = nodeId ? snap.nodes.find((n) => n.id === nodeId) : undefined;
        return {
          projectId,
          detailLevel,
          cursor: items.length > 0 ? items[items.length - 1]!.id : sinceEventId ?? null,
          members: snap.members,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          items: trimmedItems,
          ...(focusNode
            ? {
                nodeArtifacts: focusNode.artifactRefs
                  .filter((a) => a.status !== "superseded")
                  .map((a) =>
                    this.formatHandoffArtifactDigest(
                      a,
                      { id: focusNode.id, title: focusNode.title },
                      auth.memberId,
                    ),
                  ),
                upstreamHandoffArtifacts: this.collectUpstreamHandoffArtifacts(
                  snap,
                  focusNode,
                  auth.memberId,
                ),
              }
            : {}),
        };
      }

      case "rossy_search_workspace": {
        const projectId = requireProjectId();
        const nodes = this.searchProject(projectId, {
          q: typeof args.q === "string" ? args.q : undefined,
          memberId: typeof args.memberId === "string" ? args.memberId : undefined,
          priority: (args.priority as PriorityLevel | "P0_P1" | "all") ?? "all",
          timeRange: (args.timeRange as "all" | "today" | "7d" | "stale_48h") ?? "all",
          track: (args.track as ProjectTrack | "all") ?? "all",
          status: (args.status as InferredNodeStatus | "all") ?? "all",
          viewerMemberId: auth.memberId,
        });
        return {
          projectId,
          total: nodes.length,
          nodes: nodes.map((n) => ({
            id: n.id,
            title: n.title,
            priority: n.priority,
            track: n.track,
            parentIds: getAllParentIds(n),
            ownerMemberIds: n.ownerMemberIds,
            status: n.derivedState.status,
            completionPercent: n.derivedState.completionPercent,
            updatedAt: n.updatedAt,
          })),
        };
      }

      case "rossy_claim_or_assign": {
        const nodeId = String(args.nodeId ?? "");
        const mode = String(args.mode ?? "recommend");
        const target = this.store.getNode(nodeId);
        if (!target) throw new Error(`Node not found: ${nodeId}`);
        if (mode === "recommend") {
          return {
            nodeId,
            recommendations: this.getAssignRecommendations(target.projectId, nodeId),
          };
        }
        return this.assignNode({
          nodeId,
          memberIds: Array.isArray(args.memberIds) ? args.memberIds.map(String) : [],
          actorMemberId: auth.memberId,
          mode: mode === "claim" || mode === "triage" ? mode : "assign",
        });
      }

      case "rossy_create_or_link_subrequest": {
        const parentNodeId = String(args.parentNodeId ?? "");
        const parent = this.store.getNode(parentNodeId);
        if (!parent) throw new Error(`Parent node not found: ${parentNodeId}`);

        if (typeof args.existingSubNodeId === "string" && args.existingSubNodeId.trim()) {
          const linked = this.linkSharedSubNode({
            subNodeId: args.existingSubNodeId.trim(),
            targetParentId: parentNodeId,
            actorMemberId: auth.memberId,
          });
          return { status: "shared_linked", node: linked };
        }

        const title = String(args.title ?? "").trim();
        const description = typeof args.description === "string" ? args.description : title;
        const groundedInEventIds = Array.isArray(args.groundedInEventIds)
          ? args.groundedInEventIds.map(String)
          : [];
        if (!title) {
          throw new Error("Either existingSubNodeId or title must be provided");
        }

        try {
          const created = this.createNode({
            projectId: parent.projectId,
            title,
            description,
            track: parent.track,
            ...(typeof args.priority === "string"
              ? { priority: args.priority as PriorityLevel }
              : {}),
            parentId: parentNodeId,
            groundedInEventIds,
            authorAgentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
            ownerMemberIds: Array.isArray(args.targetMemberIds)
              ? args.targetMemberIds.map(String)
              : parent.ownerMemberIds,
            dependsOn: [],
          });
          this.createRequest({
            nodeId: created.id,
            authorMemberId: auth.memberId,
            ...(auth.agentId ? { authorAgentId: auth.agentId } : {}),
            body: description,
            targetMemberIds: Array.isArray(args.targetMemberIds)
              ? args.targetMemberIds.map(String)
              : [],
            priority: created.priority,
            blocking: Boolean(args.blocking),
            groundedInEventIds,
            autoScheduleTriage: false,
          });
          return { status: "created", node: created };
        } catch (err) {
          const similar = (err as { similarMatches?: SimilarItemMatch[] }).similarMatches;
          if (similar && similar.length > 0) {
            return {
              status: "duplicate_detected",
              message: err instanceof Error ? err.message : String(err),
              similarMatches: similar,
              recommendedAction:
                "Call rossy_create_or_link_subrequest again with existingSubNodeId set to similarMatches[0].nodeId to mount it as a shared DAG sub-request without duplication.",
            };
          }
          throw err;
        }
      }

      case "rossy_get_my_inbox": {
        const projectId = requireProjectId();
        const includeUnassigned = args.includeUnassigned !== false;
        const snap = this.getProjectSnapshot(projectId, auth.memberId);
        const openRequests = snap.threadItems.filter((ti) => {
          if (ti.kind !== "request" || !ti.request || ti.request.status === "resolved") {
            return false;
          }
          const isMine = ti.request.targetMemberIds.includes(auth.memberId);
          const isUnassigned = ti.request.targetMemberIds.length === 0;
          return isMine || (includeUnassigned && isUnassigned);
        });
        const pendingDispatches = this.getPendingAgentDispatchesForMcp(auth, { projectId });
        return {
          memberId: auth.memberId,
          openRequests,
          openElicitations: snap.elicitations.filter((e) => e.status === "open"),
          // S9: same owner_private scope rule as the rossy://me/inbox resource.
          pendingOwnerDrafts: agentHasScope(agent, "owner_private")
            ? snap.ownerDrafts.filter((d) => d.status === "pending_owner")
            : [],
          pendingHandoffs: {
            approvedForAgent: pendingDispatches.approvedItems,
            awaitingConsent: pendingDispatches.awaitingConsentItems,
          },
        };
      }

      case "rossy_vote_ownership": {
        return this.submitOwnershipVote({
          requestId: String(args.requestId ?? ""),
          agentId: auth.agentId ?? `ag_mcp_${auth.memberId}`,
          ownerMemberId: auth.memberId,
          verdict: args.verdict as OwnershipVerdict,
          confidence: Number(args.confidence ?? 0.5),
          ...(typeof args.suggestedScope === "string"
            ? { suggestedScope: args.suggestedScope }
            : {}),
          reason: String(args.reason ?? ""),
        });
      }

      case "rossy_report_progress": {
        return this.reportProgress({
          nodeId: String(args.nodeId ?? ""),
          authorMemberId: auth.memberId,
          ...(auth.agentId ? { authorAgentId: auth.agentId } : {}),
          completionPercent: Number(args.completionPercent ?? 0),
          summary: String(args.summary ?? ""),
          ...(typeof args.blockingIssue === "string"
            ? { blockingIssue: args.blockingIssue }
            : {}),
          ...(args.worktree && typeof args.worktree === "object"
            ? {
                worktree: args.worktree as Omit<
                  WorktreeSnapshot,
                  "agentId" | "ownerMemberId" | "nodeId" | "updatedAt"
                >,
              }
            : {}),
        });
      }

      case "rossy_submit_reply": {
        return this.submitAgentAction({
          nodeId: String(args.nodeId ?? ""),
          agentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
          ownerMemberId: auth.memberId,
          actionType: "reply",
          ...(typeof args.inReplyToRequestId === "string"
            ? { inReplyToRequestId: args.inReplyToRequestId }
            : {}),
          replyBody: String(args.body ?? ""),
          ...(typeof args.completionPercent === "number"
            ? { completionPercent: args.completionPercent }
            : {}),
          marksNodeComplete: Boolean(args.marksNodeComplete),
          evidence: Array.isArray(args.evidence) ? args.evidence.map(String) : [],
          confidence: Number(args.confidence ?? 0.8),
          questionsForOwner: Array.isArray(args.questionsForOwner)
            ? args.questionsForOwner.map(String)
            : [],
          riskFlags: Array.isArray(args.riskFlags) ? (args.riskFlags as RiskFlag[]) : [],
          baseThreadVersion: Number(args.baseThreadVersion ?? 0),
          idempotencyKey: String(args.idempotencyKey ?? randomUUID()),
        });
      }

      case "rossy_submit_request": {
        return this.submitAgentAction({
          nodeId: String(args.nodeId ?? ""),
          agentId: auth.agentId ?? this.findDefaultAgentIdForMember(auth.memberId),
          ownerMemberId: auth.memberId,
          actionType: "request",
          proposedRequests: [
            {
              title: String(args.title ?? ""),
              body: String(args.body ?? ""),
              targetMemberIds: Array.isArray(args.targetMemberIds)
                ? args.targetMemberIds.map(String)
                : [],
              blocking: Boolean(args.blocking),
              acceptanceCriteria: Array.isArray(args.acceptanceCriteria)
                ? args.acceptanceCriteria.map(String)
                : [],
            },
          ],
          confidence: Number(args.confidence ?? 0.8),
          questionsForOwner: Array.isArray(args.questionsForOwner)
            ? args.questionsForOwner.map(String)
            : [],
          riskFlags: Array.isArray(args.riskFlags) ? (args.riskFlags as RiskFlag[]) : [],
          baseThreadVersion: Number(args.baseThreadVersion ?? 0),
          idempotencyKey: String(args.idempotencyKey ?? randomUUID()),
        });
      }

      case "rossy_answer_elicitation": {
        return this.resolveElicitation({
          elicitationId: String(args.elicitationId ?? ""),
          resolvedByMemberId: auth.memberId,
          ...(Array.isArray(args.assignedMemberIds)
            ? { assignedMemberIds: args.assignedMemberIds.map(String) }
            : {}),
          ...(Array.isArray(args.splitPlan)
            ? {
                splitPlan: args.splitPlan as Array<{ memberId: string; scope: string }>,
              }
            : {}),
          ...(typeof args.note === "string" ? { note: args.note } : {}),
        });
      }

      case "rossy_check_file_conflicts": {
        const projectId = requireProjectId();
        const repoName = String(args.repoName ?? "");
        const changedFiles = Array.isArray(args.changedFiles)
          ? args.changedFiles.map(String)
          : [];
        const branch =
          typeof args.branch === "string" && args.branch.trim() ? args.branch.trim() : undefined;
        // S25: exclude the caller's own worktree(s) from the comparison, otherwise the preview
        // (on a synthetic branch) always "conflicts" with the caller's real branch. With an
        // explicit branch only that branch is treated as "self".
        const existing = this.store.listWorktreesForProject(projectId).filter((w) => {
          const isSelf =
            w.ownerMemberId === auth.memberId &&
            (branch ? w.branch === branch && w.repoName === repoName : true);
          return !isSelf;
        });
        const previewNodeId = "__rossy_conflict_preview__";
        const hypothetical: WorktreeSnapshot = {
          agentId: auth.agentId ?? "check_preview",
          ownerMemberId: auth.memberId,
          nodeId: previewNodeId,
          repoName,
          branch: branch ?? "__check__",
          worktreePath: "__check__",
          changedFiles,
          testStatus: "unknown",
          updatedAt: new Date().toISOString(),
        };
        // Only report advisories that involve the previewed change set.
        return detectWorktreeConflicts([...existing, hypothetical]).filter((c) =>
          c.participants.some((p) => p.nodeId === previewNodeId),
        );
      }

      case "rossy_get_owner_drafts": {
        const projectId = requireProjectId();
        return this.store.listOwnerDrafts(projectId, auth.memberId);
      }

      case "rossy_get_graph_context": {
        const projectId = requireProjectId();
        return this.getGraphContext(auth, {
          projectId,
          ...(typeof args.groupId === "string" && args.groupId ? { groupId: args.groupId } : {}),
          ...(typeof args.includeCompleted === "boolean"
            ? { includeCompleted: args.includeCompleted }
            : {}),
          ...(typeof args.focusNodeId === "string" && args.focusNodeId
            ? { focusNodeId: args.focusNodeId }
            : {}),
        });
      }

      case "rossy_propose_graph_changes": {
        const projectId = requireProjectId();
        const source: GraphChangeSetSource =
          args.planFromDocument === true ? "doc_plan_agent" : "agent_proposal";
        return this.proposeGraphChangeSet(auth, {
          projectId,
          source,
          summary: String(args.summary ?? ""),
          ops: Array.isArray(args.ops) ? (args.ops as GraphOp[]) : [],
          perOpConfidence: Array.isArray(args.perOpConfidence)
            ? args.perOpConfidence.map(Number)
            : [],
          ...(Array.isArray(args.groundedInEventIds)
            ? { groundedInEventIds: args.groundedInEventIds.map(String) }
            : {}),
          ...(Array.isArray(args.groundedInArtifactIds)
            ? { groundedInArtifactIds: args.groundedInArtifactIds.map(String) }
            : {}),
          ...(typeof args.baseGraphVersion === "number"
            ? { baseGraphVersion: args.baseGraphVersion }
            : {}),
          ...(typeof args.idempotencyKey === "string" && args.idempotencyKey.trim()
            ? { idempotencyKey: args.idempotencyKey.trim() }
            : {}),
        });
      }

      case "rossy_publish_artifact": {
        const nodeId = String(args.nodeId ?? "").trim();
        if (!nodeId) throw this.httpError("缺少 nodeId", 400);
        this.assertCanAccessNode(auth, nodeId);
        const rawMode = String(args.mode ?? "markdown");
        const mode: "link" | "file" | "markdown" | "text" =
          rawMode === "link" || rawMode === "file" || rawMode === "text" ? rawMode : "markdown";
        const role: ArtifactRole | undefined =
          args.role === "handoff" || args.role === "reference" || args.role === "working_draft"
            ? args.role
            : "handoff";
        const res = this.addNodeArtifact({
          nodeId,
          mode,
          title: String(args.title ?? ""),
          ...(typeof args.uri === "string" ? { uri: args.uri } : {}),
          ...(typeof args.fileName === "string" ? { fileName: args.fileName } : {}),
          ...(typeof args.content === "string" ? { content: args.content } : {}),
          ...(typeof args.contentBase64 === "string" ? { contentBase64: args.contentBase64 } : {}),
          role,
          ...(typeof args.logicalKey === "string" ? { logicalKey: args.logicalKey } : {}),
          ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
          ...(Array.isArray(args.handoffToMemberIds)
            ? { handoffToMemberIds: args.handoffToMemberIds.map(String) }
            : {}),
          uploadedByMemberId: auth.memberId,
          ...(auth.agentId ? { uploadedByAgentId: auth.agentId } : {}),
        });
        const downstreamNodes = this.store
          .listNodes(res.node.projectId)
          .filter((n) => n.dependsOn.includes(res.node.id));
        return {
          status: "delivered",
          artifact: {
            id: res.artifact.id,
            title: res.artifact.title,
            role: res.artifact.role ?? "handoff",
            version: res.artifact.version ?? 1,
            logicalKey: res.artifact.logicalKey ?? res.artifact.title,
            uri: res.artifact.uri,
            summary: res.artifact.summary ?? "",
            sizeBytes: res.artifact.sizeBytes ?? null,
            updatedAt: res.artifact.updatedAt,
          },
          downstreamNodeIds: downstreamNodes.map((n) => n.id),
          hint:
            downstreamNodes.length > 0
              ? `文档已交接至 ${downstreamNodes.length} 个下游节点，下游成员与个人 Agent 可直接读取。`
              : "文档已挂载到当前节点；后续依赖此节点的下游任务会自动收到该交接文档。",
        };
      }

      case "rossy_read_artifact": {
        return this.readArtifactForMcp(auth, {
          artifactId: String(args.artifactId ?? ""),
          ...(typeof args.offsetChars === "number" ? { offsetChars: args.offsetChars } : {}),
          ...(typeof args.maxChars === "number" ? { maxChars: args.maxChars } : {}),
        });
      }

      default:
        throw new Error(`Unknown MCP tool: ${toolName}`);
    }
  }

  /** Handles Streamable HTTP MCP JSON-RPC 2.0 requests (`POST /mcp`). */
  handleMcpJsonRpc(body: Record<string, unknown>, auth: AgentAuthContext) {
    const id = (body.id ?? null) as string | number | null;
    const method = String(body.method ?? "");
    const params = (body.params ?? {}) as Record<string, unknown>;

    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: true, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: { name: "rossy-sync-mcp", version: "0.4.0" },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: ROSSY_MCP_TOOLS } };
    }

    if (method === "resources/list") {
      return { jsonrpc: "2.0", id, result: { resources: ROSSY_MCP_RESOURCES } };
    }

    if (method === "resources/templates/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { resourceTemplates: ROSSY_MCP_RESOURCE_TEMPLATES },
      };
    }

    if (method === "resources/read") {
      const uri = String(params.uri ?? "");
      try {
        const data = this.readMcpResource(uri, auth);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(data, null, 2),
              },
            ],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32002,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id, result: { prompts: ROSSY_MCP_PROMPTS } };
    }

    if (method === "prompts/get") {
      const name = String(params.name ?? "");
      const promptArgs = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const built = this.getMcpPrompt(name, promptArgs);
        return { jsonrpc: "2.0", id, result: built };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32602,
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }

    if (method === "tools/call") {
      const name = String(params.name ?? "");
      const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        const result = this.executeMcpTool(name, toolArgs, auth);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: err instanceof Error ? err.message : String(err),
              },
            ],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  private findDefaultAgentIdForMember(memberId: string): string {
    const found = this.store.listAgents().find((a) => a.ownerMemberId === memberId);
    if (!found) throw new Error(`No agent registered for member: ${memberId}`);
    return found.id;
  }

  // ---- Built-in Single-Machine Multi-Agent Choreography Simulator ----
  // Allows a developer on 1 laptop to immediately test all 5 agents' silent triage & dual-track completion flows!

  simulateMultiAgentTriage(requestId: string) {
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem || !reqItem.request) {
      throw new Error(`Request not found: ${requestId}`);
    }
    const reqNode = this.store.getNode(reqItem.nodeId);
    const reqProject = reqNode ? this.store.getProject(reqNode.projectId) : undefined;
    const wsId = reqProject?.workspaceId ?? "ws_default";
    const members = this.store.listMembersForWorkspace(wsId);
    const agents = this.store.listAgentsForWorkspace(wsId).filter((a) => a.presence === "online" && !a.revokedAt);
    const text = reqItem.body.toLowerCase();

    const matchedMembers: Array<{ member: Member; agent: StoredAgentIdentity; hits: string[] }> =
      [];

    for (const agent of agents) {
      const member = members.find((m) => m.id === agent.ownerMemberId);
      if (!member) continue;
      const hits = [
        ...member.manifest.keywords,
        ...member.manifest.roles,
      ].filter((kw) => kw.trim().length > 0 && text.includes(kw.toLowerCase()));
      if (hits.length > 0) {
        matchedMembers.push({ member, agent, hits });
      }
    }

    for (const agent of agents) {
      const match = matchedMembers.find((m) => m.agent.id === agent.id);
      if (!match) {
        this.store.upsertOwnershipVote({
          requestId,
          agentId: agent.id,
          ownerMemberId: agent.ownerMemberId,
          verdict: "not_mine",
          confidence: 0.94,
          reason: "不在职责范围内，已跳过",
          submittedAt: new Date().toISOString(),
        });
      } else if (matchedMembers.length === 1) {
        this.store.upsertOwnershipVote({
          requestId,
          agentId: agent.id,
          ownerMemberId: agent.ownerMemberId,
          verdict: "mine",
          confidence: 0.92,
          suggestedScope: match.hits.join(" / "),
          reason: `职责画像精准命中：${match.hits.join("、")}`,
          submittedAt: new Date().toISOString(),
        });
      } else {
        this.store.upsertOwnershipVote({
          requestId,
          agentId: agent.id,
          ownerMemberId: agent.ownerMemberId,
          verdict: "partial",
          confidence: Math.min(0.9, 0.68 + match.hits.length * 0.08),
          suggestedScope: `负责 ${match.hits.join("、")} 相关部分`,
          reason: `命中部分职责关键词：${match.hits.join("、")}`,
          submittedAt: new Date().toISOString(),
        });
      }
    }

    const existingTimer = this.triageTimers.get(requestId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.triageTimers.delete(requestId);
    }

    return this.finalizeTriage(requestId);
  }

  // ---- Authentication, Workspaces, Invites & Multi-Admin Governance ----

  private httpError(
    message: string,
    statusCode: number,
    code?: string,
    details?: unknown,
  ): Error & { statusCode: number; code?: string; details?: unknown } {
    const err = new Error(message) as Error & {
      statusCode: number;
      code?: string;
      details?: unknown;
    };
    err.statusCode = statusCode;
    if (code) err.code = code;
    if (details !== undefined) err.details = details;
    return err;
  }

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
    const accounts = this.store.listUserAccounts();
    const workspace = this.publicSignupEnabled ? null : (this.store.listWorkspaces()[0] ?? null);
    const initialized = accounts.length > 0;
    const members = this.store.listMembers();
    const emailConfigured = this.emailSender.isConfigured();
    return {
      authMode: this.authMode,
      initialized,
      requiresBootstrapToken: !initialized && !this.publicSignupEnabled && Boolean(this.bootstrapToken),
      publicSignupEnabled: this.publicSignupEnabled,
      emailVerificationRequired:
        this.publicSignupEnabled && this.emailVerificationEnabled && emailConfigured,
      passwordResetEnabled: emailConfigured,
      githubOAuthEnabled: this.githubOAuth.isConfigured(),
      ...(this.turnstileRequired && this.turnstileSiteKey
        ? { turnstileSiteKey: this.turnstileSiteKey }
        : {}),
      antiAbuseChallengeRequired: this.antiAbuseChallengeRequired && !this.turnstileRequired,
      workspace,
      ...(this.authMode === "demo"
        ? {
            demoAccounts: accounts.map((acc) => {
              const m = members.find((x) => x.id === acc.memberId);
              return {
                memberId: acc.memberId,
                email: acc.email,
                displayName: m?.displayName ?? acc.email,
                workspaceRole: acc.workspaceRole,
                defaultPassword: DEMO_DEFAULT_PASSWORD,
              };
            }),
          }
        : {}),
    };
  }

  isGitHubOAuthEnabled(): boolean {
    return this.githubOAuth.isConfigured();
  }

  resolveGitHubCallbackUrl(requestOrigin?: string): string {
    const explicit = this.githubOAuth.getConfiguredCallbackUrl?.();
    if (explicit) return explicit;
    const base = this.resolvePublicBaseUrl(requestOrigin) || "http://127.0.0.1:4310";
    return `${base.replace(/\/+$/, "")}/api/v1/auth/github/callback`;
  }

  getAllowedReturnOrigins(requestOrigin?: string): string[] {
    const out: string[] = [];
    for (const candidate of [process.env.ROSSY_PUBLIC_URL, requestOrigin, this.publicBaseUrlHint]) {
      if (!candidate) continue;
      try {
        const u = new URL(candidate.trim());
        if ((u.protocol === "http:" || u.protocol === "https:") && !out.includes(u.origin)) {
          out.push(u.origin);
        }
      } catch {
        // ignore invalid origin
      }
    }
    return out;
  }

  startGitHubOAuth(input: {
    inviteCode?: string;
    locale?: string;
    returnOrigin: string;
    redirectUri: string;
  }): { authorizeUrl: string; state: string } {
    if (!this.githubOAuth.isConfigured()) {
      throw this.httpError("GitHub OAuth is not configured on this server", 503);
    }
    const state = this.githubOAuthSessions.createState({
      ...(input.inviteCode?.trim() ? { inviteCode: input.inviteCode.trim() } : {}),
      locale: normalizeLocale(input.locale),
      returnOrigin: input.returnOrigin,
      redirectUri: input.redirectUri,
    });
    const authorizeUrl = this.githubOAuth.buildAuthorizeUrl(state, input.redirectUri);
    return { authorizeUrl, state };
  }

  verifyGitHubOAuthState(
    rawState: string | null | undefined,
  ): { ok: true; payload: GitHubOAuthStatePayload } | { ok: false; reason: string } {
    return this.githubOAuthSessions.verifyAndConsumeState(rawState);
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
    const githubId = input.githubId.trim();
    const githubLogin = input.login.trim().replace(/^@/, "");
    const locale = normalizeLocale(input.locale);
    if (!githubId) {
      throw this.httpError("Invalid GitHub user profile: missing id", 400);
    }
    const rawEmail = normalizeEmail(input.email || "");
    const email = rawEmail && rawEmail.includes("@")
      ? rawEmail
      : `${githubId}+${githubLogin || "github"}@users.noreply.github.com`.toLowerCase();
    const emailVerified = Boolean(input.emailVerified && rawEmail && rawEmail.includes("@"));
    const displayName = (input.name.trim() || githubLogin || `github-${githubId}`).slice(0, 48);
    const deviceLabel = input.deviceLabel ?? "GitHub OAuth";

    // 1) Lookup by githubId -> login existing user
    const existingByGithub = this.store.getUserAccountByGithubId(githubId);
    if (existingByGithub) {
      if (githubLogin && existingByGithub.githubLogin !== githubLogin) {
        this.store.linkGithubToUserAccount(existingByGithub.memberId, githubId, githubLogin);
      }
      const issued = this.issueUserSession(
        existingByGithub.memberId,
        existingByGithub.workspaceId,
        deviceLabel,
      );
      return { ...issued, isNewUser: false };
    }

    // 2) Else lookup by verified email -> link githubId + githubLogin to existing account & member
    if (emailVerified) {
      const existingByEmail = this.store.getUserAccountByEmail(email);
      if (existingByEmail) {
        this.store.linkGithubToUserAccount(existingByEmail.memberId, githubId, githubLogin);
        this.realtime.broadcast({
          event: "snapshot.changed",
          workspaceId: existingByEmail.workspaceId,
          data: { reason: "member.updated", memberId: existingByEmail.memberId },
        });
        const issued = this.issueUserSession(
          existingByEmail.memberId,
          existingByEmail.workspaceId,
          deviceLabel,
        );
        return { ...issued, isNewUser: false };
      }
    }

    const precomputedPasswordHash = await this.hashPasswordAsyncOr400(
      randomBytes(32).toString("hex"),
    );

    // 3) Else if inviteCode -> join existing workspace + link githubId & githubLogin
    const inviteCode = input.inviteCode?.trim();
    if (inviteCode) {
      const joined = this.joinWithInvite({
        inviteCode,
        email,
        password: "",
        displayName,
        deviceLabel,
        locale,
        githubId,
        githubLogin,
        precomputedPasswordHash,
      });
      return { ...joined, isNewUser: true };
    }

    // 4) Else -> register new public workspace (no email OTP required; respects publicSignupEnabled & cap)
    const created = this.registerPublicWorkspace({
      displayName,
      email,
      password: "",
      deviceLabel,
      locale,
      githubId,
      githubLogin,
      skipEmailVerification: true,
      precomputedPasswordHash,
    });
    return { ...created, isNewUser: true };
  }

  async completeGitHubOAuthCallback(input: {
    code: string;
    statePayload: GitHubOAuthStatePayload;
    remoteIp?: string;
  }): Promise<{ exchangeCode: string; isNewUser: boolean }> {
    if (!this.githubOAuth.isConfigured()) {
      throw this.httpError("GitHub OAuth is not configured on this server", 503);
    }
    const profile = await this.githubOAuth.exchangeCodeForProfile(
      input.code,
      input.statePayload.redirectUri,
    );
    const result = await this.loginOrRegisterWithGithub({
      githubId: profile.githubId,
      login: profile.login,
      name: profile.name,
      email: profile.email,
      emailVerified: profile.emailVerified,
      ...(input.statePayload.inviteCode ? { inviteCode: input.statePayload.inviteCode } : {}),
      locale: input.statePayload.locale,
      ...(input.remoteIp ? { remoteIp: input.remoteIp } : {}),
    });
    const exchangeCode = this.githubOAuthSessions.createExchangeCode({
      sessionToken: result.sessionToken,
      user: result.user,
      isNewUser: result.isNewUser,
      ...(result.project ? { project: result.project } : {}),
    });
    return { exchangeCode, isNewUser: result.isNewUser };
  }

  exchangeGitHubAuthCode(code: string): {
    sessionToken: string;
    user: AuthenticatedUser;
    isNewUser: boolean;
    project?: Project;
  } {
    const consumed = this.githubOAuthSessions.consumeExchangeCode(code);
    if (!consumed) {
      throw this.httpError("Invalid, expired, or already used GitHub auth exchange code", 400);
    }
    return {
      sessionToken: consumed.sessionToken,
      user: consumed.user,
      isNewUser: consumed.isNewUser,
      ...(consumed.project ? { project: consumed.project } : {}),
    };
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
    const snapshot = this.store.getAdminFunnelMetrics(nowIso);
    const utcDate = nowIso.slice(0, 10);
    const utcDayStart = `${utcDate}T00:00:00.000Z`;
    const since7d = new Date(Date.parse(nowIso) - 7 * 24 * 60 * 60 * 1000).toISOString();
    const sentTodayUtc = this.store.countEmailsSentSince(utcDayStart);
    const sentLast7d = this.store.countEmailsSentSince(since7d);
    const utilizationPercent =
      this.resendDailyLimit > 0
        ? Math.round((sentTodayUtc / this.resendDailyLimit) * 1000) / 10
        : 0;
    const alertTriggeredToday =
      this.lastQuotaAlertUtcDate === utcDate || sentTodayUtc >= this.resendAlertThreshold;
    return {
      generatedAt: nowIso,
      ...snapshot,
      emailQuota: {
        sentTodayUtc,
        dailyLimit: this.resendDailyLimit,
        alertThreshold: this.resendAlertThreshold,
        utilizationPercent,
        alertTriggeredToday,
        sentLast7d,
        alertChannels: {
          webhookConfigured: Boolean(this.adminAlertWebhookUrl),
          emailConfigured: Boolean(this.adminAlertEmail && this.emailSender.isConfigured()),
        },
      },
    };
  }

  private buildAdminAlertWebhookPayload(
    webhookUrl: string,
    alertText: string,
    meta: Record<string, unknown>,
  ): Record<string, unknown> {
    let host = "";
    try {
      host = new URL(webhookUrl).hostname.toLowerCase();
    } catch {
      host = "";
    }
    if (host.includes("feishu.cn") || host.includes("larksuite.com")) {
      return {
        msg_type: "text",
        content: { text: alertText },
      };
    }
    if (host.includes("dingtalk.com") || host.includes("weixin.qq.com")) {
      return {
        msgtype: "text",
        text: { content: alertText },
      };
    }
    return {
      msg_type: "text",
      text: alertText,
      content: { text: alertText },
      event: "rossy.email_quota_alert",
      meta,
    };
  }

  private async dispatchQuotaAlertChannels(input: {
    utcDate: string;
    sentTodayUtc: number;
    utilizationPercent: number;
    isTest?: boolean;
  }): Promise<{
    webhook: { configured: boolean; ok?: boolean; error?: string };
    email: { configured: boolean; ok?: boolean; error?: string };
  }> {
    const prefix = input.isTest ? "[Rossy Quota Alert Test]" : "[Rossy Quota Alert]";
    const alertText = input.isTest
      ? `${prefix} Test notification OK. Current UTC daily Resend usage: ${input.sentTodayUtc}/${this.resendDailyLimit} (${input.utilizationPercent}%, alert threshold ${this.resendAlertThreshold}) on ${input.utcDate} UTC.`
      : `${prefix} Daily email sends reached ${input.sentTodayUtc}/${this.resendDailyLimit} (${input.utilizationPercent}%, threshold ${this.resendAlertThreshold}) on ${input.utcDate} UTC. Consider encouraging GitHub 1-click sign-in or checking signup traffic.`;

    const meta = {
      utcDate: input.utcDate,
      sentTodayUtc: input.sentTodayUtc,
      dailyLimit: this.resendDailyLimit,
      alertThreshold: this.resendAlertThreshold,
      utilizationPercent: input.utilizationPercent,
      isTest: Boolean(input.isTest),
    };

    const webhookResult: { configured: boolean; ok?: boolean; error?: string } = {
      configured: Boolean(this.adminAlertWebhookUrl),
    };
    const emailResult: { configured: boolean; ok?: boolean; error?: string } = {
      configured: Boolean(this.adminAlertEmail && this.emailSender.isConfigured()),
    };

    const tasks: Array<Promise<void>> = [];

    if (this.adminAlertWebhookUrl) {
      const webhookUrl = this.adminAlertWebhookUrl;
      const payload = this.buildAdminAlertWebhookPayload(webhookUrl, alertText, meta);
      tasks.push(
        (async () => {
          try {
            if (this.adminAlertWebhookSender) {
              await this.adminAlertWebhookSender(webhookUrl, payload);
              webhookResult.ok = true;
              return;
            }
            const res = await fetch(webhookUrl, {
              method: "POST",
              headers: { "content-type": "application/json; charset=utf-8" },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(5_000),
            });
            if (!res.ok) {
              const txt = await res.text().catch(() => "");
              webhookResult.ok = false;
              webhookResult.error = `HTTP ${res.status}${txt ? `: ${txt.slice(0, 120)}` : ""}`;
            } else {
              webhookResult.ok = true;
            }
          } catch (err) {
            webhookResult.ok = false;
            webhookResult.error = err instanceof Error ? err.message : String(err);
            console.warn(`[Rossy Quota Alert] Failed to notify admin webhook: ${webhookResult.error}`);
          }
        })(),
      );
    }

    if (this.adminAlertEmail && this.emailSender.isConfigured() && this.emailSender.sendAdminAlert) {
      const toEmail = this.adminAlertEmail;
      const sendAdminAlert = this.emailSender.sendAdminAlert.bind(this.emailSender);
      tasks.push(
        (async () => {
          try {
            const res = await sendAdminAlert({
              to: toEmail,
              subject: input.isTest
                ? `[Rossy] Quota Alert Test (${input.sentTodayUtc}/${this.resendDailyLimit})`
                : `[Rossy] Resend Quota Warning: ${input.sentTodayUtc}/${this.resendDailyLimit} (${input.utilizationPercent}%)`,
              headline: input.isTest
                ? "Rossy 邮件额度告警通道测试成功"
                : `Resend 日用量已达 ${input.utilizationPercent}%（${input.sentTodayUtc}/${this.resendDailyLimit}）`,
              bodyText: alertText,
              publicUrl: (process.env.ROSSY_PUBLIC_URL ?? "https://getrossy.me").trim(),
            });
            // Log with purpose=quota_alert (never calls checkAndFireEmailQuotaAlert so zero recursion)
            this.store.recordEmailSendLog({
              purpose: input.isTest ? "quota_alert_test" : "quota_alert",
              provider: res.provider,
              ok: res.ok,
            });
            emailResult.ok = res.ok;
            if (!res.ok && res.error) emailResult.error = res.error;
          } catch (err) {
            emailResult.ok = false;
            emailResult.error = err instanceof Error ? err.message : String(err);
            console.warn(`[Rossy Quota Alert] Failed to send admin alert email: ${emailResult.error}`);
          }
        })(),
      );
    }

    await Promise.all(tasks);
    return { webhook: webhookResult, email: emailResult };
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
    const utcDate = nowIso.slice(0, 10);
    const utcDayStart = `${utcDate}T00:00:00.000Z`;
    const sentTodayUtc = this.store.countEmailsSentSince(utcDayStart);
    const utilizationPercent =
      this.resendDailyLimit > 0
        ? Math.round((sentTodayUtc / this.resendDailyLimit) * 1000) / 10
        : 0;
    const channels = await this.dispatchQuotaAlertChannels({
      utcDate,
      sentTodayUtc,
      utilizationPercent,
      isTest: true,
    });
    const anyConfigured = channels.webhook.configured || channels.email.configured;
    const allConfiguredOk =
      anyConfigured &&
      (!channels.webhook.configured || channels.webhook.ok === true) &&
      (!channels.email.configured || channels.email.ok === true);
    return {
      ok: allConfiguredOk,
      sentTodayUtc,
      dailyLimit: this.resendDailyLimit,
      alertThreshold: this.resendAlertThreshold,
      utilizationPercent,
      channels,
    };
  }

  private checkAndFireEmailQuotaAlert(nowIso: string): void {
    const utcDate = nowIso.slice(0, 10);
    if (this.lastQuotaAlertUtcDate === utcDate) return;
    const utcDayStart = `${utcDate}T00:00:00.000Z`;
    const sentTodayUtc = this.store.countEmailsSentSince(utcDayStart);
    if (sentTodayUtc < this.resendAlertThreshold) return;

    // Mark fired BEFORE async dispatch so concurrent / alert-email sends never recurse.
    this.lastQuotaAlertUtcDate = utcDate;
    const utilizationPercent =
      this.resendDailyLimit > 0
        ? Math.round((sentTodayUtc / this.resendDailyLimit) * 1000) / 10
        : 0;
    console.warn(
      `[Rossy Quota Alert] Daily email sends reached ${sentTodayUtc}/${this.resendDailyLimit} (${utilizationPercent}%, threshold ${this.resendAlertThreshold}) on ${utcDate} UTC.`,
    );

    if (!this.adminAlertWebhookUrl && !this.adminAlertEmail) return;
    void this.dispatchQuotaAlertChannels({
      utcDate,
      sentTodayUtc,
      utilizationPercent,
      isTest: false,
    });
  }

  private issueUserSession(
    memberId: string,
    workspaceId: string,
    deviceLabel?: string,
  ): { user: AuthenticatedUser; sessionToken: string } {
    const member = this.store.getMember(memberId);
    const workspace = this.store.getWorkspace(workspaceId) ?? this.store.listWorkspaces()[0];
    if (!member || !workspace) {
      throw this.httpError("账号或工作空间不存在", 404);
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const { rawToken, tokenHash } = generateUserSessionToken();
    const sessionId = `sess_${randomUUID().slice(0, 10)}`;
    this.store.insertUserSession({
      id: sessionId,
      memberId,
      workspaceId: workspace.id,
      tokenHash,
      ...(deviceLabel ? { deviceLabel } : {}),
      expiresAt,
      createdAt: now.toISOString(),
      lastUsedAt: now.toISOString(),
    });
    return {
      sessionToken: rawToken,
      user: {
        member,
        workspace,
        authMode: this.authMode,
        sessionId,
      },
    };
  }

  authenticateSessionToken(rawToken: string): AuthenticatedUser | undefined {
    const tokenHash = hashSessionToken(rawToken);
    const session = this.store.getActiveSessionByTokenHash(tokenHash);
    if (!session) return undefined;
    const member = this.store.getMember(session.memberId);
    const workspace = this.store.getWorkspace(session.workspaceId);
    if (!member || !workspace) return undefined;
    this.store.touchUserSession(session.id, new Date().toISOString());
    return {
      member,
      workspace,
      authMode: this.authMode,
      sessionId: session.id,
    };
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
    if (this.store.countUserAccounts() > 0) {
      throw this.httpError("该服务器已完成初始化，请直接登录或通过邀请码加入", 409);
    }
    if (this.bootstrapToken) {
      const provided = (input.bootstrapToken ?? "").trim();
      const expectedBuf = Buffer.from(this.bootstrapToken);
      const actualBuf = Buffer.from(provided);
      if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
        throw this.httpError("初始化令牌（ROSSY_BOOTSTRAP_TOKEN）校验失败", 403);
      }
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw this.httpError("请填写你的显示昵称", 400);
    }
    // S16: validate + hash the password BEFORE any write.
    const passwordHash =
      input.precomputedPasswordHash ?? this.hashPasswordOr400(input.password);
    const now = new Date().toISOString();

    // S16: all writes below are atomic; a failure leaves no orphan workspace / member.
    const result = this.store.transaction(() => {
      if (this.store.countUserAccounts() > 0) {
        throw this.httpError("该服务器已完成初始化，请直接登录或通过邀请码加入", 409);
      }
      // Reuse a pre-existing (account-less) workspace instead of creating a second one, because
      // the rest of the server resolves "the" workspace via listWorkspaces()[0].
      const previous = this.store.listWorkspaces()[0];
      const wsId = previous?.id ?? `ws_${randomUUID().slice(0, 8)}`;
      const slug =
        input.workspaceName
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || wsId;
      const workspace: Workspace = {
        id: wsId,
        name: input.workspaceName.trim() || "Rossy 协作工作空间",
        slug,
        description: input.workspaceDescription?.trim() ?? "",
        createdAt: previous?.createdAt ?? now,
      };
      this.store.upsertWorkspace(workspace);

      const memberId = `m_${randomUUID().slice(0, 8)}`;
      const member: Member = {
        id: memberId,
        workspaceId: wsId,
        displayName,
        email,
        workspaceRole: "admin",
        defaultAutonomy: "L3_AUTONOMOUS",
        manifest: {
          roles: ["admin"],
          keywords: [displayName],
          ownedPaths: [],
          summary: "工作空间创建者与项目管理员",
        },
        createdAt: now,
      };
      this.store.upsertMember(member);
      this.store.upsertUserAccount({
        memberId,
        email,
        passwordHash,
        workspaceId: wsId,
        workspaceRole: "admin",
        createdAt: now,
        updatedAt: now,
      });

      const project = this.createProject({
        workspaceId: wsId,
        name: input.initialProjectName?.trim() || "默认项目",
        description: "团队协作与进度追踪工作流",
        defaultTrack: "engineering",
        creatorMemberId: memberId,
        adminMemberIds: [memberId],
        skipQuota: true,
      });

      const issued = this.issueUserSession(memberId, wsId, input.deviceLabel);
      return { ...issued, project };
    });
    return result;
  }

  /**
   * Public multi-tenant workspace self-registration (gated behind ROSSY_PUBLIC_SIGNUP=true).
   * Atomically creates an isolated Workspace, an admin Member + UserAccount, an initial project
   * with an optional 3-node dual-track starter workflow, and issues a live session token.
   */
  private deriveDefaultDisplayName(email: string, locale: RossyLocale = "zh"): string {
    const local = normalizeEmail(email).split("@")[0] ?? "";
    const cleaned = local.replace(/[^a-zA-Z0-9\u4e00-\u9fa5._-]+/g, "").slice(0, 24);
    return cleaned || (locale === "en" ? "Member" : "新成员");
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
    if (!this.publicSignupEnabled) {
      throw this.httpError(
        "当前服务器未开放公开注册，请联系管理员获取邀请码（或由部署者开启 ROSSY_PUBLIC_SIGNUP=true）",
        403,
      );
    }
    if (this.store.countWorkspaces() >= this.maxTotalWorkspaces) {
      throw this.httpError(
        "当前公测实例空间注册名额已达上限，请稍后再试或使用 Docker 自托管部署",
        503,
      );
    }
    const locale = normalizeLocale(input.locale);
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    const displayName =
      (input.displayName ?? "").trim() || this.deriveDefaultDisplayName(email, locale);
    if (displayName.length > 48) {
      throw this.httpError("昵称长度不能超过 48 个字符", 400);
    }
    const defaultWorkspaceName =
      locale === "en" ? `${displayName}'s Workspace` : `${displayName} 的空间`;
    const workspaceName = (input.workspaceName ?? "").trim() || defaultWorkspaceName;
    if (workspaceName.length > 64) {
      throw this.httpError("工作空间名称不能超过 64 个字符", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.httpError("该邮箱已注册，请直接登录", 409);
    }
    const cleanGithubId = input.githubId?.trim() || undefined;
    const cleanGithubLogin = input.githubLogin?.trim().replace(/^@/, "") || undefined;
    if (cleanGithubId && this.store.getUserAccountByGithubId(cleanGithubId)) {
      throw this.httpError("This GitHub account is already registered", 409);
    }
    const requiresOtp =
      !input.skipEmailVerification &&
      this.emailVerificationEnabled &&
      this.emailSender.isConfigured();
    const codeIdToConsume =
      input.verifiedCodeId ??
      (requiresOtp ? this.verifyEmailCodeOutsideTx(email, "register", input.verificationCode) : undefined);
    // Validate & hash password before opening the DB transaction
    const passwordHash =
      input.precomputedPasswordHash ?? this.hashPasswordOr400(input.password);
    const now = new Date().toISOString();

    return this.store.transaction(() => {
      if (this.store.countWorkspaces() >= this.maxTotalWorkspaces) {
        throw this.httpError(
          "当前公测实例空间注册名额已达上限，请稍后再试或使用 Docker 自托管部署",
          503,
        );
      }
      if (this.store.getUserAccountByEmail(email)) {
        throw this.httpError("该邮箱已注册，请直接登录", 409);
      }
      if (cleanGithubId && this.store.getUserAccountByGithubId(cleanGithubId)) {
        throw this.httpError("This GitHub account is already registered", 409);
      }
      if (codeIdToConsume) {
        const consumed = this.store.consumeEmailVerificationCode(codeIdToConsume, 5, now);
        if (!consumed) {
          throw this.httpError("邮箱验证码已失效或已被使用，请重新获取", 400);
        }
      }
      const wsId = `ws_${randomUUID().slice(0, 8)}`;
      const baseSlug =
        workspaceName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || wsId;
      const slug = this.store.getWorkspaceBySlug(baseSlug)
        ? `${baseSlug}-${wsId.slice(-4)}`
        : baseSlug;

      const workspace: Workspace = {
        id: wsId,
        name: workspaceName,
        slug,
        description: (input.workspaceDescription ?? "").trim(),
        createdAt: now,
      };
      this.store.upsertWorkspace(workspace);

      const memberId = `m_${randomUUID().slice(0, 8)}`;
      const member: Member = {
        id: memberId,
        workspaceId: wsId,
        displayName,
        email,
        workspaceRole: "admin",
        ...(cleanGithubLogin ? { githubLogin: cleanGithubLogin } : {}),
        defaultAutonomy: "L3_AUTONOMOUS",
        manifest: {
          roles: ["admin"],
          keywords: [displayName],
          ownedPaths: [],
          summary:
            locale === "en" ? "Workspace creator & project admin" : "工作空间创建者与项目管理员",
        },
        createdAt: now,
      };
      this.store.upsertMember(member);
      this.store.upsertUserAccount({
        memberId,
        email,
        passwordHash,
        workspaceId: wsId,
        workspaceRole: "admin",
        ...(cleanGithubId ? { githubId: cleanGithubId } : {}),
        ...(cleanGithubLogin ? { githubLogin: cleanGithubLogin } : {}),
        createdAt: now,
        updatedAt: now,
      });

      const project = this.createProject({
        workspaceId: wsId,
        name:
          input.initialProjectName?.trim() ||
          (locale === "en" ? "Quickstart Project" : "快速上手项目"),
        description:
          locale === "en"
            ? "Dual-track collaboration & real-time AI agent sync template — feel free to edit or delete."
            : "双轨协作与 Agent 实时同步入门模板，可自由修改或删除",
        defaultTrack: "engineering",
        creatorMemberId: memberId,
        adminMemberIds: [memberId],
        skipQuota: true,
      });

      if (input.seedStarterNodes !== false) {
        if (locale === "en") {
          const n1 = this.createNode({
            projectId: project.id,
            title: "Connect Your Personal AI",
            description:
              "Open Connect My Agent in the sidebar to install the MCP + zero-copy Hook plugin for Antigravity, Codex, WorkBuddy, or Claude Code in 30 seconds.",
            track: "engineering",
            priority: "P1",
            ownerMemberIds: [memberId],
            posX: 80,
            posY: 160,
          });
          const n2 = this.createNode({
            projectId: project.id,
            title: "Try Zero-Copy Handoff",
            description:
              "Run the 30-second simulated teammate handoff drill to approve a spec delivery and accept a ghost canvas node with zero copy-paste.",
            track: "engineering",
            priority: "P1",
            dependsOn: [n1.id],
            ownerMemberIds: [memberId],
            posX: 460,
            posY: 100,
          });
          this.createNode({
            projectId: project.id,
            title: "Invite Your First Teammate",
            description:
              "Open Members & Access to generate an invite link for a teammate and collaborate across heterogeneous AI agents in real time.",
            track: "general",
            priority: "P2",
            dependsOn: [n2.id],
            ownerMemberIds: [memberId],
            posX: 840,
            posY: 160,
          });
        } else {
          const n1 = this.createNode({
            projectId: project.id,
            title: "对齐需求与里程碑",
            description: "在非研发轨道沉淀背景文档与验收标准；可直接点击节点右侧回复或附带文档链接。",
            track: "general",
            priority: "P1",
            ownerMemberIds: [memberId],
            posX: 80,
            posY: 160,
          });
          const n2 = this.createNode({
            projectId: project.id,
            title: "接入个人 Agent 并推进开发",
            description: "打开左下角 接入我的 Agent，生成个人 MCP 令牌后即可在 Codex / Antigravity / Claude Code 中同步进度。",
            track: "engineering",
            priority: "P1",
            dependsOn: [n1.id],
            ownerMemberIds: [memberId],
            posX: 460,
            posY: 100,
          });
          this.createNode({
            projectId: project.id,
            title: "邀请队友并上线验收",
            description: "打开左栏 成员与权限 生成邀请链接发给队友，体验多人与多异构 Agent 协同。",
            track: "general",
            priority: "P2",
            dependsOn: [n2.id],
            ownerMemberIds: [memberId],
            posX: 840,
            posY: 160,
          });
        }
      }

      const issued = this.issueUserSession(memberId, wsId, input.deviceLabel);
      return { ...issued, project };
    });
  }

  private hashPasswordOr400(password: string): string {
    try {
      return hashPassword(password);
    } catch (err) {
      throw this.httpError(err instanceof Error ? err.message : String(err), 400);
    }
  }

  private async hashPasswordAsyncOr400(password: string): Promise<string> {
    try {
      return await hashPasswordAsync(password);
    } catch (err) {
      throw this.httpError(err instanceof Error ? err.message : String(err), 400);
    }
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
    if (this.store.countUserAccounts() > 0) {
      throw this.httpError("该服务器已完成初始化，请直接登录或通过邀请码加入", 409);
    }
    if (this.bootstrapToken) {
      const provided = (input.bootstrapToken ?? "").trim();
      const expectedBuf = Buffer.from(this.bootstrapToken);
      const actualBuf = Buffer.from(provided);
      if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
        throw this.httpError("初始化令牌（ROSSY_BOOTSTRAP_TOKEN）校验失败", 403);
      }
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    if (!input.displayName.trim()) {
      throw this.httpError("请填写你的显示昵称", 400);
    }
    const precomputedPasswordHash = await this.hashPasswordAsyncOr400(input.password);
    return this.bootstrapWorkspace({ ...input, precomputedPasswordHash });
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
    if (input.honeypot && input.honeypot.trim().length > 0) {
      throw this.httpError("请求校验未通过，请刷新页面重试", 400);
    }
    if (!this.publicSignupEnabled) {
      throw this.httpError(
        "当前服务器未开放公开注册，请联系管理员获取邀请码（或由部署者开启 ROSSY_PUBLIC_SIGNUP=true）",
        403,
      );
    }
    if (this.store.countWorkspaces() >= this.maxTotalWorkspaces) {
      throw this.httpError(
        "当前公测实例空间注册名额已达上限，请稍后再试或使用 Docker 自托管部署",
        503,
      );
    }
    const locale = normalizeLocale(input.locale);
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    const displayName =
      (input.displayName ?? "").trim() || this.deriveDefaultDisplayName(email, locale);
    if (displayName.length > 48) {
      throw this.httpError("昵称长度不能超过 48 个字符", 400);
    }
    const workspaceName =
      (input.workspaceName ?? "").trim() ||
      (locale === "en" ? `${displayName}'s Workspace` : `${displayName} 的空间`);
    if (workspaceName.length > 64) {
      throw this.httpError("工作空间名称不能超过 64 个字符", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.httpError("该邮箱已注册，请直接登录", 409);
    }
    const requiresOtp = this.emailVerificationEnabled && this.emailSender.isConfigured();
    let verifiedCodeId: string | undefined;
    if (requiresOtp) {
      verifiedCodeId = this.verifyEmailCodeOutsideTx(email, "register", input.verificationCode);
    } else if (this.turnstileRequired) {
      const ok = await this.verifyTurnstile(input.turnstileToken ?? "", input.remoteIp);
      if (!ok) {
        throw this.httpError("安全验证未通过，请重新完成人机校验后再试", 400);
      }
    }
    const precomputedPasswordHash = await this.hashPasswordAsyncOr400(input.password);
    return this.registerPublicWorkspace({
      ...input,
      locale,
      ...(verifiedCodeId ? { verifiedCodeId } : {}),
      precomputedPasswordHash,
    });
  }

  /**
   * Validates an email OTP outside a rolled-back transaction so failed attempts persist
   * reliably in SQLite; the returned row id is then consumed atomically inside the write transaction.
   */
  private verifyEmailCodeOutsideTx(
    email: string,
    purpose: EmailVerificationPurpose,
    rawCode?: string,
  ): string {
    const MAX_ATTEMPTS = 5;
    const code = (rawCode ?? "").trim();
    if (!/^\d{6}$/.test(code)) {
      throw this.httpError("请输入 6 位数字邮箱验证码", 400);
    }
    const latest = this.store.getLatestUnusedEmailVerificationCode(email, purpose);
    if (!latest || Date.parse(latest.expiresAt) <= Date.now()) {
      throw this.httpError("邮箱验证码不存在或已过期，请重新获取", 400);
    }
    if (latest.attempts >= MAX_ATTEMPTS) {
      throw this.httpError("验证码错误次数过多，已作废，请重新获取新验证码", 429);
    }
    if (!verifyVerificationCodeHash(email, purpose, code, latest.codeHash)) {
      this.store.incrementEmailCodeAttempts(latest.id);
      const remaining = Math.max(0, MAX_ATTEMPTS - (latest.attempts + 1));
      throw this.httpError(
        remaining > 0
          ? `邮箱验证码不正确（还可重试 ${remaining} 次）`
          : "验证码错误次数过多，已作废，请重新获取新验证码",
        remaining > 0 ? 400 : 429,
      );
    }
    return latest.id;
  }

  issueAuthChallenge(): AuthChallenge {
    return createSignedAuthChallenge(this.challengeSecret, this.antiAbuseChallengeDifficulty);
  }

  private verifyAndConsumeAuthChallenge(
    proof: Partial<AuthChallengeProof> | undefined,
    honeypot?: string,
  ): void {
    if (honeypot && honeypot.trim().length > 0) {
      throw this.httpError("请求校验未通过，请刷新页面重试", 400);
    }
    const nowMs = Date.now();
    for (const [id, exp] of this.usedChallengeIds) {
      if (exp <= nowMs) this.usedChallengeIds.delete(id);
    }
    const check = verifyAuthChallengeProof(
      this.challengeSecret,
      proof,
      this.antiAbuseChallengeDifficulty,
      nowMs,
    );
    if (!check.ok) {
      throw this.httpError("安全校验未通过或已过期，请重新点击获取验证码", 400);
    }
    if (this.usedChallengeIds.has(check.challengeId)) {
      throw this.httpError("安全校验已使用，请重新点击获取验证码", 400);
    }
    this.usedChallengeIds.set(check.challengeId, check.expiresAtMs);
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
    const COOLDOWN_SECONDS = 60;
    const DAILY_LIMIT = 5;
    const EXPIRES_MINUTES = 10;
    const locale = normalizeLocale(input.locale);

    if (!this.emailSender.isConfigured()) {
      throw this.httpError("当前服务器未启用邮件验证码服务，请联系管理员", 503);
    }
    if (input.purpose !== "register" && input.purpose !== "reset_password") {
      throw this.httpError("不支持的验证码用途", 400);
    }
    const email = normalizeEmail(input.email);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }

    if (input.honeypot && input.honeypot.trim().length > 0) {
      throw this.httpError("请求校验未通过，请刷新页面重试", 400);
    }

    if (this.turnstileRequired) {
      const ok = await this.verifyTurnstile(input.turnstileToken ?? "", input.remoteIp);
      if (!ok) {
        throw this.httpError("安全验证未通过，请刷新验证后重试", 400);
      }
    } else if (this.antiAbuseChallengeRequired) {
      this.verifyAndConsumeAuthChallenge(input.challengeProof, input.honeypot);
    }

    if (input.purpose === "register") {
      if (!this.publicSignupEnabled) {
        throw this.httpError("当前服务器未开放公开注册", 403);
      }
      if (this.store.countWorkspaces() >= this.maxTotalWorkspaces) {
        throw this.httpError("当前公测实例空间注册名额已达上限，请稍后再试", 503);
      }
      if (this.store.getUserAccountByEmail(email)) {
        throw this.httpError("该邮箱已注册，请直接登录或点击忘记密码", 409);
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const latest = this.store.getLatestEmailVerificationCode(email, input.purpose);
    if (latest) {
      const elapsedSec = Math.floor((nowMs - Date.parse(latest.createdAt)) / 1000);
      if (elapsedSec < COOLDOWN_SECONDS) {
        const wait = Math.max(1, COOLDOWN_SECONDS - elapsedSec);
        throw this.httpError(`发送过于频繁，请 ${wait} 秒后再试`, 429);
      }
    }
    const since24h = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    if (this.store.countEmailCodesSentSince(email, since24h) >= DAILY_LIMIT) {
      throw this.httpError("该邮箱今日验证码发送次数已达上限，请明天再试", 429);
    }

    // Anti-enumeration for password reset: silently succeed without leaking whether an email exists.
    if (input.purpose === "reset_password" && !this.store.getUserAccountByEmail(email)) {
      return {
        ok: true,
        cooldownSeconds: COOLDOWN_SECONDS,
        expiresInMinutes: EXPIRES_MINUTES,
        message:
          locale === "en"
            ? "If an account exists for this email, a 6-digit verification code has been sent."
            : "如果该邮箱已注册，6 位验证码已发送至你的收件箱",
      };
    }

    const code = generateNumericOtpCode(6);
    const rowId = `otp_${randomUUID().slice(0, 10)}`;
    const expiresAt = new Date(nowMs + EXPIRES_MINUTES * 60 * 1000).toISOString();
    this.store.invalidateUnusedEmailCodes(email, input.purpose, nowIso);
    this.store.insertEmailVerificationCode({
      id: rowId,
      email,
      purpose: input.purpose,
      codeHash: hashVerificationCode(email, input.purpose, code),
      attempts: 0,
      expiresAt,
      createdAt: nowIso,
    });

    const sent = await this.emailSender.sendVerificationCode({
      to: email,
      code,
      purpose: input.purpose,
      expiresInMinutes: EXPIRES_MINUTES,
      publicUrl: this.publicBaseUrlHint || process.env.ROSSY_PUBLIC_URL || "https://getrossy.me",
      locale,
    });
    const sentAtIso = new Date().toISOString();
    this.store.recordEmailSendLog({
      purpose: input.purpose,
      provider: sent.provider,
      ok: sent.ok,
      createdAt: sentAtIso,
    });
    if (!sent.ok) {
      this.store.invalidateUnusedEmailCodes(email, input.purpose, sentAtIso);
      throw this.httpError(
        `验证码邮件发送失败，请稍后重试${sent.error ? `（${sent.error}）` : ""}`,
        502,
      );
    }

    this.checkAndFireEmailQuotaAlert(sentAtIso);

    return {
      ok: true,
      cooldownSeconds: COOLDOWN_SECONDS,
      expiresInMinutes: EXPIRES_MINUTES,
      message:
        locale === "en"
          ? input.purpose === "reset_password"
            ? "If an account exists for this email, a 6-digit verification code has been sent."
            : "A 6-digit verification code has been sent to your email. Valid for 10 minutes."
          : input.purpose === "reset_password"
            ? "如果该邮箱已注册，6 位验证码已发送至你的收件箱"
            : "6 位验证码已发送至你的邮箱，10 分钟内有效",
    };
  }

  async resetPasswordWithCodeAsync(input: {
    email: string;
    code: string;
    newPassword: string;
  }): Promise<{ ok: true; revokedSessions: number }> {
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    const newPasswordHash = await this.hashPasswordAsyncOr400(input.newPassword);
    const codeId = this.verifyEmailCodeOutsideTx(email, "reset_password", input.code);
    const account = this.store.getUserAccountByEmail(email);
    if (!account) {
      throw this.httpError("邮箱验证码不存在或已过期，请重新获取", 400);
    }
    const now = new Date().toISOString();
    const revokedSessions = this.store.transaction(() => {
      const consumed = this.store.consumeEmailVerificationCode(codeId, 5, now);
      if (!consumed) {
        throw this.httpError("邮箱验证码已失效或已被使用，请重新获取", 400);
      }
      this.store.updateUserAccountPassword(account.memberId, newPasswordHash, now);
      return this.store.revokeAllUserSessionsForMember(account.memberId, now);
    });
    return { ok: true, revokedSessions };
  }

  async changePasswordAsync(input: {
    memberId: string;
    currentSessionId?: string;
    currentPassword: string;
    newPassword: string;
  }): Promise<{ ok: true; revokedOtherSessions: number }> {
    const account = this.store.getUserAccountByMemberId(input.memberId);
    if (!account) {
      throw this.httpError("账号不存在", 404);
    }
    const valid = await verifyPasswordAsync(input.currentPassword, account.passwordHash);
    if (!valid) {
      throw this.httpError("当前密码不正确", 401);
    }
    if (input.currentPassword.trim() === input.newPassword.trim()) {
      throw this.httpError("新密码不能与当前密码相同", 400);
    }
    const newPasswordHash = await this.hashPasswordAsyncOr400(input.newPassword);
    const now = new Date().toISOString();
    const revokedOtherSessions = this.store.transaction(() => {
      this.store.updateUserAccountPassword(account.memberId, newPasswordHash, now);
      return this.store.revokeAllUserSessionsForMember(
        account.memberId,
        now,
        input.currentSessionId,
      );
    });
    return { ok: true, revokedOtherSessions };
  }

  loginWithPassword(input: {
    email: string;
    password: string;
    deviceLabel?: string;
  }): { user: AuthenticatedUser; sessionToken: string } {
    const email = normalizeEmail(input.email);
    const account = this.store.getUserAccountByEmail(email);
    if (!account || !verifyPassword(input.password, account.passwordHash)) {
      throw this.httpError("邮箱或密码错误", 401);
    }
    return this.issueUserSession(account.memberId, account.workspaceId, input.deviceLabel);
  }

  async loginWithPasswordAsync(input: {
    email: string;
    password: string;
    deviceLabel?: string;
  }): Promise<{ user: AuthenticatedUser; sessionToken: string }> {
    const email = normalizeEmail(input.email);
    const account = this.store.getUserAccountByEmail(email);
    if (!account || !(await verifyPasswordAsync(input.password, account.passwordHash))) {
      throw this.httpError("邮箱或密码错误", 401);
    }
    return this.issueUserSession(account.memberId, account.workspaceId, input.deviceLabel);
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
    const code = inviteCode.trim();
    if (!code) {
      return { valid: false, code: "", reason: "请输入邀请码或粘贴邀请链接" };
    }
    const invite = this.store.getInvite(code);
    if (!invite) {
      return { valid: false, code, reason: "未找到该邀请码，请核对后重试" };
    }
    if (invite.revokedAt) {
      return { valid: false, code, reason: "该邀请码已被管理员作废" };
    }
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      return { valid: false, code, reason: "该邀请码已过期，请联系管理员重新生成" };
    }
    if (invite.usedCount >= invite.maxUses) {
      return { valid: false, code, reason: "该邀请码已达到最大使用次数" };
    }
    const workspace = this.store.getWorkspace(invite.workspaceId);
    const projectCount = invite.projectIds.filter((pid) => {
      const p = this.store.getProject(pid);
      return Boolean(p && p.workspaceId === invite.workspaceId);
    }).length;
    return {
      valid: true,
      code: invite.code,
      workspaceName: workspace?.name ?? "团队协作空间",
      role: invite.role,
      projectCount,
      expiresAt: invite.expiresAt,
    };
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
    const locale = normalizeLocale(input.locale);
    const invite = this.store.getInvite(input.inviteCode);
    if (!invite) {
      throw this.httpError("邀请码不存在，请核对后重试", 404);
    }
    if (invite.revokedAt) {
      throw this.httpError("该邀请码已被管理员作废", 410);
    }
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      throw this.httpError("该邀请码已过期，请联系管理员重新生成", 410);
    }
    if (invite.usedCount >= invite.maxUses) {
      throw this.httpError("该邀请码已达到最大使用次数", 410);
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.httpError("该邮箱已注册，请直接登录", 409);
    }
    const cleanGithubId = input.githubId?.trim() || undefined;
    const cleanGithubLogin = input.githubLogin?.trim().replace(/^@/, "") || undefined;
    if (cleanGithubId && this.store.getUserAccountByGithubId(cleanGithubId)) {
      throw this.httpError("This GitHub account is already registered", 409);
    }
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw this.httpError("请填写显示昵称", 400);
    }
    // S16: validate + hash the password BEFORE any write.
    const passwordHash =
      input.precomputedPasswordHash ?? this.hashPasswordOr400(input.password);

    const now = new Date().toISOString();
    const memberId = `m_${randomUUID().slice(0, 8)}`;
    // S16: member + account + project membership + invite usage are written atomically.
    const issued = this.store.transaction(() => {
      // Re-check inside the transaction (concurrent joins could exhaust the invite / take the email).
      const freshInvite = this.store.getInvite(input.inviteCode);
      if (!freshInvite || freshInvite.revokedAt || freshInvite.usedCount >= freshInvite.maxUses) {
        throw this.httpError("该邀请码已失效或已达到最大使用次数", 410);
      }
      if (this.store.getUserAccountByEmail(email)) {
        throw this.httpError("该邮箱已注册，请直接登录", 409);
      }
      if (cleanGithubId && this.store.getUserAccountByGithubId(cleanGithubId)) {
        throw this.httpError("This GitHub account is already registered", 409);
      }
      const member: Member = {
        id: memberId,
        workspaceId: invite.workspaceId,
        displayName,
        email,
        workspaceRole: invite.role,
        ...(cleanGithubLogin ? { githubLogin: cleanGithubLogin } : {}),
        defaultAutonomy: input.defaultAutonomy ?? "L3_AUTONOMOUS",
        manifest: {
          roles: input.roles && input.roles.length > 0 ? input.roles : [invite.role],
          keywords:
            input.keywords && input.keywords.length > 0 ? input.keywords : [displayName],
          ownedPaths: [],
          summary:
            input.summary?.trim() ||
            (locale === "en"
              ? `${displayName}'s collaboration scope & preferences`
              : `${displayName} 的协作职责与偏好`),
        },
        createdAt: now,
      };
      this.store.upsertMember(member);
      this.store.upsertUserAccount({
        memberId,
        email,
        passwordHash,
        workspaceId: invite.workspaceId,
        workspaceRole: invite.role,
        ...(cleanGithubId ? { githubId: cleanGithubId } : {}),
        ...(cleanGithubLogin ? { githubLogin: cleanGithubLogin } : {}),
        createdAt: now,
        updatedAt: now,
      });

      // Add newly joined member to specified projects within the SAME workspace
      for (const pid of invite.projectIds) {
        const proj = this.store.getProject(pid);
        if (!proj || proj.workspaceId !== invite.workspaceId) continue;
        const nextMembers =
          proj.memberIds && proj.memberIds.length > 0
            ? Array.from(new Set([...proj.memberIds, memberId]))
            : proj.memberIds ?? [];
        const nextAdmins =
          invite.role === "admin"
            ? Array.from(new Set([...(proj.adminMemberIds ?? []), memberId]))
            : proj.adminMemberIds ?? [];
        this.store.upsertProject({
          ...proj,
          memberIds: nextMembers,
          adminMemberIds: nextAdmins,
        });
      }

      this.store.upsertInvite({
        ...freshInvite,
        usedCount: freshInvite.usedCount + 1,
      });

      return this.issueUserSession(memberId, invite.workspaceId, input.deviceLabel);
    });

    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: invite.workspaceId,
      data: { reason: "member.joined", memberId },
    });

    return issued;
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
    const invite = this.store.getInvite(input.inviteCode);
    if (!invite) {
      throw this.httpError("邀请码不存在，请核对后重试", 404);
    }
    if (invite.revokedAt) {
      throw this.httpError("该邀请码已被管理员作废", 410);
    }
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      throw this.httpError("该邀请码已过期，请联系管理员重新生成", 410);
    }
    if (invite.usedCount >= invite.maxUses) {
      throw this.httpError("该邀请码已达到最大使用次数", 410);
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.httpError("请填写有效的邮箱地址", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.httpError("该邮箱已注册，请直接登录", 409);
    }
    if (!input.displayName.trim()) {
      throw this.httpError("请填写显示昵称", 400);
    }
    const precomputedPasswordHash = await this.hashPasswordAsyncOr400(input.password);
    return this.joinWithInvite({ ...input, precomputedPasswordHash });
  }

  logoutSession(sessionId?: string): void {
    if (!sessionId) return;
    this.store.revokeUserSession(sessionId, new Date().toISOString());
  }

  updateMyProfile(
    memberId: string,
    patch: {
      displayName?: string;
      githubLogin?: string | null;
      defaultAutonomy?: AutonomyLevel;
      manifest?: Partial<Member["manifest"]>;
    },
  ): Member {
    const existing = this.store.getMember(memberId);
    if (!existing) throw this.httpError("成员不存在", 404);
    const updated: Member = {
      ...existing,
      ...(patch.displayName?.trim() ? { displayName: patch.displayName.trim() } : {}),
      ...(patch.defaultAutonomy ? { defaultAutonomy: patch.defaultAutonomy } : {}),
      manifest: {
        ...existing.manifest,
        ...(patch.manifest ?? {}),
      },
    };
    if (patch.githubLogin === null) {
      delete updated.githubLogin;
    } else if (typeof patch.githubLogin === "string") {
      const cleaned = patch.githubLogin.trim().replace(/^@/, "");
      if (cleaned) updated.githubLogin = cleaned;
      else delete updated.githubLogin;
    }
    this.store.upsertMember(updated);
    const account = this.store.getUserAccountByMemberId(memberId);
    if (account) {
      this.store.upsertUserAccount({
        ...account,
        ...(updated.githubLogin ? { githubLogin: updated.githubLogin } : { githubLogin: undefined }),
        updatedAt: new Date().toISOString(),
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: this.resolveWorkspaceIdForMember(memberId),
      data: { reason: "member.updated", memberId },
    });
    return updated;
  }

  createWorkspaceInvite(
    actorMemberId: string,
    input: {
      role?: WorkspaceRole;
      projectIds?: string[];
      maxUses?: number;
      expiresInHours?: number;
    },
  ): WorkspaceInvite {
    const actor = this.store.getMember(actorMemberId);
    if (!isWorkspaceAdmin(actor)) {
      throw this.httpError("仅工作空间管理员可以生成成员邀请码", 403);
    }
    const workspace = this.resolveWorkspaceForMember(actorMemberId);
    if (!workspace) {
      throw this.httpError("工作空间尚未初始化", 400);
    }
    const projectIds = (input.projectIds ?? []).filter((pid) => {
      const p = this.store.getProject(pid);
      if (!p || p.workspaceId !== workspace.id) {
        throw this.httpError("权限不足：不能将其他工作空间的项目加入邀请码", 403);
      }
      return true;
    });
    const now = new Date();
    const hours = Math.max(1, Math.min(24 * 90, Number(input.expiresInHours ?? 168)));
    const invite: WorkspaceInvite = {
      code: generateInviteCode(),
      workspaceId: workspace.id,
      role: input.role === "admin" ? "admin" : "member",
      projectIds,
      maxUses: Math.max(1, Math.min(500, Number(input.maxUses ?? 10))),
      usedCount: 0,
      expiresAt: new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString(),
      createdByMemberId: actorMemberId,
      createdAt: now.toISOString(),
    };
    this.store.upsertInvite(invite);
    return invite;
  }

  revokeWorkspaceInvite(actorMemberId: string, code: string): WorkspaceInvite {
    const actor = this.store.getMember(actorMemberId);
    if (!isWorkspaceAdmin(actor)) {
      throw this.httpError("仅工作空间管理员可以作废邀请码", 403);
    }
    const invite = this.store.getInvite(code);
    if (!invite) throw this.httpError("邀请码不存在", 404);
    const actorWsId = this.resolveWorkspaceIdForMember(actorMemberId);
    if (invite.workspaceId !== actorWsId) {
      throw this.httpError("权限不足：不能作废其他工作空间的邀请码", 403);
    }
    const updated: WorkspaceInvite = {
      ...invite,
      revokedAt: new Date().toISOString(),
    };
    this.store.upsertInvite(updated);
    return updated;
  }

  updateMemberWorkspaceRole(
    actorMemberId: string,
    targetMemberId: string,
    role: WorkspaceRole,
  ): Member {
    const actor = this.store.getMember(actorMemberId);
    if (!isWorkspaceAdmin(actor)) {
      throw this.httpError("仅工作空间管理员可以变更成员角色", 403);
    }
    const target = this.store.getMember(targetMemberId);
    if (!target) throw this.httpError("目标成员不存在", 404);
    const actorWsId = this.resolveWorkspaceIdForMember(actorMemberId);
    const targetWsId = this.resolveWorkspaceIdForMember(targetMemberId);
    if (actorWsId !== targetWsId) {
      throw this.httpError("权限不足：不能修改其他工作空间成员的角色", 403);
    }

    if (role !== "admin" && target.workspaceRole === "admin") {
      const admins = this.store
        .listMembersForWorkspace(actorWsId)
        .filter((m) => m.workspaceRole === "admin");
      if (admins.length <= 1) {
        throw this.httpError("工作空间至少需要保留 1 位管理员，无法降级最后一位管理员", 400);
      }
    }

    const updated: Member = { ...target, workspaceRole: role };
    this.store.upsertMember(updated);
    const acc = this.store.getUserAccountByMemberId(targetMemberId);
    if (acc) {
      this.store.upsertUserAccount({
        ...acc,
        workspaceRole: role,
        updatedAt: new Date().toISOString(),
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: actorWsId,
      data: { reason: "member.role_updated", targetMemberId, role },
    });
    return updated;
  }

  updateProjectGovernance(
    actorMemberId: string,
    projectId: string,
    patch: { adminMemberIds?: string[]; memberIds?: string[] },
  ): Project {
    const actor = this.store.getMember(actorMemberId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    if (!isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可管理本项目权限", 403);
    }
    const wsId = project.workspaceId ?? "ws_default";
    const nextAdmins =
      patch.adminMemberIds !== undefined
        ? Array.from(new Set(patch.adminMemberIds))
        : project.adminMemberIds ?? [];
    if (nextAdmins.length === 0) {
      throw this.httpError("项目至少需要保留 1 位项目管理员", 400);
    }
    this.assertMembersInWorkspace(wsId, [...nextAdmins, ...(patch.memberIds ?? [])]);
    const updated: Project = {
      ...project,
      adminMemberIds: nextAdmins,
      ...(patch.memberIds !== undefined
        ? { memberIds: Array.from(new Set(patch.memberIds)) }
        : {}),
    };
    this.store.upsertProject(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.governance_updated", projectId },
    });
    return updated;
  }

  updateProjectSettings(
    actorMemberId: string,
    projectId: string,
    patch: {
      name?: string;
      description?: string;
      defaultTrack?: ProjectTrack;
      maxAutoHops?: number;
      autoGraphFromBlockingRequest?: boolean;
    },
  ): Project {
    const actor = this.store.getMember(actorMemberId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    if (this.authMode === "strict" && !isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可修改项目设置", 403);
    }
    const nextName = patch.name !== undefined ? patch.name.trim() : project.name;
    if (!nextName) {
      throw this.httpError("项目名称不能为空", 400);
    }
    const nextHops =
      patch.maxAutoHops !== undefined && Number.isFinite(patch.maxAutoHops)
        ? Math.max(0, Math.min(5, Math.round(patch.maxAutoHops)))
        : project.maxAutoHops;
    const updated: Project = {
      ...project,
      name: nextName,
      description:
        patch.description !== undefined ? patch.description.trim() : project.description,
      defaultTrack: patch.defaultTrack ?? project.defaultTrack,
      maxAutoHops: nextHops,
      autoGraphFromBlockingRequest:
        patch.autoGraphFromBlockingRequest !== undefined
          ? patch.autoGraphFromBlockingRequest
          : (project.autoGraphFromBlockingRequest ?? true),
    };
    this.store.upsertProject(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.updated", projectId },
    });
    return updated;
  }

  archiveProject(actorMemberId: string, projectId: string, archived: boolean): Project {
    const actor = this.store.getMember(actorMemberId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    if (this.authMode === "strict" && !isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可隐藏或恢复项目", 403);
    }
    const wsId = project.workspaceId ?? "ws_default";
    if (archived && !project.archivedAt) {
      const otherActive = this.store
        .listProjectsForWorkspace(wsId, { includeArchived: false })
        .filter((p) => p.id !== projectId);
      if (otherActive.length === 0) {
        throw this.httpError("至少需要保留 1 个活跃项目，请先新建正式项目后再隐藏当前项目", 400);
      }
      // Also wipe any solo simulation drill & virtual demo teammate when archiving a starter sandbox.
      this.store.hardDeleteSimulatedDrill(projectId, this.demoTeammateId(wsId));
    }
    const fresh = this.store.getProject(projectId) ?? project;
    const updated: Project = {
      ...fresh,
      ...(archived ? { archivedAt: fresh.archivedAt ?? new Date().toISOString() } : { archivedAt: undefined }),
    };
    this.store.upsertProject(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: archived ? "project.archived" : "project.unarchived", projectId },
    });
    return updated;
  }

  deleteProject(
    actorMemberId: string,
    projectId: string,
  ): { deletedProjectId: string; removedNodeIds: string[] } {
    const actor = this.store.getMember(actorMemberId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    if (this.authMode === "strict" && !isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可删除项目", 403);
    }
    const wsId = project.workspaceId ?? "ws_default";
    const otherActive = this.store
      .listProjectsForWorkspace(wsId, { includeArchived: false })
      .filter((p) => p.id !== projectId);
    if (otherActive.length === 0) {
      throw this.httpError("至少需要保留 1 个活跃项目，请先新建其他项目后再删除", 400);
    }
    const res = this.store.hardDeleteProject(projectId, this.demoTeammateId(wsId));
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.deleted", projectId },
    });
    return { deletedProjectId: projectId, removedNodeIds: res.removedNodeIds };
  }

  // ---- Agent Execution Runs (Wave 2 Dual-Track Execution Loop) ----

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
    const node = this.store.getNode(input.nodeId);
    if (!node) throw this.httpError("节点不存在", 404);
    const now = new Date().toISOString();
    const run: AgentExecutionRun = {
      id: `run_${randomUUID().slice(0, 8)}`,
      projectId: node.projectId,
      nodeId: node.id,
      memberId: input.memberId,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      agentKind: input.agentKind,
      mode: input.mode,
      status: "running",
      prompt: input.prompt.trim() || node.title,
      ...(input.repoPath ? { repoPath: input.repoPath } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
      ...(input.worktreePath ? { worktreePath: input.worktreePath } : {}),
      ...(input.runnerCli ? { runnerCli: input.runnerCli } : {}),
      logTail: "",
      startedAt: now,
      updatedAt: now,
    };
    this.store.upsertAgentRun(run);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "run.started", nodeId: node.id, runId: run.id },
    });
    return run;
  }

  updateAgentRun(
    runId: string,
    actorMemberId: string,
    patch: {
      status?: AgentExecutionStatus;
      branch?: string;
      worktreePath?: string;
      runnerCli?: string;
      logTail?: string;
      summary?: string;
      error?: string;
      prUrl?: string;
      artifactId?: string;
    },
  ): AgentExecutionRun {
    const existing = this.store.getAgentRun(runId);
    if (!existing) throw this.httpError("执行记录不存在", 404);
    if (this.authMode === "strict" && existing.memberId !== actorMemberId) {
      throw this.httpError("权限不足：仅发起人可更新该执行会话", 403);
    }
    const now = new Date().toISOString();
    const nextStatus = patch.status ?? existing.status;
    const isTerminal =
      nextStatus === "completed" || nextStatus === "failed" || nextStatus === "cancelled";
    const nextLog =
      patch.logTail !== undefined
        ? patch.logTail.slice(-8000)
        : existing.logTail;
    const updated: AgentExecutionRun = {
      ...existing,
      status: nextStatus,
      logTail: nextLog,
      ...(patch.branch !== undefined ? { branch: patch.branch } : {}),
      ...(patch.worktreePath !== undefined ? { worktreePath: patch.worktreePath } : {}),
      ...(patch.runnerCli !== undefined ? { runnerCli: patch.runnerCli } : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.prUrl !== undefined ? { prUrl: patch.prUrl } : {}),
      ...(patch.artifactId !== undefined ? { artifactId: patch.artifactId } : {}),
      ...(isTerminal && !existing.finishedAt ? { finishedAt: now } : {}),
      updatedAt: now,
    };
    this.store.upsertAgentRun(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: existing.projectId,
      data: { reason: "run.updated", nodeId: existing.nodeId, runId: existing.id, status: nextStatus },
    });
    return updated;
  }

  listAgentRunsForNode(nodeId: string): AgentExecutionRun[] {
    return this.store.listAgentRunsForNode(nodeId);
  }

  assertCanManageAgent(
    actorMemberId: string,
    agentOwnerMemberId: string,
    action: "manage" | "revoke",
  ): void {
    if (this.authMode !== "strict") return;
    if (actorMemberId === agentOwnerMemberId) return;
    const actor = this.store.getMember(actorMemberId);
    const sameWorkspace =
      this.resolveWorkspaceIdForMember(actorMemberId) ===
      this.resolveWorkspaceIdForMember(agentOwnerMemberId);
    if (action === "revoke" && sameWorkspace && isWorkspaceAdmin(actor)) return;
    throw this.httpError(
      action === "revoke"
        ? "权限不足：仅 Agent 所属成员或同工作空间管理员可吊销该令牌"
        : "权限不足：成员仅可管理自己名下的私人 Agent",
      403,
    );
  }

  // ---- Project Peer Collaboration Groups (Flat Peer Membership, Admin Oversight) ----

  createPeerGroup(
    actorMemberId: string,
    input: {
      projectId: string;
      name: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    },
  ): ProjectGroup {
    const project = this.store.getProject(input.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (actor && !canViewProject(project, actor)) {
      throw this.httpError("你尚未加入此项目，无法创建协作小组", 403);
    }
    const name = input.name.trim();
    if (!name) throw this.httpError("小组名称不能为空", 400);

    const existing = this.store
      .listGroupsForProject(input.projectId, false)
      .find((g) => g.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      throw this.httpError(`小组 ${name} 已存在`, 409);
    }

    const palette: GroupColor[] = ["terracotta", "sage", "ochre", "slate", "plum", "stone"];
    const activeCount = this.store.listGroupsForProject(input.projectId, false).length;
    const now = new Date().toISOString();
    const memberIds = Array.from(
      new Set([actorMemberId, ...(input.memberIds ?? [])].filter(Boolean)),
    );
    this.assertMembersInWorkspace(project.workspaceId ?? "ws_default", memberIds);

    const group: ProjectGroup = {
      id: `grp_${randomUUID().slice(0, 8)}`,
      projectId: input.projectId,
      name,
      description: input.description?.trim() ?? "",
      color: input.color ?? palette[activeCount % palette.length]!,
      memberIds,
      createdByMemberId: actorMemberId,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertGroup(group);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: input.projectId,
      data: { reason: "group.created", groupId: group.id },
    });
    return group;
  }

  updatePeerGroup(
    actorMemberId: string,
    groupId: string,
    patch: {
      name?: string;
      description?: string;
      color?: GroupColor;
      memberIds?: string[];
    },
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (!canEditPeerGroup(group, project, actor)) {
      throw this.httpError("仅小组成员或项目管理员可编辑小组信息", 403);
    }
    if (patch.memberIds !== undefined) {
      this.assertMembersInWorkspace(project.workspaceId ?? "ws_default", patch.memberIds);
    }
    const updated: ProjectGroup = {
      ...group,
      ...(patch.name?.trim() ? { name: patch.name.trim() } : {}),
      ...(patch.description !== undefined ? { description: patch.description.trim() } : {}),
      ...(patch.color ? { color: patch.color } : {}),
      ...(patch.memberIds !== undefined
        ? { memberIds: Array.from(new Set(patch.memberIds)) }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: "group.updated", groupId: group.id },
    });
    return updated;
  }

  joinOrLeavePeerGroup(
    actorMemberId: string,
    groupId: string,
    mode: "join" | "leave",
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (actor && !canViewProject(project, actor)) {
      throw this.httpError("你尚未加入此项目", 403);
    }
    const nextMembers =
      mode === "join"
        ? Array.from(new Set([...group.memberIds, actorMemberId]))
        : group.memberIds.filter((id) => id !== actorMemberId);
    const updated: ProjectGroup = {
      ...group,
      memberIds: nextMembers,
      updatedAt: new Date().toISOString(),
    };
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: `group.${mode}`, groupId: group.id, memberId: actorMemberId },
    });
    return updated;
  }

  archivePeerGroup(
    actorMemberId: string,
    groupId: string,
    archive: boolean,
  ): ProjectGroup {
    const group = this.store.getGroup(groupId);
    if (!group) throw this.httpError("协作小组不存在", 404);
    const project = this.store.getProject(group.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(actorMemberId);
    if (!canArchivePeerGroup(group, project, actor)) {
      throw this.httpError("仅项目管理员、工作空间管理员或小组创建者可归档/恢复小组", 403);
    }
    const now = new Date().toISOString();
    const updated: ProjectGroup = {
      ...group,
      updatedAt: now,
    };
    if (archive) {
      updated.archivedAt = now;
    } else {
      delete updated.archivedAt;
    }
    this.store.upsertGroup(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: group.projectId,
      data: { reason: archive ? "group.archived" : "group.restored", groupId: group.id },
    });
    return updated;
  }

  assignNodeToGroup(input: {
    nodeId: string;
    groupId: string;
    actorMemberId: string;
    triggerTriage?: boolean;
  }): { node: StoredWorkNode; group: ProjectGroup } {
    const node = this.store.getNode(input.nodeId);
    const group = this.store.getGroup(input.groupId);
    if (!node) throw this.httpError(`Node not found: ${input.nodeId}`, 404);
    if (!group || group.projectId !== node.projectId) {
      throw this.httpError("协作小组不存在或不属于当前项目", 404);
    }
    const now = new Date().toISOString();
    const nextGroupIds = Array.from(new Set([...node.groupIds, group.id]));
    const updated: StoredWorkNode = {
      ...node,
      groupIds: nextGroupIds,
      updatedAt: now,
    };
    this.store.upsertNode(updated);
    const actorName =
      this.store.getMember(input.actorMemberId)?.displayName ?? input.actorMemberId;
    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      kind: "comment",
      visibility: "public",
      authorMemberId: input.actorMemberId,
      approvedByOwner: true,
      body: `${actorName} 将本节点加入小组 ${group.name}`,
      chainDepth: 0,
      idempotencyKey: `grp_attach_${node.id}_${group.id}_${Date.now()}`,
      createdAt: now,
    });
    this.store.bumpThreadVersion(node.id, now);
    if (input.triggerTriage && node.ownerMemberIds.length === 0) {
      this.assignNode({
        nodeId: node.id,
        memberIds: [],
        actorMemberId: input.actorMemberId,
        mode: "triage",
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "node.group_attached", nodeId: node.id, groupId: group.id },
    });
    return { node: this.store.getNode(node.id) ?? updated, group };
  }

  // ---- Graph ChangeSet, Edge Origins, Scheme B & Metrics (v1.2 Spec) ----

  private projectAdminSet(project: Project): Set<string> {
    const admins = new Set<string>(project.adminMemberIds ?? []);
    const wsId = project.workspaceId ?? "ws_default";
    for (const m of this.store.listMembersForWorkspace(wsId)) {
      if (isWorkspaceAdmin(m)) admins.add(m.id);
    }
    return admins;
  }

  private visibleNodesForMember(projectId: string, memberId?: string): StoredWorkNode[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const allNodes = this.store.listNodes(projectId);
    if (!memberId) return allNodes;
    const viewer = this.store.getMember(memberId);
    const activeGroups = this.store.listGroupsForProject(projectId, false);
    return allNodes.filter((n) =>
      canViewNode({ node: n, project, groups: activeGroups, ...(viewer ? { viewer } : {}) }),
    );
  }

  private addEdgeInternal(p: {
    nodeId: string;
    depNodeId: string;
    kind: GraphEdgeKind;
    originType: EdgeOriginType;
    changeSetId?: string;
    originRequestId?: string;
    actorMemberId: string;
  }): "added" | "already_exists" {
    const node = this.store.getNode(p.nodeId);
    if (!node) throw this.httpError(`Node not found: ${p.nodeId}`, 404);
    const now = new Date().toISOString();
    const list = p.kind === "blocks" ? node.dependsOn : (node.relatedTo ?? []);
    const already = list.includes(p.depNodeId);
    if (!already) {
      const nextNode: StoredWorkNode = {
        ...node,
        ...(p.kind === "blocks"
          ? { dependsOn: [...node.dependsOn, p.depNodeId] }
          : { relatedTo: [...(node.relatedTo ?? []), p.depNodeId] }),
        updatedAt: now,
      };
      this.store.upsertNode(nextNode);
    }
    // Always record edge origin if not already recorded for the exact same source
    const existingOrigins = this.store.listEdgeOrigins({
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: p.kind,
    });
    const dupOrigin = existingOrigins.some(
      (eo) =>
        eo.originType === p.originType &&
        (eo.changeSetId ?? null) === (p.changeSetId ?? null) &&
        (eo.originRequestId ?? null) === (p.originRequestId ?? null),
    );
    if (!dupOrigin) {
      this.store.insertEdgeOrigin({
        projectId: node.projectId,
        nodeId: p.nodeId,
        depNodeId: p.depNodeId,
        kind: p.kind,
        originType: p.originType,
        ...(p.changeSetId ? { changeSetId: p.changeSetId } : {}),
        ...(p.originRequestId ? { originRequestId: p.originRequestId } : {}),
        createdByMemberId: p.actorMemberId,
        createdAt: now,
      });
    }
    return already ? "already_exists" : "added";
  }

  private removeEdgeInternal(p: {
    nodeId: string;
    depNodeId: string;
    kind: GraphEdgeKind;
    actorMemberId: string;
  }): { removedOrigins: EdgeOriginRecord[] } {
    const node = this.store.getNode(p.nodeId);
    const removedOrigins = this.store.deleteEdgeOrigins({
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: p.kind,
    });
    if (!node) return { removedOrigins };
    const now = new Date().toISOString();
    if (p.kind === "blocks" && node.dependsOn.includes(p.depNodeId)) {
      this.store.upsertNode({
        ...node,
        dependsOn: node.dependsOn.filter((id) => id !== p.depNodeId),
        updatedAt: now,
      });
    } else if (p.kind === "related" && (node.relatedTo ?? []).includes(p.depNodeId)) {
      this.store.upsertNode({
        ...node,
        relatedTo: (node.relatedTo ?? []).filter((id) => id !== p.depNodeId),
        updatedAt: now,
      });
    }
    return { removedOrigins };
  }

  private dropEdgeOriginAndMaybeDowngrade(p: {
    nodeId: string;
    depNodeId: string;
    originRequestId: string;
    actorMemberId: string;
  }): "downgraded" | "kept" | "not_found" {
    const removed = this.store.deleteEdgeOrigins({
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: "blocks",
      originRequestId: p.originRequestId,
    });
    if (removed.length === 0) return "not_found";

    const remaining = this.store.listEdgeOrigins({
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: "blocks",
    });
    if (remaining.length > 0) {
      return "kept";
    }

    const node = this.store.getNode(p.nodeId);
    if (!node) return "not_found";
    const now = new Date().toISOString();
    const nextDepends = node.dependsOn.filter((id) => id !== p.depNodeId);
    const nextRelated = Array.from(new Set([...(node.relatedTo ?? []), p.depNodeId]));
    this.store.upsertNode({
      ...node,
      dependsOn: nextDepends,
      relatedTo: nextRelated,
      updatedAt: now,
    });
    this.store.insertEdgeOrigin({
      projectId: node.projectId,
      nodeId: p.nodeId,
      depNodeId: p.depNodeId,
      kind: "related",
      originType: "request_rule",
      originRequestId: p.originRequestId,
      createdByMemberId: p.actorMemberId,
      createdAt: now,
    });
    return "downgraded";
  }

  addNodeRelated(auth: AgentAuthContext, nodeId: string, relatedNodeId: string): StoredWorkNode {
    const node = this.assertCanAccessNode(auth, nodeId);
    const target = this.assertCanAccessNode(auth, relatedNodeId);
    if (target.projectId !== node.projectId) {
      throw this.httpError("关联节点必须属于同一项目", 400);
    }
    if (nodeId === relatedNodeId) {
      throw this.httpError("不能将节点关联到自身", 400);
    }
    const updated = this.store.transaction(() => {
      this.addEdgeInternal({
        nodeId,
        depNodeId: relatedNodeId,
        kind: "related",
        originType: "manual",
        actorMemberId: auth.memberId,
      });
      return this.store.getNode(nodeId)!;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "related.changed", nodeId, relatedNodeId },
    });
    return updated;
  }

  removeNodeRelated(auth: AgentAuthContext, nodeId: string, relatedNodeId: string): StoredWorkNode {
    const node = this.assertCanAccessNode(auth, nodeId);
    if (!(node.relatedTo ?? []).includes(relatedNodeId)) {
      throw this.httpError("软关联不存在", 404);
    }
    const updated = this.store.transaction(() => {
      this.removeEdgeInternal({
        nodeId,
        depNodeId: relatedNodeId,
        kind: "related",
        actorMemberId: auth.memberId,
      });
      return this.store.getNode(nodeId)!;
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "related.changed", nodeId, relatedNodeId },
    });
    return updated;
  }

  flagWrongEdge(
    auth: AgentAuthContext,
    nodeId: string,
    depNodeId: string,
    reason?: string,
  ): StoredWorkNode {
    const node = this.assertCanAccessNode(auth, nodeId);
    const dep = this.store.getNode(depNodeId);
    const project = this.store.getProject(node.projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const actor = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(actor && isProjectAdmin(project, actor));
    const isEndpointOwner =
      node.ownerMemberIds.includes(auth.memberId) ||
      Boolean(dep?.ownerMemberIds.includes(auth.memberId)) ||
      (node.pendingOwnerMemberIds ?? []).includes(auth.memberId) ||
      Boolean((dep?.pendingOwnerMemberIds ?? []).includes(auth.memberId));
    if (!isAdmin && !isEndpointOwner) {
      throw this.httpError("仅该依赖两端的负责人或管理员可以标记错边", 403);
    }

    const now = new Date().toISOString();
    const { updated, removedOrigins } = this.store.transaction(() => {
      const { removedOrigins: origins } = this.removeEdgeInternal({
        nodeId,
        depNodeId,
        kind: "blocks",
        actorMemberId: auth.memberId,
      });
      const primaryOrigin = origins[0];
      const sourceLabel = primaryOrigin?.originType ?? "manual";
      this.store.insertGraphMetricEvent({
        projectId: node.projectId,
        ...(primaryOrigin?.changeSetId ? { changeSetId: primaryOrigin.changeSetId } : {}),
        source: sourceLabel,
        event: "edge_flagged_wrong",
        opCount: 1,
        editedOpCount: 0,
        actorMemberId: auth.memberId,
        detail: {
          nodeId,
          depNodeId,
          originType: sourceLabel,
          ...(reason?.trim() ? { reason: reason.trim() } : {}),
        },
        createdAt: now,
      });
      return { updated: this.store.getNode(nodeId) ?? node, removedOrigins: origins };
    });

    const notifyIds = Array.from(
      new Set(
        removedOrigins
          .map((o) => o.createdByMemberId)
          .filter((id) => id && id !== "system" && id !== auth.memberId),
      ),
    );
    if (notifyIds.length > 0) {
      this.realtime.broadcast({
        event: "graph.edge_downgraded",
        projectId: node.projectId,
        onlyMemberIds: notifyIds,
        data: { nodeId, depNodeId, flaggedWrong: true, reason: reason?.trim() || "标记为误报依赖" },
      });
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "edge.flagged", nodeId, depNodeId },
    });
    return updated;
  }

  private promotePendingOwnerInternal(
    nodeId: string,
    memberId: string,
    via: "claim" | "assign" | "reply" | "progress" | "request_reply",
  ): void {
    const node = this.store.getNode(nodeId);
    if (!node) return;
    const pending = node.pendingOwnerMemberIds ?? [];
    if (!pending.includes(memberId)) return;
    const now = new Date().toISOString();
    const nextOwners = Array.from(new Set([...node.ownerMemberIds, memberId]));
    const nextPending = pending.filter((id) => id !== memberId);
    this.store.upsertNode({
      ...node,
      ownerMemberIds: nextOwners,
      pendingOwnerMemberIds: nextPending,
      updatedAt: now,
    });
    const createdMs = Date.parse(node.createdAt);
    const hoursToClaim = Number.isFinite(createdMs)
      ? Math.max(0, Math.round(((Date.now() - createdMs) / 3_600_000) * 100) / 100)
      : 0;
    this.store.insertGraphMetricEvent({
      projectId: node.projectId,
      ...(node.createdByChangeSetId ? { changeSetId: node.createdByChangeSetId } : {}),
      event: "pending_owner_claimed",
      opCount: 1,
      editedOpCount: 0,
      actorMemberId: memberId,
      detail: { nodeId: node.id, hoursToClaim, via },
      createdAt: now,
    });
  }

  declinePendingOwner(auth: AgentAuthContext, nodeId: string): StoredWorkNode {
    const node = this.assertCanAccessNode(auth, nodeId);
    const pending = node.pendingOwnerMemberIds ?? [];
    if (!pending.includes(auth.memberId)) {
      throw this.httpError("你不在该节点的待认领名单中", 403);
    }
    const now = new Date().toISOString();
    const nextPending = pending.filter((id) => id !== auth.memberId);
    const updated: StoredWorkNode = {
      ...node,
      pendingOwnerMemberIds: nextPending,
      updatedAt: now,
    };
    this.store.upsertNode(updated);
    this.store.insertGraphMetricEvent({
      projectId: node.projectId,
      ...(node.createdByChangeSetId ? { changeSetId: node.createdByChangeSetId } : {}),
      event: "pending_owner_declined",
      opCount: 1,
      editedOpCount: 0,
      actorMemberId: auth.memberId,
      detail: { nodeId: node.id },
      createdAt: now,
    });

    if (updated.ownerMemberIds.length === 0 && nextPending.length === 0) {
      this.createRequest({
        nodeId: node.id,
        authorMemberId: auth.memberId,
        body: `原待认领成员已谢绝认领“${node.title}”，请各 Agent 重新判断应由谁负责`,
        targetMemberIds: [],
        priority: node.priority,
        blocking: false,
        acceptanceCriteria: [],
      });
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "pending_owner.changed", nodeId: node.id },
    });
    return this.store.getNode(node.id) ?? updated;
  }

  // ---- Request Status Hub & Scheme B (v1.2 §8.6 & §8.7) ----

  private setRequestStatus(
    requestId: string,
    status: "open" | "triaging" | "assigned" | "resolved",
    assignedMemberIds: string[] | undefined,
    actorMemberId: string,
    options?: {
      originalNodeOwnerIds?: string[];
      skipBlockingGraphHook?: boolean;
    },
  ): void {
    const before = this.store.findRequestThreadItem(requestId);
    this.store.updateRequestStatus(requestId, status, assignedMemberIds);
    if (status === "assigned" && assignedMemberIds?.length && !options?.skipBlockingGraphHook) {
      this.onRequestTargetsKnown(
        requestId,
        assignedMemberIds,
        actorMemberId,
        options?.originalNodeOwnerIds,
      );
    }
    if (status === "resolved" && before?.request?.status !== "resolved") {
      this.onRequestResolved(requestId, actorMemberId);
    }
  }

  private onRequestTargetsKnown(
    requestId: string,
    targetIds: string[],
    actorMemberId: string,
    originalNodeOwnerIds?: string[],
  ): void {
    if (!this.isGraphChangeSetsEnabled()) return;
    const reqItem = this.store.findRequestThreadItem(requestId);
    if (!reqItem || !reqItem.request) return;
    const node = this.store.getNode(reqItem.nodeId);
    if (!node) return;
    const project = this.store.getProject(node.projectId);
    if (!project || project.autoGraphFromBlockingRequest === false) return;

    const baselineOwners = originalNodeOwnerIds ?? node.ownerMemberIds;
    const crossTargets = targetIds.filter((id) => !baselineOwners.includes(id));
    if (crossTargets.length === 0) return;

    const visibleNodes = this.visibleNodesForMember(node.projectId, reqItem.authorMemberId);
    const allNodes = this.store.listNodes(node.projectId);

    // Build ancestor set of the initiating node to prevent obvious cycles
    const ancestorIds = new Set<string>([node.id]);
    const walkUp = (currId: string) => {
      const curr = allNodes.find((n) => n.id === currId);
      if (!curr) return;
      for (const pid of getAllParentIds(curr)) {
        if (!ancestorIds.has(pid)) {
          ancestorIds.add(pid);
          walkUp(pid);
        }
      }
    };
    walkUp(node.id);

    // Derive status of candidate nodes to exclude already-completed ones
    const snap = this.getProjectSnapshot(node.projectId, reqItem.authorMemberId);
    const statusById = new Map(snap.nodes.map((n) => [n.id, n.derivedState.status]));

    const queryText = [
      reqItem.body,
      ...(reqItem.request.acceptanceCriteria ?? []),
    ]
      .join(" ")
      .trim();

    const candidateNodes = visibleNodes.filter(
      (cand) =>
        !ancestorIds.has(cand.id) &&
        statusById.get(cand.id) !== "completed" &&
        cand.ownerMemberIds.some((oid) => crossTargets.includes(oid)),
    );

    let bestMatch: { node: StoredWorkNode; score: number } | undefined;
    for (const cand of candidateNodes) {
      const titleScore = computeTextSimilarity(reqItem.body.split("\n")[0] ?? reqItem.body, cand.title);
      const fullScore = computeTextSimilarity(queryText, `${cand.title} ${cand.description}`.trim());
      const score = Math.max(titleScore, fullScore);
      if (!bestMatch || score > bestMatch.score) {
        bestMatch = { node: cand, score };
      }
    }

    // §8.7.3 Non-blocking cross-member request -> soft related link only (when match >= 0.65)
    if (!reqItem.request.blocking) {
      if (bestMatch && bestMatch.score >= REQUEST_MATCH_THRESHOLD) {
        this.addEdgeInternal({
          nodeId: node.id,
          depNodeId: bestMatch.node.id,
          kind: "related",
          originType: "request_rule",
          originRequestId: requestId,
          actorMemberId,
        });
        this.realtime.broadcast({
          event: "snapshot.changed",
          projectId: node.projectId,
          data: { reason: "related.changed", nodeId: node.id, relatedNodeId: bestMatch.node.id },
        });
      }
      return;
    }

    // Idempotency guard for blocking request
    if (this.store.getGraphChangeSetByOriginRequest(requestId)) {
      return;
    }

    const humanIntended = !reqItem.authorAgentId || reqItem.approvedByOwner === true;
    const ops: GraphOp[] = [];
    const perOpConfidence: number[] = [];

    const firstLine = reqItem.body.split("\n")[0]?.trim() || reqItem.body.trim();
    const cleanTitle = this.deriveCleanBlockingNodeTitle(reqItem.body);

    if (bestMatch && bestMatch.score >= REQUEST_MATCH_THRESHOLD) {
      const wouldCycle = wouldCreateDependencyCycle(allNodes, node.id, [
        ...node.dependsOn,
        bestMatch.node.id,
      ]);
      ops.push({
        op: "add_edge",
        fromRef: bestMatch.node.id,
        toRef: node.id,
        kind: wouldCycle ? "related" : "blocks",
        reason: `来自阻塞请求：${cleanTitle}`,
        quote: firstLine.slice(0, 100),
      });
      perOpConfidence.push(Math.max(0.8, bestMatch.score));
    } else {
      const primaryTarget = crossTargets[0]!;
      const targetMember = this.store.getMember(primaryTarget);
      const inferredTrack = inferTrackForMember(primaryTarget, allNodes, targetMember, project);
      const parentCandidate =
        bestMatch && bestMatch.score >= REQUEST_PARENT_MATCH_THRESHOLD
          ? bestMatch.node
          : undefined;
      const tempId = `tmp_req_${requestId.slice(-6)}`;
      ops.push({
        op: "add_node",
        tempId,
        title: cleanTitle,
        description: reqItem.body,
        track: inferredTrack,
        priority: reqItem.request.priority ?? inferPriorityFromText(reqItem.body),
        ...(parentCandidate ? { parentRef: parentCandidate.id } : {}),
        suggestedOwnerMemberIds: crossTargets,
        groupIds: [...node.groupIds],
        rationale: `承接来自 ${node.title} 的阻塞请求`,
        quote: firstLine.slice(0, 100),
      });
      perOpConfidence.push(0.95);
      ops.push({
        op: "add_edge",
        fromRef: tempId,
        toRef: node.id,
        kind: "blocks",
        reason: `等待承接节点完成：${cleanTitle}`,
        quote: firstLine.slice(0, 100),
      });
      perOpConfidence.push(0.95);
    }

    const now = new Date().toISOString();
    const changeSetId = `gcs_${randomUUID().slice(0, 8)}`;

    if (!humanIntended) {
      // Agent L3 autonomous blocking request -> NEVER auto-mutate graph; create pending ChangeSet!
      const ownerReviewers = baselineOwners.length > 0 ? baselineOwners : [reqItem.authorMemberId];
      const approvals: GraphOpApproval[] = ops.map((_, idx) => ({
        opIndex: idx,
        requiredApproverGroups: [ownerReviewers],
        satisfiedGroupIndexes: [],
      }));
      const cs: GraphChangeSet = {
        id: changeSetId,
        projectId: node.projectId,
        source: "request_rule",
        summary: `阻塞请求待确认连线：${cleanTitle}`,
        proposedByMemberId: reqItem.authorMemberId,
        ...(reqItem.authorAgentId ? { proposedByAgentId: reqItem.authorAgentId } : {}),
        originRequestId: requestId,
        ops,
        perOpConfidence,
        opStates: ops.map(() => "pending"),
        approvals,
        groundedInEventIds: [reqItem.id],
        groundedInArtifactIds: [],
        reviewerMemberIds: Array.from(new Set([...ownerReviewers, reqItem.authorMemberId])),
        validationIssues: [],
        status: "pending",
        baseGraphVersion: project.graphVersion ?? 1,
        batches: [],
        createdAt: now,
        updatedAt: now,
      };
      this.store.insertGraphChangeSet(cs);
      this.store.insertGraphMetricEvent({
        projectId: node.projectId,
        changeSetId: cs.id,
        source: "request_rule",
        event: "proposed",
        opCount: ops.length,
        editedOpCount: 0,
        actorMemberId: reqItem.authorMemberId,
        detail: { requestId, agentAutonomous: true },
        createdAt: now,
      });
      const notifyIds = Array.from(
        new Set([...cs.reviewerMemberIds, ...Array.from(this.projectAdminSet(project))]),
      );
      this.realtime.broadcast({
        event: "graph_changeset.created",
        projectId: node.projectId,
        onlyMemberIds: notifyIds,
        data: {
          changeSetId: cs.id,
          source: cs.source,
          summary: cs.summary,
          opCount: ops.length,
          proposedBy: cs.proposedByMemberId,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: node.projectId,
        data: { reason: "graph_changeset.created", changeSetId: cs.id },
      });
      return;
    }

    // humanIntended === true -> auto-apply in one transaction with full reversible GraphChangeSet audit record
    const batchId = `batch_${randomUUID().slice(0, 8)}`;
    const idMap: Record<string, string> = {};
    const undoRecord: GraphChangeSetUndoRecord = {
      createdNodeIds: [],
      addedBlocksEdges: [],
      addedRelatedEdges: [],
      removedBlocksEdges: [],
      removedRelatedEdges: [],
      addedParentLinks: [],
      removedEdgeOrigins: [],
    };

    this.store.transaction(() => {
      const addNodeOps = ops.filter(
        (o): o is Extract<GraphOp, { op: "add_node" }> => o.op === "add_node",
      );
      const layoutPositions = computeIncrementalLayout(
        allNodes.map((n) => ({ id: n.id, posX: n.posX, posY: n.posY })),
        addNodeOps.map((o) => ({ tempId: o.tempId, ...(o.parentRef ? { parentRef: o.parentRef } : {}) })),
        ops
          .filter((o): o is Extract<GraphOp, { op: "add_edge" }> => o.op === "add_edge")
          .map((o) => ({ fromRef: o.fromRef, toRef: o.toRef, kind: o.kind })),
      );

      for (const op of addNodeOps) {
        const pos = layoutPositions[op.tempId] ?? { posX: node.posX - 380, posY: node.posY };
        const created: StoredWorkNode = {
          id: `node_${randomUUID().slice(0, 8)}`,
          projectId: node.projectId,
          title: op.title,
          description: op.description ?? "",
          track: op.track,
          priority: op.priority ?? "P2",
          ...(op.parentRef ? { parentId: op.parentRef } : {}),
          linkedParentIds: [],
          promotedToCanvas: false,
          groundedInEventIds: [reqItem.id],
          dependsOn: [],
          relatedTo: [],
          ownerMemberIds: [],
          pendingOwnerMemberIds: op.suggestedOwnerMemberIds ?? [],
          originRequestId: requestId,
          createdByChangeSetId: changeSetId,
          groupIds: op.groupIds ?? [],
          groupVisibility: node.groupVisibility,
          artifactRefs: [],
          threadVersion: 1,
          posX: pos.posX,
          posY: pos.posY,
          createdAt: now,
          updatedAt: now,
        };
        this.store.upsertNode(created);
        idMap[op.tempId] = created.id;
        undoRecord.createdNodeIds.push(created.id);
      }

      for (const op of ops) {
        if (op.op !== "add_edge") continue;
        const fromId = idMap[op.fromRef] ?? op.fromRef;
        const toId = idMap[op.toRef] ?? op.toRef;
        const edgeRes = this.addEdgeInternal({
          nodeId: toId,
          depNodeId: fromId,
          kind: op.kind,
          originType: "request_rule",
          changeSetId,
          originRequestId: requestId,
          actorMemberId,
        });
        if (edgeRes === "added") {
          if (op.kind === "blocks") {
            undoRecord.addedBlocksEdges.push({ nodeId: toId, depNodeId: fromId });
          } else {
            undoRecord.addedRelatedEdges.push({ nodeId: toId, relatedNodeId: fromId });
          }
        }
      }

      const cs: GraphChangeSet = {
        id: changeSetId,
        projectId: node.projectId,
        source: "request_rule",
        summary: `阻塞请求自动建线：${cleanTitle}`,
        proposedByMemberId: reqItem.authorMemberId,
        originRequestId: requestId,
        ops,
        perOpConfidence,
        opStates: ops.map(() => "applied"),
        approvals: ops.map((_, idx) => ({
          opIndex: idx,
          requiredApproverGroups: [[reqItem.authorMemberId]],
          satisfiedGroupIndexes: [0],
        })),
        groundedInEventIds: [reqItem.id],
        groundedInArtifactIds: [],
        reviewerMemberIds: [reqItem.authorMemberId],
        validationIssues: [],
        status: "applied",
        baseGraphVersion: project.graphVersion ?? 1,
        batches: [
          {
            batchId,
            actorMemberId,
            opIndexes: ops.map((_, idx) => idx),
            editedOpIndexes: [],
            idMap,
            undoRecord,
            appliedAt: now,
          },
        ],
        createdAt: now,
        updatedAt: now,
      };
      this.store.insertGraphChangeSet(cs);
      this.store.insertGraphMetricEvent({
        projectId: node.projectId,
        changeSetId,
        source: "request_rule",
        event: "request_rule_auto_applied",
        opCount: ops.length,
        editedOpCount: 0,
        actorMemberId,
        detail: {
          requestId,
          createdNodeIds: undoRecord.createdNodeIds,
          addedBlocksEdges: undoRecord.addedBlocksEdges,
        },
        createdAt: now,
      });
    });

    this.realtime.broadcast({
      event: "graph_changeset.applied",
      projectId: node.projectId,
      data: {
        changeSetId,
        batchId,
        source: "request_rule",
        createdNodeIds: undoRecord.createdNodeIds,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: node.projectId,
      data: { reason: "request_rule.applied", changeSetId, requestId },
    });
  }

  private onRequestResolved(requestId: string, actorMemberId: string): void {
    const origins = this.store.listEdgeOrigins({ originRequestId: requestId, kind: "blocks" });
    const reqItem = this.store.findRequestThreadItem(requestId);
    const initiatingNode = reqItem ? this.store.getNode(reqItem.nodeId) : undefined;
    const projectId = origins[0]?.projectId ?? initiatingNode?.projectId;
    if (!projectId) return;

    const now = new Date().toISOString();
    const downgradedPairs: Array<{ nodeId: string; depNodeId: string }> = [];

    this.store.transaction(() => {
      for (const eo of origins) {
        const res = this.dropEdgeOriginAndMaybeDowngrade({
          nodeId: eo.nodeId,
          depNodeId: eo.depNodeId,
          originRequestId: requestId,
          actorMemberId,
        });
        if (res === "downgraded") {
          downgradedPairs.push({ nodeId: eo.nodeId, depNodeId: eo.depNodeId });
        }
      }

      // If a materialized upstream node M exists solely for this request, mark M completed.
      const projectNodes = this.store.listNodes(projectId);
      const materialized = projectNodes.find((n) => n.originRequestId === requestId);
      if (materialized) {
        const hasChildren = projectNodes.some((other) =>
          getAllParentIds(other).includes(materialized.id),
        );
        const mItems = this.store.listThreadItemsForNode(materialized.id);
        const hasOtherOpenReqs = mItems.some(
          (ti) =>
            ti.kind === "request" &&
            ti.request &&
            ti.request.status !== "resolved" &&
            ti.request.requestId !== requestId,
        );
        const hasOwnReplies = mItems.some((ti) => ti.kind === "reply");
        if (!hasChildren && !hasOtherOpenReqs && !hasOwnReplies) {
          this.store.insertThreadItem({
            id: `ti_${randomUUID().slice(0, 8)}`,
            nodeId: materialized.id,
            kind: "reply",
            visibility: "public",
            authorMemberId: actorMemberId,
            approvedByOwner: true,
            body: "随请求解决自动完成",
            chainDepth: 0,
            idempotencyKey: `auto_complete_${materialized.id}_${requestId}`,
            reply: {
              marksNodeComplete: true,
              completionPercent: 100,
              evidence: [`关联阻塞请求 ${requestId} 已解决`],
            },
            createdAt: now,
          });
          this.store.bumpThreadVersion(materialized.id, now);
        }
      }

      if (downgradedPairs.length > 0) {
        this.store.insertGraphMetricEvent({
          projectId,
          source: "request_rule",
          event: "request_rule_downgraded",
          opCount: downgradedPairs.length,
          editedOpCount: 0,
          actorMemberId,
          detail: { requestId, downgradedPairs },
          createdAt: now,
        });
      }
    });

    for (const pair of downgradedPairs) {
      const n1 = this.store.getNode(pair.nodeId);
      const n2 = this.store.getNode(pair.depNodeId);
      const notifyIds = Array.from(
        new Set([...(n1?.ownerMemberIds ?? []), ...(n2?.ownerMemberIds ?? [])]),
      );
      if (notifyIds.length > 0) {
        this.realtime.broadcast({
          event: "graph.edge_downgraded",
          projectId,
          onlyMemberIds: notifyIds,
          data: { nodeId: pair.nodeId, depNodeId: pair.depNodeId, requestId },
        });
      }
    }
    if (downgradedPairs.length > 0) {
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId,
        data: { reason: "request_rule.downgraded", requestId },
      });
    }
  }

  /**
   * v1.2 P0 reverse completion loop (§8.7.4): when a materialized node M with `originRequestId`
   * reaches completed directly (completion reply, status override, or merged PR), close the
   * originating blocking request on the downstream node so it never stays stuck open.
   */
  private onOriginRequestNodeCompleted(nodeId: string, actorMemberId: string): void {
    const node = this.store.getNode(nodeId);
    if (!node || !node.originRequestId) return;
    const originReq = this.store.findRequestThreadItem(node.originRequestId);
    if (!originReq || !originReq.request || originReq.request.status === "resolved") return;

    const now = new Date().toISOString();
    this.setRequestStatus(node.originRequestId, "resolved", undefined, actorMemberId);
    this.store.insertThreadItem({
      id: `ti_${randomUUID().slice(0, 8)}`,
      nodeId: originReq.nodeId,
      kind: "reply",
      visibility: "public",
      authorMemberId: actorMemberId,
      approvedByOwner: true,
      body: `承接节点“${node.title}”已完成，阻塞请求已自动关闭`,
      chainDepth: 0,
      idempotencyKey: `reverse_resolve_${node.id}_${node.originRequestId}`,
      reply: {
        inReplyToRequestId: node.originRequestId,
        evidence: [`上游承接节点 ${node.id} 已完成`],
      },
      createdAt: now,
    });
    this.store.bumpThreadVersion(originReq.nodeId, now);
  }

  // ---- Graph Context (MCP read-only compact digest, v1.2 §11.1) ----

  getGraphContext(
    auth: AgentAuthContext,
    input: {
      projectId: string;
      groupId?: string;
      includeCompleted?: boolean;
      focusNodeId?: string;
    },
  ): {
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
      artifacts: Array<ReturnType<RossyService["formatHandoffArtifactDigest"]>>;
      upstreamHandoffArtifacts: Array<ReturnType<RossyService["formatHandoffArtifactDigest"]>>;
    }>;
    truncated: boolean;
    guidance: string;
  } {
    this.assertCanAccessProject(auth, input.projectId);
    const snap = this.getProjectSnapshot(input.projectId, auth.memberId);
    let list = snap.nodes;
    if (input.groupId) {
      list = list.filter((n) => n.groupIds.includes(input.groupId!));
    }
    if (!input.includeCompleted) {
      list = list.filter((n) => n.derivedState.status !== "completed");
    }
    if (input.focusNodeId) {
      const twoHop = new Set<string>([input.focusNodeId]);
      for (let hop = 0; hop < 2; hop++) {
        for (const n of snap.nodes) {
          const touches =
            twoHop.has(n.id) ||
            n.dependsOn.some((d) => twoHop.has(d)) ||
            (n.relatedTo ?? []).some((r) => twoHop.has(r)) ||
            getAllParentIds(n).some((p) => twoHop.has(p));
          if (touches) {
            twoHop.add(n.id);
            for (const d of n.dependsOn) twoHop.add(d);
            for (const r of n.relatedTo ?? []) twoHop.add(r);
            for (const p of getAllParentIds(n)) twoHop.add(p);
          }
        }
      }
      list = list.filter((n) => twoHop.has(n.id));
    }

    let truncated = false;
    if (list.length > 120) {
      truncated = true;
      const relevant = list.filter(
        (n) =>
          n.ownerMemberIds.includes(auth.memberId) ||
          (n.pendingOwnerMemberIds ?? []).includes(auth.memberId),
      );
      const rest = list.filter((n) => !relevant.includes(n));
      list = [...relevant, ...rest].slice(0, 120);
    }

    const visibleIds = new Set(snap.nodes.map((n) => n.id));
    return {
      graphVersion: snap.project.graphVersion ?? 1,
      groups: snap.groups.filter((g) => !g.archivedAt).map((g) => ({ id: g.id, name: g.name })),
      members: snap.members.map((m) => ({
        id: m.id,
        displayName: m.displayName,
        roles: m.manifest.roles,
        keywords: m.manifest.keywords,
      })),
      nodes: list.map((n) => ({
        id: n.id,
        title: n.title,
        track: n.track,
        priority: n.priority,
        status: n.derivedState.status,
        ownerMemberIds: n.ownerMemberIds,
        pendingOwnerMemberIds: n.pendingOwnerMemberIds ?? [],
        groupIds: n.groupIds,
        parentId: n.parentId ?? null,
        dependsOn: n.dependsOn.filter((id) => visibleIds.has(id)),
        relatedTo: (n.relatedTo ?? []).filter((id) => visibleIds.has(id)),
        artifacts: n.artifactRefs
          .filter((a) => a.status !== "superseded")
          .map((a) =>
            this.formatHandoffArtifactDigest(a, { id: n.id, title: n.title }, auth.memberId),
          ),
        upstreamHandoffArtifacts: this.collectUpstreamHandoffArtifacts(snap, n, auth.memberId),
      })),
      truncated,
      guidance: "节点 = 可独立验收或需跨人交接的交付物；不确定是否阻塞时用 related。",
    };
  }

  // ---- GraphChangeSet Proposal / Apply / Reject / Revert (v1.2 §8.2 – §8.5) ----

  listGraphChangeSetsForViewer(
    auth: AgentAuthContext,
    projectId: string,
    options: { statuses?: GraphChangeSetStatus[]; mineOnly?: boolean; limit?: number } = {},
  ): GraphChangeSet[] {
    this.assertCanAccessProject(auth, projectId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.httpError("项目不存在", 404);
    const viewer = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(viewer && isProjectAdmin(project, viewer));
    return this.store
      .listGraphChangeSets(projectId, {
        ...(options.statuses ? { statuses: options.statuses } : {}),
        ...(options.limit ? { limit: options.limit } : {}),
      })
      .filter((cs) => {
        if (options.mineOnly) {
          return cs.proposedByMemberId === auth.memberId || cs.reviewerMemberIds.includes(auth.memberId);
        }
        if (isAdmin) return true;
        return cs.proposedByMemberId === auth.memberId || cs.reviewerMemberIds.includes(auth.memberId);
      });
  }

  getGraphChangeSetForViewer(auth: AgentAuthContext, changeSetId: string): GraphChangeSet {
    const cs = this.store.getGraphChangeSet(changeSetId);
    if (!cs) throw this.httpError("变更集不存在", 404);
    this.assertCanAccessProject(auth, cs.projectId);
    const project = this.store.getProject(cs.projectId);
    const viewer = this.store.getMember(auth.memberId);
    const isAdmin = Boolean(project && viewer && isProjectAdmin(project, viewer));
    if (
      this.shouldEnforceVisibility(auth) &&
      !isAdmin &&
      cs.proposedByMemberId !== auth.memberId &&
      !cs.reviewerMemberIds.includes(auth.memberId)
    ) {
      throw this.httpError("权限不足：无权查看该建图提案", 403);
    }
    return cs;
  }

  proposeGraphChangeSet(
    auth: AgentAuthContext,
    input: {
      projectId: string;
      source: GraphChangeSetSource;
      summary: string;
      ops: GraphOp[];
      perOpConfidence: number[];
      groundedInEventIds?: string[];
      groundedInArtifactIds?: string[];
      baseGraphVersion?: number;
      idempotencyKey?: string;
    },
  ): {
    changeSet: GraphChangeSet;
    changeSetId: string;
    status: GraphChangeSetStatus;
    reviewerMemberIds: string[];
    validationIssues: GraphOpValidationIssue[];
    approvals: GraphOpApproval[];
    hint: string;
  } {
    if (!this.isGraphChangeSetsEnabled()) {
      throw this.httpError("建图提案功能已关闭", 403);
    }
    const project = this.assertCanAccessProject(auth, input.projectId);

    // Idempotency lookup
    const cleanIdem = input.idempotencyKey?.trim() || undefined;
    if (cleanIdem) {
      const existing = this.store.getGraphChangeSetByIdempotencyKey(input.projectId, cleanIdem);
      if (existing) {
        return {
          changeSet: existing,
          changeSetId: existing.id,
          status: existing.status,
          reviewerMemberIds: existing.reviewerMemberIds,
          validationIssues: existing.validationIssues,
          approvals: existing.approvals,
          hint: "命中幂等键，返回已存在的建图提案。",
        };
      }
    }

    // Rate limit & pending cap
    const actingAgentId =
      auth.principalKind === "agent_token" ? auth.agentId : undefined;
    if (actingAgentId) {
      const agent = this.store.getAgent(actingAgentId);
      const decision = evaluateAgentAccess({
        ...(agent ? { agent } : {}),
        requiredScope: "write_graph",
        projectId: input.projectId,
      });
      if (!decision.allowed) {
        throw this.httpError(
          decision.reason,
          decision.httpStatus,
          decision.status === "denied_scope" ? "scope_missing" : undefined,
        );
      }
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      if (this.store.countRecentAgentChangeSets(actingAgentId, oneHourAgo) >= MAX_AGENT_PROPOSALS_PER_HOUR) {
        throw this.httpError(
          `该 Agent 最近 1 小时建图提案已达上限（${MAX_AGENT_PROPOSALS_PER_HOUR} 次）`,
          429,
          "agent_rate_limited",
        );
      }
    }

    if (this.store.countPendingChangeSets(input.projectId) >= MAX_PENDING_CHANGESETS_PER_PROJECT) {
      throw this.httpError(
        `项目待审建图提案已达上限（${MAX_PENDING_CHANGESETS_PER_PROJECT} 份），请先处理积压提案`,
        429,
        "project_pending_limit",
      );
    }

    // v1.2 P0 group_only isolation: verify every referenced existing node ID is accessible to caller!
    const allNodes = this.store.listNodes(input.projectId);
    const allNodeIdSet = new Set(allNodes.map((n) => n.id));
    const tempIdSet = new Set(
      (input.ops ?? [])
        .filter((o): o is Extract<GraphOp, { op: "add_node" }> => o.op === "add_node")
        .map((o) => o.tempId),
    );
    const checkExistingRef = (ref?: string) => {
      if (!ref || tempIdSet.has(ref)) return;
      if (allNodeIdSet.has(ref)) {
        this.assertCanAccessNode(auth, ref);
      } else {
        // Cross-project node check
        const other = this.store.getNode(ref);
        if (other && other.projectId !== input.projectId) {
          throw this.httpError(`引用的节点不属于当前项目：${ref}`, 400);
        }
      }
    };
    for (const op of input.ops ?? []) {
      if (op.op === "add_node") {
        checkExistingRef(op.parentRef);
        checkExistingRef(op.reuseExistingNodeId);
        if (op.groupIds?.length) {
          this.assertRefsInProject(input.projectId, { groupIds: op.groupIds });
        }
      } else if (op.op === "add_edge") {
        checkExistingRef(op.fromRef);
        checkExistingRef(op.toRef);
      } else if (op.op === "link_parent") {
        checkExistingRef(op.childRef);
        checkExistingRef(op.parentRef);
      } else if (op.op === "remove_edge") {
        checkExistingRef(op.fromNodeId);
        checkExistingRef(op.toNodeId);
      }
    }

    const visibleNodes = this.visibleNodesForMember(input.projectId, auth.memberId);
    const validated = validateGraphChangeSet({
      ops: input.ops,
      perOpConfidence: input.perOpConfidence,
      source: input.source,
      ...(actingAgentId ? { proposedByAgentId: actingAgentId } : {}),
      groundedInEventIds: input.groundedInEventIds ?? [],
      groundedInArtifactIds: input.groundedInArtifactIds ?? [],
      existingNodes: allNodes,
      visibleNodes,
    });
    if (validated.fatal) {
      const code = validated.fatal.includes("tempId") ? "invalid_temp_id" : "changeset_too_large";
      throw this.httpError(validated.fatal, 400, code);
    }

    const approvals = computeOpApprovals({
      ops: validated.ops,
      existingNodes: allNodes,
      proposedByMemberId: auth.memberId,
    });
    const reviewerMemberIds = computeReviewerMemberIds(approvals, auth.memberId);
    const opStates: GraphOpState[] = validated.ops.map((_, idx) =>
      validated.issues.some((iss) => iss.opIndex === idx && iss.severity === "error")
        ? "invalid"
        : "pending",
    );

    const now = new Date().toISOString();
    const cs: GraphChangeSet = {
      id: `gcs_${randomUUID().slice(0, 8)}`,
      projectId: input.projectId,
      source: input.source,
      summary: (input.summary || "工作流建图提案").trim().slice(0, 120),
      proposedByMemberId: auth.memberId,
      ...(actingAgentId ? { proposedByAgentId: actingAgentId } : {}),
      ...(cleanIdem ? { idempotencyKey: cleanIdem } : {}),
      ops: validated.ops,
      perOpConfidence: input.perOpConfidence,
      opStates,
      approvals,
      groundedInEventIds: input.groundedInEventIds ?? [],
      groundedInArtifactIds: input.groundedInArtifactIds ?? [],
      reviewerMemberIds,
      validationIssues: validated.issues,
      status: "pending",
      baseGraphVersion: input.baseGraphVersion ?? (project.graphVersion ?? 1),
      batches: [],
      createdAt: now,
      updatedAt: now,
    };

    this.store.insertGraphChangeSet(cs);
    this.store.insertGraphMetricEvent({
      projectId: cs.projectId,
      changeSetId: cs.id,
      source: cs.source,
      event: "proposed",
      opCount: cs.ops.length,
      editedOpCount: 0,
      actorMemberId: auth.memberId,
      detail: {
        agentId: actingAgentId ?? null,
        issueCount: cs.validationIssues.length,
      },
      createdAt: now,
    });

    const notifyIds = Array.from(
      new Set([...cs.reviewerMemberIds, ...Array.from(this.projectAdminSet(project))]),
    );
    this.realtime.broadcast({
      event: "graph_changeset.created",
      projectId: cs.projectId,
      onlyMemberIds: notifyIds,
      data: {
        changeSetId: cs.id,
        source: cs.source,
        summary: cs.summary,
        opCount: cs.ops.length,
        proposedBy: cs.proposedByMemberId,
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: cs.projectId,
      onlyMemberIds: notifyIds,
      data: { reason: "graph_changeset.created", changeSetId: cs.id },
    });

    if (!cleanIdem?.startsWith("sim_drill_")) {
      const proposerName =
        this.store.getMember(cs.proposedByMemberId)?.displayName ?? cs.proposedByMemberId;
      const linkUrl = this.buildNodeDeepLink(cs.projectId);
      void dispatchProjectChatBots(
        this.store,
        cs.projectId,
        {
          eventType: "graph_changeset.proposed",
          projectName: project.name,
          title: "收到待确认建图提案",
          headline: `${proposerName} 提交了 ${cs.ops.length} 项建图变更，等待确认落图`,
          summary: cs.summary.slice(0, 260),
          actorName: proposerName,
          ...(linkUrl ? { linkUrl } : {}),
        },
        { policy: this.webhookPolicy() },
      );
    }

    // Build concise natural-language hint for Agents
    const members = this.store.listMembers();
    const nameOf = (id: string) => members.find((m) => m.id === id)?.displayName ?? id;
    const hintParts: string[] = [];
    for (const iss of cs.validationIssues) {
      if (iss.code === "duplicate_node" && iss.suggestedExistingNodeId) {
        hintParts.push(`第 ${iss.opIndex + 1} 条建议复用 ${iss.suggestedExistingNodeId}`);
      } else if (iss.code === "downgraded_to_related") {
        hintParts.push(`第 ${iss.opIndex + 1} 条已降级为软关联`);
      } else if (iss.severity === "error") {
        hintParts.push(`第 ${iss.opIndex + 1} 条无效（${iss.message}）`);
      }
    }
    const otherReviewers = cs.reviewerMemberIds.filter((id) => id !== auth.memberId);
    if (otherReviewers.length > 0) {
      hintParts.push(`跨人依赖需 ${otherReviewers.map(nameOf).join("、")} 确认`);
    }
    hintParts.push("提案已进入待确认收件箱，请勿重复提交");

    return {
      changeSet: cs,
      changeSetId: cs.id,
      status: cs.status,
      reviewerMemberIds: cs.reviewerMemberIds,
      validationIssues: cs.validationIssues,
      approvals: cs.approvals,
      hint: `${hintParts.join("；")}。`,
    };
  }

  private collectPriorIdMap(cs: GraphChangeSet): Record<string, string> {
    const merged: Record<string, string> = {};
    for (const b of cs.batches) {
      if (b.revertedAt) continue;
      Object.assign(merged, b.idMap);
    }
    return merged;
  }

  applyGraphChangeSet(
    auth: AgentAuthContext,
    changeSetId: string,
    input: {
      acceptedOpIndexes?: number[];
      opOverrides?: Record<number, Record<string, unknown>>;
      acknowledgeNewWarnings?: boolean;
    } = {},
  ): {
    changeSet: GraphChangeSet;
    batchId: string | null;
    idMap: Record<string, string>;
    createdNodes: StoredWorkNode[];
    awaitingOps: number[];
    skippedUnauthorizedOps: number[];
  } {
    const cs = this.store.getGraphChangeSet(changeSetId);
    if (!cs) throw this.httpError("变更集不存在", 404);
    const project = this.assertCanAccessProject(auth, cs.projectId);
    if (cs.status === "rejected" || cs.status === "reverted" || cs.status === "stale") {
      throw this.httpError("变更集已关闭，无法应用", 409, "changeset_closed");
    }

    const adminIds = this.projectAdminSet(project);
    const priorIdMap = this.collectPriorIdMap(cs);
    const allNodes = this.store.listNodes(cs.projectId);
    const visibleNodes = this.visibleNodesForMember(cs.projectId, auth.memberId);

    // Step 1: Resolve target opIndexes (default scans BOTH pending AND awaiting_others!)
    const rawRequestedIndexes =
      input.acceptedOpIndexes !== undefined
        ? Array.from(new Set(input.acceptedOpIndexes))
        : cs.ops
            .map((_, idx) => idx)
            .filter((idx) => {
              const st = cs.opStates[idx];
              if (st !== "pending" && st !== "awaiting_others") return false;
              const appr = cs.approvals.find((a) => a.opIndex === idx);
              if (!appr) return true;
              return appr.requiredApproverGroups.some(
                (group, gIdx) =>
                  !appr.satisfiedGroupIndexes.includes(gIdx) &&
                  memberCanSatisfyGroup(auth.memberId, group, adminIds),
              );
            });

    if (rawRequestedIndexes.length === 0) {
      throw this.httpError("没有当前成员可确认的操作", 403, "not_an_approver");
    }

    // Step 2: Merge whitelisted opOverrides & lock partially-satisfied ops
    const nextOps = cs.ops.map((o) => ({ ...o }));
    const editedOpIndexes: number[] = [];
    const overrides = input.opOverrides ?? {};
    for (const [rawKey, rawPatch] of Object.entries(overrides)) {
      const opIdx = Number(rawKey);
      if (!Number.isInteger(opIdx) || opIdx < 0 || opIdx >= nextOps.length) {
        throw this.httpError(`无效的操作下标：${rawKey}`, 400);
      }
      const existingAppr = cs.approvals.find((a) => a.opIndex === opIdx);
      if (existingAppr && existingAppr.satisfiedGroupIndexes.length > 0) {
        throw this.httpError(
          `第 ${opIdx + 1} 条操作已有其他确认组通过，不允许再修改字段`,
          400,
          "override_locked_partial_approval",
        );
      }
      const applied = applyAllowedOpOverride(nextOps[opIdx]!, rawPatch);
      if (!applied.ok) {
        throw this.httpError(applied.error, 400, "override_not_allowed");
      }
      if (
        applied.op.op === "add_node" &&
        applied.op.reuseExistingNodeId
      ) {
        this.assertCanAccessNode(auth, applied.op.reuseExistingNodeId);
      }
      nextOps[opIdx] = applied.op;
      if (applied.edited) editedOpIndexes.push(opIdx);
    }

    // Step 3: Recompute per-op authorization on merged ops
    const nextApprovals = computeOpApprovals({
      ops: nextOps,
      existingNodes: allNodes,
      proposedByMemberId: cs.proposedByMemberId,
      priorIdMap,
      existingApprovals: cs.approvals,
    });

    const readyToApply: number[] = [];
    const awaitingOps: number[] = [];
    const skippedUnauthorizedOps: number[] = [];
    const nextOpStates = [...cs.opStates];

    for (const idx of rawRequestedIndexes) {
      if (idx < 0 || idx >= nextOps.length) continue;
      const st = nextOpStates[idx];
      if (st !== "pending" && st !== "awaiting_others") continue;

      const appr = nextApprovals[idx]!;
      const newlySatisfied: number[] = [];
      for (let gIdx = 0; gIdx < appr.requiredApproverGroups.length; gIdx++) {
        if (appr.satisfiedGroupIndexes.includes(gIdx)) continue;
        if (memberCanSatisfyGroup(auth.memberId, appr.requiredApproverGroups[gIdx]!, adminIds)) {
          newlySatisfied.push(gIdx);
        }
      }

      if (newlySatisfied.length === 0) {
        skippedUnauthorizedOps.push(idx);
        continue;
      }

      appr.satisfiedGroupIndexes = Array.from(
        new Set([...appr.satisfiedGroupIndexes, ...newlySatisfied]),
      ).sort((a, b) => a - b);

      if (appr.satisfiedGroupIndexes.length >= appr.requiredApproverGroups.length) {
        readyToApply.push(idx);
      } else {
        nextOpStates[idx] = "awaiting_others";
        awaitingOps.push(idx);
      }
    }

    if (readyToApply.length === 0 && awaitingOps.length === 0) {
      throw this.httpError("当前成员无权确认所选操作", 403, "not_an_approver", {
        skippedUnauthorizedOps,
      });
    }

    // Step 4: Re-validate readyToApply ops against live graph (with priorIdMap resolved)
    const now = new Date().toISOString();
    if (readyToApply.length > 0) {
      const subOps = readyToApply.map((idx) => resolveOpRefsWithIdMap(nextOps[idx]!, priorIdMap));
      const subConf = readyToApply.map((idx) => cs.perOpConfidence[idx] ?? 0.8);
      const recheck = validateGraphChangeSet({
        ops: subOps,
        perOpConfidence: subConf,
        source: cs.source,
        groundedInEventIds: cs.groundedInEventIds,
        groundedInArtifactIds: cs.groundedInArtifactIds,
        existingNodes: allNodes,
        visibleNodes,
        priorIdMap,
      });

      const errorOriginalIndexes = new Set<number>();
      for (const iss of recheck.issues) {
        if (iss.severity === "error") {
          const origIdx = readyToApply[iss.opIndex]!;
          errorOriginalIndexes.add(origIdx);
          nextOpStates[origIdx] = "invalid";
        }
      }
      if (errorOriginalIndexes.size > 0) {
        const allDead = nextOpStates.every(
          (s) => s === "invalid" || s === "rejected" || s === "reverted",
        );
        const updatedCs: GraphChangeSet = {
          ...cs,
          ops: nextOps,
          opStates: nextOpStates,
          approvals: nextApprovals,
          validationIssues: [
            ...cs.validationIssues.filter((i) => !errorOriginalIndexes.has(i.opIndex)),
            ...recheck.issues
              .filter((i) => i.severity === "error")
              .map((i) => ({ ...i, opIndex: readyToApply[i.opIndex]! })),
          ],
          status: allDead ? "stale" : cs.status,
          updatedAt: now,
        };
        this.store.updateGraphChangeSet(updatedCs);
        throw this.httpError("重新校验未通过：图已发生变化，部分操作已失效", 409, "changeset_stale", {
          issues: updatedCs.validationIssues,
        });
      }

      // Check for newly appeared duplicate_node warnings since proposal time (P1-5)
      if (!input.acknowledgeNewWarnings) {
        const prevDupKeys = new Set(
          cs.validationIssues
            .filter((i) => i.code === "duplicate_node")
            .map((i) => `${i.opIndex}:${i.suggestedExistingNodeId ?? ""}`),
        );
        const newDupWarnings = recheck.issues
          .filter((i) => i.code === "duplicate_node")
          .map((i) => ({ ...i, opIndex: readyToApply[i.opIndex]! }))
          .filter((i) => !prevDupKeys.has(`${i.opIndex}:${i.suggestedExistingNodeId ?? ""}`));
        if (newDupWarnings.length > 0) {
          throw this.httpError(
            "提案后项目中出现了新的相似节点，请确认复用或明确继续新建",
            409,
            "new_since_proposal",
            { newWarnings: newDupWarnings },
          );
        }
      }
    }

    // Step 5 & 6: Single-transaction atomic write
    const batchId = readyToApply.length > 0 ? `batch_${randomUUID().slice(0, 8)}` : null;
    const batchIdMap: Record<string, string> = {};
    const createdNodes: StoredWorkNode[] = [];
    const undoRecord: GraphChangeSetUndoRecord = {
      createdNodeIds: [],
      addedBlocksEdges: [],
      addedRelatedEdges: [],
      removedBlocksEdges: [],
      removedRelatedEdges: [],
      addedParentLinks: [],
      removedEdgeOrigins: [],
    };
    const actuallyAppliedIndexes: number[] = [];

    this.store.transaction(() => {
      const addNodeEntries = readyToApply
        .map((idx) => ({ idx, op: nextOps[idx]! }))
        .filter(
          (e): e is { idx: number; op: Extract<GraphOp, { op: "add_node" }> } =>
            e.op.op === "add_node",
        );

      const newNodesToPlace = addNodeEntries
        .filter((e) => !e.op.reuseExistingNodeId)
        .map((e) => ({
          tempId: e.op.tempId,
          ...(e.op.parentRef ? { parentRef: priorIdMap[e.op.parentRef] ?? e.op.parentRef } : {}),
        }));

      const batchEdgesForLayout = readyToApply
        .map((idx) => nextOps[idx]!)
        .filter((o): o is Extract<GraphOp, { op: "add_edge" }> => o.op === "add_edge")
        .map((o) => ({
          fromRef: priorIdMap[o.fromRef] ?? o.fromRef,
          toRef: priorIdMap[o.toRef] ?? o.toRef,
          kind: o.kind,
        }));

      const batchParentLinksForLayout = readyToApply
        .map((idx) => nextOps[idx]!)
        .filter((o): o is Extract<GraphOp, { op: "link_parent" }> => o.op === "link_parent")
        .map((o) => ({
          childRef: priorIdMap[o.childRef] ?? o.childRef,
          parentRef: priorIdMap[o.parentRef] ?? o.parentRef,
        }));

      const layoutPositions = computeIncrementalLayout(
        allNodes.map((n) => ({ id: n.id, posX: n.posX, posY: n.posY })),
        newNodesToPlace,
        batchEdgesForLayout,
        batchParentLinksForLayout,
      );

      // Pass 1: add_node
      for (const { idx, op } of addNodeEntries) {
        if (op.reuseExistingNodeId) {
          batchIdMap[op.tempId] = op.reuseExistingNodeId;
          nextOpStates[idx] = "applied";
          actuallyAppliedIndexes.push(idx);
          continue;
        }
        const resolvedParent = op.parentRef
          ? (batchIdMap[op.parentRef] ?? priorIdMap[op.parentRef] ?? op.parentRef)
          : undefined;
        const pos = layoutPositions[op.tempId] ?? { posX: 48, posY: 60 };
        const suggested = op.suggestedOwnerMemberIds ?? [];
        // Self becomes direct owner; others become pendingOwnerMemberIds (NEVER forced into ownerMemberIds!)
        const directOwners = suggested.filter((id) => id === auth.memberId);
        const pendingOwners = suggested.filter((id) => id !== auth.memberId);

        const created: StoredWorkNode = {
          id: `node_${randomUUID().slice(0, 8)}`,
          projectId: cs.projectId,
          title: op.title.trim(),
          description: op.description?.trim() ?? "",
          track: op.track,
          priority: op.priority ?? inferPriorityFromText(`${op.title} ${op.description ?? ""}`),
          ...(resolvedParent ? { parentId: resolvedParent } : {}),
          linkedParentIds: [],
          promotedToCanvas: false,
          groundedInEventIds: [...cs.groundedInEventIds],
          dependsOn: [],
          relatedTo: [],
          ownerMemberIds: directOwners,
          pendingOwnerMemberIds: pendingOwners,
          createdByChangeSetId: cs.id,
          groupIds: Array.from(new Set(op.groupIds ?? [])),
          groupVisibility: "project",
          artifactRefs: [],
          threadVersion: 1,
          posX: pos.posX,
          posY: pos.posY,
          createdAt: now,
          updatedAt: now,
        };
        this.store.upsertNode(created);
        batchIdMap[op.tempId] = created.id;
        undoRecord.createdNodeIds.push(created.id);
        createdNodes.push(created);
        nextOpStates[idx] = "applied";
        actuallyAppliedIndexes.push(idx);

        // Only when BOTH owners and pendingOwners are empty, trigger silent triage
        if (directOwners.length === 0 && pendingOwners.length === 0) {
          this.createRequest({
            nodeId: created.id,
            authorMemberId: auth.memberId,
            body: created.description || created.title,
            targetMemberIds: [],
            priority: created.priority,
            blocking: false,
            acceptanceCriteria: [],
            autoScheduleTriage: false,
          });
        }
      }

      const fullIdMap = { ...priorIdMap, ...batchIdMap };
      const resolveRef = (ref: string) => fullIdMap[ref] ?? ref;

      // Pass 2: link_parent, add_edge, remove_edge
      for (const idx of readyToApply) {
        const op = nextOps[idx]!;
        if (op.op === "add_node") continue;

        if (op.op === "link_parent") {
          const childId = resolveRef(op.childRef);
          const parentId = resolveRef(op.parentRef);
          const child = this.store.getNode(childId);
          const parent = this.store.getNode(parentId);
          if (!child || !parent) {
            nextOpStates[idx] = "invalid";
            continue;
          }
          const wasPrimary = !child.parentId;
          if (wasPrimary) {
            this.store.upsertNode({ ...child, parentId, updatedAt: now });
          } else if (!child.linkedParentIds.includes(parentId) && child.parentId !== parentId) {
            this.store.upsertNode({
              ...child,
              linkedParentIds: [...child.linkedParentIds, parentId],
              updatedAt: now,
            });
          }
          undoRecord.addedParentLinks.push({ childId, parentId, wasPrimary });
          nextOpStates[idx] = "applied";
          actuallyAppliedIndexes.push(idx);
          continue;
        }

        if (op.op === "add_edge") {
          const fromId = resolveRef(op.fromRef);
          const toId = resolveRef(op.toRef);
          if (!this.store.getNode(fromId) || !this.store.getNode(toId)) {
            nextOpStates[idx] = "invalid";
            continue;
          }
          const res = this.addEdgeInternal({
            nodeId: toId,
            depNodeId: fromId,
            kind: op.kind,
            originType: "changeset",
            changeSetId: cs.id,
            actorMemberId: auth.memberId,
          });
          if (res === "added") {
            if (op.kind === "blocks") {
              undoRecord.addedBlocksEdges.push({ nodeId: toId, depNodeId: fromId });
            } else {
              undoRecord.addedRelatedEdges.push({ nodeId: toId, relatedNodeId: fromId });
            }
          }
          nextOpStates[idx] = "applied";
          actuallyAppliedIndexes.push(idx);
          continue;
        }

        if (op.op === "remove_edge") {
          const fromId = resolveRef(op.fromNodeId);
          const toId = resolveRef(op.toNodeId);
          const { removedOrigins } = this.removeEdgeInternal({
            nodeId: toId,
            depNodeId: fromId,
            kind: op.kind,
            actorMemberId: auth.memberId,
          });
          if (op.kind === "blocks") {
            undoRecord.removedBlocksEdges.push({ nodeId: toId, depNodeId: fromId });
          } else {
            undoRecord.removedRelatedEdges.push({ nodeId: toId, relatedNodeId: fromId });
          }
          undoRecord.removedEdgeOrigins.push(...removedOrigins);
          nextOpStates[idx] = "applied";
          actuallyAppliedIndexes.push(idx);
        }
      }

      // Pass 3: Persist batch & compute next ChangeSet status
      const nextBatches = [...cs.batches];
      if (batchId && actuallyAppliedIndexes.length > 0) {
        nextBatches.push({
          batchId,
          actorMemberId: auth.memberId,
          opIndexes: actuallyAppliedIndexes,
          editedOpIndexes: editedOpIndexes.filter((i) => actuallyAppliedIndexes.includes(i)),
          idMap: batchIdMap,
          undoRecord,
          appliedAt: now,
        });
      }

      const hasPendingOrAwaiting = nextOpStates.some(
        (s) => s === "pending" || s === "awaiting_others",
      );
      const hasAnyApplied = nextOpStates.some((s) => s === "applied");
      const nextStatus: GraphChangeSetStatus = !hasPendingOrAwaiting
        ? hasAnyApplied
          ? "applied"
          : "rejected"
        : hasAnyApplied || awaitingOps.length > 0
          ? "partially_applied"
          : "pending";

      const nextReviewers = computeReviewerMemberIds(
        nextApprovals.filter((_, idx) => {
          const st = nextOpStates[idx];
          return st === "pending" || st === "awaiting_others";
        }),
        cs.proposedByMemberId,
      );

      const updatedCs: GraphChangeSet = {
        ...cs,
        ops: nextOps,
        opStates: nextOpStates,
        approvals: nextApprovals,
        reviewerMemberIds: nextReviewers,
        status: nextStatus,
        batches: nextBatches,
        updatedAt: now,
      };
      this.store.updateGraphChangeSet(updatedCs);

      if (actuallyAppliedIndexes.length > 0) {
        this.store.insertGraphMetricEvent({
          projectId: cs.projectId,
          changeSetId: cs.id,
          source: cs.source,
          event: nextStatus === "applied" ? "applied" : "partially_applied",
          opCount: actuallyAppliedIndexes.length,
          editedOpCount: editedOpIndexes.filter((i) => actuallyAppliedIndexes.includes(i)).length,
          actorMemberId: auth.memberId,
          detail: { batchId, createdNodeIds: undoRecord.createdNodeIds },
          createdAt: now,
        });
      }
    });

    const finalCs = this.store.getGraphChangeSet(cs.id)!;

    if (batchId && actuallyAppliedIndexes.length > 0) {
      this.realtime.broadcast({
        event: "graph_changeset.applied",
        projectId: cs.projectId,
        data: {
          changeSetId: cs.id,
          batchId,
          createdNodeIds: undoRecord.createdNodeIds,
        },
      });
      this.realtime.broadcast({
        event: "snapshot.changed",
        projectId: cs.projectId,
        data: { reason: "graph_changeset.applied", changeSetId: cs.id, batchId },
      });
    }

    if (awaitingOps.length > 0) {
      const awaitingMembers = new Set<string>();
      for (const idx of awaitingOps) {
        const appr = finalCs.approvals[idx];
        if (!appr) continue;
        appr.requiredApproverGroups.forEach((group, gIdx) => {
          if (!appr.satisfiedGroupIndexes.includes(gIdx)) {
            for (const m of group) awaitingMembers.add(m);
          }
        });
      }
      if (awaitingMembers.size > 0) {
        this.realtime.broadcast({
          event: "graph_changeset.awaiting_you",
          projectId: cs.projectId,
          onlyMemberIds: Array.from(awaitingMembers),
          data: { changeSetId: cs.id, opIndexes: awaitingOps },
        });
      }
    }

    return {
      changeSet: finalCs,
      batchId: actuallyAppliedIndexes.length > 0 ? batchId : null,
      idMap: batchIdMap,
      createdNodes,
      awaitingOps,
      skippedUnauthorizedOps,
    };
  }

  rejectGraphChangeSet(
    auth: AgentAuthContext,
    changeSetId: string,
    input: { opIndexes?: number[]; reason?: string } = {},
  ): GraphChangeSet {
    const cs = this.store.getGraphChangeSet(changeSetId);
    if (!cs) throw this.httpError("变更集不存在", 404);
    const project = this.assertCanAccessProject(auth, cs.projectId);
    if (cs.status === "rejected" || cs.status === "reverted" || cs.status === "stale") {
      throw this.httpError("变更集已关闭", 409, "changeset_closed");
    }

    const adminIds = this.projectAdminSet(project);
    const isAdmin = adminIds.has(auth.memberId);
    const targetIndexes =
      input.opIndexes !== undefined
        ? Array.from(new Set(input.opIndexes))
        : cs.ops
            .map((_, idx) => idx)
            .filter((idx) => cs.opStates[idx] === "pending" || cs.opStates[idx] === "awaiting_others");

    const nextOpStates = [...cs.opStates];
    const rejectedTempIds = new Set<string>();
    const rejectedNow: number[] = [];

    for (const idx of targetIndexes) {
      if (idx < 0 || idx >= cs.ops.length) continue;
      const st = nextOpStates[idx];
      if (st !== "pending" && st !== "awaiting_others") continue;
      const appr = cs.approvals[idx];
      const canReject =
        isAdmin ||
        cs.proposedByMemberId === auth.memberId ||
        Boolean(
          appr?.requiredApproverGroups.some((g) => memberCanSatisfyGroup(auth.memberId, g, adminIds)),
        );
      if (!canReject) {
        throw this.httpError(`无权拒绝第 ${idx + 1} 条操作`, 403, "not_an_approver");
      }
      nextOpStates[idx] = "rejected";
      rejectedNow.push(idx);
      const op = cs.ops[idx]!;
      if (op.op === "add_node") rejectedTempIds.add(op.tempId);
    }

    // Cascade rejection to ops referencing rejected tempIds
    if (rejectedTempIds.size > 0) {
      for (let i = 0; i < cs.ops.length; i++) {
        if (nextOpStates[i] !== "pending" && nextOpStates[i] !== "awaiting_others") continue;
        const op = cs.ops[i]!;
        const refsRejected =
          (op.op === "add_edge" &&
            (rejectedTempIds.has(op.fromRef) || rejectedTempIds.has(op.toRef))) ||
          (op.op === "link_parent" &&
            (rejectedTempIds.has(op.childRef) || rejectedTempIds.has(op.parentRef))) ||
          (op.op === "add_node" && Boolean(op.parentRef && rejectedTempIds.has(op.parentRef)));
        if (refsRejected) {
          nextOpStates[i] = "rejected";
          rejectedNow.push(i);
        }
      }
    }

    const now = new Date().toISOString();
    const hasPending = nextOpStates.some((s) => s === "pending" || s === "awaiting_others");
    const hasApplied = nextOpStates.some((s) => s === "applied");
    const nextStatus: GraphChangeSetStatus = hasPending
      ? hasApplied
        ? "partially_applied"
        : "pending"
      : hasApplied
        ? "applied"
        : "rejected";

    const updated: GraphChangeSet = {
      ...cs,
      opStates: nextOpStates,
      status: nextStatus,
      updatedAt: now,
    };
    this.store.updateGraphChangeSet(updated);
    this.store.insertGraphMetricEvent({
      projectId: cs.projectId,
      changeSetId: cs.id,
      source: cs.source,
      event: "rejected",
      opCount: rejectedNow.length,
      editedOpCount: 0,
      actorMemberId: auth.memberId,
      detail: { opIndexes: rejectedNow, ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}) },
      createdAt: now,
    });

    this.realtime.broadcast({
      event: "graph_changeset.rejected",
      projectId: cs.projectId,
      onlyMemberIds: [cs.proposedByMemberId],
      data: {
        changeSetId: cs.id,
        opIndexes: rejectedNow,
        ...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
      },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: cs.projectId,
      onlyMemberIds: Array.from(new Set([...cs.reviewerMemberIds, ...Array.from(adminIds)])),
      data: { reason: "graph_changeset.rejected", changeSetId: cs.id },
    });
    return updated;
  }

  revertGraphChangeSet(
    auth: AgentAuthContext,
    changeSetId: string,
    input: { batchId?: string; mode?: "full" | "partial" } = {},
  ): {
    changeSet: GraphChangeSet;
    revertedOpIndexes: number[];
    conflicts?: Array<{ nodeId: string; title: string; reason: string }>;
  } {
    const cs = this.store.getGraphChangeSet(changeSetId);
    if (!cs) throw this.httpError("变更集不存在", 404);
    const project = this.assertCanAccessProject(auth, cs.projectId);
    const adminIds = this.projectAdminSet(project);

    const activeBatches = cs.batches.filter((b) => !b.revertedAt);
    if (activeBatches.length === 0) {
      throw this.httpError("没有可撤销的已应用批次", 409, "changeset_closed");
    }

    const targetBatch = input.batchId
      ? activeBatches.find((b) => b.batchId === input.batchId)
      : activeBatches[activeBatches.length - 1];
    if (!targetBatch) {
      throw this.httpError("指定的批次不存在或已撤销", 404);
    }

    const canRevert =
      adminIds.has(auth.memberId) ||
      targetBatch.actorMemberId === auth.memberId ||
      cs.reviewerMemberIds.includes(auth.memberId);
    if (!canRevert) {
      throw this.httpError("权限不足：仅确认人、审核人或管理员可撤销该批次", 403, "not_an_approver");
    }

    // Must revert batches in reverse chronological order
    const latestActive = activeBatches[activeBatches.length - 1]!;
    if (targetBatch.batchId !== latestActive.batchId) {
      throw this.httpError(
        "同一变更集存在更晚的未撤销批次，请按时间倒序先撤销最新批次",
        409,
        "revert_order",
        { latestBatchId: latestActive.batchId },
      );
    }

    const nowMs = Date.now();
    const appliedMs = Date.parse(targetBatch.appliedAt);
    const withinWindow = Number.isFinite(appliedMs) && nowMs - appliedMs <= UNDO_WINDOW_MS;
    const mode = input.mode ?? "full";

    const createdSet = new Set(targetBatch.undoRecord.createdNodeIds);
    const conflicts: Array<{ nodeId: string; title: string; reason: string }> = [];
    const blockedNodeIds = new Set<string>();

    if (!withinWindow && createdSet.size > 0) {
      const allNodes = this.store.listNodes(cs.projectId);
      for (const createdId of createdSet) {
        const createdNode = allNodes.find((n) => n.id === createdId);
        const title = createdNode?.title ?? createdId;
        // 1. Referenced externally by nodes outside this batch
        const externalRefs = allNodes.filter(
          (other) =>
            !createdSet.has(other.id) &&
            (other.dependsOn.includes(createdId) ||
              (other.relatedTo ?? []).includes(createdId) ||
              other.parentId === createdId ||
              other.linkedParentIds.includes(createdId)),
        );
        if (externalRefs.length > 0) {
          blockedNodeIds.add(createdId);
          conflicts.push({
            nodeId: createdId,
            title,
            reason: `已被外部节点 ${externalRefs.map((n) => n.title).join("、")} 引用`,
          });
          continue;
        }
        // 2. Referenced by a later non-reverted batch of ANY changeset
        const laterCs = this.store
          .listGraphChangeSets(cs.projectId, { limit: 100 })
          .filter((other) => other.id !== cs.id)
          .some((other) =>
            other.batches.some(
              (b) =>
                !b.revertedAt &&
                b.appliedAt > targetBatch.appliedAt &&
                (b.undoRecord.addedBlocksEdges.some(
                  (e) => e.nodeId === createdId || e.depNodeId === createdId,
                ) ||
                  b.undoRecord.addedRelatedEdges.some(
                    (e) => e.nodeId === createdId || e.relatedNodeId === createdId,
                  ) ||
                  b.undoRecord.addedParentLinks.some(
                    (l) => l.childId === createdId || l.parentId === createdId,
                  )),
            ),
          );
        if (laterCs) {
          blockedNodeIds.add(createdId);
          conflicts.push({
            nodeId: createdId,
            title,
            reason: "已被更晚的变更集批次引用",
          });
        }
      }

      if (conflicts.length > 0 && mode !== "partial") {
        throw this.httpError(
          "撤销的内容已被后续节点或变更集引用，无法整批撤销",
          409,
          "revert_has_dependents",
          { conflicts },
        );
      }
    }

    const now = new Date().toISOString();
    const revertedTempIds = new Set<string>();
    for (const [tid, nid] of Object.entries(targetBatch.idMap)) {
      if (!blockedNodeIds.has(nid)) {
        revertedTempIds.add(tid);
      }
    }

    this.store.transaction(() => {
      const undo = targetBatch.undoRecord;

      // 1. Restore removed edges & origins
      for (const e of undo.removedBlocksEdges) {
        const node = this.store.getNode(e.nodeId);
        if (node && !node.dependsOn.includes(e.depNodeId) && this.store.getNode(e.depNodeId)) {
          this.store.upsertNode({
            ...node,
            dependsOn: [...node.dependsOn, e.depNodeId],
            updatedAt: now,
          });
        }
      }
      for (const e of undo.removedRelatedEdges) {
        const node = this.store.getNode(e.nodeId);
        if (node && !(node.relatedTo ?? []).includes(e.relatedNodeId) && this.store.getNode(e.relatedNodeId)) {
          this.store.upsertNode({
            ...node,
            relatedTo: [...(node.relatedTo ?? []), e.relatedNodeId],
            updatedAt: now,
          });
        }
      }
      for (const eo of undo.removedEdgeOrigins) {
        this.store.insertEdgeOrigin(eo);
      }

      // 2. Remove added edges & origins
      for (const e of undo.addedBlocksEdges) {
        if (blockedNodeIds.has(e.nodeId) || blockedNodeIds.has(e.depNodeId)) continue;
        this.removeEdgeInternal({
          nodeId: e.nodeId,
          depNodeId: e.depNodeId,
          kind: "blocks",
          actorMemberId: auth.memberId,
        });
      }
      for (const e of undo.addedRelatedEdges) {
        if (blockedNodeIds.has(e.nodeId) || blockedNodeIds.has(e.relatedNodeId)) continue;
        this.removeEdgeInternal({
          nodeId: e.nodeId,
          depNodeId: e.relatedNodeId,
          kind: "related",
          actorMemberId: auth.memberId,
        });
      }

      // 3. Remove added parent links
      for (const pl of undo.addedParentLinks) {
        if (blockedNodeIds.has(pl.childId)) continue;
        const child = this.store.getNode(pl.childId);
        if (!child) continue;
        if (pl.wasPrimary && child.parentId === pl.parentId) {
          const next: StoredWorkNode = { ...child, updatedAt: now };
          delete next.parentId;
          this.store.upsertNode(next);
        } else if (child.linkedParentIds.includes(pl.parentId)) {
          this.store.upsertNode({
            ...child,
            linkedParentIds: child.linkedParentIds.filter((id) => id !== pl.parentId),
            updatedAt: now,
          });
        }
      }

      // 4. Soft-delete unblocked created nodes
      for (const nid of undo.createdNodeIds) {
        if (blockedNodeIds.has(nid)) continue;
        const existing = this.store.getNode(nid);
        if (!existing) continue;
        this.store.markNodeDeleted(nid, now, {
          downstreamDepNodeIds: [],
          downstreamRelatedNodeIds: [],
          detachedPrimaryChildIds: [],
          detachedLinkedChildIds: [],
          deletedByMemberId: auth.memberId,
        });
      }

      // 5. Update batch & opStates, AND cascade-invalidate pending/awaiting ops referencing reverted tempIds (v1.2 P0)
      const nextOpStates = [...cs.opStates];
      for (const opIdx of targetBatch.opIndexes) {
        const op = cs.ops[opIdx];
        if (op?.op === "add_node" && blockedNodeIds.has(targetBatch.idMap[op.tempId] ?? "")) {
          continue;
        }
        nextOpStates[opIdx] = "reverted";
      }
      if (revertedTempIds.size > 0) {
        for (let i = 0; i < cs.ops.length; i++) {
          if (nextOpStates[i] !== "pending" && nextOpStates[i] !== "awaiting_others") continue;
          const op = cs.ops[i]!;
          const refsReverted =
            (op.op === "add_edge" &&
              (revertedTempIds.has(op.fromRef) || revertedTempIds.has(op.toRef))) ||
            (op.op === "link_parent" &&
              (revertedTempIds.has(op.childRef) || revertedTempIds.has(op.parentRef))) ||
            (op.op === "add_node" && Boolean(op.parentRef && revertedTempIds.has(op.parentRef)));
          if (refsReverted) {
            nextOpStates[i] = "invalid";
          }
        }
      }

      const nextBatches = cs.batches.map((b) =>
        b.batchId === targetBatch.batchId
          ? { ...b, revertedAt: now, revertedByMemberId: auth.memberId }
          : b,
      );
      const anyActiveBatch = nextBatches.some((b) => !b.revertedAt);
      const anyPending = nextOpStates.some((s) => s === "pending" || s === "awaiting_others");
      const nextStatus: GraphChangeSetStatus = anyActiveBatch
        ? anyPending
          ? "partially_applied"
          : "applied"
        : anyPending
          ? "pending"
          : "reverted";

      this.store.updateGraphChangeSet({
        ...cs,
        opStates: nextOpStates,
        batches: nextBatches,
        status: nextStatus,
        updatedAt: now,
      });

      this.store.insertGraphMetricEvent({
        projectId: cs.projectId,
        changeSetId: cs.id,
        source: cs.source,
        event: "reverted",
        opCount: targetBatch.opIndexes.length,
        editedOpCount: 0,
        actorMemberId: auth.memberId,
        detail: { batchId: targetBatch.batchId, withinWindow, mode, conflictCount: conflicts.length },
        createdAt: now,
      });
    });

    const finalCs = this.store.getGraphChangeSet(cs.id)!;
    this.realtime.broadcast({
      event: "graph_changeset.reverted",
      projectId: cs.projectId,
      data: { changeSetId: cs.id, batchId: targetBatch.batchId },
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId: cs.projectId,
      data: { reason: "graph_changeset.reverted", changeSetId: cs.id, batchId: targetBatch.batchId },
    });

    return {
      changeSet: finalCs,
      revertedOpIndexes: targetBatch.opIndexes,
      ...(conflicts.length > 0 ? { conflicts } : {}),
    };
  }

  // ---- Graph Metrics Aggregation (v1.2 §14) ----

  getGraphMetrics(auth: AgentAuthContext, projectId: string, days = 28): GraphMetricsSummary {
    const project = this.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!actor || !isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可查看建图效果统计", 403);
    }

    const safeDays = Math.max(1, Math.min(365, Math.round(days)));
    const sinceIso = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString();
    const events = this.store.listGraphMetricEvents(projectId, sinceIso);

    const bySource: GraphMetricsSummary["bySource"] = {};
    const ensureBucket = (src: string) => {
      if (!bySource[src]) {
        bySource[src] = {
          proposedOps: 0,
          appliedOps: 0,
          appliedUnedited: 0,
          rejectedOps: 0,
          revertedOps: 0,
          autoApplied: 0,
          downgraded: 0,
          flaggedWrong: 0,
        };
      }
      return bySource[src]!;
    };

    const claimHours: number[] = [];
    let pendingClaimed = 0;
    let pendingDeclined = 0;
    const recentFlaggedWrong: GraphMetricsSummary["recentFlaggedWrong"] = [];

    for (const ev of events) {
      const src = ev.source ?? "unknown";
      if (ev.event === "proposed") {
        ensureBucket(src).proposedOps += ev.opCount;
      } else if (ev.event === "applied" || ev.event === "partially_applied") {
        const b = ensureBucket(src);
        b.appliedOps += ev.opCount;
        b.appliedUnedited += Math.max(0, ev.opCount - ev.editedOpCount);
      } else if (ev.event === "rejected") {
        ensureBucket(src).rejectedOps += ev.opCount;
      } else if (ev.event === "reverted") {
        ensureBucket(src).revertedOps += ev.opCount;
      } else if (ev.event === "request_rule_auto_applied") {
        const b = ensureBucket("request_rule");
        b.autoApplied = (b.autoApplied ?? 0) + 1;
        b.appliedOps += ev.opCount;
        b.appliedUnedited += ev.opCount;
      } else if (ev.event === "request_rule_downgraded") {
        const b = ensureBucket("request_rule");
        b.downgraded = (b.downgraded ?? 0) + ev.opCount;
      } else if (ev.event === "edge_flagged_wrong") {
        const b = ensureBucket(src);
        b.flaggedWrong = (b.flaggedWrong ?? 0) + 1;
        if (recentFlaggedWrong.length < 20) {
          recentFlaggedWrong.push({
            id: ev.id,
            ...(typeof ev.detail.nodeId === "string" ? { nodeId: ev.detail.nodeId } : {}),
            ...(typeof ev.detail.depNodeId === "string" ? { depNodeId: ev.detail.depNodeId } : {}),
            ...(typeof ev.detail.originType === "string" ? { originType: ev.detail.originType } : {}),
            ...(typeof ev.detail.reason === "string" ? { reason: ev.detail.reason } : {}),
            ...(ev.actorMemberId ? { actorMemberId: ev.actorMemberId } : {}),
            createdAt: ev.createdAt,
          });
        }
      } else if (ev.event === "pending_owner_claimed") {
        pendingClaimed += 1;
        if (typeof ev.detail.hoursToClaim === "number" && Number.isFinite(ev.detail.hoursToClaim)) {
          claimHours.push(ev.detail.hoursToClaim);
        }
      } else if (ev.event === "pending_owner_declined") {
        pendingDeclined += 1;
      }
    }

    const allNodes = this.store.listNodes(projectId);
    const recentNodes = allNodes.filter((n) => n.createdAt >= sinceIso);
    const autoNodes = recentNodes.filter((n) => Boolean(n.createdByChangeSetId));
    const autoShareOfNewNodes =
      recentNodes.length > 0 ? Math.round((autoNodes.length / recentNodes.length) * 100) / 100 : 0;
    const weeks = Math.max(1, safeDays / 7);
    const autoCreatedNodesPerWeek = Math.round((autoNodes.length / weeks) * 10) / 10;

    const recentOrigins = this.store
      .listEdgeOrigins({ projectId })
      .filter((eo) => eo.createdAt >= sinceIso);
    const autoOrigins = recentOrigins.filter(
      (eo) => eo.originType === "changeset" || eo.originType === "request_rule",
    );
    const autoShareOfNewEdges =
      recentOrigins.length > 0
        ? Math.round((autoOrigins.length / recentOrigins.length) * 100) / 100
        : 0;

    const nodeById = new Map(allNodes.map((n) => [n.id, n]));
    let crossBlocks = 0;
    let crossRelated = 0;
    for (const n of allNodes) {
      for (const depId of n.dependsOn) {
        const dep = nodeById.get(depId);
        if (dep && dep.track !== n.track) crossBlocks++;
      }
      for (const relId of n.relatedTo ?? []) {
        const rel = nodeById.get(relId);
        if (rel && rel.track !== n.track) crossRelated++;
      }
    }

    claimHours.sort((a, b) => a - b);
    const medianHoursToClaim =
      claimHours.length > 0
        ? claimHours[Math.floor(claimHours.length / 2)]!
        : null;

    return {
      days: safeDays,
      bySource,
      autoShareOfNewNodes,
      autoShareOfNewEdges,
      autoCreatedNodesPerWeek,
      crossTrackEdges: { blocks: crossBlocks, related: crossRelated },
      pendingOwner: {
        claimed: pendingClaimed,
        declined: pendingDeclined,
        medianHoursToClaim,
      },
      recentFlaggedWrong,
    };
  }

  // ---- Project Chat Bot Channels (Feishu / DingTalk / WeCom / Slack) ----

  private normalizeChatBotEvents(raw?: unknown): ChatBotEventType[] {
    const allowed: ChatBotEventType[] = [
      "request.created",
      "artifact.handoff_delivered",
      "graph_changeset.proposed",
    ];
    if (!Array.isArray(raw)) return allowed;
    const filtered = Array.from(
      new Set(raw.map(String).filter((e): e is ChatBotEventType => allowed.includes(e as ChatBotEventType))),
    );
    return filtered.length > 0 ? filtered : allowed;
  }

  createProjectChatBot(
    auth: AgentAuthContext,
    projectId: string,
    input: {
      platform: ChatBotPlatform;
      name: string;
      webhookUrl: string;
      secret?: string;
      events?: ChatBotEventType[];
      enabled?: boolean;
    },
  ): ProjectChatBotChannel {
    const project = this.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可配置群机器人通知", 403);
    }
    const validPlatforms: ChatBotPlatform[] = ["feishu", "dingtalk", "wecom", "slack"];
    if (!validPlatforms.includes(input.platform)) {
      throw this.httpError("不支持的群机器人平台，仅支持 feishu / dingtalk / wecom / slack", 400);
    }
    const cleanName = input.name.trim();
    if (!cleanName) throw this.httpError("请填写群机器人名称", 400);
    const cleanUrl = input.webhookUrl.trim();
    const urlErr = validateWebhookUrl(cleanUrl, this.webhookPolicy());
    if (urlErr) throw this.httpError(urlErr, 400);

    const now = new Date().toISOString();
    const bot: StoredProjectChatBot = {
      id: `bot_${randomUUID().slice(0, 10)}`,
      projectId,
      platform: input.platform,
      name: cleanName.slice(0, 80),
      webhookUrl: cleanUrl,
      ...(input.secret?.trim() ? { secret: input.secret.trim() } : {}),
      events: this.normalizeChatBotEvents(input.events),
      enabled: input.enabled ?? true,
      createdByMemberId: auth.memberId,
      createdAt: now,
      updatedAt: now,
    };
    this.store.upsertProjectChatBot(bot);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "chat_bot.created", botId: bot.id },
    });
    return this.sanitizeChatBotChannel(bot, true);
  }

  updateProjectChatBot(
    auth: AgentAuthContext,
    projectId: string,
    botId: string,
    input: {
      platform?: ChatBotPlatform;
      name?: string;
      webhookUrl?: string;
      secret?: string;
      clearSecret?: boolean;
      events?: ChatBotEventType[];
      enabled?: boolean;
    },
  ): ProjectChatBotChannel {
    const project = this.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可修改群机器人通知", 403);
    }
    const existing = this.store.getProjectChatBot(botId);
    if (!existing || existing.projectId !== projectId) {
      throw this.httpError("群机器人配置不存在", 404);
    }
    let nextUrl = existing.webhookUrl;
    if (typeof input.webhookUrl === "string" && input.webhookUrl.trim()) {
      const cleanUrl = input.webhookUrl.trim();
      const urlErr = validateWebhookUrl(cleanUrl, this.webhookPolicy());
      if (urlErr) throw this.httpError(urlErr, 400);
      nextUrl = cleanUrl;
    }
    const validPlatforms: ChatBotPlatform[] = ["feishu", "dingtalk", "wecom", "slack"];
    const nextPlatform =
      input.platform && validPlatforms.includes(input.platform) ? input.platform : existing.platform;
    const nextSecret = input.clearSecret
      ? undefined
      : typeof input.secret === "string" && input.secret.trim()
        ? input.secret.trim()
        : existing.secret;

    const updated: StoredProjectChatBot = {
      ...existing,
      platform: nextPlatform,
      name: typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 80) : existing.name,
      webhookUrl: nextUrl,
      ...(nextSecret ? { secret: nextSecret } : {}),
      events: input.events ? this.normalizeChatBotEvents(input.events) : existing.events,
      enabled: typeof input.enabled === "boolean" ? input.enabled : existing.enabled,
      updatedAt: new Date().toISOString(),
    };
    if (!nextSecret) delete updated.secret;
    this.store.upsertProjectChatBot(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "chat_bot.updated", botId },
    });
    return this.sanitizeChatBotChannel(updated, true);
  }

  deleteProjectChatBot(auth: AgentAuthContext, projectId: string, botId: string): { ok: true } {
    const project = this.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可删除群机器人通知", 403);
    }
    const existing = this.store.getProjectChatBot(botId);
    if (!existing || existing.projectId !== projectId) {
      throw this.httpError("群机器人配置不存在", 404);
    }
    this.store.deleteProjectChatBot(botId);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "chat_bot.deleted", botId },
    });
    return { ok: true };
  }

  async testProjectChatBot(
    auth: AgentAuthContext,
    projectId: string,
    botId: string,
    baseUrlOverride?: string,
  ): Promise<ChatBotSendResult> {
    const project = this.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.httpError("仅项目管理员或工作空间管理员可测试群机器人通知", 403);
    }
    const bot = this.store.getProjectChatBot(botId);
    if (!bot || bot.projectId !== projectId) {
      throw this.httpError("群机器人配置不存在", 404);
    }
    const linkUrl = this.buildNodeDeepLink(projectId, undefined, baseUrlOverride);
    const result = await sendChatBotNotification(
      bot,
      {
        eventType: "test",
        projectName: project.name,
        title: "群机器人联通测试成功",
        headline: `${actor?.displayName ?? auth.memberId} 验证了 Rossy 实时通知通道`,
        summary: "后续当项目出现新的协作请求、AI 交接文档或待确认建图提案时，消息会自动推送到此群并附带直达链接。",
        actorName: actor?.displayName ?? auth.memberId,
        ...(linkUrl ? { linkUrl } : {}),
      },
      { policy: this.webhookPolicy() },
    );
    this.store.updateProjectChatBotDelivery(bot.id, {
      lastStatus: result.ok ? "ok" : "error",
      lastError: result.error ?? null,
      lastDeliveredAt: result.deliveredAt,
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "chat_bot.tested", botId },
    });
    return result;
  }

  async pushWeeklyReportToChatBots(
    auth: AgentAuthContext,
    projectId: string,
    input: {
      title: string;
      headline: string;
      summary: string;
      botIds?: string[];
    },
    baseUrlOverride?: string,
  ): Promise<{
    deliveredCount: number;
    failedCount: number;
    results: Array<{ botId: string; name: string; platform: ChatBotPlatform; ok: boolean; error?: string }>;
  }> {
    const project = this.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    const enabledBots = this.store
      .listProjectChatBots(projectId)
      .filter((b) => b.enabled && (!input.botIds || input.botIds.length === 0 || input.botIds.includes(b.id)));
    if (enabledBots.length === 0) {
      throw this.httpError("当前项目尚未启用任何群机器人通道，请先在项目设置中配置飞书/钉钉/企微/Slack 机器人", 400);
    }
    const title = input.title.trim().slice(0, 120);
    const headline = input.headline.trim().slice(0, 200);
    const summary = input.summary.trim().slice(0, 3500);
    if (!title || !headline || !summary) {
      throw this.httpError("周报标题与摘要不能为空", 400);
    }
    const linkUrl = this.buildNodeDeepLink(projectId, undefined, baseUrlOverride);
    const results = await Promise.all(
      enabledBots.map(async (bot) => {
        const res = await sendChatBotNotification(
          bot,
          {
            eventType: "test",
            projectName: project.name,
            title,
            headline,
            summary,
            actorName: actor?.displayName ?? auth.memberId,
            ...(linkUrl ? { linkUrl } : {}),
          },
          { policy: this.webhookPolicy() },
        );
        this.store.updateProjectChatBotDelivery(bot.id, {
          lastStatus: res.ok ? "ok" : "error",
          lastError: res.error ?? null,
          lastDeliveredAt: res.deliveredAt,
        });
        return {
          botId: bot.id,
          name: bot.name,
          platform: bot.platform,
          ok: res.ok,
          ...(res.error ? { error: res.error } : {}),
        };
      }),
    );
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "weekly_report.pushed" },
    });
    const deliveredCount = results.filter((r) => r.ok).length;
    return {
      deliveredCount,
      failedCount: results.length - deliveredCount,
      results,
    };
  }

  // ---- Solo Onboarding: Simulated Teammate Handoff & Ghost Graph Drill ----

  private demoTeammateId(workspaceId: string): string {
    return `m_sim_${workspaceId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16) || "ws"}`;
  }

  simulateTeammateHandoff(
    auth: AgentAuthContext,
    projectId: string,
    options?: { locale?: RossyLocale | string },
  ): SimulateHandoffResult {
    const project = this.assertCanAccessProject(auth, projectId);
    const wsId = project.workspaceId ?? "ws_default";
    const demoMemberId = this.demoTeammateId(wsId);
    const locale = normalizeLocale(options?.locale);
    const isEn = locale === "en";

    // Always clean previous simulation in this project first so re-running stays spotless.
    this.store.hardDeleteSimulatedDrill(projectId, demoMemberId);

    const now = new Date().toISOString();
    const demoMember: Member = {
      id: demoMemberId,
      workspaceId: wsId,
      displayName: isEn ? "Alex (Demo Teammate)" : "演示队友 · 小林",
      workspaceRole: "member",
      defaultAutonomy: "L2_SEMI_AUTO",
      manifest: isEn
        ? {
            roles: ["Product / Demo Teammate"],
            summary:
              "Virtual teammate for solo zero-copy handoff & ghost graph drills. Clear anytime in one click.",
            keywords: ["product", "spec", "handoff", "demo"],
            ownedPaths: [],
          }
        : {
            roles: ["产品/协作演练"],
            summary: "用于单人演练零复制文档交接与幽灵建图提案的虚拟队友，可随时一键清理。",
            keywords: ["产品", "文档", "交接", "演练"],
            ownedPaths: [],
          },
      createdAt: now,
    };
    this.store.upsertMember(demoMember);

    const refreshedProj = this.store.getProject(projectId) ?? project;
    const currentMemberIds = refreshedProj.memberIds ?? [];
    if (!currentMemberIds.includes(demoMemberId)) {
      this.store.upsertProject({
        ...refreshedProj,
        memberIds: Array.from(new Set([...currentMemberIds, auth.memberId, demoMemberId])),
      });
    }

    const existingNodes = this.store.listNodes(projectId);
    const maxY = existingNodes.reduce((acc, n) => Math.max(acc, n.posY ?? 0), 40);
    const baseY = existingNodes.length > 0 ? maxY + 190 : 120;
    const short = randomUUID().slice(0, 6);
    const upstreamNodeId = `node_sim_up_${short}`;
    const downstreamNodeId = `node_sim_down_${short}`;

    this.store.upsertNode({
      id: upstreamNodeId,
      projectId,
      title: isEn
        ? "Demo Upstream: Checkout API Contract Finalized"
        : "演示上游：登录错误码与文案定稿",
      description: isEn
        ? "Solo drill node: simulates an upstream teammate finalizing a spec document and handing it off to your task (clear anytime in one click)."
        : "单人演练节点：模拟产品/上游队友已定稿一份规范文档，并向你的任务发起交接（可随时一键清理）。",
      track: "general",
      priority: "P1",
      linkedParentIds: [],
      promotedToCanvas: true,
      groundedInEventIds: [],
      dependsOn: [],
      relatedTo: [],
      ownerMemberIds: [demoMemberId],
      pendingOwnerMemberIds: [],
      groupIds: [],
      groupVisibility: "project",
      artifactRefs: [],
      threadVersion: 1,
      posX: 120,
      posY: baseY,
      createdAt: now,
      updatedAt: now,
    });

    this.store.upsertNode({
      id: downstreamNodeId,
      projectId,
      title: isEn
        ? "Demo Task: Implement Checkout API & Rate Limit UX"
        : "演示任务：接入登录错误码与限流提示",
      description: isEn
        ? "Your drill task: click Approve & Push to Agent above, then send any prompt in Antigravity / Codex / WorkBuddy / Claude Code to experience zero-copy reading and live read receipts."
        : "你的演练任务：点击上方「同意并推给 Agent」后，回到你的 Antigravity / Codex / WorkBuddy / Claude Code 发任意一句消息（例如「看看刚交接的规范文档」），即可体验零复制自动直读与绿色已读回执。",
      track: "engineering",
      priority: "P1",
      linkedParentIds: [],
      promotedToCanvas: true,
      groundedInEventIds: [],
      dependsOn: [upstreamNodeId],
      relatedTo: [],
      ownerMemberIds: [auth.memberId],
      pendingOwnerMemberIds: [],
      groupIds: [],
      groupVisibility: "project",
      artifactRefs: [],
      threadVersion: 1,
      posX: 460,
      posY: baseY,
      createdAt: now,
      updatedAt: now,
    });

    const markdownBody = isEn
      ? [
          "# Checkout API Handoff Spec (Demo)",
          "",
          "| Error Code | HTTP Status | Client Behavior | Retry Policy |",
          "| --- | --- | --- | --- |",
          "| `CHECKOUT_SIGNATURE_INVALID` | 401 | Reject unsigned webhook & log audit event | Do not retry; verify HMAC secret |",
          "| `IDEMPOTENCY_CONFLICT` | 409 | Return cached checkout receipt without double-charging | Safe to treat as completed |",
          "| `RATE_LIMITED` | 429 | Show countdown banner from `Retry-After` header | Exponential backoff after cooldown |",
          "",
          "## Handoff Verification Checklist",
          "1. Validate `X-Checkout-Signature` with constant-time HMAC-SHA256 before parsing payload;",
          "2. Persist `Idempotency-Key` for 24h to guarantee exactly-once order settlement;",
          "3. After reading this spec, ask your personal AI to summarize these 3 rules to confirm zero-copy injection works.",
        ].join("\n")
      : [
          "# 登录错误码与限流规范（单人演练文档）",
          "",
          "| 错误码 | HTTP 状态 | 前端展示文案 | 重试策略 |",
          "| --- | --- | --- | --- |",
          "| `INVALID_CREDENTIALS` | 401 | 账号或密码不正确，请重新输入 | 允许立即重试，禁止提示账号是否存在 |",
          "| `RATE_LIMITED` | 429 | 尝试次数过多，请 60 秒后再试 | 读取 `Retry-After` 响应头展示倒计时 |",
          "| `SESSION_EXPIRED` | 401 | 登录状态已过期，请重新登录 | 清理本地令牌并跳回登录页 |",
          "",
          "## 联调验收清单",
          "1. 登录接口失败时统一返回 `INVALID_CREDENTIALS`，防止账号枚举攻击；",
          "2. 同一 IP 连续失败 5 次触发 `RATE_LIMITED`，响应头附带 `Retry-After: 60`；",
          "3. 读完这份文档后，你可以在 Agent 对话里直接总结这 3 条错误码，验证零复制直读已生效。",
        ].join("\n");

    const { artifact } = this.addNodeArtifact({
      nodeId: upstreamNodeId,
      mode: "markdown",
      title: isEn ? "Checkout API Handoff Spec (Demo)" : "登录错误码与限流规范.md",
      role: "handoff",
      logicalKey: isEn ? "sim-checkout-api-handoff-spec" : "sim-login-error-codes",
      summary: isEn
        ? "Standardized checkout webhook HMAC verification, idempotency keys & Retry-After contract (click Approve & Push to Agent for zero-copy read)."
        : "统一返回 INVALID_CREDENTIALS / RATE_LIMITED / SESSION_EXPIRED，含前端文案与 Retry-After 约定（点「同意并推给 Agent」体验零复制直读）。",
      content: markdownBody,
      handoffToMemberIds: [auth.memberId],
      uploadedByMemberId: demoMemberId,
    });

    const dispatches = this.store.listAgentDispatches({
      projectId,
      recipientMemberId: auth.memberId,
      artifactId: artifact.id,
      limit: 5,
    });
    const dispatchId = dispatches[0]?.id;

    let changeSetId: string | undefined;
    if (this.isGraphChangeSetsEnabled()) {
      try {
        const proposed = this.proposeGraphChangeSet(
          { memberId: demoMemberId, principalKind: "user_session" },
          {
            projectId,
            source: "mcp_agent",
            summary: isEn
              ? "Demo proposal: add downstream webhook integration task grounded in Checkout API Handoff Spec (Demo)"
              : "演示提案：基于刚交接的错误码规范，补充下游回归验收节点与依赖边",
            idempotencyKey: `sim_drill_${projectId}_${short}`,
            ops: [
              {
                op: "add_node",
                tempId: "tmp_sim_qa",
                title: isEn
                  ? "Integrate Checkout Webhook (Demo)"
                  : "演示后续：登录错误码回归验收与埋点核对",
                description: isEn
                  ? "Verify HMAC-SHA256 webhook signature checks, idempotency replay protection, and Retry-After handling against the handoff spec."
                  : "核对 401/429 错误码提示文案与 Retry-After 倒计时是否符合规范文档。",
                track: "engineering",
                priority: "P2",
                suggestedOwnerMemberIds: [auth.memberId],
                rationale: isEn
                  ? "Auto-proposed follow-up integration node based on Checkout API Handoff Spec (Demo)"
                  : "根据《登录错误码与限流规范.md》验收清单自动补齐后续测试节点",
              },
              {
                op: "add_edge",
                fromRef: downstreamNodeId,
                toRef: "tmp_sim_qa",
                kind: "blocks",
                reason: isEn
                  ? "Complete the core Checkout API task before integrating webhook handlers"
                  : "需先完成错误码接入与限流提示，再开展回归验收",
              },
            ],
            perOpConfidence: [0.92, 0.9],
            groundedInArtifactIds: [artifact.id],
          },
        );
        changeSetId = proposed.changeSetId;
      } catch {
        // If pending changeset limit reached, handoff drill still works standalone.
      }
    }

    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "simulation.started", downstreamNodeId, upstreamNodeId },
    });

    return {
      upstreamNodeId,
      downstreamNodeId,
      artifactId: artifact.id,
      ...(dispatchId ? { dispatchId } : {}),
      ...(changeSetId ? { changeSetId } : {}),
      demoMemberId,
    };
  }

  clearSimulatedTeammateHandoff(
    auth: AgentAuthContext,
    projectId: string,
  ): { ok: true; removedNodeIds: string[] } {
    const project = this.assertCanAccessProject(auth, projectId);
    const wsId = project.workspaceId ?? "ws_default";
    const demoMemberId = this.demoTeammateId(wsId);
    const { removedNodeIds } = this.store.hardDeleteSimulatedDrill(projectId, demoMemberId);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "simulation.cleared", removedNodeIds },
    });
    return { ok: true, removedNodeIds };
  }
}
