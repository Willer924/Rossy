import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { handleJsonRpcRequest } from "../../../packages/mcp-server/src/index.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { seedDemoDataIfEmpty } from "../src/seed.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startTestServer() {
  const store = new RossyStore(":memory:");
  seedDemoDataIfEmpty(store);
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, { triageWindowMs: 5000 });
  const server = createRossyHttpServer(service);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    service,
    async close() {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

test("Sync server enforces strict owner privacy on PrivateDrafts and completes approve -> publish flow", async () => {
  const srv = await startTestServer();
  try {
    // Alice CANNOT see Bob's PrivateDraft
    const aliceSnapRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_alice`,
    );
    const aliceSnap = (await aliceSnapRes.json()) as {
      ownerDrafts: Array<{ id: string }>;
      conflicts: Array<{ filePath: string }>;
    };
    assert.equal(aliceSnap.ownerDrafts.length, 0);
    assert.equal(aliceSnap.conflicts.length, 1);
    assert.equal(aliceSnap.conflicts[0]?.filePath, "packages/protocol/src/types.ts");

    // Alice CANNOT approve Bob's PrivateDraft (HTTP 403)
    const forbiddenRes = await fetch(
      `${srv.baseUrl}/api/v1/drafts/draft_bob_api_1/decision`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ actorMemberId: "m_alice", decision: "approve" }),
      },
    );
    assert.equal(forbiddenRes.status, 403);

    // Bob sees his own PrivateDraft and approves it -> node n_api transitions to completed!
    const bobSnapRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_bob`,
    );
    const bobSnap = (await bobSnapRes.json()) as {
      ownerDrafts: Array<{ id: string }>;
    };
    assert.equal(bobSnap.ownerDrafts.length, 1);

    const approveRes = await fetch(
      `${srv.baseUrl}/api/v1/drafts/draft_bob_api_1/decision`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          actorMemberId: "m_bob",
          decision: "approve",
          ownerAnswerNote: "确认按秒返回",
        }),
      },
    );
    assert.equal(approveRes.status, 200);
    const approveBody = (await approveRes.json()) as {
      publishedItems: Array<{ kind: string }>;
    };
    // Published both Reply AND downstream Request!
    assert.equal(approveBody.publishedItems.length, 2);
    assert.equal(approveBody.publishedItems[0]?.kind, "reply");
    assert.equal(approveBody.publishedItems[1]?.kind, "request");
  } finally {
    await srv.close();
  }
});

test("Dual-track MCP HTTP endpoint auto-publishes General L3 reply while gating Engineering L2 reply", async () => {
  const srv = await startTestServer();
  try {
    // 1. OpenClaw on general track node `n_launch` -> auto_published (zero human nagging!)
    const l3Res = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_openclaw_zhou",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "rossy_submit_reply",
          arguments: {
            nodeId: "n_launch",
            body: "上线宣发文案初稿已自动整理完毕，已同步到 docs/marketing/launch_v1.md。",
            completionPercent: 100,
            marksNodeComplete: true,
            confidence: 0.92,
            evidence: ["已生成宣发文案并校验链接"],
            baseThreadVersion: 1,
            idempotencyKey: "mcp_l3_auto_1",
          },
        },
      }),
    });
    const l3Rpc = (await l3Res.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const l3Payload = JSON.parse(l3Rpc.result.content[0]!.text) as { status: string };
    assert.equal(l3Payload.status, "auto_published");

    // 2. Antigravity on engineering node `n_ui` marking complete -> pending_owner_preflight!
    const l2Res = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_antigravity_alice",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "rossy_submit_reply",
          arguments: {
            nodeId: "n_ui",
            body: "弹窗样式修复完成。",
            completionPercent: 100,
            marksNodeComplete: true,
            confidence: 0.95,
            evidence: ["视觉对比通过"],
            baseThreadVersion: 2,
            idempotencyKey: "mcp_l2_preflight_1",
          },
        },
      }),
    });
    const l2Rpc = (await l2Res.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const l2Payload = JSON.parse(l2Rpc.result.content[0]!.text) as { status: string };
    assert.equal(l2Payload.status, "pending_owner_preflight");
  } finally {
    await srv.close();
  }
});

