import type { CoordinatorCompatMode } from "../../../../packages/protocol/src/index.ts";
import { validateWebhookUrl, type WebhookUrlPolicy } from "../webhooks.ts";

export interface OpenAiToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type LlmChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: "function";
        function: { name: string; arguments: string };
      }>;
    }
  | {
      role: "tool";
      tool_call_id: string;
      name: string;
      content: string;
    };

export interface LlmStepResult {
  content: string;
  toolCalls: LlmToolCall[];
  promptTokens: number;
  completionTokens: number;
  usedCompatMode: "tool_calls" | "json_react";
  rawFinishReason?: string;
}

export interface LlmEndpointConfig {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  compatMode: CoordinatorCompatMode;
}

export function normalizeOpenAiBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed.slice(0, -"/chat/completions".length);
  }
  return trimmed;
}

export function validateCoordinatorLlmBaseUrl(
  rawUrl: string,
  allowPrivateHosts: boolean,
): string | null {
  const normalized = normalizeOpenAiBaseUrl(rawUrl);
  if (!normalized) return "请填写 LLM API Base URL（例如 https://api.openai.com/v1 或本机 Ollama 地址）";
  const policy: WebhookUrlPolicy = {
    allowPrivateHosts,
  };
  const err = validateWebhookUrl(`${normalized}/chat/completions`, policy);
  if (err) {
    return `LLM API 地址安全校验未通过：${err}`;
  }
  return null;
}

function safeJsonParseObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== "string") return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === "object" && !Array.isArray(direct)) {
      return direct as Record<string, unknown>;
    }
  } catch {
    // scan for balanced braces
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function parseJsonReactToolCalls(content: string): LlmToolCall[] {
  const parsed = extractFirstJsonObject(content);
  if (!parsed) return [];
  const calls: LlmToolCall[] = [];
  if (Array.isArray(parsed.tool_calls)) {
    parsed.tool_calls.forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const rec = item as Record<string, unknown>;
      const name = typeof rec.name === "string" ? rec.name.trim() : "";
      if (!name) return;
      calls.push({
        id: `react_${Date.now()}_${idx}`,
        name,
        arguments: safeJsonParseObject(rec.arguments),
      });
    });
  } else if (typeof parsed.action === "string" && parsed.action.trim()) {
    calls.push({
      id: `react_${Date.now()}_0`,
      name: parsed.action.trim(),
      arguments: safeJsonParseObject(parsed.arguments ?? parsed.input),
    });
  }
  return calls;
}

function isToolUnsupportedError(status: number, bodyText: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /tool|function|unsupported|not supported/i.test(bodyText);
}

