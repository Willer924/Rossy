import assert from "node:assert/strict";
import test from "node:test";
import { handleJsonRpcRequest } from "../src/index.ts";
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
