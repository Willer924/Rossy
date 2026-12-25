import { isTauriRuntime, nativeBridge, rossyApi } from "../api";
import type {
  CoordinationTicket,
  DeviceSettingsV2,
  ProactiveResponderLogEntry,
} from "../types";
import {
  buildReadonlyTicketEvalPrompt,
  parseReadonlyEvalJson,
  type ParsedReadonlyAssessment,
} from "./proactiveResponderCore";

export { buildReadonlyTicketEvalPrompt, parseReadonlyEvalJson, type ParsedReadonlyAssessment };

const DEVICE_ID_KEY = "rossy_local_device_id_v1";
const PROACTIVE_LOG_KEY = "rossy_proactive_responder_logs_v1";
const PROACTIVE_TIMESTAMPS_KEY = "rossy_proactive_run_timestamps_v1";

export function getOrCreateLocalDeviceId(): string {
  if (typeof localStorage === "undefined") return "dev_headless";
  const existing = localStorage.getItem(DEVICE_ID_KEY)?.trim();
  if (existing) return existing;
  const created = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    localStorage.setItem(DEVICE_ID_KEY, created);
  } catch {
    // ignore storage failures
  }
  return created;
}

export function loadProactiveResponderLogs(): ProactiveResponderLogEntry[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(PROACTIVE_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ProactiveResponderLogEntry[]).slice(0, 30) : [];
  } catch {
    return [];
  }
}

