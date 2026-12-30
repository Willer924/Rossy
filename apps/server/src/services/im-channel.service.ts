import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  canReceiveGrant,
  canViewNode,
  isProjectAdmin,
  isWorkspaceAdmin,
  type ArtifactRef,
  type ArtifactRole,
  type ImCardActionKind,
  type ImChannelPlatform,
  type MemberImIdentityBinding,
  type ProjectImAppIntegration,
} from "../../../../packages/protocol/src/index.ts";
import {
  DingTalkChannelAdapter,
  FeishuChannelAdapter,
  WeComChannelAdapter,
  parseFeishuDocUrl,
  type ImActionExecutionResult,
  type ImCallbackHttpRequest,
  type ImChannelAdapter,
  type ImIntegrationRuntimeContext,
  type UnifiedImCardSpec,
} from "../channels/index.ts";
import { CoordinatorSecretCipher, maskApiKeyHint } from "../coordinator/crypto.ts";
import type { RealtimeHub, RealtimeMessage } from "../realtime.ts";
import type { RossyService } from "../service.ts";
import type {
  RossyStore,
  StoredImCardDispatch,
  StoredProjectImIntegration,
  StoredWorkNode,
} from "../store.ts";
import { validateWebhookUrl } from "../webhooks.ts";
import type { AgentAuthContext } from "./types.ts";

export interface ImChannelServiceOptions {
  fetchImpl?: typeof fetch;
  secretEncryptionKey?: string;
  allowPrivateApiHosts?: boolean;
}

const VALID_PLATFORMS: ImChannelPlatform[] = ["feishu", "dingtalk", "wecom"];

