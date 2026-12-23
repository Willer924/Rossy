import { createHmac } from "node:crypto";
import type {
  ChatBotEventType,
  ChatBotPlatform,
} from "../../../packages/protocol/src/index.ts";
import type { RossyStore, StoredProjectChatBot } from "./store.ts";
import {
  checkWebhookTargetResolution,
  validateWebhookUrl,
  type WebhookUrlPolicy,
} from "./webhooks.ts";

export interface ChatBotNotificationMessage {
  eventType: ChatBotEventType | "test";
  projectName: string;
  title: string;
  headline: string;
  summary: string;
  actorName?: string;
  nodeTitle?: string;
  linkUrl?: string;
  badge?: string;
}

export interface ChatBotSendResult {
  ok: boolean;
  statusCode?: number;
  error?: string;
  deliveredAt: string;
}

export function platformDisplayName(platform: ChatBotPlatform): string {
  switch (platform) {
    case "feishu":
      return "飞书";
    case "dingtalk":
      return "钉钉";
    case "wecom":
      return "企业微信";
    case "slack":
      return "Slack";
  }
}

export function signFeishuBot(timestampSec: string, secret: string): string {
  // Feishu custom bot v2 signature: HMAC-SHA256 with key = `${timestamp}\n${secret}`, empty message, base64.
  const key = `${timestampSec}\n${secret}`;
  return createHmac("sha256", key).update("").digest("base64");
}

export function signDingTalkBot(timestampMs: string, secret: string): string {
  // DingTalk custom bot signature: HMAC-SHA256 with key = secret, message = `${timestamp}\n${secret}`, base64.
  const stringToSign = `${timestampMs}\n${secret}`;
  return createHmac("sha256", secret).update(stringToSign).digest("base64");
}

