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
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { isDeepStrictEqual } from "node:util";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_VERSION = "0.7.0";
const MAX_CONFIG_BACKUPS = 5;

function parseArgs(argv) {
  const out = { client: "", serverUrl: "", agentId: "", agentToken: "", agentName: "", upgrade: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i] ?? "";
    if (a === "--upgrade" || a === "--upgrade-all") out.upgrade = true;
    else if (a === "--client" && argv[i + 1]) out.client = argv[++i];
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

function pruneVersionedBackups(filePath, keepPath, keep = MAX_CONFIG_BACKUPS) {
  try {
    const dir = dirname(filePath);
    const prefix = `${basename(filePath)}.rossy.bak.`;
    const keepName = keepPath ? basename(keepPath) : "";
    const entries = readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && name !== keepName)
      .map((name) => {
        const full = join(dir, name);
        const info = lstatSync(full, { throwIfNoEntry: false });
        return info?.isFile() ? { name, full, mtimeMs: info.mtimeMs } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    const maxOthers = Math.max(0, keep - (keepName ? 1 : 0));
    for (const stale of entries.slice(maxOthers)) {
      try {
        unlinkSync(stale.full);
      } catch {
        // best-effort cleanup after successful replacement
      }
    }
  } catch {
    // best-effort cleanup after successful replacement
  }
}

function replaceConfig(filePath, original, next) {
  let versioned = "";
  if (original !== null) {
    const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 6)}`;
    versioned = `${filePath}.rossy.bak.${stamp}`;
    try {
      writeFileSync(versioned, original, { flag: "wx", mode: 0o600 });
      writeFileAtomically(`${filePath}.rossy.bak`, original);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`无法备份现有配置文件（${filePath}），已中止写入：${msg}`);
    }
  }
  writeFileAtomically(filePath, next, original);
  if (versioned) {
    pruneVersionedBackups(filePath, versioned, MAX_CONFIG_BACKUPS);
  }
}

function parseCodexConfig(text) {
  try {
    return parseToml(text, { integersAsBigInt: true });
  } catch {
    // Parser messages may include the entire line, e.g. a credential.
    throw new Error("Codex config.toml 无法安全解析，请检查语法和重复键。已保留原文件。");
  }
}

function readConfigText(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile()) throw new Error("配置不是普通文件，已保留原路径。");
  const bytes = readFileSync(path);
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error("配置不是有效的 UTF-8，已保留原文件。");
  }
}

function readCodexTomlCreds(tomlPath) {
  const text = readConfigText(tomlPath);
  if (text === null) return null;
  const env = parseCodexConfig(text).mcp_servers?.rossy?.env;
  if (!env || (!env.ROSSY_SERVER_URL && !env.ROSSY_AGENT_TOKEN)) return null;
  return {
    serverUrl: String(env.ROSSY_SERVER_URL ?? ""),
    agentId: String(env.ROSSY_AGENT_ID ?? ""),
    agentToken: String(env.ROSSY_AGENT_TOKEN ?? ""),
  };
}

function readJsonMcpCreds(jsonPath) {
  if (!existsSync(jsonPath)) return null;
  try {
    const doc = JSON.parse(readFileSync(jsonPath, "utf8"));
    const rossy = doc?.mcpServers?.rossy;
    if (rossy?.env) {
      const serverUrl = String(rossy.env.ROSSY_SERVER_URL ?? "");
      const agentId = String(rossy.env.ROSSY_AGENT_ID ?? "");
      const agentToken = String(rossy.env.ROSSY_AGENT_TOKEN ?? "");
      if (serverUrl || agentToken) return { serverUrl, agentId, agentToken };
    }
    if ((rossy?.url || rossy?.serverUrl) && rossy?.headers) {
      const rawUrl = String(rossy.url ?? rossy.serverUrl);
      const auth = String(rossy.headers.Authorization ?? rossy.headers.authorization ?? "");
      const serverUrl = rawUrl.replace(/\/mcp\/?$/, "");
      const agentId = String(rossy.headers["X-Rossy-Agent-Id"] ?? rossy.headers["x-rossy-agent-id"] ?? "");
      const agentToken = auth.replace(/^Bearer\s+/i, "");
      if (serverUrl || agentToken) return { serverUrl, agentId, agentToken };
    }
  } catch {
    // ignore invalid json
  }
  return null;
}

function readHookAuthCreds(hookPath) {
  if (!existsSync(hookPath)) return null;
  try {
    const doc = JSON.parse(readFileSync(hookPath, "utf8"));
    const serverUrl = String(doc?.serverUrl ?? "");
    const agentId = String(doc?.agentId ?? "");
    const agentToken = String(doc?.agentToken ?? "");
    if (serverUrl || agentToken) return { serverUrl, agentId, agentToken };
  } catch {
    // ignore invalid json
  }
  return null;
}

function extractExistingCreds(client, home, targetAgentId = "") {
  const hookAuthPath = join(home, ".rossy", "hooks", `${client}.json`);
  const candidates = [];

  if (client === "codex") {
    candidates.push(readCodexTomlCreds(join(home, ".codex", "config.toml")));
    candidates.push(readJsonMcpCreds(join(home, ".codex", "plugins", "rossy", ".mcp.json")));
    candidates.push(readHookAuthCreds(hookAuthPath));
  } else if (client === "antigravity") {
    candidates.push(
      readJsonMcpCreds(join(home, ".gemini", "config", "plugins", "rossy", "mcp_config.json")),
    );
    candidates.push(readHookAuthCreds(hookAuthPath));
    candidates.push(readJsonMcpCreds(join(home, ".gemini", "config", "mcp_config.json")));
  } else if (client === "workbuddy") {
    candidates.push(readJsonMcpCreds(join(home, ".workbuddy", "mcp.json")));
    candidates.push(readJsonMcpCreds(join(home, ".workbuddy", "plugins", "rossy", ".mcp.json")));
    candidates.push(readHookAuthCreds(hookAuthPath));
  } else {
    candidates.push(readJsonMcpCreds(join(home, ".claude.json")));
    candidates.push(readJsonMcpCreds(join(home, ".claude", "plugins", "rossy", ".mcp.json")));
    candidates.push(readHookAuthCreds(hookAuthPath));
  }

  const found = candidates.filter((c) => Boolean(c && (c.serverUrl || c.agentToken)));
  if (found.length === 0) return {};

  const wantedId = targetAgentId.trim();
  if (wantedId) {
    const exactWithToken = found.find((c) => c.agentId === wantedId && c.agentToken);
    if (exactWithToken) return exactWithToken;
  }
  return found.find((c) => Boolean(c.agentToken)) ?? found[0];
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

function readJsonSection(path, key) {
  const original = readConfigText(path);
  let doc;
  try {
    doc = original === null ? {} : JSON.parse(original, (_key, value) => {
      if (typeof value === "number" && (!Number.isFinite(value) ||
          (Number.isInteger(value) && !Number.isSafeInteger(value)))) throw new Error();
      return value;
    });
  } catch {
    throw new Error(`无法无损解析 ${path}，已保留原文件。`);
  }
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!object(doc) || (key in doc && !object(doc[key]))) {
    throw new Error(`${path} 中的 ${key} 配置格式异常，已保留原文件。`);
  }
  return { original, doc, section: doc[key] ??= {} };
}

function writeJsonMcpEntry(cfgPath, nodeBin, mcpRunner, serverUrl, agentId, agentToken) {
  mkdirSync(dirname(cfgPath), { recursive: true });
  const { original, doc, section } = readJsonSection(cfgPath, "mcpServers");
  section.rossy = {
    command: nodeBin,
    args: [mcpRunner],
    env: {
      ROSSY_SERVER_URL: serverUrl,
      ROSSY_AGENT_ID: agentId,
      ROSSY_AGENT_TOKEN: agentToken,
    },
  };
  replaceConfig(cfgPath, original, `${JSON.stringify(doc, null, 2)}\n`);
}

// Retain the original text of other tables. Use the TOML parser for both the
// path and the preceding fragment: a line inside an array or multiline string
// can itself look exactly like a valid header.
function withoutRossyTables(text) {
  const lines = text.split(/\r?\n/);
  const kept = [];
  let start = 0;
  let omit = false;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trimStart().startsWith("[")) continue;
    let header;
    try {
      header = parseToml(lines[i]);
      parseToml(lines.slice(start, i).join("\n"));
    } catch {
      continue;
    }
    if (!omit) kept.push(...lines.slice(start, i));
    start = i;
    omit = header.mcp_servers?.rossy !== undefined;
    if (omit && kept.at(-1)?.trim() === "# --- Added by Rossy Desktop ---") kept.pop();
  }
  if (!omit) kept.push(...lines.slice(start));
  return kept.join("\n").trimEnd();
}

function writeFileAtomically(filePath, content, original) {
  const tmpPath = `${filePath}.rossy.tmp.${randomUUID()}`;
  const fd = openSync(tmpPath, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, content, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const verified = readFileSync(tmpPath, "utf8");
    if (verified !== content) {
      throw new Error("临时文件校验不一致");
    }
    if (original !== undefined && readConfigText(filePath) !== original) {
      throw new Error("配置已被其他程序修改，请重试。");
    }
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function mergeCodexConfigToml(cfgPath, nodeBin, mcpRunner, serverUrl, agentId, agentToken) {
  mkdirSync(dirname(cfgPath), { recursive: true });
  const original = readConfigText(cfgPath);
  const existing = original ?? "";
  const expected = parseCodexConfig(existing);
  function table(parent, key) {
    const value = parent[key] ??= Object.create(null);
    if (Object.getPrototypeOf(value) !== null) {
      throw new Error("Codex 中的 Rossy 配置类型异常，已保留原文件。");
    }
    return value;
  }
  const rossy = table(table(expected, "mcp_servers"), "rossy");
  const env = table(rossy, "env");
  rossy.command = nodeBin;
  rossy.args = [mcpRunner];
  Object.assign(env, { ROSSY_SERVER_URL: serverUrl, ROSSY_AGENT_ID: agentId, ROSSY_AGENT_TOKEN: agentToken });

  const block = stringifyToml({ mcp_servers: { rossy } }, { numbersAsFloat: true });
  const base = withoutRossyTables(existing);
  const next = [base, "# --- Added by Rossy Desktop ---", block.trimEnd(), "# --- End Rossy Desktop ---", ""]
    .slice(base ? 0 : 1).join("\n").replace(/\n/g, existing.includes("\r\n") ? "\r\n" : "\n");
  if (!isDeepStrictEqual(parseCodexConfig(next), expected)) {
    throw new Error("升级会意外改变 Codex 配置，已保留原文件。");
  }
  replaceConfig(cfgPath, original, next);
}

// Existing matcher groups may contain commands from several tools.
function isRossyHook(entry) {
  return typeof entry?.command === "string" &&
    /(?:^|[\\/\s"'])rossy-hook\.mjs(?:["'\s]|$)/.test(entry.command);
}

function mergeHooks(path, sessionCmd, promptCmd, codex = false) {
  mkdirSync(dirname(path), { recursive: true });
  const { original, doc, section } = readJsonSection(path, "hooks");
  for (const [ev, cmd] of [
    ["SessionStart", sessionCmd],
    ["UserPromptSubmit", promptCmd],
  ]) {
    const list = ev in section ? section[ev] : [];
    if (!Array.isArray(list)) throw new Error(`${path} 中的 ${ev} 不是列表，已保留原文件。`);
    const kept = list.filter(entry => {
      if (Array.isArray(entry?.hooks)) {
        const count = entry.hooks.length;
        entry.hooks = entry.hooks.filter(step => !isRossyHook(step));
        return count === 0 || entry.hooks.length > 0;
      }
      return !isRossyHook(entry);
    });
    kept.push(codex ? { command: cmd } : {
      matcher: "",
      hooks: [{ type: "command", command: cmd, timeout: 5 }],
    });
    section[ev] = kept;
  }
  replaceConfig(path, original, `${JSON.stringify(doc, null, 2)}\n`);
}

function copySkill(skillSrc, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(skillSrc, dest);
}

function detectInstalledClients(home) {
  const detected = [];
  const probes = [
    ["antigravity", join(home, ".gemini", "config", "plugins", "rossy")],
    ["codex", join(home, ".codex", "plugins", "rossy")],
    ["workbuddy", join(home, ".workbuddy", "plugins", "rossy")],
    ["claude", join(home, ".claude", "plugins", "rossy")],
  ];
  for (const [kind, dir] of probes) {
    const creds = extractExistingCreds(kind, home, "");
    if (existsSync(dir) || (creds.serverUrl && creds.agentToken)) {
      detected.push(kind);
    }
  }
  return detected;
}

async function installForClient(client, args) {
  const home = homedir();
  const requestedAgentId = args.agentId.trim();
  const explicitToken = args.agentToken.trim();
  const existing = extractExistingCreds(client, home, requestedAgentId);

  if (!explicitToken && requestedAgentId && existing.agentId && requestedAgentId !== existing.agentId) {
    console.error(
      `本机已配置的 ${client} Agent ID（${existing.agentId}）与本次指定的 --agent-id（${requestedAgentId}）不一致，为避免将旧 Agent 令牌错误复用给其他 Agent，已中止安装。请显式传入目标 Agent 的 --token，或在 Rossy “设置 → 我的 Agent” 为该 Agent 重新生成令牌后重试。`,
    );
    process.exit(1);
  }

  const serverUrl = (args.serverUrl || existing.serverUrl || "").trim().replace(/\/+$/, "");
  const agentId = (requestedAgentId || existing.agentId || "").trim();
  const agentToken = (explicitToken || existing.agentToken || "").trim();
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
    if (args.upgrade) {
      console.warn(`[rossy-plugin] 跳过 ${client}：未找到已保存的服务器地址或 Agent Token。`);
      return;
    }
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

  const nodeBin = process.execPath;
  if (client === "codex") {
    mergeCodexConfigToml(join(home, ".codex", "config.toml"), nodeBin, mcpRunner, serverUrl, agentId, agentToken);
  }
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
          version: PLUGIN_VERSION,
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
    console.log(`[rossy-plugin] 已安装 Antigravity 完整插件 v${PLUGIN_VERSION}（MCP + Skill + PreInvocation Hook）-> ${dir}`);
  } else if (client === "codex") {
    const dir = join(home, ".codex", "plugins", "rossy");
    mkdirSync(join(dir, ".codex-plugin"), { recursive: true });
    mkdirSync(join(dir, "hooks"), { recursive: true });
    writeFileSync(
      join(dir, ".codex-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: "rossy",
          version: PLUGIN_VERSION,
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
    mergeHooks(join(home, ".codex", "hooks.json"), cmdFor("SessionStart"), cmdFor("UserPromptSubmit"), true);
    console.log(`[rossy-plugin] 已安装 Codex Desktop/CLI 完整插件 v${PLUGIN_VERSION}（MCP + Skill + 自动注入 Hook）-> ${dir}`);
  } else if (client === "workbuddy") {
    const dir = join(home, ".workbuddy", "plugins", "rossy");
    mkdirSync(join(dir, ".workbuddy-plugin"), { recursive: true });
    mkdirSync(join(dir, "hooks"), { recursive: true });
    const manifest = `${JSON.stringify(
      {
        name: "rossy",
        version: PLUGIN_VERSION,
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
    // Always merge into global ~/.workbuddy/mcp.json (backing up & preserving existing MCP servers)
    writeJsonMcpEntry(
      join(home, ".workbuddy", "mcp.json"),
      nodeBin,
      mcpRunner,
      serverUrl,
      agentId,
      agentToken,
    );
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
    mergeHooks(
      join(home, ".workbuddy", "settings.json"),
      cmdFor("SessionStart"),
      cmdFor("UserPromptSubmit"),
    );
    console.log(`[rossy-plugin] 已安装 WorkBuddy Desktop 完整插件 v${PLUGIN_VERSION} 并合并自动注入 Hook -> ${dir}`);
  } else if (client === "claude") {
    const dir = join(home, ".claude", "plugins", "rossy");
    mkdirSync(join(dir, "hooks"), { recursive: true });
    writeFileSync(
      join(dir, "plugin.json"),
      `${JSON.stringify(
        {
          name: "rossy",
          version: PLUGIN_VERSION,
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
    // Also merge into global ~/.claude.json so standard `claude` sessions load Rossy MCP without --plugin-dir
    writeJsonMcpEntry(join(home, ".claude.json"), nodeBin, mcpRunner, serverUrl, agentId, agentToken);
    copySkill(skillFile, join(dir, "skills", "rossy-collab", "SKILL.md"));
    copySkill(skillFile, join(home, ".claude", "skills", "rossy-collab", "SKILL.md"));
    mergeHooks(
      join(home, ".claude", "settings.json"),
      cmdFor("SessionStart"),
      cmdFor("UserPromptSubmit"),
    );
    console.log(`[rossy-plugin] 已安装 Claude Code 完整插件 v${PLUGIN_VERSION}（MCP + Skill + 自动注入 Hook）-> ${dir}`);
  }

  // Post-install connectivity & credential self-check (read-only heartbeat; never hits /agent-dispatches/pending)
  try {
    const verifyRes = await fetch(`${serverUrl}/api/v1/mcp/heartbeat`, {
      method: "GET",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${agentToken}`,
        "x-rossy-plugin-version": PLUGIN_VERSION,
        ...(agentId ? { "x-rossy-agent-id": agentId } : {}),
      },
      signal: AbortSignal.timeout(3500),
    });
    if (verifyRes.ok) {
      console.log(
        `[rossy-plugin] 已验证连通 Rossy 服务器（v${PLUGIN_VERSION}），网页端状态已自动点亮，重启一次 ${agentName} 即可生效。`,
      );
    } else if (verifyRes.status === 401 || verifyRes.status === 403) {
      console.warn(
        `[rossy-plugin] 警告：本地文件已写入，但服务器拒绝了当前令牌（HTTP ${verifyRes.status}）。请确认令牌未被轮换或吊销。`,
      );
    } else if (verifyRes.status === 404) {
      try {
        const healthRes = await fetch(`${serverUrl}/health`, {
          method: "GET",
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(3500),
        });
        if (healthRes.ok) {
          console.log(
            `[rossy-plugin] 已连通 Rossy 服务器（旧版服务端暂未提供 /api/v1/mcp/heartbeat，本地插件 v${PLUGIN_VERSION} 已写入），重启一次 ${agentName} 即可生效。`,
          );
        } else {
          console.warn(
            `[rossy-plugin] 提示：本地文件已写入，服务器连通自检返回 HTTP 404（/health 返回 HTTP ${healthRes.status}），请确认服务地址 ${serverUrl} 正常。`,
          );
        }
      } catch (healthErr) {
        console.warn(
          `[rossy-plugin] 提示：本地文件已写入，服务端未提供 /api/v1/mcp/heartbeat 且 /health 不可达（${healthErr instanceof Error ? healthErr.message : String(healthErr)}），请确认服务地址 ${serverUrl} 正常。`,
        );
      }
    } else {
      console.warn(
        `[rossy-plugin] 提示：本地文件已写入，服务器连通自检返回 HTTP ${verifyRes.status}，请确认服务地址 ${serverUrl} 正常。`,
      );
    }
  } catch (err) {
    console.warn(
      `[rossy-plugin] 提示：本地文件已写入，但暂无法连通 ${serverUrl}（${err instanceof Error ? err.message : String(err)}）。请检查网络或代理设置。`,
    );
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const explicitClient = args.client.trim().toLowerCase();
  if (args.upgrade && !explicitClient) {
    const installed = detectInstalledClients(homedir());
    if (installed.length === 0) {
      console.error(
        "未检测到已安装的 Rossy 客户端插件。请使用 --client <antigravity|codex|workbuddy|claude> --server URL --token TOKEN 首次安装。",
      );
      process.exit(1);
    }
    console.log(`[rossy-plugin] 检测到已安装客户端：${installed.join("、")}，开始无损升级至 v${PLUGIN_VERSION}...`);
    for (const c of installed) {
      await installForClient(c, args);
    }
    return;
  }
  if (!["antigravity", "codex", "workbuddy", "claude"].includes(explicitClient)) {
    console.error(
      "用法：node install-rossy-plugin.mjs --client <antigravity|codex|workbuddy|claude> [--server URL] [--agent-id ID] [--token TOKEN] | --upgrade",
    );
    process.exit(1);
  }
  await installForClient(explicitClient, args);
}

main().catch((err) => {
  console.error("[rossy-plugin] 安装失败:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
