import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isProjectAdmin, isWorkspaceAdmin, normalizeProjectCollabPolicy, type AuthenticatedUser, type AutonomyLevel, type Member, type Project, type ProjectCollabPolicy, type ProjectTrack, type UserSessionInfo, type Workspace, type WorkspaceInvite, type WorkspaceRole } from "../../../../packages/protocol/src/index.ts";
import { createSignedAuthChallenge, generateInviteCode, generateNumericOtpCode, generateUserSessionToken, hashPassword, hashPasswordAsync, hashSessionToken, hashVerificationCode, normalizeEmail, verifyAuthChallengeProof, verifyPassword, verifyPasswordAsync, verifyVerificationCodeHash, type AuthChallenge, type AuthChallengeProof } from "../auth.ts";
import { normalizeLocale, type EmailVerificationPurpose, type RossyLocale } from "../email.ts";
import type { GitHubOAuthStatePayload } from "../githubOAuth.ts";
import { DEMO_DEFAULT_PASSWORD } from "../seed.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { AdminFunnelMetricsSnapshot, RossyStore } from "../store.ts";
import type { RossyService } from "../service.ts";

export class AuthWorkspaceService {
  private readonly host: RossyService;

  constructor(host: RossyService) {
    this.host = host;
  }

  private get store(): RossyStore {
    return this.host.store;
  }

  private get realtime(): RealtimeHub {
    return this.host.realtime;
  }

  private readonly usedChallengeIds = new Map<string, number>();
  private readonly sessionTouchMs = new Map<string, number>();

