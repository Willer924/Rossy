import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { handleJsonRpcRequest, ROSSY_PLUGIN_VERSION } from "../src/index.ts";
import { buildInjectedContext, formatHookOutput, normalizeHookClient } from "../src/hook.ts";
import {
  ROSSY_MCP_PROMPTS,
  ROSSY_MCP_RESOURCES,
  ROSSY_MCP_RESOURCE_TEMPLATES,
  ROSSY_MCP_TOOLS,
} from "../src/tools.ts";

test("MCP server exposes 27 annotated tools, 3 resources + 1 template, and 4 native prompts", async () => {
  const initRes = await handleJsonRpcRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {},
  });
  assert.ok(initRes?.result);

  const toolsRes = await handleJsonRpcRequest({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  });
  const toolsResult = toolsRes?.result as { tools: typeof ROSSY_MCP_TOOLS };
  assert.equal(toolsResult.tools.length, 27);
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_publish_acceptance_brief"));
  assert.equal(
    toolsResult.tools.find((t) => t.name === "rossy_search_workspace")?.annotations?.readOnlyHint,
    true,
  );
  assert.equal(
    toolsResult.tools.find((t) => t.name === "rossy_get_graph_context")?.annotations?.readOnlyHint,
    true,
  );
  assert.equal(
    toolsResult.tools.find((t) => t.name === "rossy_read_artifact")?.annotations?.readOnlyHint,
    true,
  );
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_publish_artifact"));
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_propose_graph_changes"));
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_reserve_files"));
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_list_project_lore"));
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_update_agent_session"));
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_ack_steering"));
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_list_coordination_tickets"));
  assert.ok(toolsResult.tools.find((t) => t.name === "rossy_submit_coordination_assessment"));

  const resourcesRes = await handleJsonRpcRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "resources/list",
  });
  const resourcesResult = resourcesRes?.result as { resources: typeof ROSSY_MCP_RESOURCES };
  assert.equal(resourcesResult.resources.length, 3);

  const templatesRes = await handleJsonRpcRequest({
    jsonrpc: "2.0",
    id: 4,
    method: "resources/templates/list",
  });
  const templatesResult = templatesRes?.result as {
    resourceTemplates: typeof ROSSY_MCP_RESOURCE_TEMPLATES;
  };
  assert.equal(templatesResult.resourceTemplates.length, 1);
  assert.equal(templatesResult.resourceTemplates[0]?.uriTemplate, "rossy://nodes/{nodeId}/context");

  const promptsRes = await handleJsonRpcRequest({
    jsonrpc: "2.0",
    id: 5,
    method: "prompts/list",
  });
  const promptsResult = promptsRes?.result as { prompts: typeof ROSSY_MCP_PROMPTS };
  assert.equal(promptsResult.prompts.length, 4);

  const promptGetRes = await handleJsonRpcRequest({
    jsonrpc: "2.0",
    id: 6,
    method: "prompts/get",
    params: { name: "rossy_complete_and_handoff", arguments: { nodeId: "n_api" } },
  });
  const promptBuilt = promptGetRes?.result as { messages: Array<{ content: { text: string } }> };
  assert.ok(promptBuilt.messages[0]?.content.text.includes("rossy://nodes/n_api/context"));

  const planPromptRes = await handleJsonRpcRequest({
    jsonrpc: "2.0",
    id: 7,
    method: "prompts/get",
    params: { name: "rossy_plan_from_document", arguments: { projectId: "proj_1", documentHint: "支付 PRD" } },
  });
  const planBuilt = planPromptRes?.result as { messages: Array<{ content: { text: string } }> };
  assert.ok(planBuilt.messages[0]?.content.text.includes("rossy_propose_graph_changes"));
});

test("MCP server dispatches known tools & resources/read in mock mode and rejects unknown tools", async () => {
  const voteRes = await handleJsonRpcRequest(
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "rossy_vote_ownership",
        arguments: {
          requestId: "req_1",
          verdict: "mine",
          confidence: 0.9,
          reason: "Matches backend auth scope",
        },
      },
    },
    { mockMode: true },
  );
  assert.ok(voteRes?.result);
  assert.equal(voteRes?.error, undefined);

  const readRes = await handleJsonRpcRequest(
    {
      jsonrpc: "2.0",
      id: 7,
      method: "resources/read",
      params: { uri: "rossy://nodes/n_api/context" },
    },
    { mockMode: true },
  );
  assert.ok(readRes?.result);
  assert.equal(readRes?.error, undefined);

  const badRes = await handleJsonRpcRequest(
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "nonexistent_tool",
        arguments: {},
      },
    },
    { mockMode: true },
  );
  assert.equal(badRes?.error?.code, -32602);
});

