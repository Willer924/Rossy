import { createHash } from "node:crypto";
import type {
  ImCardActionKind,
  ImCardKind,
  ImChannelPlatform,
} from "../../../../packages/protocol/src/index.ts";
import {
  checkWebhookTargetResolution,
  validateWebhookUrl,
  type WebhookUrlPolicy,
} from "../webhooks.ts";

export function hashSecretForCacheKey(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex").slice(0, 16);
}

/**
 * Executes an outbound IM platform HTTP request with full SSRF defense-in-depth:
 * - Synchronous literal/private-host check (`validateWebhookUrl`)
 * - Asynchronous DNS resolution check (`checkWebhookTargetResolution`)
 * - Redirect disabled (`redirect: "manual"`) so public hosts cannot 302 into loopback/metadata
 * - Bounded per-request timeout (`AbortSignal.timeout`)
 */
export async function safePlatformFetch(
  ctx: ImIntegrationRuntimeContext,
  url: string,
  init: RequestInit,
  timeoutMs = 10_000,
): Promise<Response> {
  const syncErr = validateWebhookUrl(url, ctx.webhookPolicy);
  if (syncErr) throw new Error(syncErr);
  const dnsErr = await checkWebhookTargetResolution(url, ctx.webhookPolicy);
  if (dnsErr) throw new Error(dnsErr);

  const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
  return ctx.fetchImpl(url, {
    ...init,
    redirect: "manual",
    signal,
  });
}

export interface ImIntegrationRuntimeContext {
  integrationId: string;
  workspaceId: string;
  projectId: string;
  platform: ImChannelPlatform;
  name: string;
  appId: string;
  appSecret: string;
  agentId?: string;
  defaultChatId?: string;
  apiBaseUrl?: string;
  verificationToken?: string;
  encryptKey?: string;
  callbackToken: string;
  publicBaseUrl?: string;
  webhookPolicy: WebhookUrlPolicy;
  fetchImpl: typeof fetch;
}

export interface ImCardButtonSpec {
  label: string;
  action: ImCardActionKind;
  targetId: string;
  dispatchCardId: string;
  style?: "primary" | "default" | "danger";
  extra?: Record<string, string>;
}

export interface UnifiedImCardSpec {
  dispatchCardId: string;
  cardKind: ImCardKind;
  targetType: "dm" | "group";
  /** Platform recipient identifier: open_id / staffId / userid for DM, or chat_id / conversationId for group. */
  externalTargetId: string;
  /** Optional fallback email for platforms supporting email-based direct delivery (e.g. Feishu). */
  fallbackEmail?: string;
  projectId: string;
  projectName: string;
  nodeId: string;
  nodeTitle: string;
  title: string;
  headline: string;
  summary: string;
  metaLines: string[];
  linkUrl?: string;
  tone: "info" | "wait" | "collide" | "done";
  buttons: ImCardButtonSpec[];
}

export interface ImCallbackHttpRequest {
  method: string;
  query: URLSearchParams;
  headers: Record<string, string | undefined>;
  rawBody: string;
}

export type ParsedImCallback =
  | {
      kind: "url_verification";
      statusCode?: number;
      contentType: string;
      responseBody: string | Record<string, unknown>;
    }
  | {
      kind: "inbound_message";
      externalUserId: string;
      externalUserName?: string;
      externalEmail?: string;
      chatId?: string;
      chatType: "p2p" | "group";
      text: string;
      messageId: string;
      docUrls: string[];
      sessionWebhook?: string;
    }
  | {
      kind: "card_action";
      externalUserId: string;
      externalUserName?: string;
      action: ImCardActionKind;
      targetId: string;
      dispatchCardId?: string;
      extra?: Record<string, string>;
      responseCode?: string;
      rawMessageId?: string;
      originalCardTitle?: string;
    }
  | {
      kind: "noop";
      reason?: string;
    };

export interface ImActionExecutionResult {
  ok: boolean;
  toastText: string;
  updatedStatusLabel: string;
  updatedSummary?: string;
  linkUrl?: string;
}

export interface CloudDocSnapshotResult {
  title: string;
  markdown: string;
  docToken: string;
  revisionId?: string;
  sourceUrl: string;
}

export interface ImChannelAdapter {
  readonly platform: ImChannelPlatform;

  testConnection(
    ctx: ImIntegrationRuntimeContext,
  ): Promise<{ ok: boolean; detail: string }>;

  verifyAndParseCallback(
    ctx: ImIntegrationRuntimeContext,
    req: ImCallbackHttpRequest,
  ): Promise<ParsedImCallback>;

