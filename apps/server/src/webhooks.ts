import { createHmac, randomUUID } from "node:crypto";
import type { RossyWebhookEvent } from "../../../packages/protocol/src/index.ts";
import type { RossyStore, StoredAgentIdentity } from "./store.ts";

export function signWebhookPayload(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/**
 * Dispatches signed real-time webhooks to registered external/private Agents
 * (e.g. OpenClaw Gateway `/hooks/agent` or LangGraph FastAPI webhook endpoint).
 */
export async function dispatchAgentWebhooks(
  store: RossyStore,
  agents: StoredAgentIdentity[],
  event: RossyWebhookEvent,
  timeoutMs = 5000,
): Promise<void> {
  const targets = agents.filter((a) => Boolean(a.webhookUrl));
  if (targets.length === 0) return;

  const body = JSON.stringify({
    source: "rossy",
    ...event,
  });

  await Promise.allSettled(
    targets.map(async (agent) => {
      const targetUrl = agent.webhookUrl!;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const createdAt = new Date().toISOString();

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
        });
        store.insertWebhookDelivery({
          id: `wh_${randomUUID().slice(0, 8)}`,
          agentId: agent.id,
          eventType: event.type,
          targetUrl,
          statusCode: res.status,
          ok: res.ok,
          ...(!res.ok ? { error: `HTTP ${res.status}` } : {}),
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
          createdAt,
        });
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}
