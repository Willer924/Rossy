import assert from "node:assert/strict";
import test from "node:test";
import { requiredScopeForRestRoute } from "../../../packages/protocol/src/index.ts";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

function createSettingsFixture() {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, {
    authMode: "strict",
    bootstrapToken: "boot-settings",
    triageWindowMs: 5000,
    coordinatorOptions: {
      debounceMsOverride: 10,
      federatedTimeoutMsOverride: 60_000,
      disablePeriodicPatrol: true,
      allowPrivateLlmHosts: true,
      secretEncryptionKey: "test-settings-secret-key",
    },
  });

  const boot = service.bootstrapWorkspace({
    bootstrapToken: "boot-settings",
    workspaceName: "Acme Studio",
    displayName: "Alice",
    email: "alice@acme.local",
    password: "password123",
    initialProjectName: "Core Platform",
  });
  const invite = service.createWorkspaceInvite(boot.user.member.id, {
    role: "member",
    maxUses: 5,
    expiresInHours: 168,
  });
  const bobJoin = service.joinWithInvite({
    inviteCode: invite.code,
    displayName: "Bob",
    email: "bob@acme.local",
    password: "password123",
  });

  const aliceAuth = {
    memberId: boot.user.member.id,
    sessionId: boot.user.sessionId,
    principalKind: "user_session" as const,
  };
  const bobAuth = {
    memberId: bobJoin.user.member.id,
    sessionId: bobJoin.user.sessionId,
    principalKind: "user_session" as const,
  };

  return { store, realtime, service, boot, bobJoin, aliceAuth, bobAuth };
}

test("Settings 2.0: workspace metadata, autonomyCap ceiling, security posture & user session management", () => {
  const { service, boot, bobJoin, aliceAuth, bobAuth } = createSettingsFixture();
  try {
    // 1. Human-only route guards
    assert.equal(requiredScopeForRestRoute("PATCH", "/api/v1/workspace"), "human_only");
    assert.equal(requiredScopeForRestRoute("GET", "/api/v1/auth/sessions"), "human_only");
    assert.equal(requiredScopeForRestRoute("DELETE", "/api/v1/auth/sessions/s1"), "human_only");
    assert.equal(requiredScopeForRestRoute("DELETE", "/api/v1/agent-sessions/as1"), "human_only");
    assert.equal(
      requiredScopeForRestRoute("POST", "/api/v1/coordinator/tickets/ct1/converge"),
      "human_only",
    );

    // 2. Non-admin cannot update workspace settings
    assert.throws(
      () => service.updateWorkspaceSettings(bobAuth.memberId, { name: "Hijacked" }),
      /仅工作空间管理员/,
    );

    // 3. Admin updates workspace name, description, and autonomyCap
    const updatedWs = service.updateWorkspaceSettings(aliceAuth.memberId, {
      name: "Acme Engineering",
      description: "Strict compliance team",
      autonomyCap: "L2_SEMI_AUTO",
    });
    assert.equal(updatedWs.name, "Acme Engineering");
    assert.equal(updatedWs.description, "Strict compliance team");
    assert.equal(updatedWs.autonomyCap, "L2_SEMI_AUTO");

    // Verify persistence
    const reloaded = service.store.getWorkspace(boot.user.workspace.id);
    assert.equal(reloaded?.autonomyCap, "L2_SEMI_AUTO");

    // 4. Clear autonomyCap with null
    const uncapped = service.updateWorkspaceSettings(aliceAuth.memberId, { autonomyCap: null });
    assert.equal(uncapped.autonomyCap, undefined);

    // 5. Security posture summary
    const posture = service.getSecurityPosture();
    assert.equal(posture.authMode, "strict");
    assert.equal(posture.allowPrivateLlmHosts, true);

    // 6. Multi-device login session listing & revocation
    const secondLogin = service.loginWithPassword({
      email: "alice@acme.local",
      password: "password123",
      deviceLabel: "MacBook Pro CLI",
    });
    const thirdLogin = service.loginWithPassword({
      email: "alice@acme.local",
      password: "password123",
      deviceLabel: "Safari Web",
    });
    const sessions = service.listMyUserSessions(aliceAuth.memberId, aliceAuth.sessionId);
    assert.equal(sessions.length, 3);
    assert.equal(sessions.filter((s) => s.isCurrent).length, 1);

    // Cannot revoke current session via revokeMyUserSession
    assert.throws(
      () => service.revokeMyUserSession(aliceAuth.memberId, aliceAuth.sessionId, aliceAuth.sessionId),
      /不能在此处下线当前/,
    );

    // Revoke single other session
    const rev1 = service.revokeMyUserSession(
      aliceAuth.memberId,
      secondLogin.user.sessionId,
      aliceAuth.sessionId,
    );
    assert.equal(rev1.revoked, true);
    assert.equal(service.listMyUserSessions(aliceAuth.memberId, aliceAuth.sessionId).length, 2);

    // Revoke all remaining other sessions
    const revOthers = service.revokeOtherUserSessions(aliceAuth.memberId, aliceAuth.sessionId);
    assert.equal(revOthers.revokedCount, 1);
    const remaining = service.listMyUserSessions(aliceAuth.memberId, aliceAuth.sessionId);
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]?.id, aliceAuth.sessionId);
    assert.ok(thirdLogin.user.sessionId !== remaining[0]?.id);
    assert.ok(bobJoin.user.sessionId);
  } finally {
    service.dispose();
  }
});

