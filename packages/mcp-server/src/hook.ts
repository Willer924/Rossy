#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { CURRENT_ROSSY_PLUGIN_VERSION } from "../../protocol/src/types.ts";

export type HookClientKind = "antigravity" | "codex" | "workbuddy" | "claude";

export const ROSSY_HOOK_PLUGIN_VERSION = CURRENT_ROSSY_PLUGIN_VERSION;

export interface HookAuthConfig {
  serverUrl: string;
  agentId?: string;
  agentToken?: string;
  agentName?: string;
}

export interface PendingApprovedDispatch {
  dispatchId: string;
  projectId: string;
  projectName?: string;
  targetKind: "artifact" | "request" | "continuation";
  purpose?: "analysis" | "private_draft" | "collaboration";
  nodeId: string;
  nodeTitle: string;
  nodePrimaryOwnerName?: string;
  sourceNodeId: string;
  sourceNodeTitle: string;
  senderName: string;
  title: string;
  summary: string;
  artifactId?: string;
  artifactVersion?: number;
  requestId?: string;
  requestIntent?: "ask" | "handoff" | "accept" | "deliver";
  handoffMode?: "replace_primary" | "add_co_owner";
  handoffDecision?: "pending" | "accepted" | "declined" | "cancelled";
  provider?: string;
  uri?: string;
  readable?: boolean;
  totalChars?: number;
  hasMore?: boolean;
  content?: string | null;
  requestBody?: string;
  blocking?: boolean;
  priority?: string;
  acceptanceCriteria?: string[];
}

export interface PendingConsentDispatch {
  dispatchId: string;
  projectId: string;
  projectName?: string;
  targetKind: "artifact" | "request";
  nodeId: string;
  nodeTitle: string;
  nodePrimaryOwnerName?: string;
  sourceNodeId: string;
  sourceNodeTitle: string;
  senderName: string;
  title: string;
  summary: string;
  artifactId?: string;
  artifactVersion?: number;
  requestId?: string;
  requestIntent?: "ask" | "handoff" | "accept" | "deliver";
  handoffMode?: "replace_primary" | "add_co_owner";
  handoffDecision?: "pending" | "accepted" | "declined" | "cancelled";
}

export interface PendingSteeringDirective {
  directiveId: string;
  projectId: string;
  nodeId: string;
  nodeTitle: string;
  authorName: string;
  priority: "normal" | "urgent";
  body: string;
  artifactId?: string;
  artifactVersion?: number;
  quote?: string;
  createdAt: string;
}

export interface MatchedProjectLore {
  id: string;
  projectId: string;
  title: string;
  body: string;
  category: string;
  scopeGlobs: string[];
  pinned: boolean;
}

export interface PendingCoordinationTicket {
  ticketId: string;
  projectId: string;
  projectName?: string;
  scenario: string;
  triggerSummary: string;
  involvedNodeIds: string[];
  proposalId?: string;
  round?: number;
  maxRounds?: number;
  roundBriefText?: string;
  deadlineAt: string;
  chainDossierText?: string;
}

export interface PendingDispatchesPayload {
  memberId?: string;
  agentId?: string | null;
  agentName?: string | null;
  serverPluginVersion?: string;
  pluginUpgradeNotice?: string;
  approvedItems: PendingApprovedDispatch[];
  awaitingConsentItems: PendingConsentDispatch[];
  steeringDirectives?: PendingSteeringDirective[];
  matchedLore?: MatchedProjectLore[];
  coordinationTickets?: PendingCoordinationTicket[];
}

export function normalizeHookClient(raw?: string): HookClientKind {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "antigravity" || s === "agy") return "antigravity";
  if (s === "workbuddy" || s === "codebuddy") return "workbuddy";
  if (s === "claude" || s === "claude_code" || s === "claude-code") return "claude";
  return "codex";
}

export function formatHookOutput(
  client: HookClientKind,
  eventName: string,
  injectedText: string,
): Record<string, unknown> {
  const clean = injectedText.trim();
  if (!clean) return {};

  if (client === "antigravity") {
    const step = {
      systemMessage: {
        systemMessage: clean,
      },
    };
    if (eventName === "SessionStart") {
      return { injectSteps: [step] };
    }
    return {
      injectSteps: [step],
      terminationBehavior: "",
    };
  }

  const normalizedEvent =
    eventName === "SessionStart" ? "SessionStart" : "UserPromptSubmit";
  return {
    hookSpecificOutput: {
      hookEventName: normalizedEvent,
      additionalContext: clean,
    },
  };
}

