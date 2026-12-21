import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { hashPassword, hashPasswordAsync, verifyPassword, verifyPasswordAsync } from "../src/auth.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startMultiTenantServer(opts: {
  publicSignupEnabled: boolean;
  maxTotalWorkspaces?: number;
  maxProjectsPerWorkspace?: number;
  maxNodesPerProject?: number;
  disableRateLimit?: boolean;
  trustProxy?: boolean;
}) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    publicSignupEnabled: opts.publicSignupEnabled,
    ...(opts.maxTotalWorkspaces !== undefined
      ? { maxTotalWorkspaces: opts.maxTotalWorkspaces }
      : {}),
    ...(opts.maxProjectsPerWorkspace !== undefined
      ? { maxProjectsPerWorkspace: opts.maxProjectsPerWorkspace }
      : {}),
    ...(opts.maxNodesPerProject !== undefined ? { maxNodesPerProject: opts.maxNodesPerProject } : {}),
  });
  const server = createRossyHttpServer(service, {
    disableRateLimit: opts.disableRateLimit ?? true,
    ...(opts.trustProxy !== undefined ? { trustProxy: opts.trustProxy } : {}),
    webDistDir: null,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    service,
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

test("Public signup is blocked (403) when ROSSY_PUBLIC_SIGNUP is disabled", async () => {
  const srv = await startMultiTenantServer({ publicSignupEnabled: false });
  try {
    const status = (await (await fetch(`${srv.baseUrl}/api/v1/auth/status`)).json()) as {
      publicSignupEnabled: boolean;
    };
    assert.equal(status.publicSignupEnabled, false);

    const res = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "路人甲",
        email: "stranger@example.com",
        password: "password123",
      }),
    });
    assert.equal(res.status, 403);
  } finally {
    await srv.close();
  }
});

