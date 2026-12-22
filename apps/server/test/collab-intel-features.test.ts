import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  deriveAgentSessionState,
  findFileLeaseConflicts,
  globMatchesPath,
  patternsMayOverlap,
} from "../../../packages/protocol/src/index.ts";
import { buildInjectedContext } from "../../../packages/mcp-server/src/hook.ts";
import { computeLineDiff } from "../../desktop/src/utils/textDiff.ts";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startTestServer() {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    triageWindowMs: 200,
  });
  const server = createRossyHttpServer(service);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    store,
    realtime,
    service,
    server,
    baseUrl,
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  path: string,
  opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; data: T; headers: Headers }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method ?? "GET",
    headers: {
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data, headers: res.headers };
}

async function setupTeamFixture(srv: Awaited<ReturnType<typeof startTestServer>>) {
  const boot = await apiJson<{
    sessionToken: string;
    user: { member: { id: string }; workspace: { id: string } };
  }>(srv.baseUrl, "/api/v1/auth/bootstrap", {
    method: "POST",
    body: {
      workspaceName: "Intel Test Team",
      email: "alice@intel.test",
      displayName: "Alice",
      password: "Password123!",
    },
  });
  assert.equal(boot.status, 201);
  const aliceToken = boot.data.sessionToken;
  const aliceId = boot.data.user.member.id;

  const projRes = await apiJson<{ project: { id: string } }>(srv.baseUrl, "/api/v1/projects", {
    method: "POST",
    token: aliceToken,
    body: { name: "Rossy Next", description: "Collab Intel test project" },
  });
  assert.equal(projRes.status, 201);
  const projectId = projRes.data.project.id;

  const invRes = await apiJson<{ invite: { code: string } }>(
    srv.baseUrl,
    "/api/v1/workspace/invites",
    {
      method: "POST",
      token: aliceToken,
      body: { role: "member", projectIds: [projectId], maxUses: 5 },
    },
  );
  assert.equal(invRes.status, 201);

  const bobJoin = await apiJson<{
    sessionToken: string;
    user: { member: { id: string } };
  }>(srv.baseUrl, "/api/v1/auth/join", {
    method: "POST",
    body: {
      inviteCode: invRes.data.invite.code,
      email: "bob@intel.test",
      displayName: "Bob",
      password: "Password123!",
    },
  });
  assert.equal(bobJoin.status, 201);
  const bobToken = bobJoin.data.sessionToken;
  const bobId = bobJoin.data.user.member.id;

  const aliceAgentRes = await apiJson<{ agent: { id: string; token: string } }>(
    srv.baseUrl,
    "/api/v1/agents",
    {
      method: "POST",
      token: aliceToken,
      body: { name: "Alice Antigravity", kind: "antigravity", ownerMemberId: aliceId },
    },
  );
  assert.equal(aliceAgentRes.status, 201);

  const bobAgentRes = await apiJson<{ agent: { id: string; token: string } }>(
    srv.baseUrl,
    "/api/v1/agents",
    {
      method: "POST",
      token: bobToken,
      body: { name: "Bob Codex", kind: "codex", ownerMemberId: bobId },
    },
  );
  assert.equal(bobAgentRes.status, 201);

  const nodeARes = await apiJson<{ node: { id: string } }>(srv.baseUrl, "/api/v1/nodes", {
    method: "POST",
    token: aliceToken,
    body: {
      projectId,
      title: "后端鉴权重构",
      description: "统一 token_hash 落库与鉴权",
      track: "engineering",
      ownerMemberIds: [aliceId],
    },
  });
  const nodeBRes = await apiJson<{ node: { id: string } }>(srv.baseUrl, "/api/v1/nodes", {
    method: "POST",
    token: bobToken,
    body: {
      projectId,
      title: "前端接口联调",
      description: "对接新版鉴权 API",
      track: "engineering",
      ownerMemberIds: [bobId],
      dependsOn: [nodeARes.data.node.id],
    },
  });

  return {
    aliceToken,
    aliceId,
    bobToken,
    bobId,
    aliceAgentId: aliceAgentRes.data.agent.id,
    aliceAgentToken: aliceAgentRes.data.agent.token,
    bobAgentId: bobAgentRes.data.agent.id,
    bobAgentToken: bobAgentRes.data.agent.token,
    projectId,
    nodeAId: nodeARes.data.node.id,
    nodeBId: nodeBRes.data.node.id,
  };
}