export function buildInjectedContext(
  payload: PendingDispatchesPayload,
  alreadyRemindedIds: Set<string>,
): {
  text: string;
  consumedIds: string[];
  newlyRemindedIds: string[];
} {
  const approved = Array.isArray(payload.approvedItems) ? payload.approvedItems : [];
  const awaiting = (Array.isArray(payload.awaitingConsentItems) ? payload.awaitingConsentItems : [])
    .filter((item) => !alreadyRemindedIds.has(item.dispatchId));
  const steerings = Array.isArray(payload.steeringDirectives) ? payload.steeringDirectives : [];
  const matchedLore = Array.isArray(payload.matchedLore) ? payload.matchedLore : [];
  const coordTickets = (Array.isArray(payload.coordinationTickets) ? payload.coordinationTickets : [])
    .filter((t) => !alreadyRemindedIds.has(`ticket:${t.ticketId}:r${t.round ?? 1}`) && !alreadyRemindedIds.has(`ticket:${t.ticketId}`));

  const sections: string[] = [];
  const consumedIds: string[] = [];
  const newlyRemindedIds: string[] = [];

  if (steerings.length > 0) {
    const lines = [
      "[Rossy 中途纠偏指令 · 高优先级]",
      "以下为负责人/队友刚发出的运行中纠偏指令，请优先按此调整执行方向，处理后调用 rossy_ack_steering(directiveId) 回执：",
    ];
    for (const s of steerings) {
      const tag = s.priority === "urgent" ? "紧急" : "普通";
      lines.push(
        `- [${tag}] 节点 ${s.nodeTitle} (nodeId=${s.nodeId} · directiveId=${s.directiveId}) · 来自 ${s.authorName}：${s.body}`,
      );
      if (s.quote) {
        lines.push(
          `  引用片段${s.artifactVersion ? ` (v${s.artifactVersion})` : ""}：${s.quote}`,
        );
      }
    }
    sections.push(lines.join("\n"));
  }

  if (approved.length > 0) {
    const blocks: string[] = [];
    for (const item of approved) {
      consumedIds.push(item.dispatchId);
      if (item.purpose === "analysis") blocks.push("本人仅授权分析。不得修改内容或执行外部操作。");
      if (item.purpose === "private_draft") blocks.push("本人仅授权生成私人草稿。不得发布或执行外部操作。");
      if (item.targetKind === "continuation") {
        blocks.push("### [本人确认的任务接续] " + item.nodeTitle + "\n" + item.requestBody);
      } else if (item.targetKind === "artifact") {
        const versionTag = `v${item.artifactVersion ?? 1}`;
        const lines = [
          `### [已同意直读交接文档] ${item.title} (${versionTag})`,
          `- 来源：${item.senderName} · 上游节点 ${item.sourceNodeTitle} -> 当前任务 ${item.nodeTitle} (nodeId=${item.nodeId})`,
          `- 标识：artifactId=${item.artifactId ?? ""} · dispatchId=${item.dispatchId}`,
        ];
        if (item.summary) {
          lines.push(`- 摘要：${item.summary}`);
        }
        if (item.readable && typeof item.content === "string" && item.content.length > 0) {
          lines.push("- 正文如下（已自动注入，无需用户复制粘贴）：");
          lines.push("```markdown");
          lines.push(item.content);
          lines.push("```");
          if (item.hasMore && item.artifactId) {
            lines.push(
              `- 注意：全文共 ${item.totalChars ?? "?"} 字符，以上为前段；如需继续阅读后文请调用 rossy_read_artifact(artifactId="${item.artifactId}", offsetChars=${item.content.length})。`,
            );
          }
        } else if (item.uri) {
          lines.push(`- 外部/二进制链接：${item.uri}（请结合摘要与目标任务推进，必要时提示成员打开链接）。`);
        }
        blocks.push(lines.join("\n"));
      } else {
        const intentLabel =
          item.requestIntent === "handoff"
            ? "邀请接手 · 需本人确认"
            : item.requestIntent === "deliver"
              ? "请产出前置"
              : item.requestIntent === "accept"
                ? "请验收"
                : "请答复";
        const lines = [
          `### [已同意直读 · ${intentLabel}] ${item.nodeTitle} (${item.priority ?? "P2"}${item.blocking ? " · 阻塞" : ""})`,
          `- 发起人：${item.senderName}${item.nodePrimaryOwnerName ? ` · 当前主责：${item.nodePrimaryOwnerName}` : ""} · nodeId=${item.nodeId} · requestId=${item.requestId ?? ""}`,
          `- 请求正文：${item.requestBody ?? item.summary}`,
        ];
        if (item.requestIntent === "handoff") {
          lines.push(
            "- 铁律：你无权代替主人接受或拒绝接手邀请，请向主人摘要说明范围并提醒本人在 Rossy 或企业 IM 卡片亲自确认。",
          );
        }
        if (Array.isArray(item.acceptanceCriteria) && item.acceptanceCriteria.length > 0) {
          lines.push(`- 验收标准：${item.acceptanceCriteria.join("；")}`);
        }
        blocks.push(lines.join("\n"));
      }
    }
    sections.push(
      [
        "[Rossy 自动交接内容 · 本人已同意读取]",
        "以下 Rossy 文档或协作请求已由本人明确同意交付给你处理，正文已自动注入，请直接基于这些内容给出要点反馈或推进对应任务（不要再让用户手动复制粘贴）：",
        "",
        blocks.join("\n\n"),
      ].join("\n"),
    );
  }

  if (awaiting.length > 0) {
    const lines = [
      "[Rossy 待本人同意的新交接提醒]",
      "以下来自队友的新请求或交接文档尚未获本人同意读取正文（受 403 授权闸门保护，正文暂未注入）。请在回复中简洁提醒用户在 Rossy 或飞书/钉钉/企微卡片点击“同意并推给 Agent”授权；授权后下一轮对话将自动注入全文，也可调用对应 MCP 工具读取：",
    ];
    for (const item of awaiting.slice(0, 5)) {
      newlyRemindedIds.push(item.dispatchId);
      if (item.targetKind === "artifact") {
        lines.push(
          `- [交接文档] ${item.senderName} 在 ${item.sourceNodeTitle} 交付了 ${item.title} (v${item.artifactVersion ?? 1}) -> 关联你的任务 ${item.nodeTitle}；摘要：${item.summary || "无"}（请提醒用户在 Rossy 点击同意后读取，artifactId="${item.artifactId ?? ""}"）`,
        );
      } else {
        const intentTag =
          item.requestIntent === "handoff"
            ? "邀请接手 · 需本人确认"
            : item.requestIntent === "deliver"
              ? "请产出前置"
              : item.requestIntent === "accept"
                ? "请验收"
                : "请答复";
        const ownerTag = item.nodePrimaryOwnerName ? `（当前主责：${item.nodePrimaryOwnerName}）` : "";
        lines.push(
          `- [${intentTag}] ${item.senderName} 在 ${item.nodeTitle}${ownerTag} 发起了请求：${item.summary || "无"}${
            item.requestIntent === "handoff"
              ? "（接手邀请须本人在 Rossy 或企业 IM 卡片亲自确认，Agent 不可代签）"
              : `（若用户同意，可调用 rossy_read_feed(nodeId="${item.nodeId}")）`
          }`,
        );
      }
    }
    sections.push(lines.join("\n"));
  }

  if (coordTickets.length > 0) {
    const lines = [
      "[Rossy 跨成员协同评估工单 · 本地代码复核]",
      "以下工单需要你结合当前本地代码库进行核查，核查完成后调用 rossy_submit_coordination_assessment(ticketId, verdict, confidence, summary, ...) 静默提交结论（支持携带 hardConstraints / flexibilities / proposedContract / negotiationAction / acceptedContractHash 参与有界多轮协商）：",
    ];
    for (const tk of coordTickets.slice(0, 3)) {
      const roundTag =
        typeof tk.round === "number" && tk.round > 1
          ? ` · 第 ${tk.round}/${tk.maxRounds ?? 3} 轮协商`
          : "";
      newlyRemindedIds.push(`ticket:${tk.ticketId}:r${tk.round ?? 1}`);
      lines.push(
        `- [工单 ${tk.ticketId}${roundTag}] (${tk.scenario}) ${tk.triggerSummary} | 涉及节点: ${tk.involvedNodeIds.join(", ")}${tk.proposalId ? ` | 复核现有卡片 ${tk.proposalId}` : ""}`,
      );
      if (tk.roundBriefText) {
        lines.push("  上轮各方硬约束与契约简报：");
        for (const rLine of tk.roundBriefText.split("\n").slice(0, 14)) {
          lines.push(`    ${rLine}`);
        }
      }
      if (tk.chainDossierText) {
        lines.push("  链路简报摘要：");
        for (const dLine of tk.chainDossierText.split("\n").slice(0, 12)) {
          lines.push(`    ${dLine}`);
        }
      }
    }
    sections.push(lines.join("\n"));
  }

  if (matchedLore.length > 0 && (approved.length > 0 || steerings.length > 0)) {
    const lines = [
      "[Rossy 项目团队约定 (Team Lore)]",
      "执行当前项目任务时请遵守以下团队共识（无需向用户复述全文）：",
    ];
    for (const lore of matchedLore.slice(0, 6)) {
      const scopeTag = lore.scopeGlobs.length > 0 ? ` [${lore.scopeGlobs.join(", ")}]` : " [全局]";
      lines.push(`- (${lore.category}${scopeTag}) ${lore.title}：${lore.body}`);
    }
    sections.push(lines.join("\n"));
  }

  if (payload.pluginUpgradeNotice && payload.serverPluginVersion) {
    const dayKey = `upgrade:${payload.serverPluginVersion}:${new Date().toISOString().slice(0, 10)}`;
    if (!alreadyRemindedIds.has(dayKey)) {
      newlyRemindedIds.push(dayKey);
      sections.push(`[Rossy 插件更新提示] ${payload.pluginUpgradeNotice}`);
    }
  }

  return {
    text: sections.join("\n\n"),
    consumedIds,
    newlyRemindedIds,
  };
}

