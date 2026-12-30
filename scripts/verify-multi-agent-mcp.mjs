#!/usr/bin/env node
/**
 * Rossy 4-Identity Real Stdio MCP Verification Script
 *
 * Spawns 4 independent `packages/mcp-server/dist/rossy-mcp.mjs` Stdio processes
 * (the exact binary used by Codex, Antigravity, WorkBuddy, and custom agents)
 * against a live Rossy Sync Server and compares what each member's Agent sees:
 *   1. 后端小王 (Codex)       -> admin, owns n_api + private draft
 *   2. 前端小李 (Antigravity) -> member, owns n_ui + shared sub-node
 *   3. 产品小陈 (WorkBuddy)   -> admin, owns n_prd (general L3)
 *   4. 调研小林 (LangGraph)   -> member, read/triage/write_progress only (no write_collab)
 *
 * Usage:
 *   node scripts/verify-multi-agent-mcp.mjs [--server http://127.0.0.1:4310]
 */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const MCP_CLI = resolve(ROOT, "packages/mcp-server/dist/rossy-mcp.mjs");

const serverArgIdx = process.argv.indexOf("--server");
const SERVER_URL =
  (serverArgIdx >= 0 && process.argv[serverArgIdx + 1]
    ? process.argv[serverArgIdx + 1]
    : process.env.ROSSY_SERVER_URL || "http://127.0.0.1:4310"
  ).replace(/\/$/, "");

const PERSONAS = [
  {
    label: "后端小王 · Codex",
    memberId: "m_bob",
    agentId: "ag_bob_codex",
    token: "rossy_tok_codex_bob",
    expectPrivateDrafts: true,
    expectWriteCollabBlocked: false,
  },
  {
    label: "前端小李 · Antigravity",
    memberId: "m_alice",
    agentId: "ag_alice_antigravity",
    token: "rossy_tok_antigravity_alice",
    expectPrivateDrafts: false,
    expectWriteCollabBlocked: false,
  },
  {
    label: "产品小陈 · WorkBuddy",
    memberId: "m_chen",
    agentId: "ag_chen_workbuddy",
    token: "rossy_tok_workbuddy_chen",
    expectPrivateDrafts: false,
    expectWriteCollabBlocked: false,
  },
  {
    label: "调研小林 · LangGraph(受限只读+分诊)",
    memberId: "m_lin",
    agentId: "ag_lin_langgraph",
    token: "rossy_tok_langgraph_lin",
    expectPrivateDrafts: false,
    expectWriteCollabBlocked: true,
  },
];

function createStdioMcpClient(persona) {
  const child = spawn(process.execPath, [MCP_CLI], {
    env: {
      ...process.env,
      ROSSY_SERVER_URL: SERVER_URL,
      ROSSY_AGENT_ID: persona.agentId,
      ROSSY_AGENT_TOKEN: persona.token,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const rl = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  let stderrBuf = "";
  child.stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString();
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const msg = JSON.parse(trimmed);
    const handler = pending.get(msg.id);
    if (handler) {
      pending.delete(msg.id);
      handler.resolve(msg);
    }
  });

  function rpc(method, params = {}) {
    const id = nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`RPC timeout (${method}): ${stderrBuf}`));
      }, 8000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolvePromise(msg);
        },
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  async function callTool(name, args = {}) {
    const res = await rpc("tools/call", { name, arguments: args });
    if (res.error) {
      return { ok: false, error: res.error.message, raw: res };
    }
    const text = res.result?.content?.[0]?.text ?? "";
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    return {
      ok: !res.result?.isError,
      isError: Boolean(res.result?.isError),
      data: parsed,
    };
  }

  function close() {
    rl.close();
    child.kill();
  }

  return { rpc, callTool, close };
}

