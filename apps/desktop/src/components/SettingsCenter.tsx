import {
  Archive,
  Bell,
  Check,
  ChevronDown,
  Copy,
  Download,
  KeyRound,
  Lock,
  Monitor,
  Moon,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { LanguageToggle, useI18n } from "../i18n";
import { getServerUrl, isTauriRuntime, nativeBridge, rossyApi } from "../api";
import { deleteSecretValue, saveSecretValue } from "../authStorage";
import { GROUP_COLOR_TOKENS } from "../tokens";
import { copyTextToClipboard } from "../utils/clipboard";
import { getShortcutHints } from "../utils/platform";
import { buildRemoteMcpGuide, getAgentDisplayName } from "../utils/mcpSnippet";
import { downloadRossySkillFile, ROSSY_COLLAB_SKILL_MD } from "../utils/rossySkill";
import type {
  AgentInfo,
  AgentKind,
  AgentScope,
  AutonomyLevel,
  CanvasInputMode,
  ChatBotEventType,
  ChatBotPlatform,
  DeletedWorkNodeSummary,
  DetectedLocalAgent,
  DeviceSettingsV2,
  ExecutionRunnerInfo,
  GitHubCliStatus,
  GraphMetricsSummary,
  GroupColor,
  McpAuditLogEntry,
  Member,
  Project,
  ProjectChatBotChannel,
  ProjectGroup,
  ProjectSnapshot,
  ProjectTrack,
  SavedAccountProfile,
  ThemeMode,
  Workspace,
  WorkspaceInvite,
  WorkspaceRole,
} from "../types";
import { formatRelativeTime } from "../utils/workflow";
import { AgentConnectFlow } from "./AgentConnectWizard";
import { CoordinatorSettingsSection } from "./CoordinatorSettingsSection";
import { GroupSwatch, IdentityDot } from "./Identity";
import { ConfirmDialog } from "./ui/Dialog";

export type SettingsSectionId =
  | "profile"
  | "notifications"
  | "my_agents"
  | "device"
  | "members_invites"
  | "groups"
  | "steward"
  | "project_governance";

const SECTION_META: Array<{
  id: SettingsSectionId;
  group: "我" | "我的 Agent 与本机" | "工作空间与项目";
  groupEn: string;
  label: string;
  labelEn: string;
  scopeHint: string;
  scopeHintEn: string;
  keywords: string;
}> = [
  {
    id: "profile",
    group: "我",
    groupEn: "Account",
    label: "个人资料",
    labelEn: "Profile",
    scopeHint: "跟随你的账号同步",
    scopeHintEn: "Synced with your account",
    keywords: "个人 名字 github 职责 关键词 自治 默认 profile name password",
  },
  {
    id: "notifications",
    group: "我",
    groupEn: "Account",
    label: "通知与免打扰",
    labelEn: "Notifications & DND",
    scopeHint: "仅这台设备生效",
    scopeHintEn: "Local to this device",
    keywords: "通知 桌面 免打扰 dnd 提醒 notifications",
  },
  {
    id: "my_agents",
    group: "我的 Agent 与本机",
    groupEn: "My Agents & Device",
    label: "我的 Agent",
    labelEn: "My Agents",
    scopeHint: "3 步快速接入你的个人 AI，管理权限与调用记录",
    scopeHintEn: "Connect your personal AI in 30s and manage tokens, scopes & audit logs",
    keywords: "agent mcp hook plugin 插件 一行 安装 codex claude cursor antigravity workbuddy openclaw langgraph webhook token 令牌 权限 审计 模拟",
  },
  {
    id: "device",
    group: "我的 Agent 与本机",
    groupEn: "My Agents & Device",
    label: "本机配置",
    labelEn: "Device & Server",
    scopeHint: "仅这台电脑生效",
    scopeHintEn: "Local to this computer",
    keywords: "服务器 地址 仓库 监听 git worktree 初筛 模型 api key 钥匙串 gh cli 执行器 触控板 鼠标 滚轮 快捷键 手势 server repo theme",
  },
  {
    id: "members_invites",
    group: "工作空间与项目",
    groupEn: "Workspace & Projects",
    label: "成员与邀请",
    labelEn: "Members & Invites",
    scopeHint: "对整个工作空间生效",
    scopeHintEn: "Applies across this workspace",
    keywords: "成员 管理员 角色 邀请 链接 members invite admin role",
  },
  {
    id: "groups",
    group: "工作空间与项目",
    groupEn: "Workspace & Projects",
    label: "小组管理",
    labelEn: "Groups",
    scopeHint: "对当前项目生效",
    scopeHintEn: "Applies to the current project",
    keywords: "小组 改名 成员 颜色 归档 恢复 groups archive",
  },
  {
    id: "steward",
    group: "工作空间与项目",
    groupEn: "Workspace & Projects",
    label: "协作助手",
    labelEn: "Collab Assistant",
    scopeHint: "跨人交接对齐、方案冲突预警与进度卡滞提醒",
    scopeHintEn: "Handoff alignment, plan conflict alerts & blocker checks",
    keywords: "协作助手 助手 steward coordinator 协调员 漂移 冲突 方案 阻塞 ai openrouter ollama 密钥 模型",
  },
  {
    id: "project_governance",
    group: "工作空间与项目",
    groupEn: "Workspace & Projects",
    label: "项目与通知治理",
    labelEn: "Projects & Bots",
    scopeHint: "项目配置、飞书/钉钉/企业微信/Slack 群机器人推送与 Agent 治理",
    scopeHintEn: "Project lifecycle, Slack/Feishu/DingTalk/WeCom bots & agent governance",
    keywords: "项目 名称 默认轨道 研发 非研发 管理员 全员 agent 吊销 删除 回收站 恢复 通知 群机器人 飞书 钉钉 企业微信 wecom slack webhook 推送 projects bots",
  },
];

const SHORTCUTS = getShortcutHints();

const FALLBACK_AGENTS: DetectedLocalAgent[] = [
  { kind: "codex", displayName: "OpenAI Codex Desktop / CLI", installed: false, rossyConfigured: false, configPath: "~/.codex/plugins/rossy", skillPath: "~/.codex/skills/rossy-collab/SKILL.md", note: "完整插件（MCP + Skill + 自动注入 Hook + 本机执行）" },
  { kind: "claude_code", displayName: "Claude Code", installed: false, rossyConfigured: false, configPath: "~/.claude/plugins/rossy", skillPath: "~/.claude/skills/rossy-collab/SKILL.md", note: "完整插件（MCP + Skill + 自动注入 Hook + 本机执行）" },
  { kind: "cursor", displayName: "Cursor", installed: false, rossyConfigured: false, configPath: "~/.cursor/mcp.json", skillPath: "~/.cursor/skills/rossy-collab/SKILL.md", note: "原生 MCP 接入 IDE 研发流" },
  { kind: "antigravity", displayName: "Google Antigravity", installed: false, rossyConfigured: false, configPath: "~/.gemini/config/plugins/rossy", skillPath: "~/.gemini/config/skills/rossy-collab/SKILL.md", note: "完整插件（MCP + Skill + PreInvocation 自动注入 Hook + agy CLI）" },
  { kind: "workbuddy", displayName: "腾讯 WorkBuddy Desktop", installed: false, rossyConfigured: false, configPath: "~/.workbuddy/plugins/rossy", skillPath: "~/.workbuddy/skills/rossy-collab/SKILL.md", note: "完整插件（MCP + Skill + UserPromptSubmit 自动注入 Hook）" },
  { kind: "openclaw", displayName: "OpenClaw", installed: false, rossyConfigured: false, configPath: "~/.openclaw/rossy-mcp.json5", skillPath: "~/.openclaw/workspace/skills/rossy-collab/SKILL.md", note: "常驻私人助理" },
  { kind: "langgraph", displayName: "LangGraph", installed: false, rossyConfigured: false, configPath: "connectors/langgraph/.env.rossy", skillPath: "connectors/langgraph/rossy_langgraph_agent.py", note: "自定义编排状态机" },
];

const SCOPE_LABELS: Array<{ id: AgentScope; label: string }> = [
  { id: "read", label: "读取工作流" },
  { id: "triage", label: "归属研判" },
  { id: "write_progress", label: "上报进度与分支" },
  { id: "write_collab", label: "发表回复与请求" },
  { id: "write_graph", label: "提议建图" },
  { id: "owner_private", label: "私密草稿" },
];

const GROUP_COLORS: Array<{ id: GroupColor; label: string }> = [
  { id: "terracotta", label: "陶土" },
  { id: "sage", label: "鼠尾草" },
  { id: "ochre", label: "赭石" },
  { id: "slate", label: "石板蓝" },
  { id: "plum", label: "梅紫" },
  { id: "stone", label: "暖灰" },
];

const CHAT_BOT_PLATFORMS: Array<{
  id: ChatBotPlatform;
  label: string;
  defaultName: string;
  placeholder: string;
  supportsSecret: boolean;
}> = [
  {
    id: "feishu",
    label: "飞书",
    defaultName: "飞书项目群",
    placeholder: "https://open.feishu.cn/open-apis/bot/v2/hook/...",
    supportsSecret: true,
  },
  {
    id: "dingtalk",
    label: "钉钉",
    defaultName: "钉钉项目群",
    placeholder: "https://oapi.dingtalk.com/robot/send?access_token=...",
    supportsSecret: true,
  },
  {
    id: "wecom",
    label: "企业微信",
    defaultName: "企业微信项目群",
    placeholder: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...",
    supportsSecret: false,
  },
  {
    id: "slack",
    label: "Slack",
    defaultName: "Slack 项目频道",
    placeholder: "https://hooks.slack.com/services/T000/B000/XXXX",
    supportsSecret: false,
  },
];

const CHAT_BOT_EVENT_OPTIONS: Array<{ id: ChatBotEventType; label: string }> = [
  { id: "request.created", label: "协作请求" },
  { id: "artifact.handoff_delivered", label: "AI 文档交接" },
  { id: "graph_changeset.proposed", label: "待确认建图提案" },
];

function generateRandomWebhookSecret(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `whsec_${hex}`;
}

export function SettingsCenter({
  open,
  initialSection,
  snapshot,
  activeProfile,
  serverOnline,
  deviceSettings,
  onUpdateDeviceSettings,
  onSwitchServerLogin,
  onClose,
  onRefresh,
  onToast,
  onRunSimulation,
  onClearSimulation,
  onProjectsChanged,
  simBusy = false,
}: {
  open: boolean;
  initialSection: SettingsSectionId;
  snapshot: ProjectSnapshot | null;
  activeProfile: SavedAccountProfile;
  serverOnline: boolean;
  deviceSettings: DeviceSettingsV2;
  onUpdateDeviceSettings: (next: DeviceSettingsV2) => void;
  onSwitchServerLogin: () => void;
  onClose: () => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  onRunSimulation?: () => void;
  onClearSimulation?: () => void;
  onProjectsChanged?: (removedProjectId?: string) => void;
  simBusy?: boolean;
}) {
  const { isEn, t } = useI18n();
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [searchQuery, setSearchQuery] = useState("");
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    run: () => Promise<void>;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Sync initialSection whenever opened
  useEffect(() => {
    if (open) {
      setSection(initialSection);
      setSearchQuery("");
    }
  }, [open, initialSection]);

  // Esc closes Settings Center cleanly (unless ConfirmDialog is open above it)
  useEffect(() => {
    if (!open || confirmAction) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, confirmAction, onClose]);

  const currentMemberId = activeProfile.memberId;
  const currentMember = snapshot?.members.find((m) => m.id === currentMemberId);
  const isWorkspaceAdmin =
    currentMember?.workspaceRole === "admin" ||
    activeProfile.workspaceRole === "admin";
  const isProjectAdmin =
    isWorkspaceAdmin ||
    Boolean(snapshot?.project.adminMemberIds?.includes(currentMemberId));

  // ---- Section 1: Profile state ----
  const [profName, setProfName] = useState("");
  const [profGithub, setProfGithub] = useState("");
  const [profAutonomy, setProfAutonomy] = useState<AutonomyLevel>("L2_SEMI_AUTO");
  const [profRoles, setProfRoles] = useState("");
  const [profKeywords, setProfKeywords] = useState("");
  const [profSummary, setProfSummary] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [showChangePwd, setShowChangePwd] = useState(false);
  const [curPwd, setCurPwd] = useState("");
  const [newPwd, setNewPwd] = useState("");
  const [confirmNewPwd, setConfirmNewPwd] = useState("");
  const [changingPwd, setChangingPwd] = useState(false);

  useEffect(() => {
    if (!open || !currentMember) return;
    setProfName(currentMember.displayName);
    setProfGithub(currentMember.githubLogin ?? "");
    setProfAutonomy(currentMember.defaultAutonomy);
    setProfRoles(currentMember.manifest.roles.join("、"));
    setProfKeywords(currentMember.manifest.keywords.join("、"));
    setProfSummary(currentMember.manifest.summary);
  }, [open, currentMember]);

  // ---- Section 3: My Agents state ----
  const [detected, setDetected] = useState<DetectedLocalAgent[]>(FALLBACK_AGENTS);
  const [installingKind, setInstallingKind] = useState<AgentKind | null>(null);
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const [showAdvancedAgentSetup, setShowAdvancedAgentSetup] = useState(false);
  const [showAgentAuditLogs, setShowAgentAuditLogs] = useState(false);
  // ---- Section 7: Chat Bot Notification Channels state ----
  const [botPlatform, setBotPlatform] = useState<ChatBotPlatform>("feishu");
  const [botName, setBotName] = useState("飞书项目群");
  const [botWebhookUrl, setBotWebhookUrl] = useState("");
  const [botSecret, setBotSecret] = useState("");
  const [botEvents, setBotEvents] = useState<ChatBotEventType[]>([
    "request.created",
    "artifact.handoff_delivered",
    "graph_changeset.proposed",
  ]);
  const [showAddBotForm, setShowAddBotForm] = useState(false);
  const [savingBot, setSavingBot] = useState(false);
  const [busyBotId, setBusyBotId] = useState<string | null>(null);
  const [freshTokenBanner, setFreshTokenBanner] = useState<{
    agentName: string;
    agentId: string;
    kind: AgentKind;
    token: string;
    serverUrl: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [privKind, setPrivKind] = useState<"openclaw" | "langgraph">("openclaw");
  const [privName, setPrivName] = useState("我的 OpenClaw 助理");
  const [privWebhook, setPrivWebhook] = useState("http://127.0.0.1:18789/hooks/agent");
  const [privSecret, setPrivSecret] = useState(() => generateRandomWebhookSecret());
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [auditLogs, setAuditLogs] = useState<McpAuditLogEntry[]>([]);
  const [auditOnlyDenied, setAuditOnlyDenied] = useState(false);

  // ---- Section 4: Device state ----
  const [runners, setRunners] = useState<ExecutionRunnerInfo[]>([]);
  const [ghStatus, setGhStatus] = useState<GitHubCliStatus | null>(null);
  const [repoPathDraft, setRepoPathDraft] = useState(deviceSettings.repoPath);
  const [tier1ApiBase, setTier1ApiBase] = useState(deviceSettings.tier1ApiBase);
  const [tier1Model, setTier1Model] = useState(deviceSettings.tier1Model);
  const [tier1NewKey, setTier1NewKey] = useState("");
  const [testingTier1, setTestingTier1] = useState(false);
  const [tier1TestOutput, setTier1TestOutput] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRepoPathDraft(deviceSettings.repoPath);
    setTier1ApiBase(deviceSettings.tier1ApiBase);
    setTier1Model(deviceSettings.tier1Model);
    setTier1NewKey("");
  }, [open, deviceSettings.repoPath, deviceSettings.tier1ApiBase, deviceSettings.tier1Model]);

  // ---- Section 5, 6, 7: Workspace & Project state ----
  const [wsOverview, setWsOverview] = useState<{
    workspace: Workspace | null;
    members: Member[];
    projects: Project[];
    invites: WorkspaceInvite[];
  } | null>(null);
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>("member");
  const [inviteMaxUses, setInviteMaxUses] = useState(5);
  const [inviteHours, setInviteHours] = useState(72);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Group edit / create
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [grpName, setGrpName] = useState("");
  const [grpDesc, setGrpDesc] = useState("");
  const [grpColor, setGrpColor] = useState<GroupColor>("terracotta");
  const [grpMemberIds, setGrpMemberIds] = useState<string[]>([]);
  const [savingGroup, setSavingGroup] = useState(false);

  // Project settings
  const [projName, setProjName] = useState("");
  const [projDesc, setProjDesc] = useState("");
  const [projTrack, setProjTrack] = useState<ProjectTrack>("engineering");
  const [projMaxHops, setProjMaxHops] = useState(2);
  const [projAutoGraph, setProjAutoGraph] = useState(true);
  const [savingProject, setSavingProject] = useState(false);
  const [deletedNodes, setDeletedNodes] = useState<DeletedWorkNodeSummary[]>([]);
  const [restoringNodeId, setRestoringNodeId] = useState<string | null>(null);
  const [graphMetrics, setGraphMetrics] = useState<GraphMetricsSummary | null>(null);
  const [loadingMetrics, setLoadingMetrics] = useState(false);
  const [allWorkspaceProjects, setAllWorkspaceProjects] = useState<Project[]>([]);
  const [busyProjectId, setBusyProjectId] = useState<string | null>(null);

  const loadAllWorkspaceProjects = useCallback(async () => {
    try {
      const res = await rossyApi.listProjects({ includeArchived: true });
      setAllWorkspaceProjects(res.projects);
    } catch {
      setAllWorkspaceProjects([]);
    }
  }, []);

  const loadDeletedNodes = useCallback(async () => {
    if (!snapshot) {
      setDeletedNodes([]);
      return;
    }
    try {
      const res = await rossyApi.listDeletedNodes(snapshot.project.id);
      setDeletedNodes(res.nodes);
    } catch {
      setDeletedNodes([]);
    }
  }, [snapshot?.project.id]);

  const loadGraphMetrics = useCallback(async () => {
    if (!snapshot || !isProjectAdmin) {
      setGraphMetrics(null);
      return;
    }
    setLoadingMetrics(true);
    try {
      const res = await rossyApi.getGraphMetrics(snapshot.project.id, 28);
      setGraphMetrics(res);
    } catch {
      setGraphMetrics(null);
    } finally {
      setLoadingMetrics(false);
    }
  }, [snapshot?.project.id, isProjectAdmin]);

  useEffect(() => {
    if (!open || section !== "project_governance" || !snapshot) return;
    void loadDeletedNodes();
    void loadAllWorkspaceProjects();
    if (isProjectAdmin) {
      void loadGraphMetrics();
    }
  }, [open, section, snapshot?.project.id, isProjectAdmin, loadDeletedNodes, loadGraphMetrics]);

  useEffect(() => {
    if (!open || !snapshot) return;
    setProjName(snapshot.project.name);
    setProjDesc(snapshot.project.description);
    setProjTrack(snapshot.project.defaultTrack);
    setProjMaxHops(snapshot.project.maxAutoHops);
    setProjAutoGraph(snapshot.project.autoGraphFromBlockingRequest ?? true);
  }, [
    open,
    snapshot?.project.id,
    snapshot?.project.name,
    snapshot?.project.description,
    snapshot?.project.defaultTrack,
    snapshot?.project.maxAutoHops,
    snapshot?.project.autoGraphFromBlockingRequest,
  ]);

  const loadLocalEnv = useCallback(async () => {
    if (!isTauriRuntime()) return;
    const [det, rns, gh] = await Promise.all([
      nativeBridge.detectLocalAgents(),
      nativeBridge.detectExecutionRunners(),
      nativeBridge.detectGitHubCli(false),
    ]);
    if (det && det.length > 0) setDetected(det);
    if (rns) setRunners(rns);
    if (gh) setGhStatus(gh);
  }, []);

  const loadWorkspaceOverview = useCallback(async () => {
    if (!serverOnline) return;
    try {
      const ov = await rossyApi.getWorkspaceOverview();
      setWsOverview(ov);
    } catch {
      // ignore if offline or restricted
    }
  }, [serverOnline]);

  useEffect(() => {
    if (!open) return;
    void loadLocalEnv();
    void loadWorkspaceOverview();
    if (serverOnline) {
      void rossyApi
        .listAuditLogs({ limit: 80 })
        .then((res) => setAuditLogs(res.logs))
        .catch(() => {
          setAuditLogs(snapshot?.recentAuditLogs ?? []);
        });
    }
  }, [open, serverOnline, loadLocalEnv, loadWorkspaceOverview, snapshot?.recentAuditLogs]);

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SECTION_META;
    return SECTION_META.filter(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        s.group.toLowerCase().includes(q) ||
        s.keywords.toLowerCase().includes(q),
    );
  }, [searchQuery]);

  const handleCopyValue = useCallback(
    async (key: string, value: string, successToast: string) => {
      const ok = await copyTextToClipboard(value);
      if (ok) {
        setCopiedKey(key);
        onToast(successToast);
        setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      } else {
        onToast("自动复制受限，请直接选中文本框内容手动复制");
      }
    },
    [onToast],
  );

  const freshMcpGuide = useMemo(() => {
    if (!freshTokenBanner) return null;
    return buildRemoteMcpGuide({
      kind: freshTokenBanner.kind,
      serverUrl: freshTokenBanner.serverUrl,
      agentId: freshTokenBanner.agentId,
      token: freshTokenBanner.token,
    });
  }, [freshTokenBanner]);

  if (!open) return null;

  const activeMeta = SECTION_META.find((s) => s.id === section) ?? SECTION_META[0]!;
  const myAgents = (snapshot?.agents ?? []).filter((a) => a.ownerMemberId === currentMemberId);
  const allAgents = snapshot?.agents ?? [];
  const memberName = (id: string) =>
    snapshot?.members.find((m) => m.id === id)?.displayName ??
    wsOverview?.members.find((m) => m.id === id)?.displayName ??
    id;

  const inputCls =
    "w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink disabled:bg-sunken disabled:text-ink-3";

  // ---- Handlers ----

  async function handleSaveProfile() {
    if (!profName.trim()) {
      onToast("名字不能为空");
      return;
    }
    setSavingProfile(true);
    try {
      const splitList = (raw: string) =>
        raw
          .split(/[,，、\n]+/)
          .map((s) => s.trim())
          .filter(Boolean);
      await rossyApi.updateMyProfile({
        displayName: profName.trim(),
        githubLogin: profGithub.trim() || null,
        defaultAutonomy: profAutonomy,
        manifest: {
          roles: splitList(profRoles),
          keywords: splitList(profKeywords),
          summary: profSummary.trim(),
        },
      });
      onToast("个人资料已保存");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingProfile(false);
    }
  }

  /**
   * One-click connect / repair without creating orphan agents:
   * - If user already has an active agent of this kind, rotate its token and rewrite local config.
   * - Otherwise register a new agent, write local config, and auto-revoke if local write fails.
   * - Always uses activeProfile.serverUrl (never an unsaved draft URL).
   */
  async function handleInstallOrRepairAgent(kind: AgentKind) {
    if (!snapshot) return;
    setInstallingKind(kind);
    const activeServerUrl = activeProfile.serverUrl || getServerUrl();
    const existingOwn = myAgents.find((a) => a.kind === kind && !a.revokedAt);
    const isDesktop = isTauriRuntime();

    try {
      let agentId: string;
      let freshToken: string;
      let createdNew = false;

      if (existingOwn) {
        const rotated = await rossyApi.rotateAgentToken(existingOwn.id);
        agentId = existingOwn.id;
        freshToken = rotated.token;
      } else {
        const reg = await rossyApi.registerAgent({
          name: `${currentMember?.displayName ?? activeProfile.displayName} ${kind}`,
          ownerMemberId: currentMemberId,
          kind,
          transport:
            !isDesktop || kind === "openclaw" || kind === "langgraph"
              ? "mcp_http"
              : "mcp_stdio",
          autonomyCap: "L3_AUTONOMOUS",
          presence: "online",
        });
        agentId = reg.agent.id;
        freshToken = reg.agent.token;
        createdNew = true;
      }

      if (isDesktop) {
        try {
          const msg = await nativeBridge.installAgentBridge({
            kind,
            serverUrl: activeServerUrl,
            agentId,
            agentToken: freshToken,
          });
          onToast(msg || `已写入 ${kind} 本机配置`);
        } catch (writeErr) {
          if (createdNew) {
            await rossyApi.revokeAgentToken(agentId).catch(() => {});
          }
          throw writeErr;
        }
      } else {
        setFreshTokenBanner({
          agentName: getAgentDisplayName(kind),
          agentId,
          kind,
          token: freshToken,
          serverUrl: activeServerUrl,
        });
        setShowAdvancedAgentSetup(true);
        onToast(`已生成 ${getAgentDisplayName(kind)} 手动接入配置与令牌`);
      }

      await loadLocalEnv();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingKind(null);
    }
  }

  async function handleToggleAgentScope(ag: AgentInfo, scope: AgentScope) {
    setBusyAgentId(ag.id);
    try {
      const has = ag.scopes.includes(scope);
      const next = has ? ag.scopes.filter((s) => s !== scope) : [...ag.scopes, scope];
      await rossyApi.updateAgentPermissions(ag.id, { scopes: next });
      onToast(`已更新 ${ag.name} 权限`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleToggleAgentProjectScope(ag: AgentInfo) {
    if (!snapshot) return;
    setBusyAgentId(ag.id);
    try {
      const restricted =
        ag.allowedProjectIds.length === 1 &&
        ag.allowedProjectIds[0] === snapshot.project.id;
      await rossyApi.updateAgentPermissions(ag.id, {
        allowedProjectIds: restricted ? [] : [snapshot.project.id],
      });
      onToast(restricted ? "已放开到全部项目" : "已限定为仅当前项目");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleRegisterWebhook() {
    if (!privName.trim() || !privWebhook.trim()) {
      onToast("请填写 Agent 名称和 Webhook 地址");
      return;
    }
    setSavingWebhook(true);
    try {
      const reg = await rossyApi.registerAgent({
        name: privName.trim(),
        ownerMemberId: currentMemberId,
        kind: privKind,
        transport: "webhook",
        autonomyCap: "L3_AUTONOMOUS",
        presence: "online",
        webhookUrl: privWebhook.trim(),
        webhookSecret: privSecret.trim() || generateRandomWebhookSecret(),
      });
      setFreshTokenBanner({
        agentName: privName.trim(),
        agentId: reg.agent.id,
        kind: privKind,
        token: reg.agent.token,
        serverUrl: activeProfile.serverUrl || getServerUrl(),
      });
      setPrivSecret(generateRandomWebhookSecret());
      onToast(`已登记 Webhook Agent（${reg.agent.id}）`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWebhook(false);
    }
  }

  async function handleTestWebhook(ag: AgentInfo) {
    setBusyAgentId(ag.id);
    try {
      await rossyApi.testAgentWebhook(ag.id);
      onToast(`已向 ${ag.name} 发送测试事件`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleSaveTier1Settings() {
    let hasKey = deviceSettings.tier1HasKeychainKey;
    if (tier1NewKey.trim()) {
      if (isTauriRuntime()) {
        const saved = await saveSecretValue("tier1_api_key", tier1NewKey.trim());
        if (!saved) {
          onToast("写入系统钥匙串失败");
          return;
        }
        hasKey = true;
        setTier1NewKey("");
      } else {
        onToast("浏览器预览不保存 API Key，请在桌面端写入钥匙串");
        return;
      }
    }
    onUpdateDeviceSettings({
      ...deviceSettings,
      tier1ApiBase: tier1ApiBase.trim(),
      tier1Model: tier1Model.trim() || "gpt-4o-mini",
      tier1HasKeychainKey: hasKey,
    });
    onToast("初筛模型设置已保存");
  }

  async function handleClearTier1Key() {
    await deleteSecretValue("tier1_api_key");
    onUpdateDeviceSettings({ ...deviceSettings, tier1HasKeychainKey: false });
    onToast("已从钥匙串清除初筛 API Key");
  }

  async function handleTestTier1() {
    if (!isTauriRuntime()) {
      onToast("初筛测试需要在 Rossy 桌面端运行");
      return;
    }
    setTestingTier1(true);
    setTier1TestOutput(null);
    try {
      const res = await nativeBridge.runTier1Triage({
        requestText: "请确认登录刷新宽限期的后端接口返回字段并补充单元测试",
        memberSummary: currentMember?.manifest.summary || "研发成员",
        keywords: currentMember?.manifest.keywords ?? ["接口", "测试"],
        ...(tier1ApiBase.trim() ? { apiBaseUrl: tier1ApiBase.trim() } : {}),
        ...(tier1Model.trim() ? { model: tier1Model.trim() } : {}),
        ...(tier1NewKey.trim() ? { apiKey: tier1NewKey.trim() } : {}),
      });
      if (res) {
        setTier1TestOutput(
          `引擎：${res.engine} · 判定：${res.verdict}（${Math.round(res.confidence * 100)}%）· ${res.reason}`,
        );
      }
    } catch (err) {
      setTier1TestOutput(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingTier1(false);
    }
  }

  function startEditGroup(g: ProjectGroup) {
    setEditingGroupId(g.id);
    setGrpName(g.name);
    setGrpDesc(g.description);
    setGrpColor(g.color);
    setGrpMemberIds(g.memberIds);
  }

  function startNewGroup() {
    setEditingGroupId("__new__");
    setGrpName("");
    setGrpDesc("");
    setGrpColor("terracotta");
    setGrpMemberIds([currentMemberId]);
  }

  async function handleSaveGroup() {
    if (!snapshot || !grpName.trim()) {
      onToast("小组名称不能为空");
      return;
    }
    setSavingGroup(true);
    try {
      if (editingGroupId === "__new__") {
        await rossyApi.createGroup(snapshot.project.id, {
          name: grpName.trim(),
          description: grpDesc.trim(),
          color: grpColor,
          memberIds: grpMemberIds,
        });
        onToast(`已新建小组 ${grpName.trim()}`);
      } else if (editingGroupId) {
        await rossyApi.updateGroup(editingGroupId, {
          name: grpName.trim(),
          description: grpDesc.trim(),
          color: grpColor,
          memberIds: grpMemberIds,
        });
        onToast(`已更新小组 ${grpName.trim()}`);
      }
      setEditingGroupId(null);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleSaveProject() {
    if (!snapshot || !projName.trim()) {
      onToast("项目名称不能为空");
      return;
    }
    setSavingProject(true);
    try {
      await rossyApi.updateProjectSettings(snapshot.project.id, {
        name: projName.trim(),
        description: projDesc.trim(),
        defaultTrack: projTrack,
        maxAutoHops: projMaxHops,
        autoGraphFromBlockingRequest: projAutoGraph,
      });
      onToast("项目设置已保存");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingProject(false);
    }
  }

  async function handleCreateChatBot() {
    if (!snapshot) return;
    if (!botName.trim() || !botWebhookUrl.trim()) {
      onToast("请填写群机器人名称和 Webhook 地址");
      return;
    }
    setSavingBot(true);
    try {
      await rossyApi.createProjectChatBot(snapshot.project.id, {
        platform: botPlatform,
        name: botName.trim(),
        webhookUrl: botWebhookUrl.trim(),
        ...(botSecret.trim() ? { secret: botSecret.trim() } : {}),
        events: botEvents,
        enabled: true,
      });
      setBotWebhookUrl("");
      setBotSecret("");
      setShowAddBotForm(false);
      onToast("已添加群机器人通知通道");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingBot(false);
    }
  }

  async function handleToggleChatBot(bot: ProjectChatBotChannel) {
    if (!snapshot) return;
    setBusyBotId(bot.id);
    try {
      await rossyApi.updateProjectChatBot(snapshot.project.id, bot.id, {
        enabled: !bot.enabled,
      });
      onToast(bot.enabled ? `已暂停 ${bot.name}` : `已启用 ${bot.name}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyBotId(null);
    }
  }

  async function handleTestChatBot(bot: ProjectChatBotChannel) {
    if (!snapshot) return;
    setBusyBotId(bot.id);
    try {
      const res = await rossyApi.testProjectChatBot(snapshot.project.id, bot.id);
      if (res.ok) {
        onToast(`测试消息已成功发送到 ${bot.name}`);
      } else {
        onToast(res.error || "发送测试消息失败");
      }
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
      onRefresh();
    } finally {
      setBusyBotId(null);
    }
  }

  async function handleDeleteChatBot(bot: ProjectChatBotChannel) {
    if (!snapshot) return;
    setBusyBotId(bot.id);
    try {
      await rossyApi.deleteProjectChatBot(snapshot.project.id, bot.id);
      onToast(`已删除群机器人 ${bot.name}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyBotId(null);
    }
  }

  const navGroups: Array<"我" | "我的 Agent 与本机" | "工作空间与项目"> = [
    "我",
    "我的 Agent 与本机",
    "工作空间与项目",
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("设置中心", "Settings")}
      data-allow-swipe-nav="true"
      className="fixed inset-0 z-50 flex flex-col bg-paper"
    >
      {/* Top bar */}
      <div className="flex shrink-0 items-center justify-between gap-4 border-b border-rule bg-surface px-6 py-3">
        <div className="flex items-center gap-3">
          <h2 className="text-title font-semibold text-ink">{t("设置", "Settings")}</h2>
          <span className="text-caption text-ink-3">
            {activeProfile.workspaceName} · {activeProfile.displayName}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <LanguageToggle compact />
          <div className="relative w-64">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-3" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("搜索设置项…", "Search settings…")}
              aria-label={t("搜索设置项", "Search settings")}
              className="w-full rounded-tag border border-rule bg-paper py-1 pl-8 pr-2.5 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink focus:bg-surface"
            />
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("关闭设置", "Close settings")}
            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
          >
            <X className="h-3.5 w-3.5" />
            {t("关闭", "Close")}
          </button>
        </div>
      </div>

      {/* Main split */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left nav */}
        <nav className="w-[228px] shrink-0 overflow-y-auto border-r border-rule bg-paper px-3 py-4">
          {navGroups.map((grp) => {
            const items = filteredSections.filter((s) => s.group === grp);
            if (items.length === 0) return null;
            return (
              <div key={grp} className="mb-5">
                <div className="mb-1.5 flex items-center gap-1.5 px-2.5 text-caption font-medium text-ink-3">
                  <span>{isEn ? items[0]!.groupEn : grp}</span>
                  {grp === "工作空间与项目" && !isWorkspaceAdmin && !isProjectAdmin && (
                    <Lock className="h-3 w-3" />
                  )}
                </div>
                <div className="space-y-0.5">
                  {items.map((item) => {
                    const active = section === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setSection(item.id)}
                        className={`flex w-full items-center justify-between rounded-btn px-2.5 py-1.5 text-left text-body ${
                          active
                            ? "bg-surface font-medium text-ink shadow-xs"
                            : "text-ink-2 hover:bg-hover hover:text-ink"
                        }`}
                      >
                        <span className="truncate">{isEn ? item.labelEn : item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {/* Right content */}
        <div className="min-w-0 flex-1 overflow-y-auto px-8 py-6">
          <div className="mx-auto max-w-3xl space-y-6">
            <div className="border-b border-rule pb-3">
              <h3 className="text-display font-semibold text-ink">
                {isEn ? activeMeta.labelEn : activeMeta.label}
              </h3>
              <p className="mt-1 text-caption text-ink-3">
                {isEn ? activeMeta.scopeHintEn : activeMeta.scopeHint}
              </p>
            </div>

            {/* 1. Profile */}
            {section === "profile" && (
              <div className="space-y-4">
                {!snapshot ? (
                  <p className="text-body text-ink-2">离线状态下无法修改服务端资料，请先恢复连接。</p>
                ) : (
                  <div className="space-y-4 rounded-card border border-rule bg-surface p-5">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="mb-1 block text-caption font-medium text-ink-2">
                          显示名称
                        </label>
                        <input
                          value={profName}
                          onChange={(e) => setProfName(e.target.value)}
                          className={inputCls}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-caption font-medium text-ink-2">
                          GitHub 用户名
                        </label>
                        <input
                          value={profGithub}
                          onChange={(e) => setProfGithub(e.target.value)}
                          placeholder="用于关联 PR 与分支归属"
                          className={inputCls}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-caption font-medium text-ink-2">
                        我的默认自治方式
                      </label>
                      <select
                        value={profAutonomy}
                        onChange={(e) => setProfAutonomy(e.target.value as AutonomyLevel)}
                        className={inputCls}
                      >
                        <option value="L1_STRICT_DRAFT">每次先确认（所有回复与请求都进草稿）</option>
                        <option value="L2_SEMI_AUTO">完成前确认（进度自动同步，完工与发请求前先问我）</option>
                        <option value="L3_AUTONOMOUS">自动推进（低风险高把握自动发出，遇到风险再问我）</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="mb-1 block text-caption font-medium text-ink-2">
                          角色标签（用于 Agent 分工研判）
                        </label>
                        <input
                          value={profRoles}
                          onChange={(e) => setProfRoles(e.target.value)}
                          placeholder="例如：后端、支付接口"
                          className={inputCls}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-caption font-medium text-ink-2">
                          负责方向关键词（顿号或逗号分隔）
                        </label>
                        <input
                          value={profKeywords}
                          onChange={(e) => setProfKeywords(e.target.value)}
                          placeholder="例如：鉴权、订单、账单、API"
                          className={inputCls}
                        />
                      </div>
                    </div>

                    <div>
                      <label className="mb-1 block text-caption font-medium text-ink-2">
                        职责说明
                      </label>
                      <textarea
                        rows={2}
                        value={profSummary}
                        onChange={(e) => setProfSummary(e.target.value)}
                        placeholder="简述你负责的范围，方便同事和 Agent 准确推荐分工"
                        className={inputCls}
                      />
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={savingProfile}
                        onClick={() => void handleSaveProfile()}
                        className="rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        {savingProfile ? "正在保存…" : "保存资料"}
                      </button>
                    </div>
                  </div>
                )}

                {snapshot && (
                  <div className="rounded-card border border-rule bg-surface p-5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-body font-medium text-ink">修改登录密码</div>
                        <div className="text-caption text-ink-3">
                          修改后其他设备上的登录会话将自动下线
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setShowChangePwd((v) => !v);
                          setCurPwd("");
                          setNewPwd("");
                          setConfirmNewPwd("");
                        }}
                        className="rounded-btn border border-rule-strong bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-hover"
                      >
                        {showChangePwd ? "收起" : "修改密码"}
                      </button>
                    </div>
                    {showChangePwd && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (newPwd.trim().length < 6) {
                            onToast("新密码长度至少为 6 位");
                            return;
                          }
                          if (newPwd !== confirmNewPwd) {
                            onToast("两次输入的新密码不一致");
                            return;
                          }
                          setChangingPwd(true);
                          void rossyApi
                            .changePassword({ currentPassword: curPwd, newPassword: newPwd })
                            .then((res) => {
                              setCurPwd("");
                              setNewPwd("");
                              setConfirmNewPwd("");
                              setShowChangePwd(false);
                              onToast(
                                res.revokedOtherSessions > 0
                                  ? `密码已修改，已下线其他 ${res.revokedOtherSessions} 个设备会话`
                                  : "登录密码已修改",
                              );
                            })
                            .catch((err) => {
                              onToast(err instanceof Error ? err.message : String(err));
                            })
                            .finally(() => setChangingPwd(false));
                        }}
                        className="mt-4 space-y-3 border-t border-rule pt-4"
                      >
                        <div>
                          <label className="mb-1 block text-caption font-medium text-ink-2">
                            当前密码
                          </label>
                          <input
                            type="password"
                            required
                            autoComplete="current-password"
                            value={curPwd}
                            onChange={(e) => setCurPwd(e.target.value)}
                            className={inputCls}
                          />
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="mb-1 block text-caption font-medium text-ink-2">
                              新密码（至少 6 位）
                            </label>
                            <input
                              type="password"
                              required
                              minLength={6}
                              autoComplete="new-password"
                              value={newPwd}
                              onChange={(e) => setNewPwd(e.target.value)}
                              className={inputCls}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-caption font-medium text-ink-2">
                              确认新密码
                            </label>
                            <input
                              type="password"
                              required
                              minLength={6}
                              autoComplete="new-password"
                              value={confirmNewPwd}
                              onChange={(e) => setConfirmNewPwd(e.target.value)}
                              className={inputCls}
                            />
                          </div>
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={changingPwd}
                            className="rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                          >
                            {changingPwd ? "正在提交…" : "确认修改密码"}
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 2. Notifications */}
            {section === "notifications" && (
              <div className="space-y-4 rounded-card border border-rule bg-surface p-5 text-body">
                <label className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-ink">开启桌面通知</div>
                    <div className="text-caption text-ink-3">仅推送需要你处理的高优先级事项</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={deviceSettings.notifications.desktopEnabled}
                    onChange={(e) =>
                      onUpdateDeviceSettings({
                        ...deviceSettings,
                        notifications: {
                          ...deviceSettings.notifications,
                          desktopEnabled: e.target.checked,
                        },
                      })
                    }
                    className="h-4 w-4 accent-ink"
                  />
                </label>

                <div className="space-y-2.5 border-t border-rule pt-4 text-body">
                  {(
                    [
                      ["requests", "发给我的请求"],
                      ["elicitations", "需要我回答的分工确认"],
                      ["drafts", "Agent 草稿待确认"],
                      ["conflicts", "我参与的文件冲突"],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="flex items-center justify-between">
                      <span className="text-ink-2">{label}</span>
                      <input
                        type="checkbox"
                        disabled={!deviceSettings.notifications.desktopEnabled}
                        checked={deviceSettings.notifications[key]}
                        onChange={(e) =>
                          onUpdateDeviceSettings({
                            ...deviceSettings,
                            notifications: {
                              ...deviceSettings.notifications,
                              [key]: e.target.checked,
                            },
                          })
                        }
                        className="h-4 w-4 accent-ink"
                      />
                    </label>
                  ))}
                </div>

                <div className="border-t border-rule pt-4">
                  <label className="flex items-center justify-between">
                    <span className="font-medium text-ink">免打扰时段</span>
                    <input
                      type="checkbox"
                      checked={deviceSettings.notifications.dndEnabled}
                      onChange={(e) =>
                        onUpdateDeviceSettings({
                          ...deviceSettings,
                          notifications: {
                            ...deviceSettings.notifications,
                            dndEnabled: e.target.checked,
                          },
                        })
                      }
                      className="h-4 w-4 accent-ink"
                    />
                  </label>
                  {deviceSettings.notifications.dndEnabled && (
                    <div className="mt-2.5 flex items-center gap-2 text-caption text-ink-2">
                      <input
                        type="time"
                        value={deviceSettings.notifications.dndStart}
                        onChange={(e) =>
                          onUpdateDeviceSettings({
                            ...deviceSettings,
                            notifications: {
                              ...deviceSettings.notifications,
                              dndStart: e.target.value,
                            },
                          })
                        }
                        className="rounded-tag border border-rule bg-paper px-2 py-1 text-ink"
                      />
                      <span>至</span>
                      <input
                        type="time"
                        value={deviceSettings.notifications.dndEnd}
                        onChange={(e) =>
                          onUpdateDeviceSettings({
                            ...deviceSettings,
                            notifications: {
                              ...deviceSettings.notifications,
                              dndEnd: e.target.value,
                            },
                          })
                        }
                        className="rounded-tag border border-rule bg-paper px-2 py-1 text-ink"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 3. My Agents — Clean 3-Step Primary Wizard + Manage + Collapsed Advanced Drawers */}
            {section === "my_agents" && (
              <div className="space-y-5">
                <AgentConnectFlow
                  snapshot={snapshot}
                  activeProfile={activeProfile}
                  onRefresh={onRefresh}
                  onToast={onToast}
                  onRunSimulation={onRunSimulation}
                  onCloseModal={onClose}
                  simBusy={simBusy}
                  variant="embedded"
                />

                {onClearSimulation &&
                  snapshot?.nodes.some((n) => n.id.startsWith("node_sim_")) && (
                    <div className="flex items-center justify-between gap-2 rounded-btn border border-rule bg-paper px-3.5 py-2 text-caption text-ink-2">
                      <span>当前项目包含单人模拟演练数据，可随时一键清理。</span>
                      <button
                        type="button"
                        disabled={simBusy}
                        onClick={() => onClearSimulation()}
                        className="shrink-0 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                      >
                        清理演示
                      </button>
                    </div>
                  )}

                {/* My registered agents + scopes + rotate/revoke (hidden cleanly when 0 so newcomers stay focused) */}
                {myAgents.length > 0 && (
                  <section className="space-y-2.5">
                    <h4 className="text-section font-semibold text-ink">
                      已接入的 AI（{myAgents.length}）
                    </h4>
                    <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                      {myAgents.map((ag) => {
                        const isRevoked = Boolean(ag.revokedAt);
                        const isLive = !isRevoked && Boolean(ag.lastHeartbeatAt);
                        const isBusy = busyAgentId === ag.id;
                        const restrictedToCurrent =
                          snapshot &&
                          ag.allowedProjectIds.length === 1 &&
                          ag.allowedProjectIds[0] === snapshot.project.id;
                        return (
                          <div key={ag.id} className="space-y-2.5 px-4 py-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <IdentityDot memberId={ag.ownerMemberId} agent />
                                <span
                                  className={`text-body font-medium ${
                                    isRevoked ? "text-ink-3 line-through" : "text-ink"
                                  }`}
                                >
                                  {ag.name}
                                </span>
                                <span className="font-mono text-caption text-ink-3">
                                  {ag.kind}
                                </span>
                                {!isRevoked && (
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 text-caption ${
                                      isLive
                                        ? "bg-done-soft font-medium text-done"
                                        : "bg-sunken text-ink-3"
                                    }`}
                                  >
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${
                                        isLive ? "bg-done" : "bg-ink-3"
                                      }`}
                                    />
                                    {isLive ? "已连通" : "待首次连入"}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 text-caption">
                                {!isRevoked && ag.webhookUrl && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleTestWebhook(ag)}
                                    className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                                  >
                                    <Send className="h-3 w-3" />
                                    测试推送
                                  </button>
                                )}
                                {!isRevoked && (
                                  <>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => void handleToggleAgentProjectScope(ag)}
                                      className="rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                                    >
                                      {restrictedToCurrent ? "仅当前项目" : "全部项目"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={async () => {
                                        setBusyAgentId(ag.id);
                                        try {
                                          const r = await rossyApi.rotateAgentToken(ag.id);
                                          setFreshTokenBanner({
                                            agentName: ag.name,
                                            agentId: ag.id,
                                            kind: ag.kind,
                                            token: r.token,
                                            serverUrl: activeProfile.serverUrl || getServerUrl(),
                                          });
                                          setShowAdvancedAgentSetup(true);
                                          onToast("已生成新令牌与手动配置，已在下方高级区展开");
                                          onRefresh();
                                        } catch (err) {
                                          onToast(err instanceof Error ? err.message : String(err));
                                        } finally {
                                          setBusyAgentId(null);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                      换令牌
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    setConfirmAction({
                                      title: isRevoked ? `恢复 ${ag.name}` : `吊销 ${ag.name}`,
                                      description: isRevoked
                                        ? "恢复后将签发一枚全新令牌，旧令牌继续失效。"
                                        : "吊销后该 Agent 的所有 MCP 与 Webhook 调用都会立即被拒绝。",
                                      confirmLabel: isRevoked ? "恢复并签发新令牌" : "确认吊销",
                                      danger: !isRevoked,
                                      run: async () => {
                                        if (isRevoked) {
                                          const r = await rossyApi.restoreAgentToken(ag.id);
                                          setFreshTokenBanner({
                                            agentName: ag.name,
                                            agentId: ag.id,
                                            kind: ag.kind,
                                            token: r.token,
                                            serverUrl: activeProfile.serverUrl || getServerUrl(),
                                          });
                                          setShowAdvancedAgentSetup(true);
                                          onToast(`已恢复 ${ag.name}，新令牌已在下方高级区展开`);
                                        } else {
                                          await rossyApi.revokeAgentToken(ag.id);
                                          onToast(`已吊销 ${ag.name}`);
                                        }
                                        onRefresh();
                                      },
                                    })
                                  }
                                  className={`rounded-btn border px-2 py-0.5 font-medium ${
                                    isRevoked
                                      ? "border-rule bg-surface text-ink hover:bg-sunken"
                                      : "border-collide/40 bg-surface text-collide hover:bg-collide-soft"
                                  }`}
                                >
                                  {isRevoked ? "恢复" : "吊销"}
                                </button>
                              </div>
                            </div>

                            {!isRevoked && (
                              <div className="space-y-1.5">
                                <div className="flex flex-wrap gap-1.5">
                                  {SCOPE_LABELS.map((sc) => {
                                    const on = ag.scopes.includes(sc.id);
                                    return (
                                      <button
                                        key={sc.id}
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleToggleAgentScope(ag, sc.id)}
                                        className={`rounded-tag border px-2 py-0.5 text-caption ${
                                          on
                                            ? "border-ink bg-paper font-medium text-ink"
                                            : "border-rule bg-surface text-ink-3 hover:text-ink-2"
                                        }`}
                                      >
                                        {sc.label}
                                      </button>
                                    );
                                  })}
                                </div>
                                {!ag.scopes.includes("write_graph") && (
                                  <div className="text-caption text-ink-3">
                                    未开启提议建图；点击上方提议建图即可允许该 Agent 发起待确认建图提案。
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Collapsible Drawer 1: Advanced Manual MCP / Cursor / SKILL.md / Private Webhook */}
                <section className="rounded-card border border-rule bg-surface">
                  <button
                    type="button"
                    data-testid="toggle-advanced-agent-setup"
                    aria-expanded={showAdvancedAgentSetup}
                    onClick={() => setShowAdvancedAgentSetup((v) => !v)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-paper"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <SlidersHorizontal className="h-4 w-4 shrink-0 text-ink-3" />
                      <div className="min-w-0">
                        <div className="text-body font-medium text-ink">
                          高级接入与手动配置
                        </div>
                        <div className="truncate text-caption text-ink-3">
                          Cursor / OpenClaw / LangGraph、手动复制 MCP JSON、独立下载 SKILL.md 与私人 Webhook
                        </div>
                      </div>
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-ink-3 transition-transform ${
                        showAdvancedAgentSetup ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  {showAdvancedAgentSetup && (
                    <div className="space-y-4 border-t border-rule px-4 py-4">
                      {freshTokenBanner && freshMcpGuide && (
                        <div className="space-y-3 rounded-card border border-rule-strong bg-paper p-4">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="text-body font-semibold text-ink">
                                {freshTokenBanner.agentName} · 手动 MCP 接入配置
                              </div>
                              <div className="mt-0.5 text-caption text-ink-3">
                                令牌仅显示这一次，请直接复制下方配置粘贴到你的客户端。
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setFreshTokenBanner(null)}
                              className="shrink-0 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
                            >
                              收起
                            </button>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-tag border border-rule bg-surface px-3 py-2 text-caption">
                            <div className="min-w-0">
                              <span className="text-ink-3">MCP 端点：</span>
                              <span className="select-all break-all font-mono text-ink">
                                {freshMcpGuide.endpointUrl}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyValue(
                                  "mcp-endpoint",
                                  freshMcpGuide.endpointUrl,
                                  "已复制远端 MCP 端点地址",
                                )
                              }
                              className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-paper px-2 py-0.5 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
                            >
                              {copiedKey === "mcp-endpoint" ? (
                                <Check className="h-3 w-3 text-done" />
                              ) : (
                                <Copy className="h-3 w-3" />
                              )}
                              复制端点
                            </button>
                          </div>

                          {freshMcpGuide.quickCommand && (
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2 text-caption">
                                <span className="font-medium text-ink">
                                  {freshMcpGuide.quickCommand.label}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleCopyValue(
                                      "mcp-quick-cmd",
                                      freshMcpGuide.quickCommand!.command,
                                      "已复制终端接入命令",
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken"
                                >
                                  {copiedKey === "mcp-quick-cmd" ? (
                                    <Check className="h-3 w-3 text-done" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  复制命令
                                </button>
                              </div>
                              <pre className="select-all overflow-x-auto whitespace-pre-wrap break-all rounded-tag border border-rule bg-surface px-3 py-2 font-mono text-caption text-ink">
                                {freshMcpGuide.quickCommand.command}
                              </pre>
                            </div>
                          )}

                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                              <span className="font-medium text-ink">{freshMcpGuide.formatLabel}</span>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleCopyValue(
                                      "mcp-snippet",
                                      freshMcpGuide.snippet,
                                      "已复制完整 MCP 配置，直接粘贴保存即可",
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-btn bg-ink px-2.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover"
                                >
                                  {copiedKey === "mcp-snippet" ? (
                                    <Check className="h-3 w-3 text-done" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  复制完整配置
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleCopyValue(
                                      "mcp-token",
                                      freshTokenBanner.token,
                                      "已复制个人 Agent 令牌",
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
                                >
                                  {copiedKey === "mcp-token" ? (
                                    <Check className="h-3 w-3 text-done" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  仅复制令牌
                                </button>
                              </div>
                            </div>
                            <pre className="select-all overflow-x-auto rounded-tag border border-rule bg-surface px-3 py-2.5 font-mono text-caption leading-relaxed text-ink">
                              {freshMcpGuide.snippet}
                            </pre>
                            <div className="space-y-0.5 text-caption text-ink-3">
                              <div>{freshMcpGuide.note}</div>
                              <div className="font-mono">
                                macOS：{freshMcpGuide.configPathMac} · Windows：{freshMcpGuide.configPathWin}
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Manual Streamable HTTP MCP per-client list */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <h5 className="text-body font-semibold text-ink">
                            {isTauriRuntime() ? "本机客户端桥接列表" : "按客户端生成手动 MCP 配置"}
                          </h5>
                          {isTauriRuntime() && (
                            <button
                              type="button"
                              onClick={() => void loadLocalEnv()}
                              className="inline-flex shrink-0 items-center gap-1 text-caption text-ink-2 hover:text-ink"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              重新检测
                            </button>
                          )}
                        </div>
                        <div className="divide-y divide-rule rounded-card border border-rule bg-paper/50">
                          {detected.map((item) => {
                            const existingOwn = myAgents.find(
                              (a) => a.kind === item.kind && !a.revokedAt,
                            );
                            const busy = installingKind === item.kind;
                            const isDesktop = isTauriRuntime();
                            return (
                              <div
                                key={item.kind}
                                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2 text-body font-medium text-ink">
                                    <span>{item.displayName}</span>
                                    {item.rossyConfigured && (
                                      <span className="rounded-tag bg-done-soft px-1.5 py-0.5 text-caption text-done">
                                        已配置
                                      </span>
                                    )}
                                    {!isDesktop && existingOwn && (
                                      <span className="rounded-tag bg-done-soft px-1.5 py-0.5 text-caption text-done">
                                        已登记
                                      </span>
                                    )}
                                  </div>
                                  <div className="mt-0.5 text-caption text-ink-3">
                                    {item.note} · {item.configPath}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  disabled={busy || !snapshot}
                                  onClick={() => void handleInstallOrRepairAgent(item.kind)}
                                  className="shrink-0 rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                                >
                                  {busy
                                    ? isDesktop
                                      ? "写入中…"
                                      : "生成中…"
                                    : isDesktop
                                      ? existingOwn
                                        ? "修复配置并刷新令牌"
                                        : "一键写入"
                                      : existingOwn
                                        ? "刷新并查看手动配置"
                                        : "生成手动配置"}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Standalone SKILL.md copy/download */}
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-rule bg-paper px-3.5 py-3">
                        <div className="min-w-0">
                          <div className="text-body font-medium text-ink">
                            协作规范文件（rossy-collab / SKILL.md）
                          </div>
                          <div className="mt-0.5 text-caption text-ink-3">
                            使用上方一键安装已自动包含此文件；仅手动配置其他客户端时需要单独下载。
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopyValue(
                                "skill-md-card",
                                ROSSY_COLLAB_SKILL_MD,
                                "已复制 SKILL.md 内容",
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink hover:bg-sunken"
                          >
                            {copiedKey === "skill-md-card" ? (
                              <Check className="h-3 w-3 text-done" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            复制 SKILL.md
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              downloadRossySkillFile("SKILL.md");
                              onToast("已开始下载 SKILL.md");
                            }}
                            className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink hover:bg-sunken"
                          >
                            <Download className="h-3 w-3" />
                            下载 SKILL.md
                          </button>
                        </div>
                      </div>

                      {/* Private Webhook */}
                      <div className="space-y-3 rounded-card border border-rule bg-paper p-3.5">
                        <div className="text-body font-semibold text-ink">
                          登记私人 Webhook（OpenClaw / LangGraph）
                        </div>
                        <div className="grid grid-cols-1 gap-3 text-caption sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-ink-2">框架类型</label>
                            <select
                              value={privKind}
                              onChange={(e) => setPrivKind(e.target.value as "openclaw" | "langgraph")}
                              className={inputCls}
                            >
                              <option value="openclaw">OpenClaw</option>
                              <option value="langgraph">LangGraph</option>
                            </select>
                          </div>
                          <div>
                            <label className="mb-1 block text-ink-2">显示名称</label>
                            <input
                              value={privName}
                              onChange={(e) => setPrivName(e.target.value)}
                              className={inputCls}
                            />
                          </div>
                        </div>
                        <div className="grid grid-cols-1 gap-3 text-caption sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-ink-2">Webhook URL</label>
                            <input
                              value={privWebhook}
                              onChange={(e) => setPrivWebhook(e.target.value)}
                              className={`${inputCls} font-mono`}
                            />
                          </div>
                          <div>
                            <label className="mb-1 flex items-center justify-between text-ink-2">
                              <span>HMAC 签名密钥（自动随机生成）</span>
                              <button
                                type="button"
                                onClick={() => setPrivSecret(generateRandomWebhookSecret())}
                                className="text-ink-2 hover:text-ink"
                              >
                                重新生成
                              </button>
                            </label>
                            <input
                              value={privSecret}
                              onChange={(e) => setPrivSecret(e.target.value)}
                              className={`${inputCls} font-mono`}
                            />
                          </div>
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={savingWebhook || !snapshot}
                            onClick={() => void handleRegisterWebhook()}
                            className="rounded-btn bg-ink px-3.5 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                          >
                            {savingWebhook ? "登记中…" : "登记 Webhook"}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </section>

                {/* Collapsible Drawer 2: MCP Audit Logs */}
                <section className="rounded-card border border-rule bg-surface">
                  <button
                    type="button"
                    aria-expanded={showAgentAuditLogs}
                    onClick={() => setShowAgentAuditLogs((v) => !v)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-paper"
                  >
                    <div className="flex items-center gap-2 text-body font-medium text-ink">
                      <span>MCP 调用记录</span>
                      <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-2">
                        {auditLogs.length}
                      </span>
                    </div>
                    <ChevronDown
                      className={`h-4 w-4 shrink-0 text-ink-3 transition-transform ${
                        showAgentAuditLogs ? "rotate-180" : ""
                      }`}
                    />
                  </button>

                  {showAgentAuditLogs && (
                    <div className="space-y-2 border-t border-rule px-4 py-3">
                      <div className="flex items-center justify-end">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-ink-2">
                          <input
                            type="checkbox"
                            checked={auditOnlyDenied}
                            onChange={(e) => setAuditOnlyDenied(e.target.checked)}
                            className="accent-ink"
                          />
                          只看被拒绝的调用
                        </label>
                      </div>
                      <div className="max-h-56 divide-y divide-rule overflow-y-auto rounded-card border border-rule bg-paper/50 text-caption">
                        {auditLogs
                          .filter((l) => !auditOnlyDenied || l.status !== "ok")
                          .slice(0, 30)
                          .map((l) => (
                            <div
                              key={l.id}
                              className="flex items-center justify-between gap-2 px-3.5 py-2"
                            >
                              <div className="min-w-0">
                                <span className="font-medium text-ink">{l.agentName}</span>
                                <span className="mx-1.5 font-mono text-ink-2">{l.target}</span>
                                <span className="text-ink-3">{l.summary}</span>
                              </div>
                              <span
                                className={`shrink-0 font-mono ${
                                  l.status === "ok" ? "text-done" : "text-collide"
                                }`}
                              >
                                {l.status}
                              </span>
                            </div>
                          ))}
                        {auditLogs.length === 0 && (
                          <div className="px-4 py-6 text-center text-ink-3">暂无调用记录</div>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* 4. Device Settings (always accessible even when offline!) */}
            {section === "device" && (
              <div className="space-y-5">
                {/* Server connection */}
                <section className="space-y-2.5 rounded-card border border-rule bg-surface p-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-section font-semibold text-ink">服务器连接</h4>
                    <span
                      className={`inline-flex items-center gap-1.5 text-caption font-medium ${
                        serverOnline ? "text-done" : "text-collide"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          serverOnline ? "bg-done" : "bg-collide"
                        }`}
                      />
                      {serverOnline ? "已连接" : "已断开"}
                    </span>
                  </div>
                  <div className="rounded-tag bg-paper px-3 py-2 font-mono text-caption text-ink">
                    {activeProfile.serverUrl}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onSwitchServerLogin();
                      }}
                      className="rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-sunken"
                    >
                      切换到其他服务器 / 重新登录
                    </button>
                    <button
                      type="button"
                      onClick={onRefresh}
                      className="rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
                    >
                      立即重试连接
                    </button>
                  </div>
                </section>

                {/* Appearance Theme Selector */}
                <section className="space-y-3 rounded-card border border-rule bg-surface p-4 text-caption">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-section font-semibold text-ink">界面外观与主题</h4>
                    <span className="text-ink-3">仅这台电脑生效</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        {
                          id: "light" as ThemeMode,
                          title: "暖纸浅色",
                          desc: "瑞士象牙暖纸 + 陶土点睛",
                          icon: Sun,
                        },
                        {
                          id: "dark" as ThemeMode,
                          title: "曜石深色",
                          desc: "哑光曜石黑 + 暖琥珀微光",
                          icon: Moon,
                        },
                        {
                          id: "system" as ThemeMode,
                          title: "跟随系统",
                          desc: "随系统外观自动切换",
                          icon: Monitor,
                        },
                      ] as const
                    ).map((opt) => {
                      const active = (deviceSettings.themeMode ?? "light") === opt.id;
                      const Icon = opt.icon;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          data-testid={`theme-option-${opt.id}`}
                          onClick={() => {
                            onUpdateDeviceSettings({
                              ...deviceSettings,
                              themeMode: opt.id,
                            });
                            onToast(`外观主题已切换为 ${opt.title}`);
                          }}
                          className={`rounded-card border p-2.5 text-left transition-colors ${
                            active
                              ? "border-ink bg-sunken"
                              : "border-rule bg-paper hover:border-rule-strong"
                          }`}
                        >
                          <div className="flex items-center gap-1.5 text-body font-medium text-ink">
                            <Icon className="h-3.5 w-3.5 shrink-0 text-ink-2" />
                            <span>{opt.title}</span>
                          </div>
                          <div className="mt-0.5 text-caption text-ink-2">{opt.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Trackpad & Mouse Canvas Ergonomics */}
                <section className="space-y-3 rounded-card border border-rule bg-surface p-4 text-caption">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-section font-semibold text-ink">画布触控板与滚轮</h4>
                    <span className="text-ink-3">仅这台电脑生效</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        {
                          id: "auto" as CanvasInputMode,
                          title: "自动检测",
                          desc: "触控板双指平移，外接滚轮自动切缩放",
                        },
                        {
                          id: "trackpad" as CanvasInputMode,
                          title: "触控板优先",
                          desc: "双指二维平移画布，双指捏合缩放",
                        },
                        {
                          id: "mouse" as CanvasInputMode,
                          title: "鼠标滚轮优先",
                          desc: "滚轮直接缩放，按住空格拖曳平移",
                        },
                      ] as const
                    ).map((opt) => {
                      const active = (deviceSettings.canvasInputMode ?? "auto") === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            onUpdateDeviceSettings({
                              ...deviceSettings,
                              canvasInputMode: opt.id,
                            });
                            onToast(`画布交互已切换为 ${opt.title}`);
                          }}
                          className={`rounded-card border p-2.5 text-left transition-colors ${
                            active
                              ? "border-ink bg-sunken"
                              : "border-rule bg-paper hover:border-rule-strong"
                          }`}
                        >
                          <div className="text-body font-medium text-ink">{opt.title}</div>
                          <div className="mt-0.5 text-caption text-ink-2">{opt.desc}</div>
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-rule pt-2.5 text-caption text-ink-2">
                    <span>
                      返回 / 前进：<span className="font-mono text-ink">{SHORTCUTS.navBack}</span> /{" "}
                      <span className="font-mono text-ink">{SHORTCUTS.navForward}</span>
                      {SHORTCUTS.mac ? "（非画布区支持双指右滑返回）" : ""}
                    </span>
                    <span>
                      缩放：<span className="font-mono text-ink">{SHORTCUTS.zoomIn}</span> /{" "}
                      <span className="font-mono text-ink">{SHORTCUTS.zoomOut}</span> /{" "}
                      <span className="font-mono text-ink">{SHORTCUTS.zoomReset}</span>
                    </span>
                    <span>
                      删除选中节点：<span className="font-mono text-ink">{SHORTCUTS.deleteNode}</span>
                    </span>
                  </div>
                </section>

                {/* Repo & Auto-Watch */}
                <section className="space-y-3 rounded-card border border-rule bg-surface p-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-section font-semibold text-ink">本机 Git 仓库与自动监听</h4>
                    <span className="text-caption text-ink-3">
                      {!isTauriRuntime()
                        ? "需要桌面端"
                        : deviceSettings.autoWatchEnabled
                          ? "后台监听中"
                          : "未开启"}
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      value={repoPathDraft}
                      onChange={(e) => setRepoPathDraft(e.target.value)}
                      placeholder="/Users/you/code/your-repo"
                      className={`${inputCls} font-mono`}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateDeviceSettings({
                          ...deviceSettings,
                          repoPath: repoPathDraft.trim(),
                        });
                        onToast("仓库路径已保存并生效");
                      }}
                      className="shrink-0 rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover"
                    >
                      保存路径
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-ink">
                      <input
                        type="checkbox"
                        disabled={!isTauriRuntime()}
                        checked={deviceSettings.autoWatchEnabled}
                        onChange={(e) => {
                          if (e.target.checked && !repoPathDraft.trim()) {
                            onToast("请先填写本机 Git 仓库绝对路径");
                            return;
                          }
                          onUpdateDeviceSettings({
                            ...deviceSettings,
                            repoPath: repoPathDraft.trim(),
                            autoWatchEnabled: e.target.checked,
                          });
                        }}
                        className="accent-ink"
                      />
                      自动同步分支变更与冲突检测
                    </label>
                    {snapshot && (
                      <select
                        value={deviceSettings.autoWatchTargetNodeId}
                        onChange={(e) =>
                          onUpdateDeviceSettings({
                            ...deviceSettings,
                            autoWatchTargetNodeId: e.target.value,
                          })
                        }
                        aria-label="默认上报节点"
                        className="rounded-tag border border-rule bg-surface px-2 py-1 text-caption text-ink outline-none focus:border-ink"
                      >
                        <option value="">自动选择首个研发节点</option>
                        {snapshot.nodes.map((n) => (
                          <option key={n.id} value={n.id}>
                            上报到：{n.title}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </section>

                {/* Local Runners & gh CLI */}
                <section className="space-y-3 rounded-card border border-rule bg-surface p-4 text-caption">
                  <div className="flex items-center justify-between">
                    <h4 className="text-section font-semibold text-ink">本地执行器与命令行工具</h4>
                    <select
                      value={deviceSettings.preferredRunner}
                      onChange={(e) =>
                        onUpdateDeviceSettings({
                          ...deviceSettings,
                          preferredRunner: e.target.value as "auto" | "codex" | "claude" | "agy",
                        })
                      }
                      aria-label="首选本地执行器"
                      className="rounded-tag border border-rule bg-surface px-2 py-1 text-ink outline-none focus:border-ink"
                    >
                      <option value="auto">默认执行器：自动选择</option>
                      <option value="agy">优先 Antigravity CLI</option>
                      <option value="codex">优先 Codex CLI</option>
                      <option value="claude">优先 Claude Code</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {runners.map((r) => (
                      <div
                        key={r.id}
                        className="flex items-center justify-between rounded-tag border border-rule bg-paper px-3 py-2"
                      >
                        <span className="font-medium text-ink">{r.label}</span>
                        <span className={r.installed ? "text-done" : "text-ink-3"}>
                          {r.installed ? "就绪" : "未安装"}
                        </span>
                      </div>
                    ))}
                  </div>
                  {ghStatus && (
                    <div className="text-ink-2">
                      GitHub CLI：{ghStatus.authenticated ? `已登录 ${ghStatus.account}` : ghStatus.note}
                    </div>
                  )}
                </section>

                {/* Tier-1 Triage Model (Keychain backed) */}
                <section className="space-y-3 rounded-card border border-rule bg-surface p-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-section font-semibold text-ink">后台初筛模型</h4>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-caption text-ink">
                      <input
                        type="checkbox"
                        checked={deviceSettings.tier1Enabled}
                        onChange={(e) =>
                          onUpdateDeviceSettings({
                            ...deviceSettings,
                            tier1Enabled: e.target.checked,
                          })
                        }
                        className="accent-ink"
                      />
                      启用
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-caption">
                    <div>
                      <label className="mb-1 block text-ink-2">OpenAI 兼容 API 地址</label>
                      <input
                        value={tier1ApiBase}
                        onChange={(e) => setTier1ApiBase(e.target.value)}
                        placeholder="留空则使用本机关键词快速初筛"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-ink-2">模型名称</label>
                      <input
                        value={tier1Model}
                        onChange={(e) => setTier1Model(e.target.value)}
                        placeholder="gpt-4o-mini"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </div>
                  <div className="text-caption">
                    <div className="mb-1 flex items-center justify-between text-ink-2">
                      <span className="inline-flex items-center gap-1">
                        <KeyRound className="h-3.5 w-3.5" />
                        API Key（加密存放在系统钥匙串，不落明文缓存）
                      </span>
                      {deviceSettings.tier1HasKeychainKey && (
                        <button
                          type="button"
                          onClick={() => void handleClearTier1Key()}
                          className="text-collide hover:underline"
                        >
                          清除已保存的 Key
                        </button>
                      )}
                    </div>
                    <input
                      type="password"
                      value={tier1NewKey}
                      onChange={(e) => setTier1NewKey(e.target.value)}
                      placeholder={
                        deviceSettings.tier1HasKeychainKey
                          ? "已在钥匙串保存；输入新值即可替换"
                          : "输入 API Key 后点击保存"
                      }
                      className={`${inputCls} font-mono`}
                    />
                  </div>
                  {tier1TestOutput && (
                    <div className="rounded-tag bg-paper px-3 py-2 text-caption text-ink-2">
                      {tier1TestOutput}
                    </div>
                  )}
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={testingTier1}
                      onClick={() => void handleTestTier1()}
                      className="rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                    >
                      {testingTier1 ? "测试中…" : "测试一次"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveTier1Settings()}
                      className="rounded-btn bg-ink px-3.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover"
                    >
                      保存模型设置
                    </button>
                  </div>
                </section>
              </div>
            )}

            {/* 5. Members & Invites */}
            {section === "members_invites" && (
              <div className="space-y-6">
                {!isWorkspaceAdmin && (
                  <div className="flex items-center gap-2 rounded-tag border border-rule bg-surface px-3.5 py-2 text-caption text-ink-2">
                    <Lock className="h-3.5 w-3.5 shrink-0" />
                    以下管理操作仅工作空间管理员可修改，当前为只读视图。
                  </div>
                )}

                <section className="space-y-2">
                  <h4 className="text-section font-semibold text-ink">
                    成员列表（{(wsOverview?.members ?? snapshot?.members ?? []).length}）
                  </h4>
                  <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                    {(wsOverview?.members ?? snapshot?.members ?? []).map((m) => {
                      const isAdm = m.workspaceRole === "admin";
                      return (
                        <div
                          key={m.id}
                          className="flex items-center justify-between gap-3 px-4 py-3 text-body"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <IdentityDot memberId={m.id} />
                            <div className="min-w-0">
                              <div className="truncate font-medium text-ink">{m.displayName}</div>
                              <div className="truncate text-caption text-ink-3">
                                {m.email || m.id} · {m.manifest.summary}
                              </div>
                            </div>
                          </div>
                          <select
                            disabled={!isWorkspaceAdmin}
                            value={isAdm ? "admin" : "member"}
                            onChange={(e) => {
                              const nextRole = e.target.value as WorkspaceRole;
                              setConfirmAction({
                                title: `修改 ${m.displayName} 的角色`,
                                description: `将把 ${m.displayName} 调整为${
                                  nextRole === "admin" ? "工作空间管理员" : "普通成员"
                                }。`,
                                confirmLabel: "确认修改",
                                run: async () => {
                                  await rossyApi.updateMemberRole(m.id, nextRole);
                                  onToast("成员角色已更新");
                                  await loadWorkspaceOverview();
                                  onRefresh();
                                },
                              });
                            }}
                            aria-label={`${m.displayName} 角色`}
                            className="rounded-tag border border-rule bg-surface px-2 py-1 text-caption text-ink disabled:bg-sunken disabled:text-ink-3"
                          >
                            <option value="admin">管理员</option>
                            <option value="member">成员</option>
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-3">
                  <h4 className="text-section font-semibold text-ink">邀请链接</h4>
                  {isWorkspaceAdmin && (
                    <div className="flex flex-wrap items-end gap-2.5 rounded-card border border-rule bg-surface p-4 text-caption">
                      <div>
                        <label className="mb-1 block text-ink-2">角色</label>
                        <select
                          value={inviteRole}
                          onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                          className="rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-ink"
                        >
                          <option value="member">普通成员</option>
                          <option value="admin">管理员</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-ink-2">可用次数</label>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={inviteMaxUses}
                          onChange={(e) => setInviteMaxUses(Number(e.target.value) || 1)}
                          className="w-20 rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-ink"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-ink-2">有效期（小时）</label>
                        <input
                          type="number"
                          min={1}
                          max={720}
                          value={inviteHours}
                          onChange={(e) => setInviteHours(Number(e.target.value) || 24)}
                          className="w-24 rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-ink"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={creatingInvite}
                        onClick={async () => {
                          setCreatingInvite(true);
                          try {
                            await rossyApi.createInvite({
                              role: inviteRole,
                              maxUses: inviteMaxUses,
                              expiresInHours: inviteHours,
                            });
                            onToast("已生成新邀请码");
                            await loadWorkspaceOverview();
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : String(err));
                          } finally {
                            setCreatingInvite(false);
                          }
                        }}
                        className="rounded-btn bg-ink px-3.5 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        生成邀请码
                      </button>
                    </div>
                  )}

                  <div className="divide-y divide-rule rounded-card border border-rule bg-surface text-caption">
                    {(wsOverview?.invites ?? []).map((inv) => {
                      const inactive =
                        Boolean(inv.revokedAt) ||
                        inv.usedCount >= inv.maxUses ||
                        Date.parse(inv.expiresAt) < Date.now();
                      return (
                        <div
                          key={inv.code}
                          className={`flex items-center justify-between gap-3 px-4 py-2.5 ${
                            inactive ? "text-ink-3" : ""
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 font-mono text-body text-ink">
                              <span className={inactive ? "line-through text-ink-3" : ""}>
                                {inv.code}
                              </span>
                              <span className="font-sans text-caption text-ink-3">
                                {inv.role === "admin" ? "管理员" : "成员"} · 已用 {inv.usedCount}/
                                {inv.maxUses}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            {!inactive && (
                              <>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const link = `${activeProfile.serverUrl.replace(/\/$/, "")}/?invite=${encodeURIComponent(inv.code)}`;
                                    const ok = await copyTextToClipboard(link);
                                    setCopiedCode(`${inv.code}::link`);
                                    onToast(
                                      ok
                                        ? "已复制浏览器邀请链接，发给队友点开即可加入"
                                        : "复制受限，请直接复制邀请码",
                                    );
                                    setTimeout(() => setCopiedCode(null), 1500);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                                >
                                  {copiedCode === `${inv.code}::link` ? (
                                    <Check className="h-3 w-3 text-done" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  复制链接
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const ok = await copyTextToClipboard(inv.code);
                                    setCopiedCode(inv.code);
                                    if (ok) onToast("已复制邀请码");
                                    setTimeout(() => setCopiedCode(null), 1500);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                                >
                                  {copiedCode === inv.code ? (
                                    <Check className="h-3 w-3 text-done" />
                                  ) : (
                                    <Copy className="h-3 w-3" />
                                  )}
                                  邀请码
                                </button>
                              </>
                            )}
                            {isWorkspaceAdmin && !inactive && (
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmAction({
                                    title: "作废邀请码",
                                    description: `作废后邀请码 ${inv.code} 将立即失效，无法再用于加入工作空间。`,
                                    confirmLabel: "作废",
                                    danger: true,
                                    run: async () => {
                                      await rossyApi.revokeInvite(inv.code);
                                      onToast("邀请码已作废");
                                      await loadWorkspaceOverview();
                                    },
                                  })
                                }
                                className="rounded-btn border border-collide/40 px-2 py-0.5 text-collide hover:bg-collide-soft"
                              >
                                作废
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                    {(wsOverview?.invites ?? []).length === 0 && (
                      <div className="px-4 py-5 text-center text-ink-3">暂无邀请记录</div>
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* 6. Groups (create, rename, edit members, color, archive/restore!) */}
            {section === "groups" && snapshot && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-caption text-ink-2">
                    当前项目：{snapshot.project.name}（共 {snapshot.groups.length} 个小组）
                  </span>
                  <button
                    type="button"
                    onClick={startNewGroup}
                    className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新建小组
                  </button>
                </div>

                {editingGroupId && (
                  <div className="space-y-3 rounded-card border border-rule-strong bg-surface p-4">
                    <div className="text-section font-semibold text-ink">
                      {editingGroupId === "__new__" ? "新建小组" : "编辑小组"}
                    </div>
                    <div className="grid grid-cols-2 gap-3 text-caption">
                      <div>
                        <label className="mb-1 block text-ink-2">小组名称</label>
                        <input
                          value={grpName}
                          onChange={(e) => setGrpName(e.target.value)}
                          placeholder="例如：支付与账单"
                          className={inputCls}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-ink-2">标识色</label>
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {GROUP_COLORS.map((c) => {
                            const gt = GROUP_COLOR_TOKENS[c.id];
                            return (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => setGrpColor(c.id)}
                                className={`inline-flex items-center gap-1 rounded-tag border px-2 py-0.5 ${
                                  grpColor === c.id
                                    ? "border-ink font-medium text-ink"
                                    : "border-rule text-ink-2"
                                }`}
                              >
                                <GroupSwatch color={gt.spine} />
                                {c.label}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                    <div className="text-caption">
                      <label className="mb-1 block text-ink-2">说明</label>
                      <input
                        value={grpDesc}
                        onChange={(e) => setGrpDesc(e.target.value)}
                        placeholder="小组协作目标（可选）"
                        className={inputCls}
                      />
                    </div>
                    <div className="text-caption">
                      <label className="mb-1.5 block text-ink-2">小组成员</label>
                      <div className="flex flex-wrap gap-1.5">
                        {snapshot.members.map((m) => {
                          const on = grpMemberIds.includes(m.id);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() =>
                                setGrpMemberIds((prev) =>
                                  prev.includes(m.id)
                                    ? prev.filter((id) => id !== m.id)
                                    : [...prev, m.id],
                                )
                              }
                              className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-1 ${
                                on
                                  ? "border-ink bg-paper font-medium text-ink"
                                  : "border-rule bg-surface text-ink-2"
                              }`}
                            >
                              <IdentityDot memberId={m.id} />
                              {m.displayName}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingGroupId(null)}
                        className="rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-sunken"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={savingGroup || !grpName.trim()}
                        onClick={() => void handleSaveGroup()}
                        className="rounded-btn bg-ink px-3.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        {savingGroup ? "保存中…" : "保存小组"}
                      </button>
                    </div>
                  </div>
                )}

                <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                  {snapshot.groups.map((g) => {
                    const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                    const archived = Boolean(g.archivedAt);
                    const canEdit =
                      isProjectAdmin || g.createdByMemberId === currentMemberId;
                    return (
                      <div
                        key={g.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-body font-medium text-ink">
                            <GroupSwatch color={gt.spine} />
                            <span className={archived ? "line-through text-ink-3" : ""}>
                              {g.name}
                            </span>
                            <span className="text-caption text-ink-3">
                              {g.memberIds.length} 人
                            </span>
                            {archived && (
                              <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-caption text-ink-3">
                                已归档
                              </span>
                            )}
                          </div>
                          {g.description && (
                            <div className="mt-0.5 text-caption text-ink-3">{g.description}</div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-caption">
                          {canEdit && !archived && (
                            <button
                              type="button"
                              onClick={() => startEditGroup(g)}
                              className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 font-medium text-ink hover:bg-sunken"
                            >
                              编辑
                            </button>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmAction({
                                  title: archived ? `恢复小组 ${g.name}` : `归档小组 ${g.name}`,
                                  description: archived
                                    ? "恢复后该小组会重新显示在侧栏和筛选器中。"
                                    : "归档后小组会从侧栏隐藏，已有节点和讨论记录保持不变。",
                                  confirmLabel: archived ? "恢复" : "确认归档",
                                  danger: !archived,
                                  run: async () => {
                                    await rossyApi.archiveGroup(g.id, !archived);
                                    onToast(archived ? `已恢复 ${g.name}` : `已归档 ${g.name}`);
                                    onRefresh();
                                  },
                                })
                              }
                              className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                            >
                              {archived ? "恢复" : "归档"}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 6.5 Built-in Lightweight Coordinator Agent (Rossy Steward) */}
            {section === "steward" && snapshot && (
              <CoordinatorSettingsSection
                projectId={snapshot.project.id}
                projectName={snapshot.project.name}
                isAdmin={isProjectAdmin}
                onRefreshSnapshot={onRefresh}
                onToast={onToast}
              />
            )}

            {/* 7. Project Settings & Workspace Agent Governance */}
            {section === "project_governance" && snapshot && (
              <div className="space-y-6">
                <section className="space-y-3 rounded-card border border-rule bg-surface p-5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-section font-semibold text-ink">当前项目设置</h4>
                    {!isProjectAdmin && (
                      <span className="inline-flex items-center gap-1 text-caption text-ink-3">
                        <Lock className="h-3.5 w-3.5" />
                        仅项目管理员可修改
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-caption">
                    <div>
                      <label className="mb-1 block text-ink-2">项目名称</label>
                      <input
                        disabled={!isProjectAdmin}
                        value={projName}
                        onChange={(e) => setProjName(e.target.value)}
                        className={inputCls}
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-ink-2">新建节点默认类型</label>
                      <select
                        disabled={!isProjectAdmin}
                        value={projTrack}
                        onChange={(e) => setProjTrack(e.target.value as ProjectTrack)}
                        className={inputCls}
                      >
                        <option value="engineering">研发</option>
                        <option value="general">非研发</option>
                      </select>
                    </div>
                  </div>
                  <div className="text-caption">
                    <label className="mb-1 block text-ink-2">项目说明</label>
                    <input
                      disabled={!isProjectAdmin}
                      value={projDesc}
                      onChange={(e) => setProjDesc(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div className="border-t border-rule pt-2.5 text-caption">
                    <label className="flex cursor-pointer items-center justify-between gap-3">
                      <div>
                        <div className="font-medium text-ink">跨人阻塞请求自动连线</div>
                        <div className="text-ink-3">
                          成员发起跨人阻塞请求时，自动把对方对应节点连成前置依赖（或为无节点方补齐待认领前置卡）
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        disabled={!isProjectAdmin}
                        checked={projAutoGraph}
                        onChange={(e) => setProjAutoGraph(e.target.checked)}
                        className="h-4 w-4 shrink-0 accent-ink"
                      />
                    </label>
                  </div>
                  <div className="flex items-center justify-between text-caption">
                    <label className="flex items-center gap-2 text-ink-2">
                      <span>Agent 自动接力上限（防无限互发）</span>
                      <input
                        type="number"
                        min={0}
                        max={5}
                        disabled={!isProjectAdmin}
                        value={projMaxHops}
                        onChange={(e) => setProjMaxHops(Number(e.target.value) || 0)}
                        className="w-16 rounded-tag border border-rule bg-surface px-2 py-1 text-ink disabled:bg-sunken"
                      />
                    </label>
                    {isProjectAdmin && (
                      <button
                        type="button"
                        disabled={savingProject}
                        onClick={() => void handleSaveProject()}
                        className="rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                      >
                        {savingProject ? "保存中…" : "保存项目设置"}
                      </button>
                    )}
                  </div>
                </section>

                {/* Workspace Projects Archive / Restore / Delete Management */}
                <section
                  data-testid="workspace-projects-lifecycle-section"
                  className="space-y-3 rounded-card border border-rule bg-surface p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <Archive className="h-4 w-4 text-accent" />
                        <h4 className="text-section font-semibold text-ink">
                          空间项目管理（隐藏与删除）
                        </h4>
                      </div>
                      <p className="mt-1 text-caption text-ink-3">
                        已隐藏的项目（如快速上手项目）不会出现在左侧项目列表中，可随时在此恢复显示或彻底删除。空间内至少保留 1 个活跃项目。
                      </p>
                    </div>
                  </div>

                  {allWorkspaceProjects.length > 0 ? (
                    <div className="divide-y divide-rule rounded-tag border border-rule bg-paper text-caption">
                      {(() => {
                        const activeCount = allWorkspaceProjects.filter((p) => !p.archivedAt).length;
                        return allWorkspaceProjects.map((proj) => {
                          const isArchived = Boolean(proj.archivedAt);
                          const isCurrent = snapshot.project.id === proj.id;
                          const canMutateThis = isWorkspaceAdmin || Boolean(proj.adminMemberIds?.includes(currentMemberId));
                          const canHideOrDelete = isArchived || activeCount > 1;
                          const isBusy = busyProjectId === proj.id;
                          return (
                            <div
                              key={proj.id}
                              className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span
                                    className={`text-body font-medium ${
                                      isArchived ? "text-ink-3" : "text-ink"
                                    }`}
                                  >
                                    {proj.name}
                                  </span>
                                  {isCurrent && !isArchived && (
                                    <span className="rounded-tag bg-accent-soft px-1.5 py-0.5 text-accent">
                                      当前项目
                                    </span>
                                  )}
                                  {isArchived ? (
                                    <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-ink-3">
                                      已隐藏
                                    </span>
                                  ) : (
                                    <span className="rounded-tag bg-done-soft/60 px-1.5 py-0.5 text-done">
                                      活跃
                                    </span>
                                  )}
                                </div>
                                {proj.description && (
                                  <div className="mt-0.5 truncate text-ink-3">{proj.description}</div>
                                )}
                              </div>

                              {canMutateThis && (
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {isArchived ? (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={async () => {
                                        setBusyProjectId(proj.id);
                                        try {
                                          await rossyApi.archiveProject(proj.id, false);
                                          onToast(`已恢复显示项目 ${proj.name}`);
                                          await loadAllWorkspaceProjects();
                                          onProjectsChanged?.();
                                        } catch (err) {
                                          onToast(err instanceof Error ? err.message : String(err));
                                        } finally {
                                          setBusyProjectId(null);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                      恢复显示
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={isBusy || !canHideOrDelete}
                                      title={
                                        canHideOrDelete
                                          ? "从侧边栏隐藏该项目（可随时恢复）"
                                          : "至少需要保留 1 个活跃项目"
                                      }
                                      onClick={async () => {
                                        setBusyProjectId(proj.id);
                                        try {
                                          await rossyApi.archiveProject(proj.id, true);
                                          onToast(`已隐藏项目 ${proj.name}`);
                                          await loadAllWorkspaceProjects();
                                          onProjectsChanged?.(proj.id);
                                        } catch (err) {
                                          onToast(err instanceof Error ? err.message : String(err));
                                        } finally {
                                          setBusyProjectId(null);
                                        }
                                      }}
                                      className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-40"
                                    >
                                      <Archive className="h-3 w-3" />
                                      隐藏
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    disabled={isBusy || !canHideOrDelete}
                                    title={
                                      canHideOrDelete
                                        ? "永久删除该项目及所有节点和文档"
                                        : "至少需要保留 1 个活跃项目"
                                    }
                                    onClick={() =>
                                      setConfirmAction({
                                        title: `彻底删除项目 ${proj.name}？`,
                                        description:
                                          "将永久删除该项目下的全部节点、交接文档与建图记录，且无法恢复。",
                                        confirmLabel: "彻底删除",
                                        danger: true,
                                        run: async () => {
                                          await rossyApi.deleteProject(proj.id);
                                          onToast(`已彻底删除项目 ${proj.name}`);
                                          await loadAllWorkspaceProjects();
                                          onProjectsChanged?.(proj.id);
                                        },
                                      })
                                    }
                                    className="inline-flex items-center gap-1 rounded-btn border border-collide/30 bg-surface px-2.5 py-1 font-medium text-collide hover:bg-collide-soft/50 disabled:opacity-40"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    彻底删除
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        });
                      })()}
                    </div>
                  ) : (
                    <div className="rounded-tag border border-dashed border-rule px-4 py-3 text-caption text-ink-3">
                      暂无项目数据
                    </div>
                  )}
                </section>

                {/* Four-Platform Chat Bot Notification Channels (Feishu / DingTalk / WeCom / Slack) */}
                <section
                  data-testid="chat-bots-section"
                  className="space-y-3.5 rounded-card border border-rule bg-surface p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Bell className="h-4 w-4 text-accent" />
                        <h4 className="text-section font-semibold text-ink">
                          群机器人实时通知（飞书 / 钉钉 / 企业微信 / Slack）
                        </h4>
                      </div>
                      <p className="mt-1 text-caption text-ink-3">
                        不在 Rossy 页面时也能第一时间收到协作请求、AI 文档交接与待确认建图提案，消息自带节点直达链接（仅限小组可见的私密节点不会推到公共群）。
                      </p>
                    </div>
                    {isProjectAdmin && (
                      <button
                        type="button"
                        onClick={() => setShowAddBotForm((v) => !v)}
                        data-testid="add-chat-bot-toggle"
                        className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {showAddBotForm ? "收起表单" : "添加群机器人"}
                      </button>
                    )}
                  </div>

                  {/* Configured channels list */}
                  {(snapshot.chatBotChannels?.length ?? 0) > 0 ? (
                    <div className="divide-y divide-rule rounded-tag border border-rule bg-paper">
                      {snapshot.chatBotChannels!.map((bot) => {
                        const platMeta =
                          CHAT_BOT_PLATFORMS.find((p) => p.id === bot.platform) ??
                          CHAT_BOT_PLATFORMS[0]!;
                        const busy = busyBotId === bot.id;
                        return (
                          <div
                            key={bot.id}
                            data-testid="chat-bot-row"
                            className="space-y-2 px-3.5 py-3 text-caption"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded-tag border border-rule bg-surface px-2 py-0.5 font-medium text-ink">
                                  {platMeta.label}
                                </span>
                                <span
                                  className={`text-body font-medium ${
                                    bot.enabled ? "text-ink" : "text-ink-3 line-through"
                                  }`}
                                >
                                  {bot.name}
                                </span>
                                {bot.hasSecret && (
                                  <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-ink-2">
                                    已加签
                                  </span>
                                )}
                                {!bot.enabled && (
                                  <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-ink-3">
                                    已暂停
                                  </span>
                                )}
                              </div>
                              {isProjectAdmin && (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleTestChatBot(bot)}
                                    className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                                  >
                                    <Send className="h-3 w-3" />
                                    {busy ? "发送中…" : "发送测试"}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleToggleChatBot(bot)}
                                    className="rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                                  >
                                    {bot.enabled ? "暂停" : "启用"}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleDeleteChatBot(bot)}
                                    aria-label={`删除 ${bot.name}`}
                                    className="rounded-btn border border-collide/40 bg-surface p-1 text-collide hover:bg-collide-soft disabled:opacity-50"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                </div>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-3">
                              <span className="max-w-[360px] truncate font-mono">
                                {bot.webhookUrl}
                              </span>
                              <span>
                                订阅：
                                {bot.events
                                  .map(
                                    (ev) =>
                                      CHAT_BOT_EVENT_OPTIONS.find((o) => o.id === ev)?.label ?? ev,
                                  )
                                  .join(" · ")}
                              </span>
                            </div>

                            {bot.lastDeliveredAt && (
                              <div
                                className={
                                  bot.lastStatus === "ok" ? "text-done" : "text-collide"
                                }
                              >
                                {bot.lastStatus === "ok"
                                  ? `最近推送成功（${formatRelativeTime(bot.lastDeliveredAt)}）`
                                  : `最近推送失败（${formatRelativeTime(bot.lastDeliveredAt)}）：${bot.lastError || "请检查 Webhook 地址或密钥"}`}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    !showAddBotForm && (
                      <div className="rounded-tag border border-dashed border-rule bg-paper px-4 py-4 text-caption text-ink-3">
                        暂未配置群机器人通知。点击右上角添加飞书、钉钉、企业微信或 Slack 群机器人 Webhook 即可生效。
                      </div>
                    )
                  )}

                  {/* Add Chat Bot Form */}
                  {isProjectAdmin && showAddBotForm && (() => {
                    const selectedPlat =
                      CHAT_BOT_PLATFORMS.find((p) => p.id === botPlatform) ?? CHAT_BOT_PLATFORMS[0]!;
                    return (
                      <div className="space-y-3 rounded-tag border border-rule bg-paper p-3.5 text-caption">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="mr-1 text-ink-2">平台</span>
                          {CHAT_BOT_PLATFORMS.map((p) => {
                            const active = p.id === botPlatform;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => {
                                  const prevDefault = CHAT_BOT_PLATFORMS.find(
                                    (x) => x.id === botPlatform,
                                  )?.defaultName;
                                  setBotPlatform(p.id);
                                  if (!botName.trim() || botName === prevDefault) {
                                    setBotName(p.defaultName);
                                  }
                                }}
                                className={`rounded-tag border px-2.5 py-0.5 font-medium ${
                                  active
                                    ? "border-ink bg-ink text-ink-fg"
                                    : "border-rule bg-surface text-ink-2 hover:text-ink"
                                }`}
                              >
                                {p.label}
                              </button>
                            );
                          })}
                        </div>

                        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-ink-2">通道名称</label>
                            <input
                              value={botName}
                              onChange={(e) => setBotName(e.target.value)}
                              placeholder={selectedPlat.defaultName}
                              className={inputCls}
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-ink-2">群机器人 Webhook URL</label>
                            <input
                              value={botWebhookUrl}
                              onChange={(e) => setBotWebhookUrl(e.target.value)}
                              placeholder={selectedPlat.placeholder}
                              className={`${inputCls} font-mono`}
                            />
                          </div>
                        </div>

                        {selectedPlat.supportsSecret && (
                          <div>
                            <label className="mb-1 block text-ink-2">
                              加签密钥（可选，仅在{selectedPlat.label}机器人开启签名校验时填写）
                            </label>
                            <input
                              type="password"
                              value={botSecret}
                              onChange={(e) => setBotSecret(e.target.value)}
                              placeholder="SEC... 或飞书签名校验密钥"
                              className={`${inputCls} font-mono`}
                            />
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                          <div className="flex flex-wrap items-center gap-3">
                            <span className="text-ink-2">推送事件</span>
                            {CHAT_BOT_EVENT_OPTIONS.map((ev) => {
                              const checked = botEvents.includes(ev.id);
                              return (
                                <label
                                  key={ev.id}
                                  className="inline-flex cursor-pointer items-center gap-1.5 text-ink"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() =>
                                      setBotEvents((prev) =>
                                        prev.includes(ev.id)
                                          ? prev.length > 1
                                            ? prev.filter((x) => x !== ev.id)
                                            : prev
                                          : [...prev, ev.id],
                                      )
                                    }
                                    className="accent-ink"
                                  />
                                  {ev.label}
                                </label>
                              );
                            })}
                          </div>
                          <button
                            type="button"
                            disabled={savingBot}
                            onClick={() => void handleCreateChatBot()}
                            className="rounded-btn bg-ink px-3.5 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                          >
                            {savingBot ? "保存中…" : "保存群机器人"}
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </section>

                {/* Admin-only Graph Auto-Building Metrics (28 days) */}
                {isProjectAdmin && (
                  <section
                    className="space-y-3 rounded-card border border-rule bg-surface p-5"
                    data-testid="graph-metrics-card"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h4 className="text-section font-semibold text-ink">
                          建图效果（近 28 天）
                        </h4>
                        <p className="text-caption text-ink-3">
                          统计 Agent 建图提案采纳率、跨轨自动连线占比与误连线反馈
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={loadingMetrics}
                        onClick={() => void loadGraphMetrics()}
                        className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                      >
                        <RefreshCw className="h-3 w-3" />
                        {loadingMetrics ? "刷新中…" : "刷新"}
                      </button>
                    </div>

                    {graphMetrics ? (() => {
                      const totals = Object.values(graphMetrics.bySource).reduce(
                        (acc, row) => ({
                          proposed: acc.proposed + row.proposedOps,
                          applied: acc.applied + row.appliedOps,
                          unedited: acc.unedited + row.appliedUnedited,
                          rejected: acc.rejected + row.rejectedOps,
                          reverted: acc.reverted + row.revertedOps,
                          flagged: acc.flagged + (row.flaggedWrong ?? 0),
                        }),
                        { proposed: 0, applied: 0, unedited: 0, rejected: 0, reverted: 0, flagged: 0 },
                      );
                      const acceptPct =
                        totals.proposed > 0 ? Math.round((totals.applied / totals.proposed) * 100) : 0;
                      const uneditedPct =
                        totals.applied > 0 ? Math.round((totals.unedited / totals.applied) * 100) : 0;
                      const crossTrackTotal =
                        graphMetrics.crossTrackEdges.blocks + graphMetrics.crossTrackEdges.related;
                      const flaggedCount = Math.max(
                        totals.flagged,
                        graphMetrics.recentFlaggedWrong.length,
                      );
                      return (
                      <>
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                          <div className="rounded-tag border border-rule bg-paper p-3">
                            <div className="text-caption text-ink-3">提案采纳率</div>
                            <div className="mt-1 font-mono text-title font-semibold text-ink">
                              {acceptPct}%
                            </div>
                            <div className="mt-0.5 text-caption text-ink-3">
                              共 {totals.proposed} 项 · 原样落图 {uneditedPct}%
                            </div>
                          </div>
                          <div className="rounded-tag border border-rule bg-paper p-3">
                            <div className="text-caption text-ink-3">自动建图占比</div>
                            <div className="mt-1 font-mono text-title font-semibold text-ink">
                              {Math.round(graphMetrics.autoShareOfNewEdges * 100)}%
                            </div>
                            <div className="mt-0.5 text-caption text-ink-3">
                              节点 {Math.round(graphMetrics.autoShareOfNewNodes * 100)}% · 连线{" "}
                              {Math.round(graphMetrics.autoShareOfNewEdges * 100)}%
                            </div>
                          </div>
                          <div className="rounded-tag border border-rule bg-paper p-3">
                            <div className="text-caption text-ink-3">跨轨连线 / 认领</div>
                            <div className="mt-1 font-mono text-title font-semibold text-ink">
                              {crossTrackTotal}
                            </div>
                            <div className="mt-0.5 text-caption text-ink-3">
                              认领 {graphMetrics.pendingOwner.claimed} / 婉拒{" "}
                              {graphMetrics.pendingOwner.declined}
                            </div>
                          </div>
                          <div className="rounded-tag border border-rule bg-paper p-3">
                            <div className="text-caption text-ink-3">误连线反馈</div>
                            <div className="mt-1 font-mono text-title font-semibold text-ink">
                              {flaggedCount}
                            </div>
                            <div className="mt-0.5 text-caption text-ink-3">
                              已撤回 {totals.reverted} 项 · 拒绝 {totals.rejected} 项
                            </div>
                          </div>
                        </div>

                        {graphMetrics.recentFlaggedWrong.length > 0 && (
                          <div className="space-y-1.5 border-t border-rule pt-3">
                            <div className="text-caption font-medium text-ink-2">
                              近期被标记为不准确的连线
                            </div>
                            <div className="divide-y divide-rule rounded-tag border border-rule bg-paper text-caption">
                              {graphMetrics.recentFlaggedWrong.slice(0, 6).map((fe) => {
                                const fromTitle =
                                  (fe.depNodeId &&
                                    snapshot.nodes.find((n) => n.id === fe.depNodeId)?.title) ||
                                  fe.depNodeId ||
                                  "前置节点";
                                const toTitle =
                                  (fe.nodeId &&
                                    snapshot.nodes.find((n) => n.id === fe.nodeId)?.title) ||
                                  fe.nodeId ||
                                  "目标节点";
                                return (
                                  <div
                                    key={fe.id}
                                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
                                  >
                                    <span className="text-ink">
                                      {fromTitle} → {toTitle}
                                      {fe.reason ? `（${fe.reason}）` : ""}
                                    </span>
                                    <span className="text-ink-3">
                                      {formatRelativeTime(fe.createdAt)}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </>
                      );
                    })() : (
                      <div className="text-caption text-ink-3">
                        {loadingMetrics ? "正在读取指标…" : "暂无建图指标记录"}
                      </div>
                    )}
                  </section>
                )}

                {/* Recently Deleted Nodes (soft-delete recovery) */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-section font-semibold text-ink">
                      最近删除的节点（{deletedNodes.length}）
                    </h4>
                    <span className="text-caption text-ink-3">
                      恢复后自动接回原上下游依赖与子项
                    </span>
                  </div>
                  {deletedNodes.length === 0 ? (
                    <div className="rounded-card border border-rule bg-surface px-4 py-4 text-caption text-ink-3">
                      暂无已删除节点
                    </div>
                  ) : (
                    <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                      {deletedNodes.map((dn) => (
                        <div
                          key={dn.id}
                          className="flex items-center justify-between gap-3 px-4 py-3 text-body"
                        >
                          <div className="min-w-0">
                            <div className="truncate font-medium text-ink">{dn.title}</div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-caption text-ink-3">
                              <span>{dn.priority}</span>
                              <span>{dn.track === "engineering" ? "研发" : "非研发"}</span>
                              <span>删除于 {formatRelativeTime(dn.deletedAt)}</span>
                              {dn.deletedByMemberId && (
                                <span>操作人 {memberName(dn.deletedByMemberId)}</span>
                              )}
                            </div>
                          </div>
                          <button
                            type="button"
                            disabled={restoringNodeId === dn.id}
                            onClick={async () => {
                              setRestoringNodeId(dn.id);
                              try {
                                await rossyApi.restoreNode(dn.id);
                                onToast(`已恢复节点 ${dn.title}`);
                                await loadDeletedNodes();
                                onRefresh();
                              } catch (err) {
                                onToast(err instanceof Error ? err.message : String(err));
                              } finally {
                                setRestoringNodeId(null);
                              }
                            }}
                            className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {restoringNodeId === dn.id ? "恢复中…" : "恢复"}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* All workspace agents governance */}
                <section className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="inline-flex items-center gap-1.5 text-section font-semibold text-ink">
                      <ShieldCheck className="h-4 w-4 text-ink-2" />
                      团队全部 Agent（{allAgents.length}）
                    </h4>
                    <span className="text-caption text-ink-3">
                      权限仅归属成员可改，管理员可紧急吊销
                    </span>
                  </div>
                  <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                    {allAgents.map((ag) => {
                      const isRevoked = Boolean(ag.revokedAt);
                      const isOwner = ag.ownerMemberId === currentMemberId;
                      const canRevoke = isOwner || isWorkspaceAdmin;
                      return (
                        <div
                          key={ag.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-body"
                        >
                          <div className="flex items-center gap-2">
                            <IdentityDot memberId={ag.ownerMemberId} agent />
                            <span
                              className={`font-medium ${
                                isRevoked ? "line-through text-ink-3" : "text-ink"
                              }`}
                            >
                              {ag.name}
                            </span>
                            <span className="text-caption text-ink-3">
                              {memberName(ag.ownerMemberId)} · {ag.kind}
                            </span>
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                isRevoked
                                  ? "bg-collide"
                                  : ag.presence === "online"
                                    ? "bg-done"
                                    : "bg-rule-strong"
                              }`}
                            />
                          </div>
                          <div className="flex items-center gap-2 text-caption">
                            {isRevoked ? (
                              <span className="text-ink-3">已吊销</span>
                            ) : canRevoke ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setConfirmAction({
                                    title: `吊销 ${ag.name}`,
                                    description: `吊销后 ${memberName(ag.ownerMemberId)} 的 ${ag.name} 将立即失去访问权限。`,
                                    confirmLabel: "确认吊销",
                                    danger: true,
                                    run: async () => {
                                      await rossyApi.revokeAgentToken(ag.id);
                                      onToast(`已吊销 ${ag.name}`);
                                      onRefresh();
                                    },
                                  })
                                }
                                className="rounded-btn border border-collide/40 bg-surface px-2.5 py-0.5 font-medium text-collide hover:bg-collide-soft"
                              >
                                吊销
                              </button>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-ink-3">
                                <Lock className="h-3 w-3" />
                                归属 {memberName(ag.ownerMemberId)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              </div>
            )}
          </div>
        </div>
      </div>

      {confirmAction && (
        <ConfirmDialog
          open
          title={confirmAction.title}
          description={confirmAction.description}
          confirmLabel={confirmAction.confirmLabel}
          danger={confirmAction.danger}
          busy={confirmBusy}
          onCancel={() => setConfirmAction(null)}
          onConfirm={async () => {
            setConfirmBusy(true);
            try {
              await confirmAction.run();
              setConfirmAction(null);
            } catch (err) {
              onToast(err instanceof Error ? err.message : String(err));
            } finally {
              setConfirmBusy(false);
            }
          }}
        />
      )}
    </div>
  );
}
