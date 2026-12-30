import {
  Activity,
  ArrowUpCircle,
  Bot,
  Check,
  ChevronDown,
  Compass,
  Copy,
  Download,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { getServerUrl, isTauriRuntime, nativeBridge, rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type {
  AgentInfo,
  AgentKind,
  AgentScope,
  DetectedLocalAgent,
} from "../../types";
import {
  CURRENT_PLUGIN_VERSION,
  isAgentPluginOutdated,
} from "../../utils/agentStatus";
import { classifyAgentConnection } from "../../utils/firstCollaboration";
import { copyTextToClipboard } from "../../utils/clipboard";
import { buildRemoteMcpGuide, getAgentDisplayName } from "../../utils/mcpSnippet";
import { downloadRossySkillFile, ROSSY_COLLAB_SKILL_MD } from "../../utils/rossySkill";
import { formatRelativeTime } from "../../utils/workflow";
import {
  AgentConnectFlow,
  agentKindToConnectClientId,
  buildInstallerCommand,
  detectDefaultOs,
} from "../AgentConnectWizard";
import { IdentityDot } from "../Identity";
import { SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

const SCOPE_LABELS: Array<{ id: AgentScope; zh: string; en: string }> = [
  { id: "read", zh: "读取工作流", en: "Read Workflow" },
  { id: "triage", zh: "归属研判与联合评估", en: "Triage & Federation" },
  { id: "write_progress", zh: "上报进度与租约", en: "Progress & Leases" },
  { id: "write_collab", zh: "发表回复与请求", en: "Replies & Requests" },
  { id: "write_graph", zh: "提议建图", en: "Propose Graph" },
  { id: "owner_private", zh: "私密草稿", en: "Owner Drafts" },
];

const PERMISSION_PRESETS: Array<{
  id: string;
  zh: string;
  en: string;
  hintZh: string;
  scopes: AgentScope[];
}> = [
  {
    id: "readonly",
    zh: "只读观察",
    en: "Read-Only",
    hintZh: "仅读取节点与文档，零写入",
    scopes: ["read"],
  },
  {
    id: "private_draft",
    zh: "私有草稿",
    en: "Private Drafts",
    hintZh: "仅读取节点文档与生成本人私密草稿，不对外写入",
    scopes: ["read", "owner_private"],
  },
  {
    id: "reviewer",
    zh: "协同复核",
    en: "Co-Reviewer",
    hintZh: "读图 + 参与联邦协同评估与归属研判",
    scopes: ["read", "triage"],
  },
  {
    id: "dev_standard",
    zh: "常规研发（推荐）",
    en: "Standard Dev",
    hintZh: "读图 + 联邦复核 + 上报进度/租约 + 草稿/回复（不含建图）",
    scopes: ["read", "triage", "write_progress", "write_collab", "owner_private"],
  },
  {
    id: "full",
    zh: "全权自治",
    en: "Full Access",
    hintZh: "含提议建图（仍受本人确认与隐私红线约束）",
    scopes: ["read", "triage", "write_progress", "write_collab", "write_graph", "owner_private"],
  },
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
  return `whsec_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function MyAgentsSection({
  ctx,
  detected,
  onReloadLocalEnv,
  onRunSimulation,
  onClearSimulation,
  simBusy = false,
}: {
  ctx: SettingsSharedContext;
  detected: DetectedLocalAgent[];
  onReloadLocalEnv: () => Promise<void>;
  onRunSimulation?: () => void;
  onClearSimulation?: () => void;
  simBusy?: boolean;
}) {
  const { isEn, t } = useI18n();
  const {
    snapshot,
    activeProfile,
    deviceSettings,
    onUpdateDeviceSettings,
    currentMemberId,
    currentMember,
    onRefresh,
    onToast,
    onConfirm,
    onCloseSettings,
  } = ctx;

  const [installingKind, setInstallingKind] = useState<AgentKind | null>(null);
  const [busyAgentId, setBusyAgentId] = useState<string | null>(null);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);
  const [showAdvancedAgentSetup, setShowAdvancedAgentSetup] = useState(false);
  const [healthCheckNote, setHealthCheckNote] = useState<string | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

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

  const myAgents = useMemo(
    () => (snapshot?.agents ?? []).filter((a) => a.ownerMemberId === currentMemberId),
    [snapshot?.agents, currentMemberId],
  );
  const myActiveAgents = useMemo(() => myAgents.filter((a) => !a.revokedAt), [myAgents]);
  const targetPluginVersion = snapshot?.serverPluginVersion ?? CURRENT_PLUGIN_VERSION;
  const outdatedAgents = useMemo(
    () => myActiveAgents.filter((a) => isAgentPluginOutdated(a, targetPluginVersion)),
    [myActiveAgents, targetPluginVersion],
  );
  const [upgradingAgentId, setUpgradingAgentId] = useState<string | null>(null);
  const [upgradeCommandBanner, setUpgradeCommandBanner] = useState<{
    agentId: string;
    agentName: string;
    command: string;
  } | null>(null);

  async function handleOneClickUpgradeAgent(ag: AgentInfo) {
    setUpgradingAgentId(ag.id);
    const activeServerUrl = (activeProfile.serverUrl || getServerUrl()).replace(/\/+$/, "");
    const clientId = agentKindToConnectClientId(ag.kind);
    try {
      if (isTauriRuntime()) {
        const rotated = await rossyApi.rotateAgentToken(ag.id);
        try {
          const msg = await nativeBridge.installAgentBridge({
            kind: ag.kind,
            serverUrl: activeServerUrl,
            agentId: ag.id,
            agentToken: rotated.token,
          });
          onToast(
            msg ||
              t(
                `已覆盖升级 ${ag.name} 本地插件至 v${targetPluginVersion}，重启一次客户端即可生效`,
                `Upgraded ${ag.name} plugin to v${targetPluginVersion}. Restart the client once to apply.`,
              ),
          );
          await onReloadLocalEnv();
        } catch (installErr) {
          setFreshTokenBanner({
            agentName: ag.name,
            agentId: ag.id,
            kind: ag.kind,
            token: rotated.token,
            serverUrl: activeServerUrl,
          });
          setShowAdvancedAgentSetup(true);
          throw installErr;
        }
        onRefresh();
      } else if (clientId) {
        // Web upgrade: do NOT rotate the live token; install-rossy-plugin.mjs reuses local credentials.
        const os = detectDefaultOs();
        const cmd = buildInstallerCommand({
          os,
          client: clientId,
          serverUrl: activeServerUrl,
          agentId: ag.id,
        });
        setUpgradeCommandBanner({ agentId: ag.id, agentName: ag.name, command: cmd });
        const ok = await copyTextToClipboard(cmd);
        onToast(
          ok
            ? t(
                `已复制 ${ag.name} 的 v${targetPluginVersion} 安全升级命令（复用本机令牌，不影响现役连接），粘贴到终端运行并重启客户端即可`,
                `Copied safe v${targetPluginVersion} upgrade command for ${ag.name} (reuses existing local token). Run in terminal and restart client.`,
              )
            : t(
                `自动复制受限，请直接复制下方 ${ag.name} 升级命令在终端运行（未重置现役令牌）`,
                `Clipboard blocked — copy the upgrade command below for ${ag.name} (existing token unchanged).`,
              ),
        );
      } else {
        setShowAdvancedAgentSetup(true);
        onToast(
          t(
            `${ag.name} 使用手动配置，未重置现役令牌；请在下方高级区更新 SKILL.md 或配置（如需更换密钥请手动点击“换令牌”）`,
            `${ag.name} uses manual setup (existing token kept). Update SKILL.md or config below, or click Rotate manually.`,
          ),
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setUpgradingAgentId(null);
    }
  }

  const mySessions = useMemo(
    () => (snapshot?.agentSessions ?? []).filter((s) => s.memberId === currentMemberId),
    [snapshot?.agentSessions, currentMemberId],
  );

  const handleCopyValue = useCallback(
    async (key: string, value: string, successToast: string) => {
      const ok = await copyTextToClipboard(value);
      if (ok) {
        setCopiedKey(key);
        onToast(successToast);
        setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
      } else {
        onToast(t("自动复制受限，请直接选中文本框内容手动复制", "Copy blocked; please copy manually"));
      }
    },
    [onToast, t],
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
          presence: "offline",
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
          } else {
            // Preserve the rotated token in the UI so it is never lost on write failure.
            setFreshTokenBanner({
              agentName: existingOwn?.name ?? getAgentDisplayName(kind),
              agentId,
              kind,
              token: freshToken,
              serverUrl: activeServerUrl,
            });
            setShowAdvancedAgentSetup(true);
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

      await onReloadLocalEnv();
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
      onToast(t(`已更新 ${ag.name} 权限`, `Updated scopes for ${ag.name}`));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleApplyPreset(ag: AgentInfo, scopes: AgentScope[], label: string) {
    setBusyAgentId(ag.id);
    try {
      await rossyApi.updateAgentPermissions(ag.id, { scopes });
      onToast(t(`已为 ${ag.name} 套用 ${label}`, `Applied ${label} preset to ${ag.name}`));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleToggleFederated(ag: AgentInfo) {
    setBusyAgentId(ag.id);
    const nextVal = ag.federatedReviewEnabled === false;
    try {
      await rossyApi.updateAgentPermissions(ag.id, { federatedReviewEnabled: nextVal });
      onToast(
        nextVal
          ? t(`${ag.name} 已开启联邦协同复核参与`, `${ag.name} joined federated review`)
          : t(`${ag.name} 已暂停接收联邦协同评估工单`, `${ag.name} paused federated review`),
      );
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
        ag.allowedProjectIds.length === 1 && ag.allowedProjectIds[0] === snapshot.project.id;
      await rossyApi.updateAgentPermissions(ag.id, {
        allowedProjectIds: restricted ? [] : [snapshot.project.id],
      });
      onToast(restricted ? t("已放开到全部项目", "Allowed across all projects") : t("已限定为仅当前项目", "Scoped to current project only"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAgentId(null);
    }
  }

  async function handleRegisterWebhook() {
    if (!privName.trim() || !privWebhook.trim()) {
      onToast(t("请填写 Agent 名称和 Webhook 地址", "Please fill Agent name and Webhook URL"));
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

  async function handleRunHealthCheck() {
    setCheckingHealth(true);
    try {
      const configuredCount = detected.filter((d) => d.rossyConfigured).length;
      const now = Date.now();
      const onlineCount = myActiveAgents.filter((a) => classifyAgentConnection(a, now) === "online").length;
      const registeredCount = myActiveAgents.filter((a) => classifyAgentConnection(a, now) === "registered").length;
      const federatedCount = myActiveAgents.filter((a) => a.federatedReviewEnabled !== false).length;
      const bundleInfo = isTauriRuntime() ? await nativeBridge.getMcpBundleInfo() : null;
      const parts = [
        t(
          `在线 Agent：${onlineCount}/${myActiveAgents.length}${registeredCount > 0 ? `（${registeredCount} 个已登记待命）` : ""}`,
          `Online Agents: ${onlineCount}/${myActiveAgents.length}${registeredCount > 0 ? ` (${registeredCount} standby)` : ""}`,
        ),
        t(`联邦复核就绪：${federatedCount} 个`, `Federated review enabled: ${federatedCount}`),
      ];
      if (isTauriRuntime()) {
        parts.push(t(`本机已配置插件客户端：${configuredCount} 个`, `Local configured clients: ${configuredCount}`));
        if (bundleInfo?.cliPath) {
          parts.push(
            t(
              `内置 MCP 资源包 v${bundleInfo.version || "1"} 就绪`,
              `Bundled MCP v${bundleInfo.version || "1"} ready`,
            ),
          );
        }
      }
      setHealthCheckNote(parts.join(" · "));
    } catch (err) {
      setHealthCheckNote(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingHealth(false);
    }
  }

  const nodeTitle = (id: string) => snapshot?.nodes.find((n) => n.id === id)?.title ?? id;

  return (
    <div className="space-y-5">
      {outdatedAgents.length > 0 && (
        <section
          data-testid="my-agents-upgrade-alert"
          className="space-y-3 rounded-card border border-wait/40 bg-wait-soft/60 p-4 text-caption"
        >
          <div className="flex items-start gap-2.5">
            <ArrowUpCircle className="mt-0.5 h-4 w-4 shrink-0 text-wait" />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="text-body font-semibold text-ink">
                {t(
                  `检测到 ${outdatedAgents.length} 个旧版本地插件，建议升级至 v${targetPluginVersion}`,
                  `${outdatedAgents.length} local plugin(s) are outdated — upgrade to v${targetPluginVersion}`,
                )}
              </div>
              <p className="leading-relaxed text-ink-2">
                {t(
                  `旧版插件未包含新版 27 Tools（交付验收清单、协商式文件租约、团队记忆、多轮协商等），且缺少安装后即时验通。直接覆盖升级无需删除旧配置，完成后重启一次 AI 客户端即可生效。`,
                  `Older local bundles miss the latest 27 MCP tools (acceptance briefs, file leases, team lore, bounded negotiation). Overwrite-upgrade preserves your setup — restart your AI client once done.`,
                )}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {outdatedAgents.map((ag) => (
              <button
                key={ag.id}
                type="button"
                data-testid={`upgrade-agent-btn-${ag.id}`}
                disabled={upgradingAgentId === ag.id}
                onClick={() => void handleOneClickUpgradeAgent(ag)}
                className="inline-flex h-8 items-center gap-1.5 rounded-btn bg-ink px-3 text-caption font-semibold text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
              >
                {upgradingAgentId === ag.id ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>
                  {isTauriRuntime()
                    ? t(`一键升级 ${ag.name}`, `Upgrade ${ag.name}`)
                    : t(`复制 ${ag.name} 升级命令`, `Copy ${ag.name} upgrade command`)}
                </span>
              </button>
            ))}
          </div>
          {upgradeCommandBanner && (
            <div
              data-testid="upgrade-command-banner"
              className="space-y-2 rounded-btn border border-rule bg-surface p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink">
                  {t(
                    `${upgradeCommandBanner.agentName} 安全升级命令（复用本机现有令牌，不中断当前连接）`,
                    `Safe upgrade command for ${upgradeCommandBanner.agentName} (reuses local token)`,
                  )}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void handleCopyValue(
                        `upgrade-cmd-${upgradeCommandBanner.agentId}`,
                        upgradeCommandBanner.command,
                        t("已复制安全升级命令", "Safe upgrade command copied"),
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2 py-1 text-caption font-medium text-ink hover:bg-sunken"
                  >
                    {copiedKey === `upgrade-cmd-${upgradeCommandBanner.agentId}` ? (
                      <Check className="h-3 w-3 text-done" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    {t("复制命令", "Copy")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setUpgradeCommandBanner(null)}
                    className="rounded-btn border border-rule bg-surface px-2 py-1 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
                  >
                    {t("收起", "Hide")}
                  </button>
                </div>
              </div>
              <pre className="select-all overflow-x-auto whitespace-pre-wrap break-all rounded-tag border border-rule bg-paper px-3 py-2 font-mono text-caption text-ink">
                {upgradeCommandBanner.command}
              </pre>
            </div>
          )}
        </section>
      )}

      <AgentConnectFlow
        snapshot={snapshot}
        activeProfile={activeProfile}
        onRefresh={onRefresh}
        onToast={onToast}
        onRunSimulation={onRunSimulation}
        onCloseModal={onCloseSettings}
        simBusy={simBusy}
        variant="embedded"
      />

      {onClearSimulation && snapshot?.nodes.some((n) => n.id.startsWith("node_sim_")) && (
        <div className="flex items-center justify-between gap-2 rounded-btn border border-rule bg-paper px-3.5 py-2 text-caption text-ink-2">
          <span>{t("当前项目包含单人模拟演练数据，可随时一键清理。", "This project contains solo simulation drill data.")}</span>
          <button
            type="button"
            disabled={simBusy}
            onClick={() => onClearSimulation()}
            className="shrink-0 rounded-btn border border-rule bg-surface px-2.5 py-1 font-medium text-ink hover:bg-sunken disabled:opacity-50"
          >
            {t("清理演示", "Clear Drill")}
          </button>
        </div>
      )}

      {/* Federation & Autonomy Summary Bar */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-4 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Compass className="h-4 w-4 text-accent" />
            <div>
              <div className="text-body font-semibold text-ink">
                {t("联邦联合协同与权限三态护栏", "Federated Co-Coordination & Tri-State Guardrails")}
              </div>
              <div className="text-ink-3">
                {t(
                  "允许：读图与本地分析 · 需本人确认：纠偏下发、草稿发布、建图落图 · 禁止：越权读取他人私密草稿或跨小组私密节点",
                  "Allow: reads & local checks · Ask: steering, drafts, graph changes · Deny: private drafts & unauthorized group_only nodes",
                )}
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={checkingHealth}
            onClick={() => void handleRunHealthCheck()}
            className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 font-medium text-ink hover:bg-sunken disabled:opacity-50"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-done" />
            {checkingHealth ? t("体检中…", "Checking…") : t("一键连接体检", "Health Check")}
          </button>
        </div>

        {healthCheckNote && (
          <div className="rounded-tag border border-rule bg-paper px-3 py-2 text-ink-2">
            {healthCheckNote}
          </div>
        )}

        {myActiveAgents.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-3">
            <span className="text-ink-2">
              {t("一键深度复核时的首选个人 Agent", "Preferred Agent for 1-click Deep Review")}
            </span>
            <select
              value={deviceSettings.preferredReviewAgentId ?? ""}
              onChange={(e) => {
                onUpdateDeviceSettings({
                  ...deviceSettings,
                  preferredReviewAgentId: e.target.value,
                });
                onToast(t("已更新首选复核 Agent", "Preferred review Agent updated"));
              }}
              className="rounded-tag border border-rule bg-paper px-2.5 py-1 text-caption text-ink outline-none focus:border-ink"
            >
              <option value="">{t("自动选择在线且开启联邦复核的 Agent", "Auto-pick any online federated Agent")}</option>
              {myActiveAgents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.kind})
                </option>
              ))}
            </select>
          </div>
        )}
      </section>

      {/* Registered Personal Agents */}
      {myAgents.length > 0 && (
        <section className="space-y-2.5">
          <h4 className="text-section font-semibold text-ink">
            {t(`已接入的 AI（${myAgents.length}）`, `Connected Agents (${myAgents.length})`)}
          </h4>
          <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
            {myAgents.map((ag) => {
              const isRevoked = Boolean(ag.revokedAt);
              const connState = isRevoked ? "pending" : classifyAgentConnection(ag);
              const isBusy = busyAgentId === ag.id;
              const federatedOn = ag.federatedReviewEnabled !== false;
              const restrictedToCurrent =
                snapshot &&
                ag.allowedProjectIds.length === 1 &&
                ag.allowedProjectIds[0] === snapshot.project.id;
              return (
                <div key={ag.id} className="space-y-3 px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <IdentityDot memberId={ag.ownerMemberId} agent />
                      <span
                        className={`text-body font-medium ${
                          isRevoked ? "text-ink-3 line-through" : "text-ink"
                        }`}
                      >
                        {ag.name}
                      </span>
                      <span className="font-mono text-caption text-ink-3">{ag.kind}</span>
                      {!isRevoked && (
                        <span
                          className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 text-caption ${
                            connState === "online"
                              ? "bg-done-soft font-medium text-done"
                              : connState === "registered"
                                ? "bg-wait-soft font-medium text-wait"
                                : "bg-sunken text-ink-3"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              connState === "online"
                                ? "bg-done"
                                : connState === "registered"
                                  ? "bg-wait"
                                  : "bg-ink-3"
                            }`}
                          />
                          {connState === "online"
                            ? t("已连通（在线）", "Connected (online)")
                            : connState === "registered"
                              ? t("已登记（等待活跃心跳）", "Registered (awaiting heartbeat)")
                              : t("待首次连入", "Pending")}
                        </span>
                      )}
                      {!isRevoked && ag.pluginVersion && (
                        isAgentPluginOutdated(ag, targetPluginVersion) ? (
                          <span
                            data-testid={`agent-version-badge-${ag.id}`}
                            className="inline-flex items-center gap-1 rounded-tag bg-wait-soft px-1.5 py-0.5 font-mono text-caption font-medium text-wait"
                          >
                            {ag.pluginVersion === "legacy"
                              ? t(`旧版插件 · 待升 v${targetPluginVersion}`, `Legacy · Update v${targetPluginVersion}`)
                              : t(`v${ag.pluginVersion} · 待升 v${targetPluginVersion}`, `v${ag.pluginVersion} · Update v${targetPluginVersion}`)}
                          </span>
                        ) : (
                          <span
                            data-testid={`agent-version-badge-${ag.id}`}
                            className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-caption text-ink-2"
                          >
                            v{ag.pluginVersion}
                          </span>
                        )
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-caption">
                      {!isRevoked && ag.webhookUrl && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={async () => {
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
                          }}
                          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                        >
                          <Send className="h-3 w-3" />
                          {t("测试推送", "Test")}
                        </button>
                      )}
                      {!isRevoked && (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleFederated(ag)}
                            className={`rounded-btn border px-2 py-0.5 font-medium ${
                              federatedOn
                                ? "border-done/40 bg-done-soft text-done"
                                : "border-rule bg-surface text-ink-3 hover:text-ink"
                            }`}
                          >
                            {federatedOn ? t("联邦复核：开", "Federated: On") : t("联邦复核：关", "Federated: Off")}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleAgentProjectScope(ag)}
                            className="rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                          >
                            {restrictedToCurrent ? t("仅当前项目", "Current Project") : t("全部项目", "All Projects")}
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
                                onToast(t("已生成新令牌与手动配置，已在下方高级区展开", "Token rotated; expanded below"));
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
                            {t("换令牌", "Rotate")}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() =>
                          onConfirm({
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
                        {isRevoked ? t("恢复", "Restore") : t("吊销", "Revoke")}
                      </button>
                    </div>
                  </div>

                  {!isRevoked && (
                    <div className="space-y-2">
                      {/* Role Presets */}
                      <div className="flex flex-wrap items-center gap-1.5 text-caption">
                        <span className="text-ink-3">{t("快速预设：", "Presets:")}</span>
                        {PERMISSION_PRESETS.map((preset) => {
                          const same =
                            preset.scopes.length === ag.scopes.length &&
                            preset.scopes.every((s) => ag.scopes.includes(s));
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              disabled={isBusy}
                              title={preset.hintZh}
                              onClick={() =>
                                void handleApplyPreset(
                                  ag,
                                  preset.scopes,
                                  isEn ? preset.en : preset.zh,
                                )
                              }
                              className={`rounded-tag border px-2 py-0.5 transition-colors ${
                                same
                                  ? "border-ink bg-ink text-ink-fg font-medium"
                                  : "border-rule bg-paper text-ink-2 hover:text-ink"
                              }`}
                            >
                              {isEn ? preset.en : preset.zh}
                            </button>
                          );
                        })}
                      </div>

                      {/* Granular Scope Pills */}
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
                              {isEn ? sc.en : sc.zh}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* My Active Agent Sessions */}
      {snapshot && (
        <section className="space-y-2.5 rounded-card border border-rule bg-surface p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-accent" />
              <h4 className="text-section font-semibold text-ink">
                {t(`我的活跃 Agent 会话（${mySessions.length}）`, `My Live Agent Sessions (${mySessions.length})`)}
              </h4>
            </div>
            <span className="text-caption text-ink-3">
              {t("可清理卡死、异常中断或已过期的会话记录", "Clean up stalled, errored, or obsolete session entries")}
            </span>
          </div>
          {mySessions.length === 0 ? (
            <div className="rounded-tag border border-dashed border-rule bg-paper px-3.5 py-3 text-caption text-ink-3">
              {t("当前项目暂无运行中的个人 Agent 会话。", "No active personal Agent sessions in this project.")}
            </div>
          ) : (
            <div className="divide-y divide-rule rounded-tag border border-rule bg-paper text-caption">
              {mySessions.map((sess) => (
                <div
                  key={sess.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-body font-medium text-ink">
                      <Bot className="h-3.5 w-3.5 text-ink-2" />
                      <span>{sess.agentName ?? sess.agentId}</span>
                      <span className="text-caption text-ink-3">· {nodeTitle(sess.nodeId)}</span>
                      <span
                        className={`rounded-tag px-1.5 py-0.5 text-caption ${
                          sess.state === "active"
                            ? "bg-done-soft text-done"
                            : sess.state === "error"
                              ? "bg-collide-soft text-collide"
                              : sess.state === "stale"
                                ? "bg-wait-soft text-wait"
                                : "bg-sunken text-ink-2"
                        }`}
                      >
                        {sess.state}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-ink-3">
                      {sess.currentStep || t("无步骤说明", "No step description")} ·{" "}
                      {formatRelativeTime(sess.lastHeartbeatAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busySessionId === sess.id}
                    onClick={async () => {
                      setBusySessionId(sess.id);
                      try {
                        await rossyApi.dismissAgentSession(sess.id);
                        onToast(t("已清理该会话记录", "Session dismissed"));
                        onRefresh();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusySessionId(null);
                      }
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-1 text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    {t("清理", "Dismiss")}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Collapsible Advanced Manual MCP / SKILL.md / Private Webhook Drawer */}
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
                {t("高级接入与手动配置", "Advanced & Manual MCP Setup")}
              </div>
              <div className="truncate text-caption text-ink-3">
                {t(
                  "Cursor / OpenClaw / LangGraph、手动复制 MCP JSON、独立下载 SKILL.md 与私人 Webhook",
                  "Manual MCP JSON snippets, standalone SKILL.md & private webhooks",
                )}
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
                      <span className="font-medium text-ink">{freshMcpGuide.quickCommand.label}</span>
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

            {/* Per-client bridge list */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h5 className="text-body font-semibold text-ink">
                  {isTauriRuntime() ? "本机客户端桥接列表" : "按客户端生成手动 MCP 配置"}
                </h5>
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() => void onReloadLocalEnv()}
                    className="inline-flex shrink-0 items-center gap-1 text-caption text-ink-2 hover:text-ink"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重新检测
                  </button>
                )}
              </div>
              <div className="divide-y divide-rule rounded-card border border-rule bg-paper/50">
                {detected.map((item) => {
                  const existingOwn = myAgents.find((a) => a.kind === item.kind && !a.revokedAt);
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

            {/* Standalone SKILL.md */}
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
                    className={SETTINGS_INPUT_CLS}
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
                    className={SETTINGS_INPUT_CLS}
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 text-caption sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-ink-2">Webhook URL</label>
                  <input
                    value={privWebhook}
                    onChange={(e) => setPrivWebhook(e.target.value)}
                    className={`${SETTINGS_INPUT_CLS} font-mono`}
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
                    className={`${SETTINGS_INPUT_CLS} font-mono`}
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
    </div>
  );
}