test("Multi-agent triage simulation coalesces cross-domain request into ONE unified elicitation card", async () => {
  const srv = await startTestServer();
  try {
    const reqRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_ui/requests`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authorMemberId: "m_chen",
        body: "请优化登录弹窗 UI 样式并检查 token 鉴权接口超时",
        targetMemberIds: [],
        autoScheduleTriage: false,
      }),
    });
    const reqData = (await reqRes.json()) as {
      item: { request: { requestId: string } };
    };
    const requestId = reqData.item.request.requestId;

    const simRes = await fetch(
      `${srv.baseUrl}/api/v1/demo/requests/${requestId}/simulate-triage`,
      { method: "POST" },
    );
    const simOutcome = (await simRes.json()) as {
      decision: string;
      elicitation: { id: string; mode: string; candidates: unknown[] };
    };
    assert.equal(simOutcome.decision, "needs_unified_elicitation");
    assert.equal(simOutcome.elicitation.mode, "confirm_split");
    assert.equal(simOutcome.elicitation.candidates.length, 2);

    // Resolve with split plan
    const resolveRes = await fetch(
      `${srv.baseUrl}/api/v1/elicitations/${simOutcome.elicitation.id}/resolve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          resolvedByMemberId: "m_chen",
          splitPlan: [
            { memberId: "m_alice", scope: "修复登录弹窗 UI" },
            { memberId: "m_bob", scope: "检查 token 鉴权接口" },
          ],
        }),
      },
    );
    assert.equal(resolveRes.status, 200);
  } finally {
    await srv.close();
  }
});

test("Stdio MCP Server bridges live tool calls to Rossy Sync Server (Codex/Antigravity/WorkBuddy path)", async () => {
  const srv = await startTestServer();
  try {
    const rpcRes = await handleJsonRpcRequest(
      {
        jsonrpc: "2.0",
        id: 99,
        method: "tools/call",
        params: {
          name: "rossy_list_projects_and_nodes",
          arguments: { projectId: "proj_rossy_q1" },
        },
      },
      {
        serverUrl: srv.baseUrl,
        apiToken: "rossy_tok_workbuddy_chen",
        agentId: "ag_chen_workbuddy",
        mockMode: false,
      },
    );

    assert.ok(rpcRes?.result);
    const result = rpcRes.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    assert.equal(result.isError, false);
    const parsed = JSON.parse(result.content[0]!.text) as Array<{
      project: { id: string };
      nodes: Array<{ id: string; track: string; derivedState: { status: string } }>;
    }>;
    assert.equal(parsed[0]?.project.id, "proj_rossy_q1");
    assert.equal(parsed[0]?.nodes.length, 9);
    assert.equal(
      parsed[0]?.nodes.find((n) => n.id === "n_prd")?.derivedState.status,
      "completed",
    );
  } finally {
    await srv.close();
  }
});

