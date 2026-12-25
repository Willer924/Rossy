import type { ImCardActionKind } from "../../../../packages/protocol/src/index.ts";
import {
  decryptWeComPayload,
  extractXmlField,
  parseWeComTopLevelXml,
  verifyTimestampFreshnessSeconds,
  verifyWeComMsgSignature,
} from "./crypto.ts";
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

function normalizeWeComBaseUrl(raw?: string): string {
  const clean = (raw ?? "").trim().replace(/\/+$/, "");
  return clean || "https://qyapi.weixin.qq.com";
}

function encodeWeComEventKey(
  action: ImCardActionKind,
  targetId: string,
  dispatchCardId: string,
): string {
  return `${action}:${targetId}:${dispatchCardId}`.slice(0, 128);
}

function decodeWeComEventKey(rawKey: string): {
  action: ImCardActionKind;
  targetId: string;
  dispatchCardId?: string;
} | null {
  const parts = rawKey.trim().split(":");
  const action = parts[0] as ImCardActionKind;
  const targetId = parts[1]?.trim() ?? "";
  const dispatchCardId = parts[2]?.trim() || undefined;
  if (!VALID_ACTIONS.has(action) || !targetId) return null;
  return { action, targetId, ...(dispatchCardId ? { dispatchCardId } : {}) };
}

export class WeComChannelAdapter implements ImChannelAdapter {
  readonly platform = "wecom" as const;
  private readonly tokenCache = new Map<string, CachedToken>();

