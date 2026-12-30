/**
 * Regression tests for the 2026-12 code review (docs/05-code-review-2026-12.md, section 二, S1–S26).
 * All HTTP scenarios run against a STRICT-mode server with real sessions / agent tokens.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import {
  evaluateActionGate,
  requiredScopeForRestRoute,
  type AgentIdentity,
  type Member,
  type WorkNode,
} from "../../../packages/protocol/src/index.ts";
import { SlidingWindowRateLimiter } from "../src/auth.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";
import { validateWebhookUrl } from "../src/webhooks.ts";

type Json = Record<string, any>;

async function startServer(
  options: {
    authMode?: "strict" | "demo";
    triageWindowMs?: number;
    disableRateLimit?: boolean;
    trustProxy?: boolean;
  } = {},
) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: options.authMode ?? "strict",
    triageWindowMs: options.triageWindowMs ?? 60_000,
  });
  const server = createRossyHttpServer(service, {
    webDistDir: null,
    disableRateLimit: options.disableRateLimit ?? true,
    ...(options.trustProxy !== undefined ? { trustProxy: options.trustProxy } : {}),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function api(
    token: string | undefined,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json }> {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json: Json = {};
    try {
      json = text ? (JSON.parse(text) as Json) : {};
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  }

  return {
    baseUrl,
    store,
    service,
    realtime,
    api,
    close: async () => {
      service.dispose();
      realtime.close();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

type Srv = Awaited<ReturnType<typeof startServer>>;

/** Alice (admin) + Bob & Lin (members) in a shared project; plus a private project only Alice sees. */
async function setupTeam(srv: Srv) {
  const boot = await srv.api(undefined, "POST", "/api/v1/auth/bootstrap", {
    workspaceName: "回归测试团队",
    initialProjectName: "共享项目",
    displayName: "管理员 Alice",
    email: "alice@team.test",
    password: "alicepassword",
  });
  assert.equal(boot.status, 201);
  const aliceId = boot.json.user.member.id as string;
  const aliceToken = boot.json.sessionToken as string;
  const sharedProjectId = boot.json.project.id as string;

  const inv = await srv.api(aliceToken, "POST", "/api/v1/workspace/invites", {
    role: "member",
    maxUses: 5,
  });
  assert.equal(inv.status, 201);
  const code = inv.json.invite.code as string;

  const bob = await srv.api(undefined, "POST", "/api/v1/auth/join", {
    inviteCode: code,
    email: "bob@team.test",
    password: "bobpassword",
    displayName: "成员 Bob",
    keywords: ["后端"],
  });
  assert.equal(bob.status, 201);
  const lin = await srv.api(undefined, "POST", "/api/v1/auth/join", {
    inviteCode: code,
    email: "lin@team.test",
    password: "linpassword",
    displayName: "成员 Lin",
    keywords: ["设计"],
  });
  assert.equal(lin.status, 201);

  const priv = await srv.api(aliceToken, "POST", "/api/v1/projects", {
    name: "机密项目",
    memberIds: [aliceId],
  });
  assert.equal(priv.status, 201);

  return {
    aliceId,
    aliceToken,
    bobId: bob.json.user.member.id as string,
    bobToken: bob.json.sessionToken as string,
    linId: lin.json.user.member.id as string,
    linToken: lin.json.sessionToken as string,
    sharedProjectId,
    privateProjectId: priv.json.project.id as string,
    inviteCode: code,
  };
}

async function createNode(
  srv: Srv,
  token: string,
  body: Record<string, unknown>,
): Promise<{ id: string; threadVersion: number }> {
  const res = await srv.api(token, "POST", "/api/v1/nodes", {
    track: "general",
    dependsOn: [],
    ...body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.node as { id: string; threadVersion: number };
}

async function registerAgent(srv: Srv, token: string, body: Record<string, unknown>) {
  const res = await srv.api(token, "POST", "/api/v1/agents", {
    kind: "codex",
    transport: "mcp_stdio",
    ...body,
  });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return res.json.agent as { id: string; token: string };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function collectSse(
  url: string,
  during: () => Promise<void>,
  settleMs = 150,
  headers?: Record<string, string>,
): Promise<string> {
  const ac = new AbortController();
  const res = await fetch(url, { signal: ac.signal, ...(headers ? { headers } : {}) });
  assert.equal(res.status, 200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
      }
    } catch {
      // aborted
    }
  })();
  for (let i = 0; i < 50 && !buf.includes("event: connected"); i++) await sleep(10);
  await during();
  await sleep(settleMs);
  ac.abort();
  await pump;
  return buf;
}

// ---------------------------------------------------------------------------------------------

test("S1 + S20: members cannot self-promote; omitted role never demotes", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);

    // S1: Bob tries to make himself admin through the profile upsert route.
    const selfPromote = await srv.api(t.bobToken, "POST", "/api/v1/members", {
      id: t.bobId,
      displayName: "Bob 改名",
      workspaceRole: "admin",
      manifest: { roles: ["后端"], keywords: ["后端"], ownedPaths: [], summary: "x" },
      defaultAutonomy: "L3_AUTONOMOUS",
    });
    assert.equal(selfPromote.status, 200);
    assert.equal(selfPromote.json.member.workspaceRole, "member");
    assert.equal(selfPromote.json.member.displayName, "Bob 改名");
    assert.equal(srv.store.getMember(t.bobId)?.workspaceRole, "member");
    const bobInvite = await srv.api(t.bobToken, "POST", "/api/v1/workspace/invites", {});
    assert.equal(bobInvite.status, 403, "Bob must still be a plain member");

    // Non-admin cannot touch another member's profile.
    const editLin = await srv.api(t.bobToken, "POST", "/api/v1/members", {
      id: t.linId,
      displayName: "hijacked",
    });
    assert.equal(editLin.status, 403);

    // S20: the only admin updates her own profile without a role -> must stay admin.
    const aliceEdit = await srv.api(t.aliceToken, "POST", "/api/v1/members", {
      id: t.aliceId,
      displayName: "Alice 新昵称",
    });
    assert.equal(aliceEdit.status, 200);
    assert.equal(srv.store.getMember(t.aliceId)?.workspaceRole, "admin");

    // S20 (store level): upsert without workspaceRole keeps the existing role.
    const promote = await srv.api(t.aliceToken, "PATCH", `/api/v1/workspace/members/${t.bobId}/role`, {
      role: "admin",
    });
    assert.equal(promote.status, 200);
    const bob = srv.store.getMember(t.bobId)!;
    const { workspaceRole: _r, ...bobWithoutRole } = bob;
    srv.store.upsertMember(bobWithoutRole as Member);
    assert.equal(srv.store.getMember(t.bobId)?.workspaceRole, "admin");
  } finally {
    await srv.close();
  }
});

