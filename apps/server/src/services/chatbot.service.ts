import { randomUUID } from "node:crypto";
import { isProjectAdmin, type ChatBotEventType, type ChatBotPlatform, type ProjectChatBotChannel } from "../../../../packages/protocol/src/index.ts";
import type { RealtimeHub } from "../realtime.ts";
import type { RossyStore, StoredProjectChatBot } from "../store.ts";
import { sendChatBotNotification, type ChatBotSendResult } from "../chatBots.ts";
import { validateWebhookUrl } from "../webhooks.ts";
import type { AgentAuthContext } from "./types.ts";
import type { RossyService } from "../service.ts";

export class ChatBotService {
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


  sanitizeChatBotChannel(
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


  // ---- Project Chat Bot Channels (Feishu / DingTalk / WeCom / Slack) ----

  private normalizeChatBotEvents(raw?: unknown): ChatBotEventType[] {
    const defaults: ChatBotEventType[] = [
      "request.created",
      "artifact.handoff_delivered",
      "graph_changeset.proposed",
    ];
    const allowed: ChatBotEventType[] = [
      ...defaults,
      "coordinator.proposal_created",
      "file_lease.conflict",
      "agent_session.plan_proposed",
      "steering.urgent",
    ];
    if (!Array.isArray(raw)) return defaults;
    const filtered = Array.from(
      new Set(raw.map(String).filter((e): e is ChatBotEventType => allowed.includes(e as ChatBotEventType))),
    );
    return filtered.length > 0 ? filtered : defaults;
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
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可配置群机器人通知", 403);
    }
    const validPlatforms: ChatBotPlatform[] = ["feishu", "dingtalk", "wecom", "slack"];
    if (!validPlatforms.includes(input.platform)) {
      throw this.host.access.httpError("不支持的群机器人平台，仅支持 feishu / dingtalk / wecom / slack", 400);
    }
    const cleanName = input.name.trim();
    if (!cleanName) throw this.host.access.httpError("请填写群机器人名称", 400);
    const cleanUrl = input.webhookUrl.trim();
    const urlErr = validateWebhookUrl(cleanUrl, this.host.access.webhookPolicy());
    if (urlErr) throw this.host.access.httpError(urlErr, 400);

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
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可修改群机器人通知", 403);
    }
    const existing = this.store.getProjectChatBot(botId);
    if (!existing || existing.projectId !== projectId) {
      throw this.host.access.httpError("群机器人配置不存在", 404);
    }
    let nextUrl = existing.webhookUrl;
    if (typeof input.webhookUrl === "string" && input.webhookUrl.trim()) {
      const cleanUrl = input.webhookUrl.trim();
      const urlErr = validateWebhookUrl(cleanUrl, this.host.access.webhookPolicy());
      if (urlErr) throw this.host.access.httpError(urlErr, 400);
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
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可删除群机器人通知", 403);
    }
    const existing = this.store.getProjectChatBot(botId);
    if (!existing || existing.projectId !== projectId) {
      throw this.host.access.httpError("群机器人配置不存在", 404);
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
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    if (!isProjectAdmin(project, actor)) {
      throw this.host.access.httpError("仅项目管理员或工作空间管理员可测试群机器人通知", 403);
    }
    const bot = this.store.getProjectChatBot(botId);
    if (!bot || bot.projectId !== projectId) {
      throw this.host.access.httpError("群机器人配置不存在", 404);
    }
    const linkUrl = this.host.access.buildNodeDeepLink(projectId, undefined, baseUrlOverride);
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
      { policy: this.host.access.webhookPolicy() },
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
    const project = this.host.access.assertCanAccessProject(auth, projectId);
    const actor = this.store.getMember(auth.memberId);
    const enabledBots = this.store
      .listProjectChatBots(projectId)
      .filter((b) => b.enabled && (!input.botIds || input.botIds.length === 0 || input.botIds.includes(b.id)));
    if (enabledBots.length === 0) {
      throw this.host.access.httpError("当前项目尚未启用任何群机器人通道，请先在项目设置中配置飞书/钉钉/企微/Slack 机器人", 400);
    }
    const title = input.title.trim().slice(0, 120);
    const headline = input.headline.trim().slice(0, 200);
    const summary = input.summary.trim().slice(0, 3500);
    if (!title || !headline || !summary) {
      throw this.host.access.httpError("周报标题与摘要不能为空", 400);
    }
    const linkUrl = this.host.access.buildNodeDeepLink(projectId, undefined, baseUrlOverride);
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
          { policy: this.host.access.webhookPolicy() },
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
}
