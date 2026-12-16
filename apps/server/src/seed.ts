import { DEFAULT_AGENT_SCOPES } from "../../../packages/protocol/src/index.ts";
import { hashPassword } from "./auth.ts";
import type { RossyStore } from "./store.ts";

export const DEMO_DEFAULT_PASSWORD = "rossy123";

export function seedDemoDataIfEmpty(store: RossyStore): void {
  if (store.listProjects().length > 0 || store.countUserAccounts() > 0) {
    return;
  }

  const now = new Date().toISOString();
  const fiftyFourHoursAgo = new Date(Date.now() - 54 * 60 * 60 * 1000).toISOString();
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const twoMinAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  const thirtyDaysLater = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  // 0. Default Workspace
  store.upsertWorkspace({
    id: "ws_rossy_team",
    name: "Rossy 协作工作空间",
    slug: "rossy-team",
    description: "多人 × 多私人 Agent 实时协作演示与研发空间",
    createdAt: oneHourAgo,
  });

  // 1. Project (Multi-Admin supported: m_chen & m_bob)
  store.upsertProject({
    id: "proj_rossy_q1",
    workspaceId: "ws_rossy_team",
    name: "Q1 双轨协作上线计划",
    description:
      "跨职能项目示例：左侧非研发节点由 WorkBuddy / OpenClaw / LangGraph 高自主推进，核心研发节点由 Codex / Antigravity 绑定 Git Worktree 协同。",
    defaultTrack: "engineering",
    maxAutoHops: 2,
    repoUrls: ["git@github.com:team/rossy-core.git"],
    adminMemberIds: ["m_chen", "m_bob"],
    memberIds: [],
    createdAt: oneHourAgo,
  });

  // 2. Members + Real Scrypt User Accounts (admin / member)
  const seedMembers = [
    {
      id: "m_chen",
      displayName: "产品小陈",
      email: "chen@rossy.local",
      workspaceRole: "admin" as const,
      defaultAutonomy: "L3_AUTONOMOUS" as const,
      manifest: {
        roles: ["pm", "product"],
        keywords: ["PRD", "需求", "验收", "规划", "文档"],
        ownedPaths: ["docs/prd/"],
        summary: "负责需求定稿、验收标准与项目节奏",
      },
    },
    {
      id: "m_bob",
      displayName: "后端小王",
      email: "bob@rossy.local",
      workspaceRole: "admin" as const,
      githubLogin: "bob-dev",
      defaultAutonomy: "L3_AUTONOMOUS" as const,
      manifest: {
        roles: ["backend", "api"],
        keywords: ["token", "刷新", "鉴权", "接口", "数据库", "服务端"],
        ownedPaths: ["apps/server/", "packages/protocol/"],
        summary: "负责服务端 API、鉴权刷新与数据一致性",
      },
    },
    {
      id: "m_alice",
      displayName: "前端小李",
      email: "alice@rossy.local",
      workspaceRole: "member" as const,
      githubLogin: "alice-ui",
      defaultAutonomy: "L3_AUTONOMOUS" as const,
      manifest: {
        roles: ["frontend", "desktop", "ui"],
        keywords: ["弹窗", "UI", "样式", "React", "画布", "桌面端"],
        ownedPaths: ["apps/desktop/", "packages/protocol/"],
        summary: "负责桌面端交互、Workflow 画布与组件体验",
      },
    },
    {
      id: "m_zhou",
      displayName: "运营小周",
      email: "zhou@rossy.local",
      workspaceRole: "member" as const,
      defaultAutonomy: "L3_AUTONOMOUS" as const,
      manifest: {
        roles: ["operations", "marketing"],
        keywords: ["宣发", "文案", "发布公告", "社群", "排期"],
        ownedPaths: ["docs/marketing/"],
        summary: "负责宣发文案、上线通知与社群运营",
      },
    },
    {
      id: "m_lin",
      displayName: "调研小林",
      email: "lin@rossy.local",
      workspaceRole: "member" as const,
      defaultAutonomy: "L3_AUTONOMOUS" as const,
      manifest: {
        roles: ["research", "data"],
        keywords: ["竞品", "调研", "数据", "报告", "指标"],
        ownedPaths: ["docs/research/"],
        summary: "负责市场调研、竞品跟踪与上线指标分析",
      },
    },
  ];

  for (const m of seedMembers) {
    store.upsertMember({
      ...m,
      createdAt: oneHourAgo,
    });
    store.upsertUserAccount({
      memberId: m.id,
      email: m.email,
      passwordHash: hashPassword(DEMO_DEFAULT_PASSWORD),
      workspaceId: "ws_rossy_team",
      workspaceRole: m.workspaceRole,
      ...(m.githubLogin ? { githubLogin: m.githubLogin } : {}),
      createdAt: oneHourAgo,
      updatedAt: oneHourAgo,
    });
  }

  // 2.5 Peer Collaboration Groups (Flat peer membership — NO group leader!)
  // Notice m_bob & m_alice belong to 2 overlapping groups so one-person multi-group slicing shines immediately!
  store.upsertGroup({
    id: "grp_auth_sync",
    projectId: "proj_rossy_q1",
    name: "鉴权与接口联调",
    description: "围绕登录超时、Token 宽限期与统一错误码规范的平等协作小组。",
    color: "terracotta",
    memberIds: ["m_bob", "m_alice", "m_chen"],
    createdByMemberId: "m_bob",
    createdAt: oneHourAgo,
    updatedAt: tenMinAgo,
  });
  store.upsertGroup({
    id: "grp_ui_polish",
    projectId: "proj_rossy_q1",
    name: "交互与体验打磨",
    description: "桌面端超时弹窗、暖纸空间地图与实时画布交互体验协作组。",
    color: "slate",
    memberIds: ["m_alice", "m_bob", "m_chen"],
    createdByMemberId: "m_alice",
    createdAt: oneHourAgo,
    updatedAt: twoMinAgo,
  });
  store.upsertGroup({
    id: "grp_launch_ops",
    projectId: "proj_rossy_q1",
    name: "上线宣发与复盘",
    description: "非研发高自主链路：需求定稿、宣发文案、合规确认与竞品指标复盘。",
    color: "sage",
    memberIds: ["m_zhou", "m_chen", "m_lin"],
    createdByMemberId: "m_zhou",
    createdAt: oneHourAgo,
    updatedAt: tenMinAgo,
  });

  // Sample Workspace Invite Code for instant onboarding testing
  store.upsertInvite({
    code: "INV-DEMO-2026",
    workspaceId: "ws_rossy_team",
    role: "member",
    projectIds: ["proj_rossy_q1"],
    maxUses: 50,
    usedCount: 0,
    expiresAt: thirtyDaysLater,
    createdByMemberId: "m_chen",
    createdAt: oneHourAgo,
  });

  // 3. Five First-Class Agents (Codex + Antigravity + WorkBuddy + OpenClaw + LangGraph)
  store.upsertAgent({
    id: "ag_chen_workbuddy",
    name: "小陈的 WorkBuddy",
    ownerMemberId: "m_chen",
    kind: "workbuddy",
    transport: "mcp_stdio",
    autonomyCap: "L3_AUTONOMOUS",
    presence: "online",
    scopes: [...DEFAULT_AGENT_SCOPES],
    allowedProjectIds: [],
    tokenIssuedAt: oneHourAgo,
    token: "rossy_tok_workbuddy_chen",
    lastHeartbeatAt: now,
  });
  store.upsertAgent({
    id: "ag_bob_codex",
    name: "小王的 Codex",
    ownerMemberId: "m_bob",
    kind: "codex",
    transport: "mcp_stdio",
    autonomyCap: "L3_AUTONOMOUS",
    presence: "online",
    scopes: [...DEFAULT_AGENT_SCOPES],
    allowedProjectIds: [],
    tokenIssuedAt: oneHourAgo,
    token: "rossy_tok_codex_bob",
    lastHeartbeatAt: now,
  });
  store.upsertAgent({
    id: "ag_alice_antigravity",
    name: "小李的 Antigravity",
    ownerMemberId: "m_alice",
    kind: "antigravity",
    transport: "mcp_stdio",
    autonomyCap: "L3_AUTONOMOUS",
    presence: "online",
    scopes: [...DEFAULT_AGENT_SCOPES],
    allowedProjectIds: [],
    tokenIssuedAt: oneHourAgo,
    token: "rossy_tok_antigravity_alice",
    lastHeartbeatAt: now,
  });
  store.upsertAgent({
    id: "ag_zhou_openclaw",
    name: "小周的 OpenClaw",
    ownerMemberId: "m_zhou",
    kind: "openclaw",
    transport: "webhook",
    autonomyCap: "L3_AUTONOMOUS",
    presence: "online",
    scopes: ["read", "triage", "write_progress", "write_collab"],
    allowedProjectIds: ["proj_rossy_q1"],
    tokenIssuedAt: oneHourAgo,
    token: "rossy_tok_openclaw_zhou",
    lastHeartbeatAt: now,
  });
  store.upsertAgent({
    id: "ag_lin_langgraph",
    name: "小林的 LangGraph",
    ownerMemberId: "m_lin",
    kind: "langgraph",
    transport: "webhook",
    autonomyCap: "L3_AUTONOMOUS",
    presence: "offline",
    scopes: ["read", "triage", "write_progress"],
    allowedProjectIds: ["proj_rossy_q1"],
    tokenIssuedAt: oneHourAgo,
    token: "rossy_tok_langgraph_lin",
    lastHeartbeatAt: oneHourAgo,
  });

  // 4. Dual-Track Workflow Nodes (with Priority P0-P3 + Tiered Sub-Nodes + Shared DAG)
  store.upsertNode({
    id: "n_prd",
    projectId: "proj_rossy_q1",
    title: "需求定稿与验收标准",
    description: "非研发高自主节点：由 WorkBuddy 汇总评审意见并自动派发下游研发任务。",
    track: "general",
    priority: "P1",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: [],
    dependsOn: [],
    ownerMemberIds: ["m_chen"],
    groupIds: ["grp_launch_ops"],
    groupVisibility: "project",
    artifactRefs: [
      {
        id: "art_prd_v2",
        kind: "doc",
        title: "Q1_登录与协作需求_PRD_v2.md",
        uri: "docs/prd/Q1_PRD_v2.md",
        mimeType: "text/markdown; charset=utf-8",
        provider: "local",
        uploadedByMemberId: "m_chen",
        previewText:
          "# Q1 登录与协作需求 PRD v2\n\n## 核心验收标准\n- Token 刷新支持宽限期，旧客户端平滑兼容不掉线\n- 超时弹窗明确提示剩余重试次数与重新登录入口\n- 统一错误码 `401_GRACE_EXPIRED` 与 `401_REVOKED`\n\n## 隐私合规\n- 登录超时自动续签提示需附带隐私条款跳转链接",
        updatedAt: thirtyMinAgo,
      },
    ],
    threadVersion: 2,
    posX: 25,
    posY: 220,
    createdAt: oneHourAgo,
    updatedAt: thirtyMinAgo,
  });

  store.upsertNode({
    id: "n_api",
    projectId: "proj_rossy_q1",
    title: "Token 刷新宽限期接口",
    description: "研发节点：实现登录超时后的平滑 Token 刷新与宽限期控制。",
    track: "engineering",
    priority: "P0",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: [],
    dependsOn: ["n_prd"],
    ownerMemberIds: ["m_bob"],
    groupIds: ["grp_auth_sync"],
    groupVisibility: "project",
    artifactRefs: [
      {
        id: "art_pr_42",
        kind: "git_pr",
        title: "PR #42 feat/auth-refresh",
        uri: "https://github.com/team/rossy-core/pull/42",
        updatedAt: tenMinAgo,
      },
    ],
    threadVersion: 2,
    posX: 390,
    posY: -35,
    createdAt: oneHourAgo,
    updatedAt: tenMinAgo,
  });

  store.upsertNode({
    id: "n_ui",
    projectId: "proj_rossy_q1",
    title: "超时弹窗与实时画布交互",
    description: "研发节点：优化超时提示弹窗与 Worktree 实时状态展示。",
    track: "engineering",
    priority: "P1",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: [],
    dependsOn: ["n_prd"],
    ownerMemberIds: ["m_alice"],
    groupIds: ["grp_ui_polish"],
    groupVisibility: "project",
    artifactRefs: [],
    threadVersion: 2,
    posX: 390,
    posY: 505,
    createdAt: oneHourAgo,
    updatedAt: twoMinAgo,
  });

  store.upsertNode({
    id: "n_launch",
    projectId: "proj_rossy_q1",
    title: "宣发文案与上线通知",
    description: "非研发高自主节点：待研发节点完成后由 OpenClaw 自动整理更新日志与文案。",
    track: "general",
    priority: "P2",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: [],
    dependsOn: ["n_api", "n_ui"],
    ownerMemberIds: ["m_zhou"],
    groupIds: ["grp_launch_ops"],
    groupVisibility: "project",
    artifactRefs: [
      {
        id: "art_copy",
        kind: "doc",
        title: "上线宣发草稿_v1.md",
        uri: "docs/marketing/launch_v1.md",
        mimeType: "text/markdown; charset=utf-8",
        provider: "local",
        uploadedByMemberId: "m_zhou",
        previewText:
          "# Rossy Q1 协作升级上线公告（草稿 v1）\n\n## 亮点更新\n1. 多人 × 多 Agent 同图实时分工，自动识别文件冲突\n2. 令牌刷新宽限期上线，跨端切换不断连\n3. 非研发成员可直接上传文档、表格并在侧栏即时预览\n\n> 待前置研发节点与隐私合规说明确认后定稿发布。",
        updatedAt: tenMinAgo,
      },
    ],
    threadVersion: 1,
    posX: 800,
    posY: -10,
    createdAt: oneHourAgo,
    updatedAt: tenMinAgo,
  });

  store.upsertNode({
    id: "n_research",
    projectId: "proj_rossy_q1",
    title: "上线竞品指标与复盘基线",
    description: "非研发高自主节点：由 LangGraph 私人 Agent 拉取竞品数据并持续更新指标。",
    track: "general",
    priority: "P2",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: [],
    dependsOn: ["n_prd"],
    ownerMemberIds: ["m_lin"],
    groupIds: ["grp_launch_ops"],
    groupVisibility: "project",
    artifactRefs: [
      {
        id: "art_metrics",
        kind: "sheet",
        title: "竞品协作延迟对比表.csv",
        uri: "docs/research/benchmark.csv",
        mimeType: "text/csv; charset=utf-8",
        provider: "local",
        uploadedByMemberId: "m_lin",
        previewText:
          "工具名称,跨 Agent 协作,状态自动推导,冲突预警延迟,非研发友好度\nRossy,支持（5 类原生）,支持,实时（<1s）,高（文档预览+L3自主）\nWorkBuddy,仅单生态,需手动维护,无,中\nLinear,弱（仅 Issue）,需手动流转,无,中\nJira,无,需手动流转,无,低",
        updatedAt: fiftyFourHoursAgo,
      },
    ],
    threadVersion: 1,
    posX: 800,
    posY: 455,
    createdAt: fiftyFourHoursAgo,
    updatedAt: fiftyFourHoursAgo,
  });

  // Tiered Visibility Satellite Sub-Node #1: Shared Multi-Parent DAG Sub-Request (mounted under BOTH n_api and n_ui!)
  store.upsertNode({
    id: "n_sub_errcode",
    projectId: "proj_rossy_q1",
    title: "统一鉴权错误码规范",
    description: "共享子 Request：同时被后端接口与前端弹窗依赖，单实体 DAG 挂载避免重复建单。",
    track: "engineering",
    priority: "P0",
    parentId: "n_api",
    linkedParentIds: ["n_ui"],
    promotedToCanvas: false,
    groundedInEventIds: ["ti_ui_req"],
    dependsOn: [],
    ownerMemberIds: ["m_bob", "m_alice"],
    groupIds: ["grp_auth_sync", "grp_ui_polish"],
    groupVisibility: "project",
    artifactRefs: [],
    threadVersion: 1,
    posX: 418,
    posY: 332,
    createdAt: thirtyMinAgo,
    updatedAt: twoMinAgo,
  });

  // Tiered Visibility Satellite Sub-Node #2: Cross-owner sub-request under n_launch (owned by m_chen instead of m_zhou)
  store.upsertNode({
    id: "n_sub_privacy",
    projectId: "proj_rossy_q1",
    title: "确认隐私合规与灰度免责声明",
    description: "跨人子 Request：运营宣发节点挂载的跨角色合规确认项，直接外显为卫星子节点。",
    track: "general",
    priority: "P1",
    parentId: "n_launch",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: ["ti_prd_reply"],
    dependsOn: [],
    ownerMemberIds: ["m_chen"],
    groupIds: ["grp_launch_ops"],
    groupVisibility: "project",
    artifactRefs: [],
    threadVersion: 1,
    posX: 828,
    posY: 270,
    createdAt: thirtyMinAgo,
    updatedAt: tenMinAgo,
  });

  // Tiered Visibility Micro-Track Sub-Nodes #3 & #4: Same-owner (m_bob) internal steps under n_api
  store.upsertNode({
    id: "n_sub_api_test",
    projectId: "proj_rossy_q1",
    title: "补全刷新宽限期边界单测",
    description: "后端小王内部微步骤：覆盖过期 1s / 并发刷新等 14 个单测用例。",
    track: "engineering",
    priority: "P2",
    parentId: "n_api",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: ["ti_api_req"],
    dependsOn: [],
    ownerMemberIds: ["m_bob"],
    groupIds: ["grp_auth_sync"],
    groupVisibility: "project",
    artifactRefs: [],
    threadVersion: 1,
    posX: 250,
    posY: -175,
    createdAt: thirtyMinAgo,
    updatedAt: tenMinAgo,
  });

  store.upsertNode({
    id: "n_sub_api_bench",
    projectId: "proj_rossy_q1",
    title: "压测高并发刷新锁耗时",
    description: "后端小王内部微步骤：确认 p99 延迟低于 18ms。",
    track: "engineering",
    priority: "P2",
    parentId: "n_api",
    linkedParentIds: [],
    promotedToCanvas: false,
    groundedInEventIds: ["ti_api_req"],
    dependsOn: [],
    ownerMemberIds: ["m_bob"],
    groupIds: ["grp_auth_sync"],
    groupVisibility: "project",
    artifactRefs: [],
    threadVersion: 1,
    posX: 500,
    posY: -175,
    createdAt: thirtyMinAgo,
    updatedAt: twoMinAgo,
  });

  // 5. Thread items showing both auto-completed L3 node & active engineering nodes
  store.insertThreadItem({
    id: "ti_prd_req",
    nodeId: "n_prd",
    kind: "request",
    visibility: "public",
    authorMemberId: "m_chen",
    approvedByOwner: true,
    body: "汇总本次登录超时与协作改版的 PRD 及验收标准。",
    chainDepth: 0,
    idempotencyKey: "seed_prd_req",
    request: {
      requestId: "req_prd_1",
      targetMemberIds: ["m_chen"],
      blocking: true,
      acceptanceCriteria: ["输出 PRD v2", "明确前后端验收标准"],
      status: "resolved",
    },
    createdAt: oneHourAgo,
  });

  store.insertThreadItem({
    id: "ti_prd_reply",
    nodeId: "n_prd",
    kind: "reply",
    visibility: "public",
    authorMemberId: "m_chen",
    authorAgentId: "ag_chen_workbuddy",
    approvedByOwner: true,
    body: "PRD v2 已整理定稿并上传至 docs/prd/Q1_PRD_v2.docx，已自动向下游接口与前端节点同步要求（L3 高自主发布）。",
    chainDepth: 1,
    idempotencyKey: "seed_prd_reply",
    reply: {
      inReplyToRequestId: "req_prd_1",
      completionPercent: 100,
      marksNodeComplete: true,
      evidence: ["已生成 PRD v2 文档", "已核对全部 4 条验收标准"],
    },
    createdAt: thirtyMinAgo,
  });

  store.insertThreadItem({
    id: "ti_api_req",
    nodeId: "n_api",
    kind: "request",
    visibility: "public",
    authorMemberId: "m_chen",
    authorAgentId: "ag_chen_workbuddy",
    approvedByOwner: true,
    body: "请补上登录后 token 刷新宽限期逻辑，并确保旧客户端平滑兼容。",
    chainDepth: 1,
    idempotencyKey: "seed_api_req",
    request: {
      requestId: "req_api_1",
      targetMemberIds: ["m_bob"],
      blocking: true,
      acceptanceCriteria: ["单测全部通过", "接口返回清晰的 expires_in 字段"],
      status: "assigned",
    },
    createdAt: thirtyMinAgo,
  });

  store.insertThreadItem({
    id: "ti_ui_req",
    nodeId: "n_ui",
    kind: "request",
    visibility: "public",
    authorMemberId: "m_chen",
    approvedByOwner: true,
    body: "登录超时后弹窗样式有点怪，另外确认下是否要同步改 token 刷新错误码和竞品调研里的超时指标？",
    chainDepth: 0,
    idempotencyKey: "seed_ui_req",
    request: {
      requestId: "req_ui_mixed",
      targetMemberIds: [],
      priority: "P1",
      blocking: false,
      acceptanceCriteria: ["弹窗样式符合新规范", "错误码与后端对齐"],
      status: "triaging",
    },
    createdAt: tenMinAgo,
  });

  // Sub-node thread items so their inferred statuses are crisp & live!
  store.insertThreadItem({
    id: "ti_sub_errcode_req",
    nodeId: "n_sub_errcode",
    kind: "request",
    visibility: "public",
    authorMemberId: "m_alice",
    approvedByOwner: true,
    body: "需要统一 401_GRACE_EXPIRED 与 401_REVOKED 两个错误码枚举，供前后端共用。",
    chainDepth: 0,
    idempotencyKey: "seed_sub_errcode_req",
    request: {
      requestId: "req_sub_errcode_1",
      targetMemberIds: ["m_bob", "m_alice"],
      priority: "P0",
      blocking: true,
      acceptanceCriteria: ["packages/protocol 统一错误码常量", "前后端双侧联调确认"],
      status: "assigned",
      groundedInEventIds: ["ti_ui_req"],
    },
    createdAt: tenMinAgo,
  });

  store.insertThreadItem({
    id: "ti_sub_privacy_req",
    nodeId: "n_sub_privacy",
    kind: "request",
    visibility: "public",
    authorMemberId: "m_zhou",
    approvedByOwner: true,
    body: "请确认新版登录超时自动续签提示是否需要补充隐私条款链接。",
    chainDepth: 0,
    idempotencyKey: "seed_sub_privacy_req",
    request: {
      requestId: "req_sub_privacy_1",
      targetMemberIds: ["m_chen"],
      priority: "P1",
      blocking: false,
      acceptanceCriteria: ["给出合规确认结论"],
      status: "assigned",
      groundedInEventIds: ["ti_prd_reply"],
    },
    createdAt: tenMinAgo,
  });

  store.insertThreadItem({
    id: "ti_sub_api_test_reply",
    nodeId: "n_sub_api_test",
    kind: "reply",
    visibility: "public",
    authorMemberId: "m_bob",
    authorAgentId: "ag_bob_codex",
    approvedByOwner: true,
    body: "14 项宽限期边界单测已补全并全部通过。",
    chainDepth: 1,
    idempotencyKey: "seed_sub_api_test_reply",
    reply: {
      completionPercent: 100,
      marksNodeComplete: true,
      evidence: ["14/14 auth unit tests passing"],
    },
    createdAt: tenMinAgo,
  });

  store.insertThreadItem({
    id: "ti_sub_api_bench_prog",
    nodeId: "n_sub_api_bench",
    kind: "progress_signal",
    visibility: "public",
    authorMemberId: "m_bob",
    authorAgentId: "ag_bob_codex",
    approvedByOwner: true,
    body: "已完成 500 并发压测，当前 p99 延迟 14.2ms，待补最终报告。",
    chainDepth: 0,
    idempotencyKey: "seed_sub_api_bench_prog",
    progress: {
      completionPercent: 65,
      summary: "500 并发压测 p99=14.2ms",
    },
    createdAt: twoMinAgo,
  });

  // Silent votes + ONE Coalesced Unified Elicitation Card on n_ui
  store.upsertOwnershipVote({
    requestId: "req_ui_mixed",
    agentId: "ag_alice_antigravity",
    ownerMemberId: "m_alice",
    verdict: "partial",
    confidence: 0.78,
    suggestedScope: "超时弹窗 UI 样式修复",
    reason: "前半句明确属于前端弹窗 UI 范围",
    submittedAt: twoMinAgo,
  });
  store.upsertOwnershipVote({
    requestId: "req_ui_mixed",
    agentId: "ag_bob_codex",
    ownerMemberId: "m_bob",
    verdict: "partial",
    confidence: 0.88,
    suggestedScope: "token 刷新错误码对齐",
    reason: "涉及后端 token 刷新错误码定义",
    submittedAt: twoMinAgo,
  });
  store.upsertElicitation({
    id: "el_ui_mixed",
    requestId: "req_ui_mixed",
    nodeId: "n_ui",
    mode: "confirm_split",
    question:
      "该 Request 可能涉及多位成员协作：后端小王（token 刷新错误码对齐） 88%；前端小李（超时弹窗 UI 样式修复） 78%。请确认是否拆分指派或指定单一负责人？",
    candidates: [
      {
        memberId: "m_bob",
        agentId: "ag_bob_codex",
        verdict: "partial",
        confidence: 0.88,
        suggestedScope: "token 刷新错误码对齐",
        reason: "涉及后端 token 刷新错误码定义",
      },
      {
        memberId: "m_alice",
        agentId: "ag_alice_antigravity",
        verdict: "partial",
        confidence: 0.78,
        suggestedScope: "超时弹窗 UI 样式修复",
        reason: "前半句明确属于前端弹窗 UI 范围",
      },
    ],
    offlineHints: [
      {
        memberId: "m_lin",
        matchedTerms: ["竞品", "调研", "指标"],
        reason: "调研小林 当前无在线 Agent，但其职责画像命中关键词：竞品、调研、指标",
      },
    ],
    status: "open",
    createdAt: twoMinAgo,
  });

  // Owner-Private Pre-Flight Draft belonging STRICTLY to m_bob (小王)
  store.upsertDraft({
    id: "draft_bob_api_1",
    nodeId: "n_api",
    requestId: "req_api_1",
    ownerMemberId: "m_bob",
    agentId: "ag_bob_codex",
    actionType: "reply_and_request",
    completionPercent: 95,
    confidence: 0.93,
    evidence: [
      "feat/auth-refresh 分支 3 commits 已提交",
      "14/14 鉴权与宽限期单元测试全部通过",
    ],
    questionsForOwner: [
      "expires_in 字段目前按秒返回，前端文档未写明单位，确认按秒并通知前端联调吗？",
    ],
    proposedReplyBody:
      "Token 刷新宽限期已在 feat/auth-refresh 完成并通过全部 14 项单测，接口 expires_in 按秒返回，请查看 PR #42。",
    marksNodeComplete: true,
    proposedRequests: [
      {
        title: "前端对接新的 expires_in 字段",
        body: "后端 refresh_token 宽限期接口已就绪，请对接 expires_in（单位：秒）并验证超时弹窗触发时机。",
        targetMemberIds: ["m_alice"],
        track: "engineering",
        blocking: false,
        acceptanceCriteria: ["联调通过", "超时倒计时显示正常"],
      },
    ],
    riskFlags: [],
    baseThreadVersion: 2,
    chainDepth: 1,
    status: "pending_owner",
    createdAt: twoMinAgo,
  });

  // Live Engineering Worktrees with real GitHub PR telemetry & hotspot file collision!
  store.upsertWorktree({
    agentId: "ag_bob_codex",
    ownerMemberId: "m_bob",
    nodeId: "n_api",
    repoName: "rossy-core",
    branch: "feat/auth-refresh",
    worktreePath: "/Users/team/worktrees/feat-auth-refresh",
    changedFiles: [
      "apps/server/src/auth.ts",
      "apps/server/test/auth.test.ts",
      "packages/protocol/src/types.ts",
    ],
    latestCommit: "a4e91f2 feat(auth): add refresh grace window",
    testStatus: "passing",
    githubPr: {
      repo: "team/rossy-core",
      number: 42,
      title: "feat(auth): add token refresh grace window",
      url: "https://github.com/team/rossy-core/pull/42",
      state: "OPEN",
      reviewDecision: "APPROVED",
      ciStatus: "passing",
      mergeable: "MERGEABLE",
      updatedAt: twoMinAgo,
    },
    updatedAt: twoMinAgo,
  });
  store.upsertWorktree({
    agentId: "ag_alice_antigravity",
    ownerMemberId: "m_alice",
    nodeId: "n_ui",
    repoName: "rossy-core",
    branch: "feat/timeout-modal",
    worktreePath: "/Users/team/worktrees/feat-timeout-modal",
    changedFiles: [
      "apps/desktop/src/components/TimeoutModal.tsx",
      "packages/protocol/src/types.ts",
    ],
    latestCommit: "c72bd01 fix(ui): polish timeout modal spacing",
    testStatus: "passing",
    githubPr: {
      repo: "team/rossy-core",
      number: 43,
      title: "fix(ui): polish timeout modal spacing",
      url: "https://github.com/team/rossy-core/pull/43",
      state: "OPEN",
      reviewDecision: "REVIEW_REQUIRED",
      ciStatus: "passing",
      mergeable: "MERGEABLE",
      updatedAt: twoMinAgo,
    },
    updatedAt: twoMinAgo,
  });

  // Seed sample MCP audit trail so team members immediately see auditable Agent activity
  store.insertAuditLog({
    id: "aud_seed_1",
    agentId: "ag_chen_workbuddy",
    agentName: "小陈的 WorkBuddy",
    memberId: "m_chen",
    method: "tools/call",
    target: "rossy_submit_reply",
    projectId: "proj_rossy_q1",
    nodeId: "n_prd",
    status: "ok",
    summary: "非研发 L3 高自主自动发布 PRD v2 定稿汇报",
    durationMs: 14,
    createdAt: thirtyMinAgo,
  });
  store.insertAuditLog({
    id: "aud_seed_2",
    agentId: "ag_alice_antigravity",
    agentName: "小李的 Antigravity",
    memberId: "m_alice",
    method: "tools/call",
    target: "rossy_check_file_conflicts",
    projectId: "proj_rossy_q1",
    nodeId: "n_ui",
    status: "ok",
    summary: "检查 packages/protocol/src/types.ts 冲突预警",
    durationMs: 6,
    createdAt: tenMinAgo,
  });
  store.insertAuditLog({
    id: "aud_seed_3",
    agentId: "ag_bob_codex",
    agentName: "小王的 Codex",
    memberId: "m_bob",
    method: "resources/read",
    target: "rossy://nodes/n_api/context",
    projectId: "proj_rossy_q1",
    nodeId: "n_api",
    status: "ok",
    summary: "单次聚合读取节点上下游、子项与 PR #42 上下文",
    durationMs: 4,
    createdAt: twoMinAgo,
  });
}