test("S2: re-registering an existing agent id cannot hijack it or leak its token", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const bobAgent = await registerAgent(srv, t.bobToken, { name: "Bob 的 Codex" });

    const hijack = await srv.api(t.linToken, "POST", "/api/v1/agents", {
      id: bobAgent.id,
      name: "Lin 接管",
      kind: "codex",
      transport: "mcp_stdio",
    });
    assert.equal(hijack.status, 403);
    assert.equal(hijack.json.agent, undefined);
    assert.equal(srv.store.getAgent(bobAgent.id)?.ownerMemberId, t.bobId);
    // Security: plaintext agent token must NOT be persisted in SQLite; lookup still works via tokenHash.
    assert.equal(srv.store.getAgent(bobAgent.id)?.token, undefined);
    assert.equal(srv.store.getAgentByToken(bobAgent.token)?.id, bobAgent.id);

    // Owner re-registration works but never echoes the existing token.
    const reReg = await srv.api(t.bobToken, "POST", "/api/v1/agents", {
      id: bobAgent.id,
      name: "Bob 的 Codex v2",
      kind: "codex",
      transport: "mcp_stdio",
    });
    assert.equal(reReg.status, 200);
    assert.equal(reReg.json.agent.token, undefined);
    assert.equal(reReg.json.agent.name, "Bob 的 Codex v2");
  } finally {
    await srv.close();
  }
});

test("S3: agent tokens — scopes enforced on REST, human-only routes, revocation -> 401 everywhere", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const agent = await registerAgent(srv, t.bobToken, { name: "Bob 的 Codex" });
    const node = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "接口限流方案评审",
      ownerMemberIds: [t.bobId],
    });

    // Human-only routes are off-limits for agent tokens.
    const mint = await srv.api(agent.token, "POST", "/api/v1/agents", { name: "spawned" });
    assert.equal(mint.status, 403);
    const rotate = await srv.api(agent.token, "POST", `/api/v1/agents/${agent.id}/rotate-token`);
    assert.equal(rotate.status, 403);
    const draftDecision = await srv.api(agent.token, "POST", "/api/v1/drafts/x/decision", {
      decision: "approve",
    });
    assert.equal(draftDecision.status, 403);

    // Narrow to read-only: reads still work, writes are 403.
    const narrow = await srv.api(t.bobToken, "PATCH", `/api/v1/agents/${agent.id}/permissions`, {
      scopes: ["read"],
    });
    assert.equal(narrow.status, 200);
    const read = await srv.api(agent.token, "GET", `/api/v1/projects/${t.sharedProjectId}/snapshot`);
    assert.equal(read.status, 200);
    const write = await srv.api(agent.token, "POST", `/api/v1/nodes/${node.id}/comments`, {
      body: "should be blocked",
    });
    assert.equal(write.status, 403);

    // Revoke -> every route is 401.
    const revoke = await srv.api(t.bobToken, "POST", `/api/v1/agents/${agent.id}/revoke`);
    assert.equal(revoke.status, 200);
    for (const [method, path] of [
      ["GET", "/api/v1/projects"],
      ["GET", `/api/v1/projects/${t.sharedProjectId}/snapshot`],
      ["PATCH", `/api/v1/nodes/${node.id}`],
      ["POST", `/api/v1/nodes/${node.id}/comments`],
      ["GET", "/api/v1/auth/me"],
      ["POST", "/mcp"],
    ] as const) {
      const r = await srv.api(agent.token, method, path, method === "GET" ? undefined : {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        title: "x",
        body: "x",
      });
      assert.equal(r.status, 401, `${method} ${path} must reject a revoked token`);
    }
    // Strict mode blocks plaintext ?token= in SSE URLs; revoked agent Bearer header is also 401 + audited.
    const sseQueryBlocked = await fetch(`${srv.baseUrl}/api/v1/events?token=${agent.token}`);
    assert.equal(sseQueryBlocked.status, 401);
    await sseQueryBlocked.body?.cancel();
    const sse = await fetch(`${srv.baseUrl}/api/v1/events`, {
      headers: { authorization: `Bearer ${agent.token}` },
    });
    assert.equal(sse.status, 401);
    await sse.body?.cancel();
    assert.ok(
      srv.store.listAuditLogs({ agentId: agent.id }).some((l) => l.status === "denied_revoked"),
    );

    // Route -> scope mapping sanity.
    assert.equal(requiredScopeForRestRoute("GET", "/api/v1/projects"), "read");
    assert.equal(requiredScopeForRestRoute("POST", "/api/v1/requests/r1/votes"), "triage");
    assert.equal(requiredScopeForRestRoute("POST", "/api/v1/worktrees"), "write_progress");
    assert.equal(requiredScopeForRestRoute("POST", "/api/v1/nodes/n1/agent-action"), "write_collab");
    assert.equal(requiredScopeForRestRoute("POST", "/api/v1/members"), "human_only");
    assert.equal(requiredScopeForRestRoute("POST", "/api/v1/mcp/tools/x"), null);
  } finally {
    await srv.close();
  }
});