  sendInteractiveCard(
    ctx: ImIntegrationRuntimeContext,
    card: UnifiedImCardSpec,
  ): Promise<{ ok: boolean; externalMessageId?: string; error?: string }>;

  sendTextReply?(
    ctx: ImIntegrationRuntimeContext,
    input: {
      targetType: "dm" | "group";
      externalTargetId: string;
      text: string;
      replyToMessageId?: string;
      sessionWebhook?: string;
    },
  ): Promise<{ ok: boolean; error?: string }>;

  updateCardAfterAction?(
    ctx: ImIntegrationRuntimeContext,
    input: {
      action: Extract<ParsedImCallback, { kind: "card_action" }>;
      result: ImActionExecutionResult;
    },
  ): Promise<{ httpResponse?: Record<string, unknown>; ok: boolean; error?: string }>;

  resolveExternalUserByEmail?(
    ctx: ImIntegrationRuntimeContext,
    email: string,
  ): Promise<string | null>;

  fetchCloudDocumentMarkdown?(
    ctx: ImIntegrationRuntimeContext,
    docUrl: string,
  ): Promise<CloudDocSnapshotResult>;
}

/**
 * Shared quick text-command parser for DM/group text replies across DingTalk/WeCom/Feishu
 * when a user replies directly like "同意 dsp_xxx" / "发布 drf_xxx" / "认领 el_xxx".
 */
export function parseQuickImCommand(
  rawText: string,
): { action: ImCardActionKind; targetId: string; extra?: Record<string, string> } | null {
  const clean = rawText.replace(/^@[^\s]+\s*/g, "").trim();
  if (!clean) return null;
  const rules: Array<{ re: RegExp; action: ImCardActionKind; extraKey?: string }> = [
    { re: /^(?:同意|approve)\s+(dsp_[a-zA-Z0-9_-]+)$/i, action: "approve_dispatch" },
    { re: /^(?:忽略|dismiss)\s+(dsp_[a-zA-Z0-9_-]+)$/i, action: "dismiss_dispatch" },
    { re: /^(?:发布|确认发布|publish)\s+(drf_[a-zA-Z0-9_-]+)$/i, action: "approve_draft" },
    { re: /^(?:丢弃|忽略|discard)\s+(drf_[a-zA-Z0-9_-]+)$/i, action: "dismiss_draft" },
    { re: /^(?:认领|我来做|claim)\s+(el_[a-zA-Z0-9_-]+)$/i, action: "claim_elicitation" },
    { re: /^(?:确认纠偏|确认|approve)\s+(cp_[a-zA-Z0-9_-]+)$/i, action: "approve_steering" },
    { re: /^(?:忽略|dismiss)\s+(cp_[a-zA-Z0-9_-]+)$/i, action: "dismiss_proposal" },
    { re: /^(?:发送验收|确认发送验收|send_acceptance)\s+(acb_[a-zA-Z0-9_-]+)$/i, action: "send_acceptance_brief" },
    { re: /^(?:验收通过|通过验收|accept)\s+(acb_[a-zA-Z0-9_-]+)(?:\s+([\s\S]+))?$/i, action: "approve_acceptance", extraKey: "note" },
    { re: /^(?:打回|退回|拒绝验收|reject)\s+(acb_[a-zA-Z0-9_-]+)(?:\s+([\s\S]+))?$/i, action: "reject_acceptance", extraKey: "note" },
    { re: /^(?:采用方案|选方案|choose)\s+(cp_[a-zA-Z0-9_-]+)\s+([a-zA-Z0-9_-]+)$/i, action: "choose_decision_option", extraKey: "optionId" },
  ];
  for (const r of rules) {
    const m = r.re.exec(clean);
    if (m?.[1]) {
      const extraVal = m[2]?.trim();
      return {
        action: r.action,
        targetId: m[1],
        ...(r.extraKey && extraVal ? { extra: { [r.extraKey]: extraVal } } : {}),
      };
    }
  }
  return null;
}

export function extractFeishuDocUrls(text: string): string[] {
  const matches = text.match(
    /https?:\/\/[a-zA-Z0-9.-]+\.(?:feishu\.cn|larksuite\.com|larkoffice\.com)\/(?:docx|wiki)\/[a-zA-Z0-9_-]+[^\s)"'<>]*/gi,
  );
  if (!matches) return [];
  return Array.from(new Set(matches.map((u) => u.replace(/[.,;!?]+$/, ""))));
}