export async function callCoordinatorLlmStep(input: {
  endpoint: LlmEndpointConfig;
  messages: LlmChatMessage[];
  tools: OpenAiToolDefinition[];
  forceToolUse?: boolean;
  timeoutMs?: number;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}): Promise<LlmStepResult> {
  const fetchFn = input.fetchImpl ?? fetch;
  const baseUrl = normalizeOpenAiBaseUrl(input.endpoint.apiBaseUrl);
  const url = `${baseUrl}/chat/completions`;
  const timeoutMs = Math.max(3_000, Math.min(45_000, input.timeoutMs ?? 20_000));
  const maxTokens = Math.max(256, Math.min(2048, input.maxTokens ?? 1200));

  const attemptMode = async (
    mode: "tool_calls" | "json_react",
  ): Promise<{ ok: true; res: LlmStepResult } | { ok: false; status: number; bodyText: string }> => {
    const body: Record<string, unknown> = {
      model: input.endpoint.model,
      messages:
        mode === "tool_calls"
          ? input.messages
          : input.messages.map((m) => {
              if (m.role === "tool") {
                return {
                  role: "user",
                  content: `[Tool Result: ${m.name}]\n${m.content}`,
                };
              }
              if (m.role === "assistant" && m.tool_calls && m.tool_calls.length > 0) {
                return {
                  role: "assistant",
                  content: JSON.stringify({
                    tool_calls: m.tool_calls.map((tc) => ({
                      name: tc.function.name,
                      arguments: safeJsonParseObject(tc.function.arguments),
                    })),
                  }),
                };
              }
              return { role: m.role, content: m.content ?? "" };
            }),
      temperature: 0.1,
      max_tokens: maxTokens,
    };

    if (mode === "tool_calls" && input.tools.length > 0) {
      body.tools = input.tools;
      body.tool_choice = input.forceToolUse ? "required" : "auto";
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (input.endpoint.apiKey.trim()) {
      headers.Authorization = `Bearer ${input.endpoint.apiKey.trim()}`;
    }

    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const bodyText = (await response.text().catch(() => "")).slice(0, 500);
      return { ok: false, status: response.status, bodyText };
    }

    const data = (await response.json()) as Record<string, unknown>;
    const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
    const firstChoice = choices[0] ?? {};
    const msg =
      firstChoice.message && typeof firstChoice.message === "object"
        ? (firstChoice.message as Record<string, unknown>)
        : {};
    const usage =
      data.usage && typeof data.usage === "object"
        ? (data.usage as Record<string, unknown>)
        : {};
    const promptTokens = Math.max(0, Number(usage.prompt_tokens ?? 0) || 0);
    const completionTokens = Math.max(0, Number(usage.completion_tokens ?? 0) || 0);
    const content = typeof msg.content === "string" ? msg.content : "";
    const finishReason =
      typeof firstChoice.finish_reason === "string" ? firstChoice.finish_reason : undefined;

    let toolCalls: LlmToolCall[] = [];
    if (mode === "tool_calls" && Array.isArray(msg.tool_calls)) {
      toolCalls = (msg.tool_calls as Array<Record<string, unknown>>)
        .map((tc, idx) => {
          const fn =
            tc.function && typeof tc.function === "object"
              ? (tc.function as Record<string, unknown>)
              : {};
          const name = typeof fn.name === "string" ? fn.name.trim() : "";
          if (!name) return null;
          return {
            id: typeof tc.id === "string" && tc.id.trim() ? tc.id.trim() : `call_${Date.now()}_${idx}`,
            name,
            arguments: safeJsonParseObject(fn.arguments),
          };
        })
        .filter((x): x is LlmToolCall => x !== null);
    }

    if (toolCalls.length === 0 && content.trim()) {
      toolCalls = parseJsonReactToolCalls(content);
    }

    return {
      ok: true,
      res: {
        content,
        toolCalls,
        promptTokens,
        completionTokens,
        usedCompatMode: mode,
        ...(finishReason ? { rawFinishReason: finishReason } : {}),
      },
    };
  };

  const preferred: "tool_calls" | "json_react" =
    input.endpoint.compatMode === "json_react" ? "json_react" : "tool_calls";
  const first = await attemptMode(preferred);
  if (first.ok) return first.res;

  if (
    preferred === "tool_calls" &&
    input.endpoint.compatMode === "auto" &&
    isToolUnsupportedError(first.status, first.bodyText)
  ) {
    const second = await attemptMode("json_react");
    if (second.ok) return second.res;
    throw new Error(`LLM 兼容模式请求失败（HTTP ${second.status}）：${second.bodyText}`);
  }

  throw new Error(`LLM 请求失败（HTTP ${first.status}）：${first.bodyText}`);
}

export async function testCoordinatorLlmConnection(input: {
  endpoint: LlmEndpointConfig;
  allowPrivateHosts: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  ok: boolean;
  latencyMs: number;
  supportsToolCalls: boolean;
  resolvedCompatMode: "tool_calls" | "json_react";
  error?: string;
}> {
  const urlErr = validateCoordinatorLlmBaseUrl(
    input.endpoint.apiBaseUrl,
    input.allowPrivateHosts,
  );
  if (urlErr) {
    return {
      ok: false,
      latencyMs: 0,
      supportsToolCalls: false,
      resolvedCompatMode: "json_react",
      error: urlErr,
    };
  }
  if (!input.endpoint.model.trim()) {
    return {
      ok: false,
      latencyMs: 0,
      supportsToolCalls: false,
      resolvedCompatMode: "json_react",
      error: "请填写模型名称（例如 gpt-4o-mini、gemini-2.5-flash、deepseek-chat 或 qwen2.5:7b）",
    };
  }

  const started = Date.now();
  try {
    const probeTool: OpenAiToolDefinition = {
      type: "function",
      function: {
        name: "ping_ok",
        description: "Confirm coordinator tool-calling connectivity.",
        parameters: {
          type: "object",
          properties: { status: { type: "string" } },
          required: ["status"],
          additionalProperties: false,
        },
      },
    };
    const res = await callCoordinatorLlmStep({
      endpoint: input.endpoint,
      messages: [
        { role: "system", content: "Reply briefly or call ping_ok with status='ok'." },
        { role: "user", content: "Connectivity test." },
      ],
      tools: [probeTool],
      timeoutMs: 12_000,
      maxTokens: 64,
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });
    return {
      ok: true,
      latencyMs: Date.now() - started,
      supportsToolCalls: res.usedCompatMode === "tool_calls",
      resolvedCompatMode: res.usedCompatMode,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      supportsToolCalls: false,
      resolvedCompatMode: "json_react",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