test("S4: SSE only delivers events the subscriber may see", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const privNode = await createNode(srv, t.aliceToken, {
      projectId: t.privateProjectId,
      title: "机密并购谈判节点",
    });

    // Subscribing to a project you cannot see is forbidden (using safe Authorization header).
    const forbidden = await fetch(
      `${srv.baseUrl}/api/v1/events?projectId=${t.privateProjectId}`,
      { headers: { authorization: `Bearer ${t.linToken}` } },
    );
    assert.equal(forbidden.status, 403);
    await forbidden.body?.cancel();

    let sharedNodeId = "";
    const linStream = await collectSse(
      `${srv.baseUrl}/api/v1/events`,
      async () => {
        const req = await srv.api(t.aliceToken, "POST", `/api/v1/nodes/${privNode.id}/requests`, {
          body: "机密：收购报价上限 3 亿",
          targetMemberIds: [t.aliceId],
        });
        assert.equal(req.status, 201);
        sharedNodeId = (
          await createNode(srv, t.bobToken, {
            projectId: t.sharedProjectId,
            title: "共享看板公开节点",
          })
        ).id;
      },
      150,
      { authorization: `Bearer ${t.linToken}` },
    );
    assert.ok(linStream.includes(sharedNodeId), "positive control: shared-project event delivered");
    assert.ok(!linStream.includes(privNode.id), "private-project event must NOT reach Lin");
    assert.ok(!linStream.includes("收购报价"), "private request body must NOT reach Lin");
  } finally {
    await srv.close();
  }
});

test("S5: webhook URL policy and recipient filtering", async () => {
  const strictPolicy = { allowPrivateHosts: false };
  assert.ok(validateWebhookUrl("http://127.0.0.1:8080/hook", strictPolicy));
  assert.ok(validateWebhookUrl("http://localhost/hook", strictPolicy));
  assert.ok(validateWebhookUrl("http://169.254.169.254/latest/meta-data", strictPolicy));
  assert.ok(validateWebhookUrl("http://10.0.0.5/hook", strictPolicy));
  assert.ok(validateWebhookUrl("http://[::1]/hook", strictPolicy));
  assert.ok(validateWebhookUrl("http://[::ffff:127.0.0.1]/hook", strictPolicy));
  assert.ok(validateWebhookUrl("ftp://example.com/hook", strictPolicy));
  assert.equal(validateWebhookUrl("https://hooks.example.com/rossy", strictPolicy), null);
  assert.equal(validateWebhookUrl("http://127.0.0.1:8080/hook", { allowPrivateHosts: true }), null);

  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const ssrf = await srv.api(t.bobToken, "POST", "/api/v1/agents", {
      name: "SSRF",
      kind: "custom",
      transport: "webhook",
      webhookUrl: "http://169.254.169.254/latest/meta-data",
    });
    assert.equal(ssrf.status, 400);

    const ok = await registerAgent(srv, t.bobToken, {
      name: "Bob Webhook",
      kind: "openclaw",
      transport: "webhook",
      webhookUrl: "https://hooks.example.com/bob",
    });
    const scoped = await registerAgent(srv, t.linToken, {
      name: "Lin Webhook",
      kind: "openclaw",
      transport: "webhook",
      webhookUrl: "https://hooks.example.com/lin",
      allowedProjectIds: ["proj_other"],
    });
    const ids = (pid: string) => srv.service.webhookRecipients(pid).map((a) => a.id);
    assert.ok(ids(t.sharedProjectId).includes(ok.id));
    assert.ok(!ids(t.sharedProjectId).includes(scoped.id), "allowedProjectIds respected");
    assert.ok(!ids(t.privateProjectId).includes(ok.id), "owner cannot see private project");
    await srv.api(t.bobToken, "POST", `/api/v1/agents/${ok.id}/revoke`);
    assert.ok(!ids(t.sharedProjectId).includes(ok.id), "revoked agents get no webhooks");
  } finally {
    await srv.close();
  }
});

