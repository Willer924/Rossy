import type {
  DeviceSettingsV2,
  Member,
  Project,
  ProjectCollabPolicy,
  ProjectSnapshot,
  SavedAccountProfile,
  Workspace,
  WorkspaceInvite,
  WorkspaceSecuritySummary,
} from "../../types";

export type SettingsSectionId =
  // Group A: Personal & Preferences
  | "profile"
  | "preferences"
  | "notifications"
  // Group B: My Agents & Workbench
  | "my_agents"
  | "workbench"
  // Group C: Current Project
  | "project_general"
  | "steward"
  | "team_lore"
  | "leases_guardrails"
  | "groups"
  | "integrations"
  // Group D: Workspace Governance
  | "workspace_general"
  | "members_invites"
  | "security_audit";

/** Backward-compatible aliases from Settings 1.0 deep links (?settings=device / project_governance). */
export type LegacySettingsSectionId = "device" | "project_governance";

export type AnySettingsSectionId = SettingsSectionId | LegacySettingsSectionId;

export function normalizeSettingsSectionId(
  raw: string | null | undefined,
): SettingsSectionId | null {
  if (!raw) return null;
  if (raw === "device") return "workbench";
  if (raw === "project_governance") return "project_general";
  if (SETTINGS_SECTIONS.some((s) => s.id === raw)) {
    return raw as SettingsSectionId;
  }
  return null;
}

export type SettingsGroupId = "account" | "agents_device" | "project" | "workspace";

export interface SettingsSectionMeta {
  id: SettingsSectionId;
  group: SettingsGroupId;
  groupZh: string;
  groupEn: string;
  labelZh: string;
  labelEn: string;
  scopeHintZh: string;
  scopeHintEn: string;
  adminOnlyHint?: boolean;
  keywords: string;
}

export const SETTINGS_GROUPS: Array<{
  id: SettingsGroupId;
  zh: string;
  en: string;
}> = [
  { id: "account", zh: "个人与偏好", en: "Personal" },
  { id: "agents_device", zh: "我的 Agent 与本机", en: "Agents & Workbench" },
  { id: "project", zh: "当前项目", en: "Current Project" },
  { id: "workspace", zh: "工作空间治理", en: "Workspace Admin" },
];

