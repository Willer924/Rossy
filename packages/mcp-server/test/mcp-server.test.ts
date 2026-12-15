import assert from "node:assert/strict";
import test from "node:test";
import { handleJsonRpcRequest } from "../src/index.ts";
import {
  ROSSY_MCP_PROMPTS,
  ROSSY_MCP_RESOURCES,
  ROSSY_MCP_RESOURCE_TEMPLATES,
  ROSSY_MCP_TOOLS,
} from "../src/tools.ts";

test("MCP v0.2 server exposes 13 annotated tools, 3 resources + 1 template, and 3 native prompts", async () => {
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
  assert.equal(toolsResult.tools.length, 13);
  assert.equal(
    toolsResult.tools.find((t) => t.name === "rossy_search_workspace")?.annotations?.readOnlyHint,
    true,
  );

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
  assert.equal(promptsResult.prompts.length, 3);

  const promptGetRes = await handleJsonRpcRequest({
    jsonrpc: "2.0",
    id: 6,
    method: "prompts/get",
    params: { name: "rossy_complete_and_handoff", arguments: { nodeId: "n_api" } },
  });
  const promptBuilt = promptGetRes?.result as { messages: Array<{ content: { text: string } }> };
  assert.ok(promptBuilt.messages[0]?.content.text.includes("rossy://nodes/n_api/context"));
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