test("S6 + S15: project / node access is enforced on every mutating and listing route", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const privNode = await createNode(srv, t.aliceToken, {
      projectId: t.privateProjectId,
      title: "机密预算节点",
    });

    const denied: Array<[string, string, unknown?]> = [
      ["PATCH", `/api/v1/nodes/${privNode.id}`, { title: "hacked" }],
      ["PATCH", `/api/v1/nodes/${privNode.id}/position`, { posX: 1, posY: 1 }],
      ["POST", `/api/v1/nodes/${privNode.id}/override-status`, { status: "completed" }],
      ["POST", `/api/v1/nodes/${privNode.id}/comments`, { body: "hi" }],
      ["POST", `/api/v1/nodes/${privNode.id}/requests`, { body: "hi" }],
      ["POST", `/api/v1/nodes/${privNode.id}/assign`, { memberIds: [t.linId], mode: "assign" }],
      ["GET", `/api/v1/nodes/${privNode.id}/recommendations`],
      ["POST", `/api/v1/projects/${t.privateProjectId}/check-duplicate`, { text: "机密预算节点" }],
      ["POST", `/api/v1/projects/${t.privateProjectId}/auto-layout`, {}],
      ["GET", `/api/v1/projects/${t.privateProjectId}/groups`],
      ["POST", `/api/v1/projects/${t.privateProjectId}/groups`, { name: "潜入小组" }],
      ["POST", "/api/v1/nodes", { projectId: t.privateProjectId, title: "注入节点", track: "general" }],
      ["POST", "/api/v1/worktrees", { nodeId: privNode.id, branch: "x", changedFiles: [] }],
    ];
    for (const [method, path, body] of denied) {
      const r = await srv.api(t.linToken, method, path, body);
      assert.equal(r.status, 403, `${method} ${path} must be 403 for a non-member`);
    }
    assert.equal(srv.store.getNode(privNode.id)?.title, "机密预算节点");

    // Request / elicitation-addressed routes resolve to the node's project.
    const req = await srv.api(t.aliceToken, "POST", `/api/v1/nodes/${privNode.id}/requests`, {
      body: "谁来做预算复核？",
      autoScheduleTriage: false,
    });
    assert.equal(req.status, 201);
    const requestId = req.json.item.request.requestId as string;
    for (const path of [
      `/api/v1/requests/${requestId}/finalize-triage`,
      `/api/v1/demo/requests/${requestId}/simulate-triage`,
    ]) {
      const r = await srv.api(t.linToken, "POST", path, {});
      assert.equal(r.status, 403, `${path} must be 403`);
    }

    // check-duplicate in a visible project does not leak group_only titles.
    const grp = await srv.api(t.bobToken, "POST", `/api/v1/projects/${t.sharedProjectId}/groups`, {
      name: "Bob 小组",
    });
    assert.equal(grp.status, 201);
    await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "支付渠道密钥轮换内部核对",
      ownerMemberIds: [t.bobId],
      groupIds: [grp.json.group.id],
      groupVisibility: "group_only",
    });
    const dup = await srv.api(t.linToken, "POST", `/api/v1/projects/${t.sharedProjectId}/check-duplicate`, {
      text: "支付渠道密钥轮换内部核对",
    });
    assert.equal(dup.status, 200);
    assert.equal(dup.json.matches.length, 0, "group_only node titles must not leak");

    // Audit: non-admins only see their own entries.
    const bobAgent = await registerAgent(srv, t.bobToken, { name: "Bob 的 Codex" });
    await srv.api(bobAgent.token, "POST", "/api/v1/mcp/tools/rossy_list_projects_and_nodes", {});
    const linAudit = await srv.api(t.linToken, "GET", "/api/v1/audit/mcp");
    assert.equal(linAudit.status, 200);
    assert.equal(linAudit.json.logs.length, 0);
    const aliceAudit = await srv.api(t.aliceToken, "GET", "/api/v1/audit/mcp");
    assert.ok(aliceAudit.json.logs.length > 0, "admin sees all audit entries");

    // S15: a human cannot act as someone else's agent.
    const sharedNode = await createNode(srv, t.linToken, {
      projectId: t.sharedProjectId,
      title: "设计走查清单",
      ownerMemberIds: [t.linId],
    });
    const impersonate = await srv.api(t.linToken, "POST", `/api/v1/nodes/${sharedNode.id}/agent-action`, {
      agentId: bobAgent.id,
      actionType: "reply",
      replyBody: "冒充 Bob 的 Agent",
      confidence: 0.99,
      baseThreadVersion: 1,
    });
    assert.equal(impersonate.status, 403);
  } finally {
    await srv.close();
  }
});

