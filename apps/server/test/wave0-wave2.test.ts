import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { deriveNodeStatus } from "../../../packages/protocol/src/index.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { seedDemoDataIfEmpty } from "../src/seed.ts";

async function startDemoServer() {
  const store = new RossyStore(":memory:");
  seedDemoDataIfEmpty(store);
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, { triageWindowMs: 5000 });
  const server = createRossyHttpServer(service, { disableRateLimit: true, webDistDir: null });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    service,
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

test("Wave 0: claim appends without overwriting existing owners; takeover replaces explicitly", async () => {
  const srv = await startDemoServer();
  try {
    // n_api is owned by m_bob initially
    const claimRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_api/assign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        actorMemberId: "m_alice",
        memberIds: ["m_alice"],
        mode: "claim",
      }),
    });
    assert.equal(claimRes.status, 200);
    const claimed = (await claimRes.json()) as { node: { ownerMemberIds: string[] } };
    assert.ok(claimed.node.ownerMemberIds.includes("m_bob"), "claim must preserve original owner");
    assert.ok(claimed.node.ownerMemberIds.includes("m_alice"), "claim must append actor");

    const takeoverRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_api/assign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        actorMemberId: "m_alice",
        memberIds: ["m_alice"],
        mode: "takeover",
      }),
    });
    assert.equal(takeoverRes.status, 200);
    const taken = (await takeoverRes.json()) as { node: { ownerMemberIds: string[] } };
    assert.deepEqual(taken.node.ownerMemberIds, ["m_alice"]);

    // Clearing owners produces clean copy instead of trailing empty string
    const clearRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_api/assign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        actorMemberId: "m_alice",
        memberIds: [],
        mode: "assign",
      }),
    });
    assert.equal(clearRes.status, 200);
    const cleared = (await clearRes.json()) as { node: { ownerMemberIds: string[] } };
    assert.deepEqual(cleared.node.ownerMemberIds, []);
    const snapRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_alice`,
    );
    const snap = (await snapRes.json()) as {
      threadItems: Array<{ nodeId: string; body: string }>;
    };
    const lastClaim = snap.threadItems.filter((i) => i.nodeId === "n_api").slice(-1)[0];
    assert.ok(lastClaim?.body.includes("清空了"));
  } finally {
    await srv.close();
  }
});

test("Wave 0: atomic dependency add/remove, batch positions, and request resolve close loop", async () => {
  const srv = await startDemoServer();
  try {
    // Atomic add/remove dependency (B-6)
    const add1 = await fetch(`${srv.baseUrl}/api/v1/nodes/n_ui/dependencies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dependsOnNodeId: "n_research" }),
    });
    assert.equal(add1.status, 200);
    const add1Body = (await add1.json()) as { node: { dependsOn: string[] } };
    assert.ok(add1Body.node.dependsOn.includes("n_research"));

    // Self-dep rejected
    const selfDep = await fetch(`${srv.baseUrl}/api/v1/nodes/n_ui/dependencies`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dependsOnNodeId: "n_ui" }),
    });
    assert.equal(selfDep.status, 400);

    // Atomic remove
    const del1 = await fetch(`${srv.baseUrl}/api/v1/nodes/n_ui/dependencies/n_research`, {
      method: "DELETE",
    });
    assert.equal(del1.status, 200);
    const del1Body = (await del1.json()) as { node: { dependsOn: string[] } };
    assert.ok(!del1Body.node.dependsOn.includes("n_research"));

    // Batch position save (B-7)
    const batchRes = await fetch(`${srv.baseUrl}/api/v1/projects/proj_rossy_q1/positions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        positions: [
          { nodeId: "n_api", posX: 111, posY: 222 },
          { nodeId: "n_ui", posX: 333, posY: 444 },
        ],
      }),
    });
    assert.equal(batchRes.status, 200);
    const batchBody = (await batchRes.json()) as { nodes: Array<{ id: string; posX: number; posY: number }> };
    assert.equal(batchBody.nodes.find((n) => n.id === "n_api")?.posX, 111);
    assert.equal(batchBody.nodes.find((n) => n.id === "n_ui")?.posY, 444);

    // Request resolve endpoint (B-9)
    const createReqRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_ui/requests`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authorMemberId: "m_chen",
        body: "请确认按钮间距规范",
        targetMemberIds: ["m_alice"],
        blocking: false,
      }),
    });
    assert.equal(createReqRes.status, 201);
    const { item } = (await createReqRes.json()) as { item: { request: { requestId: string } } };

    const resolveRes = await fetch(
      `${srv.baseUrl}/api/v1/requests/${encodeURIComponent(item.request.requestId)}/resolve`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          actorMemberId: "m_alice",
          replyBody: "已按 8px 栅格确认完毕",
        }),
      },
    );
    assert.equal(resolveRes.status, 200);
    const resolved = (await resolveRes.json()) as {
      requestItem: { request: { status: string } };
      replyItem?: { kind: string; reply?: { inReplyToRequestId?: string } };
    };
    assert.equal(resolved.requestItem.request.status, "resolved");
    assert.equal(resolved.replyItem?.kind, "reply");
    assert.equal(resolved.replyItem?.reply?.inReplyToRequestId, item.request.requestId);
  } finally {
    await srv.close();
  }
});

