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
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_VERSION = "0.7.0";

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

function escapeToml(raw) {
  return raw.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function backupFile(filePath, options = {}) {
  if (!existsSync(filePath)) return null;
  const strict = Boolean(options.strict);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const versioned = `${filePath}.rossy.bak.${stamp}`;
  const latest = `${filePath}.rossy.bak`;
  try {
    copyFileSync(filePath, versioned);
    copyFileSync(filePath, latest);
    return versioned;
  } catch (err) {
    if (strict) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`无法备份现有配置文件（${filePath}），已中止写入：${msg}`);
    }
    return null;
  }
}

function readCodexTomlCreds(tomlPath) {
  if (!existsSync(tomlPath)) return null;
  try {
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
  } catch {
    // ignore unreadable toml
  }
  return null;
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

function parseTomlTableHeader(trimmed) {
  if (!trimmed.startsWith("[")) return null;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let endIdx = trimmed.length;
  for (let idx = 0; idx < trimmed.length; idx += 1) {
    const ch = trimmed[idx];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble) {
      if (ch === "\\") escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === "#") {
      endIdx = idx;
      break;
    }
  }
  if (inSingle || inDouble || escaped) return { invalid: true };
  const header = trimmed.slice(0, endIdx).trim();
  if (header.startsWith("[[") && header.endsWith("]]") && header.length >= 4) {
    const name = header.slice(2, -2).trim();
    return name ? { name, isArray: true } : { invalid: true };
  }
  if (header.startsWith("[") && header.endsWith("]") && header.length >= 2) {
    const name = header.slice(1, -1).trim();
    return name ? { name, isArray: false } : { invalid: true };
  }
  return { invalid: true };
}

function isRossyCodexHeader(headerName) {
  return headerName === "mcp_servers.rossy" || headerName === "mcp_servers.rossy.env";
}

function validateCodexTomlStructure(tomlText) {
  const lines = tomlText.replace(/\r\n/g, "\n").split("\n");
  let multilineDelim = null;
  let currentHeader = "";
  const seenTables = new Set();
  let rossyHeaderCount = 0;
  let rossyEnvHeaderCount = 0;
  const nonRossyLines = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (multilineDelim) {
      if (!isRossyCodexHeader(currentHeader) && trimmed) {
        nonRossyLines.push(`${currentHeader}\0${trimmed}`);
      }
      let idx = 0;
      while (idx < rawLine.length) {
        if (multilineDelim === '"""' && rawLine[idx] === "\\") {
          idx += 2;
          continue;
        }
        if (rawLine.startsWith(multilineDelim, idx)) {
          multilineDelim = null;
          idx += 3;
          break;
        }
        idx += 1;
      }
      continue;
    }

    if (!trimmed || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("[")) {
      const parsed = parseTomlTableHeader(trimmed);
      if (!parsed || parsed.invalid) {
        return { ok: false, error: `第 ${i + 1} 行 TOML 表头语法无效：${trimmed}` };
      }
      currentHeader = parsed.name;
      if (parsed.name === "mcp_servers.rossy") rossyHeaderCount += 1;
      if (parsed.name === "mcp_servers.rossy.env") rossyEnvHeaderCount += 1;
      if (!parsed.isArray) {
        if (seenTables.has(parsed.name)) {
          return { ok: false, error: `第 ${i + 1} 行出现重复的 TOML 表 [${parsed.name}]` };
        }
        seenTables.add(parsed.name);
      }
      if (!isRossyCodexHeader(parsed.name)) {
        nonRossyLines.push(`${parsed.name}\0${trimmed}`);
      }
      continue;
    }

    // Validate balanced strings & detect multiline string openings on key/value or continuation lines.
    let inSingle = false;
    let inDouble = false;
    let escaped = false;
    for (let idx = 0; idx < trimmed.length; idx += 1) {
      const ch = trimmed[idx];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (!inSingle && !inDouble) {
        if (trimmed.startsWith('"""', idx)) {
          multilineDelim = '"""';
          idx += 2;
          // Check if closed on the same line
          const closePos = trimmed.indexOf('"""', idx + 1);
          if (closePos >= 0) {
            multilineDelim = null;
            idx = closePos + 2;
          } else {
            break;
          }
          continue;
        }
        if (trimmed.startsWith("'''", idx)) {
          multilineDelim = "'''";
          idx += 2;
          const closePos = trimmed.indexOf("'''", idx + 1);
          if (closePos >= 0) {
            multilineDelim = null;
            idx = closePos + 2;
          } else {
            break;
          }
          continue;
        }
        if (ch === "#") break;
        if (ch === '"') inDouble = true;
        else if (ch === "'") inSingle = true;
      } else if (inDouble) {
        if (ch === "\\") escaped = true;
        else if (ch === '"') inDouble = false;
      } else if (inSingle) {
        if (ch === "'") inSingle = false;
      }
    }
    if (inSingle || inDouble || escaped) {
      return { ok: false, error: `第 ${i + 1} 行 TOML 字符串未闭合：${trimmed}` };
    }
    if (!isRossyCodexHeader(currentHeader)) {
      nonRossyLines.push(`${currentHeader}\0${trimmed}`);
    }
  }

  if (multilineDelim) {
    return { ok: false, error: `TOML 多行字符串未闭合（${multilineDelim}）` };
  }

  return {
    ok: true,
    rossyHeaderCount,
    rossyEnvHeaderCount,
    nonRossyLines,
  };
}

