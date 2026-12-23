import type {
  CoordinatorRunStep,
  CoordinatorScenario,
} from "../../../../packages/protocol/src/index.ts";
import {
  callCoordinatorLlmStep,
  type LlmChatMessage,
  type LlmEndpointConfig,
  type OpenAiToolDefinition,
} from "./llm-adapter.ts";
import { buildCoordinatorSystemPrompt } from "./prompts.ts";
import type { CandidateProposalDraft } from "./post-validator.ts";

export interface TerminalActionResult {
  kind: "noop" | "proposal";
  reason: string;
  draft?: CandidateProposalDraft;
}

export interface ToolExecutionOutcome {
  ok: boolean;
  outputText: string;
  outputSummary: string;
  isTerminal: boolean;
  terminalAction?: TerminalActionResult;
}

export interface CoordinatorToolExecutor {
  readOnlyTools: OpenAiToolDefinition[];
  terminalTools: OpenAiToolDefinition[];
  execute(name: string, args: Record<string, unknown>): ToolExecutionOutcome;
  getRawCorpora(): string[];
}

export interface AgentLoopRunResult {
  terminal: TerminalActionResult | null;
  steps: CoordinatorRunStep[];
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  usedCompatMode: "tool_calls" | "json_react";
  abortedReason?: string;
}

const DEFAULT_MAX_STEPS = 5;
const MAX_TOOL_CALLS_PER_STEP = 3;
const STEP_TIMEOUT_MS = 20_000;
const RUN_TIMEOUT_MS = 60_000;
const MAX_TOTAL_TOKENS_PER_RUN = 16_000;

function canonicalArgsKey(toolName: string, args: Record<string, unknown>): string {
  const keys = Object.keys(args).sort();
  const ordered: Record<string, unknown> = {};
  for (const k of keys) ordered[k] = args[k];
  return `${toolName}::${JSON.stringify(ordered)}`;
}

function summarizeArgs(args: Record<string, unknown>): string {
  const raw = JSON.stringify(args);
  return raw.length > 180 ? `${raw.slice(0, 179)}…` : raw;
}

/**
 * Bounded multi-step Tool-Use Agent Loop for Rossy Steward:
 * - Up to MAX_STEPS (default 5) reasoning/investigation iterations
 * - Parallel read-only investigation tool execution (up to 3 per step)
 * - Duplicate-call guard to prevent loops
 * - Hard token & wall-clock circuit breakers
 * - Forced terminal convergence on the final step
 */