test("Rossy universal Hook runner formats Antigravity, Codex, WorkBuddy, and Claude outputs strictly", () => {
  assert.equal(normalizeHookClient("agy"), "antigravity");
  assert.equal(normalizeHookClient("WorkBuddy"), "workbuddy");
  assert.equal(normalizeHookClient("claude_code"), "claude");
  assert.equal(normalizeHookClient("codex"), "codex");

  const built = buildInjectedContext(
    {
      approvedItems: [
        {
          dispatchId: "dsp_1",
          projectId: "p_1",
          targetKind: "artifact",
          nodeId: "n_down",
          nodeTitle: "联调登录接口",
          sourceNodeId: "n_up",
          sourceNodeTitle: "错误码规范",
          senderName: "产品小刘",
          title: "登录错误码.md",
          summary: "定义了 4001/4002",
          artifactId: "art_1",
          artifactVersion: 2,
          readable: true,
          totalChars: 24,
          hasMore: false,
          content: "# 错误码\n4001: 密码错误",
        },
      ],
      awaitingConsentItems: [
        {
          dispatchId: "dsp_2",
          projectId: "p_1",
          targetKind: "artifact",
          nodeId: "n_down",
          nodeTitle: "联调登录接口",
          sourceNodeId: "n_up",
          sourceNodeTitle: "隐私条款",
          senderName: "产品小刘",
          title: "隐私文案.md",
          summary: "新增欧盟 GDPR 说明",
          artifactId: "art_2",
          artifactVersion: 1,
        },
      ],
      coordinationTickets: [
        {
          ticketId: "ctkt_hook_1",
          projectId: "p_1",
          scenario: "handoff_drift",
          triggerSummary: "上游接口规范升级至 v2",
          involvedNodeIds: ["n_up", "n_down"],
          deadlineAt: new Date(Date.now() + 60_000).toISOString(),
          chainDossierText: "[任务链路简报 · 共 2 个关联节点]\n- [焦点] n_up",
        },
      ],
    },
    new Set(),
  );

  assert.deepEqual(built.consumedIds, ["dsp_1"]);
  assert.deepEqual(built.newlyRemindedIds, ["dsp_2", "ticket:ctkt_hook_1:r1"]);
  assert.match(built.text, /4001: 密码错误/);
  assert.match(built.text, /隐私文案\.md/);
  assert.match(built.text, /ctkt_hook_1/);
  assert.match(built.text, /rossy_submit_coordination_assessment/);

  // Debounce: reminded awaiting_consent item is NOT re-emitted in same conversation
  const builtSecond = buildInjectedContext(
    {
      approvedItems: [],
      awaitingConsentItems: [
        {
          dispatchId: "dsp_2",
          projectId: "p_1",
          targetKind: "artifact",
          nodeId: "n_down",
          nodeTitle: "联调登录接口",
          sourceNodeId: "n_up",
          sourceNodeTitle: "隐私条款",
          senderName: "产品小刘",
          title: "隐私文案.md",
          summary: "新增欧盟 GDPR 说明",
          artifactId: "art_2",
          artifactVersion: 1,
        },
      ],
    },
    new Set(["dsp_2"]),
  );
  assert.equal(builtSecond.text, "");

  // Antigravity PreInvocation format
  const agyOut = formatHookOutput("antigravity", "PreInvocation", built.text) as {
    injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    terminationBehavior?: string;
  };
  assert.equal(agyOut.terminationBehavior, "");
  assert.equal(agyOut.injectSteps?.[0]?.systemMessage?.systemMessage, built.text);

  // Codex UserPromptSubmit format
  const codexOut = formatHookOutput("codex", "UserPromptSubmit", built.text) as {
    hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
  };
  assert.equal(codexOut.hookSpecificOutput?.hookEventName, "UserPromptSubmit");
  assert.equal(codexOut.hookSpecificOutput?.additionalContext, built.text);

  // WorkBuddy SessionStart format
  const wbOut = formatHookOutput("workbuddy", "SessionStart", built.text) as {
    hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
  };
  assert.equal(wbOut.hookSpecificOutput?.hookEventName, "SessionStart");
  assert.equal(wbOut.hookSpecificOutput?.additionalContext, built.text);
});

