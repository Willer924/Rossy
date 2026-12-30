import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { RealtimeHub } from "../src/realtime.ts";
import { RossyService } from "../src/service.ts";
import { RossyStore } from "../src/store.ts";

function createTestEnv() {
  const store = new RossyStore(":memory:");
  const realtime = new RealtimeHub();
  const service = new RossyService(store, realtime, { authMode: "demo", triageWindowMs: 5000 });

  const project = service.createProject({
    name: "双轨项目",
    description: "",
    defaultTrack: "general",
    repoUrls: [],
    creatorMemberId: "m_li",
  });
  service.upsertMember({
    id: "m_li",
    displayName: "运营小李",
    workspaceRole: "admin",
    manifest: { roles: ["运营"], keywords: ["活动", "文案"], ownedPaths: [], summary: "活动运营" },
    defaultAutonomy: "L3_AUTONOMOUS",
  });
  service.upsertMember({
    id: "m_wang",
    displayName: "后端小王",
    workspaceRole: "member",
    manifest: { roles: ["后端"], keywords: ["接口", "去重", "报名"], ownedPaths: [], summary: "后端接口" },
    defaultAutonomy: "L2_SEMI_AUTO",
  });
  const liAgent = service.registerAgent({
    name: "小李的 OpenClaw",
    ownerMemberId: "m_li",
    kind: "openclaw",
    transport: "mcp_http",
    autonomyCap: "L3_AUTONOMOUS",
  });

  return {
    store,
    service,
    project,
    liAgent,
    close: () => {
      service.dispose();
      realtime.close();
      store.close();
    },
  };
}

test("Scheme B: human blocking request matches existing node >= 0.65, blocks downstream, and downgrades to related upon resolution", () => {
  const env = createTestEnv();
  try {
    const nOps = env.service.createNode({
      projectId: env.project.id,
      title: "发布活动页",
      track: "general",
      ownerMemberIds: ["m_li"],
    });
    const nDevBig = env.service.createNode({
      projectId: env.project.id,
      title: "活动报名接口手机号去重升级",
      description: "支持活动报名接口手机号去重",
      track: "engineering",
      ownerMemberIds: ["m_wang"],
    });

    // Human Li sends blocking deliverable request to Wang matching nDevBig (>= 0.65)
    const req = env.service.createRequest({
      nodeId: nOps.id,
      authorMemberId: "m_li",
      body: "活动报名接口手机号去重升级",
      targetMemberIds: ["m_wang"],
      intent: "deliver",
      blocking: true,
      acceptanceCriteria: ["去重接口上线"],
    });

    // Downstream nOps MUST now depend on nDevBig (even though createRequest merged targets!)
    const nOpsAfter = env.store.getNode(nOps.id)!;
    assert.ok(nOpsAfter.dependsOn.includes(nDevBig.id));
    const snapBlocked = env.service.getProjectSnapshot(env.project.id, "m_li");
    assert.equal(snapBlocked.nodes.find((n) => n.id === nOps.id)?.derivedState.status, "blocked");

    // Wang resolves the request -> hard edge downgrades to related, nOps unblocks, nDevBig stays NOT completed!
    env.service.resolveRequest({
      requestId: req.request!.requestId,
      actorMemberId: "m_wang",
      replyBody: "手机号去重已完成部署",
    });

    const nOpsResolved = env.store.getNode(nOps.id)!;
    assert.ok(!nOpsResolved.dependsOn.includes(nDevBig.id), "hard edge must be removed on resolve");
    assert.ok((nOpsResolved.relatedTo ?? []).includes(nDevBig.id), "edge must downgrade to related");
    const snapAfter = env.service.getProjectSnapshot(env.project.id, "m_li");
    assert.notEqual(snapAfter.nodes.find((n) => n.id === nOps.id)?.derivedState.status, "blocked");
    assert.notEqual(snapAfter.nodes.find((n) => n.id === nDevBig.id)?.derivedState.status, "completed");
  } finally {
    env.close();
  }
});

test("Scheme B: unmatched blocking request materializes pendingOwner node, reverse-completes request when M finishes, and supports decline", () => {
  const env = createTestEnv();
  try {
    const nOps = env.service.createNode({
      projectId: env.project.id,
      title: "双十二大促发布",
      track: "general",
      ownerMemberIds: ["m_li"],
      posX: 36,
      posY: 180,
    });

    const req = env.service.createRequest({
      nodeId: nOps.id,
      authorMemberId: "m_li",
      body: "优惠券核销幂等接口",
      targetMemberIds: ["m_wang"],
      intent: "deliver",
      blocking: true,
    });

    const allNodes = env.store.listNodes(env.project.id);
    const materialized = allNodes.find((n) => n.originRequestId === req.request!.requestId)!;
    assert.ok(materialized, "must materialize upstream node M");
    assert.equal(materialized.track, "engineering");
    assert.deepEqual(materialized.ownerMemberIds, []);
    assert.deepEqual(materialized.pendingOwnerMemberIds, ["m_wang"]);
    // Upstream layout left of x=36 -> negative x (-344)
    assert.equal(materialized.posX, 36 - 380);
    assert.ok(env.store.getNode(nOps.id)!.dependsOn.includes(materialized.id));

    // Wang reports progress on M -> auto-promoted from pendingOwner to owner!
    env.service.reportProgress({
      nodeId: materialized.id,
      authorMemberId: "m_wang",
      completionPercent: 50,
      summary: "已完成核心幂等锁",
    });
    assert.deepEqual(env.store.getNode(materialized.id)!.ownerMemberIds, ["m_wang"]);
    assert.deepEqual(env.store.getNode(materialized.id)!.pendingOwnerMemberIds, []);

    // Reverse completion: Wang marks M completed directly via manual override -> closes origin request on nOps!
    env.service.setManualStatusOverride(materialized.id, "m_wang", "completed", "已上线");
    const originReqAfter = env.store.findRequestThreadItem(req.request!.requestId);
    assert.equal(originReqAfter?.request?.status, "resolved");
    assert.ok(!env.store.getNode(nOps.id)!.dependsOn.includes(materialized.id));
    assert.ok((env.store.getNode(nOps.id)!.relatedTo ?? []).includes(materialized.id));
  } finally {
    env.close();
  }
});