function stripTomlSection(tomlText, sectionHeader) {
  const lines = tomlText.replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let skipping = false;
  let multilineDelim = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (multilineDelim) {
      if (!skipping) out.push(line);
      if (trimmed.includes(multilineDelim)) multilineDelim = null;
      continue;
    }
    const parsed = parseTomlTableHeader(trimmed);
    if (parsed && !parsed.invalid) {
      if (parsed.name === sectionHeader) {
        skipping = true;
        continue;
      }
      if (skipping) skipping = false;
    }
    if (!skipping) {
      out.push(line);
      // Track multiline strings outside stripped sections so embedded [brackets] are ignored.
      if (!trimmed.startsWith("#")) {
        const dq = (trimmed.match(/"""/g) ?? []).length;
        const sq = (trimmed.match(/'''/g) ?? []).length;
        if (dq % 2 === 1) multilineDelim = '"""';
        else if (sq % 2 === 1) multilineDelim = "'''";
      }
    }
  }
  return out.join("\n");
}

function writeFileAtomically(filePath, content) {
  const tmpPath = `${filePath}.rossy.tmp.${process.pid}.${Date.now()}`;
  try {
    writeFileSync(tmpPath, content, "utf8");
    const verified = readFileSync(tmpPath, "utf8");
    if (verified !== content) {
      throw new Error("临时文件校验不一致");
    }
    renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function mergeCodexConfigToml(cfgPath, nodeBin, mcpRunner, serverUrl, agentId, agentToken) {
  mkdirSync(dirname(cfgPath), { recursive: true });
  const existing = existsSync(cfgPath) ? readFileSync(cfgPath, "utf8") : "";
  const beforeCheck = existing.trim() ? validateCodexTomlStructure(existing) : {
    ok: true,
    rossyHeaderCount: 0,
    rossyEnvHeaderCount: 0,
    nonRossyLines: [],
  };
  if (!beforeCheck.ok) {
    throw new Error(
      `原有 Codex 配置文件（${cfgPath}）无法安全解析（${beforeCheck.error}），已中止升级以避免破坏现有配置。`,
    );
  }

  const markerStart = "# --- Added by Rossy Desktop ---";
  const markerEnd = "# --- End Rossy Desktop ---";
  const block = `\n${markerStart}\n[mcp_servers.rossy]\ncommand = "${escapeToml(nodeBin)}"\nargs = ["${escapeToml(mcpRunner)}"]\n\n[mcp_servers.rossy.env]\nROSSY_SERVER_URL = "${escapeToml(serverUrl)}"\nROSSY_AGENT_ID = "${escapeToml(agentId)}"\nROSSY_AGENT_TOKEN = "${escapeToml(agentToken)}"\n${markerEnd}\n`;

  const normalized = existing.replace(/\r\n/g, "\n");
  let base = normalized;
  const s = normalized.indexOf(markerStart);
  const e = normalized.indexOf(markerEnd);
  let next;
  if (s >= 0 && e > s) {
    const before = normalized.slice(0, s);
    const after = normalized.slice(e + markerEnd.length);
    const cleanedBefore = stripTomlSection(
      stripTomlSection(before, "mcp_servers.rossy.env"),
      "mcp_servers.rossy",
    ).trimEnd();
    const cleanedAfter = stripTomlSection(
      stripTomlSection(after, "mcp_servers.rossy.env"),
      "mcp_servers.rossy",
    ).replace(/^\n+/, "");
    next = cleanedBefore ? `${cleanedBefore}${block}` : block.trimStart();
    if (cleanedAfter) {
      if (!next.endsWith("\n")) next += "\n";
      next += `\n${cleanedAfter}`;
    }
  } else {
    const hasManualRossy = base.split("\n").some((line) => {
      const parsed = parseTomlTableHeader(line.trim());
      return Boolean(parsed && !parsed.invalid && isRossyCodexHeader(parsed.name));
    });
    if (hasManualRossy) {
      base = stripTomlSection(
        stripTomlSection(base, "mcp_servers.rossy.env"),
        "mcp_servers.rossy",
      );
    }
    const trimmedBase = base.trimEnd();
    next = trimmedBase ? `${trimmedBase}${block}` : block.trimStart();
  }

  const afterCheck = validateCodexTomlStructure(next);
  if (!afterCheck.ok) {
    throw new Error(`生成的 Codex 配置未通过语法校验（${afterCheck.error}），已中止写入。`);
  }
  if (afterCheck.rossyHeaderCount !== 1 || afterCheck.rossyEnvHeaderCount !== 1) {
    throw new Error("生成的 Codex 配置中 Rossy 段落数量异常，已中止写入以防重复表。");
  }
  if (
    beforeCheck.nonRossyLines.length !== afterCheck.nonRossyLines.length ||
    beforeCheck.nonRossyLines.some((line, idx) => afterCheck.nonRossyLines[idx] !== line)
  ) {
    throw new Error("升级校验检测到非 Rossy 配置存在意外改动，已中止写入并保留原文件。");
  }

  backupFile(cfgPath, { strict: true });
  writeFileAtomically(cfgPath, next);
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
    mergeClaudeStyleSettings(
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
    mergeClaudeStyleSettings(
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
