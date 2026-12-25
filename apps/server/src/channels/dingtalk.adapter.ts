import type { ImCardActionKind } from "../../../../packages/protocol/src/index.ts";
import { verifyDingTalkCallbackSignature } from "./crypto.ts";
import {
  extractFeishuDocUrls,
  hashSecretForCacheKey,
  parseQuickImCommand,
  safePlatformFetch,
  type ImActionExecutionResult,
  type ImCallbackHttpRequest,
  type ImChannelAdapter,
  type ImIntegrationRuntimeContext,
  type ParsedImCallback,
  type UnifiedImCardSpec,
} from "./types.ts";

function isAllowedDingTalkSessionWebhook(
  rawUrl: string,
  allowPrivateHosts: boolean,
): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (u.username || u.password) return false;
    if (allowPrivateHosts) {
      return u.protocol === "https:" || u.protocol === "http:";
    }
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    return host === "oapi.dingtalk.com" || host.endsWith(".dingtalk.com");
  } catch {
    return false;
  }
}

interface CachedToken {
  token: string;
  expiresAtMs: number;
}

const VALID_ACTIONS = new Set<ImCardActionKind>([
  "approve_dispatch",
  "dismiss_dispatch",
  "approve_draft",
  "dismiss_draft",
  "claim_elicitation",
  "assign_recommended",
  "approve_steering",
  "dismiss_proposal",
  "post_align_comment",
  "send_acceptance_brief",
  "approve_acceptance",
  "reject_acceptance",
  "choose_decision_option",
]);

function normalizeDingTalkBaseUrl(raw?: string): string {
  const clean = (raw ?? "").trim().replace(/\/+$/, "");
  return clean || "https://api.dingtalk.com";
}

function buildDingTalkMarkdownText(card: UnifiedImCardSpec): string {
  const metaLine = card.metaLines.filter(Boolean).join(" · ");
  const lines = [
    `### [Rossy] ${card.title}`,
    `**${card.headline}**`,
    "",
    `> ${card.summary.replace(/\n+/g, "\n> ")}`,
    "",
    ...(metaLine ? [metaLine, ""] : []),
  ];
  const quickHints = card.buttons
    .slice(0, 2)
    .map((b) => {
      if (b.action === "approve_dispatch") return `回复 \`同意 ${b.targetId}\` 直接推给 Agent`;
      if (b.action === "approve_draft") return `回复 \`发布 ${b.targetId}\` 确认发布`;
      if (b.action === "claim_elicitation") return `回复 \`认领 ${b.targetId}\` 接手处理`;
      if (b.action === "approve_steering") return `回复 \`确认 ${b.targetId}\` 推送纠偏`;
      if (b.action === "send_acceptance_brief") return `回复 \`发送验收 ${b.targetId}\` 发给验收方`;
      if (b.action === "approve_acceptance") return `回复 \`验收通过 ${b.targetId}\` 或 \`打回 ${b.targetId} 原因\``;
      if (b.action === "choose_decision_option" && b.extra?.optionId) {
        return `回复 \`采用方案 ${b.targetId} ${b.extra.optionId}\``;
      }
      return "";
    })
    .filter(Boolean);
  if (quickHints.length > 0) {
    lines.push(`快捷操作：${quickHints.join(" · ")}`);
  }
  if (card.linkUrl) {
    lines.push(`[在 Rossy 中打开](${card.linkUrl})`);
  }
  return lines.join("\n");
}

export class DingTalkChannelAdapter implements ImChannelAdapter {
  readonly platform = "dingtalk" as const;
  private readonly tokenCache = new Map<string, CachedToken>();