test("Wave 0: draft approval requires answering Agent questions (B-10) and SSE ticket is single-use", async () => {
  const srv = await startDemoServer();
  try {
    // draft_bob_api_1 has questionsForOwner -> approving without ownerAnswerNote fails with 400
    const badApprove = await fetch(`${srv.baseUrl}/api/v1/drafts/draft_bob_api_1/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        actorMemberId: "m_bob",
        decision: "approve",
      }),
    });
    assert.equal(badApprove.status, 400);

    // Short-lived SSE ticket works once, then rejects replay
    const ticketRes = await fetch(`${srv.baseUrl}/api/v1/events/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectId: "proj_rossy_q1" }),
    });
    assert.equal(ticketRes.status, 200);
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    assert.ok(ticket.startsWith("rsy_sse_"));

    const ac = new AbortController();
    const sse1 = await fetch(
      `${srv.baseUrl}/api/v1/events?projectId=proj_rossy_q1&ticket=${encodeURIComponent(ticket)}`,
      { signal: ac.signal },
    );
    assert.equal(sse1.status, 200);
    ac.abort();

    // Reusing the same single-use ticket must fail 401
    const sse2 = await fetch(
      `${srv.baseUrl}/api/v1/events?projectId=proj_rossy_q1&ticket=${encodeURIComponent(ticket)}`,
    );
    assert.equal(sse2.status, 401);
  } finally {
    await srv.close();
  }
});

