import { Check, CheckCircle2, RefreshCw, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getServerUrl,
  isTauriRuntime,
  nativeBridge,
  rossyApi,
  setServerUrl,
} from "../api";
import { getActiveProfile } from "../authStorage";
import type {
  AgentInfo,
  AgentKind,
  AgentScope,
  DetectedLocalAgent,
  McpAuditLogEntry,
  ProjectSnapshot,
} from "../types";
import { formatRelativeTime } from "../utils/workflow";
import { IdentityDot } from "./Identity";

type ModalTab = "connect" | "permissions" | "audit";

const ALL_SCOPES: Array<{ id: AgentScope; label: string; desc: string }> = [
  { id: "read", label: "只读查询", desc: "读项目全貌、收件箱、搜索、查冲突" },
  { id: "triage", label: "初筛", desc: "判断新消息归谁处理" },
  { id: "write_progress", label: "上报进度和 PR", desc: "上报进度、分支和 PR" },
  { id: "write_collab", label: "发言和拆分", desc: "回复、发请求、拆子项、认领" },
  { id: "owner_private", label: "读我的草稿", desc: "读取只有你能看到的待确认草稿" },
];

const SCOPE_PRESETS: Array<{ label: string; scopes: AgentScope[] }> = [
  { label: "只读", scopes: ["read"] },
  { label: "初筛和上报进度", scopes: ["read", "triage", "write_progress"] },
  {
    label: "全部协作权限",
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
    note: "写代码。支持 MCP 和 codex exec 无头初筛",
  },
  {
    kind: "antigravity",
    displayName: "Google Antigravity",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.gemini/antigravity/mcp_config.json",
    skillPath: "~/.gemini/config/skills/rossy-collab/SKILL.md",
    note: "统筹和多模态评审。原生支持 MCP 和 SKILL.md",
  },
  {
    kind: "workbuddy",
    displayName: "腾讯 WorkBuddy",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.workbuddy/mcp.json",
    skillPath: "~/.workbuddy/skills/rossy-collab/SKILL.md",
    note: "办公和文档类工作。原生 MCP 连接器",
  },
  {
    kind: "openclaw",
    displayName: "OpenClaw（个人常驻）",
    installed: false,
    rossyConfigured: false,
    configPath: "~/.openclaw/rossy-mcp.json5",
    skillPath: "~/.openclaw/workspace/skills/rossy-collab/SKILL.md",
    note: "24 小时在线的个人助理。Streamable HTTP MCP 和 Webhook",
  },
  {
    kind: "langgraph",
    displayName: "LangGraph（个人编排）",
    installed: false,
    rossyConfigured: false,
    configPath: "connectors/langgraph/.env.rossy",
    skillPath: "connectors/langgraph/rossy_langgraph_agent.py",
    note: "用代码编排的状态机。MCP Client 和人工确认检查点",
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
  const [privName, setPrivName] = useState("我的 OpenClaw 助理");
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
  const [tier1ApiKey, setTier1ApiKey] = useState(
    () => localStorage.getItem("rossy_tier1_api_key") || "",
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

  const refreshDetect = useCallback(async () => {
    try {
      const [res, bInfo] = await Promise.all([
        nativeBridge.detectLocalAgents(),
        nativeBridge.getMcpBundleInfo(),
      ]);
      if (res && res.length > 0) setDetected(res);
      if (bInfo) setBundleInfo(bInfo);
    } catch (err) {
      onToast(`本机 Agent 检测失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [onToast]);

  // F11: the audit list always honours the selected agent filter, including after a
  // snapshot refresh; out-of-order responses are dropped via a sequence number.
  const auditSeqRef = useRef(0);
  const recentAuditLogs = snapshot.recentAuditLogs;
  const refreshAuditLogs = useCallback(async () => {
    const seq = ++auditSeqRef.current;
    const localFallback = (recentAuditLogs ?? []).filter(
      (l) => auditAgentFilter === "all" || l.agentId === auditAgentFilter,
    );
    try {
      const res = await rossyApi.listAuditLogs({
        ...(auditAgentFilter !== "all" ? { agentId: auditAgentFilter } : {}),
        limit: 80,
      });
      if (seq === auditSeqRef.current) setAuditLogs(res.logs);
    } catch {
      if (seq === auditSeqRef.current) setAuditLogs(localFallback);
    }
  }, [auditAgentFilter, recentAuditLogs]);

  useEffect(() => {
    void refreshDetect();
  }, [refreshDetect]);

  useEffect(() => {
    if (tab === "audit") {
      void refreshAuditLogs();
    } else {
      auditSeqRef.current += 1;
      setAuditLogs(
        (recentAuditLogs ?? []).filter(
          (l) => auditAgentFilter === "all" || l.agentId === auditAgentFilter,
        ),
      );
    }
  }, [tab, auditAgentFilter, recentAuditLogs, refreshAuditLogs]);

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
          `已在服务器登记 ${kind}（令牌 ${reg.agent.token.slice(0, 12)}…）。在 Rossy 桌面端可以自动写入本机配置。`,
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
      onToast(`已登记 ${reg.agent.id}，事件会推送到这个 Webhook`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingWebhook(false);
    }
  }

  async function handleSaveTier1() {
    localStorage.setItem("rossy_tier1_enabled", String(tier1Enabled));
    localStorage.setItem("rossy_tier1_api_base", tier1ApiBase.trim());
    localStorage.setItem("rossy_tier1_model", tier1Model.trim());
    localStorage.setItem("rossy_tier1_api_key", tier1ApiKey.trim());

    // F8: requests always go to the *active profile's* server, so a bare localStorage
    // write was silently ignored. We never send the current session token to a newly typed
    // address (it could be mistyped or attacker-supplied). A different address is saved as
    // the default for new logins; to use it, the user signs in there via "添加账号".
    const nextUrl = serverInput.trim().replace(/\/$/, "");
    const profile = getActiveProfile();
    if (!nextUrl || !profile || nextUrl === profile.serverUrl) {
      onToast("已保存");
      onRefresh();
      return;
    }
    if (!/^https?:\/\//i.test(nextUrl)) {
      onToast("服务器地址要以 http:// 或 https:// 开头");
      return;
    }
    setServerUrl(nextUrl);
    setServerInput(profile.serverUrl);
    onToast(
      `已把 ${nextUrl} 存为新登录的默认地址。当前账号仍连接 ${profile.serverUrl}；要使用新地址，请通过「添加账号」登录。`,
    );
  }

  async function handleToggleScope(agent: AgentInfo, scope: AgentScope) {
    setBusyAgentId(agent.id);
    try {
      const current = agent.scopes ?? [];
      const next = current.includes(scope)
        ? current.filter((s) => s !== scope)
        : [...current, scope];
      if (next.length === 0) {
        onToast("至少要保留一项权限。要彻底停用，请点「吊销」。");
        return;
      }
      await rossyApi.updateAgentPermissions(agent.id, { scopes: next });
      onToast(`已更新「${agent.name}」的权限`);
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
      onToast(`「${agent.name}」的权限已改为「${label}」`);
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
          ? `「${agent.name}」现在可以访问全部项目`
          : `「${agent.name}」现在只能访问「${snapshot.project.name}」`,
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
      onToast(`已换新令牌，「${agent.name}」的旧令牌已失效`);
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
        onToast(`已恢复「${agent.name}」，并发了新令牌`);
      } else {
        await rossyApi.revokeAgentToken(agent.id);
        onToast(`已吊销「${agent.name}」，它之后的调用都会被拒绝`);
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

  const tabs: Array<{ id: ModalTab; label: string }> = [
    { id: "connect", label: "接入" },
    {
      id: "permissions",
      label:
        revokedCount > 0
          ? `权限（${snapshot.agents.length}，${revokedCount} 个已吊销）`
          : `权限（${snapshot.agents.length}）`,
    },
    { id: "audit", label: `调用记录（${auditLogs.length}）` },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/35 p-4">
      <div className="flex max-h-[89vh] w-full max-w-3xl flex-col overflow-hidden rounded-modal border border-rule bg-paper shadow-modal">
        {/* Header + tabs */}
        <div className="border-b border-rule px-6 pt-4">
          <div className="flex items-center justify-between">
            <h2 className="text-title font-semibold text-ink">Agent 接入和权限</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭"
              className="rounded-btn p-1.5 text-ink-2 hover:bg-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div role="tablist" className="mt-3 flex gap-5 text-body">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === tab}
                onClick={() => setTab(t.id)}
                className={`-mb-px border-b-2 pb-2.5 ${
                  t.id === tab
                    ? "border-ink font-medium text-ink"
                    : "border-transparent text-ink-2 hover:text-ink"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* ==================== TAB 1: CONNECT ==================== */}
        {tab === "connect" && (
          <div className="flex-1 divide-y divide-rule overflow-y-auto px-6 text-body">
            {/* Bundled MCP */}
            <section className="py-5">
              <div className="flex flex-wrap items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-done" />
                <span className="font-medium text-ink">Rossy MCP 已内置</span>
                <span className="text-caption text-ink-2">
                  不依赖其他安装，Node 18 以上可用。支持 Stdio 和 Streamable HTTP。
                </span>
              </div>
              <ul className="mt-2 space-y-0.5 pl-6 text-caption text-ink-2">
                <li>13 个工具：搜索、拆子项时查重、只读标注等</li>
                <li>4 类上下文资源，一次读取一个节点的全部上下文</li>
                <li>按范围授权，按项目隔离，可随时换令牌或吊销</li>
              </ul>
              <div className="mt-2.5 truncate rounded-tag bg-sunken px-2.5 py-1 font-mono text-caption text-ink-2">
                {bundleInfo?.cliPath ?? "Rossy.app/Contents/Resources/rossy-mcp.mjs（也可以用 npx rossy-mcp）"}
              </div>
            </section>

            {/* Local agents */}
            <section className="py-5">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-section font-semibold text-ink">本机 Agent</h3>
                <button
                  type="button"
                  onClick={() => void refreshDetect()}
                  className="inline-flex items-center gap-1 rounded-btn px-2 py-1 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重新检测
                </button>
              </div>
              <p className="mb-3 text-caption text-ink-2">
                接入时会写入 MCP 配置和 SKILL.md。
              </p>

              <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                {detected.map((item) => (
                  <div
                    key={item.kind}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        {item.rossyConfigured && <Check className="h-4 w-4 text-done" />}
                        <span className="font-medium text-ink">{item.displayName}</span>
                        {item.rossyConfigured ? (
                          <span className="text-caption font-medium text-done">已连接</span>
                        ) : item.installed ? (
                          <span className="text-caption text-ink-2">已安装，未接入</span>
                        ) : (
                          <span className="text-caption text-ink-3">
                            {isTauriRuntime() ? "没找到默认配置目录" : "要在桌面端检测"}
                          </span>
                        )}
                      </div>
                      <div className="text-caption text-ink-2">{item.note}</div>
                      <div className="truncate font-mono text-caption text-ink-3">{item.configPath}</div>
                      <div className="truncate font-mono text-caption text-ink-3">{item.skillPath}</div>
                    </div>
                    <button
                      type="button"
                      disabled={installingKind === item.kind}
                      onClick={() => void handleOneClickInstall(item.kind)}
                      className={`rounded-btn px-3 py-1 text-body font-medium disabled:opacity-50 ${
                        item.rossyConfigured
                          ? "border border-rule bg-surface text-ink hover:bg-sunken"
                          : "bg-ink text-white hover:bg-ink-hover"
                      }`}
                    >
                      {installingKind === item.kind
                        ? "正在写入…"
                        : item.rossyConfigured
                          ? "重新写入配置"
                          : "接入"}
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {/* Private webhook agents */}
            <section className="py-5">
              <h3 className="mb-1 text-section font-semibold text-ink">个人 Agent 的 Webhook</h3>
              <p className="mb-3 text-caption text-ink-2">
                给 OpenClaw 或 LangGraph 推送项目事件。
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <select
                  value={privKind}
                  onChange={(e) => setPrivKind(e.target.value as "openclaw" | "langgraph")}
                  aria-label="Agent 类型"
                  className="rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink"
                >
                  <option value="openclaw">OpenClaw（个人常驻助理）</option>
                  <option value="langgraph">LangGraph（个人编排）</option>
                </select>
                <input
                  value={privName}
                  onChange={(e) => setPrivName(e.target.value)}
                  placeholder="Agent 名称"
                  className="rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink"
                />
                <input
                  value={privWebhook}
                  onChange={(e) => setPrivWebhook(e.target.value)}
                  placeholder="Webhook 地址，例如 http://127.0.0.1:18789/hooks/agent"
                  className="font-mono rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink"
                />
                <input
                  value={privSecret}
                  onChange={(e) => setPrivSecret(e.target.value)}
                  placeholder="HMAC-SHA256 签名密钥"
                  className="font-mono rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div className="mt-3 flex items-center justify-between gap-3">
                <span className="min-w-0 text-caption text-ink-3">
                  也可以连 Streamable HTTP MCP：
                  <code className="font-mono text-ink-2">{serverInput}/mcp</code>
                </span>
                <button
                  type="button"
                  disabled={savingWebhook}
                  onClick={() => void handleRegisterPrivateWebhook()}
                  className="shrink-0 rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                >
                  {savingWebhook ? "正在登记…" : "登记 Webhook"}
                </button>
              </div>
            </section>

            {/* Server & Tier-1 */}
            <section className="py-5">
              <h3 className="mb-1 text-section font-semibold text-ink">服务器和初筛模型</h3>
              <p className="mb-3 text-caption text-ink-2">
                主 Agent 离线时，可以用一个小模型先判断新消息该谁处理。
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  value={serverInput}
                  onChange={(e) => setServerInput(e.target.value)}
                  placeholder="服务器地址"
                  aria-label="服务器地址"
                  className="font-mono rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink"
                />
                <input
                  value={tier1ApiBase}
                  onChange={(e) => setTier1ApiBase(e.target.value)}
                  placeholder="初筛模型 API 地址（如 http://127.0.0.1:11434/v1，留空用本地规则）"
                  aria-label="初筛模型 API 地址"
                  className="font-mono rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink"
                />
                <input
                  value={tier1Model}
                  onChange={(e) => setTier1Model(e.target.value)}
                  placeholder="模型名，例如 qwen2.5:3b 或 gpt-4o-mini"
                  aria-label="初筛模型名"
                  className="font-mono rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink"
                />
                <input
                  type="password"
                  value={tier1ApiKey}
                  onChange={(e) => setTier1ApiKey(e.target.value)}
                  placeholder="API Key（本机 Ollama 可留空）"
                  aria-label="初筛模型 API Key"
                  className="font-mono rounded-tag border border-rule bg-surface px-3 py-1.5 text-ink outline-none placeholder:font-sans placeholder:text-ink-3 focus:border-ink"
                />
              </div>
              <div className="mt-3 flex items-center justify-between gap-3">
                <label className="flex items-center gap-2 text-body text-ink-2">
                  <input
                    type="checkbox"
                    checked={tier1Enabled}
                    onChange={(e) => setTier1Enabled(e.target.checked)}
                    className="accent-ink"
                  />
                  主 Agent 离线时用初筛模型
                </label>
                <button
                  type="button"
                  onClick={() => void handleSaveTier1()}
                  className="shrink-0 rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken disabled:opacity-50"
                >
                  保存
                </button>
              </div>
            </section>
          </div>
        )}

        {/* ==================== TAB 2: PERMISSIONS ==================== */}
        {tab === "permissions" && (
          <div className="flex-1 space-y-4 overflow-y-auto p-6 text-body">
            {freshTokenBanner && (
              <div className="rounded-card border border-rule bg-surface p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                    <Check className="h-4 w-4 text-done" />
                    「{freshTokenBanner.agentName}」的新令牌，只显示这一次，请现在复制
                  </span>
                  <button
                    type="button"
                    onClick={() => setFreshTokenBanner(null)}
                    className="rounded-btn px-2 py-0.5 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
                  >
                    我已复制
                  </button>
                </div>
                <div className="mt-2 select-all break-all rounded-tag bg-sunken px-3 py-1.5 font-mono text-caption text-ink">
                  {freshTokenBanner.token}
                </div>
              </div>
            )}

            <p className="text-caption leading-relaxed text-ink-2">
              每个 Agent 有自己的令牌。可以随时收窄权限、限定只访问当前项目、换新令牌，或者吊销。吊销后它的所有 MCP 调用和事件推送都会被拒绝，并记入调用记录。
            </p>

            <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
              {snapshot.agents.map((ag) => {
                const isRevoked = Boolean(ag.revokedAt);
                const isBusy = busyAgentId === ag.id;
                const restrictedToCurrent =
                  ag.allowedProjectIds.length === 1 &&
                  ag.allowedProjectIds[0] === snapshot.project.id;

                return (
                  <div key={ag.id} className={`px-4 py-3.5 ${isRevoked ? "text-ink-3" : ""}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <IdentityDot memberId={ag.ownerMemberId} agent />
                        <span
                          className={`font-medium ${isRevoked ? "text-ink-3 line-through" : "text-ink"}`}
                        >
                          {ag.name}
                        </span>
                        <span className="text-caption text-ink-3">
                          {memberName(ag.ownerMemberId)} 的 Agent
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {isRevoked ? (
                          <span className="mr-1 text-caption font-medium text-ink-3">已吊销</span>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleToggleProjectScope(ag)}
                              title={restrictedToCurrent ? "点一下放开到全部项目" : "点一下限定为当前项目"}
                              className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                            >
                              {restrictedToCurrent ? "只能访问当前项目" : "可访问全部项目"}
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRotateToken(ag)}
                              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                              换新令牌
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleRevokeOrRestore(ag)}
                          className={`rounded-btn border px-2.5 py-0.5 text-caption font-medium disabled:opacity-50 ${
                            isRevoked
                              ? "border-rule bg-surface text-ink hover:bg-sunken"
                              : "border-collide/40 bg-surface text-collide hover:bg-collide-soft"
                          }`}
                        >
                          {isRevoked ? "恢复并发新令牌" : "吊销"}
                        </button>
                      </div>
                    </div>

                    {/* Presets */}
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-caption">
                      <span className="text-ink-3">常用组合</span>
                      {SCOPE_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          disabled={isBusy || isRevoked}
                          onClick={() => void handleApplyPreset(ag, p.scopes, p.label)}
                          className="rounded-btn px-2 py-0.5 text-ink-2 underline-offset-2 hover:text-ink hover:underline disabled:opacity-40 disabled:no-underline"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>

                    {/* Scope toggles */}
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {ALL_SCOPES.map((sc) => {
                        const enabled = (ag.scopes ?? []).includes(sc.id);
                        return (
                          <button
                            key={sc.id}
                            type="button"
                            aria-pressed={enabled}
                            disabled={isBusy || isRevoked}
                            title={sc.desc}
                            onClick={() => void handleToggleScope(ag, sc.id)}
                            className={`inline-flex items-center gap-1 rounded-tag border px-2 py-0.5 text-caption font-medium disabled:opacity-40 ${
                              enabled
                                ? "border-ink bg-surface text-ink"
                                : "border-dashed border-rule-strong bg-surface text-ink-3 hover:text-ink-2"
                            }`}
                          >
                            {enabled && <Check className="h-3.5 w-3.5" />}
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

        {/* ==================== TAB 3: AUDIT LOG ==================== */}
        {tab === "audit" && (
          <div className="flex-1 space-y-3 overflow-y-auto p-6 text-body">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <select
                  value={auditAgentFilter}
                  onChange={(e) => setAuditAgentFilter(e.target.value)}
                  aria-label="按 Agent 筛选"
                  className="rounded-tag border border-rule bg-surface px-2.5 py-1 text-body text-ink outline-none focus:border-ink"
                >
                  <option value="all">全部 Agent</option>
                  {snapshot.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <label className="flex items-center gap-1.5 text-body text-ink-2">
                  <input
                    type="checkbox"
                    checked={auditOnlyDenied}
                    onChange={(e) => setAuditOnlyDenied(e.target.checked)}
                    className="accent-ink"
                  />
                  只看被拒绝和出错的
                </label>
              </div>
              <button
                type="button"
                onClick={() => void refreshAuditLogs()}
                className="inline-flex items-center gap-1 rounded-btn px-2 py-1 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                刷新
              </button>
            </div>

            <div className="overflow-hidden rounded-card border border-rule bg-surface">
              {visibleAuditLogs.length === 0 ? (
                <div className="p-8 text-center text-body text-ink-3">没有符合条件的调用记录。</div>
              ) : (
                <div className="divide-y divide-rule">
                  {visibleAuditLogs.map((log) => {
                    const denied = log.status !== "ok";
                    const statusLabel =
                      log.status === "ok"
                        ? "已放行"
                        : log.status === "denied_revoked"
                          ? "已吊销，拒绝"
                          : log.status === "denied_scope"
                            ? "超出权限，拒绝"
                            : log.status === "denied_project"
                              ? "跨项目，拒绝"
                              : "执行出错";
                    return (
                      <div key={log.id} className="grid grid-cols-[1fr_auto] gap-x-4 px-4 py-2.5">
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span
                            className={`text-caption font-medium ${denied ? "text-collide" : "text-ink-2"}`}
                          >
                            {statusLabel}
                          </span>
                          <span className="font-medium text-ink">{log.agentName}</span>
                          <code className="font-mono text-caption text-ink-2">{log.method}</code>
                          <code className="min-w-0 truncate font-mono text-caption text-ink-3">
                            {log.target}
                          </code>
                        </div>
                        <div className="flex gap-3 text-caption text-ink-3">
                          <span className="font-mono">{log.durationMs}ms</span>
                          <span>{formatRelativeTime(log.createdAt)}</span>
                        </div>
                        <div className="col-span-2 mt-0.5 text-caption text-ink-2">{log.summary}</div>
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