export function buildChatBotRequest(
  platform: ChatBotPlatform,
  webhookUrl: string,
  message: ChatBotNotificationMessage,
  opts?: { secret?: string; nowMs?: number },
): { url: string; body: Record<string, unknown> } {
  const nowMs = opts?.nowMs ?? Date.now();
  const secret = opts?.secret?.trim() || "";
  const cleanUrl = webhookUrl.trim();
  const metaParts = [
    `项目：${message.projectName}`,
    message.nodeTitle ? `节点：${message.nodeTitle}` : null,
    message.actorName ? `发起人：${message.actorName}` : null,
  ].filter(Boolean);
  const metaLine = metaParts.join(" · ");
  const summaryText = message.summary.trim() || "请点击链接前往 Rossy 查看详情。";

  if (platform === "feishu") {
    const headerTemplate =
      message.eventType === "request.created" ||
      message.eventType === "file_lease.conflict" ||
      message.eventType === "steering.urgent"
        ? "red"
        : message.eventType === "artifact.handoff_delivered" ||
            message.eventType === "coordinator.proposal_created"
          ? "orange"
          : message.eventType === "graph_changeset.proposed" ||
              message.eventType === "agent_session.plan_proposed"
            ? "purple"
            : "blue";

    const elements: Array<Record<string, unknown>> = [
      {
        tag: "markdown",
        content: `**${message.headline}**\n${summaryText}\n\n<font color='grey'>${metaLine}</font>`,
      },
    ];
    if (message.linkUrl) {
      elements.push({
        tag: "action",
        actions: [
          {
            tag: "button",
            text: { tag: "plain_text", content: "在 Rossy 中查看" },
            type: "primary",
            url: message.linkUrl,
          },
        ],
      });
    }

    const body: Record<string, unknown> = {
      msg_type: "interactive",
      card: {
        config: { wide_screen_mode: true },
        header: {
          template: headerTemplate,
          title: {
            tag: "plain_text",
            content: `[Rossy] ${message.title}`,
          },
        },
        elements,
      },
    };
    if (secret) {
      const tsSec = String(Math.floor(nowMs / 1000));
      body.timestamp = tsSec;
      body.sign = signFeishuBot(tsSec, secret);
    }
    return { url: cleanUrl, body };
  }

  if (platform === "dingtalk") {
    let targetUrl = cleanUrl;
    if (secret) {
      const tsMs = String(nowMs);
      const sign = encodeURIComponent(signDingTalkBot(tsMs, secret));
      const sep = targetUrl.includes("?") ? "&" : "?";
      targetUrl = `${targetUrl}${sep}timestamp=${tsMs}&sign=${sign}`;
    }
    const lines = [
      `### [Rossy] ${message.title}`,
      `**${message.headline}**`,
      "",
      `> ${summaryText.replace(/\n+/g, "\n> ")}`,
      "",
      metaLine,
      ...(message.linkUrl ? ["", `[在 Rossy 中查看](${message.linkUrl})`] : []),
    ];
    return {
      url: targetUrl,
      body: {
        msgtype: "markdown",
        markdown: {
          title: `[Rossy] ${message.title}`,
          text: lines.join("\n"),
        },
      },
    };
  }

  if (platform === "wecom") {
    const lines = [
      `### [Rossy] ${message.title}`,
      `**${message.headline}**`,
      `> ${summaryText.replace(/\n+/g, " ")}`,
      `<font color="comment">${metaLine}</font>`,
      ...(message.linkUrl ? [`[在 Rossy 中查看](${message.linkUrl})`] : []),
    ];
    return {
      url: cleanUrl,
      body: {
        msgtype: "markdown",
        markdown: {
          content: lines.join("\n"),
        },
      },
    };
  }

  // Slack Block Kit
  const blocks: Array<Record<string, unknown>> = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: `[Rossy] ${message.title}`.slice(0, 150),
        emoji: true,
      },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${message.headline}*\n${summaryText}`,
      },
    },
    {
      type: "context",
      elements: [{ type: "mrkdwn", text: metaLine }],
    },
  ];
  if (message.linkUrl) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "在 Rossy 中查看" },
          url: message.linkUrl,
          style: "primary",
        },
      ],
    });
  }
  return {
    url: cleanUrl,
    body: {
      text: `[Rossy] ${message.title} — ${message.headline}: ${summaryText}`,
      blocks,
    },
  };
}

function inspectPlatformBodyError(platform: ChatBotPlatform, rawText: string): string | null {
  if (!rawText.trim()) return null;
  if (platform === "slack") {
    if (rawText.trim().toLowerCase() === "ok") return null;
  }
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    if (platform === "feishu") {
      const code = parsed.code ?? parsed.StatusCode;
      if (typeof code === "number" && code !== 0) {
        return `飞书返回错误(${code})：${String(parsed.msg ?? parsed.StatusMessage ?? "未知错误")}`;
      }
    } else if (platform === "dingtalk" || platform === "wecom") {
      if (typeof parsed.errcode === "number" && parsed.errcode !== 0) {
        return `${platformDisplayName(platform)}返回错误(${parsed.errcode})：${String(parsed.errmsg ?? "未知错误")}`;
      }
    } else if (platform === "slack") {
      if (parsed.ok === false) {
        return `Slack 返回错误：${String(parsed.error ?? "未知错误")}`;
      }
    }
  } catch {
    // Non-JSON 2xx responses (like Slack's plain "ok") are valid.
  }
  return null;
}

export async function sendChatBotNotification(
  bot: StoredProjectChatBot,
  message: ChatBotNotificationMessage,
  options?: { policy?: WebhookUrlPolicy; timeoutMs?: number },
): Promise<ChatBotSendResult> {
  const deliveredAt = new Date().toISOString();
  const policy: WebhookUrlPolicy = options?.policy ?? { allowPrivateHosts: false };

  const urlErr = validateWebhookUrl(bot.webhookUrl, policy);
  if (urlErr) {
    return { ok: false, error: urlErr, deliveredAt };
  }
  const dnsErr = await checkWebhookTargetResolution(bot.webhookUrl, policy);
  if (dnsErr) {
    return { ok: false, error: dnsErr, deliveredAt };
  }

  const built = buildChatBotRequest(bot.platform, bot.webhookUrl, message, {
    ...(bot.secret ? { secret: bot.secret } : {}),
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 6000);
  try {
    const res = await fetch(built.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "User-Agent": "Rossy-ChatBot/0.5",
      },
      body: JSON.stringify(built.body),
      signal: controller.signal,
      redirect: "error",
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      return {
        ok: false,
        statusCode: res.status,
        error: `HTTP ${res.status}${text ? `: ${text.slice(0, 160)}` : ""}`,
        deliveredAt,
      };
    }
    const bodyErr = inspectPlatformBodyError(bot.platform, text);
    if (bodyErr) {
      return {
        ok: false,
        statusCode: res.status,
        error: bodyErr,
        deliveredAt,
      };
    }
    return { ok: true, statusCode: res.status, deliveredAt };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      deliveredAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function dispatchProjectChatBots(
  store: RossyStore,
  projectId: string,
  message: ChatBotNotificationMessage,
  options?: { policy?: WebhookUrlPolicy },
): Promise<void> {
  if (message.eventType === "test") return;
  const bots = store
    .listProjectChatBots(projectId)
    .filter((b) => b.enabled && b.events.includes(message.eventType as ChatBotEventType));
  if (bots.length === 0) return;

  await Promise.all(
    bots.map(async (bot) => {
      const result = await sendChatBotNotification(bot, message, options);
      store.updateProjectChatBotDelivery(bot.id, {
        lastStatus: result.ok ? "ok" : "error",
        ...(result.error ? { lastError: result.error } : { lastError: null }),
        lastDeliveredAt: result.deliveredAt,
      });
    }),
  );
}