async function main() {
  console.log(`\n=== Rossy 多人 × 多 Agent（Stdio MCP）四身份实测 ===`);
  console.log(`目标服务器: ${SERVER_URL}`);
  console.log(`MCP 独立入口: ${MCP_CLI}\n`);

  const healthRes = await fetch(`${SERVER_URL}/health`).catch(() => null);
  if (!healthRes || !healthRes.ok) {
    console.error(`无法连接 ${SERVER_URL}/health，请先运行 ./start-rossy.command`);
    process.exit(1);
  }
  const health = await healthRes.json();
  console.log(
    `服务端状态: ok=${health.ok} version=${health.version} authMode=${health.authMode} initialized=${health.initialized}\n`,
  );

  let allPassed = true;
  const summaryRows = [];

  for (const persona of PERSONAS) {
    const client = createStdioMcpClient(persona);
    try {
      const init = await client.rpc("initialize", {
        protocolVersion: "2025-03-26",
        clientInfo: { name: persona.label, version: "1.0.0" },
        capabilities: {},
      });
      const toolsRes = await client.rpc("tools/list");
      const toolCount = toolsRes.result?.tools?.length ?? 0;

      // 1. Read project overview & node statuses
      const dagRes = await client.callTool("rossy_list_projects_and_nodes");
      const projectEntries = Array.isArray(dagRes.data) ? dagRes.data : [];
      // The private draft, sample requests and permission check all belong to the seeded project.
      const projectId = "proj_rossy_q1";
      const demo = projectEntries.find(entry => entry?.project?.id === projectId);
      if (!demo) throw new Error("没有找到可访问的 Q1 演示项目，无法验证四个演示身份。");
      const nodes = demo.nodes ?? [];
      const blockedNodes = nodes.filter(
        (n) => n.derivedState?.status === "blocked" || n.status === "blocked",
      );

      // 2. Read member-specific inbox (requests, triaging items, private drafts)
      const inboxRes = await client.callTool("rossy_get_my_inbox", {
        projectId,
        includeUnassigned: true,
      });
      const inbox = inboxRes.data ?? {};
      const allOpen = Array.isArray(inbox.openRequests) ? inbox.openRequests : [];
      const myRequests = allOpen.filter((r) =>
        (r.request?.targetMemberIds ?? []).includes(persona.memberId),
      );
      const triaging = allOpen.filter((r) => (r.request?.targetMemberIds ?? []).length === 0);
      const privateDrafts = Array.isArray(inbox.pendingOwnerDrafts)
        ? inbox.pendingOwnerDrafts
        : [];
      const elicitations = Array.isArray(inbox.openElicitations) ? inbox.openElicitations : [];

      // 3. Check file conflicts (against teammate worktrees touching types.ts)
      const conflictRes = await client.callTool("rossy_check_file_conflicts", {
        projectId,
        repoName: "rossy-core",
        changedFiles: ["packages/protocol/src/types.ts"],
      });
      const conflicts = Array.isArray(conflictRes.data) ? conflictRes.data : [];

      // 4. Read incremental feed
      const feedRes = await client.callTool("rossy_read_feed", {
        projectId,
        detailLevel: "L1_node_summary",
      });
      const feedItems =
        feedRes.data?.items ??
        feedRes.data?.events ??
        feedRes.data?.threads ??
        feedRes.data?.nodes ??
        [];

      // 5. Privacy check: only Bob may see Bob's owner-private draft
      const privacyOk = persona.expectPrivateDrafts
        ? privateDrafts.length >= 1
        : privateDrafts.length === 0;
      if (!privacyOk) allPassed = false;

      // 6. Scope guard check for restricted agent (Lin has no write_collab)
      let scopeCheck = "未测试写拒绝";
      if (persona.expectWriteCollabBlocked) {
        const deniedRes = await client.callTool("rossy_submit_reply", {
          nodeId: "n_research",
          body: "scope guard verification probe",
          confidence: 0.9,
          baseThreadVersion: 0,
        });
        const blocked = deniedRes.isError || !deniedRes.ok;
        scopeCheck = blocked ? "已拦截 403 (PASS)" : "未拦截 (FAIL)";
        if (!blocked) allPassed = false;
      } else {
        scopeCheck = "具备协作权限";
      }

      summaryRows.push({
        身份: persona.label,
        协议: init.result?.protocolVersion ?? "ERR",
        工具数: toolCount,
        可见节点: nodes.length,
        阻塞项: blockedNodes.length,
        定向Request: myRequests.length,
        待研判Request: triaging.length,
        澄清卡: elicitations.length,
        私密草稿: `${privateDrafts.length} (${privacyOk ? "隔离PASS" : "隔离FAIL"})`,
        热点冲突: conflicts.length,
        动态条数: Array.isArray(feedItems) ? feedItems.length : 0,
        权限校验: scopeCheck,
      });

      console.log(`▶ ${persona.label} (${persona.agentId})`);
      console.log(
        `  - 项目进展: 读到 ${nodes.length} 个节点（阻塞 ${blockedNodes.length}），命中 types.ts 冲突 ${conflicts.length} 处`,
      );
      console.log(
        `  - 个人收件箱: 定向 Request=${myRequests.length} | 未指定待研判=${triaging.length} | 澄清卡=${elicitations.length} | 本人私密草稿=${privateDrafts.length}`,
      );
      if (myRequests.length > 0) {
        const preview = myRequests
          .slice(0, 2)
          .map((r) => `“${String(r.body ?? r.title ?? r.id).slice(0, 36)}”`)
          .join("、");
        console.log(`  - 命中 Request 样例: ${preview}`);
      }
      if (privateDrafts.length > 0) {
        const d = privateDrafts[0];
        const previewText = String(
          d.proposedReplyBody ?? d.proposedRequestBody ?? d.draftBody ?? d.body ?? d.id ?? "",
        ).slice(0, 46);
        console.log(`  - 仅本人可见草稿: “${previewText}…”`);
      }
      console.log(`  - 隐私与权限校验: 私密草稿隔离=${privacyOk ? "PASS" : "FAIL"} | ${scopeCheck}\n`);
    } finally {
      client.close();
    }
  }

  console.table(summaryRows);
  if (!allPassed) {
    console.error("\n❌ 存在隔离或权限校验失败，请检查上面输出！");
    process.exit(1);
  }
  console.log("\n✅ 全部 4 个成员身份的真实 Stdio MCP 读取、收件箱过滤、私密草稿隔离与权限校验均已通过！");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