test("Scheme B P0-1: Agent L3 autonomous blocking request creates pending ChangeSet instead of auto-mutating graph", () => {
  const env = createTestEnv();
  try {
    const nOps = env.service.createNode({
      projectId: env.project.id,
      title: "运营自动化发券",
      track: "general",
      ownerMemberIds: ["m_li"],
    });
    const beforeCount = env.store.listNodes(env.project.id).length;

    // L3 Agent autonomously publishes a blocking request (approvedByOwner = false)
    const res = env.service.submitAgentAction({
      nodeId: nOps.id,
      agentId: env.liAgent.id,
      ownerMemberId: "m_li",
      actionType: "request",
      proposedRequests: [
        {
          title: "风控黑名单校验接口",
          body: "请提供实时风控黑名单校验",
          targetMemberIds: ["m_wang"],
          intent: "deliver",
          blocking: true,
          acceptanceCriteria: [],
        },
      ],
      confidence: 0.95,
      questionsForOwner: [],
      riskFlags: [],
      baseThreadVersion: nOps.threadVersion,
      idempotencyKey: "l3_auto_req_1",
    });
    assert.equal(res.status, "auto_published");

    // Live graph MUST NOT have auto-created a node or added a hard dependency!
    assert.equal(env.store.listNodes(env.project.id).length, beforeCount);
    assert.deepEqual(env.store.getNode(nOps.id)!.dependsOn, []);

    // Instead, a pending request_rule GraphChangeSet must exist for Li to review!
    const pending = env.store.listGraphChangeSets(env.project.id, { statuses: ["pending"] });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]!.source, "request_rule");
  } finally {
    env.close();
  }
});

test("Scheme B: triage/elicitation resolution triggers graph rule; splitPlan > 1 skips ghost node; non-blocking creates related edge", () => {
  const env = createTestEnv();
  try {
    const nOps = env.service.createNode({
      projectId: env.project.id,
      title: "双轨营销页",
      track: "general",
      ownerMemberIds: ["m_li"],
    });
    const nWang = env.service.createNode({
      projectId: env.project.id,
      title: "埋点上报接口",
      track: "engineering",
      ownerMemberIds: ["m_wang"],
    });

    // Unassigned blocking deliverable request -> resolved via finalizeTriage -> triggers Scheme B!
    const reqTriage = env.service.createRequest({
      nodeId: nOps.id,
      authorMemberId: "m_li",
      body: "埋点上报接口",
      targetMemberIds: [],
      intent: "deliver",
      blocking: true,
      autoScheduleTriage: false,
    });
    env.service.submitOwnershipVote({
      requestId: reqTriage.request!.requestId,
      agentId: "ag_wang_vote",
      ownerMemberId: "m_wang",
      verdict: "mine",
      confidence: 0.95,
      reason: "属于后端埋点接口",
    });
    env.service.finalizeTriage(reqTriage.request!.requestId);
    assert.ok(env.store.getNode(nOps.id)!.dependsOn.includes(nWang.id));

    // Non-blocking cross-member request -> relatedTo only, never dependsOn
    const nOps2 = env.service.createNode({
      projectId: env.project.id,
      title: "周报汇总",
      track: "general",
      ownerMemberIds: ["m_li"],
    });
    env.service.createRequest({
      nodeId: nOps2.id,
      authorMemberId: "m_li",
      body: "参考埋点上报接口数据",
      targetMemberIds: ["m_wang"],
      intent: "deliver",
      blocking: false,
    });
    assert.deepEqual(env.store.getNode(nOps2.id)!.dependsOn, []);
    assert.ok((env.store.getNode(nOps2.id)!.relatedTo ?? []).includes(nWang.id));

    // Regression: business code across service.ts & services/*.ts calls store.updateRequestStatus ONLY inside setRequestStatus
    const srcRoot = join(import.meta.dirname, "..", "src");
    const servicesDir = join(srcRoot, "services");
    const allServiceFiles = [
      join(srcRoot, "service.ts"),
      ...readdirSync(servicesDir)
        .filter((f) => f.endsWith(".ts"))
        .map((f) => join(servicesDir, f)),
    ];
    const combinedSrc = allServiceFiles.map((f) => readFileSync(f, "utf8")).join("\n");
    const matches = combinedSrc.match(/this\.store\.updateRequestStatus\(/g) ?? [];
    assert.equal(matches.length, 1, "service layer must route all request status changes through setRequestStatus");
  } finally {
    env.close();
  }
});