test("install-rossy-plugin.mjs writes global ~/.claude.json, merges existing ~/.workbuddy/mcp.json, and replaces manual codex [mcp_servers.rossy]", async () => {
  const { execFileSync } = await import("node:child_process");
  const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const root = mkdtempSync(join(tmpdir(), "rossy-installer-test-"));
  const installerPath = new URL("../../plugins/install-rossy-plugin.mjs", import.meta.url).pathname;

  try {
    const runInstall = (homeDir: string, client: string, token: string) =>
      execFileSync(
        process.execPath,
        [
          installerPath,
          "--client", client,
          "--server", "http://127.0.0.1:1",
          "--agent-id", `ag_${client}_test`,
          "--token", token,
        ],
        {
          env: { ...process.env, HOME: homeDir, USERPROFILE: homeDir },
          encoding: "utf8",
        },
      );

    // 1. Claude Code must write global ~/.claude.json as well as plugin .mcp.json
    const claudeHome = join(root, "claude");
    mkdirSync(claudeHome, { recursive: true });
    runInstall(claudeHome, "claude", "rossy_tok_claude_v6");
    assert.equal(existsSync(join(claudeHome, ".claude.json")), true);
    const claudeGlobal = JSON.parse(readFileSync(join(claudeHome, ".claude.json"), "utf8")) as {
      mcpServers?: { rossy?: { env?: { ROSSY_AGENT_TOKEN?: string } } };
    };
    assert.equal(claudeGlobal.mcpServers?.rossy?.env?.ROSSY_AGENT_TOKEN, "rossy_tok_claude_v6");

    // 2. WorkBuddy must merge into pre-existing ~/.workbuddy/mcp.json without wiping other servers
    const wbHome = join(root, "workbuddy");
    mkdirSync(join(wbHome, ".workbuddy"), { recursive: true });
    writeFileSync(
      join(wbHome, ".workbuddy", "mcp.json"),
      JSON.stringify({ mcpServers: { existing_gh: { command: "npx", args: ["gh-mcp"] } } }, null, 2),
      "utf8",
    );
    runInstall(wbHome, "workbuddy", "rossy_tok_wb_v6");
    const wbGlobal = JSON.parse(readFileSync(join(wbHome, ".workbuddy", "mcp.json"), "utf8")) as {
      mcpServers?: Record<string, { env?: { ROSSY_AGENT_TOKEN?: string } }>;
    };
    assert.ok(wbGlobal.mcpServers?.existing_gh, "Existing MCP servers must be preserved");
    assert.equal(wbGlobal.mcpServers?.rossy?.env?.ROSSY_AGENT_TOKEN, "rossy_tok_wb_v6");

    // 3. Codex must replace manual [mcp_servers.rossy] without Rossy Desktop markers
    const codexHome = join(root, "codex");
    mkdirSync(join(codexHome, ".codex"), { recursive: true });
    writeFileSync(
      join(codexHome, ".codex", "config.toml"),
      [
        'model = "gpt-5"',
        "",
        "[mcp_servers.rossy]",
        'command = "node"',
        'args = ["/old/rossy-mcp.mjs"]',
        "",
        "[mcp_servers.rossy.env]",
        'ROSSY_SERVER_URL = "http://old.local"',
        'ROSSY_AGENT_TOKEN = "rossy_tok_OLD_STALE"',
        "",
        "[mcp_servers.other]",
        'command = "echo"',
        "",
      ].join("\n"),
      "utf8",
    );
    runInstall(codexHome, "codex", "rossy_tok_codex_FRESH");
    const tomlAfter = readFileSync(join(codexHome, ".codex", "config.toml"), "utf8");
    assert.equal(tomlAfter.includes("rossy_tok_OLD_STALE"), false);
    assert.equal(tomlAfter.includes("rossy_tok_codex_FRESH"), true);
    assert.equal(tomlAfter.includes("[mcp_servers.other]"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Installer preserves malformed shared JSON, failed backups and adjacent hook commands", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const installer = fileURLToPath(new URL("../../plugins/install-rossy-plugin.mjs", import.meta.url));
  const root = mkdtempSync(join(tmpdir(), "rossy-config-"));
  const run = (client: string, home: string) => spawnSync(process.execPath,
    [installer, "--client", client, "--server", "http://127.0.0.1:1", "--token", "test-only"],
    { env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home }, encoding: "utf8" });
  try {
    for (const [client, name, raw] of [
      ["codex", ".codex/hooks.json", '{"hooks":{"SessionStart":"keep"}}'],
      ["claude", ".claude.json", '{"secret":"redact-me",'],
      ["workbuddy", ".workbuddy/mcp.json", '{"mcpServers":{"other":{}}}'],
    ] as const) {
      const home = join(root, client);
      const path = join(home, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, raw);
      if (client === "workbuddy") mkdirSync(path + ".rossy.bak");
      const result = run(client, home);
      assert.equal(result.status, 1);
      assert.ok(!result.stderr.includes("redact-me"));
      assert.equal(readFileSync(path, "utf8"), raw);
    }
    const home = join(root, "mixed");
    const path = join(home, ".claude", "settings.json");
    mkdirSync(dirname(path), { recursive: true });
    const raw = JSON.stringify({ hooks: { SessionStart: [{ matcher: "js", hooks: [
      { command: "echo keep" }, { command: "node /old/rossy-hook.mjs" },
    ] }] } });
    writeFileSync(path, raw);
    assert.equal(run("claude", home).status, 0);
    assert.equal(readFileSync(path + ".rossy.bak", "utf8"), raw);
    const steps = JSON.parse(readFileSync(path, "utf8")).hooks.SessionStart;
    assert.deepEqual(steps[0], { matcher: "js", hooks: [{ command: "echo keep" }] });
    assert.equal(steps.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("MCP initialize heartbeat calls GET /api/v1/mcp/heartbeat and never touches /agent-dispatches/pending", async () => {
  const seenRequests: Array<{
    method: string;
    url: string;
    auth: string | undefined;
    agentId: string | undefined;
    pluginVersion: string | undefined;
  }> = [];

  let heartbeatStatus = 200;
  let resolveHeartbeat!: () => void;
  let heartbeatReceived = new Promise<void>((resolve) => {
    resolveHeartbeat = resolve;
  });

  const server = createServer((req, res) => {
    seenRequests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      auth: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
      agentId:
        typeof req.headers["x-rossy-agent-id"] === "string"
          ? req.headers["x-rossy-agent-id"]
          : undefined,
      pluginVersion:
        typeof req.headers["x-rossy-plugin-version"] === "string"
          ? req.headers["x-rossy-plugin-version"]
          : undefined,
    });
    if (req.url === "/api/v1/mcp/heartbeat") {
      resolveHeartbeat();
      res.writeHead(heartbeatStatus, { "content-type": "application/json" });
      res.end(
        heartbeatStatus === 200
          ? JSON.stringify({ ok: true, agentId: "ag_hb_test", serverVersion: ROSSY_PLUGIN_VERSION })
          : JSON.stringify({ error: "Not Found" }),
      );
      return;
    }
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `Unexpected probe: ${req.url}` }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const serverUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Standard 200 heartbeat
    const initRes = await handleJsonRpcRequest(
      { jsonrpc: "2.0", id: 101, method: "initialize", params: {} },
      {
        serverUrl,
        apiToken: "rossy_tok_heartbeat",
        agentId: "ag_hb_test",
        mockMode: false,
      },
    );
    const serverInfo = (initRes?.result as { serverInfo?: { version?: string } } | undefined)
      ?.serverInfo;
    assert.equal(serverInfo?.version, ROSSY_PLUGIN_VERSION);

    await Promise.race([
      heartbeatReceived,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Timed out waiting for /api/v1/mcp/heartbeat")), 2000),
      ),
    ]);
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(seenRequests.length, 1);
    assert.equal(seenRequests[0]?.method, "GET");
    assert.equal(seenRequests[0]?.url, "/api/v1/mcp/heartbeat");
    assert.equal(seenRequests[0]?.auth, "Bearer rossy_tok_heartbeat");
    assert.equal(seenRequests[0]?.agentId, "ag_hb_test");
    assert.equal(seenRequests[0]?.pluginVersion, ROSSY_PLUGIN_VERSION);
    assert.equal(
      seenRequests.some((r) => r.url.includes("/agent-dispatches/pending")),
      false,
    );

    // 2. Legacy 404 on /heartbeat must NEVER fall back to /agent-dispatches/pending
    seenRequests.length = 0;
    heartbeatStatus = 404;
    heartbeatReceived = new Promise<void>((resolve) => {
      resolveHeartbeat = resolve;
    });

    const initLegacyRes = await handleJsonRpcRequest(
      { jsonrpc: "2.0", id: 102, method: "initialize", params: {} },
      {
        serverUrl,
        apiToken: "rossy_tok_heartbeat",
        agentId: "ag_hb_test",
        mockMode: false,
      },
    );
    assert.ok(initLegacyRes?.result);

    await Promise.race([
      heartbeatReceived,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Timed out waiting for legacy /heartbeat probe")), 2000),
      ),
    ]);
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(seenRequests.length, 1);
    assert.equal(seenRequests[0]?.url, "/api/v1/mcp/heartbeat");
    assert.equal(
      seenRequests.some((r) => r.url.includes("/agent-dispatches/pending")),
      false,
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("install-rossy-plugin.mjs connectivity probe hits /api/v1/mcp/heartbeat (or /health on 404) and never /agent-dispatches/pending", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);
  const { mkdirSync, mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const seenUrls: string[] = [];
  let heartbeatStatus = 200;

  const server = createServer((req, res) => {
    const url = req.url ?? "";
    seenUrls.push(`${req.method ?? ""} ${url}`);
    if (url === "/api/v1/mcp/heartbeat") {
      res.writeHead(heartbeatStatus, { "content-type": "application/json" });
      res.end(
        heartbeatStatus === 200
          ? JSON.stringify({ ok: true, agentId: "ag_install_hb", serverVersion: ROSSY_PLUGIN_VERSION })
          : JSON.stringify({ error: "Not Found" }),
      );
      return;
    }
    if (url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, service: "rossy-sync-server" }));
      return;
    }
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `Unexpected URL: ${url}` }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const serverUrl = `http://127.0.0.1:${port}`;
  const root = mkdtempSync(join(tmpdir(), "rossy-installer-hb-test-"));
  const installerPath = new URL("../../plugins/install-rossy-plugin.mjs", import.meta.url).pathname;

  try {
    const home1 = join(root, "h1");
    mkdirSync(home1, { recursive: true });
    await execFileAsync(
      process.execPath,
      [
        installerPath,
        "--client", "claude",
        "--server", serverUrl,
        "--agent-id", "ag_install_hb",
        "--token", "rossy_tok_install_hb",
      ],
      { env: { ...process.env, HOME: home1, USERPROFILE: home1 }, encoding: "utf8" },
    );
    assert.deepEqual(seenUrls, ["GET /api/v1/mcp/heartbeat"]);

    // Legacy 404 server falls back to /health and never calls /agent-dispatches/pending
    seenUrls.length = 0;
    heartbeatStatus = 404;
    const home2 = join(root, "h2");
    mkdirSync(home2, { recursive: true });
    await execFileAsync(
      process.execPath,
      [
        installerPath,
        "--client", "claude",
        "--server", serverUrl,
        "--agent-id", "ag_install_hb",
        "--token", "rossy_tok_install_hb",
      ],
      { env: { ...process.env, HOME: home2, USERPROFILE: home2 }, encoding: "utf8" },
    );
    assert.deepEqual(seenUrls, ["GET /api/v1/mcp/heartbeat", "GET /health"]);
    assert.equal(
      seenUrls.some((u) => u.includes("/agent-dispatches/pending")),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("install-rossy-plugin.mjs supports Antigravity tokenless upgrade (plugin mcp_config & hook auth fallback) and guards agentId mismatch", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);
  const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const heartbeatAuths: Array<{ auth: string | undefined; agentId: string | undefined }> = [];
  const server = createServer((req, res) => {
    if (req.url === "/api/v1/mcp/heartbeat") {
      heartbeatAuths.push({
        auth: typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
        agentId:
          typeof req.headers["x-rossy-agent-id"] === "string"
            ? req.headers["x-rossy-agent-id"]
            : undefined,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, agentId: req.headers["x-rossy-agent-id"] ?? "", serverVersion: ROSSY_PLUGIN_VERSION }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not Found" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const serverUrl = `http://127.0.0.1:${port}`;
  const root = mkdtempSync(join(tmpdir(), "rossy-agy-upgrade-test-"));
  const installerPath = new URL("../../plugins/install-rossy-plugin.mjs", import.meta.url).pathname;

  try {
    // 1. Fresh Web-style Antigravity install (writes plugin mcp_config.json + ~/.rossy/hooks/antigravity.json)
    const agyHome = join(root, "agy-web");
    mkdirSync(agyHome, { recursive: true });
    await execFileAsync(
      process.execPath,
      [
        installerPath,
        "--client", "antigravity",
        "--server", serverUrl,
        "--agent-id", "ag_agy_primary",
        "--token", "rossy_tok_agy_KEEP",
      ],
      { env: { ...process.env, HOME: agyHome, USERPROFILE: agyHome }, encoding: "utf8" },
    );

    // 2. Tokenless upgrade (omitting --token, just like Web UI safe upgrade command)
    heartbeatAuths.length = 0;
    await execFileAsync(
      process.execPath,
      [
        installerPath,
        "--client", "antigravity",
        "--server", serverUrl,
        "--agent-id", "ag_agy_primary",
      ],
      { env: { ...process.env, HOME: agyHome, USERPROFILE: agyHome }, encoding: "utf8" },
    );
    const pluginMcp = JSON.parse(
      readFileSync(join(agyHome, ".gemini", "config", "plugins", "rossy", "mcp_config.json"), "utf8"),
    ) as { mcpServers?: { rossy?: { env?: { ROSSY_AGENT_ID?: string; ROSSY_AGENT_TOKEN?: string } } } };
    assert.equal(pluginMcp.mcpServers?.rossy?.env?.ROSSY_AGENT_ID, "ag_agy_primary");
    assert.equal(pluginMcp.mcpServers?.rossy?.env?.ROSSY_AGENT_TOKEN, "rossy_tok_agy_KEEP");
    assert.deepEqual(heartbeatAuths, [
      { auth: "Bearer rossy_tok_agy_KEEP", agentId: "ag_agy_primary" },
    ]);

    // 3. Tokenless upgrade with a DIFFERENT --agent-id must fail cleanly and NOT overwrite local creds
    let mismatchErr: { code?: number; stderr?: string } | null = null;
    try {
      await execFileAsync(
        process.execPath,
        [
          installerPath,
          "--client", "antigravity",
          "--server", serverUrl,
          "--agent-id", "ag_agy_second",
        ],
        { env: { ...process.env, HOME: agyHome, USERPROFILE: agyHome }, encoding: "utf8" },
      );
    } catch (err) {
      mismatchErr = err as { code?: number; stderr?: string };
    }
    assert.ok(mismatchErr, "Expected mismatched --agent-id without --token to fail");
    assert.equal(mismatchErr.code, 1);
    assert.match(mismatchErr.stderr ?? "", /ag_agy_primary/);
    assert.match(mismatchErr.stderr ?? "", /ag_agy_second/);
    const pluginMcpAfterMismatch = JSON.parse(
      readFileSync(join(agyHome, ".gemini", "config", "plugins", "rossy", "mcp_config.json"), "utf8"),
    ) as { mcpServers?: { rossy?: { env?: { ROSSY_AGENT_ID?: string; ROSSY_AGENT_TOKEN?: string } } } };
    assert.equal(pluginMcpAfterMismatch.mcpServers?.rossy?.env?.ROSSY_AGENT_ID, "ag_agy_primary");
    assert.equal(pluginMcpAfterMismatch.mcpServers?.rossy?.env?.ROSSY_AGENT_TOKEN, "rossy_tok_agy_KEEP");

    // 4. Fallback to ~/.rossy/hooks/antigravity.json when mcp_config.json does not exist yet
    const hookOnlyHome = join(root, "agy-hook-only");
    mkdirSync(join(hookOnlyHome, ".rossy", "hooks"), { recursive: true });
    writeFileSync(
      join(hookOnlyHome, ".rossy", "hooks", "antigravity.json"),
      JSON.stringify({
        serverUrl,
        agentId: "ag_agy_hook_only",
        agentToken: "rossy_tok_hook_fallback",
      }),
      "utf8",
    );
    heartbeatAuths.length = 0;
    await execFileAsync(
      process.execPath,
      [
        installerPath,
        "--client", "antigravity",
        "--server", serverUrl,
        "--agent-id", "ag_agy_hook_only",
      ],
      { env: { ...process.env, HOME: hookOnlyHome, USERPROFILE: hookOnlyHome }, encoding: "utf8" },
    );
    assert.deepEqual(heartbeatAuths, [
      { auth: "Bearer rossy_tok_hook_fallback", agentId: "ag_agy_hook_only" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("R1: install-rossy-plugin.mjs preserves commented/quoted Codex TOML sections, writes versioned backups, and aborts on invalid TOML", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const execFileAsync = promisify(execFile);
  const { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");

  const root = mkdtempSync(join(tmpdir(), "rossy-r1-codex-toml-"));
  const installerPath = new URL("../../plugins/install-rossy-plugin.mjs", import.meta.url).pathname;

  try {
    // 1. Sibling table with trailing `#` comment + Rossy table with trailing `#` comment + quoted `#` key
    const home1 = join(root, "commented");
    mkdirSync(join(home1, ".codex"), { recursive: true });
    const cfg1 = join(home1, ".codex", "config.toml");
    writeFileSync(
      cfg1,
      [
        'model = "gpt-5.4"',
        "",
        "[mcp_servers.rossy] # 旧配置",
        'command = "node"',
        'args = ["/old/rossy-mcp.mjs"]',
        "",
        "[mcp_servers.rossy.env] # 旧环境变量",
        'ROSSY_SERVER_URL = "http://127.0.0.1:1"',
        'ROSSY_AGENT_ID = "ag_codex_r1"',
        'ROSSY_AGENT_TOKEN = "rossy_tok_r1_keep"',
        "",
        "[mcp_servers.calendar] # 保留日历",
        'command = "npx"',
        'args = ["-y", "calendar-mcp"]',
        "",
        '[mcp_servers."my#tool"] # 带引号井号',
        'command = "echo"',
        'args = ["hello # world"]',
        "",
      ].join("\n"),
      "utf8",
    );

    await execFileAsync(
      process.execPath,
      [installerPath, "--client", "codex", "--upgrade"],
      { env: { ...process.env, HOME: home1, USERPROFILE: home1 }, encoding: "utf8" },
    );
    const after1 = readFileSync(cfg1, "utf8");
    assert.ok(after1.includes("[mcp_servers.calendar] # 保留日历"), "Sibling commented table must survive");
    assert.ok(after1.includes('args = ["-y", "calendar-mcp"]'), "Sibling table keys must survive");
    assert.ok(after1.includes('[mcp_servers."my#tool"] # 带引号井号'), "Quoted `#` table must survive");
    assert.ok(after1.includes('args = ["hello # world"]'), "Quoted `#` value must survive");
    assert.equal((after1.match(/^\[mcp_servers\.rossy\]/gm) ?? []).length, 1, "No duplicate [mcp_servers.rossy]");
    assert.equal((after1.match(/^\[mcp_servers\.rossy\.env\]/gm) ?? []).length, 1, "No duplicate [mcp_servers.rossy.env]");
    assert.ok(after1.includes('ROSSY_AGENT_TOKEN = "rossy_tok_r1_keep"'));

    // 2. Repeated idempotent upgrade keeps all non-Rossy entries & creates timestamped backups
    await new Promise((r) => setTimeout(r, 15));
    await execFileAsync(
      process.execPath,
      [installerPath, "--client", "codex", "--upgrade"],
      { env: { ...process.env, HOME: home1, USERPROFILE: home1 }, encoding: "utf8" },
    );
    const after2 = readFileSync(cfg1, "utf8");
    assert.equal((after2.match(/^\[mcp_servers\.rossy\]/gm) ?? []).length, 1);
    assert.ok(after2.includes("[mcp_servers.calendar] # 保留日历"));
    const backups = readdirSync(join(home1, ".codex")).filter((f) => f.startsWith("config.toml.rossy.bak."));
    assert.ok(backups.length >= 2, `Expected timestamped backups >= 2, got ${backups.length}`);

    // 3. Unparseable existing config.toml must fail with non-zero exit and NOT alter the file
    const homeBad = join(root, "corrupt");
    mkdirSync(join(homeBad, ".codex"), { recursive: true });
    const cfgBad = join(homeBad, ".codex", "config.toml");
    const brokenContent = '[mcp_servers.broken\ncommand = "unclosed\n';
    writeFileSync(cfgBad, brokenContent, "utf8");
    let failed = false;
    try {
      await execFileAsync(
        process.execPath,
        [
          installerPath,
          "--client", "codex",
          "--server", "http://127.0.0.1:1",
          "--agent-id", "ag_bad",
          "--token", "rossy_tok_bad",
        ],
        { env: { ...process.env, HOME: homeBad, USERPROFILE: homeBad }, encoding: "utf8" },
      );
    } catch (err) {
      failed = true;
      assert.notEqual((err as { code?: number }).code, 0);
    }
    assert.equal(failed, true, "Invalid TOML must abort upgrade");
    assert.equal(readFileSync(cfgBad, "utf8"), brokenContent, "Invalid config.toml must stay untouched");
    const { parse } = await import("smol-toml");
    for (const [i, header] of ['mcp_servers."rossy"', 'mcp_servers . rossy', '"mcp_servers"."rossy"'].entries()) {
      const home = join(root, "quoted-" + i);
      mkdirSync(join(home, ".codex"), { recursive: true });
      const path = join(home, ".codex", "config.toml");
      const source = [
        'note = """A header in a string:', "[mcp_servers.rossy]", '"""',
        "[mcp_servers.other.env]", 'ROSSY_AGENT_ID = "unrelated"',
        "[" + header + "] # legacy", "custom = true",
        "[" + header + ".env]", "ROSSY_SERVER_URL = 'http://127.0.0.1:1'",
        "ROSSY_AGENT_ID = 'local'", "ROSSY_AGENT_TOKEN = 'test-only'", "EXTRA = 'keep'",
        '[mcp_servers."other#calendar"] # keep', 'command = "calendar"', "",
      ].join("\n");
      const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home };
      writeFileSync(path, source);
      for (const flags of [["--client", "codex", "--upgrade"], ["--upgrade"]]) {
        await execFileAsync(process.execPath, [installerPath, ...flags], { env });
        const incoming = parse(readFileSync(path, "utf8"));
        const servers = incoming.mcp_servers as Record<string, { custom?: boolean; env?: Record<string, string> }>;
        assert.equal(servers.rossy?.env?.ROSSY_AGENT_ID, "local");
        assert.equal(servers.rossy?.env?.EXTRA, "keep");
        assert.equal(servers.rossy?.custom, true);
        assert.equal(incoming.note, parse(source).note);
        assert.deepEqual({ ...servers["other#calendar"] }, { command: "calendar" });
      }
      const invalid = 'model = "one"\nmodel = "duplicate"\n' + source;
      writeFileSync(path, invalid);
      await assert.rejects(execFileAsync(process.execPath, [installerPath, "--upgrade"], { env }));
      assert.equal(readFileSync(path, "utf8"), invalid);
    }

    // 4. Backup rotation keeps at most 5 versioned .rossy.bak.* snapshots + latest .rossy.bak
    const homeRot = join(root, "rotate");
    mkdirSync(join(homeRot, ".codex"), { recursive: true });
    const cfgRot = join(homeRot, ".codex", "config.toml");
    const keepUnrelated = join(homeRot, ".codex", "keep.txt");
    writeFileSync(keepUnrelated, "do not touch", "utf8");
    writeFileSync(
      cfgRot,
      [
        "[mcp_servers.rossy]",
        'command = "node"',
        'args = ["/old/rossy-mcp.mjs"]',
        "[mcp_servers.rossy.env]",
        'ROSSY_SERVER_URL = "http://127.0.0.1:1"',
        'ROSSY_AGENT_ID = "ag_rot"',
        'ROSSY_AGENT_TOKEN = "rossy_tok_rot"',
        "",
      ].join("\n"),
      "utf8",
    );
    const rotEnv = { PATH: process.env.PATH, HOME: homeRot, USERPROFILE: homeRot };
    for (let i = 0; i < 7; i += 1) {
      await execFileAsync(process.execPath, [installerPath, "--client", "codex", "--upgrade"], { env: rotEnv });
    }
    const rotBackups = readdirSync(join(homeRot, ".codex")).filter((f) =>
      f.startsWith("config.toml.rossy.bak."),
    );
    assert.equal(rotBackups.length, 5, `Expected rotated backups to cap at 5, got ${rotBackups.length}`);
    assert.ok(readdirSync(join(homeRot, ".codex")).includes("config.toml.rossy.bak"));
    assert.equal(readFileSync(keepUnrelated, "utf8"), "do not touch");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
