import type { ImCardActionKind } from "../../../../packages/protocol/src/index.ts";
import {
  decryptFeishuPayload,
  safeEqualStrings,
  verifyFeishuSignature,
  verifyTimestampFreshnessSeconds,
} from "./crypto.ts";
import {
  extractFeishuDocUrls,
  hashSecretForCacheKey,
  parseQuickImCommand,
  safePlatformFetch,
  type CloudDocSnapshotResult,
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

interface FeishuTextRun {
  content?: string;
  text_element_style?: {
    bold?: boolean;
    italic?: boolean;
    strikethrough?: boolean;
    inline_code?: boolean;
    link?: { url?: string };
  };
}

interface FeishuBlockElement {
  text_run?: FeishuTextRun;
  mention_user?: { user_id?: string };
  mention_doc?: { title?: string; url?: string };
  equation?: { content?: string };
}

interface FeishuDocxBlock {
  block_id: string;
  parent_id?: string;
  children?: string[];
  block_type: number;
  page?: { elements?: FeishuBlockElement[] };
  text?: { elements?: FeishuBlockElement[] };
  heading1?: { elements?: FeishuBlockElement[] };
  heading2?: { elements?: FeishuBlockElement[] };
  heading3?: { elements?: FeishuBlockElement[] };
  heading4?: { elements?: FeishuBlockElement[] };
  heading5?: { elements?: FeishuBlockElement[] };
  heading6?: { elements?: FeishuBlockElement[] };
  heading7?: { elements?: FeishuBlockElement[] };
  heading8?: { elements?: FeishuBlockElement[] };
  heading9?: { elements?: FeishuBlockElement[] };
  bullet?: { elements?: FeishuBlockElement[] };
  ordered?: { elements?: FeishuBlockElement[] };
  code?: { elements?: FeishuBlockElement[]; style?: { language?: number } };
  quote?: { elements?: FeishuBlockElement[] };
  todo?: { elements?: FeishuBlockElement[]; style?: { done?: boolean } };
  callout?: { elements?: FeishuBlockElement[] };
  table?: {
    cells?: string[];
    property?: { row_size?: number; column_size?: number };
  };
  table_cell?: Record<string, unknown>;
}

const FEISHU_CODE_LANG: Record<number, string> = {
  1: "",
  7: "bash",
  10: "c",
  11: "cpp",
  12: "csharp",
  13: "css",
  18: "dockerfile",
  22: "go",
  24: "html",
  28: "json",
  29: "java",
  30: "javascript",
  32: "kotlin",
  39: "markdown",
  49: "python",
  53: "rust",
  56: "sql",
  60: "shell",
  63: "typescript",
  66: "xml",
  67: "yaml",
};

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

function normalizeFeishuBaseUrl(raw?: string): string {
  const clean = (raw ?? "").trim().replace(/\/+$/, "");
  return clean || "https://open.feishu.cn";
}

function isAllowedFeishuDocHost(host: string): boolean {
  return (
    host === "feishu.cn" ||
    host.endsWith(".feishu.cn") ||
    host === "larksuite.com" ||
    host.endsWith(".larksuite.com") ||
    host === "larkoffice.com" ||
    host.endsWith(".larkoffice.com")
  );
}

export function parseFeishuDocUrl(
  rawUrl: string,
): { kind: "docx" | "wiki"; token: string } | null {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      return null;
    }
    const host = u.hostname.toLowerCase().replace(/\.$/, "");
    if (!isAllowedFeishuDocHost(host)) {
      return null;
    }
    const docxMatch = /\/docx\/([a-zA-Z0-9_-]+)/i.exec(u.pathname);
    if (docxMatch?.[1]) return { kind: "docx", token: docxMatch[1] };
    const wikiMatch = /\/wiki\/([a-zA-Z0-9_-]+)/i.exec(u.pathname);
    if (wikiMatch?.[1]) return { kind: "wiki", token: wikiMatch[1] };
    return null;
  } catch {
    return null;
  }
}

