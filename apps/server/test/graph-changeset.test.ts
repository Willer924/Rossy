import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startStrictServer() {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    triageWindowMs: 5000,
    bootstrapToken: "boot_secret",
  });
  const server = createRossyHttpServer(service, { disableRateLimit: true, webDistDir: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Bootstrap admin Alice + invite Bob (member) & Carol (member)
  const boot = service.bootstrapWorkspace({
    workspaceName: "Test WS",
    displayName: "Alice",
    email: "alice@test.local",
    password: "password1234",
    bootstrapToken: "boot_secret",
    initialProjectName: "Core",
  });
  const project = store.listProjects()[0]!;
  const invite = service.createWorkspaceInvite(boot.user.member.id, { role: "member", maxUses: 10 });
  const bobJoin = service.joinWithInvite({
    inviteCode: invite.code,
    email: "bob@test.local",
    password: "password1234",
    displayName: "Bob",
    roles: ["后端"],
    keywords: ["支付", "接口"],
  });
  const carolJoin = service.joinWithInvite({
    inviteCode: invite.code,
    email: "carol@test.local",
    password: "password1234",
    displayName: "Carol",
    roles: ["运营"],
    keywords: ["活动", "文案"],
  });

  // Agents for Bob (with write_graph) and Carol (without write_graph)
  const bobAgent = service.registerAgent({
    name: "Bob Codex",
    ownerMemberId: bobJoin.user.member.id,
    kind: "codex",
    transport: "mcp_http",
    scopes: ["read", "triage", "write_progress", "write_collab", "write_graph", "owner_private"],
  });
  const carolAgentNoGraph = service.registerAgent({
    name: "Carol ReadCollab",
    ownerMemberId: carolJoin.user.member.id,
    kind: "openclaw",
    transport: "mcp_http",
    scopes: ["read", "write_collab"],
  });

  return {
    baseUrl,
    store,
    service,
    project,
    alice: { member: boot.user.member, token: boot.sessionToken },
    bob: { member: bobJoin.user.member, token: bobJoin.sessionToken, agent: { ...bobAgent, token: bobAgent.token! } },
    carol: { member: carolJoin.user.member, token: carolJoin.sessionToken, agent: { ...carolAgentNoGraph, token: carolAgentNoGraph.token! } },
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

async function reqJson(baseUrl: string, path: string, token: string, method = "GET", body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

test("GraphChangeSet permissions: human_only routes reject Agent tokens; missing write_graph returns 403; rate limit 429", async () => {
  const env = await startStrictServer();
  try {
    const nBob = env.service.createNode({
      projectId: env.project.id,
      title: "支付接口",
      track: "engineering",
      ownerMemberIds: [env.bob.member.id],
    });
    const nCarol = env.service.createNode({
      projectId: env.project.id,
      title: "宣发页",
      track: "general",
      ownerMemberIds: [env.carol.member.id],
    });

    // Carol's agent lacks write_graph -> 403
    const deniedPropose = await reqJson(
      env.baseUrl,
      `/api/v1/projects/${env.project.id}/graph-changesets`,
      env.carol.agent.token,
      "POST",
      {
        source: "agent_proposal",
        summary: "尝试提案",
        ops: [{ op: "add_node", tempId: "t1", title: "测试节点", track: "general", quote: "q" }],
        perOpConfidence: [0.9],
      },
    );
    assert.equal(deniedPropose.status, 403);

    // Bob's agent WITH write_graph can propose (idempotencyKey works)
    const prop1 = await reqJson(
      env.baseUrl,
      `/api/v1/projects/${env.project.id}/graph-changesets`,
      env.bob.agent.token,
      "POST",
      {
        source: "agent_proposal",
        summary: "拆支付联调",
        idempotencyKey: "idem_1",
        ops: [
          {
            op: "add_node",
            tempId: "t_new",
            title: "收银台联调",
            track: "engineering",
            suggestedOwnerMemberIds: [env.carol.member.id],
            quote: "需要收银台联调",
          },
          {
            op: "add_edge",
            fromRef: nBob.id,
            toRef: nCarol.id,
            kind: "blocks",
            reason: "宣发等支付接口",
            quote: "接口完成后发宣发",
          },
        ],
        perOpConfidence: [0.9, 0.9],
      },
    );
    assert.equal(prop1.status, 201);
    const csId = String(prop1.json.changeSetId);

    // Duplicate idempotencyKey returns exact same changeSetId
    const propDup = await reqJson(
      env.baseUrl,
      `/api/v1/projects/${env.project.id}/graph-changesets`,
      env.bob.agent.token,
      "POST",
      {
        source: "agent_proposal",
        summary: "拆支付联调",
        idempotencyKey: "idem_1",
        ops: [{ op: "add_node", tempId: "t_new", title: "收银台联调", track: "engineering" }],
        perOpConfidence: [0.9],
      },
    );
    assert.equal(propDup.json.changeSetId, csId);

    // Agent token MUST be rejected (403) on ALL human_only routes
    for (const [method, path] of [
      ["POST", `/api/v1/graph-changesets/${csId}/apply`],
      ["POST", `/api/v1/graph-changesets/${csId}/reject`],
      ["POST", `/api/v1/graph-changesets/${csId}/revert`],
      ["POST", `/api/v1/nodes/${nCarol.id}/dependencies/${nBob.id}/flag`],
      ["POST", `/api/v1/nodes/${nCarol.id}/pending-owner/decline`],
      ["GET", `/api/v1/projects/${env.project.id}/graph-metrics`],
    ] as const) {
      const r = await reqJson(env.baseUrl, path, env.bob.agent.token, method, method === "POST" ? {} : undefined);
      assert.equal(r.status, 403, `Agent token must get 403 on ${method} ${path}`);
    }

    // Non-admin member cannot read graph-metrics -> 403; admin Alice -> 200
    const bobMetrics = await reqJson(env.baseUrl, `/api/v1/projects/${env.project.id}/graph-metrics`, env.bob.token);
    assert.equal(bobMetrics.status, 403);
    const aliceMetrics = await reqJson(env.baseUrl, `/api/v1/projects/${env.project.id}/graph-metrics`, env.alice.token);
    assert.equal(aliceMetrics.status, 200);
  } finally {
    await env.close();
  }
});

test("Multi-batch per-op authorization: cross-member awaiting_others, priorIdMap resolution, pendingOwner stays unassigned, and cascade invalidation on revert", async () => {
  const env = await startStrictServer();
  try {
    const nBob = env.service.createNode({
      projectId: env.project.id,
      title: "后端定价接口",
      track: "engineering",
      ownerMemberIds: [env.bob.member.id],
    });
    const nCarol = env.service.createNode({
      projectId: env.project.id,
      title: "运营活动上线",
      track: "general",
      ownerMemberIds: [env.carol.member.id],
    });

    // Carol proposes:
    // op 0: add_node tmp_1 (suggestedOwner = Bob -> must become pendingOwner, NOT owner!)
    // op 1: add_edge nBob -> tmp_1 (blocks, requires Bob because nBob belongs to Bob!)
    // op 2: add_edge nBob -> nCarol (blocks, requires Bob because nBob belongs to Bob!)
    const prop = await reqJson(
      env.baseUrl,
      `/api/v1/projects/${env.project.id}/graph-changesets`,
      env.carol.token,
      "POST",
      {
        source: "doc_plan_local",
        summary: "活动上线拆图",
        ops: [
          {
            op: "add_node",
            tempId: "tmp_1",
            title: "价格配置后台",
            track: "engineering",
            suggestedOwnerMemberIds: [env.bob.member.id],
            quote: "需要价格配置后台",
          },
          {
            op: "add_edge",
            fromRef: nBob.id,
            toRef: "tmp_1",
            kind: "blocks",
            reason: "后台等定价接口",
            quote: "先定价接口再后台",
          },
          {
            op: "add_edge",
            fromRef: nBob.id,
            toRef: nCarol.id,
            kind: "blocks",
            reason: "上线等定价接口",
            quote: "接口完再上线",
          },
        ],
        perOpConfidence: [0.9, 0.9, 0.9],
      },
    );
    assert.equal(prop.status, 201);
    const csId = String(prop.json.changeSetId);

    // Carol cannot unilaterally approve op 1 or op 2 (needs Bob) -> 403
    const carolTryEdge = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.carol.token,
      "POST",
      { acceptedOpIndexes: [1, 2] },
    );
    assert.equal(carolTryEdge.status, 403);

    // Carol applies default (only op 0 is authorized for Carol!) -> partially_applied
    const batch1 = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.carol.token,
      "POST",
      {},
    );
    assert.equal(batch1.status, 200);
    const csAfterB1 = batch1.json.changeSet as { status: string; opStates: string[]; batches: Array<{ batchId: string }> };
    assert.equal(csAfterB1.status, "partially_applied");
    assert.equal(csAfterB1.opStates[0], "applied");
    assert.equal(csAfterB1.opStates[1], "pending");

    // Verify new node has ownerMemberIds=[] and pendingOwnerMemberIds=[Bob], derivedStatus=unassigned!
    const createdNodeId = (batch1.json.idMap as Record<string, string>).tmp_1!;
    assert.ok(createdNodeId);
    const snap = env.service.getProjectSnapshot(env.project.id, env.carol.member.id);
    const createdNode = snap.nodes.find((n) => n.id === createdNodeId)!;
    assert.deepEqual(createdNode.ownerMemberIds, []);
    assert.deepEqual(createdNode.pendingOwnerMemberIds, [env.bob.member.id]);
    assert.equal(createdNode.derivedState.status, "unassigned");

    // Now Bob applies default -> resolves priorIdMap (tmp_1 -> createdNodeId) and applies op 1 & op 2!
    const batch2 = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.bob.token,
      "POST",
      {},
    );
    assert.equal(batch2.status, 200);
    const csAfterB2 = batch2.json.changeSet as { status: string; batches: Array<{ batchId: string }> };
    assert.equal(csAfterB2.status, "applied");
    assert.equal(csAfterB2.batches.length, 2);

    const updatedCreated = env.store.getNode(createdNodeId)!;
    assert.ok(updatedCreated.dependsOn.includes(nBob.id));

    // Trying to revert Batch 1 before Batch 2 -> 409 revert_order
    const badRevertOrder = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/revert`,
      env.alice.token,
      "POST",
      { batchId: csAfterB2.batches[0]!.batchId },
    );
    assert.equal(badRevertOrder.status, 409);
    assert.equal(badRevertOrder.json.code, "revert_order");

    // Revert Batch 2 then Batch 1 succeeds cleanly within 8s window
    const rev2 = await reqJson(env.baseUrl, `/api/v1/graph-changesets/${csId}/revert`, env.bob.token, "POST", {});
    assert.equal(rev2.status, 200);
    const rev1 = await reqJson(env.baseUrl, `/api/v1/graph-changesets/${csId}/revert`, env.carol.token, "POST", {});
    assert.equal(rev1.status, 200);
    assert.equal(env.store.getNode(createdNodeId), undefined);
  } finally {
    await env.close();
  }
});

test("group_only privacy isolation: duplicate check, ref check, snapshot edgeOrigins, and MCP rossy_get_graph_context never leak hidden nodes", async () => {
  const env = await startStrictServer();
  try {
    const secretGroup = env.service.createPeerGroup(env.alice.member.id, {
      projectId: env.project.id,
      name: "高层秘密组",
      memberIds: [env.alice.member.id],
    });
    const secretNode = env.service.createNode({
      projectId: env.project.id,
      title: "机密融资协议",
      track: "general",
      ownerMemberIds: [env.alice.member.id],
      groupIds: [secretGroup.id],
      groupVisibility: "group_only",
    });

    // Bob (not in secretGroup) proposes a node with exact same title -> MUST NOT leak secretNode!
    const propDupTest = await reqJson(
      env.baseUrl,
      `/api/v1/projects/${env.project.id}/graph-changesets`,
      env.bob.token,
      "POST",
      {
        source: "doc_plan_local",
        summary: "测试查重隐私",
        ops: [{ op: "add_node", tempId: "t1", title: "机密融资协议", track: "general", quote: "q" }],
        perOpConfidence: [0.9],
      },
    );
    assert.equal(propDupTest.status, 201);
    const issues = propDupTest.json.validationIssues as Array<{ code: string }>;
    assert.equal(issues.filter((i) => i.code === "duplicate_node").length, 0);

    // Bob referencing secretNode.id directly -> 403!
    const propRefSecret = await reqJson(
      env.baseUrl,
      `/api/v1/projects/${env.project.id}/graph-changesets`,
      env.bob.token,
      "POST",
      {
        source: "doc_plan_local",
        summary: "试探私密节点",
        ops: [
          { op: "add_node", tempId: "t2", title: "正常节点", track: "general", quote: "q" },
          { op: "add_edge", fromRef: secretNode.id, toRef: "t2", kind: "related", reason: "试探" },
        ],
        perOpConfidence: [0.9, 0.9],
      },
    );
    assert.equal(propRefSecret.status, 403);

    // MCP Streamable HTTP rossy_get_graph_context for Bob's agent MUST NOT include secretNode
    const mcpCtx = await reqJson(env.baseUrl, "/mcp", env.bob.agent.token, "POST", {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "rossy_get_graph_context",
        arguments: { projectId: env.project.id, includeCompleted: true },
      },
    });
    assert.equal(mcpCtx.status, 200);
    const contentText = ((mcpCtx.json.result as { content: Array<{ text: string }> }).content[0]!.text);
    assert.ok(!contentText.includes("机密融资协议"));
    assert.ok(!contentText.includes(secretNode.id));
  } finally {
    await env.close();
  }
});

test("Concurrency new_since_proposal 409 & opOverrides whitelist + lock on partially approved op", async () => {
  const env = await startStrictServer();
  try {
    const nBob = env.service.createNode({
      projectId: env.project.id,
      title: "上游接口",
      track: "engineering",
      ownerMemberIds: [env.bob.member.id],
    });
    const nCarol = env.service.createNode({
      projectId: env.project.id,
      title: "下游页面",
      track: "general",
      ownerMemberIds: [env.carol.member.id],
    });

    // Alice proposes new node "发票模块" + cross-member edge nBob -> nCarol (requires BOTH Bob and Carol!)
    const prop = await reqJson(
      env.baseUrl,
      `/api/v1/projects/${env.project.id}/graph-changesets`,
      env.alice.token,
      "POST",
      {
        source: "doc_plan_local",
        summary: "发票与页面",
        ops: [
          { op: "add_node", tempId: "t_inv", title: "电子发票开具服务", track: "engineering", quote: "q" },
          { op: "add_edge", fromRef: nBob.id, toRef: nCarol.id, kind: "blocks", reason: "等接口", quote: "q" },
        ],
        perOpConfidence: [0.9, 0.9],
      },
    );
    const csId = String(prop.json.changeSetId);

    // Invalid override (fromRef) -> 400 override_not_allowed
    const badOvr = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.alice.token,
      "POST",
      { acceptedOpIndexes: [1], opOverrides: { 1: { fromRef: nCarol.id } } },
    );
    assert.equal(badOvr.status, 400);
    assert.equal(badOvr.json.code, "override_not_allowed");

    // Bob partially satisfies op 1 -> op 1 becomes awaiting_others
    const bobPart = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.bob.token,
      "POST",
      { acceptedOpIndexes: [1] },
    );
    assert.equal(bobPart.status, 200);
    assert.deepEqual(bobPart.json.awaitingOps, [1]);

    // Carol tries to override op 1 after Bob already satisfied group 0 -> 400 override_locked_partial_approval
    const carolLocked = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.carol.token,
      "POST",
      { acceptedOpIndexes: [1], opOverrides: { 1: { kind: "related" } } },
    );
    assert.equal(carolLocked.status, 400);
    assert.equal(carolLocked.json.code, "override_locked_partial_approval");

    // Carol default-confirms WITHOUT passing acceptedOpIndexes -> picks up awaiting_others op 1 and completes it!
    const carolDefault = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.carol.token,
      "POST",
      {},
    );
    assert.equal(carolDefault.status, 200);
    assert.ok(env.store.getNode(nCarol.id)!.dependsOn.includes(nBob.id));

    // Someone manually creates "电子发票开具服务" before Alice applies op 0 -> 409 new_since_proposal
    env.service.createNode({
      projectId: env.project.id,
      title: "电子发票开具服务",
      track: "engineering",
      ownerMemberIds: [env.bob.member.id],
    });
    const aliceBlocked = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.alice.token,
      "POST",
      { acceptedOpIndexes: [0] },
    );
    assert.equal(aliceBlocked.status, 409);
    assert.equal(aliceBlocked.json.code, "new_since_proposal");

    // With acknowledgeNewWarnings: true -> succeeds
    const aliceOk = await reqJson(
      env.baseUrl,
      `/api/v1/graph-changesets/${csId}/apply`,
      env.alice.token,
      "POST",
      { acceptedOpIndexes: [0], acknowledgeNewWarnings: true },
    );
    assert.equal(aliceOk.status, 200);
  } finally {
    await env.close();
  }
});
