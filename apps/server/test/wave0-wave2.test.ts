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
  const service = new RossyService(store, realtime, { defaultTriageWindowMs: 5000 });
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
