import {
  Activity,
  CheckCircle2,
  Cpu,
  KeyRound,
  Package,
  Plug,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Webhook,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  getServerUrl,
  isTauriRuntime,
  nativeBridge,
  rossyApi,
  setServerUrl,
} from "../api";
import type {
  AgentInfo,
  AgentKind,
  AgentScope,
  DetectedLocalAgent,
  McpAuditLogEntry,
  ProjectSnapshot,
} from "../types";
import { formatRelativeTime } from "../utils/workflow";
import { AgentPill } from "./StatusBadge";

type ModalTab = "connect" | "permissions" | "audit";

const ALL_SCOPES: Array<{ id: AgentScope; label: string; desc: string }> = [
  { id: "read", label: "只读查询", desc: "读全景、收件箱、检索、查冲突" },
  { id: "triage", label: "静默初筛", desc: "提交归属投票" },
  { id: "write_progress", label: "进度与 PR", desc: "上报进度、Worktree 与 PR" },
  { id: "write_collab", label: "协作写入", desc: "发 Reply/Request、拆子项、认领" },
  { id: "owner_private", label: "本人私密草稿", desc: "读取个人待确认预检草稿" },
];

const SCOPE_PRESETS: Array<{ label: string; scopes: AgentScope[] }> = [
  { label: "只读观察", scopes: ["read"] },
  { label: "初筛 + 进度", scopes: ["read", "triage", "write_progress"] },
  {
    label: "标准全协作",
    scopes: ["read", "triage", "write_progress", "write_collab", "owner_private"],
  },
];

const FALLBACK_AGENTS: DetectedLocalAgent[] = [
  {
    kind: "codex",
    displayName: "OpenAI Codex CLI",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.codex/config.toml",
    skillPath: "~/.codex/skills/rossy-collab/SKILL.md",
    note: "研发主力 · 支持 MCP + codex exec 无头初筛",
  },
  {
    kind: "antigravity",
    displayName: "Google Antigravity",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.gemini/antigravity/mcp_config.json",
    skillPath: "~/.gemini/config/skills/rossy-collab/SKILL.md",
    note: "总控与多模态评审 · 原生 MCP + SKILL.md",
  },
  {
    kind: "workbuddy",
    displayName: "腾讯 WorkBuddy",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.workbuddy/mcp.json",
    skillPath: "~/.workbuddy/skills/rossy-collab/SKILL.md",
    note: "非研发办公与文档交付强项 · 原生 MCP 连接器",
  },
  {
    kind: "openclaw",
    displayName: "OpenClaw (私人常驻)",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.openclaw/rossy-mcp.json5",
    skillPath: "~/.openclaw/workspace/skills/rossy-collab/SKILL.md",
    note: "24h 在线私人助理 · Streamable HTTP MCP + Webhook",
  },
  {
    kind: "langgraph",
    displayName: "LangGraph (私人编排)",
    installed: false,
    rossyConfigured: false,
    configPath: "connectors/langgraph/.env.rossy",
    skillPath: "connectors/langgraph/rossy_langgraph_agent.py",
    note: "代码级高可控状态机 · MCP Client + HITL Checkpoint",
  },
];