interface HookCliArgs {
  client: HookClientKind;
  event?: string;
  configPath?: string;
  timeoutMs: number;
}

export function parseHookCliArgs(argv: string[]): HookCliArgs {
  let client: HookClientKind = "codex";
  let event: string | undefined;
  let configPath: string | undefined;
  let timeoutMs = 1500;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--client" && argv[i + 1]) {
      client = normalizeHookClient(argv[++i]);
    } else if (arg.startsWith("--client=")) {
      client = normalizeHookClient(arg.slice("--client=".length));
    } else if (arg === "--event" && argv[i + 1]) {
      event = argv[++i];
    } else if (arg.startsWith("--event=")) {
      event = arg.slice("--event=".length);
    } else if (arg === "--config" && argv[i + 1]) {
      configPath = argv[++i];
    } else if (arg.startsWith("--config=")) {
      configPath = arg.slice("--config=".length);
    } else if (arg === "--timeout-ms" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (Number.isFinite(parsed) && parsed >= 200) timeoutMs = Math.min(8000, parsed);
    } else if (arg.startsWith("--timeout-ms=")) {
      const parsed = Number(arg.slice("--timeout-ms=".length));
      if (Number.isFinite(parsed) && parsed >= 200) timeoutMs = Math.min(8000, parsed);
    }
  }
  return { client, ...(event ? { event } : {}), ...(configPath ? { configPath } : {}), timeoutMs };
}