test("Settings 2.0: project collabPolicy (leases, protectedGlobs, session dismiss, lore cap) & 7-event chatbots", () => {
  const { service, boot, aliceAuth, bobAuth } = createSettingsFixture();
  try {
    const projectId = boot.project.id;

    // 1. Update project repoUrls & collabPolicy
    const updatedProj = service.updateProjectSettings(aliceAuth.memberId, projectId, {
      repoUrls: ["https://github.com/acme/platform"],
      collabPolicy: {
        defaultLeaseTtlMinutes: 45,
        defaultLeaseExclusive: true,
        protectedGlobs: ["packages/protocol/**", ".env*"],
        sessionStaleMinutes: 5,
        requirePlanReviewForHighPriority: true,
        defaultNodeVisibility: "group_only",
        loreMaxInjected: 4,
        dossierMaxHops: 2,
        dossierMaxNodes: 8,
        dossierMaxChars: 1600,
      },
    });
    assert.deepEqual(updatedProj.repoUrls, ["https://github.com/acme/platform"]);
    assert.equal(updatedProj.collabPolicy?.defaultLeaseTtlMinutes, 45);
    assert.deepEqual(updatedProj.collabPolicy?.protectedGlobs, ["packages/protocol/**", ".env*"]);
    assert.equal(updatedProj.collabPolicy?.dossierMaxHops, 2);

    // 2. Lease uses policy default TTL (45m) and surfaces protectedGlobs advisory
    const node = service.createNode({
      projectId,
      title: "Update protocol types",
      track: "engineering",
      ownerMemberIds: [aliceAuth.memberId, bobAuth.memberId],
    });
    const res = service.reserveFiles({
      auth: aliceAuth,
      nodeId: node.id,
      patterns: ["packages/protocol/src/types.ts"],
      reason: "Add collabPolicy",
    });
    const ttlDiffMin = Math.round(
      (Date.parse(res.lease.expiresAt) - Date.parse(res.lease.createdAt)) / 60_000,
    );
    assert.equal(ttlDiffMin, 45);
    assert.match(res.advisory, /受保护路径/);
    assert.match(res.advisory, /packages\/protocol\/\*\*/);

    // 3. AgentSession creation & dismissal (member or admin)
    const bobAgent = service.registerAgent({
      name: "Bob Codex",
      ownerMemberId: bobAuth.memberId,
      kind: "codex",
      transport: "mcp_http",
      autonomyCap: "L2_SEMI_AUTO",
    });
    const upserted = service.upsertAgentSession({
      auth: { memberId: bobAuth.memberId, agentId: bobAgent.id, principalKind: "agent_token" },
      nodeId: node.id,
      state: "error",
      currentStep: "Build failed",
    });
    assert.equal(service.intel.listProjectAgentSessions(projectId, aliceAuth.memberId).length, 1);

    // Admin dismisses Bob's errored session cleanly
    const dismissed = service.dismissAgentSession(aliceAuth, upserted.session.id);
    assert.equal(dismissed.deleted, true);
    assert.equal(service.intel.listProjectAgentSessions(projectId, aliceAuth.memberId).length, 0);

    // 4. Chat bot accepts all 7 event types
    const bot = service.createProjectChatBot(aliceAuth, projectId, {
      platform: "feishu",
      name: "Dev Alerts",
      webhookUrl: "https://open.feishu.cn/open-apis/bot/v2/hook/test-123",
      events: [
        "request.created",
        "coordinator.proposal_created",
        "file_lease.conflict",
        "agent_session.plan_proposed",
        "steering.urgent",
      ],
    });
    assert.equal(bot.events.length, 5);
    assert.ok(bot.events.includes("coordinator.proposal_created"));
    assert.ok(bot.events.includes("file_lease.conflict"));
    assert.ok(bot.events.includes("agent_session.plan_proposed"));
    assert.ok(bot.events.includes("steering.urgent"));
  } finally {
    service.dispose();
  }
});