test("S7: strict mode refuses GitHub webhooks when no secret is configured (503)", async () => {
  const prev = process.env.ROSSY_GITHUB_WEBHOOK_SECRET;
  delete process.env.ROSSY_GITHUB_WEBHOOK_SECRET;
  const srv = await startServer();
  try {
    const res = await fetch(`${srv.baseUrl}/api/v1/integrations/github/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-github-event": "pull_request" },
      body: JSON.stringify({ pull_request: { merged: true, head: { ref: "rossy/n1/x" } } }),
    });
    assert.equal(res.status, 503);
    const json = (await res.json()) as { error: string };
    assert.match(json.error, /ROSSY_GITHUB_WEBHOOK_SECRET/);
  } finally {
    if (prev !== undefined) process.env.ROSSY_GITHUB_WEBHOOK_SECRET = prev;
    await srv.close();
  }
});

test("S10: @rossy issue comment lands on the anchored node, not the first node", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    await createNode(srv, t.bobToken, { projectId: t.sharedProjectId, title: "第一个默认节点" });
    const target = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "被锚定的目标节点",
    });
    const fallback = srv.store.listNodes(srv.store.listProjects()[0]!.id)[0]!;
    const anchored = fallback.id === target.id
      ? await createNode(srv, t.bobToken, { projectId: t.sharedProjectId, title: "另一个锚定节点" })
      : target;
    assert.notEqual(anchored.id, fallback.id);

    const payload = {
      repository: { full_name: "team/repo" },
      issue: { number: 7, body: `Rossy-Node: ${anchored.id}` },
      comment: { id: 1234, body: "@rossy 请同步处理" },
    };
    const rawBody = JSON.stringify(payload);
    const secret = "s10-secret";
    const result = srv.service.handleGitHubWebhook({
      eventName: "issue_comment",
      rawBody,
      payload,
      secret,
      signature256: "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex"),
    });
    assert.equal(result.handled, true);
    assert.equal(result.nodeId, anchored.id);
  } finally {
    await srv.close();
  }
});

test("S11: NaN confidence / version never bypasses the autonomy gate", async () => {
  // Protocol-level defense in depth.
  const node = {
    id: "n",
    projectId: "p",
    title: "t",
    description: "",
    track: "general",
    dependsOn: [],
    ownerMemberIds: ["m"],
    artifactRefs: [],
    threadVersion: 3,
    createdAt: "",
    updatedAt: "",
  } as unknown as WorkNode;
  const member = {
    id: "m",
    displayName: "m",
    defaultAutonomy: "L3_AUTONOMOUS",
    manifest: { roles: [], keywords: [], ownedPaths: [], summary: "" },
  } as Member;
  const agent = { id: "a", autonomyCap: "L3_AUTONOMOUS" } as AgentIdentity;
  const base = {
    node,
    member,
    agent,
    actionType: "reply" as const,
    questionsForOwner: [],
    riskFlags: [],
    chainDepth: 0,
  };
  assert.equal(
    evaluateActionGate({ ...base, confidence: Number.NaN, baseThreadVersion: 3 }).outcome,
    "require_owner_preflight",
  );
  assert.equal(
    evaluateActionGate({ ...base, confidence: 0.99, baseThreadVersion: Number.NaN }).outcome,
    "reject_stale_context",
  );

  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const agentId = (await registerAgent(srv, t.bobToken, { name: "Bob 的 Codex" })).token;
    const n = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "运营周报撰写",
      ownerMemberIds: [t.bobId],
    });
    const nanConfidence = await srv.api(agentId, "POST", `/api/v1/nodes/${n.id}/agent-action`, {
      actionType: "reply",
      replyBody: "完成",
      confidence: "not-a-number",
      baseThreadVersion: n.threadVersion,
    });
    assert.equal(nanConfidence.status, 400);
    const nanVersion = await srv.api(agentId, "POST", `/api/v1/nodes/${n.id}/agent-action`, {
      actionType: "reply",
      replyBody: "完成",
      confidence: 0.99,
      baseThreadVersion: "latest",
    });
    assert.equal(nanVersion.status, 400);
    assert.equal(srv.store.listThreadItemsForNode(n.id).length, 0, "nothing was published");
  } finally {
    await srv.close();
  }
});

test("S12: targeted createRequest keeps the bumped threadVersion (stale guard works)", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const agent = await registerAgent(srv, t.bobToken, { name: "Bob 的 Codex" });
    const n = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "活动落地页文案",
      ownerMemberIds: [t.bobId],
    });
    assert.equal(n.threadVersion, 1);
    const req = await srv.api(t.aliceToken, "POST", `/api/v1/nodes/${n.id}/requests`, {
      body: "请 Lin 补一版配图",
      targetMemberIds: [t.linId],
    });
    assert.equal(req.status, 201);
    const after = srv.store.getNode(n.id)!;
    assert.equal(after.threadVersion, 2, "threadVersion bump must not be overwritten");
    assert.deepEqual(after.ownerMemberIds, [t.bobId], "ask request must not silently append target as node owner");
    assert.deepEqual(req.json.item.request.targetMemberIds, [t.linId]);

    const stale = await srv.api(agent.token, "POST", `/api/v1/nodes/${n.id}/agent-action`, {
      actionType: "reply",
      replyBody: "基于旧上下文的回复",
      confidence: 0.99,
      baseThreadVersion: 1,
    });
    assert.equal(stale.status, 409);
  } finally {
    await srv.close();
  }
});

test("S13 + S14: triage timer is cleared by manual decisions; drafts / elicitations are single-use", async () => {
  const srv = await startServer({ triageWindowMs: 120 });
  try {
    const t = await setupTeam(srv);
    const n = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "跨部门数据口径对齐",
    });
    const req = await srv.api(t.aliceToken, "POST", `/api/v1/nodes/${n.id}/requests`, {
      body: "谁来负责数据口径对齐？",
      intent: "handoff",
    });
    assert.equal(req.status, 201);
    const requestId = req.json.item.request.requestId as string;

    const fin = await srv.api(t.aliceToken, "POST", `/api/v1/requests/${requestId}/finalize-triage`, {});
    assert.equal(fin.status, 200);
    assert.equal(fin.json.decision, "needs_unified_elicitation");
    const elId = fin.json.elicitation.id as string;

    const resolve = await srv.api(t.aliceToken, "POST", `/api/v1/elicitations/${elId}/resolve`, {
      assignedMemberIds: [t.bobId],
    });
    assert.equal(resolve.status, 200);

    await sleep(300); // well past the triage window
    assert.equal(srv.store.getElicitation(elId)?.status, "resolved", "timer must not reopen it");
    // R2 invariant: resolving a handoff elicitation selects the candidate without transferring ownership until accepted.
    assert.deepEqual(srv.store.getNode(n.id)?.ownerMemberIds, []);
    const acceptHandoff = await srv.api(
      t.bobToken,
      "POST",
      `/api/v1/requests/${requestId}/handoff-response`,
      { decision: "accept" },
    );
    assert.equal(acceptHandoff.status, 200);
    assert.deepEqual(srv.store.getNode(n.id)?.ownerMemberIds, [t.bobId]);

    const again = await srv.api(t.aliceToken, "POST", `/api/v1/requests/${requestId}/finalize-triage`, {});
    assert.equal(again.status, 409);
    const resolveAgain = await srv.api(t.aliceToken, "POST", `/api/v1/elicitations/${elId}/resolve`, {
      splitPlan: [
        { memberId: t.bobId, scope: "a" },
        { memberId: t.linId, scope: "b" },
      ],
    });
    assert.equal(resolveAgain.status, 409, "re-resolving must not spawn duplicate sub-requests");

    // S14: dismissed draft cannot be approved afterwards.
    const agent = await registerAgent(srv, t.bobToken, { name: "Bob 的 Codex" });
    const eng = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "支付回调签名校验",
      track: "engineering",
      ownerMemberIds: [t.bobId],
    });
    const act = await srv.api(agent.token, "POST", `/api/v1/nodes/${eng.id}/agent-action`, {
      actionType: "reply",
      replyBody: "完成签名校验",
      marksNodeComplete: true,
      confidence: 0.96,
      baseThreadVersion: eng.threadVersion,
    });
    assert.equal(act.json.status, "pending_owner_preflight");
    const draftId = act.json.draft.id as string;
    const dismiss = await srv.api(t.bobToken, "POST", `/api/v1/drafts/${draftId}/decision`, {
      decision: "dismiss",
    });
    assert.equal(dismiss.status, 200);
    const approve = await srv.api(t.bobToken, "POST", `/api/v1/drafts/${draftId}/decision`, {
      decision: "approve",
    });
    assert.equal(approve.status, 409);
    assert.equal(
      srv.store.listThreadItemsForNode(eng.id).filter((i) => i.kind === "reply").length,
      0,
      "dismissed draft must never be published",
    );
  } finally {
    await srv.close();
  }
});

test("S16: failed bootstrap / join leave no orphan rows", async () => {
  const srv = await startServer();
  try {
    const bad = await srv.api(undefined, "POST", "/api/v1/auth/bootstrap", {
      workspaceName: "坏的初始化",
      displayName: "Alice",
      email: "alice@team.test",
      password: "123",
    });
    assert.equal(bad.status, 400);
    assert.equal(srv.store.listWorkspaces().length, 0);
    assert.equal(srv.store.listMembers().length, 0);

    const t = await setupTeam(srv);
    assert.equal(srv.store.listWorkspaces().length, 1, "retry must not create a second workspace");

    const membersBefore = srv.store.listMembers().length;
    const usedBefore = srv.store.getInvite(t.inviteCode)!.usedCount;
    const badJoin = await srv.api(undefined, "POST", "/api/v1/auth/join", {
      inviteCode: t.inviteCode,
      email: "short@team.test",
      password: "12",
      displayName: "短密码",
    });
    assert.equal(badJoin.status, 400);
    assert.equal(srv.store.listMembers().length, membersBefore);
    assert.equal(srv.store.getInvite(t.inviteCode)!.usedCount, usedBefore);

    // Transaction helper rolls back on error.
    assert.throws(() =>
      srv.store.transaction(() => {
        srv.store.upsertWorkspace({
          id: "ws_rollback",
          name: "x",
          slug: "x",
          description: "",
          createdAt: new Date().toISOString(),
        });
        throw new Error("boom");
      }),
    );
    assert.equal(srv.store.getWorkspace("ws_rollback"), undefined);
  } finally {
    await srv.close();
  }
});

test("S18: request bodies above 1 MB are rejected with 413", async () => {
  const srv = await startServer();
  try {
    const big = JSON.stringify({ email: "a@b.c", password: "x".repeat(1024 * 1024 + 10) });
    let status = 0;
    try {
      const res = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: big,
      });
      status = res.status;
      await res.body?.cancel();
    } catch (err) {
      assert.fail(`expected a 413 response, got ${String(err)}`);
    }
    assert.equal(status, 413);
    // Server keeps serving afterwards.
    const health = await fetch(`${srv.baseUrl}/health`);
    assert.equal(health.status, 200);
  } finally {
    await srv.close();
  }
});

test("S19: spoofed X-Forwarded-For does not bypass rate limiting; limiter prunes stale keys", async () => {
  const srv = await startServer({ disableRateLimit: false, trustProxy: false });
  try {
    let lastStatus = 0;
    for (let i = 0; i < 31; i++) {
      const res = await fetch(`${srv.baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `10.9.${i}.1` },
        body: JSON.stringify({ email: "nobody@team.test", password: "wrongpass" }),
      });
      lastStatus = res.status;
      await res.body?.cancel();
    }
    assert.equal(lastStatus, 429);
  } finally {
    await srv.close();
  }

  const limiter = new SlidingWindowRateLimiter({ maxAttempts: 5, windowMs: 1000 });
  limiter.checkAndRecord("a");
  limiter.checkAndRecord("b");
  assert.equal(limiter.size, 2);
  limiter.prune(Date.now() + 5000);
  assert.equal(limiter.size, 0);
});