function safeEqualToken(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export class ImChannelService {
  private readonly host: RossyService;
  private readonly cipher: CoordinatorSecretCipher;
  private readonly fetchImpl: typeof fetch;
  private readonly allowPrivateApiHosts: boolean;
  private readonly adapters: Record<ImChannelPlatform, ImChannelAdapter>;
  private unsubscribeBroadcast: (() => void) | undefined;
  private readonly activeOutboundTasks = new Set<Promise<unknown>>();

  constructor(host: RossyService, options: ImChannelServiceOptions = {}) {
    this.host = host;
    this.cipher = new CoordinatorSecretCipher({
      dbDir: host.store.dbDir,
      ...(options.secretEncryptionKey ? { envSecret: options.secretEncryptionKey } : {}),
    });
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.allowPrivateApiHosts =
      options.allowPrivateApiHosts ??
      (options.fetchImpl !== undefined || !host.publicSignupEnabled);
    this.adapters = {
      feishu: new FeishuChannelAdapter(),
      dingtalk: new DingTalkChannelAdapter(),
      wecom: new WeComChannelAdapter(),
    };
  }

  private get store(): RossyStore {
    return this.host.store;
  }

  private get realtime(): RealtimeHub {
    return this.host.realtime;
  }

  start(): void {
    this.unsubscribeBroadcast?.();
    this.unsubscribeBroadcast = this.realtime.onBroadcast((msg) => {
      const task = this.handleBroadcastEvent(msg).catch(() => {
        // Never allow IM notification errors to disrupt core SSE realtime hub.
      });
      this.activeOutboundTasks.add(task);
      void task.finally(() => {
        this.activeOutboundTasks.delete(task);
      });
    });
  }

  dispose(): void {
    this.unsubscribeBroadcast?.();
    this.unsubscribeBroadcast = undefined;
  }

  /** Test helper to await all in-flight asynchronous outbound card deliveries. */
  async flushOutboundForTests(): Promise<void> {
    while (this.activeOutboundTasks.size > 0) {
      await Promise.allSettled(Array.from(this.activeOutboundTasks));
    }
  }

  private decryptOptional(enc?: string): string | undefined {
    if (!enc || !enc.trim()) return undefined;
    try {
      return this.cipher.decrypt(enc);
    } catch {
      return undefined;
    }
  }

  private buildRuntimeContext(stored: StoredProjectImIntegration): ImIntegrationRuntimeContext {
    const appSecret = this.decryptOptional(stored.appSecretEnc) ?? "";
    const verificationToken = this.decryptOptional(stored.verificationTokenEnc);
    const encryptKey = this.decryptOptional(stored.encryptKeyEnc);
    const pubBase = this.host.access.buildNodeDeepLink(stored.projectId)?.split("?")[0];
    return {
      integrationId: stored.id,
      workspaceId: stored.workspaceId,
      projectId: stored.projectId,
      platform: stored.platform,
      name: stored.name,
      appId: stored.appId,
      appSecret,
      ...(stored.agentId ? { agentId: stored.agentId } : {}),
      ...(stored.defaultChatId ? { defaultChatId: stored.defaultChatId } : {}),
      ...(stored.apiBaseUrl ? { apiBaseUrl: stored.apiBaseUrl } : {}),
      ...(verificationToken ? { verificationToken } : {}),
      ...(encryptKey ? { encryptKey } : {}),
      callbackToken: stored.callbackToken,
      ...(pubBase ? { publicBaseUrl: pubBase } : {}),
      webhookPolicy: {
        allowPrivateHosts:
          this.allowPrivateApiHosts || this.host.access.webhookPolicy().allowPrivateHosts,
      },
      fetchImpl: this.fetchImpl,
    };
  }

  sanitizeIntegration(
    stored: StoredProjectImIntegration,
    canSeeFullCallback: boolean,
  ): ProjectImAppIntegration {
    const tokenPart = canSeeFullCallback ? stored.callbackToken : "••••••";
    return {
      id: stored.id,
      projectId: stored.projectId,
      workspaceId: stored.workspaceId,
      platform: stored.platform,
      name: stored.name,
      enabled: stored.enabled,
      appId: stored.appId,
      ...(stored.agentId ? { agentId: stored.agentId } : {}),
      ...(stored.defaultChatId ? { defaultChatId: stored.defaultChatId } : {}),
      ...(stored.apiBaseUrl ? { apiBaseUrl: stored.apiBaseUrl } : {}),
      hasAppSecret: Boolean(stored.appSecretEnc),
      hasVerificationToken: Boolean(stored.verificationTokenEnc),
      hasEncryptKey: Boolean(stored.encryptKeyEnc),
      ...(stored.secretHint ? { secretHint: stored.secretHint } : {}),
      callbackPath: `/api/v1/integrations/im/${stored.platform}/${stored.id}/callback?token=${tokenPart}`,
      enableInteractiveCards: stored.enableInteractiveCards,
      enableInboundIntake: stored.enableInboundIntake,
      enableCloudDocSync: stored.enableCloudDocSync,
      ...(stored.lastInboundAt ? { lastInboundAt: stored.lastInboundAt } : {}),
      ...(stored.lastOutboundAt ? { lastOutboundAt: stored.lastOutboundAt } : {}),
      ...(stored.lastStatus ? { lastStatus: stored.lastStatus } : {}),
      ...(stored.lastError ? { lastError: stored.lastError } : {}),
      createdByMemberId: stored.createdByMemberId,
      createdAt: stored.createdAt,
      updatedAt: stored.updatedAt,
    };
  }

  listProjectIntegrations(
    projectId: string,
    viewerMemberId?: string,
  ): ProjectImAppIntegration[] {
    const project = this.store.getProject(projectId);
    const viewer = viewerMemberId ? this.store.getMember(viewerMemberId) : undefined;
    const isAdmin = Boolean(!viewer || (project && isProjectAdmin(project, viewer)));
    return this.store
      .listProjectImIntegrations(projectId)
      .map((item) =>
        this.sanitizeIntegration(
          item,
          Boolean(isAdmin || (viewer && item.createdByMemberId === viewer.id)),
        ),
      );
  }

  createProjectImIntegration(
    auth: AgentAuthContext,
    projectId: string,
    input: {
      platform: ImChannelPlatform;
      name: string;
      appId: string;
      appSecret: string;
      agentId?: string;
      defaultChatId?: string;
      apiBaseUrl?: string;
      verificationToken?: string;
      encryptKey?: string;
      enableInteractiveCards?: boolean;
      enableInboundIntake?: boolean;
      enableCloudDocSync?: boolean;
      enabled?: boolean;
    },
  ): ProjectImAppIntegration {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可配置双向企业 IM 应用集成", 403);
    }
    if (!VALID_PLATFORMS.includes(input.platform)) {
      throw this.host.access.httpError("不支持的企业 IM 平台，仅支持 feishu / dingtalk / wecom", 400);
    }
    const cleanName = input.name.trim();
    const cleanAppId = input.appId.trim();
    const cleanSecret = input.appSecret.trim();
    if (!cleanName || !cleanAppId || !cleanSecret) {
      throw this.host.access.httpError("请填写通道名称、应用 App ID / CorpID 与应用密钥", 400);
    }
    let cleanBaseUrl: string | undefined;
    if (input.apiBaseUrl?.trim()) {
      cleanBaseUrl = input.apiBaseUrl.trim().replace(/\/+$/, "");
      const urlErr = validateWebhookUrl(cleanBaseUrl, {
        allowPrivateHosts: this.allowPrivateApiHosts,
      });
      if (urlErr) throw this.host.access.httpError(urlErr, 400);
    }

    const now = new Date().toISOString();
    const wsId = project.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(auth.memberId);
    const verificationToken = input.verificationToken?.trim();
    const encryptKey = input.encryptKey?.trim();
    const stored: StoredProjectImIntegration = {
      id: `im_${input.platform}_${randomUUID().slice(0, 8)}`,
      workspaceId: wsId,
      projectId,
      platform: input.platform,
      name: cleanName.slice(0, 80),
      enabled: input.enabled ?? true,
      appId: cleanAppId.slice(0, 120),
      ...(input.agentId?.trim() ? { agentId: input.agentId.trim().slice(0, 120) } : {}),
      ...(input.defaultChatId?.trim()
        ? { defaultChatId: input.defaultChatId.trim().slice(0, 160) }
        : {}),
      ...(cleanBaseUrl ? { apiBaseUrl: cleanBaseUrl } : {}),
      appSecretEnc: this.cipher.encrypt(cleanSecret),
      secretHint: maskApiKeyHint(cleanSecret),
      ...(verificationToken
        ? { verificationTokenEnc: this.cipher.encrypt(verificationToken) }
        : {}),
      ...(encryptKey ? { encryptKeyEnc: this.cipher.encrypt(encryptKey) } : {}),
      callbackToken: randomBytes(16).toString("hex"),
      enableInteractiveCards: input.enableInteractiveCards ?? true,
      enableInboundIntake: input.enableInboundIntake ?? true,
      enableCloudDocSync:
        input.enableCloudDocSync ?? (input.platform === "feishu"),
      createdByMemberId: auth.memberId,
      createdAt: now,
      updatedAt: now,
    };

    this.store.upsertProjectImIntegration(stored);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "im_integration.created", integrationId: stored.id },
    });
    return this.sanitizeIntegration(stored, true);
  }

  updateProjectImIntegration(
    auth: AgentAuthContext,
    projectId: string,
    integrationId: string,
    input: {
      name?: string;
      enabled?: boolean;
      appId?: string;
      appSecret?: string;
      agentId?: string;
      defaultChatId?: string;
      apiBaseUrl?: string;
      verificationToken?: string;
      clearVerificationToken?: boolean;
      encryptKey?: string;
      clearEncryptKey?: boolean;
      enableInteractiveCards?: boolean;
      enableInboundIntake?: boolean;
      enableCloudDocSync?: boolean;
    },
  ): ProjectImAppIntegration {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可修改企业 IM 集成配置", 403);
    }
    const existing = this.store.getProjectImIntegration(integrationId);
    if (!existing || existing.projectId !== projectId) {
      throw this.host.access.httpError("企业 IM 集成配置不存在", 404);
    }

    let nextBaseUrl = existing.apiBaseUrl;
    if (typeof input.apiBaseUrl === "string") {
      const trimmed = input.apiBaseUrl.trim().replace(/\/+$/, "");
      if (!trimmed) {
        nextBaseUrl = undefined;
      } else {
        const urlErr = validateWebhookUrl(trimmed, {
          allowPrivateHosts: this.allowPrivateApiHosts,
        });
        if (urlErr) throw this.host.access.httpError(urlErr, 400);
        nextBaseUrl = trimmed;
      }
    }

    const nextSecretEnc =
      typeof input.appSecret === "string" && input.appSecret.trim()
        ? this.cipher.encrypt(input.appSecret.trim())
        : existing.appSecretEnc;
    const nextSecretHint =
      typeof input.appSecret === "string" && input.appSecret.trim()
        ? maskApiKeyHint(input.appSecret.trim())
        : existing.secretHint;
    const nextVerifyEnc = input.clearVerificationToken
      ? undefined
      : typeof input.verificationToken === "string" && input.verificationToken.trim()
        ? this.cipher.encrypt(input.verificationToken.trim())
        : existing.verificationTokenEnc;
    const nextEncryptEnc = input.clearEncryptKey
      ? undefined
      : typeof input.encryptKey === "string" && input.encryptKey.trim()
        ? this.cipher.encrypt(input.encryptKey.trim())
        : existing.encryptKeyEnc;

    const nextAgentId =
      typeof input.agentId === "string"
        ? input.agentId.trim() || undefined
        : existing.agentId;
    const nextDefaultChat =
      typeof input.defaultChatId === "string"
        ? input.defaultChatId.trim() || undefined
        : existing.defaultChatId;

    const updated: StoredProjectImIntegration = {
      ...existing,
      name:
        typeof input.name === "string" && input.name.trim()
          ? input.name.trim().slice(0, 80)
          : existing.name,
      enabled: typeof input.enabled === "boolean" ? input.enabled : existing.enabled,
      appId:
        typeof input.appId === "string" && input.appId.trim()
          ? input.appId.trim().slice(0, 120)
          : existing.appId,
      appSecretEnc: nextSecretEnc,
      ...(nextSecretHint ? { secretHint: nextSecretHint } : {}),
      ...(nextAgentId ? { agentId: nextAgentId } : {}),
      ...(nextDefaultChat ? { defaultChatId: nextDefaultChat } : {}),
      ...(nextBaseUrl ? { apiBaseUrl: nextBaseUrl } : {}),
      ...(nextVerifyEnc ? { verificationTokenEnc: nextVerifyEnc } : {}),
      ...(nextEncryptEnc ? { encryptKeyEnc: nextEncryptEnc } : {}),
      enableInteractiveCards:
        typeof input.enableInteractiveCards === "boolean"
          ? input.enableInteractiveCards
          : existing.enableInteractiveCards,
      enableInboundIntake:
        typeof input.enableInboundIntake === "boolean"
          ? input.enableInboundIntake
          : existing.enableInboundIntake,
      enableCloudDocSync:
        typeof input.enableCloudDocSync === "boolean"
          ? input.enableCloudDocSync
          : existing.enableCloudDocSync,
      updatedAt: new Date().toISOString(),
    };
    if (!nextAgentId) delete updated.agentId;
    if (!nextDefaultChat) delete updated.defaultChatId;
    if (!nextBaseUrl) delete updated.apiBaseUrl;
    if (!nextVerifyEnc) delete updated.verificationTokenEnc;
    if (!nextEncryptEnc) delete updated.encryptKeyEnc;

    this.store.upsertProjectImIntegration(updated);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "im_integration.updated", integrationId },
    });
    return this.sanitizeIntegration(updated, true);
  }

  deleteProjectImIntegration(
    auth: AgentAuthContext,
    projectId: string,
    integrationId: string,
  ): { ok: true } {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可删除企业 IM 集成配置", 403);
    }
    const existing = this.store.getProjectImIntegration(integrationId);
    if (!existing || existing.projectId !== projectId) {
      throw this.host.access.httpError("企业 IM 集成配置不存在", 404);
    }
    this.store.deleteProjectImIntegration(integrationId);
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "im_integration.deleted", integrationId },
    });
    return { ok: true };
  }

  async testProjectImIntegration(
    auth: AgentAuthContext,
    projectId: string,
    integrationId: string,
  ): Promise<{ ok: boolean; detail: string }> {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可测试企业 IM 集成", 403);
    }
    const existing = this.store.getProjectImIntegration(integrationId);
    if (!existing || existing.projectId !== projectId) {
      throw this.host.access.httpError("企业 IM 集成配置不存在", 404);
    }
    const ctx = this.buildRuntimeContext(existing);
    const adapter = this.adapters[existing.platform];
    const result = await adapter.testConnection(ctx);
    const now = new Date().toISOString();
    this.store.updateProjectImIntegrationTelemetry(existing.id, {
      lastOutboundAt: now,
      lastStatus: result.ok ? "ok" : "error",
      lastError: result.ok ? null : result.detail,
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      projectId,
      data: { reason: "im_integration.tested", integrationId },
    });
    return result;
  }

  // ---- Workspace Member IM Identity Bindings ----

  listVisibleImBindingsForViewer(
    workspaceId: string,
    viewerMemberId?: string,
    platform?: ImChannelPlatform,
  ): MemberImIdentityBinding[] {
    const all = this.store.listMemberImBindingsForWorkspace(workspaceId, platform);
    if (!viewerMemberId) return all;
    const viewer = this.store.getMember(viewerMemberId);
    if (isWorkspaceAdmin(viewer)) return all;
    return all.filter((b) => b.memberId === viewerMemberId);
  }

  listWorkspaceImBindings(
    auth: AgentAuthContext,
    platform?: ImChannelPlatform,
  ): MemberImIdentityBinding[] {
    const wsId = this.host.access.resolveWorkspaceIdForMember(auth.memberId);
    return this.listVisibleImBindingsForViewer(wsId, auth.memberId, platform);
  }

  upsertWorkspaceImBinding(
    auth: AgentAuthContext,
    input: {
      memberId: string;
      platform: ImChannelPlatform;
      externalUserId: string;
      externalEmail?: string;
      externalDisplayName?: string;
    },
  ): MemberImIdentityBinding {
    if (!VALID_PLATFORMS.includes(input.platform)) {
      throw this.host.access.httpError("不支持的平台，仅支持 feishu / dingtalk / wecom", 400);
    }
    const wsId = this.host.access.resolveWorkspaceIdForMember(auth.memberId);
    const actor = this.store.getMember(auth.memberId);
    const target = this.store.getMember(input.memberId);
    if (!target || (target.workspaceId && target.workspaceId !== wsId)) {
      throw this.host.access.httpError("目标成员不属于当前工作空间", 404);
    }
    const isSelf = target.id === auth.memberId;
    const actorIsWsAdmin = isWorkspaceAdmin(actor);
    if (!isSelf && !actorIsWsAdmin) {
      throw this.host.access.httpError("仅本人或工作空间管理员可管理其他成员的企业 IM 账号绑定", 403);
    }
    const cleanExternalId = input.externalUserId.trim().slice(0, 160);
    if (!cleanExternalId) {
      throw this.host.access.httpError("请填写外部平台成员 ID（如飞书 open_id / 钉钉 staffId / 企微 UserID）", 400);
    }
    // Anti-IDOR guard: a non-workspace-admin may NEVER steal an externalUserId already bound to another member.
    const existingByExternal = this.store.findMemberImBindingByExternalUser(
      wsId,
      input.platform,
      cleanExternalId,
    );
    if (existingByExternal && existingByExternal.memberId !== target.id && !actorIsWsAdmin) {
      throw this.host.access.httpError(
        "该外部平台成员 ID 已被工作空间内其他成员绑定，请联系工作空间管理员核实后处理",
        409,
      );
    }
    const now = new Date().toISOString();
    // Replace any stale previous external ID for the same (workspace, member, platform)
    this.store.deleteMemberImBindingsForMemberPlatform(
      wsId,
      target.id,
      input.platform,
      cleanExternalId,
    );
    const binding = this.store.upsertMemberImBinding({
      id: `imb_${randomUUID().slice(0, 10)}`,
      workspaceId: wsId,
      memberId: target.id,
      platform: input.platform,
      externalUserId: cleanExternalId,
      ...(input.externalEmail?.trim()
        ? { externalEmail: input.externalEmail.trim().toLowerCase() }
        : target.email
          ? { externalEmail: target.email.toLowerCase() }
          : {}),
      ...(input.externalDisplayName?.trim()
        ? { externalDisplayName: input.externalDisplayName.trim().slice(0, 80) }
        : { externalDisplayName: target.displayName }),
      boundBy: isSelf ? "self_manual" : "admin_manual",
      createdAt: now,
      updatedAt: now,
    });
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: wsId,
      data: { reason: "im_binding.updated", bindingId: binding.id },
    });
    return binding;
  }

  deleteWorkspaceImBinding(auth: AgentAuthContext, bindingId: string): { ok: true } {
    const wsId = this.host.access.resolveWorkspaceIdForMember(auth.memberId);
    const existing = this.store.getMemberImBinding(bindingId);
    if (!existing || existing.workspaceId !== wsId) {
      throw this.host.access.httpError("成员 IM 绑定不存在", 404);
    }
    const actor = this.store.getMember(auth.memberId);
    const isSelf = existing.memberId === auth.memberId;
    if (!isSelf && !isWorkspaceAdmin(actor)) {
      throw this.host.access.httpError("仅本人或工作空间管理员可解除此绑定", 403);
    }
    this.store.deleteMemberImBinding(bindingId);
    this.realtime.broadcast({
      event: "snapshot.changed",
      workspaceId: wsId,
      data: { reason: "im_binding.deleted", bindingId },
    });
    return { ok: true };
  }

  async autoMatchImBindingsByEmail(
    auth: AgentAuthContext,
    projectId: string,
    integrationId?: string,
  ): Promise<{ matchedCount: number; bindings: MemberImIdentityBinding[] }> {
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isWorkspaceAdmin(actor)) {
      throw this.host.access.httpError("仅工作空间管理员可执行全员邮箱自动匹配", 403);
    }
    const integrations = this.store
      .listProjectImIntegrations(projectId)
      .filter((i) => i.enabled && (!integrationId || i.id === integrationId));
    if (integrations.length === 0) {
      throw this.host.access.httpError("当前项目尚未启用任何企业 IM 应用集成", 400);
    }
    const wsId = project.workspaceId ?? this.host.access.resolveWorkspaceIdForMember(auth.memberId);
    const members = this.store.listMembersForWorkspace(wsId).filter((m) => Boolean(m.email));
    const created: MemberImIdentityBinding[] = [];

    for (const item of integrations) {
      const adapter = this.adapters[item.platform];
      if (!adapter.resolveExternalUserByEmail) continue;
      const ctx = this.buildRuntimeContext(item);
      for (const m of members) {
        if (!m.email) continue;
        const existing = this.store.findMemberImBindingForMember(wsId, m.id, item.platform);
        if (existing) continue;
        const extId = await adapter.resolveExternalUserByEmail(ctx, m.email);
        if (!extId) continue;
        const now = new Date().toISOString();
        const saved = this.store.upsertMemberImBinding({
          id: `imb_${randomUUID().slice(0, 10)}`,
          workspaceId: wsId,
          memberId: m.id,
          platform: item.platform,
          externalUserId: extId,
          externalEmail: m.email.toLowerCase(),
          externalDisplayName: m.displayName,
          boundBy: "auto_email",
          createdAt: now,
          updatedAt: now,
        });
        created.push(saved);
      }
    }

    if (created.length > 0) {
      this.realtime.broadcast({
        event: "snapshot.changed",
        workspaceId: wsId,
        projectId,
        data: { reason: "im_binding.auto_matched", count: created.length },
      });
    }
    return {
      matchedCount: created.length,
      bindings: this.store.listMemberImBindingsForWorkspace(wsId),
    };
  }

  // ---- Feishu Cloud Doc (Docx / Wiki) -> Versioned Markdown Snapshot Handoff ----

  findActiveFeishuDocIntegration(
    projectId: string,
    integrationId?: string,
  ): StoredProjectImIntegration | undefined {
    return this.store
      .listProjectImIntegrations(projectId)
      .find(
        (i) =>
          i.enabled &&
          i.platform === "feishu" &&
          i.enableCloudDocSync &&
          (!integrationId || i.id === integrationId),
      );
  }

  async syncFeishuDocArtifact(input: {
    auth: AgentAuthContext;
    nodeId: string;
    docUrl: string;
    title?: string;
    logicalKey?: string;
    role?: ArtifactRole;
    summary?: string;
    contractHighlights?: string[];
    handoffToMemberIds?: string[];
    integrationId?: string;
    uploadedByAgentId?: string;
  }): Promise<{
    node: StoredWorkNode;
    artifact: ArtifactRef;
    syncedChars: number;
    docToken: string;
    revisionId?: string;
  }> {
    const node = this.host.access.assertCanAccessNode(input.auth, input.nodeId);
    const integration = this.findActiveFeishuDocIntegration(node.projectId, input.integrationId);
    if (!integration) {
      throw this.host.access.httpError(
        "当前项目尚未启用支持云文档同步的飞书自建应用集成，请先在设置中心配置飞书应用",
        400,
      );
    }
    const ctx = this.buildRuntimeContext(integration);
    const feishu = this.adapters.feishu;
    const doc = await feishu.fetchCloudDocumentMarkdown!(ctx, input.docUrl);
    const now = new Date().toISOString();
    const cleanTitle = input.title?.trim() || doc.title;
    const logicalKey = input.logicalKey?.trim() || `feishu-${doc.docToken}`;
    const safeBase = cleanTitle.replace(/[/\\?%*:|"<>]/g, "_").slice(0, 80) || `feishu-${doc.docToken}`;
    const fileName = safeBase.toLowerCase().endsWith(".md") ? safeBase : `${safeBase}.md`;

    const added = this.host.handoff.addNodeArtifact({
      nodeId: node.id,
      mode: "markdown",
      title: cleanTitle,
      fileName,
      content: doc.markdown,
      ...(input.role ? { role: input.role } : {}),
      logicalKey,
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.contractHighlights ? { contractHighlights: input.contractHighlights } : {}),
      ...(input.handoffToMemberIds ? { handoffToMemberIds: input.handoffToMemberIds } : {}),
      uploadedByMemberId: input.auth.memberId,
      ...(input.uploadedByAgentId ? { uploadedByAgentId: input.uploadedByAgentId } : {}),
      providerOverride: "feishu",
      sourceUrl: doc.sourceUrl,
      externalDocToken: doc.docToken,
      ...(doc.revisionId ? { externalRevision: doc.revisionId } : {}),
      lastSyncedAt: now,
    });

    this.store.updateProjectImIntegrationTelemetry(integration.id, {
      lastOutboundAt: now,
      lastStatus: "ok",
      lastError: null,
    });

    return {
      node: added.node,
      artifact: added.artifact,
      syncedChars: doc.markdown.length,
      docToken: doc.docToken,
      ...(doc.revisionId ? { revisionId: doc.revisionId } : {}),
    };
  }

  async resyncFeishuDocArtifact(
    auth: AgentAuthContext,
    nodeId: string,
    artifactId: string,
  ): Promise<{
    node: StoredWorkNode;
    artifact: ArtifactRef;
    syncedChars: number;
    docToken: string;
    revisionId?: string;
  }> {
    const node = this.host.access.assertCanAccessNode(auth, nodeId);
    const targetArt = node.artifactRefs.find((a) => a.id === artifactId);
    if (!targetArt) {
      throw this.host.access.httpError("目标交付物不存在", 404);
    }
    const sourceUrl = targetArt.sourceUrl ?? (targetArt.uri.startsWith("http") ? targetArt.uri : "");
    if (!sourceUrl || !parseFeishuDocUrl(sourceUrl)) {
      throw this.host.access.httpError("该交付物未关联可同步的飞书云文档 /docx/ 或 /wiki/ 链接", 400);
    }
    return this.syncFeishuDocArtifact({
      auth,
      nodeId: node.id,
      docUrl: sourceUrl,
      title: targetArt.title,
      ...(targetArt.logicalKey ? { logicalKey: targetArt.logicalKey } : {}),
      ...(targetArt.role ? { role: targetArt.role } : {}),
      ...(targetArt.handoffToMemberIds ? { handoffToMemberIds: targetArt.handoffToMemberIds } : {}),
    });
  }

  // ---- Outbound Event-Driven Interactive Card Delivery ----

  private listEligibleAgentsForCollaboration(
    workspaceId: string,
    memberId: string,
    projectId: string,
  ) {
    return this.store
      .listAgentsForWorkspace(workspaceId)
      .filter((agent) => canReceiveGrant(agent, memberId, projectId, "collaboration"));
  }

  private requiresItemizedAcceptance(brief: {
    businessRequestId?: string;
    checklist: Array<{ status: string; previous?: unknown }>;
  }): boolean {
    const hasPending = brief.checklist.some((item) => item.status === "pending");
    return (
      hasPending &&
      (Boolean(brief.businessRequestId) || brief.checklist.some((item) => Boolean(item.previous)))
    );
  }

  private async handleBroadcastEvent(msg: RealtimeMessage): Promise<void> {
    if (!msg.projectId) return;
    const integrations = this.store
      .listProjectImIntegrations(msg.projectId)
      .filter((i) => i.enabled && i.enableInteractiveCards);
    if (integrations.length === 0) return;

    const project = this.store.getProject(msg.projectId);
    if (!project) return;
    const wsId = project.workspaceId ?? "ws_default";

    if (msg.event === "request.created") {
      const requestId = typeof msg.data.requestId === "string" ? msg.data.requestId : "";
      const reqItem = requestId ? this.store.findRequestThreadItem(requestId) : undefined;
      if (reqItem?.request?.intent === "handoff" && reqItem.request.handoffDecision === "pending") {
        const node = this.store.getNode(reqItem.nodeId);
        if (node) {
          const author = this.store.getMember(reqItem.authorMemberId);
          const modeLabel =
            (reqItem.request.handoffMode ?? "replace_primary") === "replace_primary"
              ? "移交主责"
              : "加入共同交付";
          const linkUrl = this.host.access.buildNodeDeepLink(project.id, node.id);
          for (const targetMemberId of reqItem.request.targetMemberIds) {
            if (!targetMemberId || targetMemberId === reqItem.authorMemberId) continue;
            await this.deliverDmCardToMember(integrations, wsId, targetMemberId, {
              cardKind: "handoff_invite",
              targetEntityId: requestId,
              projectId: project.id,
              projectName: project.name,
              nodeId: node.id,
              nodeTitle: node.title,
              title: `收到任务接手邀请（${modeLabel}）`,
              headline: `${author?.displayName ?? "队友"} 邀请你${modeLabel}“${node.title}”`,
              summary: reqItem.body.slice(0, 260),
              metaLines: [
                `方式：${modeLabel}${reqItem.request.retainPreviousOwner ? "（原负责人保留共同交付）" : "（接手后由你作为当前主责）"}`,
                "注：确认接手仅变更任务责任人，不会自动授权你的个人 Agent 读取任何材料。",
              ],
              tone: "wait",
              ...(linkUrl ? { linkUrl } : {}),
              buttons: [
                {
                  label: "接受接手",
                  action: "accept_handoff",
                  targetId: requestId,
                  dispatchCardId: "",
                  style: "primary",
                },
                {
                  label: "暂不接手",
                  action: "decline_handoff",
                  targetId: requestId,
                  dispatchCardId: "",
                  style: "default",
                },
              ],
            });
          }
        }
      }
      return;
    }

    if (msg.event === "artifact.handoff_delivered") {
      const dispatchIds = Array.isArray(msg.data.dispatchIds)
        ? msg.data.dispatchIds.map(String)
        : [];
      for (const dispatchId of dispatchIds) {
        const dsp = this.store.getAgentDispatch(dispatchId);
        if (!dsp || dsp.status !== "awaiting_consent") continue;
        const sender = this.store.getMember(dsp.senderMemberId);
        const targetNode = this.store.getNode(dsp.nodeId);
        const linkUrl = this.host.access.buildNodeDeepLink(project.id, dsp.nodeId);
        const eligibleAgents = this.listEligibleAgentsForCollaboration(
          wsId,
          dsp.recipientMemberId,
          project.id,
        );
        const canQuickApprove = eligibleAgents.length === 1;
        const guidance =
          eligibleAgents.length >= 2
            ? "你绑定了多个个人 Agent，请前往 Rossy 选择 Agent 授权。"
            : eligibleAgents.length === 0
              ? "当前暂无可接收此项目交接的个人 Agent，请前往 Rossy 选择 Agent 授权或直接查看。"
              : "";
        const summary = canQuickApprove
          ? dsp.summary || "点击下方按钮同意后，你的个人 Agent 将在下一次对话中零复制自动读取完整正文。"
          : [dsp.summary, guidance].filter(Boolean).join("\n");
        const buttons: UnifiedImCardSpec["buttons"] = canQuickApprove
          ? [
              {
                label: "同意并推给 Agent",
                action: "approve_dispatch",
                targetId: dsp.id,
                dispatchCardId: "",
                style: "primary",
              },
              {
                label: "暂不需要",
                action: "dismiss_dispatch",
                targetId: dsp.id,
                dispatchCardId: "",
                style: "default",
              },
            ]
          : [
              {
                label: "暂不需要",
                action: "dismiss_dispatch",
                targetId: dsp.id,
                dispatchCardId: "",
                style: "default",
              },
            ];
        await this.deliverDmCardToMember(integrations, wsId, dsp.recipientMemberId, {
          cardKind: "handoff_consent",
          targetEntityId: dsp.id,
          projectId: project.id,
          projectName: project.name,
          nodeId: dsp.nodeId,
          nodeTitle: targetNode?.title ?? dsp.title,
          title: "AI 交接文档待本人同意",
          headline: `${sender?.displayName ?? dsp.senderMemberId} 交付了 ${dsp.title} (v${dsp.artifactVersion ?? 1})`,
          summary,
          metaLines: [
            `项目：${project.name}`,
            `承接节点：${targetNode?.title ?? dsp.nodeId}`,
            canQuickApprove ? `接收 Agent：${eligibleAgents[0]!.name}` : "前往 Rossy 选择 Agent 授权",
          ],
          ...(linkUrl ? { linkUrl } : {}),
          tone: "wait",
          buttons,
        });
      }
      return;
    }

    if (msg.event === "draft.created") {
      const draftId = typeof msg.data.draftId === "string" ? msg.data.draftId : "";
      if (!draftId) return;
      const draft = this.store.getDraft(draftId);
      if (!draft || draft.status !== "pending_owner") return;
      const node = this.store.getNode(draft.nodeId);
      const agent = this.store.getAgent(draft.agentId);
      const linkUrl = this.host.access.buildNodeDeepLink(project.id, draft.nodeId);
      const hasQuestions = draft.questionsForOwner.length > 0;
      const preview = (draft.proposedReplyBody ?? "").trim().slice(0, 180);
      await this.deliverDmCardToMember(integrations, wsId, draft.ownerMemberId, {
        cardKind: "private_draft",
        targetEntityId: draft.id,
        projectId: project.id,
        projectName: project.name,
        nodeId: draft.nodeId,
        nodeTitle: node?.title ?? draft.nodeId,
        title: "待本人预审草稿（仅你可见）",
        headline: `${agent?.name ?? draft.agentId} 提交了 ${node?.title ?? draft.nodeId} 的回复草稿`,
        summary: hasQuestions
          ? `Agent 有 ${draft.questionsForOwner.length} 个问题需先确认：${draft.questionsForOwner[0]}`
          : preview || "草稿已就绪，确认后将以你的名义公开发布到节点讨论区。",
        metaLines: [
          `项目：${project.name}`,
          `完成度：${draft.completionPercent ?? 0}%`,
        ],
        ...(linkUrl ? { linkUrl } : {}),
        tone: "wait",
        buttons: hasQuestions
          ? [
              {
                label: "丢弃草稿",
                action: "dismiss_draft",
                targetId: draft.id,
                dispatchCardId: "",
                style: "default",
              },
            ]
          : [
              {
                label: "确认公开发布",
                action: "approve_draft",
                targetId: draft.id,
                dispatchCardId: "",
                style: "primary",
              },
              {
                label: "丢弃草稿",
                action: "dismiss_draft",
                targetId: draft.id,
                dispatchCardId: "",
                style: "default",
              },
            ],
      });
      return;
    }

    if (msg.event === "elicitation.opened") {
      const elicitationId =
        typeof msg.data.elicitationId === "string" ? msg.data.elicitationId : "";
      if (!elicitationId) return;
      const el = this.store.getElicitation(elicitationId);
      if (!el || el.status !== "open") return;
      const node = this.store.getNode(el.nodeId);
      if (!node || node.groupVisibility === "group_only") return; // Privacy boundary: never leak group_only to group chat
      const linkUrl = this.host.access.buildNodeDeepLink(project.id, node.id);
      const buttons: UnifiedImCardSpec["buttons"] = [
        {
          label: "我来认领",
          action: "claim_elicitation",
          targetId: el.id,
          dispatchCardId: "",
          style: "primary",
        },
      ];
      const recommendedCandidates = el.candidates.filter(
        (c) => c.verdict === "mine" || c.verdict === "partial",
      );
      if (recommendedCandidates.length > 0) {
        buttons.push({
          label: `按建议指派 (${recommendedCandidates.length} 人)`,
          action: "assign_recommended",
          targetId: el.id,
          dispatchCardId: "",
          style: "default",
        });
      }
      await this.deliverGroupCard(integrations, {
        cardKind: "elicitation",
        targetEntityId: el.id,
        projectId: project.id,
        projectName: project.name,
        nodeId: node.id,
        nodeTitle: node.title,
        title: "统一归属澄清待确认",
        headline: el.question,
        summary: `节点 ${node.title} 经静默分诊后需确认负责人，点击下方按钮即可原地完成分派。`,
        metaLines: [`项目：${project.name}`, `节点：${node.title}`],
        ...(linkUrl ? { linkUrl } : {}),
        tone: "wait",
        buttons,
      });
      return;
    }

    if (msg.event === "coordinator.proposal_created") {
      const proposalId = typeof msg.data.proposalId === "string" ? msg.data.proposalId : "";
      if (!proposalId) return;
      const proposal = this.store.getCoordinatorProposal(proposalId);
      if (!proposal || proposal.status !== "pending") return;

      // Phase 2: Decision Matrix card (Option A vs Option B) delivered to involved members
      if (
        proposal.kind === "negotiation_decision_matrix" &&
        (proposal.actionPayload.decisionOptions?.length ?? 0) > 0
      ) {
        const options = proposal.actionPayload.decisionOptions!;
        const firstNodeId = proposal.relatedNodeIds[0] ?? "";
        const firstNode = firstNodeId ? this.store.getNode(firstNodeId) : undefined;
        const linkUrl = this.host.access.buildNodeDeepLink(project.id, firstNodeId || undefined);
        const optionLines = options
          .slice(0, 3)
          .map((opt) => `• ${opt.label}（${opt.proposedByAgentName}）：${opt.summary.slice(0, 90)}`)
          .join("\n");
        const buttons: UnifiedImCardSpec["buttons"] = [
          ...options.slice(0, 2).map((opt, idx) => ({
            label: `采用${opt.label.slice(0, 8)}`,
            action: "choose_decision_option" as const,
            targetId: proposal.id,
            dispatchCardId: "",
            style: idx === 0 ? ("primary" as const) : ("default" as const),
            extra: { optionId: opt.optionId },
          })),
          {
            label: "忽略",
            action: "dismiss_proposal" as const,
            targetId: proposal.id,
            dispatchCardId: "",
            style: "default" as const,
          },
        ];
        const recipients = Array.from(new Set(proposal.targetMemberIds));
        for (const mid of recipients) {
          await this.deliverDmCardToMember(integrations, wsId, mid, {
            cardKind: "steward_steering",
            targetEntityId: proposal.id,
            projectId: project.id,
            projectName: project.name,
            nodeId: firstNodeId,
            nodeTitle: firstNode?.title ?? project.name,
            title: "多轮协商待拍板（方案对比矩阵）",
            headline: proposal.title,
            summary: optionLines.slice(0, 240),
            metaLines: [
              `项目：${project.name}`,
              `完成 ${proposal.actionPayload.negotiationRoundsCompleted ?? 2} 轮结构化协商，需人工二选一`,
            ],
            ...(linkUrl ? { linkUrl } : {}),
            tone: "collide",
            buttons,
          });
        }
        return;
      }

      const targets = proposal.actionPayload.steeringTargets ?? [];
      for (const st of targets) {
        const targetNode = this.store.getNode(st.targetNodeId);
        const linkUrl = this.host.access.buildNodeDeepLink(project.id, st.targetNodeId);
        const isConsensus = proposal.kind === "negotiation_consensus";
        await this.deliverDmCardToMember(integrations, wsId, st.targetMemberId, {
          cardKind: "steward_steering",
          targetEntityId: proposal.id,
          projectId: project.id,
          projectName: project.name,
          nodeId: st.targetNodeId,
          nodeTitle: targetNode?.title ?? st.targetNodeId,
          title: isConsensus ? "多轮协商已达成共识（待本人签字）" : "协作助手纠偏建议（待本人确认）",
          headline: proposal.title,
          summary: st.suggestedSteeringBody.slice(0, 220),
          metaLines: [`项目：${project.name}`, `目标节点：${targetNode?.title ?? st.targetNodeId}`],
          ...(linkUrl ? { linkUrl } : {}),
          tone: proposal.severity === "urgent" ? "collide" : isConsensus ? "done" : "wait",
          buttons: [
            {
              label: isConsensus ? "签字并推给 Agent" : "确认并推给 Agent",
              action: "approve_steering",
              targetId: proposal.id,
              dispatchCardId: "",
              style: "primary",
            },
            {
              label: "忽略建议",
              action: "dismiss_proposal",
              targetId: proposal.id,
              dispatchCardId: "",
              style: "default",
            },
          ],
        });
      }
      return;
    }

    // Phase 1: Dev 5-second pre-flight card for newly drafted AcceptanceBrief
    if (msg.event === "acceptance_brief.created") {
      const briefId = typeof msg.data.briefId === "string" ? msg.data.briefId : "";
      if (!briefId) return;
      const brief = this.store.getAcceptanceBrief(briefId);
      if (!brief || brief.status !== "draft_dev_review") return;
      const sourceNode = this.store.getNode(brief.sourceNodeId);
      const linkUrl = this.host.access.buildNodeDeepLink(project.id, brief.sourceNodeId);
      const devRecipients = Array.from(
        new Set([brief.authorMemberId, ...(sourceNode?.ownerMemberIds ?? [])]),
      );
      for (const devId of devRecipients) {
        await this.deliverDmCardToMember(integrations, wsId, devId, {
          cardKind: "acceptance_dev_preflight",
          targetEntityId: brief.id,
          projectId: project.id,
          projectName: project.name,
          nodeId: brief.sourceNodeId,
          nodeTitle: sourceNode?.title ?? brief.sourceNodeId,
          title: `验收清单草稿 v${brief.version}（待研发确认发出）`,
          headline: `已为“${sourceNode?.title ?? brief.sourceNodeId}”整理 ${brief.checklist.length} 项非研发验收要点`,
          summary: brief.humanSummary.slice(0, 220),
          metaLines: [
            `项目：${project.name}`,
            `计划投递 ${brief.reviewerMemberIds.length} 位验收方（确认测试环境就绪后再发）`,
          ],
          ...(linkUrl ? { linkUrl } : {}),
          tone: "wait",
          buttons: [
            {
              label: "确认发给验收方",
              action: "send_acceptance_brief",
              targetId: brief.id,
              dispatchCardId: "",
              style: "primary",
            },
          ],
        });
      }
      return;
    }

    // Phase 1: Non-dev 1v1 interactive Acceptance Checklist card
    if (msg.event === "acceptance_brief.sent") {
      const briefId = typeof msg.data.briefId === "string" ? msg.data.briefId : "";
      if (!briefId) return;
      const brief = this.store.getAcceptanceBrief(briefId);
      if (!brief || brief.status !== "awaiting_acceptance") return;
      const sourceNode = this.store.getNode(brief.sourceNodeId);
      const groups = this.store.listGroupsForProject(project.id, false);
      const linkUrl = this.host.access.buildNodeDeepLink(project.id, brief.sourceNodeId);
      const previewItems = brief.checklist
        .slice(0, 4)
        .map((item, idx) => `${idx + 1}. ${item.title}`)
        .join("\n");
      const needsItemized = this.requiresItemizedAcceptance(brief);
      const summaryBody = [
        brief.humanSummary.slice(0, 140),
        previewItems ? `验收要点：\n${previewItems}` : "",
        brief.testEntryUrl ? `测试入口：${brief.testEntryUrl}` : "",
        needsItemized ? "该清单需逐项核验，请前往 Rossy 逐项核验后提交通过。" : "",
      ]
        .filter(Boolean)
        .join("\n")
        .slice(0, 260);

      const acceptanceButtons: UnifiedImCardSpec["buttons"] = needsItemized
        ? [
            {
              label: "有问题打回",
              action: "reject_acceptance",
              targetId: brief.id,
              dispatchCardId: "",
              style: "danger",
            },
          ]
        : [
            {
              label: "全部验收通过",
              action: "approve_acceptance",
              targetId: brief.id,
              dispatchCardId: "",
              style: "primary",
            },
            {
              label: "有问题打回",
              action: "reject_acceptance",
              targetId: brief.id,
              dispatchCardId: "",
              style: "danger",
            },
          ];

      for (const reviewerId of brief.reviewerMemberIds) {
        const viewer = this.store.getMember(reviewerId);
        if (sourceNode && viewer && !canViewNode({ node: sourceNode, project, groups, viewer })) {
          continue;
        }
        await this.deliverDmCardToMember(integrations, wsId, reviewerId, {
          cardKind: "acceptance_review",
          targetEntityId: brief.id,
          projectId: project.id,
          projectName: project.name,
          nodeId: brief.sourceNodeId,
          nodeTitle: sourceNode?.title ?? brief.sourceNodeId,
          title: `研发已交付待验收 (v${brief.version})`,
          headline: `${sourceNode?.title ?? brief.sourceNodeId}（共 ${brief.checklist.length} 项待核验）`,
          summary: summaryBody,
          metaLines: [
            `项目：${project.name}`,
            needsItemized
              ? "前往 Rossy 逐项核验"
              : brief.prRefs.length > 0
                ? `PR #${brief.prRefs[0]!.number}`
                : "研发交付验收",
          ],
          ...(linkUrl ? { linkUrl } : {}),
          tone: "info",
          buttons: acceptanceButtons,
        });
      }
    }
  }

  private async deliverDmCardToMember(
    integrations: StoredProjectImIntegration[],
    workspaceId: string,
    memberId: string,
    specBase: Omit<UnifiedImCardSpec, "dispatchCardId" | "targetType" | "externalTargetId" | "fallbackEmail"> & {
      targetEntityId: string;
    },
  ): Promise<void> {
    const member = this.store.getMember(memberId);
    if (!member) return;
    for (const item of integrations) {
      let binding = this.store.findMemberImBindingForMember(
        workspaceId,
        memberId,
        item.platform,
      );
      const ctx = this.buildRuntimeContext(item);
      const adapter = this.adapters[item.platform];
      // Proactively resolve & bind external user ID by email when missing so DM card clicks
      // immediately recognize the bound member (prevents unclickable fallbackEmail cards).
      if (!binding && member.email && adapter.resolveExternalUserByEmail) {
        const resolvedExtId = await adapter.resolveExternalUserByEmail(ctx, member.email);
        if (resolvedExtId) {
          const conflict = this.store.findMemberImBindingByExternalUser(
            workspaceId,
            item.platform,
            resolvedExtId,
          );
          if (!conflict || conflict.memberId === memberId) {
            const bindNow = new Date().toISOString();
            binding = this.store.upsertMemberImBinding({
              id: `imb_${randomUUID().slice(0, 10)}`,
              workspaceId,
              memberId,
              platform: item.platform,
              externalUserId: resolvedExtId,
              externalEmail: member.email.toLowerCase(),
              externalDisplayName: member.displayName,
              boundBy: "auto_email",
              createdAt: bindNow,
              updatedAt: bindNow,
            });
          }
        }
      }
      const fallbackEmail =
        item.platform === "feishu" && !binding && member.email ? member.email : undefined;
      if (!binding && !fallbackEmail) continue;

      const dispatchCardId = `imcard_${randomBytes(12).toString("hex")}`;
      const card: UnifiedImCardSpec = {
        ...specBase,
        dispatchCardId,
        targetType: "dm",
        externalTargetId: binding?.externalUserId ?? "",
        ...(fallbackEmail ? { fallbackEmail } : {}),
        buttons: specBase.buttons.map((b) => ({ ...b, dispatchCardId })),
      };
      const res = await adapter.sendInteractiveCard(ctx, card);
      const now = new Date().toISOString();
      const record: StoredImCardDispatch = {
        id: dispatchCardId,
        integrationId: item.id,
        workspaceId,
        projectId: item.projectId,
        platform: item.platform,
        cardKind: specBase.cardKind,
        targetEntityId: specBase.targetEntityId,
        nodeId: specBase.nodeId,
        recipientMemberId: memberId,
        externalTargetId: binding?.externalUserId ?? fallbackEmail ?? "",
        ...(res.externalMessageId ? { externalMessageId: res.externalMessageId } : {}),
        status: res.ok ? "sent" : "failed",
        createdAt: now,
      };
      this.store.insertImCardDispatch(record);
      this.store.updateProjectImIntegrationTelemetry(item.id, {
        lastOutboundAt: now,
        lastStatus: res.ok ? "ok" : "error",
        lastError: res.ok ? null : (res.error ?? "卡片推送失败"),
      });
    }
  }

  private async deliverGroupCard(
    integrations: StoredProjectImIntegration[],
    specBase: Omit<UnifiedImCardSpec, "dispatchCardId" | "targetType" | "externalTargetId" | "fallbackEmail"> & {
      targetEntityId: string;
    },
  ): Promise<void> {
    for (const item of integrations) {
      if (!item.defaultChatId) continue;
      const dispatchCardId = `imcard_${randomBytes(12).toString("hex")}`;
      const card: UnifiedImCardSpec = {
        ...specBase,
        dispatchCardId,
        targetType: "group",
        externalTargetId: item.defaultChatId,
        buttons: specBase.buttons.map((b) => ({ ...b, dispatchCardId })),
      };
      const ctx = this.buildRuntimeContext(item);
      const res = await this.adapters[item.platform].sendInteractiveCard(ctx, card);
      const now = new Date().toISOString();
      this.store.insertImCardDispatch({
        id: dispatchCardId,
        integrationId: item.id,
        workspaceId: item.workspaceId,
        projectId: item.projectId,
        platform: item.platform,
        cardKind: specBase.cardKind,
        targetEntityId: specBase.targetEntityId,
        nodeId: specBase.nodeId,
        externalTargetId: item.defaultChatId,
        ...(res.externalMessageId ? { externalMessageId: res.externalMessageId } : {}),
        status: res.ok ? "sent" : "failed",
        createdAt: now,
      });
      this.store.updateProjectImIntegrationTelemetry(item.id, {
        lastOutboundAt: now,
        lastStatus: res.ok ? "ok" : "error",
        lastError: res.ok ? null : (res.error ?? "群卡片推送失败"),
      });
    }
  }

  // ---- Inbound Platform Callback Handler ----

  async handlePlatformCallback(
    platform: ImChannelPlatform,
    integrationId: string,
    req: ImCallbackHttpRequest,
  ): Promise<{
    statusCode: number;
    contentType: string;
    body: string | Record<string, unknown>;
  }> {
    if (!VALID_PLATFORMS.includes(platform)) {
      throw this.host.access.httpError("不支持的 IM 平台", 400);
    }
    const stored = this.store.getProjectImIntegration(integrationId);
    if (!stored || stored.platform !== platform) {
      throw this.host.access.httpError("未找到对应的企业 IM 集成配置", 404);
    }
    if (!stored.enabled) {
      throw this.host.access.httpError("该企业 IM 集成已暂停", 403);
    }
    const queryToken = req.query.get("token");
    if (!queryToken || !safeEqualToken(queryToken, stored.callbackToken)) {
      throw this.host.access.httpError("回调 URL 令牌缺失或校验失败", 403);
    }

    const ctx = this.buildRuntimeContext(stored);
    const adapter = this.adapters[platform];
    let parsed;
    try {
      parsed = await adapter.verifyAndParseCallback(ctx, req);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.store.updateProjectImIntegrationTelemetry(stored.id, {
        lastStatus: "error",
        lastError: msg,
      });
      throw this.host.access.httpError(msg, 401);
    }

    const now = new Date().toISOString();
    this.store.updateProjectImIntegrationTelemetry(stored.id, {
      lastInboundAt: now,
      lastStatus: "ok",
      lastError: null,
    });

    if (parsed.kind === "url_verification") {
      return {
        statusCode: parsed.statusCode ?? 200,
        contentType: parsed.contentType,
        body: parsed.responseBody,
      };
    }

    if (parsed.kind === "noop") {
      return {
        statusCode: 200,
        contentType: "application/json; charset=utf-8",
        body: { ok: true, ignored: true, ...(parsed.reason ? { reason: parsed.reason } : {}) },
      };
    }

    if (parsed.kind === "inbound_message") {
      if (!stored.enableInboundIntake) {
        return {
          statusCode: 200,
          contentType: "application/json; charset=utf-8",
          body: { ok: true, ignored: true, reason: "已关闭入站提单" },
        };
      }
      const result = await this.handleInboundIntakeMessage(stored, ctx, adapter, parsed);
      return {
        statusCode: 200,
        contentType: "application/json; charset=utf-8",
        body: result,
      };
    }

    // Interactive card action (Consent-First strictly enforced!)
    const actionResult = await this.executeCardAction(stored, parsed);
    if (adapter.updateCardAfterAction) {
      const upd = await adapter.updateCardAfterAction(ctx, {
        action: parsed,
        result: actionResult,
      });
      if (upd.httpResponse) {
        return {
          statusCode: 200,
          contentType: "application/json; charset=utf-8",
          body: upd.httpResponse,
        };
      }
    }
    return {
      statusCode: 200,
      contentType: "application/json; charset=utf-8",
      body: {
        ok: actionResult.ok,
        status: actionResult.updatedStatusLabel,
        message: actionResult.toastText,
      },
    };
  }

  private resolveBoundMember(
    workspaceId: string,
    platform: ImChannelPlatform,
    externalUserId: string,
    externalEmail?: string,
  ) {
    const bound = this.store.findMemberImBindingByExternalUser(
      workspaceId,
      platform,
      externalUserId,
    );
    if (bound) {
      return this.store.getMember(bound.memberId);
    }
    if (externalEmail) {
      const clean = externalEmail.trim().toLowerCase();
      const matched = this.store
        .listMembersForWorkspace(workspaceId)
        .find((m) => m.email?.toLowerCase() === clean);
      if (matched) {
        const now = new Date().toISOString();
        this.store.upsertMemberImBinding({
          id: `imb_${randomUUID().slice(0, 10)}`,
          workspaceId,
          memberId: matched.id,
          platform,
          externalUserId,
          externalEmail: clean,
          externalDisplayName: matched.displayName,
          boundBy: "auto_email",
          createdAt: now,
          updatedAt: now,
        });
        return matched;
      }
    }
    return undefined;
  }

  private async handleInboundIntakeMessage(
    stored: StoredProjectImIntegration,
    ctx: ImIntegrationRuntimeContext,
    adapter: ImChannelAdapter,
    msg: Extract<Awaited<ReturnType<ImChannelAdapter["verifyAndParseCallback"]>>, { kind: "inbound_message" }>,
  ): Promise<Record<string, unknown>> {
    const project = this.store.getProject(stored.projectId);
    if (!project) {
      throw this.host.access.httpError("目标项目不存在", 404);
    }

    // Atomic message-level idempotency: prevents duplicate nodes/replies when Feishu/DingTalk/WeCom retries after 3s
    const claimed = this.store.claimImInboundMessage(stored.id, msg.messageId);
    if (!claimed) {
      const existing = this.store.getImInboundDedupe(stored.id, msg.messageId);
      return {
        ok: true,
        deduplicated: true,
        handled: "inbound_intake",
        ...(existing?.nodeId ? { nodeId: existing.nodeId } : {}),
      };
    }

    const boundMember = this.resolveBoundMember(
      stored.workspaceId,
      stored.platform,
      msg.externalUserId,
      msg.externalEmail,
    );
    const authorMemberId = boundMember?.id ?? stored.createdByMemberId;
    const authorAuth: AgentAuthContext = {
      memberId: authorMemberId,
      principalKind: "user_session",
    };

    // Check explicit node reference like "#node_abc123" with strict group_only privacy enforcement
    const nodeRefMatch = /#(node_[a-zA-Z0-9_-]+)/i.exec(msg.text);
    const cleanedText = msg.text.replace(/#node_[a-zA-Z0-9_-]+/gi, "").trim() || msg.text;
    const bodyPrefix = boundMember
      ? ""
      : `[来自${stored.platform}未绑定成员 ${msg.externalUserName ?? msg.externalUserId}] `;

    const groups = this.store.listGroupsForProject(project.id, false);
    let targetNode: StoredWorkNode | undefined;
    if (nodeRefMatch?.[1]) {
      const candidate = this.store.getNode(nodeRefMatch[1]);
      if (candidate && candidate.projectId === project.id) {
        const isGroupOnly = candidate.groupVisibility === "group_only";
        // Privacy boundary:
        // 1) NEVER attach to or expose a group_only node from a public group chat
        // 2) NEVER let an unbound external sender target a group_only node via admin fallback
        // 3) ALWAYS check canViewNode for bound members
        const allowed =
          !(msg.chatType === "group" && isGroupOnly) &&
          (boundMember
            ? canViewNode({ node: candidate, project, groups, viewer: boundMember })
            : !isGroupOnly);
        if (allowed) {
          targetNode = candidate;
        }
      }
    }

    let requestId: string;
    if (!targetNode) {
      const firstLine = cleanedText
        .replace(/https?:\/\/\S+/g, "")
        .split(/\r?\n/)[0]
        ?.trim();
      const title =
        (firstLine && firstLine.length > 0 ? firstLine : "IM 快速提单").slice(0, 60);
      const created = this.host.projects.createNodeWithInitialRequest(
        {
          projectId: project.id,
          title,
          description: `${bodyPrefix}${cleanedText}`.slice(0, 600),
          track: project.defaultTrack,
        },
        {
          authorMemberId,
          body: `${bodyPrefix}${cleanedText}`,
          blocking: false,
        },
      );
      targetNode = created.node;
      requestId = created.initialRequest?.request?.requestId ?? "";
    } else {
      const reqItem = this.host.collab.createRequest({
        nodeId: targetNode.id,
        authorMemberId,
        body: `${bodyPrefix}${cleanedText}`,
        idempotencyKey: `im_intake_${stored.platform}_${msg.messageId}`,
      });
      requestId = reqItem.request?.requestId ?? "";
    }
    this.store.updateImInboundDedupeNode(stored.id, msg.messageId, targetNode.id);

    // Auto-snapshot any attached Feishu Docx / Wiki links ONLY for bound workspace members
    // (prevents unbound group participants from leveraging org tenant_access_token as a confused deputy)
    const syncedArtifactIds: string[] = [];
    if (msg.docUrls.length > 0) {
      const feishuInt = boundMember
        ? this.findActiveFeishuDocIntegration(project.id)
        : undefined;
      for (const docUrl of msg.docUrls.slice(0, 3)) {
        if (feishuInt) {
          try {
            const synced = await this.syncFeishuDocArtifact({
              auth: authorAuth,
              nodeId: targetNode.id,
              docUrl,
              integrationId: feishuInt.id,
            });
            syncedArtifactIds.push(synced.artifact.id);
            continue;
          } catch {
            // Gracefully fall through to external link
          }
        }
        this.host.handoff.addNodeArtifact({
          nodeId: targetNode.id,
          mode: "link",
          title: "飞书关联文档",
          uri: docUrl,
          summary: boundMember
            ? "尚未获取飞书文档正文直读权限，请将该文档对团队飞书应用授权可读后点击同步。"
            : "发送者尚未绑定 Rossy 账号，已先保留外链；绑定成员可在 Rossy 内一键拉取正文快照。",
          uploadedByMemberId: authorMemberId,
        });
      }
    }

    const linkUrl = this.host.access.buildNodeDeepLink(project.id, targetNode.id);
    if (adapter.sendTextReply) {
      const syncNote =
        syncedArtifactIds.length > 0
          ? `，并已自动拉取 ${syncedArtifactIds.length} 份飞书云文档为可直读交接快照`
          : "";
      await adapter.sendTextReply(ctx, {
        targetType: msg.chatType === "p2p" ? "dm" : "group",
        externalTargetId: msg.chatType === "p2p" ? msg.externalUserId : (msg.chatId ?? msg.externalUserId),
        text: `已转入 Rossy 项目“${project.name}”节点：${targetNode.title}${syncNote}${linkUrl ? `\n查看详情：${linkUrl}` : ""}`,
        replyToMessageId: msg.messageId,
        ...(msg.sessionWebhook ? { sessionWebhook: msg.sessionWebhook } : {}),
      });
    }

    return {
      ok: true,
      handled: "inbound_intake",
      nodeId: targetNode.id,
      requestId,
      syncedArtifactIds,
    };
  }

  private async executeCardAction(
    stored: StoredProjectImIntegration,
    act: Extract<Awaited<ReturnType<ImChannelAdapter["verifyAndParseCallback"]>>, { kind: "card_action" }>,
  ): Promise<ImActionExecutionResult> {
    const actor = this.resolveBoundMember(
      stored.workspaceId,
      stored.platform,
      act.externalUserId,
    );
    if (!actor) {
      return {
        ok: false,
        toastText: "未识别你的 Rossy 成员身份，请先在 Rossy 设置中心绑定账号",
        updatedStatusLabel: "未绑定账号",
      };
    }

    const actorAuth: AgentAuthContext = {
      memberId: actor.id,
      principalKind: "user_session",
    };

    try {
      const res = await this.performBoundCardAction(stored, actor.id, actorAuth, act);
      if (res.ok && act.dispatchCardId) {
        const cardRecord = this.store.getImCardDispatch(act.dispatchCardId);
        if (
          cardRecord &&
          cardRecord.projectId === stored.projectId &&
          cardRecord.integrationId === stored.id
        ) {
          this.store.markImCardDispatchResolved(act.dispatchCardId, actor.id);
        }
      }
      return res;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        toastText: errMsg,
        updatedStatusLabel: "操作未执行",
      };
    }
  }

  private async performBoundCardAction(
    stored: StoredProjectImIntegration,
    actorMemberId: string,
    actorAuth: AgentAuthContext,
    act: Extract<Awaited<ReturnType<ImChannelAdapter["verifyAndParseCallback"]>>, { kind: "card_action" }>,
  ): Promise<ImActionExecutionResult> {
    const action: ImCardActionKind = act.action;
    const targetId = act.targetId;

    if (action === "approve_dispatch" || action === "dismiss_dispatch") {
      const dsp = this.store.getAgentDispatch(targetId);
      if (!dsp || dsp.projectId !== stored.projectId) {
        return { ok: false, toastText: "交接单不存在或不属于当前项目", updatedStatusLabel: "未找到" };
      }
      if (action === "approve_dispatch") {
        if (dsp.recipientMemberId !== actorMemberId) {
          return {
            ok: false,
            toastText: "仅接收人本人可以授权",
            updatedStatusLabel: "无权操作",
          };
        }
        const linkUrl = this.host.access.buildNodeDeepLink(stored.projectId, dsp.nodeId);
        const eligibleAgents = this.listEligibleAgentsForCollaboration(
          stored.workspaceId,
          actorMemberId,
          stored.projectId,
        );
        if (eligibleAgents.length !== 1) {
          const guidance =
            eligibleAgents.length === 0
              ? "当前暂无可接收此项目交接的个人 Agent，请前往 Rossy 选择 Agent 授权或直接查看"
              : `你绑定了 ${eligibleAgents.length} 个个人 Agent，无法自动选择，请前往 Rossy 选择 Agent 授权`;
          return {
            ok: false,
            toastText: linkUrl ? `${guidance}（${linkUrl}）` : guidance,
            updatedStatusLabel: "前往 Rossy 选择 Agent 授权",
            updatedSummary: guidance,
            ...(linkUrl ? { linkUrl } : {}),
          };
        }
        const selectedAgent = eligibleAgents[0]!;
        const approved = this.host.handoff.approveAgentDispatch(actorAuth, targetId, {
          agentId: selectedAgent.id,
          purpose: "collaboration",
        });
        const approvedLinkUrl = this.host.access.buildNodeDeepLink(
          stored.projectId,
          approved.dispatch.nodeId,
        );
        return {
          ok: true,
          toastText: `已同意并推送至 ${selectedAgent.name}，下次对话将自动零复制注入正文`,
          updatedStatusLabel: "已同意推给 Agent",
          updatedSummary: `${approved.dispatch.title} 已授权 ${selectedAgent.name} 直读。`,
          ...(approvedLinkUrl ? { linkUrl: approvedLinkUrl } : {}),
        };
      }
      this.host.handoff.dismissAgentDispatch(actorAuth, targetId);
      return {
        ok: true,
        toastText: "已忽略本次交接提醒",
        updatedStatusLabel: "已忽略",
      };
    }

    if (action === "accept_handoff" || action === "decline_handoff") {
      const reqItem = this.store.findRequestThreadItem(targetId);
      if (!reqItem?.request) {
        return { ok: false, toastText: "接手邀请不存在", updatedStatusLabel: "未找到" };
      }
      const node = this.store.getNode(reqItem.nodeId);
      if (!node || node.projectId !== stored.projectId) {
        return { ok: false, toastText: "该请求不属于当前项目", updatedStatusLabel: "无权操作" };
      }
      const res = this.host.collab.respondHandoffRequest({
        auth: actorAuth,
        requestId: targetId,
        decision: action === "accept_handoff" ? "accept" : "decline",
        ...(action === "decline_handoff" ? { reason: "通过企业 IM 卡片暂不接手" } : {}),
      });
      const linkUrl = this.host.access.buildNodeDeepLink(stored.projectId, res.node.id);
      return {
        ok: true,
        toastText:
          action === "accept_handoff"
            ? `已确认接手“${res.node.title}”（个人 Agent 仍需你在 Rossy 显式授权）`
            : `已婉拒接手“${res.node.title}”，原负责人保持不变`,
        updatedStatusLabel: action === "accept_handoff" ? "已确认接手" : "已婉拒接手",
        updatedSummary: `节点：${res.node.title}`,
        ...(linkUrl ? { linkUrl } : {}),
      };
    }

    if (action === "approve_draft" || action === "dismiss_draft") {
      const draft = this.store.getDraft(targetId);
      if (!draft) {
        return { ok: false, toastText: "草稿不存在", updatedStatusLabel: "未找到" };
      }
      const node = this.store.getNode(draft.nodeId);
      if (!node || node.projectId !== stored.projectId) {
        return { ok: false, toastText: "草稿不属于当前项目", updatedStatusLabel: "无权操作" };
      }
      this.host.collab.decidePrivateDraft({
        draftId: targetId,
        actorMemberId,
        decision: action === "approve_draft" ? "approve" : "dismiss",
      });
      const linkUrl = this.host.access.buildNodeDeepLink(stored.projectId, node.id);
      return {
        ok: true,
        toastText:
          action === "approve_draft" ? "草稿已公开发布到节点讨论区" : "已丢弃该草稿",
        updatedStatusLabel: action === "approve_draft" ? "已公开发布" : "已丢弃草稿",
        updatedSummary: `节点：${node.title}`,
        ...(linkUrl ? { linkUrl } : {}),
      };
    }

    if (action === "claim_elicitation" || action === "assign_recommended") {
      const el = this.store.getElicitation(targetId);
      if (!el) {
        return { ok: false, toastText: "澄清卡片不存在", updatedStatusLabel: "未找到" };
      }
      const node = this.store.getNode(el.nodeId);
      if (!node || node.projectId !== stored.projectId) {
        return { ok: false, toastText: "澄清项不属于当前项目", updatedStatusLabel: "无权操作" };
      }
      const project = this.store.getProject(stored.projectId);
      const groups = this.store.listGroupsForProject(stored.projectId, false);
      const viewer = this.store.getMember(actorMemberId);
      if (project && !canViewNode({ node, project, groups, ...(viewer ? { viewer } : {}) })) {
        return { ok: false, toastText: "无权访问该私密小组节点", updatedStatusLabel: "无权操作" };
      }
      const recommendedCandidates = el.candidates.filter(
        (c) => c.verdict === "mine" || c.verdict === "partial",
      );
      if (action === "assign_recommended" && recommendedCandidates.length > 0) {
        const hasSplit =
          recommendedCandidates.length > 1 &&
          recommendedCandidates.some((c) => Boolean(c.suggestedScope));
        if (hasSplit) {
          this.host.collab.resolveElicitation({
            elicitationId: el.id,
            resolvedByMemberId: actorMemberId,
            splitPlan: recommendedCandidates.map((c) => ({
              memberId: c.memberId,
              scope: c.suggestedScope ?? c.reason,
            })),
            note: "通过企业 IM 卡片按建议分派",
          });
        } else {
          this.host.collab.resolveElicitation({
            elicitationId: el.id,
            resolvedByMemberId: actorMemberId,
            assignedMemberIds: Array.from(new Set(recommendedCandidates.map((c) => c.memberId))),
            note: "通过企业 IM 卡片按建议分派",
          });
        }
      } else {
        this.host.collab.resolveElicitation({
          elicitationId: el.id,
          resolvedByMemberId: actorMemberId,
          assignedMemberIds: [actorMemberId],
          note: "通过企业 IM 卡片主动认领",
        });
      }
      const linkUrl = this.host.access.buildNodeDeepLink(stored.projectId, node.id);
      return {
        ok: true,
        toastText: action === "assign_recommended" ? "已按建议完成指派" : "已由你认领处理",
        updatedStatusLabel: action === "assign_recommended" ? "已按建议指派" : "已认领",
        updatedSummary: `节点：${node.title}`,
        ...(linkUrl ? { linkUrl } : {}),
      };
    }

    if (action === "approve_steering" || action === "dismiss_proposal") {
      const proposal = this.store.getCoordinatorProposal(targetId);
      if (!proposal || proposal.projectId !== stored.projectId) {
        return { ok: false, toastText: "协作建议不存在", updatedStatusLabel: "未找到" };
      }
      this.host.coordinator.resolveProposal(actorAuth, targetId, {
        decision: action === "approve_steering" ? "accept" : "dismiss",
      });
      return {
        ok: true,
        toastText:
          action === "approve_steering"
            ? "已确认纠偏并推送至你的个人 Agent"
            : "已忽略此协作建议",
        updatedStatusLabel: action === "approve_steering" ? "已推给 Agent" : "已忽略",
        updatedSummary: proposal.title,
      };
    }

    if (action === "choose_decision_option") {
      const proposal = this.store.getCoordinatorProposal(targetId);
      if (!proposal || proposal.projectId !== stored.projectId) {
        return { ok: false, toastText: "协商决策卡不存在", updatedStatusLabel: "未找到" };
      }
      const optionId = act.extra?.optionId?.trim();
      if (!optionId) {
        return { ok: false, toastText: "缺少选定的方案编号", updatedStatusLabel: "参数无效" };
      }
      const resolved = this.host.coordinator.resolveProposal(actorAuth, targetId, {
        decision: "accept",
        chosenOptionId: optionId,
      });
      return {
        ok: true,
        toastText: `已拍板采用方案 ${optionId} 并同步至相关节点`,
        updatedStatusLabel: `已采用方案 ${optionId}`,
        updatedSummary: resolved.proposal.title,
      };
    }

    if (action === "send_acceptance_brief") {
      const brief = this.store.getAcceptanceBrief(targetId);
      if (!brief || brief.projectId !== stored.projectId) {
        return { ok: false, toastText: "验收清单草稿不存在", updatedStatusLabel: "未找到" };
      }
      const sent = this.host.acceptance.sendAcceptanceBrief(actorAuth, targetId);
      const linkUrl = this.host.access.buildNodeDeepLink(stored.projectId, sent.sourceNodeId);
      return {
        ok: true,
        toastText: `已向 ${sent.reviewerMemberIds.length} 位验收方发出验收清单 v${sent.version}`,
        updatedStatusLabel: "已发给验收方",
        updatedSummary: sent.humanSummary.slice(0, 120),
        ...(linkUrl ? { linkUrl } : {}),
      };
    }

    if (action === "approve_acceptance" || action === "reject_acceptance") {
      const brief = this.store.getAcceptanceBrief(targetId);
      if (!brief || brief.projectId !== stored.projectId) {
        return { ok: false, toastText: "验收清单不存在", updatedStatusLabel: "未找到" };
      }
      if (action === "approve_acceptance" && brief.status === "awaiting_acceptance" && this.requiresItemizedAcceptance(brief)) {
        const sourceNode = this.store.getNode(brief.sourceNodeId);
        const project = this.store.getProject(stored.projectId);
        const groups = this.store.listGroupsForProject(stored.projectId, false);
        const viewer = this.store.getMember(actorMemberId);
        if (
          !sourceNode ||
          !project ||
          !canViewNode({ node: sourceNode, project, groups, ...(viewer ? { viewer } : {}) })
        ) {
          return { ok: false, toastText: "无权操作该验收清单", updatedStatusLabel: "无权操作" };
        }
        const linkUrl = this.host.access.buildNodeDeepLink(stored.projectId, brief.sourceNodeId);
        const guidance = "该业务验收或复验清单仍有待核验条目，请前往 Rossy 逐项核验后再确认通过";
        return {
          ok: false,
          toastText: linkUrl ? `${guidance}（${linkUrl}）` : guidance,
          updatedStatusLabel: "前往 Rossy 逐项核验",
          updatedSummary: guidance,
          ...(linkUrl ? { linkUrl } : {}),
        };
      }
      const note = act.extra?.note?.trim();
      const decided = this.host.acceptance.decideAcceptanceBrief(actorAuth, targetId, {
        decision: action === "approve_acceptance" ? "accept" : "request_changes",
        ...(note ? { note } : {}),
      });
      const linkUrl = this.host.access.buildNodeDeepLink(stored.projectId, brief.sourceNodeId);
      return {
        ok: true,
        toastText:
          action === "approve_acceptance"
            ? `验收清单 v${brief.version} 已全部通过，下游流程已同步放行`
            : `已打回验收清单 v${brief.version}，并自动在研发节点创建阻塞修复请求`,
        updatedStatusLabel:
          action === "approve_acceptance" ? "验收已通过" : "已打回研发修复",
        updatedSummary: decided.followUpRequestId
          ? `已创建阻塞修复单 ${decided.followUpRequestId}`
          : brief.humanSummary.slice(0, 120),
        ...(linkUrl ? { linkUrl } : {}),
      };
    }

    if (action === "post_align_comment") {
      const node = this.store.getNode(targetId);
      if (!node || node.projectId !== stored.projectId) {
        return { ok: false, toastText: "目标节点不存在", updatedStatusLabel: "未找到" };
      }
      const project = this.store.getProject(stored.projectId);
      const groups = this.store.listGroupsForProject(stored.projectId, false);
      const viewer = this.store.getMember(actorMemberId);
      if (project && !canViewNode({ node, project, groups, ...(viewer ? { viewer } : {}) })) {
        return { ok: false, toastText: "无权访问该私密小组节点", updatedStatusLabel: "无权操作" };
      }
      this.host.collab.addComment({
        nodeId: node.id,
        authorMemberId: actorMemberId,
        body: "已在企业 IM 中发起对齐提醒，请相关负责人确认接口与改动边界。",
      });
      return {
        ok: true,
        toastText: "已在节点中发布对齐评论",
        updatedStatusLabel: "已发起对齐",
      };
    }

    return { ok: false, toastText: "不支持的卡片操作", updatedStatusLabel: "未知操作" };
  }
}