  private async getAccessToken(ctx: ImIntegrationRuntimeContext): Promise<string> {
    const base = normalizeWeComBaseUrl(ctx.apiBaseUrl);
    const cacheKey = `${ctx.workspaceId}::${ctx.integrationId}::${base}::${ctx.appId}::${ctx.agentId ?? ""}::${hashSecretForCacheKey(ctx.appSecret)}`;
    const cached = this.tokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now() + 300_000) {
      return cached.token;
    }
    const qs = new URLSearchParams({
      corpid: ctx.appId,
      corpsecret: ctx.appSecret,
    });
    const res = await safePlatformFetch(ctx, `${base}/cgi-bin/gettoken?${qs.toString()}`, {
      method: "GET",
    });
    const data = (await res.json().catch(() => ({}))) as {
      errcode?: number;
      errmsg?: string;
      access_token?: string;
      expires_in?: number;
    };
    if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0) || !data.access_token) {
      throw new Error(
        `企业微信获取 access_token 失败(${data.errcode ?? res.status})：${data.errmsg ?? "未知错误"}`,
      );
    }
    const expireSec =
      typeof data.expires_in === "number" && data.expires_in > 60 ? data.expires_in : 7200;
    this.tokenCache.set(cacheKey, {
      token: data.access_token,
      expiresAtMs: Date.now() + expireSec * 1000,
    });
    return data.access_token;
  }

  async testConnection(
    ctx: ImIntegrationRuntimeContext,
  ): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.getAccessToken(ctx);
      return { ok: true, detail: "企业微信自建应用凭证校验成功，已获取 access_token" };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async verifyAndParseCallback(
    ctx: ImIntegrationRuntimeContext,
    req: ImCallbackHttpRequest,
  ): Promise<ParsedImCallback> {
    const msgSignature = req.query.get("msg_signature") ?? "";
    const timestamp = req.query.get("timestamp") ?? "";
    const nonce = req.query.get("nonce") ?? "";
    const token = ctx.verificationToken ?? "";
    const aesKey = ctx.encryptKey ?? "";

    if (!token || !aesKey) {
      throw new Error("企业微信回调必须配置接收消息 Token 与 EncodingAESKey");
    }
    if (!verifyTimestampFreshnessSeconds(timestamp)) {
      throw new Error("企业微信回调时间戳超出 5 分钟有效期");
    }

    // 1. GET URL Verification (`echostr`)
    if (req.method.toUpperCase() === "GET") {
      const echostr = req.query.get("echostr") ?? "";
      if (!echostr) {
        throw new Error("企业微信回调 URL 验证缺少 echostr 参数");
      }
      if (!verifyWeComMsgSignature(token, timestamp, nonce, echostr, msgSignature)) {
        throw new Error("企业微信 GET 回调 msg_signature 验签失败");
      }
      const { message } = decryptWeComPayload(echostr, aesKey, ctx.appId);
      return {
        kind: "url_verification",
        contentType: "text/plain; charset=utf-8",
        responseBody: message,
      };
    }

    // 2. POST Encrypted Event (supports both XML and JSON envelopes; NEVER accepts unencrypted plaintext)
    const raw = req.rawBody.trim();
    let encryptValue: string | undefined;

    if (raw.startsWith("{")) {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (typeof parsed.encrypt === "string") encryptValue = parsed.encrypt;
      else if (typeof parsed.Encrypt === "string") encryptValue = parsed.Encrypt;
    } else {
      encryptValue = extractXmlField(raw, "Encrypt");
    }

    if (!encryptValue) {
      throw new Error("企业微信回调要求加密载荷（缺少 Encrypt 字段）");
    }
    if (!verifyWeComMsgSignature(token, timestamp, nonce, encryptValue, msgSignature)) {
      throw new Error("企业微信 POST 回调 msg_signature 验签失败");
    }
    const decrypted = decryptWeComPayload(encryptValue, aesKey, ctx.appId);
    const plaintextBody = decrypted.message.trim();

    // Extract fields strictly from decrypted top-level XML children or JSON
    let msgType = "";
    let eventName = "";
    let fromUser = "";
    let eventKey = "";
    let responseCode = "";
    let content = "";
    let msgId = "";

    if (plaintextBody.startsWith("{")) {
      const obj = JSON.parse(plaintextBody) as Record<string, unknown>;
      msgType = String(obj.MsgType ?? obj.msgtype ?? "").toLowerCase();
      eventName = String(obj.Event ?? obj.eventtype ?? "").toLowerCase();
      fromUser = String(obj.FromUserName ?? obj.userid ?? "").trim();
      eventKey = String(obj.EventKey ?? obj.event_key ?? "").trim();
      responseCode = String(obj.ResponseCode ?? obj.response_code ?? "").trim();
      content = String(obj.Content ?? "").trim();
      msgId = String(obj.MsgId ?? obj.msgid ?? "");
    } else {
      const fields = parseWeComTopLevelXml(plaintextBody);
      msgType = (fields["msgtype"] ?? "").toLowerCase();
      eventName = (fields["event"] ?? "").toLowerCase();
      fromUser = (fields["fromusername"] ?? "").trim();
      eventKey = (fields["eventkey"] ?? "").trim();
      responseCode = (fields["responsecode"] ?? "").trim();
      content = (fields["content"] ?? "").trim();
      msgId = (fields["msgid"] ?? "").trim();
    }

    // Template card button interaction event (must strictly have MsgType === "event")
    if (msgType === "event" && eventName === "template_card_event" && eventKey && fromUser) {
      const decoded = decodeWeComEventKey(eventKey);
      if (!decoded) {
        return { kind: "noop", reason: `忽略非 Rossy 企业微信卡片事件 key=${eventKey}` };
      }
      return {
        kind: "card_action",
        externalUserId: fromUser,
        action: decoded.action,
        targetId: decoded.targetId,
        ...(decoded.dispatchCardId ? { dispatchCardId: decoded.dispatchCardId } : {}),
        ...(responseCode ? { responseCode } : {}),
        ...(msgId ? { rawMessageId: msgId } : {}),
      };
    }

    // Text message intake
    if (msgType === "text" && content && fromUser) {
      const quickCmd = parseQuickImCommand(content);
      if (quickCmd) {
        return {
          kind: "card_action",
          externalUserId: fromUser,
          action: quickCmd.action,
          targetId: quickCmd.targetId,
          ...(quickCmd.extra ? { extra: quickCmd.extra } : {}),
          ...(msgId ? { rawMessageId: msgId } : {}),
        };
      }
      return {
        kind: "inbound_message",
        externalUserId: fromUser,
        chatType: "p2p",
        text: content,
        messageId: msgId || `wc_msg_${Date.now()}`,
        docUrls: extractFeishuDocUrls(content),
      };
    }

    return { kind: "noop", reason: `未处理的企业微信消息类型: ${msgType}/${eventName}` };
  }

  async sendInteractiveCard(
    ctx: ImIntegrationRuntimeContext,
    card: UnifiedImCardSpec,
  ): Promise<{ ok: boolean; externalMessageId?: string; error?: string }> {
    try {
      const token = await this.getAccessToken(ctx);
      const base = normalizeWeComBaseUrl(ctx.apiBaseUrl);
      const agentIdNum = Number(ctx.agentId);
      if (!Number.isFinite(agentIdNum) || agentIdNum <= 0) {
        return { ok: false, error: "企业微信自建应用需要配置有效的数字 AgentId" };
      }

      const templateCard: Record<string, unknown> = {
        card_type: "button_interaction",
        source: { desc: `Rossy · ${card.projectName}` },
        main_title: {
          title: card.title.slice(0, 36),
          desc: card.headline.slice(0, 44),
        },
        sub_title_text: card.summary.slice(0, 160),
        horizontal_content_list: [
          { keyname: "关联节点", value: card.nodeTitle.slice(0, 32) },
          ...card.metaLines.slice(0, 2).map((line, i) => ({
            keyname: i === 0 ? "协作说明" : "上下文",
            value: line.slice(0, 42),
          })),
        ],
        task_id: card.dispatchCardId,
        button_list: card.buttons.slice(0, 4).map((btn) => ({
          text: btn.label.slice(0, 12),
          style: btn.style === "primary" ? 1 : btn.style === "danger" ? 3 : 2,
          key: encodeWeComEventKey(btn.action, btn.targetId, btn.dispatchCardId),
        })),
        ...(card.linkUrl
          ? {
              card_action: {
                type: 1,
                url: card.linkUrl,
              },
            }
          : {}),
      };

      const isGroup = card.targetType === "group";
      const endpoint = isGroup
        ? `${base}/cgi-bin/appchat/send?access_token=${encodeURIComponent(token)}`
        : `${base}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`;
      const payload = isGroup
        ? {
            chatid: card.externalTargetId,
            msgtype: "markdown",
            markdown: {
              content: `### [Rossy] ${card.title}\n**${card.headline}**\n> ${card.summary}${card.linkUrl ? `\n[在 Rossy 中查看](${card.linkUrl})` : ""}`,
            },
          }
        : {
            touser: card.externalTargetId,
            msgtype: "template_card",
            agentid: agentIdNum,
            template_card: templateCard,
          };

      const res = await safePlatformFetch(ctx, endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        errcode?: number;
        errmsg?: string;
        msgid?: string;
      };
      if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0)) {
        return {
          ok: false,
          error: `企业微信卡片发送失败(${data.errcode ?? res.status})：${data.errmsg ?? "未知错误"}`,
        };
      }
      return {
        ok: true,
        ...(data.msgid ? { externalMessageId: data.msgid } : {}),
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
    },
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const token = await this.getAccessToken(ctx);
      const base = normalizeWeComBaseUrl(ctx.apiBaseUrl);
      const agentIdNum = Number(ctx.agentId);
      if (!Number.isFinite(agentIdNum) || agentIdNum <= 0) {
        return { ok: false, error: "企业微信自建应用缺少 AgentId" };
      }
      const isGroup = input.targetType === "group";
      const endpoint = isGroup
        ? `${base}/cgi-bin/appchat/send?access_token=${encodeURIComponent(token)}`
        : `${base}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`;
      const body = isGroup
        ? {
            chatid: input.externalTargetId,
            msgtype: "text",
            text: { content: input.text },
          }
        : {
            touser: input.externalTargetId,
            msgtype: "text",
            agentid: agentIdNum,
            text: { content: input.text },
          };
      const res = await safePlatformFetch(ctx, endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { errcode?: number; errmsg?: string };
      if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0)) {
        return { ok: false, error: data.errmsg ?? `HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async updateCardAfterAction(
    ctx: ImIntegrationRuntimeContext,
    input: {
      action: Extract<ParsedImCallback, { kind: "card_action" }>;
      result: ImActionExecutionResult;
    },
  ): Promise<{ httpResponse?: Record<string, unknown>; ok: boolean; error?: string }> {
    const responseCode = input.action.responseCode;
    const agentIdNum = Number(ctx.agentId);
    if (!responseCode || !Number.isFinite(agentIdNum) || agentIdNum <= 0) {
      return { ok: true, httpResponse: { ok: input.result.ok, message: input.result.toastText } };
    }
    try {
      const token = await this.getAccessToken(ctx);
      const base = normalizeWeComBaseUrl(ctx.apiBaseUrl);
      const res = await safePlatformFetch(
        ctx,
        `${base}/cgi-bin/message/update_template_card?access_token=${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({
            userids: [input.action.externalUserId],
            agentid: agentIdNum,
            response_code: responseCode,
            button: {
              replace_name: input.result.updatedStatusLabel.slice(0, 12),
            },
          }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as { errcode?: number; errmsg?: string };
      if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0)) {
        return {
          ok: false,
          error: `更新企业微信模板卡片失败(${data.errcode ?? res.status})：${data.errmsg ?? "未知错误"}`,
        };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async resolveExternalUserByEmail(
    ctx: ImIntegrationRuntimeContext,
    email: string,
  ): Promise<string | null> {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) return null;
    try {
      const token = await this.getAccessToken(ctx);
      const base = normalizeWeComBaseUrl(ctx.apiBaseUrl);
      const res = await safePlatformFetch(
        ctx,
        `${base}/cgi-bin/user/get_userid_by_email?access_token=${encodeURIComponent(token)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({ email: cleanEmail, email_type: 1 }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        errcode?: number;
        userid?: string;
      };
      if (!res.ok || (typeof data.errcode === "number" && data.errcode !== 0) || !data.userid) {
        return null;
      }
      return data.userid;
    } catch {
      return null;
    }
  }
}