test("S8 + S9 + S25: MCP tools use the validated project; inbox honours owner_private; no self-conflict", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const agent = await registerAgent(srv, t.bobToken, { name: "Bob 的 Codex" });
    const n = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "订单导出接口",
      track: "engineering",
      ownerMemberIds: [t.bobId],
    });
    const auth = { memberId: t.bobId, agentId: agent.id, principalKind: "agent_token" as const };

    // S8: args.projectId that disagrees with nodeId's project is rejected.
    assert.throws(
      () =>
        srv.service.executeMcpTool(
          "rossy_read_feed",
          { projectId: t.privateProjectId, nodeId: n.id },
          auth,
        ),
      (err: Error & { statusCode?: number }) => err.statusCode === 400,
    );
    // S8: Bob cannot read the private project's feed via MCP.
    assert.throws(
      () => srv.service.executeMcpTool("rossy_read_feed", { projectId: t.privateProjectId }, auth),
      (err: Error & { statusCode?: number }) => err.statusCode === 403,
    );

    // S9: create a private draft, then narrow scopes -> inbox hides drafts.
    const act = await srv.api(agent.token, "POST", `/api/v1/nodes/${n.id}/agent-action`, {
      actionType: "reply",
      replyBody: "导出接口完成",
      marksNodeComplete: true,
      confidence: 0.96,
      baseThreadVersion: n.threadVersion,
    });
    assert.equal(act.json.status, "pending_owner_preflight");
    const fullInbox = srv.service.executeMcpTool("rossy_get_my_inbox", {}, auth) as Json;
    assert.equal(fullInbox.pendingOwnerDrafts.length, 1);
    srv.service.updateAgentPermissions(agent.id, { scopes: ["read", "write_collab"] });
    const narrowInbox = srv.service.executeMcpTool("rossy_get_my_inbox", {}, auth) as Json;
    assert.equal(narrowInbox.pendingOwnerDrafts.length, 0);

    // S25: previewing my own changed files does not conflict with my own worktree.
    srv.service.upsertWorktreeTelemetry({
      agentId: agent.id,
      ownerMemberId: t.bobId,
      nodeId: n.id,
      repoName: "core",
      branch: "feat/export",
      worktreePath: "/tmp/core",
      changedFiles: ["src/export.ts"],
      testStatus: "unknown",
      updatedAt: new Date().toISOString(),
    });
    const conflicts = srv.service.executeMcpTool(
      "rossy_check_file_conflicts",
      { projectId: t.sharedProjectId, repoName: "core", changedFiles: ["src/export.ts"] },
      auth,
    ) as unknown[];
    assert.equal(conflicts.length, 0);
  } finally {
    await srv.close();
  }
});

