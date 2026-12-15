import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRossyHttpServer } from "../src/http.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

async function startStrictServer(options: {
  bootstrapToken?: string;
  webDistDir?: string | null;
} = {}) {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    triageWindowMs: 60_000,
    ...(options.bootstrapToken ? { bootstrapToken: options.bootstrapToken } : {}),
  });
  const server = createRossyHttpServer(service, {
    webDistDir: options.webDistDir ?? null,
    disableRateLimit: true,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    store,
    service,
    close: async () => {
      service.dispose();
      realtime.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

test("Strict cloud auth: bootstrap, invite onboarding, anti-spoofing, strict owner-private draft isolation & multi-admin", async () => {
  const webDir = mkdtempSync(join(tmpdir(), "rossy-web-test-"));
  writeFileSync(join(webDir, "index.html"), "<!doctype html><html><body>Rossy Web OK</body></html>");

  const srv = await startStrictServer({
    bootstrapToken: "secret-boot-token-99",
    webDistDir: webDir,
  });

  try {
    // 0. Web Companion static SPA works without auth; API strictly blocks unauthenticated calls!
    const webRes = await fetch(`${srv.baseUrl}/`);
    assert.equal(webRes.status, 200);
    assert.match(await webRes.text(), /Rossy Web OK/);

    const spoofRes = await fetch(`${srv.baseUrl}/api/v1/projects`, {
      headers: { "x-rossy-member-id": "m_fake_admin" },
    });
    assert.equal(spoofRes.status, 401, "Strict mode must reject spoofed X-Rossy-Member-Id");

    // 1. Auth status shows uninitialized strict workspace (never leaks demo passwords)
    const status0 = (await (await fetch(`${srv.baseUrl}/api/v1/auth/status`)).json()) as {
      authMode: string;
      initialized: boolean;
      requiresBootstrapToken: boolean;
      demoAccounts?: unknown;
    };
    assert.equal(status0.authMode, "strict");
    assert.equal(status0.initialized, false);
    assert.equal(status0.requiresBootstrapToken, true);
    assert.equal(status0.demoAccounts, undefined);

    // 2. Wrong bootstrap token rejected (403); valid token creates Workspace + Admin Alice + initial Project
    const badBoot = await fetch(`${srv.baseUrl}/api/v1/auth/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceName: "云端测试团队",
        displayName: "管理员 Alice",
        email: "alice@cloud.team",
        password: "password123",
        bootstrapToken: "wrong-token",
      }),
    });
    assert.equal(badBoot.status, 403);

    const bootRes = await fetch(`${srv.baseUrl}/api/v1/auth/bootstrap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceName: "云端测试团队",
        initialProjectName: "云端协同上线",
        displayName: "管理员 Alice",
        email: "alice@cloud.team",
        password: "password123",
        bootstrapToken: "secret-boot-token-99",
      }),
    });
    assert.equal(bootRes.status, 201);
    const bootData = (await bootRes.json()) as {
      user: { member: { id: string; workspaceRole: string }; workspace: { id: string } };
      sessionToken: string;
      project: { id: string };
    };
    assert.ok(bootData.sessionToken.startsWith("rsy_usr_"));
    assert.equal(bootData.user.member.workspaceRole, "admin");
    const aliceId = bootData.user.member.id;
    const aliceToken = bootData.sessionToken;
    const projectId = bootData.project.id;

    // 3. Admin creates a limited invite (maxUses=2); Bob & Lin join via real invite codes
    const invRes = await fetch(`${srv.baseUrl}/api/v1/workspace/invites`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        role: "member",
        projectIds: [projectId],
        maxUses: 2,
        expiresInHours: 48,
      }),
    });
    assert.equal(invRes.status, 201);
    const { invite } = (await invRes.json()) as { invite: { code: string } };

    const bobJoin = (await (
      await fetch(`${srv.baseUrl}/api/v1/auth/join`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inviteCode: invite.code,
          email: "bob@cloud.team",
          password: "bobpassword",
          displayName: "成员 Bob",
          keywords: ["后端", "接口"],
        }),
      })
    ).json()) as { user: { member: { id: string; workspaceRole: string } }; sessionToken: string };
    assert.equal(bobJoin.user.member.workspaceRole, "member");
    const bobId = bobJoin.user.member.id;
    const bobToken = bobJoin.sessionToken;

    const linJoin = (await (
      await fetch(`${srv.baseUrl}/api/v1/auth/join`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inviteCode: invite.code,
          email: "lin@cloud.team",
          password: "linpassword",
          displayName: "成员 Lin",
          keywords: ["设计"],
        }),
      })
    ).json()) as { user: { member: { id: string } }; sessionToken: string };
    const linId = linJoin.user.member.id;
    const linToken = linJoin.sessionToken;

    // 3rd join with maxUses=2 must fail (410 Gone)
    const thirdJoin = await fetch(`${srv.baseUrl}/api/v1/auth/join`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inviteCode: invite.code,
        email: "extra@cloud.team",
        password: "extrapassword",
        displayName: "多出来的同学",
      }),
    });
    assert.equal(thirdJoin.status, 410);

    // Non-admin member Bob cannot create workspace invites (403)
    const bobInviteAttempt = await fetch(`${srv.baseUrl}/api/v1/workspace/invites`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({ role: "member" }),
    });
    assert.equal(bobInviteAttempt.status, 403);

    // 4. Strict Owner-Private Draft Isolation:
    // Bob registers his Codex agent -> triggers an L2 engineering PrivateDraft.
    // Even if Alice tries `?viewerMemberId=${bobId}`, server MUST return 0 of Bob's drafts to Alice!
    const bobAgentRes = (await (
      await fetch(`${srv.baseUrl}/api/v1/agents`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bobToken}`,
        },
        body: JSON.stringify({
          name: "Bob 的 Codex",
          kind: "codex",
          transport: "mcp_stdio",
        }),
      })
    ).json()) as { agent: { id: string; token: string } };

    // Bob cannot register or rotate another user's agent; Lin cannot rotate Bob's agent (403)!
    const linRotateBob = await fetch(
      `${srv.baseUrl}/api/v1/agents/${bobAgentRes.agent.id}/rotate-token`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${linToken}` },
      },
    );
    assert.equal(linRotateBob.status, 403);

    const engNodeRes = (await (
      await fetch(`${srv.baseUrl}/api/v1/nodes`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bobToken}`,
        },
        body: JSON.stringify({
          projectId,
          title: "支付回调签名校验",
          track: "engineering",
          priority: "P0",
          dependsOn: [],
          ownerMemberIds: [bobId],
        }),
      })
    ).json()) as { node: { id: string } };

    // Bob's Codex submits completion action -> L2 creates PrivateDraft strictly for Bob
    const actRes = (await (
      await fetch(`${srv.baseUrl}/api/v1/nodes/${engNodeRes.node.id}/agent-action`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bobAgentRes.agent.token}`,
        },
        body: JSON.stringify({
          actionType: "reply",
          replyBody: "签名校验代码与单测已就绪，准备合并。",
          completionPercent: 100,
          marksNodeComplete: true,
          confidence: 0.96,
          baseThreadVersion: 1,
        }),
      })
    ).json()) as { status: string };
    assert.equal(actRes.status, "pending_owner_preflight");

    // Alice tries to peek at Bob's private drafts using spoofed query param -> MUST get []!
    const aliceSnap = (await (
      await fetch(
        `${srv.baseUrl}/api/v1/projects/${projectId}/snapshot?viewerMemberId=${encodeURIComponent(bobId)}`,
        { headers: { authorization: `Bearer ${aliceToken}` } },
      )
    ).json()) as { ownerDrafts: unknown[] };
    assert.equal(aliceSnap.ownerDrafts.length, 0, "Alice must NEVER see Bob's private drafts");

    // Bob logs in with his own real token -> sees his 1 private draft!
    const bobSnap = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/snapshot`, {
        headers: { authorization: `Bearer ${bobToken}` },
      })
    ).json()) as { ownerDrafts: unknown[] };
    assert.equal(bobSnap.ownerDrafts.length, 1, "Bob must see his own private draft");

    // 5. Peer Collaboration Groups (created freely by member Bob, flat peers, group_only visibility + admin oversight!)
    const grpRes = await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/groups`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bobToken}`,
      },
      body: JSON.stringify({
        name: "支付回调联调组",
        description: "Bob 自建的平等协作小组（无组长）",
        color: "terracotta",
        memberIds: [bobId],
      }),
    });
    assert.equal(grpRes.status, 201);
    const { group } = (await grpRes.json()) as { group: { id: string; memberIds: string[] } };
    assert.deepEqual(group.memberIds, [bobId]);

    // Bob creates a group_only node inside his group
    const secretNodeRes = (await (
      await fetch(`${srv.baseUrl}/api/v1/nodes`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${bobToken}`,
        },
        body: JSON.stringify({
          projectId,
          title: "渠道密钥轮换内部核对",
          track: "engineering",
          priority: "P1",
          dependsOn: [],
          ownerMemberIds: [bobId],
          groupIds: [group.id],
          groupVisibility: "group_only",
        }),
      })
    ).json()) as { node: { id: string } };

    // Outsider member Lin CANNOT see the group_only node
    const linSnapBefore = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/snapshot`, {
        headers: { authorization: `Bearer ${linToken}` },
      })
    ).json()) as { nodes: Array<{ id: string }> };
    assert.equal(
      linSnapBefore.nodes.some((n) => n.id === secretNodeRes.node.id),
      false,
      "Non-group member Lin must not see group_only node",
    );

    // Admin Alice ALWAYS retains governance oversight visibility over group_only nodes!
    const aliceSnapOversight = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/snapshot`, {
        headers: { authorization: `Bearer ${aliceToken}` },
      })
    ).json()) as { nodes: Array<{ id: string }> };
    assert.equal(
      aliceSnapOversight.nodes.some((n) => n.id === secretNodeRes.node.id),
      true,
      "Admin Alice must retain oversight visibility over group_only nodes",
    );

    // Lin self-joins the peer group -> now Lin CAN see the group_only node!
    const joinGrpRes = await fetch(`${srv.baseUrl}/api/v1/groups/${group.id}/join`, {
      method: "POST",
      headers: { authorization: `Bearer ${linToken}` },
    });
    assert.equal(joinGrpRes.status, 200);

    const linSnapAfter = (await (
      await fetch(`${srv.baseUrl}/api/v1/projects/${projectId}/snapshot`, {
        headers: { authorization: `Bearer ${linToken}` },
      })
    ).json()) as { nodes: Array<{ id: string }> };
    assert.equal(
      linSnapAfter.nodes.some((n) => n.id === secretNodeRes.node.id),
      true,
      "After joining the peer group, Lin can see group_only node",
    );

    // 6. Multi-Admin Governance & Last-Admin Protection
    const demoteLastAdmin = await fetch(
      `${srv.baseUrl}/api/v1/workspace/members/${aliceId}/role`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${aliceToken}`,
        },
        body: JSON.stringify({ role: "member" }),
      },
    );
    assert.equal(demoteLastAdmin.status, 400, "Cannot demote the last workspace admin");

    // Promote Bob to second admin -> now multiple admins coexist!
    const promoteBob = await fetch(`${srv.baseUrl}/api/v1/workspace/members/${bobId}/role`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ role: "admin" }),
    });
    assert.equal(promoteBob.status, 200);

    // Logout revokes Alice's token immediately (401 on subsequent request)
    const logoutRes = await fetch(`${srv.baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${srv.baseUrl}/api/v1/auth/me`, {
      headers: { authorization: `Bearer ${aliceToken}` },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await srv.close();
    rmSync(webDir, { recursive: true, force: true });
  }
});