test("Feature 1: Advisory File & Glob Leases detect overlaps before edits & integrate with conflict checks", async () => {
  assert.equal(globMatchesPath("packages/protocol/**", "packages/protocol/src/types.ts"), true);
  assert.equal(globMatchesPath("apps/server/src/*.ts", "apps/server/src/store.ts"), true);
  assert.equal(globMatchesPath("apps/server/src/*.ts", "apps/server/src/services/mcp.ts"), false);
  assert.equal(patternsMayOverlap("packages/protocol/**", "packages/protocol/src/types.ts"), true);
  assert.equal(patternsMayOverlap("apps/server/src/store.ts", "apps/desktop/src/App.tsx"), false);

  const srv = await startTestServer();
  try {
    const f = await setupTeamFixture(srv);

    // Alice's agent reserves shared protocol + store files via MCP
    const reserveA = srv.service.executeMcpTool(
      "rossy_reserve_files",
      {
        nodeId: f.nodeAId,
        patterns: ["apps/server/src/store.ts", "packages/protocol/**"],
        reason: "迁移 token_hash",
        ttlMinutes: 45,
      },
      { memberId: f.aliceId, agentId: f.aliceAgentId, principalKind: "agent_token" },
    ) as { lease: { id: string }; conflicts: unknown[] };
    assert.equal(reserveA.conflicts.length, 0);

    // Bob's agent tries to reserve an overlapping file -> receives pre-edit collision warning
    const reserveB = srv.service.executeMcpTool(
      "rossy_reserve_files",
      {
        nodeId: f.nodeBId,
        patterns: ["packages/protocol/src/types.ts"],
        reason: "新增前端类型",
        ttlMinutes: 30,
      },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as { lease: { id: string }; conflicts: Array<{ existingLeaseId: string }> };
    assert.equal(reserveB.conflicts.length, 1);
    assert.equal(reserveB.conflicts[0]!.existingLeaseId, reserveA.lease.id);

    // rossy_check_file_conflicts also surfaces active leases held by other members
    const check = srv.service.executeMcpTool(
      "rossy_check_file_conflicts",
      {
        projectId: f.projectId,
        repoName: "Rossy",
        changedFiles: ["apps/server/src/store.ts"],
      },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as Array<{ severity: string; filePath: string }>;
    assert.equal(check.length, 1);
    assert.equal(check[0]!.severity, "high");

    // Bob cannot release Alice's lease (403)
    const forbiddenRelease = await apiJson(
      srv.baseUrl,
      `/api/v1/file-leases/${reserveA.lease.id}/release`,
      { method: "POST", token: f.bobToken, body: {} },
    );
    assert.equal(forbiddenRelease.status, 403);

    // Alice releases her lease via MCP -> check_file_conflicts returns 0 collisions
    const rel = srv.service.executeMcpTool(
      "rossy_release_file_leases",
      { leaseId: reserveA.lease.id },
      { memberId: f.aliceId, agentId: f.aliceAgentId, principalKind: "agent_token" },
    ) as { releasedCount: number };
    assert.equal(rel.releasedCount, 1);

    const afterCheck = srv.service.executeMcpTool(
      "rossy_check_file_conflicts",
      {
        projectId: f.projectId,
        repoName: "Rossy",
        changedFiles: ["apps/server/src/store.ts"],
      },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as unknown[];
    assert.equal(afterCheck.length, 0);

    // Sanity check pure function skips expired leases
    const expiredConflicts = findFileLeaseConflicts(
      ["apps/server/src/store.ts"],
      [
        {
          id: "lease_old",
          workspaceId: "ws",
          projectId: f.projectId,
          nodeId: f.nodeAId,
          holderMemberId: f.aliceId,
          patterns: ["apps/server/src/store.ts"],
          reason: "old",
          exclusive: true,
          createdAt: "2020-01-01T00:00:00.000Z",
          expiresAt: "2020-01-01T00:30:00.000Z",
        },
      ],
      f.bobId,
    );
    assert.equal(expiredConflicts.length, 0);
  } finally {
    await srv.close();
  }
});

test("Feature 2 + 3 + 4: Team Lore, Live Agent Sessions, Mid-Flight Steering Piggyback, Diff & Hook Injection", async () => {
  // Verify pure v1 -> v2 Line Diff engine (Feature 4)
  const diff = computeLineDiff(
    "# Auth API\n- field: token\n- header: Authorization\n",
    "# Auth API\n- field: tokenHash\n- header: Authorization\n- status: 304\n",
  );
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 1);
  assert.ok(diff.lines.some((l) => l.kind === "remove" && l.text.includes("token")));
  assert.ok(diff.lines.some((l) => l.kind === "add" && l.text.includes("tokenHash")));

  // Verify stale session derivation (>15m old active heartbeat -> stale)
  const staleState = deriveAgentSessionState(
    { state: "active", lastHeartbeatAt: new Date(Date.now() - 20 * 60_000).toISOString() },
    Date.now(),
  );
  assert.equal(staleState, "stale");

  const srv = await startTestServer();
  try {
    const f = await setupTeamFixture(srv);

    // Feature 2: Alice records scoped Team Lore rule
    const loreCreate = await apiJson<{ entry: { id: string; version: number } }>(
      srv.baseUrl,
      `/api/v1/projects/${f.projectId}/lore`,
      {
        method: "POST",
        token: f.aliceToken,
        body: {
          title: "Token 落库红线",
          body: "禁止在 SQLite 落库明文 token，必须计算 SHA-256 写入 token_hash。",
          category: "pitfall",
          scopeGlobs: ["apps/server/**"],
          sourceNodeId: f.nodeAId,
          pinned: true,
        },
      },
    );
    assert.equal(loreCreate.status, 201);
    const loreId = loreCreate.data.entry.id;

    // Agent token cannot DELETE lore (human_only guard)
    const agentDelLore = await apiJson(
      srv.baseUrl,
      `/api/v1/projects/${f.projectId}/lore/${loreId}`,
      { method: "DELETE", token: f.bobAgentToken },
    );
    assert.equal(agentDelLore.status, 403);

    // Bob's Agent reads scoped lore via MCP & inbox
    const loreRes = srv.service.executeMcpTool(
      "rossy_list_project_lore",
      { projectId: f.projectId, contextPaths: ["apps/server/src/auth.ts"] },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as { entries: Array<{ id: string }> };
    assert.equal(loreRes.entries.length, 1);
    assert.equal(loreRes.entries[0]!.id, loreId);

    // Feature 3: Bob's Agent starts a Live Session & proposes an execution plan
    const sessUpdate = srv.service.executeMcpTool(
      "rossy_update_agent_session",
      {
        nodeId: f.nodeBId,
        state: "active",
        currentStep: "正在对接 /api/v1/auth 接口",
        planSummary: "1. 更新 api.ts 请求头\n2. 补齐 401 重试逻辑",
        plannedFiles: ["apps/desktop/src/api.ts"],
      },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as { session: { id: string; planStatus: string }; pendingSteeringDirectives: unknown[] };
    assert.equal(sessUpdate.session.planStatus, "proposed");
    assert.equal(sessUpdate.pendingSteeringDirectives.length, 0);

    // Agent token cannot review its own plan or issue steering (human_only)
    const agentReview = await apiJson(
      srv.baseUrl,
      `/api/v1/nodes/${f.nodeBId}/agent-session/plan-review`,
      {
        method: "POST",
        token: f.bobAgentToken,
        body: { sessionId: sessUpdate.session.id, decision: "approved" },
      },
    );
    assert.equal(agentReview.status, 403);

    // Alice requests plan change -> automatically queues an urgent mid-flight steering directive
    const planRev = await apiJson<{
      session: { planStatus: string };
      steeringDirective?: { id: string; priority: string };
    }>(srv.baseUrl, `/api/v1/nodes/${f.nodeBId}/agent-session/plan-review`, {
      method: "POST",
      token: f.aliceToken,
      body: {
        sessionId: sessUpdate.session.id,
        decision: "changes_requested",
        note: "请同步适配 304 ETag 缓存",
      },
    });
    assert.equal(planRev.status, 200);
    assert.equal(planRev.data.session.planStatus, "changes_requested");
    assert.equal(planRev.data.steeringDirective?.priority, "urgent");

    // Universal Steering Piggyback: Bob's Agent calls ANY normal MCP tool (rossy_read_feed)
    // and IMMEDIATELY receives the pending steering directive!
    const feedRes = srv.service.executeMcpTool(
      "rossy_read_feed",
      { projectId: f.projectId, nodeId: f.nodeBId },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as { pendingSteeringDirectives?: Array<{ id: string; status: string; body: string }> };
    assert.equal(feedRes.pendingSteeringDirectives?.length, 1);
    assert.equal(feedRes.pendingSteeringDirectives![0]!.status, "delivered");
    assert.ok(feedRes.pendingSteeringDirectives![0]!.body.includes("304 ETag"));

    // Bob's Agent acknowledges steering via MCP
    const acked = srv.service.executeMcpTool(
      "rossy_ack_steering",
      { directiveId: feedRes.pendingSteeringDirectives![0]!.id },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as { status: string };
    assert.equal(acked.status, "acknowledged");

    // Feature 4 + Hook Injection: Alice pushes an artifact-line-quoted steering directive
    const artSteer = await apiJson<{ directive: { id: string } }>(
      srv.baseUrl,
      `/api/v1/nodes/${f.nodeBId}/steering`,
      {
        method: "POST",
        token: f.aliceToken,
        body: {
          body: "[文档 api-spec.md v2] 请改用 tokenHash 字段",
          priority: "urgent",
          artifactId: "art_mock_v2",
          artifactVersion: 2,
          quote: "L2 (+): - field: tokenHash",
        },
      },
    );
    assert.equal(artSteer.status, 201);

    // Hook endpoint returns pending steering + matched Team Lore and formats injected prompt cleanly
    const hookPayloadRes = await apiJson<Parameters<typeof buildInjectedContext>[0]>(
      srv.baseUrl,
      `/api/v1/mcp/agent-dispatches/pending?projectId=${f.projectId}`,
      { token: f.bobAgentToken },
    );
    assert.equal(hookPayloadRes.status, 200);
    assert.equal(hookPayloadRes.data.steeringDirectives?.length, 1);
    assert.equal(hookPayloadRes.data.matchedLore?.length, 1);

    const injected = buildInjectedContext(hookPayloadRes.data, new Set());
    assert.ok(injected.text.includes("[Rossy 中途纠偏指令 · 高优先级]"));
    assert.ok(injected.text.includes("tokenHash"));
    assert.ok(injected.text.includes("[Rossy 项目团队约定 (Team Lore)]"));
    assert.ok(injected.text.includes("Token 落库红线"));
  } finally {
    await srv.close();
  }
});

test("Feature 7: Multiplayer Presence preserves 304 ETag & group_only privacy; Efficiency Metrics aggregate accurately without leaking private drafts", async () => {
  const srv = await startTestServer();
  try {
    const f = await setupTeamFixture(srv);

    // Capture baseline Snapshot ETag
    const snap1 = await apiJson(srv.baseUrl, `/api/v1/projects/${f.projectId}/snapshot`, {
      token: f.bobToken,
    });
    assert.equal(snap1.status, 200);
    const etag1 = snap1.headers.get("etag");
    assert.ok(etag1);

    // Alice creates a private group containing ONLY Alice and a group_only node
    const grpRes = await apiJson<{ group: { id: string } }>(
      srv.baseUrl,
      `/api/v1/projects/${f.projectId}/groups`,
      {
        method: "POST",
        token: f.aliceToken,
        body: { name: "Secret Security Group", color: "plum", memberIds: [f.aliceId] },
      },
    );
    assert.equal(grpRes.status, 201);
    const secretNodeRes = await apiJson<{ node: { id: string } }>(srv.baseUrl, "/api/v1/nodes", {
      method: "POST",
      token: f.aliceToken,
      body: {
        projectId: f.projectId,
        title: "机密审计节点",
        description: "仅小组可见",
        track: "engineering",
        ownerMemberIds: [f.aliceId],
        groupIds: [grpRes.data.group.id],
        groupVisibility: "group_only",
      },
    });
    assert.equal(secretNodeRes.status, 201);

    // Refresh Bob's ETag after node creation, then verify presence heartbeats DO NOT bust ETag!
    const snap2 = await apiJson(srv.baseUrl, `/api/v1/projects/${f.projectId}/snapshot`, {
      token: f.bobToken,
    });
    const etag2 = snap2.headers.get("etag")!;

    const hbAlice = await apiJson(srv.baseUrl, `/api/v1/projects/${f.projectId}/presence`, {
      method: "POST",
      token: f.aliceToken,
      body: {
        focusedNodeId: secretNodeRes.data.node.id,
        cursorX: 320,
        cursorY: 180,
        mode: "reviewing",
      },
    });
    assert.equal(hbAlice.status, 200);

    // Bob's conditional GET must still return 304 Not Modified!
    const snap304 = await apiJson(srv.baseUrl, `/api/v1/projects/${f.projectId}/snapshot`, {
      token: f.bobToken,
      headers: { "if-none-match": etag2 },
    });
    assert.equal(snap304.status, 304);

    // Bob queries presence -> sees Alice online, but her hidden group_only focusedNodeId is redacted!
    const bobPres = await apiJson<{
      presence: Array<{ memberId: string; focusedNodeId?: string; cursorX?: number }>;
    }>(srv.baseUrl, `/api/v1/projects/${f.projectId}/presence`, { token: f.bobToken });
    assert.equal(bobPres.status, 200);
    const aliceEntry = bobPres.data.presence.find((p) => p.memberId === f.aliceId);
    assert.ok(aliceEntry);
    assert.equal(aliceEntry!.cursorX, 320);
    assert.equal(aliceEntry!.focusedNodeId, undefined);

    // Generate real collaboration activity for Efficiency Metrics:
    // 1) Bob's Agent submits 2 L2 private drafts on engineering nodeB: 1 approved unedited, 1 dismissed (rework)
    const initialThreadVersion = srv.store.getNode(f.nodeBId)!.threadVersion;
    const draft1 = srv.service.executeMcpTool(
      "rossy_submit_reply",
      {
        nodeId: f.nodeBId,
        body: "已完成第一版联调（私密草稿正文 SECRET_DRAFT_TEXT_XYZ）",
        confidence: 0.92,
        completionPercent: 100,
        marksNodeComplete: true,
        evidence: ["vitest pass"],
        baseThreadVersion: initialThreadVersion,
        idempotencyKey: "k_draft_1",
      },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as { status: string; draft: { id: string } };
    assert.equal(draft1.status, "pending_owner_preflight");

    const draft2 = srv.service.executeMcpTool(
      "rossy_submit_reply",
      {
        nodeId: f.nodeBId,
        body: "草稿二需要返工",
        confidence: 0.65,
        completionPercent: 90,
        marksNodeComplete: true,
        evidence: ["partial test"],
        baseThreadVersion: initialThreadVersion,
        idempotencyKey: "k_draft_2",
      },
      { memberId: f.bobId, agentId: f.bobAgentId, principalKind: "agent_token" },
    ) as { status: string; draft: { id: string } };
    assert.equal(draft2.status, "pending_owner_preflight");

    // Bob approves draft1 unedited, dismisses draft2
    await apiJson(srv.baseUrl, `/api/v1/drafts/${draft1.draft.id}/decision`, {
      method: "POST",
      token: f.bobToken,
      body: { decision: "approve", actorMemberId: f.bobId },
    });
    await apiJson(srv.baseUrl, `/api/v1/drafts/${draft2.draft.id}/decision`, {
      method: "POST",
      token: f.bobToken,
      body: { decision: "dismiss", actorMemberId: f.bobId },
    });

    // Alice queries project efficiency metrics
    const metricsRes = await apiJson<{
      metrics: {
        summary: {
          totalDrafts: number;
          approvedUnedited: number;
          dismissedOrStale: number;
          firstPassApprovalRate: number | null;
          reworkRate: number | null;
          totalMcpCalls: number;
        };
        byAgent: Array<{ agentId: string; totalDrafts: number; firstPassApprovalRate: number | null }>;
        bottleneckNodes: Array<{ nodeId: string; reworkCount: number }>;
      };
    }>(srv.baseUrl, `/api/v1/projects/${f.projectId}/efficiency-metrics?days=30`, {
      token: f.aliceToken,
    });
    assert.equal(metricsRes.status, 200);
    // Strict privacy: private draft text MUST NEVER appear anywhere in metrics response!
    assert.equal(JSON.stringify(metricsRes.data).includes("SECRET_DRAFT_TEXT_XYZ"), false);
    assert.equal(metricsRes.data.metrics.summary.totalDrafts, 2);
    assert.equal(metricsRes.data.metrics.summary.approvedUnedited, 1);
    assert.equal(metricsRes.data.metrics.summary.dismissedOrStale, 1);
    assert.equal(metricsRes.data.metrics.summary.firstPassApprovalRate, 0.5);
    assert.equal(metricsRes.data.metrics.summary.reworkRate, 0.5);
    assert.ok(metricsRes.data.metrics.summary.totalMcpCalls >= 2);
    const bobAgRow = metricsRes.data.metrics.byAgent.find((a) => a.agentId === f.bobAgentId);
    assert.ok(bobAgRow);
    assert.equal(bobAgRow!.totalDrafts, 2);
    assert.equal(bobAgRow!.firstPassApprovalRate, 0.5);
    assert.equal(metricsRes.data.metrics.bottleneckNodes[0]?.nodeId, f.nodeBId);
    assert.equal(metricsRes.data.metrics.bottleneckNodes[0]?.reworkCount, 1);
  } finally {
    await srv.close();
  }
});