test("S17 + S24 + S21 + S22 + S23 + S26: hop guard, cosmetic position, snapshot scoping, SSE ids, hidden deps, demo fallback", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const agent = await registerAgent(srv, t.bobToken, {
      name: "Bob Webhook Agent",
      webhookUrl: "https://hooks.example.com/bob-secret-path",
    });
    const n = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "社群活动排期",
      ownerMemberIds: [t.bobId],
    });

    // S17: replying to a deep (agent-generated) request escalates even if client says depth 0.
    const deep = srv.service.createRequest({
      nodeId: n.id,
      authorMemberId: t.aliceId,
      body: "深层接力请求",
      targetMemberIds: [t.bobId],
      chainDepth: 2,
    });
    const fresh = srv.store.getNode(n.id)!;
    const act = await srv.api(agent.token, "POST", `/api/v1/nodes/${n.id}/agent-action`, {
      actionType: "reply",
      inReplyToRequestId: deep.request!.requestId,
      replyBody: "已排期",
      confidence: 0.99,
      chainDepth: 0,
      baseThreadVersion: fresh.threadVersion,
    });
    assert.equal(act.json.status, "pending_owner_preflight");

    // S24: dragging does not touch updatedAt.
    const before = srv.store.getNode(n.id)!.updatedAt;
    await sleep(5);
    const pos = await srv.api(t.bobToken, "PATCH", `/api/v1/nodes/${n.id}/position`, {
      posX: 500,
      posY: 600,
    });
    assert.equal(pos.status, 200);
    assert.equal(srv.store.getNode(n.id)!.updatedAt, before);
    assert.equal(srv.store.getNode(n.id)!.posX, 500);

    // S21: Lin's snapshot hides Bob's webhookUrl and only carries this project's audit logs.
    await srv.api(agent.token, "POST", "/api/v1/mcp/tools/rossy_list_projects_and_nodes", {});
    const linSnap = await srv.api(t.linToken, "GET", `/api/v1/projects/${t.sharedProjectId}/snapshot`);
    assert.equal(linSnap.status, 200);
    const bobAgentInSnap = (linSnap.json.agents as Json[]).find((a) => a.id === agent.id);
    assert.ok(bobAgentInSnap);
    assert.equal(bobAgentInSnap.webhookUrl, undefined);
    assert.ok(!JSON.stringify(linSnap.json).includes("bob-secret-path"));
    for (const log of linSnap.json.recentAuditLogs as Json[]) {
      assert.equal(log.memberId, t.linId);
    }
    const bobSnap = await srv.api(t.bobToken, "GET", `/api/v1/projects/${t.sharedProjectId}/snapshot`);
    const ownAgent = (bobSnap.json.agents as Json[]).find((a) => a.id === agent.id);
    assert.equal(ownAgent?.webhookUrl, "https://hooks.example.com/bob-secret-path");

    // S23: a dependency hidden from the viewer must not leak its id in reasons.
    const grp = await srv.api(t.bobToken, "POST", `/api/v1/projects/${t.sharedProjectId}/groups`, {
      name: "Bob 私密小组",
    });
    const hidden = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "小组内部依赖项",
      ownerMemberIds: [t.bobId],
      groupIds: [grp.json.group.id],
      groupVisibility: "group_only",
    });
    const dependent = await createNode(srv, t.linToken, {
      projectId: t.sharedProjectId,
      title: "依赖隐藏节点的公开项",
      dependsOn: [hidden.id],
    });
    const linSnap2 = await srv.api(t.linToken, "GET", `/api/v1/projects/${t.sharedProjectId}/snapshot`);
    const dep = (linSnap2.json.nodes as Json[]).find((x) => x.id === dependent.id)!;
    assert.ok(!JSON.stringify(dep.derivedState).includes(hidden.id), "hidden node id must not leak");
    assert.ok(!(linSnap2.json.nodes as Json[]).some((x) => x.id === hidden.id));

    // S22: a reconnect with the same id is not torn down by the old connection's close.
    const hub = new RealtimeHub();
    const writes: string[] = [];
    const fakeRes = (tag: string) =>
      ({ write: (chunk: string) => writes.push(`${tag}:${chunk}`), end: () => {} }) as never;
    const removeOld = hub.addClient({ id: "same", protocol: "rossy", res: fakeRes("old") });
    hub.addClient({ id: "same", protocol: "rossy", res: fakeRes("new") });
    removeOld();
    hub.broadcast({ event: "ping.test", data: {} });
    assert.ok(writes.some((w) => w.startsWith("new:")), "new connection still registered");
    hub.close();
  } finally {
    await srv.close();
  }

  // S26: demo mode with an empty workspace no longer falls back to a hard-coded "m_bob".
  const demo = await startServer({ authMode: "demo" });
  try {
    const res = await demo.api(undefined, "GET", "/api/v1/projects");
    assert.equal(res.status, 401);
  } finally {
    await demo.close();
  }
});

// ---- Follow-ups from the independent review of the fixes ----