export function AgentBridgeModal({
  snapshot,
  currentMemberId,
  onClose,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  onClose: () => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const [tab, setTab] = useState<ModalTab>("connect");
  const [detected, setDetected] = useState<DetectedLocalAgent[]>(FALLBACK_AGENTS);
  const [bundleInfo, setBundleInfo] = useState<{
    cliPath: string;
    standalone: boolean;
    version: string;
  } | null>(null);
  const [serverInput, setServerInput] = useState(getServerUrl());
  const [installingKind, setInstallingKind] = useState<AgentKind | null>(null);

  const [privKind, setPrivKind] = useState<"openclaw" | "langgraph">("openclaw");
  const [privName, setPrivName] = useState("我的 OpenClaw 私人助理");
  const [privWebhook, setPrivWebhook] = useState("http://127.0.0.1:18789/hooks/agent");
  const [privSecret, setPrivSecret] = useState("rossy_webhook_secret_demo");
  const [savingWebhook, setSavingWebhook] = useState(false);

  const [tier1Enabled, setTier1Enabled] = useState(
    () => localStorage.getItem("rossy_tier1_enabled") !== "false",
  );
  const [tier1ApiBase, setTier1ApiBase] = useState(
    () => localStorage.getItem("rossy_tier1_api_base") || "",
  );
  const [tier1Model, setTier1Model] = useState(
    () => localStorage.getItem("rossy_tier1_model") || "gpt-4o-mini",
  );

  // M3 Permissions & Audit state
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const [freshTokenBanner, setFreshTokenBanner] = useState<{
    agentName: string;
    token: string;
  } | null>(null);
  const [auditLogs, setAuditLogs] = useState<McpAuditLogEntry[]>(
    snapshot.recentAuditLogs ?? [],
  );
  const [auditAgentFilter, setAuditAgentFilter] = useState<string>("all");
  const [auditOnlyDenied, setAuditOnlyDenied] = useState(false);

  async function refreshDetect() {
    const [res, bInfo] = await Promise.all([
      nativeBridge.detectLocalAgents(),
      nativeBridge.getMcpBundleInfo(),
    ]);
    if (res && res.length > 0) setDetected(res);
    if (bInfo) setBundleInfo(bInfo);
  }

  async function refreshAuditLogs() {
    try {
      const res = await rossyApi.listAuditLogs({
        ...(auditAgentFilter !== "all" ? { agentId: auditAgentFilter } : {}),
        limit: 80,
      });
      setAuditLogs(res.logs);
    } catch {
      setAuditLogs(snapshot.recentAuditLogs ?? []);
    }
  }

  useEffect(() => {
    void refreshDetect();
  }, []);

  useEffect(() => {
    setAuditLogs(snapshot.recentAuditLogs ?? []);
  }, [snapshot.recentAuditLogs]);

  useEffect(() => {
    if (tab === "audit") {
      void refreshAuditLogs();
    }
  }, [tab, auditAgentFilter]);

  async function handleOneClickInstall(kind: AgentKind) {
    setInstallingKind(kind);
    try {
      const reg = await rossyApi.registerAgent({
        name: `${snapshot.members.find((m) => m.id === currentMemberId)?.displayName ?? "我的"} ${kind}`,
        ownerMemberId: currentMemberId,
        kind,
        transport: kind === "openclaw" || kind === "langgraph" ? "mcp_http" : "mcp_stdio",
        autonomyCap: "L3_AUTONOMOUS",
        presence: "online",
      });

      const msg = await nativeBridge.installAgentBridge({
        kind,
        serverUrl: serverInput.trim(),
        agentId: reg.agent.id,
        agentToken: reg.agent.token,
      });

      onToast(
        msg ||
          `已在 Sync Server 注册 ${kind} (Token: ${reg.agent.token.slice(0, 12)}...)；在 Rossy 桌面端可自动写入独立打包版配置。`,
      );
      await refreshDetect();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setInstallingKind(null);
    }
  }

  async function handleRegisterPrivateWebhook() {
    if (!privName.trim() || !privWebhook.trim()) return;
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
        webhookSecret: privSecret.trim(),
      });
      onToast(`已登记私人 Agent (${reg.agent.id}) 并绑定签名 Webhook`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWebhook(false);
    }
  }

  function handleSaveTier1() {
    setServerUrl(serverInput.trim());
    localStorage.setItem("rossy_tier1_enabled", String(tier1Enabled));
    localStorage.setItem("rossy_tier1_api_base", tier1ApiBase.trim());
    localStorage.setItem("rossy_tier1_model", tier1Model.trim());
    onToast("已保存 Sync Server 与 Tier-1 轻量初筛配置");
    onRefresh();
  }

  async function handleToggleScope(agent: AgentInfo, scope: AgentScope) {
    setBusyAgentId(agent.id);
    try {
      const current = agent.scopes ?? [];
      const next = current.includes(scope)
        ? current.filter((s) => s !== scope)
        : [...current, scope];
      if (next.length === 0) {
        onToast("至少保留 1 项权限；如需彻底停用请点右侧「一键吊销」");
        return;
      }
      await rossyApi.updateAgentPermissions(agent.id, { scopes: next });
      onToast(`已更新「${agent.name}」的权限范围`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleApplyPreset(agent: AgentInfo, scopes: AgentScope[], label: string) {
    setBusyAgentId(agent.id);
    try {
      await rossyApi.updateAgentPermissions(agent.id, { scopes });
      onToast(`已将「${agent.name}」切换为「${label}」档位`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleToggleProjectScope(agent: AgentInfo) {
    setBusyAgentId(agent.id);
    try {
      const restrictedToCurrent =
        agent.allowedProjectIds.length === 1 &&
        agent.allowedProjectIds[0] === snapshot.project.id;
      await rossyApi.updateAgentPermissions(agent.id, {
        allowedProjectIds: restrictedToCurrent ? [] : [snapshot.project.id],
      });
      onToast(
        restrictedToCurrent
          ? `已放开「${agent.name}」至全部项目`
          : `已限定「${agent.name}」仅可访问当前项目「${snapshot.project.name}」`,
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleRotateToken(agent: AgentInfo) {
    setBusyAgentId(agent.id);
    try {
      const res = await rossyApi.rotateAgentToken(agent.id);
      setFreshTokenBanner({ agentName: agent.name, token: res.token });
      onToast(`已为「${agent.name}」轮换新令牌，旧令牌已立即失效`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleRevokeOrRestore(agent: AgentInfo) {
    setBusyAgentId(agent.id);
    try {
      if (agent.revokedAt) {
        const res = await rossyApi.restoreAgentToken(agent.id);
        setFreshTokenBanner({ agentName: agent.name, token: res.token });
        onToast(`已恢复「${agent.name}」并签发全新令牌`);
      } else {
        await rossyApi.revokeAgentToken(agent.id);
        onToast(`已紧急吊销「${agent.name}」的访问令牌，后续调用将被 401 拦截`);
      }
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const revokedCount = snapshot.agents.filter((a) => Boolean(a.revokedAt)).length;
  const visibleAuditLogs = auditLogs.filter((l) =>
    auditOnlyDenied ? l.status !== "ok" : true,
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1B1A18]/35 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[89vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#E5DFD3] bg-[#FAF9F5] shadow-[0_28px_70px_rgba(27,26,24,0.18)]">
        {/* Header + 3 Warm Editorial Tabs */}
        <div className="border-b border-[#E5DFD3] bg-[#F6F4EE] px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="font-editorial flex items-center gap-2 text-base font-semibold text-[#1B1A18]">
              <Plug className="h-4 w-4 text-[#C96442]" />
              Agent 桥接、权限与审计中心
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#625E55] hover:bg-[#EAE5DA] hover:text-[#1B1A18]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 inline-flex rounded-[10px] bg-[#EAE5DA] p-0.5 text-[11.5px] font-medium">
            <button
              type="button"
              onClick={() => setTab("connect")}
              className={`inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1 transition ${
                tab === "connect"
                  ? "bg-white text-[#1B1A18] shadow-xs"
                  : "text-[#625E55] hover:text-[#1B1A18]"
              }`}
            >
              <Wrench className="h-3.5 w-3.5" />
              一键接入与独立分发
            </button>
            <button
              type="button"
              onClick={() => setTab("permissions")}
              className={`inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1 transition ${
                tab === "permissions"
                  ? "bg-white text-[#1B1A18] shadow-xs"
                  : "text-[#625E55] hover:text-[#1B1A18]"
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              细粒度权限与吊销 ({snapshot.agents.length}
              {revokedCount > 0 ? ` · ${revokedCount} 吊销` : ""})
            </button>
            <button
              type="button"
              onClick={() => setTab("audit")}
              className={`inline-flex items-center gap-1.5 rounded-[8px] px-3 py-1 transition ${
                tab === "audit"
                  ? "bg-white text-[#1B1A18] shadow-xs"
                  : "text-[#625E55] hover:text-[#1B1A18]"
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              MCP 调用审计流 ({auditLogs.length})
            </button>
          </div>
        </div>

        {/* ==================== TAB 1: CONNECT & STANDALONE BUNDLE ==================== */}
        {tab === "connect" && (
          <div className="flex-1 space-y-5 overflow-y-auto p-6 text-xs">
            {/* Rossy MCP v0.2 / M3 Standalone Bundle Card */}
            <div className="paper-card rounded-xl border-l-[3px] border-l-[#2D6A4F] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold text-[#1B1A18]">
                  <Package className="h-3.5 w-3.5 text-[#2D6A4F]" />
                  Rossy MCP v0.2 · 零依赖独立 CLI 已内嵌打包（Node 18+ 通用）
                </div>
                <span className="font-tech rounded-full bg-[#E9F3EE] px-2.5 py-0.5 text-[10px] font-semibold text-[#2D6A4F]">
                  Stdio + Streamable HTTP SSE
                </span>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-[11px] text-[#625E55]">
                <div className="rounded-lg bg-[#FAF9F5] px-2.5 py-2">
                  <div className="font-tech font-semibold text-[#1B1A18]">13 个黄金工具</div>
                  <div className="mt-0.5 text-[10.5px]">含多维检索、防重复共享拆子项、只读注解</div>
                </div>
                <div className="rounded-lg bg-[#FAF9F5] px-2.5 py-2">
                  <div className="font-tech font-semibold text-[#1B1A18]">4 类上下文资源</div>
                  <div className="mt-0.5 text-[10.5px]">含 nodes/&#123;id&#125;/context 单次聚合读取</div>
                </div>
                <div className="rounded-lg bg-[#FAF9F5] px-2.5 py-2">
                  <div className="font-tech font-semibold text-[#1B1A18]">Scoped 权限 + 审计</div>
                  <div className="mt-0.5 text-[10.5px]">5 级权限范围、项目隔离、一键轮换与吊销</div>
                </div>
              </div>
              <div className="font-tech mt-2.5 truncate rounded-lg bg-[#F2EFE7] px-2.5 py-1.5 text-[10.5px] text-[#625E55]">
                独立 CLI 入口：{bundleInfo?.cliPath ?? "Rossy.app/Contents/Resources/rossy-mcp.mjs (亦支持 npx rossy-mcp)"}
              </div>
            </div>

            {/* Local One-Click Agent Detection */}
            <div>
              <div className="mb-2.5 flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-semibold text-[#1B1A18]">
                  <Wrench className="h-3.5 w-3.5 text-[#C96442]" />
                  本机 Agent 自动检测与一键写入独立 MCP + SKILL.md
                </div>
                <button
                  type="button"
                  onClick={() => void refreshDetect()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1 text-[11px] text-[#625E55] hover:bg-[#F3F0E8]"
                >
                  <RefreshCw className="h-3 w-3" />
                  重新检测
                </button>
              </div>

              <div className="space-y-2">
                {detected.map((item) => (
                  <div
                    key={item.kind}
                    className="paper-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <AgentPill kind={item.kind} name={item.displayName} />
                        {item.rossyConfigured ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#2D6A4F]">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            已接入 Rossy
                          </span>
                        ) : item.installed ? (
                          <span className="text-[11px] font-medium text-[#A86411]">
                            已检测到本机安装
                          </span>
                        ) : (
                          <span className="text-[11px] text-[#938E82]">
                            {isTauriRuntime() ? "未检测到默认配置目录" : "待在桌面 App 检测"}
                          </span>
                        )}
                      </div>
                      <div className="text-[11.5px] text-[#625E55]">{item.note}</div>
                      <div className="font-tech text-[10px] text-[#938E82]">
                        {item.configPath} · {item.skillPath}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={installingKind === item.kind}
                      onClick={() => void handleOneClickInstall(item.kind)}
                      className={`rounded-lg px-3.5 py-1.5 text-[11.5px] font-medium transition disabled:opacity-50 ${
                        item.rossyConfigured
                          ? "border border-[#E5DFD3] bg-white text-[#1B1A18] hover:bg-[#F3F0E8]"
                          : "bg-[#C96442] text-white hover:bg-[#B55535]"
                      }`}
                    >
                      {installingKind === item.kind
                        ? "写入中..."
                        : item.rossyConfigured
                          ? "重新同步"
                          : "一键接入"}
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* OpenClaw / LangGraph Private Webhook Registration */}
            <div className="paper-card rounded-xl p-4">
              <div className="mb-3 flex items-center gap-1.5 font-semibold text-[#1B1A18]">
                <Webhook className="h-3.5 w-3.5 text-[#C96442]" />
                绑定 OpenClaw / LangGraph 私人 Agent 实时事件推送（Webhook）
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <select
                  value={privKind}
                  onChange={(e) => setPrivKind(e.target.value as "openclaw" | "langgraph")}
                  className="rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-2 text-[#1B1A18] outline-none focus:border-[#C96442]"
                >
                  <option value="openclaw">OpenClaw（常驻个人助理）</option>
                  <option value="langgraph">LangGraph（私人编排状态机）</option>
                </select>
                <input
                  value={privName}
                  onChange={(e) => setPrivName(e.target.value)}
                  placeholder="Agent 名称"
                  className="rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
                <input
                  value={privWebhook}
                  onChange={(e) => setPrivWebhook(e.target.value)}
                  placeholder="Webhook URL（例如 http://127.0.0.1:18789/hooks/agent）"
                  className="font-tech rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
                <input
                  value={privSecret}
                  onChange={(e) => setPrivSecret(e.target.value)}
                  placeholder="HMAC-SHA256 签名密钥"
                  className="font-tech rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div className="mt-3 flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#938E82]">
                  同时支持 Streamable HTTP MCP 端点：
                  <code className="font-tech text-[#625E55]"> {serverInput}/mcp</code>
                </span>
                <button
                  type="button"
                  disabled={savingWebhook}
                  onClick={() => void handleRegisterPrivateWebhook()}
                  className="rounded-lg bg-[#C96442] px-3.5 py-1.5 text-[11.5px] font-medium text-white hover:bg-[#B55535]"
                >
                  {savingWebhook ? "保存中..." : "登记并启用 Webhook"}
                </button>
              </div>
            </div>

            {/* Sync Server & Tier-1 Lightweight Triage */}
            <div className="paper-card rounded-xl p-4">
              <div className="mb-3 flex items-center gap-1.5 font-semibold text-[#1B1A18]">
                <Cpu className="h-3.5 w-3.5 text-[#625E55]" />
                Sync Server 地址与常驻 Tier-1 轻量初筛模型
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <input
                  value={serverInput}
                  onChange={(e) => setServerInput(e.target.value)}
                  placeholder="Sync Server URL"
                  className="font-tech rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
                <input
                  value={tier1ApiBase}
                  onChange={(e) => setTier1ApiBase(e.target.value)}
                  placeholder="Tier-1 API Base（留空用本地规则）"
                  className="font-tech rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
                <input
                  value={tier1Model}
                  onChange={(e) => setTier1Model(e.target.value)}
                  placeholder="模型名（如 qwen2.5:3b / gpt-4o-mini）"
                  className="font-tech rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>
              <div className="mt-3 flex items-center justify-between">
                <label className="flex items-center gap-2 text-[11.5px] text-[#625E55]">
                  <input
                    type="checkbox"
                    checked={tier1Enabled}
                    onChange={(e) => setTier1Enabled(e.target.checked)}
                    className="accent-[#C96442]"
                  />
                  主 Agent 离线时，启用托盘 Tier-1 轻量常驻初筛
                </label>
                <button
                  type="button"
                  onClick={handleSaveTier1}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-white px-3 py-1.5 text-[11.5px] font-medium text-[#1B1A18] hover:bg-[#F3F0E8]"
                >
                  <Radio className="h-3 w-3 text-[#2D6A4F]" />
                  保存连接设置
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 2: SCOPED PERMISSIONS & REVOCATION ==================== */}
        {tab === "permissions" && (
          <div className="flex-1 space-y-4 overflow-y-auto p-6 text-xs">
            {freshTokenBanner && (
              <div className="rounded-xl border border-[#CFE3D8] bg-[#E9F3EE] p-3.5 text-[#1E4D38]">
                <div className="flex items-center justify-between font-semibold">
                  <span>已为「{freshTokenBanner.agentName}」签发全新令牌（仅显示一次）</span>
                  <button
                    type="button"
                    onClick={() => setFreshTokenBanner(null)}
                    className="text-[11px] underline"
                  >
                    收起
                  </button>
                </div>
                <div className="font-tech mt-1.5 select-all rounded-lg bg-white px-3 py-1.5 text-[11px] text-[#1B1A18]">
                  {freshTokenBanner.token}
                </div>
              </div>
            )}

            <div className="text-[11.5px] leading-relaxed text-[#625E55]">
              每个 Agent 持有独立的细粒度 <strong>Scoped Token</strong>：你可以随时收紧读写范围、限制仅访问当前项目、轮换令牌，或一键紧急吊销异常 Agent（吊销后所有 Stdio / HTTP MCP 与 SSE 推送立刻返回 401 并记入审计流）。
            </div>

            <div className="space-y-3">
              {snapshot.agents.map((ag) => {
                const isRevoked = Boolean(ag.revokedAt);
                const isBusy = busyAgentId === ag.id;
                const restrictedToCurrent =
                  ag.allowedProjectIds.length === 1 &&
                  ag.allowedProjectIds[0] === snapshot.project.id;

                return (
                  <div
                    key={ag.id}
                    className={`paper-card rounded-xl p-4 ${
                      isRevoked ? "border-l-[3px] border-l-[#B83B3B] bg-[#FFFDFC]" : ""
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <AgentPill kind={ag.kind} name={ag.name} />
                        <span className="text-[11.5px] text-[#625E55]">
                          所属：{memberName(ag.ownerMemberId)}
                        </span>
                        {isRevoked ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#FCECEC] px-2 py-0.5 text-[10.5px] font-semibold text-[#B83B3B]">
                            <ShieldOff className="h-3 w-3" />
                            令牌已吊销
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#E9F3EE] px-2 py-0.5 text-[10.5px] font-medium text-[#2D6A4F]">
                            <ShieldCheck className="h-3 w-3" />
                            授权生效中
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleProjectScope(ag)}
                          className={`rounded-lg border px-2.5 py-1 text-[10.5px] font-medium transition ${
                            restrictedToCurrent
                              ? "border-[#A86411] bg-[#FBF1DF] text-[#A86411]"
                              : "border-[#E5DFD3] bg-white text-[#625E55] hover:bg-[#FAF9F5]"
                          }`}
                        >
                          {restrictedToCurrent ? "仅限当前项目" : "全部项目可见"}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRotateToken(ag)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1 text-[10.5px] font-medium text-[#625E55] hover:border-[#C96442] hover:text-[#1B1A18]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          轮换令牌
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRevokeOrRestore(ag)}
                          className={`rounded-lg px-2.5 py-1 text-[10.5px] font-medium transition ${
                            isRevoked
                              ? "bg-[#2D6A4F] text-white hover:bg-[#23543E]"
                              : "border border-[#F0CBCB] bg-[#FCECEC] text-[#B83B3B] hover:bg-[#B83B3B] hover:text-white"
                          }`}
                        >
                          {isRevoked ? "恢复并重签" : "一键吊销"}
                        </button>
                      </div>
                    </div>

                    {/* Quick Presets */}
                    <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[10.5px]">
                      <span className="text-[#938E82]">快捷档位：</span>
                      {SCOPE_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          disabled={isBusy || isRevoked}
                          onClick={() => void handleApplyPreset(ag, p.scopes, p.label)}
                          className="rounded-md border border-[#E5DFD3] bg-[#FAF9F5] px-2 py-0.5 text-[#625E55] hover:border-[#C96442] hover:text-[#C96442] disabled:opacity-40"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    {/* Fine-Grained Scope Toggles */}
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {ALL_SCOPES.map((sc) => {
                        const enabled = (ag.scopes ?? []).includes(sc.id);
                        return (
                          <button
                            key={sc.id}
                            type="button"
                            disabled={isBusy || isRevoked}
                            title={sc.desc}
                            onClick={() => void handleToggleScope(ag, sc.id)}
                            className={`rounded-lg border px-2.5 py-1 text-[10.5px] font-medium transition disabled:opacity-40 ${
                              enabled
                                ? "border-[#C96442]/60 bg-[#F9EAE3] text-[#C96442]"
                                : "border-[#E5DFD3] bg-white text-[#938E82] hover:text-[#625E55]"
                            }`}
                          >
                            {enabled ? "✓ " : ""}
                            {sc.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ==================== TAB 3: MCP INVOCATION AUDIT LOG ==================== */}
        {tab === "audit" && (
          <div className="flex-1 space-y-3 overflow-y-auto p-6 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <select
                  value={auditAgentFilter}
                  onChange={(e) => setAuditAgentFilter(e.target.value)}
                  className="rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1.5 text-[11px] text-[#1B1A18] outline-none"
                >
                  <option value="all">全部 Agent 活动</option>
                  {snapshot.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1.5 text-[11px] text-[#625E55]">
                  <input
                    type="checkbox"
                    checked={auditOnlyDenied}
                    onChange={(e) => setAuditOnlyDenied(e.target.checked)}
                    className="accent-[#C96442]"
                  />
                  仅看拦截与报错
                </label>
              </div>
              <button
                type="button"
                onClick={() => void refreshAuditLogs()}
                className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1 text-[11px] text-[#625E55] hover:bg-[#F3F0E8]"
              >
                <RefreshCw className="h-3 w-3" />
                刷新审计流
              </button>
            </div>

            <div className="overflow-hidden rounded-xl border border-[#E5DFD3] bg-white">
              {visibleAuditLogs.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#938E82]">
                  当前筛选条件下暂无 MCP 调用记录。
                </div>
              ) : (
                <div className="divide-y divide-[#F0ECE3]">
                  {visibleAuditLogs.map((log) => {
                    const denied = log.status !== "ok";
                    const statusLabel =
                      log.status === "ok"
                        ? "放行"
                        : log.status === "denied_revoked"
                          ? "已吊销拦截"
                          : log.status === "denied_scope"
                            ? "越权拦截"
                            : log.status === "denied_project"
                              ? "跨项目拦截"
                              : "执行异常";
                    return (
                      <div key={log.id} className="px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                denied
                                  ? "bg-[#FCECEC] text-[#B83B3B]"
                                  : "bg-[#E9F3EE] text-[#2D6A4F]"
                              }`}
                            >
                              {denied ? (
                                <ShieldAlert className="h-2.5 w-2.5" />
                              ) : (
                                <CheckCircle2 className="h-2.5 w-2.5" />
                              )}
                              {statusLabel}
                            </span>
                            <strong className="text-[#1B1A18]">{log.agentName}</strong>
                            <code className="font-tech rounded bg-[#F2EFE7] px-1.5 py-0.5 text-[10.5px] text-[#625E55]">
                              {log.method} · {log.target}
                            </code>
                          </div>
                          <div className="font-tech text-[10.5px] text-[#938E82]">
                            {log.durationMs}ms · {formatRelativeTime(log.createdAt)}
                          </div>
                        </div>
                        <div className="mt-1 text-[11.5px] text-[#625E55]">{log.summary}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