function renderFeishuElements(elements?: FeishuBlockElement[]): string {
  if (!Array.isArray(elements)) return "";
  const parts: string[] = [];
  for (const el of elements) {
    if (el.text_run) {
      let text = el.text_run.content ?? "";
      const style = el.text_run.text_element_style;
      if (style?.inline_code) text = `\`${text}\``;
      if (style?.bold) text = `**${text}**`;
      if (style?.italic) text = `*${text}*`;
      if (style?.strikethrough) text = `~~${text}~~`;
      if (style?.link?.url) {
        let decoded = style.link.url;
        try {
          decoded = decodeURIComponent(decoded);
        } catch {
          // keep raw url
        }
        text = `[${text || decoded}](${decoded})`;
      }
      parts.push(text);
    } else if (el.mention_doc?.title) {
      parts.push(
        el.mention_doc.url
          ? `[${el.mention_doc.title}](${el.mention_doc.url})`
          : el.mention_doc.title,
      );
    } else if (el.mention_user?.user_id) {
      parts.push(`@${el.mention_user.user_id}`);
    } else if (el.equation?.content) {
      parts.push(`$${el.equation.content}$`);
    }
  }
  return parts.join("");
}

export function feishuBlocksToMarkdown(
  blocks: FeishuDocxBlock[],
  fallbackTitle?: string,
): string {
  const byId = new Map<string, FeishuDocxBlock>(blocks.map((b) => [b.block_id, b]));
  const lines: string[] = [];
  const emittedInTable = new Set<string>();

  const renderCellText = (cellId: string): string => {
    emittedInTable.add(cellId);
    const cell = byId.get(cellId);
    if (!cell?.children) return "";
    const cellParts: string[] = [];
    for (const childId of cell.children) {
      emittedInTable.add(childId);
      const child = byId.get(childId);
      if (!child) continue;
      const body =
        renderFeishuElements(
          child.text?.elements ??
            child.bullet?.elements ??
            child.ordered?.elements ??
            child.heading1?.elements ??
            child.heading2?.elements ??
            child.heading3?.elements,
        ).trim();
      if (body) cellParts.push(body.replace(/\|/g, "\\|").replace(/\n+/g, " "));
    }
    return cellParts.join(" ");
  };

  let orderedCounter = 0;

  for (const b of blocks) {
    if (emittedInTable.has(b.block_id)) continue;

    if (b.block_type !== 13) orderedCounter = 0;

    switch (b.block_type) {
      case 1: {
        // Page title
        const title = renderFeishuElements(b.page?.elements).trim() || fallbackTitle?.trim();
        if (title) lines.push(`# ${title}`, "");
        break;
      }
      case 2: {
        const text = renderFeishuElements(b.text?.elements);
        if (text.trim()) lines.push(text, "");
        break;
      }
      case 3:
      case 4:
      case 5:
      case 6:
      case 7:
      case 8:
      case 9:
      case 10:
      case 11: {
        const level = Math.min(6, b.block_type - 2);
        const key = `heading${b.block_type - 2}` as keyof FeishuDocxBlock;
        const container = b[key] as { elements?: FeishuBlockElement[] } | undefined;
        const text = renderFeishuElements(container?.elements).trim();
        if (text) lines.push(`${"#".repeat(level)} ${text}`, "");
        break;
      }
      case 12: {
        const text = renderFeishuElements(b.bullet?.elements).trim();
        if (text) lines.push(`- ${text}`);
        break;
      }
      case 13: {
        orderedCounter += 1;
        const text = renderFeishuElements(b.ordered?.elements).trim();
        if (text) lines.push(`${orderedCounter}. ${text}`);
        break;
      }
      case 14: {
        const lang = FEISHU_CODE_LANG[b.code?.style?.language ?? 1] ?? "";
        const codeText = renderFeishuElements(b.code?.elements);
        lines.push(`\`\`\`${lang}`, codeText, "```", "");
        break;
      }
      case 15: {
        const text = renderFeishuElements(b.quote?.elements).trim();
        if (text) lines.push(`> ${text}`, "");
        break;
      }
      case 17: {
        const done = Boolean(b.todo?.style?.done);
        const text = renderFeishuElements(b.todo?.elements).trim();
        if (text) lines.push(`- [${done ? "x" : " "}] ${text}`);
        break;
      }
      case 19: {
        const text = renderFeishuElements(b.callout?.elements).trim();
        if (text) lines.push(`> ${text}`, "");
        break;
      }
      case 22: {
        lines.push("---", "");
        break;
      }
      case 31: {
        const rowSize = b.table?.property?.row_size ?? 0;
        const colSize = b.table?.property?.column_size ?? 0;
        const cellIds = b.table?.cells ?? [];
        if (rowSize > 0 && colSize > 0 && cellIds.length >= rowSize * colSize) {
          for (let r = 0; r < rowSize; r += 1) {
            const rowCells: string[] = [];
            for (let c = 0; c < colSize; c += 1) {
              rowCells.push(renderCellText(cellIds[r * colSize + c] ?? ""));
            }
            lines.push(`| ${rowCells.join(" | ")} |`);
            if (r === 0) {
              lines.push(`| ${Array.from({ length: colSize }, () => "---").join(" | ")} |`);
            }
          }
          lines.push("");
        }
        break;
      }
      default:
        break;
    }
  }

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function feishuHeaderTemplate(tone: UnifiedImCardSpec["tone"]): string {
  switch (tone) {
    case "collide":
      return "red";
    case "wait":
      return "orange";
    case "done":
      return "green";
    default:
      return "blue";
  }
}

export function buildFeishuInteractiveCardPayload(card: UnifiedImCardSpec): Record<string, unknown> {
  const metaText = card.metaLines.filter(Boolean).join(" · ");
  const elements: Array<Record<string, unknown>> = [
    {
      tag: "markdown",
      content: `**${card.headline}**\n${card.summary}${metaText ? `\n\n<font color='grey'>${metaText}</font>` : ""}`,
    },
  ];

  const actions: Array<Record<string, unknown>> = card.buttons.map((btn) => ({
    tag: "button",
    text: { tag: "plain_text", content: btn.label },
    type: btn.style === "primary" ? "primary" : btn.style === "danger" ? "danger" : "default",
    value: {
      rossyAction: btn.action,
      targetId: btn.targetId,
      dispatchCardId: btn.dispatchCardId,
      projectId: card.projectId,
      ...(btn.extra ?? {}),
    },
  }));

  if (card.linkUrl) {
    actions.push({
      tag: "button",
      text: { tag: "plain_text", content: "在 Rossy 中打开" },
      type: "default",
      url: card.linkUrl,
    });
  }

  if (actions.length > 0) {
    elements.push({ tag: "action", actions });
  }

  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: feishuHeaderTemplate(card.tone),
      title: { tag: "plain_text", content: `[Rossy] ${card.title}` },
    },
    elements,
  };
}