test("Follow-up: report_progress worktree payload cannot override identity / node", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const agent = await registerAgent(srv, t.linToken, { name: "Lin 的 Codex" });
    const shared = await createNode(srv, t.linToken, { projectId: t.sharedProjectId, title: "可见节点" });
    const priv = await createNode(srv, t.aliceToken, { projectId: t.privateProjectId, title: "机密节点" });
    const auth = { memberId: t.linId, agentId: agent.id, principalKind: "agent_token" as const };
    srv.service.executeMcpTool(
      "rossy_report_progress",
      {
        nodeId: shared.id,
        completionPercent: 10,
        summary: "进展",
        worktree: {
          nodeId: priv.id,
          agentId: "ag_spoof",
          ownerMemberId: t.aliceId,
          repoName: "core",
          branch: "feat/x",
          worktreePath: "/tmp/x",
          changedFiles: ["a.ts"],
          testStatus: "unknown",
        },
      },
      auth,
    );
    assert.equal(srv.store.listWorktreesForProject(t.privateProjectId).length, 0);
    const [wt] = srv.store.listWorktreesForProject(t.sharedProjectId);
    assert.equal(wt?.nodeId, shared.id);
    assert.equal(wt?.agentId, agent.id);
    assert.equal(wt?.ownerMemberId, t.linId);
  } finally {
    await srv.close();
  }
});

test("Follow-up: inReplyToRequestId must belong to the target node; MCP checks every referenced node", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const agent = await registerAgent(srv, t.linToken, { name: "Lin 的 Codex" });
    const shared = await createNode(srv, t.linToken, { projectId: t.sharedProjectId, title: "可见节点" });
    const priv = await createNode(srv, t.aliceToken, { projectId: t.privateProjectId, title: "机密节点" });
    const req = await srv.api(t.aliceToken, "POST", `/api/v1/nodes/${priv.id}/requests`, {
      body: "机密请求",
      targetMemberIds: [t.aliceId],
    });
    assert.equal(req.status, 201);
    const privRequestId = req.json.item.request.requestId as string;

    const act = await srv.api(agent.token, "POST", `/api/v1/nodes/${shared.id}/agent-action`, {
      actionType: "reply",
      replyBody: "顺手关掉",
      inReplyToRequestId: privRequestId,
      confidence: 0.99,
      baseThreadVersion: shared.threadVersion,
    });
    assert.equal(act.status, 400, JSON.stringify(act.json));
    const still = srv.store.findRequestThreadItem(privRequestId);
    assert.notEqual(still?.request?.status, "resolved");

    // group_only node in the SAME project, referenced as existingSubNodeId via MCP.
    const grp = await srv.api(t.bobToken, "POST", `/api/v1/projects/${t.sharedProjectId}/groups`, {
      name: "Bob 私密小组",
    });
    const hidden = await createNode(srv, t.bobToken, {
      projectId: t.sharedProjectId,
      title: "小组内部事项",
      ownerMemberIds: [t.bobId],
      groupIds: [grp.json.group.id],
      groupVisibility: "group_only",
    });
    const auth = { memberId: t.linId, agentId: agent.id, principalKind: "agent_token" as const };
    assert.throws(
      () =>
        srv.service.executeMcpTool(
          "rossy_create_or_link_subrequest",
          { parentNodeId: shared.id, existingSubNodeId: hidden.id },
          auth,
        ),
      (err: Error & { statusCode?: number }) => err.statusCode === 403 || err.statusCode === 404,
    );
  } finally {
    await srv.close();
  }
});

test("Follow-up: cross-project references are rejected; local_<self> pseudo agent is accepted", async () => {
  const srv = await startServer();
  try {
    const t = await setupTeam(srv);
    const priv = await createNode(srv, t.aliceToken, { projectId: t.privateProjectId, title: "机密节点" });
    const privReq = await srv.api(t.aliceToken, "POST", `/api/v1/nodes/${priv.id}/requests`, {
      body: "机密请求",
    });
    const privRequestId = privReq.json.item.request.requestId as string;

    const badDep = await srv.api(t.aliceToken, "POST", "/api/v1/nodes", {
      projectId: t.sharedProjectId,
      title: "依赖外部项目",
      track: "general",
      dependsOn: [priv.id],
    });
    assert.equal(badDep.status, 400);

    const shared = await createNode(srv, t.bobToken, { projectId: t.sharedProjectId, title: "共享节点" });
    const badReq = await srv.api(t.bobToken, "POST", `/api/v1/nodes/${shared.id}/requests`, {
      body: "挂到别的项目",
      primaryParentRequestId: privRequestId,
    });
    assert.equal(badReq.status, 400);

    // Human without an agent reports a worktree as local_<self>: accepted.
    const wt = await srv.api(t.bobToken, "POST", "/api/v1/worktrees", {
      agentId: `local_${t.bobId}`,
      nodeId: shared.id,
      repoName: "core",
      branch: "feat/y",
      worktreePath: "/tmp/y",
      changedFiles: ["b.ts"],
      testStatus: "unknown",
    });
    assert.ok(wt.status < 300, JSON.stringify(wt.json));
    // ...but not someone else's pseudo id.
    const spoof = await srv.api(t.bobToken, "POST", "/api/v1/worktrees", {
      agentId: `local_${t.linId}`,
      nodeId: shared.id,
      repoName: "core",
      branch: "feat/z",
      worktreePath: "/tmp/z",
      changedFiles: ["c.ts"],
      testStatus: "unknown",
    });
    assert.ok(spoof.status >= 400);
  } finally {
    await srv.close();
  }
});

test("Follow-up: webhook URL policy blocks IPv6 forms with embedded private IPv4", () => {
  const P = { allowPrivateHosts: false };
  for (const u of [
    "http://[::7f00:1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://[2002:7f00:1::]/",
    "http://[::ffff:0:7f00:1]/",
  ]) {
    assert.ok(validateWebhookUrl(u, P), `${u} should be blocked`);
  }
  assert.equal(validateWebhookUrl("https://[2606:4700::1111]/", P), null);
});