  private async getAccessToken(ctx: ImIntegrationRuntimeContext): Promise<string> {
    const base = normalizeDingTalkBaseUrl(ctx.apiBaseUrl);
    const cacheKey = `${ctx.workspaceId}::${ctx.integrationId}::${base}::${ctx.appId}::${hashSecretForCacheKey(ctx.appSecret)}`;
    const cached = this.tokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now() + 300_000) {
      return cached.token;
    }
    const res = await safePlatformFetch(ctx, `${base}/v1.0/oauth2/accessToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        appKey: ctx.appId,
        appSecret: ctx.appSecret,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      accessToken?: string;
      expireIn?: number;
      message?: string;
      code?: string;
    };
    if (!res.ok || !data.accessToken) {
      throw new Error(
        `钉钉获取 accessToken 失败：${data.message ?? data.code ?? `HTTP ${res.status}`}`,
      );
    }
    const expireSec = typeof data.expireIn === "number" && data.expireIn > 60 ? data.expireIn : 7200;
    this.tokenCache.set(cacheKey, {
      token: data.accessToken,
      expiresAtMs: Date.now() + expireSec * 1000,
    });
    return data.accessToken;
  }

  async testConnection(
    ctx: ImIntegrationRuntimeContext,
  ): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.getAccessToken(ctx);
      return { ok: true, detail: "钉钉企业内部应用凭证校验成功，已获取 accessToken" };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async verifyAndParseCallback(
    ctx: ImIntegrationRuntimeContext,
    req: ImCallbackHttpRequest,
  ): Promise<ParsedImCallback> {
    const timestamp = req.headers["timestamp"] ?? req.query.get("timestamp") ?? "";
    const sign = req.headers["sign"] ?? req.query.get("sign") ?? "";
    const verifySecret = ctx.encryptKey || ctx.appSecret;
    const verdict = verifyDingTalkCallbackSignature(timestamp, sign, verifySecret);
    if (!verdict.ok) {
      throw new Error(verdict.reason ?? "钉钉回调签名验证失败");
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(req.rawBody || "{}") as Record<string, unknown>;
    } catch {
      throw new Error("钉钉回调 JSON 格式无效");
    }

    // 1. Interactive card action callback (`content.cardPrivateData.params` or direct `actionValue`)
    const cardContent =
      typeof payload.content === "string"
        ? (() => {
            try {
              return JSON.parse(payload.content) as Record<string, unknown>;
            } catch {
              return null;
            }
          })()
        : (payload.content as Record<string, unknown> | undefined);
    const cardPrivate = (cardContent?.cardPrivateData ??
      payload.cardPrivateData ??
      {}) as Record<string, unknown>;
    const actionParams = (cardPrivate.params ??
      payload.actionValue ??
      {}) as Record<string, unknown>;
    const rawAction = String(actionParams.rossyAction ?? "") as ImCardActionKind;
    if (VALID_ACTIONS.has(rawAction)) {
      const targetId = String(actionParams.targetId ?? "").trim();
      const externalUserId = String(
        payload.userId ?? payload.senderStaffId ?? payload.senderId ?? "",
      ).trim();
      if (!targetId || !externalUserId) {
        return { kind: "noop", reason: "钉钉卡片回调缺少 targetId 或 userId" };
      }
      const dispatchCardId =
        typeof actionParams.dispatchCardId === "string"
          ? actionParams.dispatchCardId
          : typeof payload.outTrackId === "string"
            ? payload.outTrackId
            : undefined;
      return {
        kind: "card_action",
        externalUserId,
        action: rawAction,
        targetId,
        ...(dispatchCardId ? { dispatchCardId } : {}),
      };
    }

    // 2. Outgoing robot message (`text.content`)
    const textObj = (payload.text ?? {}) as Record<string, unknown>;
    const rawText = String(textObj.content ?? "").trim();
    const externalUserId = String(payload.senderStaffId ?? payload.senderId ?? "").trim();
    const externalUserName =
      typeof payload.senderNick === "string" ? payload.senderNick : undefined;
    const chatId =
      typeof payload.conversationId === "string" ? payload.conversationId : undefined;
    const chatType = String(payload.conversationType ?? "") === "1" ? "p2p" : "group";
    const sessionWebhook =
      typeof payload.sessionWebhook === "string" ? payload.sessionWebhook : undefined;
    const messageId = String(payload.msgId ?? `dt_msg_${Date.now()}`);

    if (!externalUserId || !rawText) {
      return { kind: "noop", reason: "忽略空钉钉消息" };
    }

      const quickCmd = parseQuickImCommand(rawText);
      if (quickCmd) {
        return {
          kind: "card_action",
          externalUserId,
          ...(externalUserName ? { externalUserName } : {}),
          action: quickCmd.action,
          targetId: quickCmd.targetId,
          ...(quickCmd.extra ? { extra: quickCmd.extra } : {}),
          rawMessageId: messageId,
        };
      }

    return {
      kind: "inbound_message",
      externalUserId,
      ...(externalUserName ? { externalUserName } : {}),
      ...(chatId ? { chatId } : {}),
      chatType,
      text: rawText,
      messageId,
      docUrls: extractFeishuDocUrls(rawText),
      ...(sessionWebhook ? { sessionWebhook } : {}),
    };
  }

  async sendInteractiveCard(
    ctx: ImIntegrationRuntimeContext,
    card: UnifiedImCardSpec,
  ): Promise<{ ok: boolean; externalMessageId?: string; error?: string }> {
    try {
      const token = await this.getAccessToken(ctx);
      const base = normalizeDingTalkBaseUrl(ctx.apiBaseUrl);
      const robotCode = ctx.agentId || ctx.appId;
      const mdText = buildDingTalkMarkdownText(card);

      if (card.targetType === "dm") {
        const res = await safePlatformFetch(ctx, `${base}/v1.0/robot/oToMessages/batchSend`, {
          method: "POST",
          headers: {
            "x-acs-dingtalk-access-token": token,
            "Content-Type": "application/json; charset=utf-8",
          },
          body: JSON.stringify({
            robotCode,
            userIds: [card.externalTargetId],
            msgKey: "sampleMarkdown",
            msgParam: JSON.stringify({
              title: `[Rossy] ${card.title}`,
              text: mdText,
            }),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          processQueryKey?: string;
          message?: string;
          code?: string;
        };
        if (!res.ok) {
          return {
            ok: false,
            error: `钉钉单聊卡片发送失败(${res.status})：${data.message ?? data.code ?? "未知错误"}`,
          };
        }
        return {
          ok: true,
          ...(data.processQueryKey ? { externalMessageId: data.processQueryKey } : {}),
        };
      }

      // Group message via OpenConversationId
      const res = await safePlatformFetch(ctx, `${base}/v1.0/robot/groupMessages/send`, {
        method: "POST",
        headers: {
          "x-acs-dingtalk-access-token": token,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({
          robotCode,
          openConversationId: card.externalTargetId,
          msgKey: "sampleMarkdown",
          msgParam: JSON.stringify({
            title: `[Rossy] ${card.title}`,
            text: mdText,
          }),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        processQueryKey?: string;
        message?: string;
        code?: string;
      };
      if (!res.ok) {
        return {
          ok: false,
          error: `钉钉群卡片发送失败(${res.status})：${data.message ?? data.code ?? "未知错误"}`,
        };
      }
      return {
        ok: true,
        ...(data.processQueryKey ? { externalMessageId: data.processQueryKey } : {}),
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async sendTextReply(
    ctx: ImIntegrationRuntimeContext,
    input: {
      targetType: "dm" | "group";
      externalTargetId: string;
      text: string;
      sessionWebhook?: string;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      if (
        input.sessionWebhook &&
        isAllowedDingTalkSessionWebhook(input.sessionWebhook, ctx.webhookPolicy.allowPrivateHosts)
      ) {
        const res = await safePlatformFetch(ctx, input.sessionWebhook, {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({
            msgtype: "text",
            text: { content: input.text },
          }),
        });
        return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
      }
      if (input.sessionWebhook) {
        return {
          ok: false,
          error: "安全拦截：拒绝向非钉钉官方域名的 sessionWebhook 回发消息",
        };
      }
      const token = await this.getAccessToken(ctx);
      const base = normalizeDingTalkBaseUrl(ctx.apiBaseUrl);
      const robotCode = ctx.agentId || ctx.appId;
      const endpoint =
        input.targetType === "dm"
          ? `${base}/v1.0/robot/oToMessages/batchSend`
          : `${base}/v1.0/robot/groupMessages/send`;
      const body =
        input.targetType === "dm"
          ? {
              robotCode,
              userIds: [input.externalTargetId],
              msgKey: "sampleText",
              msgParam: JSON.stringify({ content: input.text }),
            }
          : {
              robotCode,
              openConversationId: input.externalTargetId,
              msgKey: "sampleText",
              msgParam: JSON.stringify({ content: input.text }),
            };
      const res = await safePlatformFetch(ctx, endpoint, {
        method: "POST",
        headers: {
          "x-acs-dingtalk-access-token": token,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(body),
      });
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async updateCardAfterAction(
    _ctx: ImIntegrationRuntimeContext,
    input: {
      action: Extract<ParsedImCallback, { kind: "card_action" }>;
      result: ImActionExecutionResult;
    },
  ): Promise<{ httpResponse?: Record<string, unknown>; ok: boolean }> {
    return {
      ok: true,
      httpResponse: {
        ok: input.result.ok,
        cardData: {
          cardParamMap: {
            status: input.result.updatedStatusLabel,
            summary: input.result.updatedSummary ?? input.result.toastText,
          },
        },
        message: input.result.toastText,
      },
    };
  }
}