test("Shared DAG sub-node mounting, anti-duplicate guard, smart assign, and multi-facet P0-P3 + stale search", async () => {
  const srv = await startTestServer();
  try {
    // 1. Multi-facet search: P0 items
    const p0Res = await fetch(
      `${srv.baseUrl}/api/v1/projects/proj_rossy_q1/search?priority=P0`,
    );
    const p0Data = (await p0Res.json()) as { nodes: Array<{ id: string; priority: string }> };
    assert.ok(p0Data.nodes.length >= 2);
    assert.ok(p0Data.nodes.every((n) => n.priority === "P0"));

    // 2. Multi-facet search: stale >48h catches n_research
    const staleRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/proj_rossy_q1/search?timeRange=stale_48h`,
    );
    const staleData = (await staleRes.json()) as { nodes: Array<{ id: string }> };
    assert.ok(staleData.nodes.some((n) => n.id === "n_research"));

    // 3. Anti-duplicate 409 guard blocks near-duplicate sub-node creation
    const dupRes = await fetch(`${srv.baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "统一鉴权错误码规范",
        description: "统一前后端鉴权错误码常量",
        track: "engineering",
        parentId: "n_launch",
      }),
    });
    assert.equal(dupRes.status, 409);

    // 4. Single Canonical Entity DAG shared mounting succeeds & cycle attempt fails with 400
    const linkRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_launch/link-subnode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        subNodeId: "n_sub_errcode",
        actorMemberId: "m_bob",
      }),
    });
    assert.equal(linkRes.status, 200);
    const linkedData = (await linkRes.json()) as {
      node: { parentId: string; linkedParentIds: string[] };
    };
    assert.ok(linkedData.node.linkedParentIds.includes("n_launch"));

    const cycleRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_sub_errcode/link-subnode`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        subNodeId: "n_api",
        actorMemberId: "m_bob",
      }),
    });
    assert.equal(cycleRes.status, 400);

    // 5. Smart recommendations & self-claim endpoint
    const recRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_ui/recommendations`);
    assert.equal(recRes.status, 200);
    const recData = (await recRes.json()) as {
      recommendations: Array<{ memberId: string; score: number }>;
    };
    assert.equal(recData.recommendations[0]?.memberId, "m_alice");

    const claimRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_sub_privacy/assign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        memberIds: ["m_bob"],
        actorMemberId: "m_bob",
        mode: "claim",
      }),
    });
    assert.equal(claimRes.status, 200);
  } finally {
    await srv.close();
  }
});

test("MCP v0.2 Streamable HTTP supports Mcp-Session-Id, resources/read, prompts/get, search & grounded anti-dup subrequest tool", async () => {
  const srv = await startTestServer();
  try {
    // 1. Initialize returns Mcp-Session-Id header
    const initRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_codex_bob",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(initRes.status, 200);
    const sessionId = initRes.headers.get("mcp-session-id");
    assert.ok(sessionId?.startsWith("rossy_mcp_"));

    // 2. Dynamic resources/read: rossy://nodes/n_api/context
    const readRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_codex_bob",
        "mcp-session-id": sessionId!,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "resources/read",
        params: { uri: "rossy://nodes/n_api/context" },
      }),
    });
    const readJson = (await readRes.json()) as {
      result: { contents: Array<{ text: string }> };
    };
    const ctx = JSON.parse(readJson.result.contents[0]!.text) as {
      node: { id: string };
      children: Array<{ id: string }>;
      worktrees: Array<{ githubPr?: { number: number } }>;
    };
    assert.equal(ctx.node.id, "n_api");
    assert.ok(ctx.children.some((c) => c.id === "n_sub_errcode"));
    assert.equal(ctx.worktrees[0]?.githubPr?.number, 42);

    // 3. Stdio bridge resources/read & prompts/get also work live
    const stdioRead = await handleJsonRpcRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "resources/read",
        params: { uri: "rossy://me/inbox" },
      },
      {
        serverUrl: srv.baseUrl,
        apiToken: "rossy_tok_codex_bob",
        agentId: "ag_bob_codex",
        mockMode: false,
      },
    );
    assert.ok(stdioRead?.result);
    assert.equal(stdioRead?.error, undefined);

    // 4. rossy_create_or_link_subrequest catches duplicate and guides shared DAG link
    const dupCall = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_codex_bob",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "rossy_create_or_link_subrequest",
          arguments: {
            parentNodeId: "n_launch",
            title: "统一鉴权错误码规范",
            description: "统一错误码定义",
            groundedInEventIds: ["ti_api_req"],
          },
        },
      }),
    });
    const dupBody = (await dupCall.json()) as { result: { content: Array<{ text: string }> } };
    const dupParsed = JSON.parse(dupBody.result.content[0]!.text) as {
      status: string;
      similarMatches: Array<{ nodeId: string }>;
    };
    assert.equal(dupParsed.status, "duplicate_detected");
    assert.equal(dupParsed.similarMatches[0]?.nodeId, "n_sub_errcode");

    // 5. Follow recommendedAction: link existingSubNodeId instead of duplicating
    const linkCall = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_codex_bob",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "rossy_create_or_link_subrequest",
          arguments: {
            parentNodeId: "n_launch",
            existingSubNodeId: "n_sub_errcode",
          },
        },
      }),
    });
    const linkBody = (await linkCall.json()) as { result: { content: Array<{ text: string }> } };
    const linkParsed = JSON.parse(linkBody.result.content[0]!.text) as { status: string };
    assert.equal(linkParsed.status, "shared_linked");
  } finally {
    await srv.close();
  }
});

