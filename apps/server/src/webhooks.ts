import { createHmac, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { RossyWebhookEvent } from "../../../packages/protocol/src/index.ts";
import type { RossyStore, StoredAgentIdentity } from "./store.ts";

export function signWebhookPayload(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

export interface WebhookUrlPolicy {
  /**
   * When true, loopback / private / link-local targets are permitted
   * (demo mode for local development, or ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS=1 on trusted intranets).
   */
  allowPrivateHosts: boolean;
}

function parseIPv4(host: string): number[] | null {
  if (isIP(host) !== 4) return null;
  return host.split(".").map((p) => Number(p));
}

function isPrivateIPv4(octets: number[]): boolean {
  const [a = 0, b = 0] = octets;
  return (
    a === 0 || // "this" network
    a === 10 || // RFC1918
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // RFC1918
    (a === 192 && b === 168) || // RFC1918
    (a === 192 && b === 0) || // IETF protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast / reserved / broadcast
  );
}

/** Expands an IPv6 literal (incl. embedded dotted IPv4 tail) to 8 16-bit words. */
function expandIPv6(host: string): number[] | null {
  let h = host.toLowerCase();
  const zone = h.indexOf("%");
  if (zone >= 0) h = h.slice(0, zone);
  // Embedded dotted IPv4 tail (e.g. ::ffff:127.0.0.1, ::127.0.0.1)
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (v4Tail?.[1]) {
    const o = parseIPv4(v4Tail[1]);
    if (!o) return null;
    const [a = 0, b = 0, c = 0, d = 0] = o;
    h = h.slice(0, -v4Tail[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(":").map((x) => parseInt(x, 16)) : []);
  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : fill < 0) return null;
  const words = [...head, ...Array(Math.max(0, fill)).fill(0), ...tail];
  if (words.length !== 8 || words.some((w) => !Number.isFinite(w) || w < 0 || w > 0xffff)) return null;
  return words;
}

function v4FromWords(hi: number, lo: number): number[] {
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

function isPrivateIPv6(host: string): boolean {
  const w = expandIPv6(host);
  if (!w) return true; // unparseable literal: fail closed
  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0, w7 = 0] = w;
  const zero = (...xs: number[]) => xs.every((x) => x === 0);
  // ::/96 (unspecified, loopback, deprecated IPv4-compatible ::a.b.c.d)
  if (zero(w0, w1, w2, w3, w4, w5)) return isPrivateIPv4(v4FromWords(w6, w7));
  // ::ffff:0:0/96 IPv4-mapped
  if (zero(w0, w1, w2, w3, w4) && w5 === 0xffff) return isPrivateIPv4(v4FromWords(w6, w7));
  // ::ffff:0:a.b.c.d IPv4-translated
  if (zero(w0, w1, w2, w3) && w4 === 0xffff && w5 === 0) return isPrivateIPv4(v4FromWords(w6, w7));
  // 64:ff9b::/96 NAT64 well-known prefix
  if (w0 === 0x64 && w1 === 0xff9b && zero(w2, w3, w4, w5)) return isPrivateIPv4(v4FromWords(w6, w7));
  // 64:ff9b:1::/48 local-use NAT64
  if (w0 === 0x64 && w1 === 0xff9b && w2 === 1) return true;
  // 2002::/16 6to4 embeds IPv4 in words 1-2
  if (w0 === 0x2002) return isPrivateIPv4(v4FromWords(w1, w2));
  // 2001:0::/32 Teredo (obfuscated IPv4) – reject
  if (w0 === 0x2001 && w1 === 0) return true;
  if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((w0 & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((w0 & 0xff00) === 0xff00) return true; // multicast
  return false;
}

function isPrivateAddress(addr: string): boolean {
  const v4 = parseIPv4(addr);
  if (v4) return isPrivateIPv4(v4);
  if (isIP(addr) === 6) return isPrivateIPv6(addr);
  return true;
}

/**
 * Resolves a webhook hostname and rejects it when ANY resolved address is private
 * (blocks e.g. 127.0.0.1.nip.io). Literal IPs were already checked by validateWebhookUrl.
 * Residual risk: DNS rebinding between this lookup and fetch's own lookup (TOCTOU).
 */
export async function checkWebhookTargetResolution(
  rawUrl: string,
  policy: WebhookUrlPolicy,
): Promise<string | null> {
  if (policy.allowPrivateHosts) return null;
  let host: string;
  try {
    host = new URL(rawUrl.trim()).hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  } catch {
    return "Webhook URL 格式无效";
  }
  if (isIP(host)) return null;
  try {
    const addrs = await lookup(host, { all: true, verbatim: true });
    if (addrs.length === 0) return `无法解析 Webhook 主机名（${host}）`;
    const bad = addrs.find((a) => isPrivateAddress(a.address));
    if (bad) {
      return `安全拦截：Webhook 主机名 ${host} 解析到私有/回环地址（${bad.address}）`;
    }
    return null;
  } catch (err) {
    return `无法解析 Webhook 主机名（${host}）：${err instanceof Error ? err.message : String(err)}`;
  }
}

/**
 * Validates an outbound Agent webhook URL (S5 / SSRF guard).
 * Returns an error message, or `null` when the URL is acceptable.
 *
 * Synchronous check (literal IPs incl. IPv6 forms with embedded IPv4, internal names).
 * Hostnames are additionally DNS-checked at send time by checkWebhookTargetResolution.
 */
export function validateWebhookUrl(rawUrl: string, policy: WebhookUrlPolicy): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return "Webhook URL 格式无效";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return "Webhook URL 仅支持 http(s) 协议";
  }
  if (url.username || url.password) {
    return "Webhook URL 不允许内嵌用户名或密码";
  }
  if (policy.allowPrivateHosts) return null;

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host) return "Webhook URL 缺少主机名";
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata" ||
    host === "metadata.google.internal"
  ) {
    return `安全拦截：严格模式下不允许向内网/本机地址（${host}）投递 Webhook`;
  }
  const v4 = parseIPv4(host);
  if (v4 && isPrivateIPv4(v4)) {
    return `安全拦截：严格模式下不允许向私有/回环/链路本地地址（${host}）投递 Webhook`;
  }
  if (isIP(host) === 6 && isPrivateIPv6(host)) {
    return `安全拦截：严格模式下不允许向私有/回环/链路本地地址（${host}）投递 Webhook`;
  }
  // Bare decimal / hex integer hosts (e.g. http://2130706433/) are normalized by WHATWG URL
  // into dotted IPv4, so they are already covered above.
  return null;
}

/**
 * Dispatches signed real-time webhooks to registered external/private Agents
 * (e.g. OpenClaw Gateway `/hooks/agent` or LangGraph FastAPI webhook endpoint).
 *
 * Callers are responsible for recipient filtering (revoked / project allow-list / visibility);
 * this function still skips revoked agents and enforces the URL policy as defense in depth.
 */
export async function dispatchAgentWebhooks(
  store: RossyStore,
  agents: StoredAgentIdentity[],
  event: RossyWebhookEvent,
  options: { timeoutMs?: number; policy?: WebhookUrlPolicy } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const policy = options.policy ?? { allowPrivateHosts: false };
  const targets = agents.filter((a) => Boolean(a.webhookUrl) && !a.revokedAt);
  if (targets.length === 0) return;

  const body = JSON.stringify({
    source: "rossy",
    ...event,
  });

  await Promise.allSettled(
    targets.map(async (agent) => {
      const targetUrl = agent.webhookUrl!;
      const createdAt = new Date().toISOString();
      const policyError =
        validateWebhookUrl(targetUrl, policy) ??
        (await checkWebhookTargetResolution(targetUrl, policy));
      if (policyError) {
        store.insertWebhookDelivery({
          id: `wh_${randomUUID().slice(0, 8)}`,
          agentId: agent.id,
          eventType: event.type,
          targetUrl,
          ok: false,
          error: policyError,
          projectId: event.projectId,
          createdAt,
        });
        return;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "x-rossy-source": "rossy",
          "x-rossy-event": event.type,
          "x-rossy-agent-id": agent.id,
          ...(agent.webhookSecret
            ? { "x-rossy-signature": signWebhookPayload(body, agent.webhookSecret) }
            : {}),
        };
        const res = await fetch(targetUrl, {
          method: "POST",
          headers,
          body,
          signal: controller.signal,
          // Never follow redirects: a public URL could otherwise bounce us into the intranet.
          redirect: "manual",
        });
        store.insertWebhookDelivery({
          id: `wh_${randomUUID().slice(0, 8)}`,
          agentId: agent.id,
          eventType: event.type,
          targetUrl,
          statusCode: res.status,
          ok: res.ok,
          ...(!res.ok ? { error: `HTTP ${res.status}` } : {}),
          projectId: event.projectId,
          createdAt,
        });
      } catch (err) {
        store.insertWebhookDelivery({
          id: `wh_${randomUUID().slice(0, 8)}`,
          agentId: agent.id,
          eventType: event.type,
          targetUrl,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          projectId: event.projectId,
          createdAt,
        });
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}