test("Multi-tenant public signup strictly isolates workspaces, admins, agents, MCP, audits, and SSE", async () => {
  const srv = await startMultiTenantServer({
    publicSignupEnabled: true,
    maxProjectsPerWorkspace: 2,
    maxNodesPerProject: 4,
  });

  try {
    // 1. Status exposes publicSignupEnabled without leaking workspace names
    const status = (await (await fetch(`${srv.baseUrl}/api/v1/auth/status`)).json()) as {
      publicSignupEnabled: boolean;
      workspace: unknown;
    };
    assert.equal(status.publicSignupEnabled, true);
    assert.equal(status.workspace, null);

    // 2. Alice self-registers Workspace A (with 3 starter nodes)
    const aliceRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "Alice",
        email: "alice@team-a.io",
        password: "password123",
        workspaceName: "Alpha Team",
      }),
    });
    assert.equal(aliceRes.status, 201);
    const alice = (await aliceRes.json()) as {
      sessionToken: string;
      user: { member: { id: string; workspaceId: string }; workspace: { id: string; name: string } };
      project: { id: string; workspaceId: string };
    };
    assert.equal(alice.user.workspace.name, "Alpha Team");
    assert.equal(alice.project.workspaceId, alice.user.workspace.id);

    // Duplicate email rejected with 409
    const dupRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "Alice Clone",
        email: "alice@team-a.io",
        password: "password123",
      }),
    });
    assert.equal(dupRes.status, 409);

    // 3. Bob self-registers Workspace B (even using the same workspaceName tests slug collision!)
    const bobRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: "Bob",
        email: "bob@team-b.io",
        password: "password123",
        workspaceName: "Alpha Team",
      }),
    });
    assert.equal(bobRes.status, 201);
    const bob = (await bobRes.json()) as {
      sessionToken: string;
      user: { member: { id: string; workspaceId: string }; workspace: { id: string; slug: string } };
      project: { id: string; workspaceId: string };
    };
    assert.notEqual(bob.user.workspace.id, alice.user.workspace.id);

    const aliceHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${alice.sessionToken}`,
    };
    const bobHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${bob.sessionToken}`,
    };

    // 4. Verify starter nodes + isolated /auth/me & /workspace & /projects
    const aliceSnap = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/${alice.project.id}/snapshot`, {
        headers: aliceHeaders,
      })
    ).json()) as { nodes: Array<{ id: string }>; members: Array<{ id: string }> };
    assert.equal(aliceSnap.nodes.length, 3, "starter workflow should have 3 nodes");
    assert.deepEqual(
      aliceSnap.members.map((m) => m.id),
      [alice.user.member.id],
    );

    const aliceWs = (await (
      await fetch(`${srv.baseUrl}/api/v1/workspace`, { headers: aliceHeaders })
    ).json()) as {
      workspace: { id: string };
      members: Array<{ id: string }>;
      projects: Array<{ id: string }>;
    };
    assert.equal(aliceWs.workspace.id, alice.user.workspace.id);
    assert.deepEqual(
      aliceWs.members.map((m) => m.id),
      [alice.user.member.id],
    );
    assert.deepEqual(
      aliceWs.projects.map((p) => p.id),
      [alice.project.id],
    );

    const bobMe = (await (
      await fetch(`${srv.baseUrl}/api/v1/auth/me`, { headers: bobHeaders })
    ).json()) as { user: { workspace: { id: string } } };
    assert.equal(bobMe.user.workspace.id, bob.user.workspace.id);

    // 5. Cross-workspace security matrix: Admin Alice CANNOT read or mutate ANY of Workspace B!
    const crossSnap = await fetch(`${srv.baseUrl}/api/v1/projects/${bob.project.id}/snapshot`, {
      headers: aliceHeaders,
    });
    assert.equal(crossSnap.status, 403);

    const crossNodeCreate = await fetch(`${srv.baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({
        projectId: bob.project.id,
        title: "越权节点",
        description: "不应创建成功",
        track: "engineering",
      }),
    });
    assert.equal(crossNodeCreate.status, 403);

    const crossOwnerAssign = await fetch(`${srv.baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({
        projectId: alice.project.id,
        title: "跨空间指派测试",
        description: "不能指派其他工作空间的成员",
        track: "engineering",
        ownerMemberIds: [bob.user.member.id],
      }),
    });
    assert.equal(crossOwnerAssign.status, 403);

    const crossRoleChange = await fetch(
      `${srv.baseUrl}/api/v1/workspace/members/${bob.user.member.id}/role`,
      {
        method: "PATCH",
        headers: aliceHeaders,
        body: JSON.stringify({ role: "member" }),
      },
    );
    assert.equal(crossRoleChange.status, 403);

    const crossMemberEdit = await fetch(`${srv.baseUrl}/api/v1/members`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({ id: bob.user.member.id, displayName: "Hacked Bob" }),
    });
    assert.equal(crossMemberEdit.status, 403);

    // Bob creates an invite; Alice (admin of A) cannot revoke Bob's invite
    const bobInvRes = await fetch(`${srv.baseUrl}/api/v1/workspace/invites`, {
      method: "POST",
      headers: bobHeaders,
      body: JSON.stringify({ role: "member" }),
    });
    assert.equal(bobInvRes.status, 201);
    const bobInv = ((await bobInvRes.json()) as { invite: { code: string } }).invite;

    const crossRevokeInv = await fetch(
      `${srv.baseUrl}/api/v1/workspace/invites/${encodeURIComponent(bobInv.code)}/revoke`,
      { method: "POST", headers: aliceHeaders },
    );
    assert.equal(crossRevokeInv.status, 403);

    // Alice registers an Agent; Bob (admin of B) CANNOT revoke Alice's Agent
    const aliceAgentRes = await fetch(`${srv.baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({
        name: "Alice Codex",
        ownerMemberId: alice.user.member.id,
        kind: "codex",
        transport: "mcp_http",
      }),
    });
    assert.equal(aliceAgentRes.status, 201);
    const aliceAgent = ((await aliceAgentRes.json()) as { agent: { id: string; token: string } })
      .agent;

    const crossRevokeAgent = await fetch(
      `${srv.baseUrl}/api/v1/agents/${aliceAgent.id}/revoke`,
      { method: "POST", headers: bobHeaders },
    );
    assert.equal(crossRevokeAgent.status, 403);

    // 6. MCP tool & resource & audit log cross-tenant isolation
    const mcpListRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${aliceAgent.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "rossy_list_projects_and_nodes", arguments: {} },
      }),
    });
    assert.equal(mcpListRes.status, 200);
    const mcpListBody = (await mcpListRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const listedProjects = JSON.parse(mcpListBody.result.content[0]!.text) as Array<{
      project: { id: string };
    }>;
    assert.deepEqual(
      listedProjects.map((p) => p.project.id),
      [alice.project.id],
    );

    const mcpOverviewRes = await fetch(`${srv.baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${aliceAgent.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "resources/read",
        params: { uri: "rossy://projects/overview" },
      }),
    });
    assert.equal(mcpOverviewRes.status, 200);
    const overviewBody = (await mcpOverviewRes.json()) as {
      result: { contents: Array<{ text: string }> };
    };
    const overview = JSON.parse(overviewBody.result.contents[0]!.text) as {
      members: Array<{ id: string }>;
      projects: Array<{ project: { id: string } }>;
    };
    assert.deepEqual(
      overview.members.map((m) => m.id),
      [alice.user.member.id],
    );
    assert.deepEqual(
      overview.projects.map((p) => p.project.id),
      [alice.project.id],
    );

    // Bob's audit log must NOT see Alice's MCP calls
    const bobAudits = (await (
      await fetch(`${srv.baseUrl}/api/v1/audit/mcp`, { headers: bobHeaders })
    ).json()) as { logs: Array<{ agentId: string }> };
    assert.equal(bobAudits.logs.length, 0);

    // 7. SSE cross-tenant isolation: Alice subscribed to SSE receives ZERO events from Bob
    const ticketRes = await fetch(`${srv.baseUrl}/api/v1/events/ticket`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({ projectId: alice.project.id }),
    });
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    const sseAbort = new AbortController();
    const sseRes = await fetch(
      `${srv.baseUrl}/api/v1/events?projectId=${encodeURIComponent(alice.project.id)}&ticket=${encodeURIComponent(ticket)}`,
      { signal: sseAbort.signal },
    );
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuf = "";
    // Read initial connected frame
    const firstChunk = await reader.read();
    sseBuf += decoder.decode(firstChunk.value);
    assert.ok(sseBuf.includes("event: connected"));

    // Bob performs workspace & project mutations while Alice listens
    await fetch(`${srv.baseUrl}/api/v1/projects`, {
      method: "POST",
      headers: bobHeaders,
      body: JSON.stringify({ name: "Bob Second Project", defaultTrack: "engineering" }),
    });
    await fetch(`${srv.baseUrl}/api/v1/agents`, {
      method: "POST",
      headers: bobHeaders,
      body: JSON.stringify({
        name: "Bob Agent",
        ownerMemberId: bob.user.member.id,
        kind: "antigravity",
        transport: "mcp_http",
      }),
    });
    // Wait briefly to see if any leaked frames arrive, then trigger an own-workspace event as a sentinel
    await new Promise((r) => setTimeout(r, 80));
    await fetch(`${srv.baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({
        projectId: alice.project.id,
        title: "Alice Sentinel Node",
        description: "仅 Workspace A 收到",
        track: "general",
      }),
    });
    const nextChunk = await reader.read();
    const afterText = decoder.decode(nextChunk.value);
    sseAbort.abort();
    assert.ok(!afterText.includes("Bob Second Project"), "Bob project event leaked into Alice SSE");
    assert.ok(!afterText.includes("Bob Agent"), "Bob agent event leaked into Alice SSE");
    assert.ok(afterText.includes("Alice Sentinel Node") || afterText.includes("node.created"));

    // 8. Carol joins Workspace A via Alice's invite and stays isolated from Workspace B
    const aliceInvRes = await fetch(`${srv.baseUrl}/api/v1/workspace/invites`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({ role: "member" }),
    });
    const aliceInv = ((await aliceInvRes.json()) as { invite: { code: string } }).invite;
    const carolRes = await fetch(`${srv.baseUrl}/api/v1/auth/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inviteCode: aliceInv.code,
        displayName: "Carol",
        email: "carol@team-a.io",
        password: "password123",
      }),
    });
    assert.equal(carolRes.status, 201);
    const carol = (await carolRes.json()) as { sessionToken: string };
    const carolWs = (await (
      await fetch(`${srv.baseUrl}/api/v1/workspace`, {
        headers: { authorization: `Bearer ${carol.sessionToken}` },
      })
    ).json()) as { members: Array<{ id: string }> };
    assert.equal(carolWs.members.length, 2);
    const carolOnBob = await fetch(`${srv.baseUrl}/api/v1/projects/${bob.project.id}/snapshot`, {
      headers: { authorization: `Bearer ${carol.sessionToken}` },
    });
    assert.equal(carolOnBob.status, 403);

    // 9. Per-workspace project & node quotas enforce 429 cleanly
    // Alice currently has 4 nodes in her project (3 starter + 1 sentinel); 5th must return 429
    const fifthNode = await fetch(`${srv.baseUrl}/api/v1/nodes`, {
      method: "POST",
      headers: aliceHeaders,
      body: JSON.stringify({
        projectId: alice.project.id,
        title: "Over Quota Node",
        description: "exceeds limit",
        track: "general",
      }),
    });
    assert.equal(fifthNode.status, 429);

    // Bob already has 2 projects (starter + Bob Second Project); 3rd must return 429
    const thirdProj = await fetch(`${srv.baseUrl}/api/v1/projects`, {
      method: "POST",
      headers: bobHeaders,
      body: JSON.stringify({ name: "Over Quota Project", defaultTrack: "engineering" }),
    });
    assert.equal(thirdProj.status, 429);

    // 10. Public SKILL.md endpoint serves collaboration skill cleanly (inline & download)
    const skillRes = await fetch(`${srv.baseUrl}/api/v1/skills/rossy-collab`);
    assert.equal(skillRes.status, 200);
    assert.match(skillRes.headers.get("content-type") ?? "", /text\/markdown/);
    const skillText = await skillRes.text();
    assert.match(skillText, /name:\s*rossy-collab/);

    const skillDl = await fetch(`${srv.baseUrl}/api/v1/skills/rossy-collab?download=1`);
    assert.equal(skillDl.status, 200);
    assert.match(skillDl.headers.get("content-disposition") ?? "", /attachment/);
  } finally {
    await srv.close();
  }
});

test("Launch hardening: CF-Connecting-IP isolates per-user signup limits, global workspace cap returns 503, SQLite busy_timeout & async scrypt work", async () => {
  // 1. Async scrypt interoperates cleanly with sync hash/verify
  const asyncHash = await hashPasswordAsync("secret-pass-99");
  assert.equal(verifyPassword("secret-pass-99", asyncHash), true);
  assert.equal(await verifyPasswordAsync("secret-pass-99", hashPassword("secret-pass-99")), true);
  assert.equal(await verifyPasswordAsync("wrong-pass", asyncHash), false);

  // 2. SQLite WAL busy_timeout and synchronous PRAGMAs are configured
  const store = new RossyStore(":memory:");
  try {
    const timeoutRow = store.db.prepare("PRAGMA busy_timeout;").get() as Record<string, unknown>;
    const syncRow = store.db.prepare("PRAGMA synchronous;").get() as Record<string, unknown>;
    assert.equal(Number(timeoutRow.timeout ?? timeoutRow.busy_timeout ?? 0), 5000);
    assert.equal(Number(syncRow.synchronous ?? -1), 1);
  } finally {
    store.close();
  }

  // 3. With trustProxy=true behind Cloudflare Tunnel, 12 distinct IPs can register without hitting
  //    a shared 127.0.0.1 bucket, while a single IP is still throttled after 10 attempts, and
  //    maxTotalWorkspaces enforces a clean 503 capacity guard.
  const srv = await startMultiTenantServer({
    publicSignupEnabled: true,
    maxTotalWorkspaces: 12,
    disableRateLimit: false,
    trustProxy: true,
  });
  try {
    for (let i = 1; i <= 12; i++) {
      const res = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": `203.0.113.${i}`,
        },
        body: JSON.stringify({
          displayName: `User${i}`,
          email: `user${i}@example.com`,
          password: "password123",
          seedStarterNodes: false,
        }),
      });
      assert.equal(res.status, 201, `Distinct CF IP #${i} should succeed`);
      await res.body?.cancel();
    }

    // 13th distinct IP hits the global workspace cap (503) instead of exhausting disk
    const capRes = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "203.0.113.99",
      },
      body: JSON.stringify({
        displayName: "OverCap",
        email: "overcap@example.com",
        password: "password123",
        seedStarterNodes: false,
      }),
    });
    assert.equal(capRes.status, 503);

    // Same CF IP hitting register repeatedly is still rate-limited (429) on the 11th attempt
    let lastStatus = 0;
    for (let j = 0; j < 11; j++) {
      const r = await fetch(`${srv.baseUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "cf-connecting-ip": "198.51.100.7",
        },
        body: JSON.stringify({
          displayName: "Spammer",
          email: `spam${j}@example.com`,
          password: "password123",
          seedStarterNodes: false,
        }),
      });
      lastStatus = r.status;
      await r.body?.cancel();
    }
    assert.equal(lastStatus, 429);
  } finally {
    await srv.close();
  }
});