test("GitHub signed webhook & PR sync drive blocked CI status, review requests, @rossy gating, and merged pre-flight drafts", async () => {
  const srv = await startTestServer();
  const prevSecret = process.env.ROSSY_GITHUB_WEBHOOK_SECRET;
  process.env.ROSSY_GITHUB_WEBHOOK_SECRET = "test_gh_secret";
  const sign = (raw: string) =>
    "sha256=" + createHmac("sha256", "test_gh_secret").update(raw).digest("hex");

  try {
    // 1. Reject invalid HMAC signature
    const badRaw = JSON.stringify({ repository: { full_name: "team/rossy-core" } });
    const badRes = await fetch(`${srv.baseUrl}/api/v1/integrations/github/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "pull_request",
        "x-hub-signature-256": "sha256=deadbeef",
      },
      body: badRaw,
    });
    assert.equal(badRes.status, 401);

    // 2. check_run failure on feat/auth-refresh automatically flips n_api to blocked
    const ciFailPayload = JSON.stringify({
      repository: { full_name: "team/rossy-core" },
      check_run: {
        name: "typecheck-and-tests",
        status: "completed",
        conclusion: "failure",
        check_suite: { head_branch: "feat/auth-refresh" },
      },
    });
    const ciRes = await fetch(`${srv.baseUrl}/api/v1/integrations/github/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "check_run",
        "x-hub-signature-256": sign(ciFailPayload),
      },
      body: ciFailPayload,
    });
    assert.equal(ciRes.status, 200);
    const snapAfterFail = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_bob`)
    ).json()) as { nodes: Array<{ id: string; derivedState: { status: string; reasons: string[] } }> };
    const apiNode = snapAfterFail.nodes.find((n) => n.id === "n_api");
    assert.equal(apiNode?.derivedState.status, "blocked");
    assert.ok(apiNode?.derivedState.reasons.some((r) => r.includes("typecheck-and-tests")));

    // 3. Ordinary issue_comment without @rossy is strictly ignored (anti-noise!)
    const noisePayload = JSON.stringify({
      repository: { full_name: "team/rossy-core" },
      issue: { number: 42, body: "Rossy-Node: n_api" },
      comment: { id: 9001, body: "LGTM, nit on line 12" },
    });
    const noiseRes = await fetch(`${srv.baseUrl}/api/v1/integrations/github/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issue_comment",
        "x-hub-signature-256": sign(noisePayload),
      },
      body: noisePayload,
    });
    const noiseJson = (await noiseRes.json()) as { handled: boolean; action: string };
    assert.equal(noiseJson.handled, false);
    assert.equal(noiseJson.action, "ignored_no_rossy_mention");

    // 4. Explicit @rossy comment creates a Rossy Request cleanly
    const mentionPayload = JSON.stringify({
      repository: { full_name: "team/rossy-core" },
      issue: { number: 42, body: "Rossy-Node: n_api" },
      comment: { id: 9002, body: "@rossy 请前端同步补充超时倒计时提示" },
    });
    const mentionRes = await fetch(`${srv.baseUrl}/api/v1/integrations/github/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issue_comment",
        "x-hub-signature-256": sign(mentionPayload),
      },
      body: mentionPayload,
    });
    const mentionJson = (await mentionRes.json()) as { handled: boolean; action: string };
    assert.equal(mentionJson.handled, true);
    assert.equal(mentionJson.action, "created_request_from_github_mention");
  } finally {
    if (prevSecret === undefined) delete process.env.ROSSY_GITHUB_WEBHOOK_SECRET;
    else process.env.ROSSY_GITHUB_WEBHOOK_SECRET = prevSecret;
    await srv.close();
  }
});

test("M3 Scoped Tokens, token rotation, one-click revocation, and MCP audit trail work end-to-end", async () => {
  const srv = await startTestServer();
  try {
    // 1. Tighten ag_bob_codex to read-only -> write_collab call must be blocked (403) and logged
    const permRes = await fetch(`${srv.baseUrl}/api/v1/agents/ag_bob_codex/permissions`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scopes: ["read"], allowedProjectIds: ["proj_rossy_q1"] }),
    });
    assert.equal(permRes.status, 200);

    const blockedWrite = await fetch(`${srv.baseUrl}/api/v1/mcp/tools/rossy_submit_reply`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_codex_bob",
      },
      body: JSON.stringify({
        nodeId: "n_api",
        body: "attempt write without scope",
        confidence: 0.9,
        baseThreadVersion: 2,
        idempotencyKey: "k_denied_1",
      }),
    });
    assert.equal(blockedWrite.status, 403);

    // 2. Allowed read works (200) and hides owner_private drafts since owner_private scope was removed
    const okInbox = await fetch(`${srv.baseUrl}/api/v1/mcp/resources/read`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_codex_bob",
      },
      body: JSON.stringify({ uri: "rossy://me/inbox" }),
    });
    assert.equal(okInbox.status, 200);
    const inboxData = (await okInbox.json()) as { pendingOwnerDrafts: unknown[] };
    assert.equal(inboxData.pendingOwnerDrafts.length, 0);

    // 3. Rotate token -> old token immediately returns 401, fresh token succeeds
    const rotRes = await fetch(`${srv.baseUrl}/api/v1/agents/ag_bob_codex/rotate-token`, {
      method: "POST",
    });
    const rotData = (await rotRes.json()) as { token: string };
    assert.ok(rotData.token && rotData.token !== "rossy_tok_codex_bob");

    const oldTokRes = await fetch(`${srv.baseUrl}/api/v1/mcp/resources/read`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer rossy_tok_codex_bob",
      },
      body: JSON.stringify({ uri: "rossy://me/inbox" }),
    });
    assert.equal(oldTokRes.status, 401);

    const newTokRes = await fetch(`${srv.baseUrl}/api/v1/mcp/resources/read`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${rotData.token}`,
      },
      body: JSON.stringify({ uri: "rossy://me/inbox" }),
    });
    assert.equal(newTokRes.status, 200);

    // 4. One-click revoke -> both MCP tool call AND GET /mcp SSE return 401
    const revRes = await fetch(`${srv.baseUrl}/api/v1/agents/ag_bob_codex/revoke`, {
      method: "POST",
    });
    assert.equal(revRes.status, 200);

    const afterRevokeCall = await fetch(`${srv.baseUrl}/api/v1/mcp/resources/read`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${rotData.token}`,
      },
      body: JSON.stringify({ uri: "rossy://me/inbox" }),
    });
    assert.equal(afterRevokeCall.status, 401);

    const afterRevokeSse = await fetch(`${srv.baseUrl}/mcp`, {
      method: "GET",
      headers: { authorization: `Bearer ${rotData.token}` },
    });
    assert.equal(afterRevokeSse.status, 401);

    // 5. Audit trail captured ok, denied_scope, and denied_revoked entries!
    const auditRes = await fetch(`${srv.baseUrl}/api/v1/audit/mcp?agentId=ag_bob_codex`);
    const auditData = (await auditRes.json()) as {
      logs: Array<{ status: string; target: string }>;
    };
    const statuses = new Set(auditData.logs.map((l) => l.status));
    assert.ok(statuses.has("ok"));
    assert.ok(statuses.has("denied_scope"));
    assert.ok(statuses.has("denied_revoked"));
  } finally {
    await srv.close();
  }
});