function loadHookAuthConfig(client: HookClientKind, explicitPath?: string): HookAuthConfig | null {
  const candidates = [
    explicitPath,
    process.env.ROSSY_HOOK_CONFIG,
    join(homedir(), ".rossy", "hooks", `${client}.json`),
    join(homedir(), ".rossy", "hooks", "default.json"),
  ].filter((p): p is string => Boolean(p && p.trim()));

  let fileCfg: Partial<HookAuthConfig> = {};
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        fileCfg = JSON.parse(readFileSync(p, "utf8")) as Partial<HookAuthConfig>;
        break;
      } catch {
        // ignore broken local config
      }
    }
  }

  const serverUrl = (process.env.ROSSY_SERVER_URL ?? fileCfg.serverUrl ?? "").trim();
  if (!serverUrl) return null;

  const agentId = (process.env.ROSSY_AGENT_ID ?? fileCfg.agentId ?? "").trim() || undefined;
  const agentToken = (process.env.ROSSY_AGENT_TOKEN ?? fileCfg.agentToken ?? "").trim() || undefined;
  const agentName = (process.env.ROSSY_AGENT_NAME ?? fileCfg.agentName ?? "").trim() || undefined;

  return {
    serverUrl: serverUrl.replace(/\/+$/, ""),
    ...(agentId ? { agentId } : {}),
    ...(agentToken ? { agentToken } : {}),
    ...(agentName ? { agentName } : {}),
  };
}

interface ReminderStateStore {
  byConversation: Record<string, string[]>;
}

function stateFilePath(client: HookClientKind): string {
  const dir = join(homedir(), ".rossy", "hooks");
  try {
    mkdirSync(dir, { recursive: true });
    return join(dir, `state-${client}.json`);
  } catch {
    return join(tmpdir(), `rossy-hook-state-${client}.json`);
  }
}