test("Wave 1 & 2: project settings update, agent execution runs CRUD, and PR merged auto-completion", async () => {
  const srv = await startDemoServer();
  try {
    // Project settings update
    const patchProj = await fetch(`${srv.baseUrl}/api/v1/projects/proj_rossy_q1`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Q1 双轨协同上线",
        description: "研发与非研发统一推进",
        defaultTrack: "general",
        maxAutoHops: 3,
      }),
    });
    assert.equal(patchProj.status, 200);
    const projBody = (await patchProj.json()) as { project: { name: string; defaultTrack: string; maxAutoHops: number } };
    assert.equal(projBody.project.name, "Q1 双轨协同上线");
    assert.equal(projBody.project.defaultTrack, "general");
    assert.equal(projBody.project.maxAutoHops, 3);

    // Execution run lifecycle
    const createRun = await fetch(`${srv.baseUrl}/api/v1/nodes/n_api/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        memberId: "m_bob",
        agentId: "ag_bob_codex",
        agentKind: "codex",
        mode: "engineering_worktree",
        prompt: "实现刷新宽限期接口并运行测试",
        branch: "rossy/n-api-grace",
      }),
    });
    assert.equal(createRun.status, 201);
    const { run } = (await createRun.json()) as { run: { id: string; status: string } };
    assert.equal(run.status, "running");

    const finishRun = await fetch(`${srv.baseUrl}/api/v1/runs/${encodeURIComponent(run.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        status: "completed",
        logTail: "Tests passed (12/12)",
        summary: "已完成宽限期接口实现并提交草稿",
      }),
    });
    assert.equal(finishRun.status, 200);
    const finished = (await finishRun.json()) as { run: { status: string; finishedAt?: string } };
    assert.equal(finished.run.status, "completed");
    assert.ok(finished.run.finishedAt);

    // Snapshot includes agentRuns
    const snapRes = await fetch(`${srv.baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_bob`);
    const snap = (await snapRes.json()) as { agentRuns: Array<{ id: string }> };
    assert.ok(snap.agentRuns.some((r) => r.id === run.id));

    // Protocol objective PR merged -> completed
    const derived = deriveNodeStatus({
      node: {
        id: "n_pr_done",
        projectId: "p1",
        title: "PR 合并测试",
        description: "",
        track: "engineering",
        dependsOn: [],
        ownerMemberIds: ["m_bob"],
        artifactRefs: [],
        threadVersion: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      dependencyStatuses: {},
      threadItems: [],
      elicitations: [],
      privateDrafts: [],
      worktrees: [
        {
          agentId: "ag_bob_codex",
          ownerMemberId: "m_bob",
          nodeId: "n_pr_done",
          repoName: "rossy-core",
          branch: "feat/merged",
          worktreePath: "/tmp/wt",
          changedFiles: ["a.ts"],
          testStatus: "passing",
          githubPr: {
            repo: "Willer924/Rossy",
            number: 42,
            title: "Merge feature",
            url: "https://github.com/Willer924/Rossy/pull/42",
            state: "MERGED",
            ciStatus: "passing",
            mergeable: "MERGEABLE",
          },
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    assert.equal(derived.status, "completed");
    assert.equal(derived.completionPercent, 100);
    assert.ok(derived.reasons[0]?.includes("#42"));
  } finally {
    await srv.close();
  }
});

test("Node soft-delete & restore: enforces permissions & human-only, detaches deps/children cleanly, eliminates ghost counts, and restores full topology", async () => {
  const srv = await startDemoServer();
  try {
    // 1. Agent token must NEVER be allowed to delete a node (human_only -> 403)
    const bobAgent = srv.service.store
      .listAgents()
      .find((a) => a.ownerMemberId === "m_bob" && !a.revokedAt);
    assert.ok(bobAgent);
    assert.equal(bobAgent.token, undefined, "plaintext token must not be returned by listAgents()");
    const { token: bobAgentToken } = srv.service.rotateAgentToken(bobAgent.id);
    const agentDel = await fetch(`${srv.baseUrl}/api/v1/nodes/n_api`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${bobAgentToken}` },
    });
    assert.equal(agentDel.status, 403);

    // 2. Non-owner, non-admin member cannot delete someone else's owned node (403)
    const nonOwnerDel = await fetch(`${srv.baseUrl}/api/v1/nodes/n_api`, {
      method: "DELETE",
      headers: { "x-rossy-member-id": "m_alice" },
    });
    assert.equal(nonOwnerDel.status, 403);

    // 3. Create a downstream node depending on n_api and a child sub-node mounted under n_api
    const dsCreate = await fetch(`${srv.baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rossy-member-id": "m_bob" },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "依赖 n_api 的下游验证节点",
        description: "测试软删除解绑",
        track: "engineering",
        dependsOn: ["n_api"],
        ownerMemberIds: ["m_bob"],
      }),
    });
    assert.equal(dsCreate.status, 201);
    const dsId = ((await dsCreate.json()) as { node: { id: string } }).node.id;

    const childCreate = await fetch(`${srv.baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rossy-member-id": "m_bob" },
      body: JSON.stringify({
        projectId: "proj_rossy_q1",
        title: "挂在 n_api 下的子项",
        description: "删除父节点时不能被级联删除",
        track: "engineering",
        parentId: "n_api",
        dependsOn: [],
        ownerMemberIds: ["m_bob"],
      }),
    });
    assert.equal(childCreate.status, 201);
    const childId = ((await childCreate.json()) as { node: { id: string } }).node.id;

    // 4. Owner deletes n_api -> succeeds, detaches downstream dep and child cleanly
    const delRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_api`, {
      method: "DELETE",
      headers: { "x-rossy-member-id": "m_bob" },
    });
    assert.equal(delRes.status, 200);
    const delBody = (await delRes.json()) as {
      deletedNodeId: string;
      detachedDownstreamCount: number;
      detachedChildCount: number;
    };
    assert.equal(delBody.deletedNodeId, "n_api");
    assert.ok(delBody.detachedDownstreamCount >= 1);
    assert.ok(delBody.detachedChildCount >= 1);

    // 5. Snapshot has zero ghost references to n_api across nodes, threads, drafts, worktrees, conflicts
    const snapAfterDel = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_bob`)
    ).json()) as {
      nodes: Array<{ id: string; parentId?: string; dependsOn: string[] }>;
      threadItems: Array<{ nodeId: string }>;
      ownerDrafts: Array<{ nodeId: string }>;
      worktrees: Array<{ nodeId: string }>;
      conflicts: Array<{ participants: Array<{ nodeId: string }> }>;
    };
    assert.ok(!snapAfterDel.nodes.some((n) => n.id === "n_api"));
    assert.ok(!snapAfterDel.threadItems.some((ti) => ti.nodeId === "n_api"));
    assert.ok(!snapAfterDel.ownerDrafts.some((d) => d.nodeId === "n_api"));
    assert.ok(!snapAfterDel.worktrees.some((w) => w.nodeId === "n_api"));
    assert.ok(
      !snapAfterDel.conflicts.some((c) => c.participants.some((p) => p.nodeId === "n_api")),
    );
    const dsAfterDel = snapAfterDel.nodes.find((n) => n.id === dsId);
    assert.ok(dsAfterDel && !dsAfterDel.dependsOn.includes("n_api"));
    const childAfterDel = snapAfterDel.nodes.find((n) => n.id === childId);
    assert.ok(childAfterDel && !childAfterDel.parentId, "child node must survive as top-level");

    // 6. Deleted nodes list exposes n_api for recovery
    const trashRes = await fetch(
      `${srv.baseUrl}/api/v1/projects/proj_rossy_q1/deleted-nodes`,
      { headers: { "x-rossy-member-id": "m_bob" } },
    );
    assert.equal(trashRes.status, 200);
    const trashBody = (await trashRes.json()) as { nodes: Array<{ id: string }> };
    assert.ok(trashBody.nodes.some((n) => n.id === "n_api"));

    // 7. Restore n_api -> restores node, downstream dependency, and child parentId
    const restoreRes = await fetch(`${srv.baseUrl}/api/v1/nodes/n_api/restore`, {
      method: "POST",
      headers: { "x-rossy-member-id": "m_bob" },
    });
    assert.equal(restoreRes.status, 200);

    const snapAfterRestore = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_bob`)
    ).json()) as {
      nodes: Array<{ id: string; parentId?: string; dependsOn: string[] }>;
    };
    assert.ok(snapAfterRestore.nodes.some((n) => n.id === "n_api"));
    assert.ok(
      snapAfterRestore.nodes.find((n) => n.id === dsId)?.dependsOn.includes("n_api"),
      "downstream dependency must reconnect on restore",
    );
    assert.equal(
      snapAfterRestore.nodes.find((n) => n.id === childId)?.parentId,
      "n_api",
      "detached child must reattach on restore",
    );
  } finally {
    await srv.close();
  }
});

