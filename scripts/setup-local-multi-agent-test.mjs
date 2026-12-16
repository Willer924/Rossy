#!/usr/bin/env node
/**
 * Rossy Single-Machine Multi-Agent Test Rig (Reversible Setup & Restore)
 *
 * Maps three installed local Agent products to three distinct Rossy members so
 * you can test true multiplayer x multi-agent collaboration on ONE Mac without
 * cross-talk or permanently polluting your personal configs:
 *
 *   - Codex (ChatGPT)  -> 后端小王 (m_bob   / ag_bob_codex)
 *   - Antigravity      -> 前端小李 (m_alice / ag_alice_antigravity)
 *   - WorkBuddy        -> 产品小陈 (m_chen  / ag_chen_workbuddy)
 *
 * Usage:
 *   node scripts/setup-local-multi-agent-test.mjs status
 *   node scripts/setup-local-multi-agent-test.mjs apply [--server http://127.0.0.1:4310]
 *   node scripts/setup-local-multi-agent-test.mjs restore
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const HOME = homedir();
const MCP_CLI = resolve(ROOT, "packages/mcp-server/dist/rossy-mcp.mjs");
const SKILL_SRC = resolve(ROOT, "packages/skill/rossy-collab/SKILL.md");
const BACKUP_DIR = resolve(ROOT, "data/agent-test-backups/original");
const MANIFEST_PATH = join(BACKUP_DIR, "manifest.json");
const NODE_BIN = process.execPath;

const CODEX_MARKER_START = "# --- Added by Rossy Desktop ---";
const CODEX_MARKER_END = "# --- End Rossy Desktop ---";

const serverIdx = process.argv.indexOf("--server");
const SERVER_URL =
  (serverIdx >= 0 && process.argv[serverIdx + 1]
    ? process.argv[serverIdx + 1]
    : "http://127.0.0.1:4310"
  ).replace(/\/$/, "");

const BINDINGS = [
  {
    key: "codex",
    product: "Codex (ChatGPT)",
    memberLabel: "后端小王 (m_bob · 管理员 · 研发 L2)",
    agentId: "ag_bob_codex",
    token: "rossy_tok_codex_bob",
    format: "toml",
    configPath: join(HOME, ".codex", "config.toml"),
    skillPath: join(HOME, ".codex", "skills", "rossy-collab", "SKILL.md"),
  },
  {
    key: "antigravity",
    product: "Antigravity",
    memberLabel: "前端小李 (m_alice · 成员 · 研发 L2)",
    agentId: "ag_alice_antigravity",
    token: "rossy_tok_antigravity_alice",
    format: "json",
    configPath: join(HOME, ".gemini", "config", "mcp_config.json"),
    skillPath: join(HOME, ".gemini", "config", "skills", "rossy-collab", "SKILL.md"),
  },
  {
    key: "workbuddy",
    product: "WorkBuddy",
    memberLabel: "产品小陈 (m_chen · 管理员 · 非研发 L3)",
    agentId: "ag_chen_workbuddy",
    token: "rossy_tok_workbuddy_chen",
    format: "json",
    configPath: join(HOME, ".workbuddy", "mcp.json"),
    skillPath: join(HOME, ".workbuddy", "skills", "rossy-collab", "SKILL.md"),
  },
];

function ensureBackupSnapshot() {
  if (existsSync(MANIFEST_PATH)) {
    console.log(`[Backup] 已存在原始配置备份，跳过覆盖（${MANIFEST_PATH}）`);
    return;
  }
  mkdirSync(BACKUP_DIR, { recursive: true });
  const entries = [];
  let idx = 0;

  for (const b of BINDINGS) {
    for (const targetPath of [b.configPath, b.skillPath]) {
      idx += 1;
      const existed = existsSync(targetPath);
      const backupFile = existed ? `file_${idx}.bak` : null;
      if (existed && backupFile) {
        copyFileSync(targetPath, join(BACKUP_DIR, backupFile));
      }
      entries.push({ targetPath, existed, backupFile });
    }
  }

  writeFileSync(
    MANIFEST_PATH,
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        serverUrl: SERVER_URL,
        entries,
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`[Backup] 已备份全部原始配置到 ${BACKUP_DIR}`);
}

function writeCodexToml(binding) {
  mkdirSync(dirname(binding.configPath), { recursive: true });
  const existing = existsSync(binding.configPath)
    ? readFileSync(binding.configPath, "utf8")
    : "";

  const block = [
    "",
    CODEX_MARKER_START,
    "[mcp_servers.rossy]",
    `command = ${JSON.stringify(NODE_BIN)}`,
    `args = [${JSON.stringify(MCP_CLI)}]`,
    "",
    "[mcp_servers.rossy.env]",
    `ROSSY_SERVER_URL = ${JSON.stringify(SERVER_URL)}`,
    `ROSSY_AGENT_ID = ${JSON.stringify(binding.agentId)}`,
    `ROSSY_AGENT_TOKEN = ${JSON.stringify(binding.token)}`,
    CODEX_MARKER_END,
    "",
  ].join("\n");

  const startIdx = existing.indexOf(CODEX_MARKER_START);
  const endIdx = existing.indexOf(CODEX_MARKER_END);
  let next;
  if (startIdx >= 0 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).trimEnd();
    const after = existing.slice(endIdx + CODEX_MARKER_END.length).replace(/^\n+/, "");
    next = after ? `${before}${block}\n${after}` : `${before}${block}`;
  } else if (!existing.includes("[mcp_servers.rossy]")) {
    next = `${existing.trimEnd()}${block}`;
  } else {
    throw new Error(
      `检测到 ${binding.configPath} 中已存在手工编写的 [mcp_servers.rossy]，请先确认再运行 apply`,
    );
  }

  writeFileSync(binding.configPath, next, "utf8");
}

function writeJsonMcp(binding) {
  mkdirSync(dirname(binding.configPath), { recursive: true });
  let doc = {};
  if (existsSync(binding.configPath)) {
    const raw = readFileSync(binding.configPath, "utf8").trim();
    if (raw) doc = JSON.parse(raw);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    doc = {};
  }
  if (!doc.mcpServers || typeof doc.mcpServers !== "object" || Array.isArray(doc.mcpServers)) {
    doc.mcpServers = {};
  }
  doc.mcpServers.rossy = {
    command: NODE_BIN,
    args: [MCP_CLI],
    env: {
      ROSSY_SERVER_URL: SERVER_URL,
      ROSSY_AGENT_ID: binding.agentId,
      ROSSY_AGENT_TOKEN: binding.token,
    },
  };
  writeFileSync(binding.configPath, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
}

function installSkill(binding) {
  mkdirSync(dirname(binding.skillPath), { recursive: true });
  copyFileSync(SKILL_SRC, binding.skillPath);
}

function inspectBinding(binding) {
  let boundAgentId = "(未配置)";
  let boundServer = "-";
  if (existsSync(binding.configPath)) {
    const raw = readFileSync(binding.configPath, "utf8");
    if (binding.format === "json") {
      try {
        const parsed = JSON.parse(raw);
        const rossy = parsed?.mcpServers?.rossy;
        if (rossy) {
          boundAgentId = rossy.env?.ROSSY_AGENT_ID || "(已配置无ID)";
          boundServer = rossy.env?.ROSSY_SERVER_URL || "-";
        }
      } catch {
        boundAgentId = "(JSON解析失败)";
      }
    } else {
      const mId = raw.match(/ROSSY_AGENT_ID\s*=\s*"([^"]+)"/);
      const mSrv = raw.match(/ROSSY_SERVER_URL\s*=\s*"([^"]+)"/);
      if (mId) boundAgentId = mId[1];
      if (mSrv) boundServer = mSrv[1];
    }
  }
  const hasSkill = existsSync(binding.skillPath);
  return {
    Agent: binding.product,
    目标成员: binding.memberLabel,
    当前绑定AgentID: boundAgentId,
    服务器: boundServer,
    Skill: hasSkill ? "已安装" : "未安装",
    配置文件: binding.configPath,
  };
}

function cmdStatus() {
  console.log("\n=== Rossy 本机多 Agent 联调配置状态 ===");
  console.table(BINDINGS.map(inspectBinding));
  console.log(
    `原始配置备份: ${existsSync(MANIFEST_PATH) ? `已存在（可执行 npm run agent:restore 一键还原）` : "无（当前为原始状态）"}\n`,
  );
}

function cmdApply() {
  if (!existsSync(MCP_CLI)) {
    console.error(`未找到打包好的 MCP 入口：${MCP_CLI}，请先执行 npm run mcp:build`);
    process.exit(1);
  }
  if (!existsSync(SKILL_SRC)) {
    console.error(`未找到通用 Skill 文件：${SKILL_SRC}`);
    process.exit(1);
  }

  ensureBackupSnapshot();

  for (const b of BINDINGS) {
    if (b.format === "toml") writeCodexToml(b);
    else writeJsonMcp(b);
    installSkill(b);
    console.log(`✔ ${b.product} -> ${b.memberLabel}`);
    console.log(`    MCP:   ${b.configPath}`);
    console.log(`    Skill: ${b.skillPath}`);
  }

  console.log("\n✅ 三大本机 Agent 独立身份绑定完成！");
  console.log("   - Node 绝对路径已写入：", NODE_BIN);
  console.log("   - 测完后随时运行：npm run agent:restore（一键恢复到你原本的配置）");
  console.log("\n[WorkBuddy 补充说明] 若 WorkBuddy 客户端界面未自动加载 ~/.workbuddy/mcp.json，");
  console.log("可在 WorkBuddy -> 连接器 -> 自定义连接器 中直接添加 Streamable HTTP 端点：");
  console.log(`   URL: ${SERVER_URL}/mcp`);
  console.log("   Headers:");
  console.log("     Authorization: Bearer rossy_tok_workbuddy_chen");
  console.log("     X-Rossy-Agent-Id: ag_chen_workbuddy\n");
}

function cmdRestore() {
  if (!existsSync(MANIFEST_PATH)) {
    console.log("[Restore] 未找到原始配置备份，当前无需还原。");
    return;
  }
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  for (const item of manifest.entries) {
    if (item.existed && item.backupFile) {
      const src = join(BACKUP_DIR, item.backupFile);
      mkdirSync(dirname(item.targetPath), { recursive: true });
      copyFileSync(src, item.targetPath);
      console.log(`↩ 已还原：${item.targetPath}`);
    } else {
      rmSync(item.targetPath, { force: true });
      console.log(`🗑 已移除测试新增文件：${item.targetPath}`);
    }
  }
  rmSync(BACKUP_DIR, { recursive: true, force: true });
  console.log("\n✅ 已 100% 恢复到测试前的原始配置！");
}

const sub = process.argv[2] || "status";
if (sub === "status") cmdStatus();
else if (sub === "apply") cmdApply();
else if (sub === "restore") cmdRestore();
else {
  console.error(`未知子命令：${sub}（支持 status / apply / restore）`);
  process.exit(1);
}