export async function runBoundedCoordinatorAgentLoop(input: {
  scenario: CoordinatorScenario;
  initialUserPrompt: string;
  endpoint: LlmEndpointConfig;
  executor: CoordinatorToolExecutor;
  maxSteps?: number;
  maxTotalTokens?: number;
  stepTimeoutMs?: number;
  runTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<AgentLoopRunResult> {
  const maxSteps = Math.max(2, Math.min(6, input.maxSteps ?? DEFAULT_MAX_STEPS));
  const maxTotalTokens = Math.max(2000, input.maxTotalTokens ?? MAX_TOTAL_TOKENS_PER_RUN);
  const stepTimeoutMs = input.stepTimeoutMs ?? STEP_TIMEOUT_MS;
  const runTimeoutMs = input.runTimeoutMs ?? RUN_TIMEOUT_MS;
  const startedAt = Date.now();

  const initialCompat: "tool_calls" | "json_react" =
    input.endpoint.compatMode === "json_react" ? "json_react" : "tool_calls";

  let activeCompat: "tool_calls" | "json_react" = initialCompat;
  const allTools = [...input.executor.readOnlyTools, ...input.executor.terminalTools];
  const terminalNames = new Set(input.executor.terminalTools.map((t) => t.function.name));

  const messages: LlmChatMessage[] = [
    {
      role: "system",
      content: buildCoordinatorSystemPrompt(input.scenario, {
        compatMode: activeCompat,
        maxSteps,
      }),
    },
    { role: "user", content: input.initialUserPrompt },
  ];

  const steps: CoordinatorRunStep[] = [];
  const seenCalls = new Map<string, string>();
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;

  for (let stepIdx = 1; stepIdx <= maxSteps; stepIdx++) {
    const elapsed = Date.now() - startedAt;
    if (elapsed >= runTimeoutMs) {
      return {
        terminal: null,
        steps,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        durationMs: elapsed,
        usedCompatMode: activeCompat,
        abortedReason: `单次运行超过硬时长上限（${runTimeoutMs}ms）`,
      };
    }

    const isFinalStep = stepIdx === maxSteps;
    const toolsForStep = isFinalStep ? input.executor.terminalTools : allTools;
    if (isFinalStep) {
      messages.push({
        role: "user",
        content:
          "【收敛要求】这是最后一步。请基于目前已经收集到的事实，立即调用一个终结工具（finish_noop 或对应的 propose_* 工具），不要再调用只读调查工具。",
      });
    }

    const remainingMs = Math.max(3_000, runTimeoutMs - (Date.now() - startedAt));
    const llmRes = await callCoordinatorLlmStep({
      endpoint: {
        ...input.endpoint,
        compatMode: activeCompat === "json_react" ? "json_react" : input.endpoint.compatMode,
      },
      messages,
      tools: toolsForStep,
      forceToolUse: isFinalStep,
      timeoutMs: Math.min(stepTimeoutMs, remainingMs),
      ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
    });

    activeCompat = llmRes.usedCompatMode;
    totalPromptTokens += llmRes.promptTokens;
    totalCompletionTokens += llmRes.completionTokens;

    if (totalPromptTokens + totalCompletionTokens > maxTotalTokens) {
      return {
        terminal: null,
        steps,
        promptTokens: totalPromptTokens,
        completionTokens: totalCompletionTokens,
        durationMs: Date.now() - startedAt,
        usedCompatMode: activeCompat,
        abortedReason: `单次运行 Token 消耗超出硬上限（${totalPromptTokens + totalCompletionTokens}/${maxTotalTokens}）`,
      };
    }

    // No tool call returned: nudge model once (or treat as noop on final step)
    if (llmRes.toolCalls.length === 0) {
      messages.push({ role: "assistant", content: llmRes.content || "(empty)" });
      if (isFinalStep) {
        return {
          terminal: {
            kind: "noop",
            reason: llmRes.content.trim().slice(0, 240) || "模型未触发提案工具，默认静默结束",
          },
          steps,
          promptTokens: totalPromptTokens,
          completionTokens: totalCompletionTokens,
          durationMs: Date.now() - startedAt,
          usedCompatMode: activeCompat,
        };
      }
      messages.push({
        role: "user",
        content:
          "请通过工具调用推进调查，或直接调用 finish_noop / 提案工具给出明确结论。",
      });
      continue;
    }

    const boundedCalls = llmRes.toolCalls.slice(0, MAX_TOOL_CALLS_PER_STEP);

    // Record assistant tool_calls turn
    messages.push({
      role: "assistant",
      content: llmRes.content || null,
      tool_calls: boundedCalls.map((tc) => ({
        id: tc.id,
        type: "function" as const,
        function: {
          name: tc.name,
          arguments: JSON.stringify(tc.arguments),
        },
      })),
    });

    for (const tc of boundedCalls) {
      const callStart = Date.now();
      const cacheKey = canonicalArgsKey(tc.name, tc.arguments);

      // Duplicate read-only call guard
      if (!terminalNames.has(tc.name) && seenCalls.has(cacheKey)) {
        const dupMsg =
          "该工具与完全相同的参数之前已经调用过，请勿重复查询；请基于已有证据调查新信息或直接调用终结工具。";
        steps.push({
          step: stepIdx,
          toolName: tc.name,
          argsSummary: summarizeArgs(tc.arguments),
          outputSummary: "命中重复调用保护",
          durationMs: Date.now() - callStart,
          isTerminal: false,
          ok: true,
        });
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.name,
          content: dupMsg,
        });
        continue;
      }

      const execRes = input.executor.execute(tc.name, tc.arguments);
      if (!execRes.isTerminal) {
        seenCalls.set(cacheKey, execRes.outputText);
      }

      steps.push({
        step: stepIdx,
        toolName: tc.name,
        argsSummary: summarizeArgs(tc.arguments),
        outputSummary: execRes.outputSummary,
        durationMs: Date.now() - callStart,
        isTerminal: execRes.isTerminal,
        ok: execRes.ok,
      });

      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        name: tc.name,
        content: execRes.outputText,
      });

      if (execRes.isTerminal && execRes.terminalAction) {
        return {
          terminal: execRes.terminalAction,
          steps,
          promptTokens: totalPromptTokens,
          completionTokens: totalCompletionTokens,
          durationMs: Date.now() - startedAt,
          usedCompatMode: activeCompat,
        };
      }
    }
  }

  return {
    terminal: {
      kind: "noop",
      reason: "达到最大步数上限且未输出有效提案，自动静默结束",
    },
    steps,
    promptTokens: totalPromptTokens,
    completionTokens: totalCompletionTokens,
    durationMs: Date.now() - startedAt,
    usedCompatMode: activeCompat,
  };
}