export const SETTINGS_SECTIONS: SettingsSectionMeta[] = [
  // A. Personal
  {
    id: "profile",
    group: "account",
    groupZh: "个人与偏好",
    groupEn: "Personal",
    labelZh: "个人资料与安全",
    labelEn: "Profile & Security",
    scopeHintZh: "跟随账号同步：资料、自治方式、在线隐私与登录设备管理",
    scopeHintEn: "Synced with your account: identity, autonomy, presence privacy & active sessions",
    keywords: "个人 资料 名字 github 职责 关键词 密码 在线 隐私 隐身 会话 设备 profile password presence sessions",
  },
  {
    id: "preferences",
    group: "account",
    groupZh: "个人与偏好",
    groupEn: "Personal",
    labelZh: "外观、画布与快捷键",
    labelEn: "Appearance & Canvas",
    scopeHintZh: "仅本机生效：深浅主题、界面密度、画布默认布局叠加层与手势快捷键",
    scopeHintEn: "Local to this computer: theme, density, canvas defaults, trackpad & shortcuts",
    keywords: "外观 主题 深色 浅色 语言 密度 画布 泳道 叠加层 触控板 鼠标 滚轮 快捷键 theme dark light canvas trackpad shortcuts",
  },
  {
    id: "notifications",
    group: "account",
    groupZh: "个人与偏好",
    groupEn: "Personal",
    labelZh: "通知与免打扰",
    labelEn: "Notifications & DND",
    scopeHintZh: "仅本机生效：12 类协作/Agent/联合协同提醒、提示音与按项目静音",
    scopeHintEn: "Local to this device: granular alerts, notification chimes, quiet hours & project mutes",
    keywords: "通知 桌面 提示音 声音 免打扰 dnd 静音 协作助手 工单 租约 纠偏 方案 plan notifications sound mute",
  },

  // B. My Agents & Workbench
  {
    id: "my_agents",
    group: "agents_device",
    groupZh: "我的 Agent 与本机",
    groupEn: "Agents & Workbench",
    labelZh: "我的 Agent 与联邦参与",
    labelEn: "My Agents & Federation",
    scopeHintZh: "3 步接入个人 AI，配置权限预设、联邦协同复核参与与活跃会话监控",
    scopeHintEn: "Connect personal AI agents, permission presets, federated review & live sessions",
    keywords: "agent mcp hook plugin 插件 安装 codex claude cursor antigravity workbuddy openclaw langgraph webhook token 令牌 权限 联邦 复核 会话 session",
  },
  {
    id: "workbench",
    group: "agents_device",
    groupZh: "我的 Agent 与本机",
    groupEn: "Agents & Workbench",
    labelZh: "本机工作台与执行器",
    labelEn: "Workbench & Runners",
    scopeHintZh: "仅本机生效：服务器连接、按项目映射本地 Git 仓库监听、CLI 路径与本机初筛模型",
    scopeHintEn: "Local workbench: server profile, per-project Git repos, CLI runners & local Tier-1 triage",
    keywords: "本机 服务器 地址 仓库 git worktree 监听 周期 cli 执行器 路径 钥匙串 初筛 模型 server repo runner ollama tier1",
  },

  // C. Current Project
  {
    id: "project_general",
    group: "project",
    groupZh: "当前项目",
    groupEn: "Current Project",
    labelZh: "项目常规与自动化",
    labelEn: "General & Automation",
    scopeHintZh: "项目基础信息、关联代码仓库、跨人自动连线规则、建图效果与节点回收站",
    scopeHintEn: "Project basics, linked repo URLs, auto-graph rules, 28d metrics & deleted node recovery",
    keywords: "项目 名称 默认轨道 研发 非研发 仓库 repo 自动连线 跳数 建图 指标 回收站 恢复 deleted restore metrics",
  },
  {
    id: "steward",
    group: "project",
    groupZh: "当前项目",
    groupEn: "Current Project",
    labelZh: "协作助手与联合协同",
    labelEn: "Steward & Co-Coordination",
    scopeHintZh: "4 层渐进联合协同、活跃评估工单、多跳链条案卷与隐私脱敏护栏",
    scopeHintEn: "4-tier federated co-coordination, open tickets, multi-hop chain dossier & privacy guardrails",
    keywords: "协作助手 助手 steward coordinator 协调员 联邦 联合 工单 案卷 跳数 漂移 冲突 方案 阻塞 ai openrouter ollama 密钥 模型",
  },
  {
    id: "team_lore",
    group: "project",
    groupZh: "当前项目",
    groupEn: "Current Project",
    labelZh: "团队记忆与约定",
    labelEn: "Team Lore & Rules",
    scopeHintZh: "架构决策、团队规范与避坑红线；自动注入异构 Agent 并可导出 AGENTS.md / Cursor 规则",
    scopeHintEn: "Architecture decisions, conventions & pitfalls synced to Agents and exportable to AGENTS.md / Cursor",
    keywords: "团队记忆 约定 规范 决策 红线 lore rules agents.md cursor mdc 导出 注入 置顶",
  },
  {
    id: "leases_guardrails",
    group: "project",
    groupZh: "当前项目",
    groupEn: "Current Project",
    labelZh: "文件租约与防撞守卫",
    labelEn: "Leases & Guardrails",
    scopeHintZh: "实时监控和释放文件租约、配置默认 TTL、受保护敏感路径与 Agent 会话超时阈值",
    scopeHintEn: "Active file/glob leases, default TTL, protected paths, session stale threshold & handoff guardrails",
    keywords: "文件租约 租约 lease glob 锁 防撞 冲突 敏感 保护 路径 超时 stale plan ack 护栏 guardrails",
  },
  {
    id: "groups",
    group: "project",
    groupZh: "当前项目",
    groupEn: "Current Project",
    labelZh: "小组与可见性隔离",
    labelEn: "Groups & Isolation",
    scopeHintZh: "管理协作小组、默认可见性策略与跨小组 Redacted Hop 脱敏边界",
    scopeHintEn: "Peer groups, default node visibility & redacted cross-group privacy boundary",
    keywords: "小组 改名 成员 颜色 归档 恢复 可见性 隔离 脱敏 group_only redacted groups",
  },
  {
    id: "integrations",
    group: "project",
    groupZh: "当前项目",
    groupEn: "Current Project",
    labelZh: "外部集成与群机器人",
    labelEn: "Integrations & Bots",
    scopeHintZh: "飞书/钉钉/企业微信/Slack 群机器人 7 类事件推送与 GitHub PR Webhook 联动",
    scopeHintEn: "Feishu/DingTalk/WeCom/Slack bots (7 event types) & GitHub PR Webhook integration",
    keywords: "集成 群机器人 飞书 钉钉 企业微信 slack webhook github pr 推送 通知 bots integrations",
  },

  // D. Workspace Governance
  {
    id: "workspace_general",
    group: "workspace",
    groupZh: "工作空间治理",
    groupEn: "Workspace Admin",
    labelZh: "空间常规与项目管理",
    labelEn: "Workspace & Projects",
    scopeHintZh: "工作空间名称说明、全空间项目隐藏/恢复/删除与快照/记忆/效能数据导出",
    scopeHintEn: "Workspace profile, project archive/delete lifecycle & JSON/Markdown/CSV data exports",
    adminOnlyHint: true,
    keywords: "工作空间 空间 名称 项目 隐藏 恢复 删除 导出 备份 json csv markdown workspace archive export",
  },
  {
    id: "members_invites",
    group: "workspace",
    groupZh: "工作空间治理",
    groupEn: "Workspace Admin",
    labelZh: "成员、角色与邀请",
    labelEn: "Members & Invites",
    scopeHintZh: "工作空间成员、管理员角色、Agent 绑定概览与定向项目邀请码管理",
    scopeHintEn: "Workspace members, roles, agent bindings & project-scoped invite codes",
    adminOnlyHint: true,
    keywords: "成员 管理员 角色 邀请 链接 邀请码 members invite admin role",
  },
  {
    id: "security_audit",
    group: "workspace",
    groupZh: "工作空间治理",
    groupEn: "Workspace Admin",
    labelZh: "安全护栏、全员 Agent 与审计",
    labelEn: "Security, Fleet & Audit",
    scopeHintZh: "工作空间自治上限、服务端安全态势、全员 Agent 紧急吊销与可筛选 MCP 审计日志",
    scopeHintEn: "Workspace autonomy ceiling, security posture, fleet revocation & filterable MCP audit log",
    adminOnlyHint: true,
    keywords: "安全 护栏 自治 上限 全员 agent 吊销 审计 日志 audit security fleet revoke autonomy",
  },
];