test("Agent heartbeat stays unset until first real authenticated MCP/API call", async () => {
  const srv = await startDemoServer();
  try {
    const regRes = await fetch(`${srv.baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rossy-member-id": "m_bob" },
      body: JSON.stringify({
        name: "王工的本地 Antigravity",
        ownerMemberId: "m_bob",
        kind: "antigravity",
        transport: "mcp_http",
      }),
    });
    assert.equal(regRes.status, 201);
    const reg = (await regRes.json()) as {
      agent: { id: string; token: string; lastHeartbeatAt?: string };
    };
    assert.equal(
      reg.agent.lastHeartbeatAt,
      undefined,
      "newly registered token should not forge a heartbeat before its first real call",
    );

    // Real authenticated MCP initialize call populates lastHeartbeatAt
    const mcpRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${reg.agent.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {},
      }),
    });
    assert.equal(mcpRes.status, 200);

    const snap = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/proj_rossy_q1/snapshot?viewerMemberId=m_bob`)
    ).json()) as {
      agents: Array<{ id: string; lastHeartbeatAt?: string }>;
    };
    const updated = snap.agents.find((a) => a.id === reg.agent.id);
    assert.ok(updated?.lastHeartbeatAt, "authenticated MCP call must record lastHeartbeatAt");
  } finally {
    await srv.close();
  }
});