export class FeishuChannelAdapter implements ImChannelAdapter {
  readonly platform = "feishu" as const;
  private readonly tokenCache = new Map<string, CachedToken>();

  private async getTenantAccessToken(ctx: ImIntegrationRuntimeContext): Promise<string> {
    const base = normalizeFeishuBaseUrl(ctx.apiBaseUrl);
    const cacheKey = `${ctx.workspaceId}::${ctx.integrationId}::${base}::${ctx.appId}::${hashSecretForCacheKey(ctx.appSecret)}`;
    const cached = this.tokenCache.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now() + 300_000) {
      return cached.token;
    }
    const res = await safePlatformFetch(
      ctx,
      `${base}/open-apis/auth/v3/tenant_access_token/internal`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ app_id: ctx.appId, app_secret: ctx.appSecret }),
      },
    );
    const data = (await res.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    };
    if (!res.ok || (typeof data.code === "number" && data.code !== 0) || !data.tenant_access_token) {
      throw new Error(`飞书获取 tenant_access_token 失败：${data.msg ?? `HTTP ${res.status}`}`);
    }
    const expireSec = typeof data.expire === "number" && data.expire > 60 ? data.expire : 7200;
    this.tokenCache.set(cacheKey, {
      token: data.tenant_access_token,
      expiresAtMs: Date.now() + expireSec * 1000,
    });
    return data.tenant_access_token;
  }

  async testConnection(
    ctx: ImIntegrationRuntimeContext,
  ): Promise<{ ok: boolean; detail: string }> {
    try {
      await this.getTenantAccessToken(ctx);
      return { ok: true, detail: "飞书自建应用凭证校验成功，已获取 tenant_access_token" };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  async verifyAndParseCallback(
    ctx: ImIntegrationRuntimeContext,
    req: ImCallbackHttpRequest,
  ): Promise<ParsedImCallback> {
    let outer: Record<string, unknown>;
    try {
      outer = JSON.parse(req.rawBody || "{}") as Record<string, unknown>;
    } catch {
      throw new Error("飞书回调 JSON 格式无效");
    }

    const headerTs = req.headers["x-lark-request-timestamp"] ?? "";
    const headerNonce = req.headers["x-lark-request-nonce"] ?? "";
    const headerSig = req.headers["x-lark-signature"] ?? "";
    const hasAnySigHeader = Boolean(headerTs || headerNonce || headerSig);

    let payload: Record<string, unknown> = outer;
    if (ctx.encryptKey) {
      // Strict anti-downgrade: once Encrypt Key is configured, NEVER accept unencrypted plaintext payloads.
      if (typeof outer.encrypt !== "string" || outer.encrypt.length === 0) {
        throw new Error("当前集成已配置 Encrypt Key，拒绝未加密的明文飞书回调");
      }
      if (hasAnySigHeader) {
        if (!verifyTimestampFreshnessSeconds(headerTs)) {
          throw new Error("飞书回调时间戳超出 5 分钟有效期");
        }
        if (!verifyFeishuSignature(headerTs, headerNonce, ctx.encryptKey, req.rawBody, headerSig)) {
          throw new Error("飞书回调 X-Lark-Signature 验签失败");
        }
      }
      const decrypted = decryptFeishuPayload(outer.encrypt, ctx.encryptKey);
      payload = JSON.parse(decrypted) as Record<string, unknown>;
      // Require signature headers + timestamp freshness on every real event / card action (only url_verification may omit headers)
      if (payload.type !== "url_verification") {
        if (!headerTs || !headerNonce || !headerSig) {
          throw new Error("飞书加密回调缺少必需的 X-Lark-Signature / Timestamp / Nonce 签名头");
        }
        if (!verifyTimestampFreshnessSeconds(headerTs)) {
          throw new Error("飞书回调时间戳超出 5 分钟有效期");
        }
        if (!verifyFeishuSignature(headerTs, headerNonce, ctx.encryptKey, req.rawBody, headerSig)) {
          throw new Error("飞书回调 X-Lark-Signature 验签失败");
        }
      }
    } else if (typeof outer.encrypt === "string" && outer.encrypt.length > 0) {
      throw new Error("收到飞书加密回调，但当前集成尚未配置 Encrypt Key");
    }

    // Strict Verification Token validation: when configured, token MUST be present and match in constant time.
    const tokenInPayload =
      typeof payload.token === "string"
        ? payload.token
        : typeof (payload.header as Record<string, unknown> | undefined)?.token === "string"
          ? String((payload.header as Record<string, unknown>).token)
          : undefined;
    if (ctx.verificationToken) {
      if (!tokenInPayload || !safeEqualStrings(tokenInPayload, ctx.verificationToken)) {
        throw new Error("飞书回调缺少 Verification Token 或校验不匹配");
      }
    }

    // 1. URL Verification Challenge
    if (payload.type === "url_verification" && typeof payload.challenge === "string") {
      return {
        kind: "url_verification",
        contentType: "application/json; charset=utf-8",
        responseBody: { challenge: payload.challenge },
      };
    }

    const header = (payload.header ?? {}) as Record<string, unknown>;
    const eventType = String(header.event_type ?? payload.type ?? "");
    const event = (payload.event ?? payload) as Record<string, unknown>;

    // 2. Interactive Card Action (Schema 2.0 `card.action.trigger` or legacy `action.value`)
    if (eventType === "card.action.trigger" || (event.action && typeof event.action === "object")) {
      const actionObj = (event.action ?? {}) as Record<string, unknown>;
      const value = (actionObj.value ?? {}) as Record<string, unknown>;
      const rawAction = String(value.rossyAction ?? "") as ImCardActionKind;
      const targetId = String(value.targetId ?? "").trim();
      const operator = (event.operator ?? {}) as Record<string, unknown>;
      const externalUserId = String(
        operator.open_id ??
          operator.user_id ??
          payload.open_id ??
          payload.user_id ??
          "",
      ).trim();
      if (!VALID_ACTIONS.has(rawAction) || !targetId || !externalUserId) {
        return { kind: "noop", reason: "忽略非 Rossy 卡片动作回调" };
      }
      const extra: Record<string, string> = {};
      for (const [k, v] of Object.entries(value)) {
        if (
          k !== "rossyAction" &&
          k !== "targetId" &&
          k !== "dispatchCardId" &&
          k !== "projectId" &&
          typeof v === "string"
        ) {
          extra[k] = v;
        }
      }
      const dispatchCardId =
        typeof value.dispatchCardId === "string" ? value.dispatchCardId : undefined;
      const rawMessageId =
        typeof (event.context as Record<string, unknown> | undefined)?.open_message_id === "string"
          ? String((event.context as Record<string, unknown>).open_message_id)
          : undefined;
      return {
        kind: "card_action",
        externalUserId,
        action: rawAction,
        targetId,
        ...(dispatchCardId ? { dispatchCardId } : {}),
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
        ...(rawMessageId ? { rawMessageId } : {}),
      };
    }

    // 3. Inbound IM message (`im.message.receive_v1`)
    if (eventType === "im.message.receive_v1") {
      const sender = (event.sender ?? {}) as Record<string, unknown>;
      const senderId = (sender.sender_id ?? {}) as Record<string, unknown>;
      const message = (event.message ?? {}) as Record<string, unknown>;
      const externalUserId = String(senderId.open_id ?? senderId.user_id ?? "").trim();
      const messageId = String(message.message_id ?? "").trim();
      const chatId = typeof message.chat_id === "string" ? message.chat_id : undefined;
      const chatType = message.chat_type === "p2p" ? "p2p" : "group";
      let rawText = "";
      if (typeof message.content === "string") {
        try {
          const parsedContent = JSON.parse(message.content) as { text?: string };
          rawText = String(parsedContent.text ?? "");
        } catch {
          rawText = message.content;
        }
      }
      // Strip Feishu mention placeholders like "@_user_1"
      const text = rawText.replace(/@_user_\d+\s*/g, "").trim();
      if (!externalUserId || !text) {
        return { kind: "noop", reason: "空消息或缺少发送者标识" };
      }
      const quickCmd = parseQuickImCommand(text);
      if (quickCmd) {
        return {
          kind: "card_action",
          externalUserId,
          action: quickCmd.action,
          targetId: quickCmd.targetId,
          ...(quickCmd.extra ? { extra: quickCmd.extra } : {}),
          ...(messageId ? { rawMessageId: messageId } : {}),
        };
      }
      return {
        kind: "inbound_message",
        externalUserId,
        ...(chatId ? { chatId } : {}),
        chatType,
        text,
        messageId: messageId || `fs_msg_${Date.now()}`,
        docUrls: extractFeishuDocUrls(text),
      };
    }

    return { kind: "noop", reason: `未订阅的飞书事件类型: ${eventType || "unknown"}` };
  }

  async sendInteractiveCard(
    ctx: ImIntegrationRuntimeContext,
    card: UnifiedImCardSpec,
  ): Promise<{ ok: boolean; externalMessageId?: string; error?: string }> {
    try {
      const token = await this.getTenantAccessToken(ctx);
      const base = normalizeFeishuBaseUrl(ctx.apiBaseUrl);
      const useEmail =
        card.targetType === "dm" && !card.externalTargetId && Boolean(card.fallbackEmail);
      const receiveIdType =
        card.targetType === "group" ? "chat_id" : useEmail ? "email" : "open_id";
      const receiveId = useEmail ? card.fallbackEmail! : card.externalTargetId;
      if (!receiveId) {
        return { ok: false, error: "缺少飞书接收目标 ID" };
      }

      const cardJson = buildFeishuInteractiveCardPayload(card);
      const res = await safePlatformFetch(
        ctx,
        `${base}/open-apis/im/v1/messages?receive_id_type=${receiveIdType}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json; charset=utf-8",
          },
          body: JSON.stringify({
            receive_id: receiveId,
            msg_type: "interactive",
            content: JSON.stringify(cardJson),
          }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        code?: number;
        msg?: string;
        data?: { message_id?: string };
      };
      if (!res.ok || (typeof data.code === "number" && data.code !== 0)) {
        return {
          ok: false,
          error: `飞书发送卡片失败(${data.code ?? res.status})：${data.msg ?? "未知错误"}`,
        };
      }
      return {
        ok: true,
        ...(data.data?.message_id ? { externalMessageId: data.data.message_id } : {}),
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
      replyToMessageId?: string;
    },
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const token = await this.getTenantAccessToken(ctx);
      const base = normalizeFeishuBaseUrl(ctx.apiBaseUrl);
      const url = input.replyToMessageId
        ? `${base}/open-apis/im/v1/messages/${encodeURIComponent(input.replyToMessageId)}/reply`
        : `${base}/open-apis/im/v1/messages?receive_id_type=${input.targetType === "group" ? "chat_id" : "open_id"}`;
      const body = input.replyToMessageId
        ? { msg_type: "text", content: JSON.stringify({ text: input.text }) }
        : {
            receive_id: input.externalTargetId,
            msg_type: "text",
            content: JSON.stringify({ text: input.text }),
          };
      const res = await safePlatformFetch(ctx, url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { code?: number; msg?: string };
      if (!res.ok || (typeof data.code === "number" && data.code !== 0)) {
        return { ok: false, error: data.msg ?? `HTTP ${res.status}` };
      }
      return { ok: true };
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
  ): Promise<{ httpResponse?: Record<string, unknown>; ok: boolean; error?: string }> {
    const { result } = input;
    const elements: Array<Record<string, unknown>> = [
      {
        tag: "markdown",
        content: `**${result.updatedStatusLabel}**${result.updatedSummary ? `\n${result.updatedSummary}` : ""}`,
      },
    ];
    if (result.linkUrl) {
      elements.push({
        tag: "action",
        actions: [
          {
            tag: "button",
            text: { tag: "plain_text", content: "在 Rossy 中查看" },
            type: "default",
            url: result.linkUrl,
          },
        ],
      });
    }
    return {
      ok: true,
      httpResponse: {
        toast: {
          type: result.ok ? "success" : "error",
          content: result.toastText,
        },
        ...(result.ok
          ? {
              card: {
                type: "raw",
                data: {
                  config: { wide_screen_mode: true },
                  header: {
                    template: "green",
                    title: { tag: "plain_text", content: `[Rossy] ${result.updatedStatusLabel}` },
                  },
                  elements,
                },
              },
            }
          : {}),
      },
    };
  }

  async resolveExternalUserByEmail(
    ctx: ImIntegrationRuntimeContext,
    email: string,
  ): Promise<string | null> {
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) return null;
    try {
      const token = await this.getTenantAccessToken(ctx);
      const base = normalizeFeishuBaseUrl(ctx.apiBaseUrl);
      const res = await safePlatformFetch(
        ctx,
        `${base}/open-apis/contact/v3/users/batch_get_id?user_id_type=open_id`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json; charset=utf-8",
          },
          body: JSON.stringify({ emails: [cleanEmail] }),
        },
      );
      const data = (await res.json().catch(() => ({}))) as {
        code?: number;
        data?: { user_list?: Array<{ user_id?: string; email?: string }> };
      };
      if (!res.ok || (typeof data.code === "number" && data.code !== 0)) return null;
      const found = data.data?.user_list?.find((u) => Boolean(u.user_id));
      return found?.user_id ?? null;
    } catch {
      return null;
    }
  }

  async fetchCloudDocumentMarkdown(
    ctx: ImIntegrationRuntimeContext,
    docUrl: string,
  ): Promise<CloudDocSnapshotResult> {
    const parsed = parseFeishuDocUrl(docUrl);
    if (!parsed) {
      throw new Error("仅支持解析飞书云文档 /docx/ 或知识库 /wiki/ 链接");
    }
    const token = await this.getTenantAccessToken(ctx);
    const base = normalizeFeishuBaseUrl(ctx.apiBaseUrl);
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    };

    let docToken = parsed.token;
    let docTitle = "";

    // Step 1: If Wiki URL, resolve underlying obj_token
    if (parsed.kind === "wiki") {
      const wikiRes = await safePlatformFetch(
        ctx,
        `${base}/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(parsed.token)}`,
        { method: "GET", headers: authHeaders },
        8_000,
      );
      const wikiJson = (await wikiRes.json().catch(() => ({}))) as {
        code?: number;
        msg?: string;
        data?: { node?: { obj_token?: string; obj_type?: string; title?: string } };
      };
      if (!wikiRes.ok || (typeof wikiJson.code === "number" && wikiJson.code !== 0)) {
        throw new Error(
          `读取飞书知识库节点失败(${wikiJson.code ?? wikiRes.status})：${wikiJson.msg ?? "请确认应用已获得该知识库可读权限"}`,
        );
      }
      const node = wikiJson.data?.node;
      if (!node?.obj_token) {
        throw new Error("未能在飞书知识库中解析到目标文档 Token");
      }
      if (node.obj_type && node.obj_type !== "docx" && node.obj_type !== "doc") {
        throw new Error(`当前飞书知识库节点类型为 ${node.obj_type}，暂仅支持 Docx 文档正文快照`);
      }
      docToken = node.obj_token;
      docTitle = String(node.title ?? "").trim();
    }

    // Step 2: Read document metadata (title + revision_id)
    let revisionId: string | undefined;
    try {
      const metaRes = await safePlatformFetch(
        ctx,
        `${base}/open-apis/docx/v1/documents/${encodeURIComponent(docToken)}`,
        { method: "GET", headers: authHeaders },
        8_000,
      );
      const metaJson = (await metaRes.json().catch(() => ({}))) as {
        code?: number;
        data?: { document?: { title?: string; revision_id?: number | string } };
      };
      if (metaRes.ok && (!metaJson.code || metaJson.code === 0)) {
        if (metaJson.data?.document?.title) {
          docTitle = String(metaJson.data.document.title).trim();
        }
        if (metaJson.data?.document?.revision_id !== undefined) {
          revisionId = String(metaJson.data.document.revision_id);
        }
      }
    } catch {
      // Metadata lookup is best-effort; blocks/raw_content remain authoritative.
    }

    // Step 3: Fetch paginated blocks and render GFM Markdown
    const allBlocks: FeishuDocxBlock[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const qs = new URLSearchParams({ page_size: "500" });
      if (pageToken) qs.set("page_token", pageToken);
      const blocksRes = await safePlatformFetch(
        ctx,
        `${base}/open-apis/docx/v1/documents/${encodeURIComponent(docToken)}/blocks?${qs.toString()}`,
        { method: "GET", headers: authHeaders },
        8_000,
      );
      const blocksJson = (await blocksRes.json().catch(() => ({}))) as {
        code?: number;
        msg?: string;
        data?: { items?: FeishuDocxBlock[]; has_more?: boolean; page_token?: string };
      };
      if (!blocksRes.ok || (typeof blocksJson.code === "number" && blocksJson.code !== 0)) {
        // Fallback to raw_content if blocks endpoint fails or lacks granular scope
        break;
      }
      if (Array.isArray(blocksJson.data?.items)) {
        allBlocks.push(...blocksJson.data.items);
      }
      if (!blocksJson.data?.has_more || !blocksJson.data.page_token) break;
      pageToken = blocksJson.data.page_token;
    }

    let markdown = allBlocks.length > 0 ? feishuBlocksToMarkdown(allBlocks, docTitle) : "";

    // Step 4: Fallback to raw_content endpoint if blocks yielded empty text
    if (!markdown.trim()) {
      const rawRes = await safePlatformFetch(
        ctx,
        `${base}/open-apis/docx/v1/documents/${encodeURIComponent(docToken)}/raw_content`,
        { method: "GET", headers: authHeaders },
        8_000,
      );
      const rawJson = (await rawRes.json().catch(() => ({}))) as {
        code?: number;
        msg?: string;
        data?: { content?: string };
      };
      if (!rawRes.ok || (typeof rawJson.code === "number" && rawJson.code !== 0)) {
        throw new Error(
          `拉取飞书文档正文失败(${rawJson.code ?? rawRes.status})：${rawJson.msg ?? "请将该文档对团队飞书应用授权可读"}`,
        );
      }
      markdown = String(rawJson.data?.content ?? "").trim();
    }

    if (!markdown.trim()) {
      throw new Error("飞书文档正文为空，未生成交接快照");
    }

    const MAX_DOC_MARKDOWN_CHARS = 512_000;
    if (markdown.length > MAX_DOC_MARKDOWN_CHARS) {
      markdown = `${markdown.slice(0, MAX_DOC_MARKDOWN_CHARS)}\n\n> [Rossy 截断提示：原飞书云文档正文超过 512KB 上限，已截断保存前部内容]`;
    }

    return {
      title: docTitle || `飞书文档_${docToken.slice(0, 8)}`,
      markdown,
      docToken,
      ...(revisionId ? { revisionId } : {}),
      sourceUrl: docUrl.trim(),
    };
  }
}
