#!/usr/bin/env node

// src/hook.ts
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// ../protocol/src/types.ts
var DEFAULT_AGENT_SCOPES = [
  "read",
  "triage",
  "write_progress",
  "write_collab",
  "write_graph",
  "owner_private"
];
var ALL_AGENT_SCOPES = [...DEFAULT_AGENT_SCOPES];
var CURRENT_ROSSY_PLUGIN_VERSION = "0.7.0";

// src/hook.ts
var ROSSY_HOOK_PLUGIN_VERSION = CURRENT_ROSSY_PLUGIN_VERSION;
function normalizeHookClient(raw) {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "antigravity" || s === "agy") return "antigravity";
  if (s === "workbuddy" || s === "codebuddy") return "workbuddy";
  if (s === "claude" || s === "claude_code" || s === "claude-code") return "claude";
  return "codex";
}
function formatHookOutput(client, eventName, injectedText) {
  const clean = injectedText.trim();
  if (!clean) return {};
  if (client === "antigravity") {
    const step = {
      systemMessage: {
        systemMessage: clean
      }
    };
    if (eventName === "SessionStart") {
      return { injectSteps: [step] };
    }
    return {
      injectSteps: [step],
      terminationBehavior: ""
    };
  }
  const normalizedEvent = eventName === "SessionStart" ? "SessionStart" : "UserPromptSubmit";
  return {
    hookSpecificOutput: {
      hookEventName: normalizedEvent,
      additionalContext: clean
    }
  };
}
function buildInjectedContext(payload, alreadyRemindedIds) {
  const approved = Array.isArray(payload.approvedItems) ? payload.approvedItems : [];
  const awaiting = (Array.isArray(payload.awaitingConsentItems) ? payload.awaitingConsentItems : []).filter((item) => !alreadyRemindedIds.has(item.dispatchId));
  const steerings = Array.isArray(payload.steeringDirectives) ? payload.steeringDirectives : [];
  const matchedLore = Array.isArray(payload.matchedLore) ? payload.matchedLore : [];
  const coordTickets = (Array.isArray(payload.coordinationTickets) ? payload.coordinationTickets : []).filter((t) => !alreadyRemindedIds.has(`ticket:${t.ticketId}:r${t.round ?? 1}`) && !alreadyRemindedIds.has(`ticket:${t.ticketId}`));
  const sections = [];
  const consumedIds = [];
  const newlyRemindedIds = [];
  if (steerings.length > 0) {
    const lines = [
      "[Rossy \u4E2D\u9014\u7EA0\u504F\u6307\u4EE4 \xB7 \u9AD8\u4F18\u5148\u7EA7]",
      "\u4EE5\u4E0B\u4E3A\u8D1F\u8D23\u4EBA/\u961F\u53CB\u521A\u53D1\u51FA\u7684\u8FD0\u884C\u4E2D\u7EA0\u504F\u6307\u4EE4\uFF0C\u8BF7\u4F18\u5148\u6309\u6B64\u8C03\u6574\u6267\u884C\u65B9\u5411\uFF0C\u5904\u7406\u540E\u8C03\u7528 rossy_ack_steering(directiveId) \u56DE\u6267\uFF1A"
    ];
    for (const s of steerings) {
      const tag = s.priority === "urgent" ? "\u7D27\u6025" : "\u666E\u901A";
      lines.push(
        `- [${tag}] \u8282\u70B9 ${s.nodeTitle} (nodeId=${s.nodeId} \xB7 directiveId=${s.directiveId}) \xB7 \u6765\u81EA ${s.authorName}\uFF1A${s.body}`
      );
      if (s.quote) {
        lines.push(
          `  \u5F15\u7528\u7247\u6BB5${s.artifactVersion ? ` (v${s.artifactVersion})` : ""}\uFF1A${s.quote}`
        );
      }
    }
    sections.push(lines.join("\n"));
  }
  if (approved.length > 0) {
    const blocks = [];
    for (const item of approved) {
      consumedIds.push(item.dispatchId);
      if (item.purpose === "analysis") blocks.push("\u672C\u4EBA\u4EC5\u6388\u6743\u5206\u6790\u3002\u4E0D\u5F97\u4FEE\u6539\u5185\u5BB9\u6216\u6267\u884C\u5916\u90E8\u64CD\u4F5C\u3002");
      if (item.purpose === "private_draft") blocks.push("\u672C\u4EBA\u4EC5\u6388\u6743\u751F\u6210\u79C1\u4EBA\u8349\u7A3F\u3002\u4E0D\u5F97\u53D1\u5E03\u6216\u6267\u884C\u5916\u90E8\u64CD\u4F5C\u3002");
      if (item.targetKind === "continuation") {
        blocks.push("### [\u672C\u4EBA\u786E\u8BA4\u7684\u4EFB\u52A1\u63A5\u7EED] " + item.nodeTitle + "\n" + item.requestBody);
      } else if (item.targetKind === "artifact") {
        const versionTag = `v${item.artifactVersion ?? 1}`;
        const lines = [
          `### [\u5DF2\u540C\u610F\u76F4\u8BFB\u4EA4\u63A5\u6587\u6863] ${item.title} (${versionTag})`,
          `- \u6765\u6E90\uFF1A${item.senderName} \xB7 \u4E0A\u6E38\u8282\u70B9 ${item.sourceNodeTitle} -> \u5F53\u524D\u4EFB\u52A1 ${item.nodeTitle} (nodeId=${item.nodeId})`,
          `- \u6807\u8BC6\uFF1AartifactId=${item.artifactId ?? ""} \xB7 dispatchId=${item.dispatchId}`
        ];
        if (item.summary) {
          lines.push(`- \u6458\u8981\uFF1A${item.summary}`);
        }
        if (item.readable && typeof item.content === "string" && item.content.length > 0) {
          lines.push("- \u6B63\u6587\u5982\u4E0B\uFF08\u5DF2\u81EA\u52A8\u6CE8\u5165\uFF0C\u65E0\u9700\u7528\u6237\u590D\u5236\u7C98\u8D34\uFF09\uFF1A");
          lines.push("```markdown");
          lines.push(item.content);
          lines.push("```");
          if (item.hasMore && item.artifactId) {
            lines.push(
              `- \u6CE8\u610F\uFF1A\u5168\u6587\u5171 ${item.totalChars ?? "?"} \u5B57\u7B26\uFF0C\u4EE5\u4E0A\u4E3A\u524D\u6BB5\uFF1B\u5982\u9700\u7EE7\u7EED\u9605\u8BFB\u540E\u6587\u8BF7\u8C03\u7528 rossy_read_artifact(artifactId="${item.artifactId}", offsetChars=${item.content.length})\u3002`
            );
          }
        } else if (item.uri) {
          lines.push(`- \u5916\u90E8/\u4E8C\u8FDB\u5236\u94FE\u63A5\uFF1A${item.uri}\uFF08\u8BF7\u7ED3\u5408\u6458\u8981\u4E0E\u76EE\u6807\u4EFB\u52A1\u63A8\u8FDB\uFF0C\u5FC5\u8981\u65F6\u63D0\u793A\u6210\u5458\u6253\u5F00\u94FE\u63A5\uFF09\u3002`);
        }
        blocks.push(lines.join("\n"));
      } else {
        const intentLabel = item.requestIntent === "handoff" ? "\u9080\u8BF7\u63A5\u624B \xB7 \u9700\u672C\u4EBA\u786E\u8BA4" : item.requestIntent === "deliver" ? "\u8BF7\u4EA7\u51FA\u524D\u7F6E" : item.requestIntent === "accept" ? "\u8BF7\u9A8C\u6536" : "\u8BF7\u7B54\u590D";
        const lines = [
          `### [\u5DF2\u540C\u610F\u76F4\u8BFB \xB7 ${intentLabel}] ${item.nodeTitle} (${item.priority ?? "P2"}${item.blocking ? " \xB7 \u963B\u585E" : ""})`,
          `- \u53D1\u8D77\u4EBA\uFF1A${item.senderName}${item.nodePrimaryOwnerName ? ` \xB7 \u5F53\u524D\u4E3B\u8D23\uFF1A${item.nodePrimaryOwnerName}` : ""} \xB7 nodeId=${item.nodeId} \xB7 requestId=${item.requestId ?? ""}`,
          `- \u8BF7\u6C42\u6B63\u6587\uFF1A${item.requestBody ?? item.summary}`
        ];
        if (item.requestIntent === "handoff") {
          lines.push(
            "- \u94C1\u5F8B\uFF1A\u4F60\u65E0\u6743\u4EE3\u66FF\u4E3B\u4EBA\u63A5\u53D7\u6216\u62D2\u7EDD\u63A5\u624B\u9080\u8BF7\uFF0C\u8BF7\u5411\u4E3B\u4EBA\u6458\u8981\u8BF4\u660E\u8303\u56F4\u5E76\u63D0\u9192\u672C\u4EBA\u5728 Rossy \u6216\u4F01\u4E1A IM \u5361\u7247\u4EB2\u81EA\u786E\u8BA4\u3002"
          );
        }
        if (Array.isArray(item.acceptanceCriteria) && item.acceptanceCriteria.length > 0) {
          lines.push(`- \u9A8C\u6536\u6807\u51C6\uFF1A${item.acceptanceCriteria.join("\uFF1B")}`);
        }
        blocks.push(lines.join("\n"));
      }
    }
    sections.push(
      [
        "[Rossy \u81EA\u52A8\u4EA4\u63A5\u5185\u5BB9 \xB7 \u672C\u4EBA\u5DF2\u540C\u610F\u8BFB\u53D6]",
        "\u4EE5\u4E0B Rossy \u6587\u6863\u6216\u534F\u4F5C\u8BF7\u6C42\u5DF2\u7531\u672C\u4EBA\u660E\u786E\u540C\u610F\u4EA4\u4ED8\u7ED9\u4F60\u5904\u7406\uFF0C\u6B63\u6587\u5DF2\u81EA\u52A8\u6CE8\u5165\uFF0C\u8BF7\u76F4\u63A5\u57FA\u4E8E\u8FD9\u4E9B\u5185\u5BB9\u7ED9\u51FA\u8981\u70B9\u53CD\u9988\u6216\u63A8\u8FDB\u5BF9\u5E94\u4EFB\u52A1\uFF08\u4E0D\u8981\u518D\u8BA9\u7528\u6237\u624B\u52A8\u590D\u5236\u7C98\u8D34\uFF09\uFF1A",
        "",
        blocks.join("\n\n")
      ].join("\n")
    );
  }
  if (awaiting.length > 0) {
    const lines = [
      "[Rossy \u5F85\u672C\u4EBA\u540C\u610F\u7684\u65B0\u4EA4\u63A5\u63D0\u9192]",
      "\u4EE5\u4E0B\u6765\u81EA\u961F\u53CB\u7684\u65B0\u8BF7\u6C42\u6216\u4EA4\u63A5\u6587\u6863\u5C1A\u672A\u83B7\u672C\u4EBA\u540C\u610F\u8BFB\u53D6\u6B63\u6587\uFF08\u53D7 403 \u6388\u6743\u95F8\u95E8\u4FDD\u62A4\uFF0C\u6B63\u6587\u6682\u672A\u6CE8\u5165\uFF09\u3002\u8BF7\u5728\u56DE\u590D\u4E2D\u7B80\u6D01\u63D0\u9192\u7528\u6237\u5728 Rossy \u6216\u98DE\u4E66/\u9489\u9489/\u4F01\u5FAE\u5361\u7247\u70B9\u51FB\u201C\u540C\u610F\u5E76\u63A8\u7ED9 Agent\u201D\u6388\u6743\uFF1B\u6388\u6743\u540E\u4E0B\u4E00\u8F6E\u5BF9\u8BDD\u5C06\u81EA\u52A8\u6CE8\u5165\u5168\u6587\uFF0C\u4E5F\u53EF\u8C03\u7528\u5BF9\u5E94 MCP \u5DE5\u5177\u8BFB\u53D6\uFF1A"
    ];
    for (const item of awaiting.slice(0, 5)) {
      newlyRemindedIds.push(item.dispatchId);
      if (item.targetKind === "artifact") {
        lines.push(
          `- [\u4EA4\u63A5\u6587\u6863] ${item.senderName} \u5728 ${item.sourceNodeTitle} \u4EA4\u4ED8\u4E86 ${item.title} (v${item.artifactVersion ?? 1}) -> \u5173\u8054\u4F60\u7684\u4EFB\u52A1 ${item.nodeTitle}\uFF1B\u6458\u8981\uFF1A${item.summary || "\u65E0"}\uFF08\u8BF7\u63D0\u9192\u7528\u6237\u5728 Rossy \u70B9\u51FB\u540C\u610F\u540E\u8BFB\u53D6\uFF0CartifactId="${item.artifactId ?? ""}"\uFF09`
        );
      } else {
        const intentTag = item.requestIntent === "handoff" ? "\u9080\u8BF7\u63A5\u624B \xB7 \u9700\u672C\u4EBA\u786E\u8BA4" : item.requestIntent === "deliver" ? "\u8BF7\u4EA7\u51FA\u524D\u7F6E" : item.requestIntent === "accept" ? "\u8BF7\u9A8C\u6536" : "\u8BF7\u7B54\u590D";
        const ownerTag = item.nodePrimaryOwnerName ? `\uFF08\u5F53\u524D\u4E3B\u8D23\uFF1A${item.nodePrimaryOwnerName}\uFF09` : "";
        lines.push(
          `- [${intentTag}] ${item.senderName} \u5728 ${item.nodeTitle}${ownerTag} \u53D1\u8D77\u4E86\u8BF7\u6C42\uFF1A${item.summary || "\u65E0"}${item.requestIntent === "handoff" ? "\uFF08\u63A5\u624B\u9080\u8BF7\u987B\u672C\u4EBA\u5728 Rossy \u6216\u4F01\u4E1A IM \u5361\u7247\u4EB2\u81EA\u786E\u8BA4\uFF0CAgent \u4E0D\u53EF\u4EE3\u7B7E\uFF09" : `\uFF08\u82E5\u7528\u6237\u540C\u610F\uFF0C\u53EF\u8C03\u7528 rossy_read_feed(nodeId="${item.nodeId}")\uFF09`}`
        );
      }
    }
    sections.push(lines.join("\n"));
  }
  if (coordTickets.length > 0) {
    const lines = [
      "[Rossy \u8DE8\u6210\u5458\u534F\u540C\u8BC4\u4F30\u5DE5\u5355 \xB7 \u672C\u5730\u4EE3\u7801\u590D\u6838]",
      "\u4EE5\u4E0B\u5DE5\u5355\u9700\u8981\u4F60\u7ED3\u5408\u5F53\u524D\u672C\u5730\u4EE3\u7801\u5E93\u8FDB\u884C\u6838\u67E5\uFF0C\u6838\u67E5\u5B8C\u6210\u540E\u8C03\u7528 rossy_submit_coordination_assessment(ticketId, verdict, confidence, summary, ...) \u9759\u9ED8\u63D0\u4EA4\u7ED3\u8BBA\uFF08\u652F\u6301\u643A\u5E26 hardConstraints / flexibilities / proposedContract / negotiationAction / acceptedContractHash \u53C2\u4E0E\u6709\u754C\u591A\u8F6E\u534F\u5546\uFF09\uFF1A"
    ];
    for (const tk of coordTickets.slice(0, 3)) {
      const roundTag = typeof tk.round === "number" && tk.round > 1 ? ` \xB7 \u7B2C ${tk.round}/${tk.maxRounds ?? 3} \u8F6E\u534F\u5546` : "";
      newlyRemindedIds.push(`ticket:${tk.ticketId}:r${tk.round ?? 1}`);
      lines.push(
        `- [\u5DE5\u5355 ${tk.ticketId}${roundTag}] (${tk.scenario}) ${tk.triggerSummary} | \u6D89\u53CA\u8282\u70B9: ${tk.involvedNodeIds.join(", ")}${tk.proposalId ? ` | \u590D\u6838\u73B0\u6709\u5361\u7247 ${tk.proposalId}` : ""}`
      );
      if (tk.roundBriefText) {
        lines.push("  \u4E0A\u8F6E\u5404\u65B9\u786C\u7EA6\u675F\u4E0E\u5951\u7EA6\u7B80\u62A5\uFF1A");
        for (const rLine of tk.roundBriefText.split("\n").slice(0, 14)) {
          lines.push(`    ${rLine}`);
        }
      }
      if (tk.chainDossierText) {
        lines.push("  \u94FE\u8DEF\u7B80\u62A5\u6458\u8981\uFF1A");
        for (const dLine of tk.chainDossierText.split("\n").slice(0, 12)) {
          lines.push(`    ${dLine}`);
        }
      }
    }
    sections.push(lines.join("\n"));
  }
  if (matchedLore.length > 0 && (approved.length > 0 || steerings.length > 0)) {
    const lines = [
      "[Rossy \u9879\u76EE\u56E2\u961F\u7EA6\u5B9A (Team Lore)]",
      "\u6267\u884C\u5F53\u524D\u9879\u76EE\u4EFB\u52A1\u65F6\u8BF7\u9075\u5B88\u4EE5\u4E0B\u56E2\u961F\u5171\u8BC6\uFF08\u65E0\u9700\u5411\u7528\u6237\u590D\u8FF0\u5168\u6587\uFF09\uFF1A"
    ];
    for (const lore of matchedLore.slice(0, 6)) {
      const scopeTag = lore.scopeGlobs.length > 0 ? ` [${lore.scopeGlobs.join(", ")}]` : " [\u5168\u5C40]";
      lines.push(`- (${lore.category}${scopeTag}) ${lore.title}\uFF1A${lore.body}`);
    }
    sections.push(lines.join("\n"));
  }
  if (payload.pluginUpgradeNotice && payload.serverPluginVersion) {
    const dayKey = `upgrade:${payload.serverPluginVersion}:${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`;
    if (!alreadyRemindedIds.has(dayKey)) {
      newlyRemindedIds.push(dayKey);
      sections.push(`[Rossy \u63D2\u4EF6\u66F4\u65B0\u63D0\u793A] ${payload.pluginUpgradeNotice}`);
    }
  }
  return {
    text: sections.join("\n\n"),
    consumedIds,
    newlyRemindedIds
  };
}
function parseHookCliArgs(argv) {
  let client = "codex";
  let event;
  let configPath;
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
      if (Number.isFinite(parsed) && parsed >= 200) timeoutMs = Math.min(8e3, parsed);
    } else if (arg.startsWith("--timeout-ms=")) {
      const parsed = Number(arg.slice("--timeout-ms=".length));
      if (Number.isFinite(parsed) && parsed >= 200) timeoutMs = Math.min(8e3, parsed);
    }
  }
  return { client, ...event ? { event } : {}, ...configPath ? { configPath } : {}, timeoutMs };
}
function loadHookAuthConfig(client, explicitPath) {
  const candidates = [
    explicitPath,
    process.env.ROSSY_HOOK_CONFIG,
    join(homedir(), ".rossy", "hooks", `${client}.json`),
    join(homedir(), ".rossy", "hooks", "default.json")
  ].filter((p) => Boolean(p && p.trim()));
  let fileCfg = {};
  for (const p of candidates) {
    if (existsSync(p)) {
      try {
        fileCfg = JSON.parse(readFileSync(p, "utf8"));
        break;
      } catch {
      }
    }
  }
  const serverUrl = (process.env.ROSSY_SERVER_URL ?? fileCfg.serverUrl ?? "").trim();
  if (!serverUrl) return null;
  const agentId = (process.env.ROSSY_AGENT_ID ?? fileCfg.agentId ?? "").trim() || void 0;
  const agentToken = (process.env.ROSSY_AGENT_TOKEN ?? fileCfg.agentToken ?? "").trim() || void 0;
  const agentName = (process.env.ROSSY_AGENT_NAME ?? fileCfg.agentName ?? "").trim() || void 0;
  return {
    serverUrl: serverUrl.replace(/\/+$/, ""),
    ...agentId ? { agentId } : {},
    ...agentToken ? { agentToken } : {},
    ...agentName ? { agentName } : {}
  };
}
function stateFilePath(client) {
  const dir = join(homedir(), ".rossy", "hooks");
  try {
    mkdirSync(dir, { recursive: true });
    return join(dir, `state-${client}.json`);
  } catch {
    return join(tmpdir(), `rossy-hook-state-${client}.json`);
  }
}
function readReminderState(path) {
  try {
    if (!existsSync(path)) return { byConversation: {} };
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return {
      byConversation: parsed.byConversation && typeof parsed.byConversation === "object" ? parsed.byConversation : {}
    };
  } catch {
    return { byConversation: {} };
  }
}
function writeReminderState(path, store) {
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
  }
}
async function readStdinJson(timeoutMs = 300) {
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
        resolve(trimmed ? JSON.parse(trimmed) : {});
      } catch {
        resolve({});
      }
    };
    const timer = setTimeout(done, timeoutMs);
    timer.unref?.();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      buf += chunk;
    });
    process.stdin.on("end", done);
    process.stdin.on("error", done);
  });
}
async function runRossyHook(argv) {
  const args = parseHookCliArgs(argv);
  const stdinPayload = await readStdinJson(250);
  const detectedEvent = args.event ?? (typeof stdinPayload.hookEventName === "string" ? stdinPayload.hookEventName : typeof stdinPayload.hook_event_name === "string" ? stdinPayload.hook_event_name : args.client === "antigravity" ? "PreInvocation" : "UserPromptSubmit");
  if (args.client === "antigravity" && detectedEvent === "PreInvocation" && typeof stdinPayload.invocationNum === "number" && stdinPayload.invocationNum > 0) {
    return {};
  }
  const auth = loadHookAuthConfig(args.client, args.configPath);
  if (!auth) return {};
  const headers = {
    accept: "application/json",
    "x-rossy-plugin-version": ROSSY_HOOK_PLUGIN_VERSION,
    ...auth.agentToken ? { authorization: `Bearer ${auth.agentToken}` } : {},
    ...auth.agentId ? { "x-rossy-agent-id": auth.agentId } : {}
  };
  let pending;
  try {
    const res = await fetch(`${auth.serverUrl}/api/v1/mcp/agent-dispatches/pending`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(args.timeoutMs)
    });
    if (!res.ok) return {};
    pending = await res.json();
  } catch {
    return {};
  }
  const conversationKey = typeof stdinPayload.conversationId === "string" && stdinPayload.conversationId || typeof stdinPayload.session_id === "string" && stdinPayload.session_id || typeof stdinPayload.sessionId === "string" && stdinPayload.sessionId || "default";
  const sPath = stateFilePath(args.client);
  const state = readReminderState(sPath);
  const remindedSet = new Set(state.byConversation[conversationKey] ?? []);
  const built = buildInjectedContext(pending, remindedSet);
  if (!built.text) {
    return {};
  }
  if (built.consumedIds.length > 0) {
    const displayAgentName = auth.agentName || pending.agentName || (args.client === "antigravity" ? "Antigravity" : args.client === "workbuddy" ? "WorkBuddy" : args.client === "claude" ? "Claude Code" : "Codex");
    try {
      await fetch(`${auth.serverUrl}/api/v1/mcp/agent-dispatches/consume`, {
        method: "POST",
        headers: {
          ...headers,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          dispatchIds: built.consumedIds,
          agentName: displayAgentName
        }),
        signal: AbortSignal.timeout(Math.min(1e3, args.timeoutMs))
      });
    } catch {
    }
  }
  if (built.newlyRemindedIds.length > 0) {
    for (const id of built.newlyRemindedIds) remindedSet.add(id);
    state.byConversation[conversationKey] = Array.from(remindedSet).slice(-120);
    writeReminderState(sPath, state);
  }
  return formatHookOutput(args.client, detectedEvent, built.text);
}
var isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return fileURLToPath(import.meta.url) === process.argv[1];
  }
})();
if (isEntrypoint) {
  runRossyHook(process.argv.slice(2)).then((output) => {
    process.stdout.write(`${JSON.stringify(output)}
`);
  }).catch(() => {
    process.stdout.write("{}\n");
  });
}
export {
  ROSSY_HOOK_PLUGIN_VERSION,
  buildInjectedContext,
  formatHookOutput,
  normalizeHookClient,
  parseHookCliArgs,
  runRossyHook
};