export function appendProactiveResponderLog(
  entry: Omit<ProactiveResponderLogEntry, "id" | "timestamp">,
): ProactiveResponderLogEntry[] {
  const full: ProactiveResponderLogEntry = {
    id: `plog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  const next = [full, ...loadProactiveResponderLogs()].slice(0, 30);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(PROACTIVE_LOG_KEY, JSON.stringify(next));
    } catch {
      // ignore quota
    }
  }
  return next;
}

export function clearProactiveResponderLogs(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(PROACTIVE_LOG_KEY);
  } catch {
    // ignore
  }
}

export function isWithinHourlyProactiveQuota(maxRunsPerHour: number, nowMs = Date.now()): boolean {
  const cap = Math.max(1, Math.min(60, Math.round(maxRunsPerHour || 10)));
  if (typeof localStorage === "undefined") return true;
  try {
    const raw = localStorage.getItem(PROACTIVE_TIMESTAMPS_KEY);
    const arr: number[] = raw ? (JSON.parse(raw) as number[]) : [];
    const recent = arr.filter((ts) => typeof ts === "number" && nowMs - ts < 3600_000);
    return recent.length < cap;
  } catch {
    return true;
  }
}

export function recordProactiveRunTimestamp(nowMs = Date.now()): void {
  if (typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(PROACTIVE_TIMESTAMPS_KEY);
    const arr: number[] = raw ? (JSON.parse(raw) as number[]) : [];
    const recent = arr.filter((ts) => typeof ts === "number" && nowMs - ts < 3600_000);
    recent.push(nowMs);
    localStorage.setItem(PROACTIVE_TIMESTAMPS_KEY, JSON.stringify(recent.slice(-80)));
  } catch {
    // ignore
  }
}

// Single-concurrency FIFO queue so background read-only evals never thrash CPU
let queueTail: Promise<void> = Promise.resolve();

export function enqueueProactiveTicketEval(input: {
  ticketId: string;
  projectId: string;
  memberSummary: string;
  deviceSettings: DeviceSettingsV2;
  onDirtyWorkspaceDetected?: () => void;
  onSubmitted?: (summary: string) => void;
}): void {
  queueTail = queueTail
    .then(() => runSingleProactiveTicketEval(input))
    .catch(() => {
      // non-fatal background queue
    });
}

async function runSingleProactiveTicketEval(input: {
  ticketId: string;
  projectId: string;
  memberSummary: string;
  deviceSettings: DeviceSettingsV2;
  onDirtyWorkspaceDetected?: () => void;
  onSubmitted?: (summary: string) => void;
}): Promise<void> {
  const cfg = input.deviceSettings.proactiveResponder;
  if (!cfg?.enabled || !cfg.autoEvalTickets) return;
  if (!isTauriRuntime()) return;

  if (!isWithinHourlyProactiveQuota(cfg.maxRunsPerHour)) {
    appendProactiveResponderLog({
      eventKind: "ticket",
      targetId: input.ticketId,
      runner: cfg.runner,
      status: "skipped",
      summary: `已达本小时自动响应上限 (${cfg.maxRunsPerHour} 次)`,
      durationMs: 0,
    });
    return;
  }

  const repoPath =
    (input.projectId ? input.deviceSettings.repoPathsByProject?.[input.projectId] : undefined) ||
    input.deviceSettings.repoPath;
  if (!repoPath?.trim() && cfg.runner !== "tier1_only") {
    appendProactiveResponderLog({
      eventKind: "ticket",
      targetId: input.ticketId,
      runner: cfg.runner,
      status: "skipped",
      summary: "未配置当前项目的本机 Git 仓库映射路径",
      durationMs: 0,
    });
    return;
  }

  const deviceId = getOrCreateLocalDeviceId();
  let claimedTicket: CoordinationTicket | null = null;
  try {
    const claimRes = await rossyApi.claimLocalEvalForTicket(input.ticketId, {
      deviceId,
      leaseSeconds: Math.max(60, (cfg.timeoutSeconds || 60) + 30),
    });
    if (!claimRes.granted) {
      appendProactiveResponderLog({
        eventKind: "ticket",
        targetId: input.ticketId,
        runner: cfg.runner,
        status: "skipped",
        summary: `已由你的另一台设备 (${claimRes.holderDeviceId}) 认领处理`,
        durationMs: 0,
      });
      return;
    }
    claimedTicket = claimRes.ticket;
  } catch {
    return;
  }

  const startedAt = Date.now();
  try {
    recordProactiveRunTimestamp();
    const prompt = buildReadonlyTicketEvalPrompt(claimedTicket, input.memberSummary);
    const customBin =
      cfg.runner === "codex" || cfg.runner === "claude" || cfg.runner === "agy"
        ? input.deviceSettings.customRunnerPaths?.[cfg.runner]
        : undefined;

    const evalRes = await nativeBridge.runReadonlyAgentEval({
      runner: cfg.runner === "tier1_only" ? "auto" : cfg.runner,
      prompt,
      repoPath: repoPath.trim(),
      timeoutSeconds: cfg.timeoutSeconds || 60,
      ...(customBin ? { customBinaryPath: customBin } : {}),
    });

    if (!evalRes) {
      appendProactiveResponderLog({
        eventKind: (claimedTicket.round ?? 1) > 1 ? "round" : "ticket",
        targetId: input.ticketId,
        runner: cfg.runner,
        status: "failed",
        summary: "桌面端未返回评估结果",
        durationMs: Date.now() - startedAt,
      });
      return;
    }

    if (evalRes.dirtyWorkspaceDetected) {
      appendProactiveResponderLog({
        eventKind: (claimedTicket.round ?? 1) > 1 ? "round" : "ticket",
        targetId: input.ticketId,
        runner: evalRes.runner,
        status: "dirty_blocked",
        summary: evalRes.error || "检测到只读评估修改了工作区，已自动熔断",
        durationMs: evalRes.durationMs,
      });
      input.onDirtyWorkspaceDetected?.();
      return;
    }

    if (!evalRes.ok) {
      appendProactiveResponderLog({
        eventKind: (claimedTicket.round ?? 1) > 1 ? "round" : "ticket",
        targetId: input.ticketId,
        runner: evalRes.runner,
        status: "failed",
        summary: evalRes.error || "只读评估进程执行失败",
        durationMs: evalRes.durationMs,
      });
      return;
    }

    const parsed = parseReadonlyEvalJson(evalRes.output);
    if (!parsed) {
      appendProactiveResponderLog({
        eventKind: (claimedTicket.round ?? 1) > 1 ? "round" : "ticket",
        targetId: input.ticketId,
        runner: evalRes.runner,
        status: "failed",
        summary: "本地 CLI 返回内容无法解析为结构化评估 JSON",
        durationMs: evalRes.durationMs,
      });
      return;
    }

    await rossyApi.submitCoordinationAssessment(input.ticketId, parsed);
    appendProactiveResponderLog({
      eventKind: (claimedTicket.round ?? 1) > 1 ? "round" : "ticket",
      targetId: input.ticketId,
      runner: evalRes.runner,
      status: "submitted",
      summary: `R${claimedTicket.round ?? 1} [${parsed.verdict}] ${parsed.summary.slice(0, 120)}`,
      durationMs: evalRes.durationMs,
    });
    input.onSubmitted?.(parsed.summary);
  } finally {
    await rossyApi.releaseLocalEvalForTicket(input.ticketId, { deviceId }).catch(() => {
      // non-fatal lease cleanup
    });
  }
}

/**
 * Level B Hot Injection: when a human has explicitly approved a handoff or steering directive
 * and configured an active Codex session thread ID, immediately queue the message into that session.
 */
export async function tryHotInjectToActiveCodex(input: {
  deviceSettings: DeviceSettingsV2;
  projectId: string;
  targetId: string;
  message: string;
}): Promise<boolean> {
  const cfg = input.deviceSettings.proactiveResponder;
  const threadId = cfg?.activeCodexThreadId?.trim();
  if (!cfg?.enabled || !threadId || !isTauriRuntime()) return false;
  const cwd =
    (input.projectId ? input.deviceSettings.repoPathsByProject?.[input.projectId] : undefined) ||
    input.deviceSettings.repoPath ||
    undefined;
  const startedAt = Date.now();
  try {
    await nativeBridge.queueCodexSession({
      threadId,
      message: input.message,
      ...(cwd ? { cwd } : {}),
    });
    appendProactiveResponderLog({
      eventKind: "hot_inject",
      targetId: input.targetId,
      runner: "codex-queue",
      status: "submitted",
      summary: `已热注入活跃 Codex 会话 (${threadId.slice(0, 12)})`,
      durationMs: Date.now() - startedAt,
    });
    return true;
  } catch (err) {
    appendProactiveResponderLog({
      eventKind: "hot_inject",
      targetId: input.targetId,
      runner: "codex-queue",
      status: "failed",
      summary: err instanceof Error ? err.message : "热注入活跃会话失败",
      durationMs: Date.now() - startedAt,
    });
    return false;
  }
}