export const DEFAULT_COLLAB_POLICY: ProjectCollabPolicy = {
  defaultLeaseTtlMinutes: 30,
  defaultLeaseExclusive: true,
  protectedGlobs: [],
  sessionStaleMinutes: 10,
  requirePlanReviewForHighPriority: false,
  defaultHandoffRequireAck: true,
  defaultNodeVisibility: "project",
  loreMaxInjected: 8,
  dossierMaxHops: 3,
  dossierMaxNodes: 12,
  dossierMaxChars: 2800,
};

export function resolveProjectCollabPolicy(
  raw?: Partial<ProjectCollabPolicy>,
): ProjectCollabPolicy {
  return {
    ...DEFAULT_COLLAB_POLICY,
    ...(raw ?? {}),
    protectedGlobs: Array.isArray(raw?.protectedGlobs) ? raw.protectedGlobs : [],
  };
}

export interface ConfirmActionSpec {
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  run: () => Promise<void>;
}

export interface WorkspaceOverviewState {
  workspace: Workspace | null;
  members: Member[];
  projects: Project[];
  invites: WorkspaceInvite[];
  securitySummary?: WorkspaceSecuritySummary;
}

export const SETTINGS_INPUT_CLS =
  "w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink disabled:bg-sunken disabled:text-ink-3";

export interface SettingsSharedContext {
  snapshot: ProjectSnapshot | null;
  allProjects: Project[];
  activeProfile: SavedAccountProfile;
  serverOnline: boolean;
  deviceSettings: DeviceSettingsV2;
  onUpdateDeviceSettings: (next: DeviceSettingsV2) => void;
  currentMemberId: string;
  currentMember: Member | undefined;
  isWorkspaceAdmin: boolean;
  isProjectAdmin: boolean;
  wsOverview: WorkspaceOverviewState | null;
  onReloadWorkspace: () => Promise<void>;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  onConfirm: (spec: ConfirmActionSpec) => void;
  onCloseSettings: () => void;
  onSwitchServerLogin: () => void;
  onProjectsChanged?: (removedProjectId?: string) => void;
}