  private lastQuotaAlertUtcDate?: string;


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
    const workspace = this.host.publicSignupEnabled ? null : (this.store.listWorkspaces()[0] ?? null);
    const initialized = accounts.length > 0;
    const members = this.store.listMembers();
    const emailConfigured = this.host.emailSender.isConfigured();
    return {
      authMode: this.host.authMode,
      initialized,
      requiresBootstrapToken: !initialized && !this.host.publicSignupEnabled && Boolean(this.host.bootstrapToken),
      publicSignupEnabled: this.host.publicSignupEnabled,
      emailVerificationRequired:
        this.host.publicSignupEnabled && this.host.emailVerificationEnabled && emailConfigured,
      passwordResetEnabled: emailConfigured,
      githubOAuthEnabled: this.host.githubOAuth.isConfigured(),
      ...(this.host.turnstileRequired && this.host.turnstileSiteKey
        ? { turnstileSiteKey: this.host.turnstileSiteKey }
        : {}),
      antiAbuseChallengeRequired: this.host.antiAbuseChallengeRequired && !this.host.turnstileRequired,
      workspace,
      ...(this.host.authMode === "demo"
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
    return this.host.githubOAuth.isConfigured();
  }


  resolveGitHubCallbackUrl(requestOrigin?: string): string {
    const explicit = this.host.githubOAuth.getConfiguredCallbackUrl?.();
    if (explicit) return explicit;
    const base = this.host.access.resolvePublicBaseUrl(requestOrigin) || "http://127.0.0.1:4310";
    return `${base.replace(/\/+$/, "")}/api/v1/auth/github/callback`;
  }


  getAllowedReturnOrigins(requestOrigin?: string): string[] {
    const out: string[] = [];
    for (const candidate of [process.env.ROSSY_PUBLIC_URL, requestOrigin, this.host.access.publicBaseUrlHint]) {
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
    if (!this.host.githubOAuth.isConfigured()) {
      throw this.host.access.httpError("GitHub OAuth is not configured on this server", 503);
    }
    const state = this.host.githubOAuthSessions.createState({
      ...(input.inviteCode?.trim() ? { inviteCode: input.inviteCode.trim() } : {}),
      locale: normalizeLocale(input.locale),
      returnOrigin: input.returnOrigin,
      redirectUri: input.redirectUri,
    });
    const authorizeUrl = this.host.githubOAuth.buildAuthorizeUrl(state, input.redirectUri);
    return { authorizeUrl, state };
  }


  verifyGitHubOAuthState(
    rawState: string | null | undefined,
  ): { ok: true; payload: GitHubOAuthStatePayload } | { ok: false; reason: string } {
    return this.host.githubOAuthSessions.verifyAndConsumeState(rawState);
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
      throw this.host.access.httpError("Invalid GitHub user profile: missing id", 400);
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
    if (!this.host.githubOAuth.isConfigured()) {
      throw this.host.access.httpError("GitHub OAuth is not configured on this server", 503);
    }
    const profile = await this.host.githubOAuth.exchangeCodeForProfile(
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
    const exchangeCode = this.host.githubOAuthSessions.createExchangeCode({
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
    const consumed = this.host.githubOAuthSessions.consumeExchangeCode(code);
    if (!consumed) {
      throw this.host.access.httpError("Invalid, expired, or already used GitHub auth exchange code", 400);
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
      this.host.resendDailyLimit > 0
        ? Math.round((sentTodayUtc / this.host.resendDailyLimit) * 1000) / 10
        : 0;
    const alertTriggeredToday =
      this.lastQuotaAlertUtcDate === utcDate || sentTodayUtc >= this.host.resendAlertThreshold;
    return {
      generatedAt: nowIso,
      ...snapshot,
      emailQuota: {
        sentTodayUtc,
        dailyLimit: this.host.resendDailyLimit,
        alertThreshold: this.host.resendAlertThreshold,
        utilizationPercent,
        alertTriggeredToday,
        sentLast7d,
        alertChannels: {
          webhookConfigured: Boolean(this.host.adminAlertWebhookUrl),
          emailConfigured: Boolean(this.host.adminAlertEmail && this.host.emailSender.isConfigured()),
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
      ? `${prefix} Test notification OK. Current UTC daily Resend usage: ${input.sentTodayUtc}/${this.host.resendDailyLimit} (${input.utilizationPercent}%, alert threshold ${this.host.resendAlertThreshold}) on ${input.utcDate} UTC.`
      : `${prefix} Daily email sends reached ${input.sentTodayUtc}/${this.host.resendDailyLimit} (${input.utilizationPercent}%, threshold ${this.host.resendAlertThreshold}) on ${input.utcDate} UTC. Consider encouraging GitHub 1-click sign-in or checking signup traffic.`;

    const meta = {
      utcDate: input.utcDate,
      sentTodayUtc: input.sentTodayUtc,
      dailyLimit: this.host.resendDailyLimit,
      alertThreshold: this.host.resendAlertThreshold,
      utilizationPercent: input.utilizationPercent,
      isTest: Boolean(input.isTest),
    };

    const webhookResult: { configured: boolean; ok?: boolean; error?: string } = {
      configured: Boolean(this.host.adminAlertWebhookUrl),
    };
    const emailResult: { configured: boolean; ok?: boolean; error?: string } = {
      configured: Boolean(this.host.adminAlertEmail && this.host.emailSender.isConfigured()),
    };

    const tasks: Array<Promise<void>> = [];

    if (this.host.adminAlertWebhookUrl) {
      const webhookUrl = this.host.adminAlertWebhookUrl;
      const payload = this.buildAdminAlertWebhookPayload(webhookUrl, alertText, meta);
      tasks.push(
        (async () => {
          try {
            if (this.host.adminAlertWebhookSender) {
              await this.host.adminAlertWebhookSender(webhookUrl, payload);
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

    if (this.host.adminAlertEmail && this.host.emailSender.isConfigured() && this.host.emailSender.sendAdminAlert) {
      const toEmail = this.host.adminAlertEmail;
      const sendAdminAlert = this.host.emailSender.sendAdminAlert.bind(this.host.emailSender);
      tasks.push(
        (async () => {
          try {
            const res = await sendAdminAlert({
              to: toEmail,
              subject: input.isTest
                ? `[Rossy] Quota Alert Test (${input.sentTodayUtc}/${this.host.resendDailyLimit})`
                : `[Rossy] Resend Quota Warning: ${input.sentTodayUtc}/${this.host.resendDailyLimit} (${input.utilizationPercent}%)`,
              headline: input.isTest
                ? "Rossy 邮件额度告警通道测试成功"
                : `Resend 日用量已达 ${input.utilizationPercent}%（${input.sentTodayUtc}/${this.host.resendDailyLimit}）`,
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
      this.host.resendDailyLimit > 0
        ? Math.round((sentTodayUtc / this.host.resendDailyLimit) * 1000) / 10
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
      dailyLimit: this.host.resendDailyLimit,
      alertThreshold: this.host.resendAlertThreshold,
      utilizationPercent,
      channels,
    };
  }


  private checkAndFireEmailQuotaAlert(nowIso: string): void {
    const utcDate = nowIso.slice(0, 10);
    if (this.lastQuotaAlertUtcDate === utcDate) return;
    const utcDayStart = `${utcDate}T00:00:00.000Z`;
    const sentTodayUtc = this.store.countEmailsSentSince(utcDayStart);
    if (sentTodayUtc < this.host.resendAlertThreshold) return;

    // Mark fired BEFORE async dispatch so concurrent / alert-email sends never recurse.
    this.lastQuotaAlertUtcDate = utcDate;
    const utilizationPercent =
      this.host.resendDailyLimit > 0
        ? Math.round((sentTodayUtc / this.host.resendDailyLimit) * 1000) / 10
        : 0;
    console.warn(
      `[Rossy Quota Alert] Daily email sends reached ${sentTodayUtc}/${this.host.resendDailyLimit} (${utilizationPercent}%, threshold ${this.host.resendAlertThreshold}) on ${utcDate} UTC.`,
    );

    if (!this.host.adminAlertWebhookUrl && !this.host.adminAlertEmail) return;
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
      throw this.host.access.httpError("账号或工作空间不存在", 404);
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
        authMode: this.host.authMode,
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
    const nowMs = Date.now();
    const lastTouched = this.sessionTouchMs.get(session.id) ?? 0;
    if (nowMs - lastTouched >= 60_000) {
      this.sessionTouchMs.set(session.id, nowMs);
      if (this.sessionTouchMs.size > 4096) {
        const oldest = this.sessionTouchMs.keys().next().value;
        if (oldest) this.sessionTouchMs.delete(oldest);
      }
      this.store.touchUserSession(session.id, new Date(nowMs).toISOString());
    }
    return {
      member,
      workspace,
      authMode: this.host.authMode,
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
      throw this.host.access.httpError("该服务器已完成初始化，请直接登录或通过邀请码加入", 409);
    }
    if (this.host.bootstrapToken) {
      const provided = (input.bootstrapToken ?? "").trim();
      const expectedBuf = Buffer.from(this.host.bootstrapToken);
      const actualBuf = Buffer.from(provided);
      if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
        throw this.host.access.httpError("初始化令牌（ROSSY_BOOTSTRAP_TOKEN）校验失败", 403);
      }
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.host.access.httpError("请填写有效的邮箱地址", 400);
    }
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw this.host.access.httpError("请填写你的显示昵称", 400);
    }
    // S16: validate + hash the password BEFORE any write.
    const passwordHash =
      input.precomputedPasswordHash ?? this.hashPasswordOr400(input.password);
    const now = new Date().toISOString();

    // S16: all writes below are atomic; a failure leaves no orphan workspace / member.
    const result = this.store.transaction(() => {
      if (this.store.countUserAccounts() > 0) {
        throw this.host.access.httpError("该服务器已完成初始化，请直接登录或通过邀请码加入", 409);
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

      const project = this.host.projects.createProject({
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
    if (!this.host.publicSignupEnabled) {
      throw this.host.access.httpError(
        "当前服务器未开放公开注册，请联系管理员获取邀请码（或由部署者开启 ROSSY_PUBLIC_SIGNUP=true）",
        403,
      );
    }
    if (this.store.countWorkspaces() >= this.host.maxTotalWorkspaces) {
      throw this.host.access.httpError(
        "当前公测实例空间注册名额已达上限，请稍后再试或使用 Docker 自托管部署",
        503,
      );
    }
    const locale = normalizeLocale(input.locale);
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.host.access.httpError("请填写有效的邮箱地址", 400);
    }
    const displayName =
      (input.displayName ?? "").trim() || this.deriveDefaultDisplayName(email, locale);
    if (displayName.length > 48) {
      throw this.host.access.httpError("昵称长度不能超过 48 个字符", 400);
    }
    const defaultWorkspaceName =
      locale === "en" ? `${displayName}'s Workspace` : `${displayName} 的空间`;
    const workspaceName = (input.workspaceName ?? "").trim() || defaultWorkspaceName;
    if (workspaceName.length > 64) {
      throw this.host.access.httpError("工作空间名称不能超过 64 个字符", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.host.access.httpError("该邮箱已注册，请直接登录", 409);
    }
    const cleanGithubId = input.githubId?.trim() || undefined;
    const cleanGithubLogin = input.githubLogin?.trim().replace(/^@/, "") || undefined;
    if (cleanGithubId && this.store.getUserAccountByGithubId(cleanGithubId)) {
      throw this.host.access.httpError("This GitHub account is already registered", 409);
    }
    const requiresOtp =
      !input.skipEmailVerification &&
      this.host.emailVerificationEnabled &&
      this.host.emailSender.isConfigured();
    const codeIdToConsume =
      input.verifiedCodeId ??
      (requiresOtp ? this.verifyEmailCodeOutsideTx(email, "register", input.verificationCode) : undefined);
    // Validate & hash password before opening the DB transaction
    const passwordHash =
      input.precomputedPasswordHash ?? this.hashPasswordOr400(input.password);
    const now = new Date().toISOString();

    return this.store.transaction(() => {
      if (this.store.countWorkspaces() >= this.host.maxTotalWorkspaces) {
        throw this.host.access.httpError(
          "当前公测实例空间注册名额已达上限，请稍后再试或使用 Docker 自托管部署",
          503,
        );
      }
      if (this.store.getUserAccountByEmail(email)) {
        throw this.host.access.httpError("该邮箱已注册，请直接登录", 409);
      }
      if (cleanGithubId && this.store.getUserAccountByGithubId(cleanGithubId)) {
        throw this.host.access.httpError("This GitHub account is already registered", 409);
      }
      if (codeIdToConsume) {
        const consumed = this.store.consumeEmailVerificationCode(codeIdToConsume, 5, now);
        if (!consumed) {
          throw this.host.access.httpError("邮箱验证码已失效或已被使用，请重新获取", 400);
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

      const project = this.host.projects.createProject({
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
          const n1 = this.host.projects.createNode({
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
          const n2 = this.host.projects.createNode({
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
          this.host.projects.createNode({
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
          const n1 = this.host.projects.createNode({
            projectId: project.id,
            title: "对齐需求与里程碑",
            description: "在非研发轨道沉淀背景文档与验收标准；可直接点击节点右侧回复或附带文档链接。",
            track: "general",
            priority: "P1",
            ownerMemberIds: [memberId],
            posX: 80,
            posY: 160,
          });
          const n2 = this.host.projects.createNode({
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
          this.host.projects.createNode({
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
      throw this.host.access.httpError(err instanceof Error ? err.message : String(err), 400);
    }
  }


  private async hashPasswordAsyncOr400(password: string): Promise<string> {
    try {
      return await hashPasswordAsync(password);
    } catch (err) {
      throw this.host.access.httpError(err instanceof Error ? err.message : String(err), 400);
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
      throw this.host.access.httpError("该服务器已完成初始化，请直接登录或通过邀请码加入", 409);
    }
    if (this.host.bootstrapToken) {
      const provided = (input.bootstrapToken ?? "").trim();
      const expectedBuf = Buffer.from(this.host.bootstrapToken);
      const actualBuf = Buffer.from(provided);
      if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
        throw this.host.access.httpError("初始化令牌（ROSSY_BOOTSTRAP_TOKEN）校验失败", 403);
      }
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.host.access.httpError("请填写有效的邮箱地址", 400);
    }
    if (!input.displayName.trim()) {
      throw this.host.access.httpError("请填写你的显示昵称", 400);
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
      throw this.host.access.httpError("请求校验未通过，请刷新页面重试", 400);
    }
    if (!this.host.publicSignupEnabled) {
      throw this.host.access.httpError(
        "当前服务器未开放公开注册，请联系管理员获取邀请码（或由部署者开启 ROSSY_PUBLIC_SIGNUP=true）",
        403,
      );
    }
    if (this.store.countWorkspaces() >= this.host.maxTotalWorkspaces) {
      throw this.host.access.httpError(
        "当前公测实例空间注册名额已达上限，请稍后再试或使用 Docker 自托管部署",
        503,
      );
    }
    const locale = normalizeLocale(input.locale);
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.host.access.httpError("请填写有效的邮箱地址", 400);
    }
    const displayName =
      (input.displayName ?? "").trim() || this.deriveDefaultDisplayName(email, locale);
    if (displayName.length > 48) {
      throw this.host.access.httpError("昵称长度不能超过 48 个字符", 400);
    }
    const workspaceName =
      (input.workspaceName ?? "").trim() ||
      (locale === "en" ? `${displayName}'s Workspace` : `${displayName} 的空间`);
    if (workspaceName.length > 64) {
      throw this.host.access.httpError("工作空间名称不能超过 64 个字符", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.host.access.httpError("该邮箱已注册，请直接登录", 409);
    }
    const requiresOtp = this.host.emailVerificationEnabled && this.host.emailSender.isConfigured();
    let verifiedCodeId: string | undefined;
    if (requiresOtp) {
      verifiedCodeId = this.verifyEmailCodeOutsideTx(email, "register", input.verificationCode);
    } else if (this.host.turnstileRequired) {
      const ok = await this.host.verifyTurnstile(input.turnstileToken ?? "", input.remoteIp);
      if (!ok) {
        throw this.host.access.httpError("安全验证未通过，请重新完成人机校验后再试", 400);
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
      throw this.host.access.httpError("请输入 6 位数字邮箱验证码", 400);
    }
    const latest = this.store.getLatestUnusedEmailVerificationCode(email, purpose);
    if (!latest || Date.parse(latest.expiresAt) <= Date.now()) {
      throw this.host.access.httpError("邮箱验证码不存在或已过期，请重新获取", 400);
    }
    if (latest.attempts >= MAX_ATTEMPTS) {
      throw this.host.access.httpError("验证码错误次数过多，已作废，请重新获取新验证码", 429);
    }
    if (!verifyVerificationCodeHash(email, purpose, code, latest.codeHash)) {
      this.store.incrementEmailCodeAttempts(latest.id);
      const remaining = Math.max(0, MAX_ATTEMPTS - (latest.attempts + 1));
      throw this.host.access.httpError(
        remaining > 0
          ? `邮箱验证码不正确（还可重试 ${remaining} 次）`
          : "验证码错误次数过多，已作废，请重新获取新验证码",
        remaining > 0 ? 400 : 429,
      );
    }
    return latest.id;
  }


  issueAuthChallenge(): AuthChallenge {
    return createSignedAuthChallenge(this.host.challengeSecret, this.host.antiAbuseChallengeDifficulty);
  }


  private verifyAndConsumeAuthChallenge(
    proof: Partial<AuthChallengeProof> | undefined,
    honeypot?: string,
  ): void {
    if (honeypot && honeypot.trim().length > 0) {
      throw this.host.access.httpError("请求校验未通过，请刷新页面重试", 400);
    }
    const nowMs = Date.now();
    for (const [id, exp] of this.usedChallengeIds) {
      if (exp <= nowMs) this.usedChallengeIds.delete(id);
    }
    const check = verifyAuthChallengeProof(
      this.host.challengeSecret,
      proof,
      this.host.antiAbuseChallengeDifficulty,
      nowMs,
    );
    if (!check.ok) {
      throw this.host.access.httpError("安全校验未通过或已过期，请重新点击获取验证码", 400);
    }
    if (this.usedChallengeIds.has(check.challengeId)) {
      throw this.host.access.httpError("安全校验已使用，请重新点击获取验证码", 400);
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

    if (!this.host.emailSender.isConfigured()) {
      throw this.host.access.httpError("当前服务器未启用邮件验证码服务，请联系管理员", 503);
    }
    if (input.purpose !== "register" && input.purpose !== "reset_password") {
      throw this.host.access.httpError("不支持的验证码用途", 400);
    }
    const email = normalizeEmail(input.email);
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw this.host.access.httpError("请填写有效的邮箱地址", 400);
    }

    if (input.honeypot && input.honeypot.trim().length > 0) {
      throw this.host.access.httpError("请求校验未通过，请刷新页面重试", 400);
    }

    if (this.host.turnstileRequired) {
      const ok = await this.host.verifyTurnstile(input.turnstileToken ?? "", input.remoteIp);
      if (!ok) {
        throw this.host.access.httpError("安全验证未通过，请刷新验证后重试", 400);
      }
    } else if (this.host.antiAbuseChallengeRequired) {
      this.verifyAndConsumeAuthChallenge(input.challengeProof, input.honeypot);
    }

    if (input.purpose === "register") {
      if (!this.host.publicSignupEnabled) {
        throw this.host.access.httpError("当前服务器未开放公开注册", 403);
      }
      if (this.store.countWorkspaces() >= this.host.maxTotalWorkspaces) {
        throw this.host.access.httpError("当前公测实例空间注册名额已达上限，请稍后再试", 503);
      }
      if (this.store.getUserAccountByEmail(email)) {
        throw this.host.access.httpError("该邮箱已注册，请直接登录或点击忘记密码", 409);
      }
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const latest = this.store.getLatestEmailVerificationCode(email, input.purpose);
    if (latest) {
      const elapsedSec = Math.floor((nowMs - Date.parse(latest.createdAt)) / 1000);
      if (elapsedSec < COOLDOWN_SECONDS) {
        const wait = Math.max(1, COOLDOWN_SECONDS - elapsedSec);
        throw this.host.access.httpError(`发送过于频繁，请 ${wait} 秒后再试`, 429);
      }
    }
    const since24h = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
    if (this.store.countEmailCodesSentSince(email, since24h) >= DAILY_LIMIT) {
      throw this.host.access.httpError("该邮箱今日验证码发送次数已达上限，请明天再试", 429);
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

    const sent = await this.host.emailSender.sendVerificationCode({
      to: email,
      code,
      purpose: input.purpose,
      expiresInMinutes: EXPIRES_MINUTES,
      publicUrl: this.host.access.publicBaseUrlHint || process.env.ROSSY_PUBLIC_URL || "https://getrossy.me",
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
      throw this.host.access.httpError(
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
      throw this.host.access.httpError("请填写有效的邮箱地址", 400);
    }
    const newPasswordHash = await this.hashPasswordAsyncOr400(input.newPassword);
    const codeId = this.verifyEmailCodeOutsideTx(email, "reset_password", input.code);
    const account = this.store.getUserAccountByEmail(email);
    if (!account) {
      throw this.host.access.httpError("邮箱验证码不存在或已过期，请重新获取", 400);
    }
    const now = new Date().toISOString();
    const revokedSessions = this.store.transaction(() => {
      const consumed = this.store.consumeEmailVerificationCode(codeId, 5, now);
      if (!consumed) {
        throw this.host.access.httpError("邮箱验证码已失效或已被使用，请重新获取", 400);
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
      throw this.host.access.httpError("账号不存在", 404);
    }
    const valid = await verifyPasswordAsync(input.currentPassword, account.passwordHash);
    if (!valid) {
      throw this.host.access.httpError("当前密码不正确", 401);
    }
    if (input.currentPassword.trim() === input.newPassword.trim()) {
      throw this.host.access.httpError("新密码不能与当前密码相同", 400);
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
      throw this.host.access.httpError("邮箱或密码错误", 401);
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
      throw this.host.access.httpError("邮箱或密码错误", 401);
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
      throw this.host.access.httpError("邀请码不存在，请核对后重试", 404);
    }
    if (invite.revokedAt) {
      throw this.host.access.httpError("该邀请码已被管理员作废", 410);
    }
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      throw this.host.access.httpError("该邀请码已过期，请联系管理员重新生成", 410);
    }
    if (invite.usedCount >= invite.maxUses) {
      throw this.host.access.httpError("该邀请码已达到最大使用次数", 410);
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.host.access.httpError("请填写有效的邮箱地址", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.host.access.httpError("该邮箱已注册，请直接登录", 409);
    }
    const cleanGithubId = input.githubId?.trim() || undefined;
    const cleanGithubLogin = input.githubLogin?.trim().replace(/^@/, "") || undefined;
    if (cleanGithubId && this.store.getUserAccountByGithubId(cleanGithubId)) {
      throw this.host.access.httpError("This GitHub account is already registered", 409);
    }
    const displayName = input.displayName.trim();
    if (!displayName) {
      throw this.host.access.httpError("请填写显示昵称", 400);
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
        throw this.host.access.httpError("该邀请码已失效或已达到最大使用次数", 410);
      }
      if (this.store.getUserAccountByEmail(email)) {
        throw this.host.access.httpError("该邮箱已注册，请直接登录", 409);
      }
      if (cleanGithubId && this.store.getUserAccountByGithubId(cleanGithubId)) {
        throw this.host.access.httpError("This GitHub account is already registered", 409);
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
      throw this.host.access.httpError("邀请码不存在，请核对后重试", 404);
    }
    if (invite.revokedAt) {
      throw this.host.access.httpError("该邀请码已被管理员作废", 410);
    }
    if (Date.parse(invite.expiresAt) <= Date.now()) {
      throw this.host.access.httpError("该邀请码已过期，请联系管理员重新生成", 410);
    }
    if (invite.usedCount >= invite.maxUses) {
      throw this.host.access.httpError("该邀请码已达到最大使用次数", 410);
    }
    const email = normalizeEmail(input.email);
    if (!email || !email.includes("@")) {
      throw this.host.access.httpError("请填写有效的邮箱地址", 400);
    }
    if (this.store.getUserAccountByEmail(email)) {
      throw this.host.access.httpError("该邮箱已注册，请直接登录", 409);
    }
    if (!input.displayName.trim()) {
      throw this.host.access.httpError("请填写显示昵称", 400);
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
    if (!existing) throw this.host.access.httpError("成员不存在", 404);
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
    const wsId = this.host.access.resolveWorkspaceIdForMember(memberId);
    const oldDisplayName = existing.displayName.trim();
    const newDisplayName = updated.displayName.trim();
    if (
      newDisplayName &&
      newDisplayName !== oldDisplayName &&
      isWorkspaceAdmin(updated)
    ) {
      const ws = this.store.getWorkspace(wsId);
      if (ws) {
        const nextWsName =
          ws.name === `${oldDisplayName} 的空间`
            ? `${newDisplayName} 的空间`
            : ws.name === `${oldDisplayName}'s Workspace`
              ? `${newDisplayName}'s Workspace`
              : null;
        if (nextWsName && nextWsName.length <= 80) {
          this.store.upsertWorkspace({ ...ws, name: nextWsName });
          this.realtime.broadcast({
            event: "snapshot.changed",
            workspaceId: wsId,
            data: { reason: "workspace.updated", workspaceId: ws.id },
          });
        }
      }
    }
    const account = this.store.getUserAccountByMemberId(memberId);
    if (account) {
      const nextAccount = { ...account, updatedAt: new Date().toISOString() };
      if (updated.githubLogin) nextAccount.githubLogin = updated.githubLogin;
      else delete nextAccount.githubLogin;
      this.store.upsertUserAccount(nextAccount);
    }
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: wsId,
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
      throw this.host.access.httpError("仅工作空间管理员可以生成成员邀请码", 403);
    }
    const workspace = this.host.access.resolveWorkspaceForMember(actorMemberId);
    if (!workspace) {
      throw this.host.access.httpError("工作空间尚未初始化", 400);
    }
    const projectIds = (input.projectIds ?? []).filter((pid) => {
      const p = this.store.getProject(pid);
      if (!p || p.workspaceId !== workspace.id) {
        throw this.host.access.httpError("权限不足：不能将其他工作空间的项目加入邀请码", 403);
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
      throw this.host.access.httpError("仅工作空间管理员可以作废邀请码", 403);
    }
    const invite = this.store.getInvite(code);
    if (!invite) throw this.host.access.httpError("邀请码不存在", 404);
    const actorWsId = this.host.access.resolveWorkspaceIdForMember(actorMemberId);
    if (invite.workspaceId !== actorWsId) {
      throw this.host.access.httpError("权限不足：不能作废其他工作空间的邀请码", 403);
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
      throw this.host.access.httpError("仅工作空间管理员可以变更成员角色", 403);
    }
    const target = this.store.getMember(targetMemberId);
    if (!target) throw this.host.access.httpError("目标成员不存在", 404);
    const actorWsId = this.host.access.resolveWorkspaceIdForMember(actorMemberId);
    const targetWsId = this.host.access.resolveWorkspaceIdForMember(targetMemberId);
    if (actorWsId !== targetWsId) {
      throw this.host.access.httpError("权限不足：不能修改其他工作空间成员的角色", 403);
    }

    if (role !== "admin" && target.workspaceRole === "admin") {
      const admins = this.store
        .listMembersForWorkspace(actorWsId)
        .filter((m) => m.workspaceRole === "admin");
      if (admins.length <= 1) {
        throw this.host.access.httpError("工作空间至少需要保留 1 位管理员，无法降级最后一位管理员", 400);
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
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可管理本项目权限", 403);
    }
    const wsId = project.workspaceId ?? "ws_default";
    const nextAdmins =
      patch.adminMemberIds !== undefined
        ? Array.from(new Set(patch.adminMemberIds))
        : project.adminMemberIds ?? [];
    if (nextAdmins.length === 0) {
      throw this.host.access.httpError("项目至少需要保留 1 位项目管理员", 400);
    }
    this.host.access.assertMembersInWorkspace(wsId, [...nextAdmins, ...(patch.memberIds ?? [])]);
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


  updateWorkspaceSettings(
    actorMemberId: string,
    patch: {
      name?: string;
      description?: string;
      autonomyCap?: AutonomyLevel | null;
    },
  ): Workspace {
    const actor = this.store.getMember(actorMemberId);
    if (!isWorkspaceAdmin(actor)) {
      throw this.host.access.httpError("仅工作空间管理员可修改空间设置", 403);
    }
    const ws = this.host.access.resolveWorkspaceForMember(actorMemberId);
    if (!ws) {
      throw this.host.access.httpError("工作空间尚未初始化", 404);
    }
    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 80) : ws.name;
    if (!nextName) {
      throw this.host.access.httpError("工作空间名称不能为空", 400);
    }
    const nextDesc =
      patch.description !== undefined ? patch.description.trim().slice(0, 300) : ws.description;
    const validCaps: AutonomyLevel[] = ["L1_STRICT_DRAFT", "L2_SEMI_AUTO", "L3_AUTONOMOUS"];
    let nextCap: AutonomyLevel | undefined = ws.autonomyCap;
    if (patch.autonomyCap === null) {
      nextCap = undefined;
    } else if (patch.autonomyCap && validCaps.includes(patch.autonomyCap)) {
      nextCap = patch.autonomyCap;
    }
    const updated: Workspace = {
      ...ws,
      name: nextName,
      description: nextDesc,
      ...(nextCap ? { autonomyCap: nextCap } : {}),
    };
    if (!nextCap) delete updated.autonomyCap;
    this.store.upsertWorkspace(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: updated.id,
      data: { reason: "workspace.updated", workspaceId: updated.id },
    });
    return updated;
  }


  listMyUserSessions(memberId: string, currentSessionId?: string): UserSessionInfo[] {
    const nowIso = new Date().toISOString();
    const rows = this.store.listActiveUserSessionsForMember(memberId, nowIso);
    return rows.map((s) => ({
      id: s.id,
      deviceLabel: s.deviceLabel?.trim() || "Rossy 客户端",
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      expiresAt: s.expiresAt,
      isCurrent: Boolean(currentSessionId && s.id === currentSessionId),
    }));
  }


  revokeMyUserSession(
    memberId: string,
    targetSessionId: string,
    currentSessionId?: string,
  ): { ok: true; revoked: boolean } {
    if (currentSessionId && targetSessionId === currentSessionId) {
      throw this.host.access.httpError("不能在此处下线当前正在使用的会话，请使用退出登录", 400);
    }
    const revoked = this.store.revokeUserSessionForMember(
      memberId,
      targetSessionId,
      new Date().toISOString(),
    );
    return { ok: true, revoked };
  }


  revokeOtherUserSessions(
    memberId: string,
    currentSessionId?: string,
  ): { ok: true; revokedCount: number } {
    const revokedCount = this.store.revokeAllUserSessionsForMember(
      memberId,
      new Date().toISOString(),
      currentSessionId,
    );
    return { ok: true, revokedCount };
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
      repoUrls?: string[];
      collabPolicy?: Partial<ProjectCollabPolicy>;
    },
  ): Project {
    const actor = this.store.getMember(actorMemberId);
    const project = this.store.getProject(projectId);
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    if (this.host.authMode === "strict" && !isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可修改项目设置", 403);
    }
    const nextName = patch.name !== undefined ? patch.name.trim() : project.name;
    if (!nextName) {
      throw this.host.access.httpError("项目名称不能为空", 400);
    }
    const nextHops =
      patch.maxAutoHops !== undefined && Number.isFinite(patch.maxAutoHops)
        ? Math.max(0, Math.min(5, Math.round(patch.maxAutoHops)))
        : project.maxAutoHops;
    const nextRepoUrls =
      patch.repoUrls !== undefined
        ? Array.from(
            new Set(
              patch.repoUrls
                .map((u) => String(u ?? "").trim())
                .filter((u) => u.length > 0 && u.length <= 260),
            ),
          ).slice(0, 12)
        : project.repoUrls;
    const nextCollabPolicy =
      patch.collabPolicy !== undefined
        ? normalizeProjectCollabPolicy({
            ...(project.collabPolicy ?? {}),
            ...patch.collabPolicy,
          })
        : project.collabPolicy;
    const updated: Project = {
      ...project,
      name: nextName,
      description:
        patch.description !== undefined ? patch.description.trim() : project.description,
      defaultTrack: patch.defaultTrack ?? project.defaultTrack,
      maxAutoHops: nextHops,
      repoUrls: nextRepoUrls,
      autoGraphFromBlockingRequest:
        patch.autoGraphFromBlockingRequest !== undefined
          ? patch.autoGraphFromBlockingRequest
          : (project.autoGraphFromBlockingRequest ?? true),
      ...(nextCollabPolicy ? { collabPolicy: nextCollabPolicy } : {}),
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
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    if (this.host.authMode === "strict" && !isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可隐藏或恢复项目", 403);
    }
    const wsId = project.workspaceId ?? "ws_default";
    if (archived && !project.archivedAt) {
      const otherActive = this.store
        .listProjectsForWorkspace(wsId, { includeArchived: false })
        .filter((p) => p.id !== projectId);
      if (otherActive.length === 0) {
        throw this.host.access.httpError("至少需要保留 1 个活跃项目，请先新建正式项目后再隐藏当前项目", 400);
      }
      // Also wipe any solo simulation drill & virtual demo teammate when archiving a starter sandbox.
      this.store.hardDeleteSimulatedDrill(projectId, this.host.handoff.demoTeammateId(wsId));
    }
    const fresh = this.store.getProject(projectId) ?? project;
    const updated: Project = { ...fresh };
    if (archived) {
      updated.archivedAt = fresh.archivedAt ?? new Date().toISOString();
    } else {
      delete updated.archivedAt;
    }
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
    if (!project) throw this.host.access.httpError("项目不存在", 404);
    if (this.host.authMode === "strict" && !isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可删除项目", 403);
    }
    const wsId = project.workspaceId ?? "ws_default";
    const otherActive = this.store
      .listProjectsForWorkspace(wsId, { includeArchived: false })
      .filter((p) => p.id !== projectId);
    if (otherActive.length === 0) {
      throw this.host.access.httpError("至少需要保留 1 个活跃项目，请先新建其他项目后再删除", 400);
    }
    const res = this.store.hardDeleteProject(projectId, this.host.handoff.demoTeammateId(wsId));
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "project.deleted", projectId },
    });
    return { deletedProjectId: projectId, removedNodeIds: res.removedNodeIds };
  }
}
