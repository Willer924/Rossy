#!/usr/bin/env node
/**
 * Cross-platform Rossy Plugin Installer (macOS / Windows / Linux)
 * Installs complete Rossy Plugin (MCP + Skill + consent-first handoff auto-injection Hook) for:
 *   - antigravity (~/.gemini/config/plugins/rossy)
 *   - codex       (~/.codex/plugins/rossy + ~/.codex/hooks.json + ~/.codex/config.toml)
 *   - workbuddy   (~/.workbuddy/plugins/rossy + ~/.workbuddy/settings.json + ~/.workbuddy/mcp.json)
 *   - claude      (~/.claude/plugins/rossy + ~/.claude/settings.json + ~/.claude.json)
 *
 * Automatically reuses existing Rossy MCP credentials if already configured!
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const out = { client: "", serverUrl: "", agentId: "", agentToken: "", agentName: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i] ?? "";
    if (a === "--client" && argv[i + 1]) out.client = argv[++i];
    else if (a.startsWith("--client=")) out.client = a.slice("--client=".length);
    else if ((a === "--server" || a === "--server-url") && argv[i + 1]) out.serverUrl = argv[++i];
    else if (a.startsWith("--server=")) out.serverUrl = a.slice("--server=".length);
    else if (a === "--agent-id" && argv[i + 1]) out.agentId = argv[++i];
    else if (a.startsWith("--agent-id=")) out.agentId = a.slice("--agent-id=".length);
    else if ((a === "--token" || a === "--agent-token") && argv[i + 1]) out.agentToken = argv[++i];
    else if (a.startsWith("--token=")) out.agentToken = a.slice("--token=".length);
    else if (a === "--agent-name" && argv[i + 1]) out.agentName = argv[++i];
  }
  return out;
}

function quoteArg(raw) {
  if (/[\s"]/.test(raw)) return `"${raw.replace(/"/g, '\\"')}"`;
  return raw;
}

function escapeToml(raw) {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function backupFile(path) {
  if (existsSync(path)) {
    try {
      copyFileSync(path, `${path}.rossy.bak`);
    } catch {
      // ignore backup error
    }
  }
}

function extractExistingCreds(client, home) {
  if (client === "codex") {
    const tomlPath = join(home, ".codex", "config.toml");
    if (existsSync(tomlPath)) {
      const txt = readFileSync(tomlPath, "utf8");
      const urlM = /ROSSY_SERVER_URL\s*=\s*"([^"]+)"/.exec(txt);
      const idM = /ROSSY_AGENT_ID\s*=\s*"([^"]+)"/.exec(txt);
      const tokM = /ROSSY_AGENT_TOKEN\s*=\s*"([^"]+)"/.exec(txt);
      if (urlM?.[1] || tokM?.[1]) {
        return {
          serverUrl: urlM?.[1] ?? "",
          agentId: idM?.[1] ?? "",
          agentToken: tokM?.[1] ?? "",
        };
      }
    }
    return {};
  }

  const jsonPath =
    client === "antigravity"
      ? join(home, ".gemini", "config", "mcp_config.json")
      : client === "workbuddy"
        ? join(home, ".workbuddy", "mcp.json")
        : join(home, ".claude.json");

  if (existsSync(jsonPath)) {
    try {
      const doc = JSON.parse(readFileSync(jsonPath, "utf8"));
      const rossy = doc?.mcpServers?.rossy;
      if (rossy?.env) {
        return {
          serverUrl: rossy.env.ROSSY_SERVER_URL ?? "",
          agentId: rossy.env.ROSSY_AGENT_ID ?? "",
          agentToken: rossy.env.ROSSY_AGENT_TOKEN ?? "",
        };
      }
      if ((rossy?.url || rossy?.serverUrl) && rossy?.headers) {
        const rawUrl = String(rossy.url ?? rossy.serverUrl);
        const auth = String(rossy.headers.Authorization ?? rossy.headers.authorization ?? "");
        return {
          serverUrl: rawUrl.replace(/\/mcp\/?$/, ""),
          agentId: String(rossy.headers["X-Rossy-Agent-Id"] ?? rossy.headers["x-rossy-agent-id"] ?? ""),
          agentToken: auth.replace(/^Bearer\s+/i, ""),
        };
      }
    } catch {
      // ignore invalid json
    }
  }
  return {};
}

async function ensureAsset(home, serverUrl, fileName, localCandidates, remotePath) {
  const hooksDir = join(home, ".rossy", "hooks");
  mkdirSync(hooksDir, { recursive: true });
  const target = join(hooksDir, fileName);

  for (const src of localCandidates) {
    if (existsSync(src)) {
      copyFileSync(src, target);
      if (fileName.endsWith(".mjs")) {
        try {
          chmodSync(target, 0o755);
        } catch {
          // Windows ignores chmod
        }
      }
      return target;
    }
  }

  const url = `${serverUrl.replace(/\/+$/, "")}${remotePath}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`无法下载 ${fileName}（${res.status}）：${url}`);
  }
  const code = await res.text();
  writeFileSync(target, code, "utf8");
  if (fileName.endsWith(".mjs")) {
    try {
      chmodSync(target, 0o755);
    } catch {
      // Windows ignores chmod
    }
  }
  return target;
}

function writeJsonMcpEntry(cfgPath, nodeBin, mcpRunner, serverUrl, agentId, agentToken) {
  mkdirSync(dirname(cfgPath), { recursive: true });
  backupFile(cfgPath);
  let doc = {};
  if (existsSync(cfgPath)) {
    try {
      doc = JSON.parse(readFileSync(cfgPath, "utf8")) || {};
    } catch {
      doc = {};
    }
  }
  if (!doc.mcpServers || typeof doc.mcpServers !== "object") doc.mcpServers = {};
  doc.mcpServers.rossy = {
    command: nodeBin,
    args: [mcpRunner],
    env: {
      ROSSY_SERVER_URL: serverUrl,
      ROSSY_AGENT_ID: agentId,
      ROSSY_AGENT_TOKEN: agentToken,
    },
  };
  writeFileSync(cfgPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
}

function mergeCodexConfigToml(cfgPath, nodeBin, mcpRunner, serverUrl, agentId, agentToken) {
  mkdirSync(dirname(cfgPath), { recursive: true });
  backupFile(cfgPath);
  const existing = existsSync(cfgPath) ? readFileSync(cfgPath, "utf8") : "";
  const markerStart = "# --- Added by Rossy Desktop ---";
  const markerEnd = "# --- End Rossy Desktop ---";
  const block = `\n${markerStart}\n[mcp_servers.rossy]\ncommand = "${escapeToml(nodeBin)}"\nargs = ["${escapeToml(mcpRunner)}"]\n\n[mcp_servers.rossy.env]\nROSSY_SERVER_URL = "${escapeToml(serverUrl)}"\nROSSY_AGENT_ID = "${escapeToml(agentId)}"\nROSSY_AGENT_TOKEN = "${escapeToml(agentToken)}"\n${markerEnd}\n`;
  let next;
  const s = existing.indexOf(markerStart);
  const e = existing.indexOf(markerEnd);
  if (s >= 0 && e > s) {
    next = existing.slice(0, s).trimEnd() + block + existing.slice(e + markerEnd.length).replace(/^\n+/, "");
  } else if (!existing.includes("[mcp_servers.rossy]")) {
    next = `${existing.trimEnd()}${block}`;
  } else {
    next = existing;
  }
  writeFileSync(cfgPath, next, "utf8");
}

function mergeClaudeStyleSettings(settingsPath, sessionCmd, promptCmd) {
  mkdirSync(dirname(settingsPath), { recursive: true });
  backupFile(settingsPath);
  let doc = {};
  if (existsSync(settingsPath)) {
    try {
      doc = JSON.parse(readFileSync(settingsPath, "utf8")) || {};
    } catch {
      doc = {};
    }
  }
  if (!doc.hooks || typeof doc.hooks !== "object") doc.hooks = {};
  for (const [ev, cmd] of [
    ["SessionStart", sessionCmd],
    ["UserPromptSubmit", promptCmd],
  ]) {
    const list = Array.isArray(doc.hooks[ev]) ? doc.hooks[ev] : [];
    const filtered = list.filter((e) => !JSON.stringify(e).includes("rossy-hook"));
    filtered.push({
      matcher: "",
      hooks: [{ type: "command", command: cmd, timeout: 5 }],
    });
    doc.hooks[ev] = filtered;
  }
  writeFileSync(settingsPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
}

function mergeCodexHooks(hooksPath, sessionCmd, promptCmd) {
  mkdirSync(dirname(hooksPath), { recursive: true });
  backupFile(hooksPath);
  let doc = {};
  if (existsSync(hooksPath)) {
    try {
      doc = JSON.parse(readFileSync(hooksPath, "utf8")) || {};
    } catch {
      doc = {};
    }
  }
  if (!doc.hooks || typeof doc.hooks !== "object") doc.hooks = {};
  for (const [ev, cmd] of [
    ["SessionStart", sessionCmd],
    ["UserPromptSubmit", promptCmd],
  ]) {
    const list = Array.isArray(doc.hooks[ev]) ? doc.hooks[ev] : [];
    const filtered = list.filter((e) => !JSON.stringify(e).includes("rossy-hook"));
    filtered.push({ command: cmd });
    doc.hooks[ev] = filtered;
  }
  writeFileSync(hooksPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
}

function copySkill(skillSrc, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(skillSrc, dest);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const client = args.client.trim().toLowerCase();
  if (!["antigravity", "codex", "workbuddy", "claude"].includes(client)) {
    console.error(
      "用法：node install-rossy-plugin.mjs --client <antigravity|codex|workbuddy|claude> [--server URL] [--agent-id ID] [--token TOKEN]",
    );
    process.exit(1);
  }

  const home = homedir();
  const existing = extractExistingCreds(client, home);
  const serverUrl = (args.serverUrl || existing.serverUrl || "").trim().replace(/\/+$/, "");
  const agentId = (args.agentId || existing.agentId || "").trim();
  const agentToken = (args.agentToken || existing.agentToken || "").trim();
  const agentName =
    args.agentName.trim() ||
    (client === "antigravity"
      ? "Antigravity"
      : client === "workbuddy"
        ? "WorkBuddy"
        : client === "claude"
          ? "Claude Code"
          : "Codex");

  if (!serverUrl || !agentToken) {
    console.error("缺少 Rossy 服务器地址或 Agent Token（请传入 --server 与 --token，或先在客户端配置好 Rossy MCP）");
    process.exit(1);
  }

  const hookRunner = await ensureAsset(
    home,
    serverUrl,
    "rossy-hook.mjs",
    [resolve(HERE, "../mcp-server/dist/rossy-hook.mjs"), resolve(HERE, "rossy-hook.mjs")],
    "/api/v1/plugins/rossy-hook.mjs",
  );
  const mcpRunner = await ensureAsset(
    home,
    serverUrl,
    "rossy-mcp.mjs",
    [resolve(HERE, "../mcp-server/dist/rossy-mcp.mjs"), resolve(HERE, "rossy-mcp.mjs")],
    "/api/v1/plugins/rossy-mcp.mjs",
  );
  const skillFile = await ensureAsset(
    home,
    serverUrl,
    "SKILL.md",
    [resolve(HERE, "../skill/rossy-collab/SKILL.md")],
    "/api/v1/skills/rossy-collab",
  );

  const authCfgPath = join(home, ".rossy", "hooks", `${client}.json`);
  writeFileSync(
    authCfgPath,
    `${JSON.stringify({ serverUrl, agentId, agentToken, agentName }, null, 2)}\n`,
    "utf8",
  );
  try {
    chmodSync(authCfgPath, 0o600);
  } catch {
    // ignore on Windows
  }

  const nodeBin = process.execPath;
  const cmdFor = (ev) =>
    `${quoteArg(nodeBin)} ${quoteArg(hookRunner)} --client ${client} --event ${ev} --config ${quoteArg(authCfgPath)}`;

  if (client === "antigravity") {
    const dir = join(home, ".gemini", "config", "plugins", "rossy");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "plugin.json"),
      `${JSON.stringify(
        {
          name: "rossy",
          version: "0.5.0",
          description: "Rossy multiplayer x multi-agent collaboration plugin (MCP + Skill + consent-first handoff auto-injection hook).",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    writeJsonMcpEntry(join(dir, "mcp_config.json"), nodeBin, mcpRunner, serverUrl, agentId, agentToken);
    copySkill(skillFile, join(dir, "skills", "rossy-collab", "SKILL.md"));
    writeFileSync(
      join(dir, "hooks.json"),
      `${JSON.stringify(
        {
          "rossy-handoff-sync": {
            SessionStart: [{ type: "command", command: cmdFor("SessionStart"), timeout: 5 }],
            PreInvocation: [{ type: "command", command: cmdFor("PreInvocation"), timeout: 5 }],
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    console.log(`[rossy-plugin] 已安装 Antigravity 完整插件（MCP + Skill + PreInvocation Hook）-> ${dir}`);
  } else if (client === "codex") {
    const dir = join(home, ".codex", "plugins", "rossy");
    mkdirSync(join(dir, ".codex-plugin"), { recursive: true });
    mkdirSync(join(dir, "hooks"), { recursive: true });
    writeFileSync(
      join(dir, ".codex-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: "rossy",
          version: "0.5.0",
          description: "Rossy collaboration plugin for Codex Desktop & CLI (MCP + Skill + consent-first handoff hooks).",
          skills: "./skills/",
          mcpServers: "./.mcp.json",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    writeJsonMcpEntry(join(dir, ".mcp.json"), nodeBin, mcpRunner, serverUrl, agentId, agentToken);
    copySkill(skillFile, join(dir, "skills", "rossy-collab", "SKILL.md"));
    copySkill(skillFile, join(home, ".codex", "skills", "rossy-collab", "SKILL.md"));
    mergeCodexConfigToml(
      join(home, ".codex", "config.toml"),
      nodeBin,
      mcpRunner,
      serverUrl,
      agentId,
      agentToken,
    );
    writeFileSync(
      join(dir, "hooks", "hooks.json"),
      `${JSON.stringify(
        {
          hooks: {
            SessionStart: [{ command: cmdFor("SessionStart") }],
            UserPromptSubmit: [{ command: cmdFor("UserPromptSubmit") }],
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    mergeCodexHooks(join(home, ".codex", "hooks.json"), cmdFor("SessionStart"), cmdFor("UserPromptSubmit"));
    console.log(`[rossy-plugin] 已安装 Codex Desktop/CLI 完整插件（MCP + Skill + 自动注入 Hook）-> ${dir}`);
  } else if (client === "workbuddy") {
    const dir = join(home, ".workbuddy", "plugins", "rossy");
    mkdirSync(join(dir, ".workbuddy-plugin"), { recursive: true });
    mkdirSync(join(dir, "hooks"), { recursive: true });
    const manifest = `${JSON.stringify(
      {
        name: "rossy",
        version: "0.5.0",
        description: "Rossy collaboration plugin for WorkBuddy Desktop (MCP + Skill + consent-first handoff hooks).",
        skills: "./skills/",
        mcpServers: "./.mcp.json",
        hooks: "./hooks/hooks.json",
      },
      null,
      2,
    )}\n`;
    writeFileSync(join(dir, "plugin.json"), manifest, "utf8");
    writeFileSync(join(dir, ".workbuddy-plugin", "plugin.json"), manifest, "utf8");
    writeJsonMcpEntry(join(dir, ".mcp.json"), nodeBin, mcpRunner, serverUrl, agentId, agentToken);
    if (!existsSync(join(home, ".workbuddy", "mcp.json"))) {
      writeJsonMcpEntry(
        join(home, ".workbuddy", "mcp.json"),
        nodeBin,
        mcpRunner,
        serverUrl,
        agentId,
        agentToken,
      );
    }
    copySkill(skillFile, join(dir, "skills", "rossy-collab", "SKILL.md"));
    copySkill(skillFile, join(home, ".workbuddy", "skills", "rossy-collab", "SKILL.md"));
    writeFileSync(
      join(dir, "hooks", "hooks.json"),
      `${JSON.stringify(
        {
          hooks: {
            SessionStart: [{ matcher: "", hooks: [{ type: "command", command: cmdFor("SessionStart"), timeout: 5 }] }],
            UserPromptSubmit: [{ matcher: "", hooks: [{ type: "command", command: cmdFor("UserPromptSubmit"), timeout: 5 }] }],
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    mergeClaudeStyleSettings(
      join(home, ".workbuddy", "settings.json"),
      cmdFor("SessionStart"),
      cmdFor("UserPromptSubmit"),
    );
    console.log(`[rossy-plugin] 已安装 WorkBuddy Desktop 完整插件并合并自动注入 Hook -> ${dir}`);
  } else if (client === "claude") {
    const dir = join(home, ".claude", "plugins", "rossy");
    mkdirSync(join(dir, "hooks"), { recursive: true });
    writeFileSync(
      join(dir, "plugin.json"),
      `${JSON.stringify(
        {
          name: "rossy",
          version: "0.5.0",
          description: "Rossy collaboration plugin for Claude Code (MCP + Skill + consent-first handoff hooks).",
          skills: "./skills/",
          mcpServers: "./.mcp.json",
          hooks: "./hooks/hooks.json",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    writeJsonMcpEntry(join(dir, ".mcp.json"), nodeBin, mcpRunner, serverUrl, agentId, agentToken);
    copySkill(skillFile, join(dir, "skills", "rossy-collab", "SKILL.md"));
    copySkill(skillFile, join(home, ".claude", "skills", "rossy-collab", "SKILL.md"));
    mergeClaudeStyleSettings(
      join(home, ".claude", "settings.json"),
      cmdFor("SessionStart"),
      cmdFor("UserPromptSubmit"),
    );
    console.log(`[rossy-plugin] 已安装 Claude Code 完整插件（MCP + Skill + 自动注入 Hook）-> ${dir}`);
  }
}

main().catch((err) => {
  console.error("[rossy-plugin] 安装失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