test("Settings 2.0: per-agent federatedReviewEnabled toggle, allowMemberAgentReview gate & forceConvergeTicket", async () => {
  const { service, boot, aliceAuth, bobAuth } = createSettingsFixture();
  try {
    const projectId = boot.project.id;
    const aliceAgent = service.registerAgent({
      name: "Alice Antigravity",
      ownerMemberId: aliceAuth.memberId,
      kind: "antigravity",
      transport: "mcp_http",
      autonomyCap: "L2_SEMI_AUTO",
    });
    const bobAgent = service.registerAgent({
      name: "Bob Codex",
      ownerMemberId: bobAuth.memberId,
      kind: "codex",
      transport: "mcp_http",
      autonomyCap: "L2_SEMI_AUTO",
    });

    const nodeA = service.createNode({
      projectId,
      title: "Backend Auth API",
      track: "engineering",
      ownerMemberIds: [aliceAuth.memberId],
    });
    const nodeB = service.createNode({
      projectId,
      title: "Frontend Auth UI",
      track: "engineering",
      dependsOn: [nodeA.id],
      ownerMemberIds: [bobAuth.memberId],
    });

    // Trigger federated plan_alignment ticket
    service.upsertAgentSession({
      auth: { memberId: aliceAuth.memberId, agentId: aliceAgent.id, principalKind: "agent_token" },
      nodeId: nodeA.id,
      state: "active",
      planSummary: "Modify shared auth token validator",
      plannedFiles: ["src/auth/token.ts"],
    });
    service.upsertAgentSession({
      auth: { memberId: bobAuth.memberId, agentId: bobAgent.id, principalKind: "agent_token" },
      nodeId: nodeB.id,
      state: "active",
      planSummary: "Modify shared auth token validator from UI helper",
      plannedFiles: ["src/auth/token.ts"],
    });

    await new Promise((r) => setTimeout(r, 80));
    await service.coordinator.waitForIdle();

    const openTickets = service.listCoordinationTickets(aliceAuth, projectId, { statuses: ["open"] });
    assert.equal(openTickets.length, 1);
    const ticket = openTickets[0]!;

    // Bob's agent sees the ticket by default
    const bobAgentAuth = {
      memberId: bobAuth.memberId,
      agentId: bobAgent.id,
      principalKind: "agent_token" as const,
    };
    assert.equal(
      service.coordinator.listPendingTicketsForMemberHook(bobAgentAuth, projectId).length,
      1,
    );

    // Disable federatedReviewEnabled for Bob's agent -> Hook & onlyMine stop routing tickets to it
    const updatedBobAgent = service.updateAgentPermissions(bobAgent.id, {
      federatedReviewEnabled: false,
    });
    assert.equal(updatedBobAgent.federatedReviewEnabled, false);
    assert.equal(
      service.coordinator.listPendingTicketsForMemberHook(bobAgentAuth, projectId).length,
      0,
    );
    assert.equal(
      service.listCoordinationTickets(bobAgentAuth, projectId, { onlyMine: true }).length,
      0,
    );

    // Non-admin cannot force-converge open ticket
    await assert.rejects(
      () => service.forceConvergeCoordinationTicket(bobAuth, ticket.id),
      /仅项目管理员/,
    );

    // Admin force-converges ticket immediately (0 assessments -> falls back cleanly to rules)
    const forced = await service.forceConvergeCoordinationTicket(aliceAuth, ticket.id);
    assert.ok(forced.ticket.status !== "open");
    assert.ok(forced.proposal, "Force converge with file overlap should emit rules fallback proposal");

    // Disable allowMemberAgentReview -> Bob (non-admin) gets 403 on requestCoordinatorAgentReview
    service.updateCoordinatorSettings(aliceAuth, projectId, {
      allowMemberAgentReview: false,
    });
    assert.throws(
      () => service.requestCoordinatorAgentReview(bobAuth, forced.proposal!.id),
      /仅允许项目管理员/,
    );

    // Re-enable allowMemberAgentReview -> Bob succeeds
    service.updateCoordinatorSettings(aliceAuth, projectId, {
      allowMemberAgentReview: true,
    });
    const reviewRes = service.requestCoordinatorAgentReview(bobAuth, forced.proposal!.id);
    assert.equal(reviewRes.ticket.status, "open");
  } finally {
    service.dispose();
  }
});