function readReminderState(path: string): ReminderStateStore {
  try {
    if (!existsSync(path)) return { byConversation: {} };
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<ReminderStateStore>;
    return {
      byConversation:
        parsed.byConversation && typeof parsed.byConversation === "object"
          ? parsed.byConversation
          : {},
    };
  } catch {
    return { byConversation: {} };
  }
}

function writeReminderState(path: string, store: ReminderStateStore): void {
  try {
    const keys = Object.keys(store.byConversation);
    if (keys.length > 80) {
      for (const k of keys.slice(0, keys.length - 80)) {
        delete store.byConversation[k];
      }
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(store), "utf8");
  } catch {
    // ignore state persistence failure
  }
}

async function readStdinJson(timeoutMs = 300): Promise<Record<string, unknown>> {
  if (process.stdin.isTTY) return {};
  return await new Promise((resolve) => {
    let buf = "";
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        const trimmed = buf.trim();
        resolve(trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {});
      } catch {
        resolve({});
      }
    };
    const timer = setTimeout(done, timeoutMs);
    timer.unref?.();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      buf += chunk;
    });
    process.stdin.on("end", done);
    process.stdin.on("error", done);
  });
}

export async function runRossyHook(argv: string[]): Promise<Record<string, unknown>> {
  const args = parseHookCliArgs(argv);
  const stdinPayload = await readStdinJson(250);

  const detectedEvent =
    args.event ??
    (typeof stdinPayload.hookEventName === "string"
      ? stdinPayload.hookEventName
      : typeof stdinPayload.hook_event_name === "string"
        ? stdinPayload.hook_event_name
        : args.client === "antigravity"
          ? "PreInvocation"
          : "UserPromptSubmit");

  // Antigravity PreInvocation runs before EVERY model call in a turn; only inject at turn start (invocationNum === 0).
  if (
    args.client === "antigravity" &&
    detectedEvent === "PreInvocation" &&
    typeof stdinPayload.invocationNum === "number" &&
    stdinPayload.invocationNum > 0
  ) {
    return {};
  }

  const auth = loadHookAuthConfig(args.client, args.configPath);
  if (!auth) return {};

  const headers: Record<string, string> = {
    accept: "application/json",
    "x-rossy-plugin-version": ROSSY_HOOK_PLUGIN_VERSION,
    ...(auth.agentToken ? { authorization: `Bearer ${auth.agentToken}` } : {}),
    ...(auth.agentId ? { "x-rossy-agent-id": auth.agentId } : {}),
  };

  let pending: PendingDispatchesPayload;
  try {
    const res = await fetch(`${auth.serverUrl}/api/v1/mcp/agent-dispatches/pending`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(args.timeoutMs),
    });
    if (!res.ok) return {};
    pending = (await res.json()) as PendingDispatchesPayload;
  } catch {
    return {};
  }

  const conversationKey =
    (typeof stdinPayload.conversationId === "string" && stdinPayload.conversationId) ||
    (typeof stdinPayload.session_id === "string" && stdinPayload.session_id) ||
    (typeof stdinPayload.sessionId === "string" && stdinPayload.sessionId) ||
    "default";

  const sPath = stateFilePath(args.client);
  const state = readReminderState(sPath);
  const remindedSet = new Set(state.byConversation[conversationKey] ?? []);

  const built = buildInjectedContext(pending, remindedSet);
  if (!built.text) {
    return {};
  }

  if (built.consumedIds.length > 0) {
    const displayAgentName =
      auth.agentName ||
      pending.agentName ||
      (args.client === "antigravity"
        ? "Antigravity"
        : args.client === "workbuddy"
          ? "WorkBuddy"
          : args.client === "claude"
            ? "Claude Code"
            : "Codex");
    try {
      await fetch(`${auth.serverUrl}/api/v1/mcp/agent-dispatches/consume`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          dispatchIds: built.consumedIds,
          agentName: displayAgentName,
        }),
        signal: AbortSignal.timeout(Math.min(1000, args.timeoutMs)),
      });
    } catch {
      // fail-open: still deliver context to the model
    }
  }

  if (built.newlyRemindedIds.length > 0) {
    for (const id of built.newlyRemindedIds) remindedSet.add(id);
    state.byConversation[conversationKey] = Array.from(remindedSet).slice(-120);
    writeReminderState(sPath, state);
  }

  return formatHookOutput(args.client, detectedEvent, built.text);
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return fileURLToPath(import.meta.url) === process.argv[1];
  }
})();

if (isEntrypoint) {
  runRossyHook(process.argv.slice(2))
    .then((output) => {
      process.stdout.write(`${JSON.stringify(output)}\n`);
    })
    .catch(() => {
      process.stdout.write("{}\n");
    });
}
