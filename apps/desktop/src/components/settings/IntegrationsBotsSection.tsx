import {
  Bell,
  Check,
  Copy,
  GitPullRequest,
  Link2,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useState } from "react";
import { getServerUrl, rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type {
  ChatBotEventType,
  ChatBotPlatform,
  GitHubCliStatus,
  ImChannelPlatform,
  ProjectChatBotChannel,
  ProjectImAppIntegration,
} from "../../types";
import { copyTextToClipboard } from "../../utils/clipboard";
import { formatRelativeTime } from "../../utils/workflow";
import { SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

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
  { id: "coordinator.proposal_created", label: "协作助手预警建议" },
  { id: "file_lease.conflict", label: "文件租约撞车" },
  { id: "agent_session.plan_proposed", label: "Agent Plan 待审" },
  { id: "steering.urgent", label: "紧急中途纠偏" },
];

const IM_APP_PLATFORMS: Array<{
  id: ImChannelPlatform;
  label: string;
  defaultName: string;
  appIdLabel: string;
  appIdPlaceholder: string;
  agentIdLabel?: string;
  agentIdPlaceholder?: string;
  secretLabel: string;
  tokenLabel: string;
  encryptLabel: string;
  supportsCloudDoc: boolean;
}> = [
  {
    id: "feishu",
    label: "飞书自建应用",
    defaultName: "飞书双向协作应用",
    appIdLabel: "App ID",
    appIdPlaceholder: "cli_a1b2c3d4...",
    secretLabel: "App Secret",
    tokenLabel: "Verification Token（可选）",
    encryptLabel: "Encrypt Key（开启加密回调时填写）",
    supportsCloudDoc: true,
  },
  {
    id: "dingtalk",
    label: "钉钉内部应用",
    defaultName: "钉钉双向协作机器人",
    appIdLabel: "AppKey (Client ID)",
    appIdPlaceholder: "dingxxxxxxxx...",
    agentIdLabel: "RobotCode（可选，默认同 AppKey）",
    agentIdPlaceholder: "dingxxxxxxxx...",
    secretLabel: "AppSecret (Client Secret)",
    tokenLabel: "回调验证令牌（可选）",
    encryptLabel: "签名密钥（留空默认复用 AppSecret）",
    supportsCloudDoc: false,
  },
  {
    id: "wecom",
    label: "企业微信自建应用",
    defaultName: "企业微信双向协作应用",
    appIdLabel: "CorpID",
    appIdPlaceholder: "wwxxxxxxxx...",
    agentIdLabel: "AgentId（数字应用 ID）",
    agentIdPlaceholder: "1000002",
    secretLabel: "应用 Secret",
    tokenLabel: "接收消息 Token",
    encryptLabel: "EncodingAESKey（43 位）",
    supportsCloudDoc: false,
  },
];

export function IntegrationsBotsSection({
  ctx,
  ghStatus,
}: {
  ctx: SettingsSharedContext;
  ghStatus: GitHubCliStatus | null;
}) {
  const { t } = useI18n();
  const {
    snapshot,
    activeProfile,
    currentMemberId,
    isProjectAdmin,
    isWorkspaceAdmin,
    wsOverview,
    onRefresh,
    onToast,
  } = ctx;

  // Bidirectional Enterprise IM App Integrations state
  const [showAddImForm, setShowAddImForm] = useState(false);
  const [imPlatform, setImPlatform] = useState<ImChannelPlatform>("feishu");
  const [imName, setImName] = useState("飞书双向协作应用");
  const [imAppId, setImAppId] = useState("");
  const [imAppSecret, setImAppSecret] = useState("");
  const [imAgentId, setImAgentId] = useState("");
  const [imDefaultChatId, setImDefaultChatId] = useState("");
  const [imApiBaseUrl, setImApiBaseUrl] = useState("");
  const [imVerificationToken, setImVerificationToken] = useState("");
  const [imEncryptKey, setImEncryptKey] = useState("");
  const [imEnableCards, setImEnableCards] = useState(true);
  const [imEnableIntake, setImEnableIntake] = useState(true);
  const [imEnableCloudDoc, setImEnableCloudDoc] = useState(true);
  const [savingIm, setSavingIm] = useState(false);
  const [busyImId, setBusyImId] = useState<string | null>(null);
  const [copiedCallbackId, setCopiedCallbackId] = useState<string | null>(null);

  // Inline Edit IM Integration state
  const [editingImId, setEditingImId] = useState<string | null>(null);
  const [editImName, setEditImName] = useState("");
  const [editImAppId, setEditImAppId] = useState("");
  const [editImAppSecret, setEditImAppSecret] = useState("");
  const [editImAgentId, setEditImAgentId] = useState("");
  const [editImDefaultChatId, setEditImDefaultChatId] = useState("");
  const [editImApiBaseUrl, setEditImApiBaseUrl] = useState("");
  const [editImVerificationToken, setEditImVerificationToken] = useState("");
  const [editImEncryptKey, setEditImEncryptKey] = useState("");
  const [editImEnableCards, setEditImEnableCards] = useState(true);
  const [editImEnableIntake, setEditImEnableIntake] = useState(true);
  const [editImEnableCloudDoc, setEditImEnableCloudDoc] = useState(false);

  // Member IM Identity Binding state
  const [showBindingsPanel, setShowBindingsPanel] = useState(false);
  const [bindMemberId, setBindMemberId] = useState(currentMemberId);
  const [bindPlatform, setBindPlatform] = useState<ImChannelPlatform>("feishu");
  const [bindExternalId, setBindExternalId] = useState("");
  const [savingBinding, setSavingBinding] = useState(false);
  const [autoMatching, setAutoMatching] = useState(false);

  useEffect(() => {
    setBindMemberId(currentMemberId);
  }, [currentMemberId]);

  const [botPlatform, setBotPlatform] = useState<ChatBotPlatform>("feishu");
  const [botName, setBotName] = useState("飞书项目群");
  const [botWebhookUrl, setBotWebhookUrl] = useState("");
  const [botSecret, setBotSecret] = useState("");
  const [botEvents, setBotEvents] = useState<ChatBotEventType[]>([
    "request.created",
    "artifact.handoff_delivered",
    "graph_changeset.proposed",
    "coordinator.proposal_created",
    "file_lease.conflict",
  ]);
  const [showAddBotForm, setShowAddBotForm] = useState(false);
  const [savingBot, setSavingBot] = useState(false);
  const [busyBotId, setBusyBotId] = useState<string | null>(null);
  const [copiedWebhook, setCopiedWebhook] = useState(false);

  if (!snapshot) {
    return (
      <div className="rounded-card border border-rule bg-surface p-5 text-body text-ink-2">
        {t("请先连接服务器并选择一个项目。", "Select an active project first.")}
      </div>
    );
  }

  const serverBase = (activeProfile.serverUrl || getServerUrl()).replace(/\/+$/, "");
  const webhookUrl = `${serverBase}/api/v1/integrations/github/webhook`;
  const webhookSecretSet = wsOverview?.securitySummary?.githubWebhookConfigured;

  async function handleCreateImIntegration() {
    if (!snapshot) return;
    if (!imName.trim() || !imAppId.trim() || !imAppSecret.trim()) {
      onToast("请填写通道名称、App ID / CorpID 与应用密钥");
      return;
    }
    setSavingIm(true);
    try {
      await rossyApi.createProjectImIntegration(snapshot.project.id, {
        platform: imPlatform,
        name: imName.trim(),
        appId: imAppId.trim(),
        appSecret: imAppSecret.trim(),
        ...(imAgentId.trim() ? { agentId: imAgentId.trim() } : {}),
        ...(imDefaultChatId.trim() ? { defaultChatId: imDefaultChatId.trim() } : {}),
        ...(imApiBaseUrl.trim() ? { apiBaseUrl: imApiBaseUrl.trim() } : {}),
        ...(imVerificationToken.trim() ? { verificationToken: imVerificationToken.trim() } : {}),
        ...(imEncryptKey.trim() ? { encryptKey: imEncryptKey.trim() } : {}),
        enableInteractiveCards: imEnableCards,
        enableInboundIntake: imEnableIntake,
        enableCloudDocSync: imPlatform === "feishu" ? imEnableCloudDoc : false,
        enabled: true,
      });
      setImAppId("");
      setImAppSecret("");
      setImAgentId("");
      setImDefaultChatId("");
      setImApiBaseUrl("");
      setImVerificationToken("");
      setImEncryptKey("");
      setShowAddImForm(false);
      onToast("已保存双向企业 IM 应用集成（密钥已 AES-256-GCM 静态加密）");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingIm(false);
    }
  }

  function startEditImIntegration(item: ProjectImAppIntegration) {
    setEditingImId(item.id);
    setEditImName(item.name);
    setEditImAppId(item.appId);
    setEditImAppSecret("");
    setEditImAgentId(item.agentId ?? "");
    setEditImDefaultChatId(item.defaultChatId ?? "");
    setEditImApiBaseUrl(item.apiBaseUrl ?? "");
    setEditImVerificationToken("");
    setEditImEncryptKey("");
    setEditImEnableCards(item.enableInteractiveCards);
    setEditImEnableIntake(item.enableInboundIntake);
    setEditImEnableCloudDoc(item.enableCloudDocSync);
  }

  async function handleSaveEditImIntegration(item: ProjectImAppIntegration) {
    if (!snapshot) return;
    setBusyImId(item.id);
    try {
      await rossyApi.updateProjectImIntegration(snapshot.project.id, item.id, {
        name: editImName.trim() || item.name,
        appId: editImAppId.trim() || item.appId,
        ...(editImAppSecret.trim() ? { appSecret: editImAppSecret.trim() } : {}),
        agentId: editImAgentId.trim(),
        defaultChatId: editImDefaultChatId.trim(),
        apiBaseUrl: editImApiBaseUrl.trim(),
        ...(editImVerificationToken.trim()
          ? { verificationToken: editImVerificationToken.trim() }
          : {}),
        ...(editImEncryptKey.trim() ? { encryptKey: editImEncryptKey.trim() } : {}),
        enableInteractiveCards: editImEnableCards,
        enableInboundIntake: editImEnableIntake,
        enableCloudDocSync: item.platform === "feishu" ? editImEnableCloudDoc : false,
      });
      setEditingImId(null);
      onToast(`已更新 ${editImName.trim() || item.name}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyImId(null);
    }
  }

  async function handleTestImIntegration(item: ProjectImAppIntegration) {
    if (!snapshot) return;
    setBusyImId(item.id);
    try {
      const res = await rossyApi.testProjectImIntegration(snapshot.project.id, item.id);
      onToast(res.detail);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyImId(null);
    }
  }

  async function handleToggleImIntegration(item: ProjectImAppIntegration) {
    if (!snapshot) return;
    setBusyImId(item.id);
    try {
      await rossyApi.updateProjectImIntegration(snapshot.project.id, item.id, {
        enabled: !item.enabled,
      });
      onToast(item.enabled ? `已暂停 ${item.name}` : `已启用 ${item.name}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyImId(null);
    }
  }

  async function handleDeleteImIntegration(item: ProjectImAppIntegration) {
    if (!snapshot) return;
    setBusyImId(item.id);
    try {
      await rossyApi.deleteProjectImIntegration(snapshot.project.id, item.id);
      onToast(`已移除 ${item.name}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyImId(null);
    }
  }

  async function handleSaveBinding() {
    if (!snapshot || !bindExternalId.trim()) {
      onToast("请填写外部平台成员 ID");
      return;
    }
    setSavingBinding(true);
    try {
      await rossyApi.upsertWorkspaceImBinding({
        memberId: isWorkspaceAdmin ? bindMemberId || currentMemberId : currentMemberId,
        platform: bindPlatform,
        externalUserId: bindExternalId.trim(),
      });
      setBindExternalId("");
      onToast("已保存成员企业 IM 账号映射");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingBinding(false);
    }
  }

  async function handleAutoMatchBindings() {
    if (!snapshot) return;
    setAutoMatching(true);
    try {
      const res = await rossyApi.autoMatchImBindingsByEmail(snapshot.project.id);
      onToast(
        res.matchedCount > 0
          ? `已按成员邮箱自动匹配 ${res.matchedCount} 位成员`
          : "未新增匹配项（请确认成员邮箱与企业后台一致，或手工绑定）",
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoMatching(false);
    }
  }

  async function handleCreateChatBot() {
    if (!snapshot) return;
    if (!botName.trim() || !botWebhookUrl.trim()) {
      onToast(t("请填写群机器人名称和 Webhook 地址", "Please enter bot name and Webhook URL"));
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
      onToast(t("已添加群机器人通知通道", "Chat bot channel added"));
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

  async function handleToggleBotEvent(bot: ProjectChatBotChannel, ev: ChatBotEventType) {
    if (!snapshot || !isProjectAdmin) return;
    const has = bot.events.includes(ev);
    if (has && bot.events.length <= 1) {
      onToast(t("至少保留 1 个订阅事件", "Keep at least 1 subscribed event"));
      return;
    }
    const nextEvents = has ? bot.events.filter((e) => e !== ev) : [...bot.events, ev];
    setBusyBotId(bot.id);
    try {
      await rossyApi.updateProjectChatBot(snapshot.project.id, bot.id, { events: nextEvents });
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
      if (res.ok) onToast(`测试消息已成功发送到 ${bot.name}`);
      else onToast(res.error || "发送测试消息失败");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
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

  return (
    <div className="space-y-6">
      {/* Bidirectional Enterprise IM App Bridge (Feishu / DingTalk / WeCom) */}
      <section
        data-testid="im-app-bridge-section"
        className="space-y-3.5 rounded-card border border-rule bg-surface p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-ink-2" />
              <h4 className="text-section font-semibold text-ink">
                {t(
                  "双向企业协同应用桥（飞书 / 钉钉 / 企业微信）",
                  "Bidirectional IM App Bridge (Feishu / DingTalk / WeCom)",
                )}
              </h4>
            </div>
            <p className="mt-1 text-caption text-ink-3">
              {t(
                "接入团队自建应用后，支持私聊卡片一键同意交接/批草稿、群聊 @Rossy 提单认领，以及飞书云文档自动转 Markdown 快照供下游 Agent 零复制直读。",
                "Connect self-built apps for 1-click DM consent/draft approvals, @Rossy group intake, and Feishu Docx/Wiki Markdown handoff snapshots.",
              )}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowBindingsPanel((v) => !v)}
              className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
            >
              <Users className="h-3.5 w-3.5" />
              成员映射 ({snapshot.imIdentityBindings?.length ?? 0})
            </button>
            {isProjectAdmin && (
              <button
                type="button"
                onClick={() => setShowAddImForm((v) => !v)}
                data-testid="add-im-bridge-toggle"
                className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken"
              >
                <Plus className="h-3.5 w-3.5" />
                {showAddImForm ? "收起表单" : "接入应用"}
              </button>
            )}
          </div>
        </div>

        {(snapshot.imIntegrations?.length ?? 0) > 0 ? (
          <div className="divide-y divide-rule rounded-tag border border-rule bg-paper">
            {snapshot.imIntegrations!.map((item) => {
              const plat =
                IM_APP_PLATFORMS.find((p) => p.id === item.platform) ?? IM_APP_PLATFORMS[0]!;
              const fullCallbackUrl = `${serverBase}${item.callbackPath}`;
              const busy = busyImId === item.id;
              return (
                <div key={item.id} className="space-y-2 px-3.5 py-3 text-caption">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-tag border border-rule bg-surface px-2 py-0.5 font-medium text-ink">
                        {plat.label}
                      </span>
                      <span
                        className={`text-body font-medium ${
                          item.enabled ? "text-ink" : "text-ink-3 line-through"
                        }`}
                      >
                        {item.name}
                      </span>
                      <span className="font-mono text-ink-3">{item.appId}</span>
                      {item.secretHint && (
                        <span className="rounded-tag bg-sunken px-1.5 py-0.5 font-mono text-ink-3">
                          {item.secretHint}
                        </span>
                      )}
                    </div>
                    {isProjectAdmin && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            editingImId === item.id
                              ? setEditingImId(null)
                              : startEditImIntegration(item)
                          }
                          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                        >
                          <Pencil className="h-3 w-3" />
                          {editingImId === item.id ? "取消" : "编辑"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleTestImIntegration(item)}
                          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                        >
                          <Send className="h-3 w-3" />
                          {busy ? "验证中..." : "测试凭证"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleToggleImIntegration(item)}
                          className="rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                        >
                          {item.enabled ? "暂停" : "启用"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`删除 ${item.name}`}
                          onClick={() => void handleDeleteImIntegration(item)}
                          className="rounded-btn border border-collide/40 bg-surface p-1 text-collide hover:bg-collide-soft disabled:opacity-50"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-ink-2">
                    {item.enableInteractiveCards && (
                      <span className="rounded-tag border border-rule bg-surface px-2 py-0.5">
                        双向交互卡片
                      </span>
                    )}
                    {item.enableInboundIntake && (
                      <span className="rounded-tag border border-rule bg-surface px-2 py-0.5">
                        群内 @Rossy 提单
                      </span>
                    )}
                    {item.platform === "feishu" && item.enableCloudDocSync && (
                      <span className="rounded-tag border border-rule bg-surface px-2 py-0.5">
                        飞书云文档正文快照
                      </span>
                    )}
                    {item.defaultChatId && (
                      <span className="font-mono text-ink-3">默认群: {item.defaultChatId}</span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-tag border border-rule bg-surface px-2.5 py-1.5">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Link2 className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                      <span className="truncate font-mono text-ink-2">{fullCallbackUrl}</span>
                    </div>
                    {isProjectAdmin && !item.callbackPath.includes("••••••") ? (
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyTextToClipboard(fullCallbackUrl);
                          if (ok) {
                            setCopiedCallbackId(item.id);
                            onToast("已复制回调接收地址");
                            setTimeout(() => setCopiedCallbackId(null), 1500);
                          }
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-paper px-2 py-0.5 text-ink-2 hover:text-ink"
                      >
                        {copiedCallbackId === item.id ? (
                          <Check className="h-3 w-3 text-done" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        复制回调地址
                      </button>
                    ) : (
                      <span className="shrink-0 text-ink-3">仅项目管理员可见完整令牌</span>
                    )}
                  </div>

                  {isProjectAdmin && editingImId === item.id && (
                    <div className="space-y-2.5 rounded-tag border border-rule bg-surface p-3">
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-ink-2">通道名称</label>
                          <input
                            value={editImName}
                            onChange={(e) => setEditImName(e.target.value)}
                            className={SETTINGS_INPUT_CLS}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-ink-2">{plat.appIdLabel}</label>
                          <input
                            value={editImAppId}
                            onChange={(e) => setEditImAppId(e.target.value)}
                            className={`${SETTINGS_INPUT_CLS} font-mono`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-ink-2">
                            {plat.secretLabel}（留空保持不变）
                          </label>
                          <input
                            type="password"
                            value={editImAppSecret}
                            onChange={(e) => setEditImAppSecret(e.target.value)}
                            placeholder="留空不修改原密钥"
                            className={`${SETTINGS_INPUT_CLS} font-mono`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-ink-2">默认项目群会话 ID（可选）</label>
                          <input
                            value={editImDefaultChatId}
                            onChange={(e) => setEditImDefaultChatId(e.target.value)}
                            className={`${SETTINGS_INPUT_CLS} font-mono`}
                          />
                        </div>
                        {plat.agentIdLabel && (
                          <div>
                            <label className="mb-1 block text-ink-2">{plat.agentIdLabel}</label>
                            <input
                              value={editImAgentId}
                              onChange={(e) => setEditImAgentId(e.target.value)}
                              className={`${SETTINGS_INPUT_CLS} font-mono`}
                            />
                          </div>
                        )}
                        <div>
                          <label className="mb-1 block text-ink-2">
                            API Base URL（可选，如国际版 Lark https://open.larksuite.com）
                          </label>
                          <input
                            value={editImApiBaseUrl}
                            onChange={(e) => setEditImApiBaseUrl(e.target.value)}
                            placeholder="默认官方开放平台域名"
                            className={`${SETTINGS_INPUT_CLS} font-mono`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-ink-2">
                            {plat.tokenLabel}（留空保持不变）
                          </label>
                          <input
                            type="password"
                            value={editImVerificationToken}
                            onChange={(e) => setEditImVerificationToken(e.target.value)}
                            className={`${SETTINGS_INPUT_CLS} font-mono`}
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-ink-2">
                            {plat.encryptLabel}（留空保持不变）
                          </label>
                          <input
                            type="password"
                            value={editImEncryptKey}
                            onChange={(e) => setEditImEncryptKey(e.target.value)}
                            className={`${SETTINGS_INPUT_CLS} font-mono`}
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-3">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
                          <input
                            type="checkbox"
                            checked={editImEnableCards}
                            onChange={(e) => setEditImEnableCards(e.target.checked)}
                            className="accent-ink"
                          />
                          私聊与群双向交互卡片
                        </label>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
                          <input
                            type="checkbox"
                            checked={editImEnableIntake}
                            onChange={(e) => setEditImEnableIntake(e.target.checked)}
                            className="accent-ink"
                          />
                          群聊 @Rossy 提单入库
                        </label>
                        {plat.supportsCloudDoc && (
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
                            <input
                              type="checkbox"
                              checked={editImEnableCloudDoc}
                              onChange={(e) => setEditImEnableCloudDoc(e.target.checked)}
                              className="accent-ink"
                            />
                            飞书云文档自动转 Markdown 快照
                          </label>
                        )}
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingImId(null)}
                          className="rounded-btn border border-rule bg-paper px-3 py-1 text-ink-2 hover:text-ink"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSaveEditImIntegration(item)}
                          className="rounded-btn bg-ink px-3 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                        >
                          {busy ? "保存中..." : "保存修改"}
                        </button>
                      </div>
                    </div>
                  )}

                  {item.lastStatus && (
                    <div className={item.lastStatus === "ok" ? "text-done" : "text-collide"}>
                      {item.lastStatus === "ok"
                        ? `状态正常${item.lastOutboundAt ? `（最近出站 ${formatRelativeTime(item.lastOutboundAt)}）` : ""}${item.lastInboundAt ? `（最近回调 ${formatRelativeTime(item.lastInboundAt)}）` : ""}`
                        : `最近异常：${item.lastError || "请检查凭证与回调签名配置"}`}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          !showAddImForm && (
            <div className="rounded-tag border border-dashed border-rule bg-paper px-4 py-4 text-caption text-ink-3">
              尚未接入企业双向应用。若只需单向群提醒，可直接使用下方免配置的群机器人 Webhook；若需要卡片一键批草稿与飞书文档直读，请点击右上角接入应用。
            </div>
          )
        )}

        {/* Add IM Bridge Form */}
        {isProjectAdmin &&
          showAddImForm &&
          (() => {
            const meta =
              IM_APP_PLATFORMS.find((p) => p.id === imPlatform) ?? IM_APP_PLATFORMS[0]!;
            return (
              <div className="space-y-3 rounded-tag border border-rule bg-paper p-3.5 text-caption">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-ink-2">平台</span>
                  {IM_APP_PLATFORMS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        const prevDef = IM_APP_PLATFORMS.find((x) => x.id === imPlatform)?.defaultName;
                        setImPlatform(p.id);
                        if (!imName.trim() || imName === prevDef) setImName(p.defaultName);
                        setImEnableCloudDoc(p.supportsCloudDoc);
                      }}
                      className={`rounded-tag border px-2.5 py-0.5 font-medium ${
                        p.id === imPlatform
                          ? "border-ink bg-ink text-ink-fg"
                          : "border-rule bg-surface text-ink-2 hover:text-ink"
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-ink-2">通道名称</label>
                    <input
                      value={imName}
                      onChange={(e) => setImName(e.target.value)}
                      placeholder={meta.defaultName}
                      className={SETTINGS_INPUT_CLS}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-ink-2">{meta.appIdLabel}</label>
                    <input
                      value={imAppId}
                      onChange={(e) => setImAppId(e.target.value)}
                      placeholder={meta.appIdPlaceholder}
                      className={`${SETTINGS_INPUT_CLS} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-ink-2">{meta.secretLabel}</label>
                    <input
                      type="password"
                      value={imAppSecret}
                      onChange={(e) => setImAppSecret(e.target.value)}
                      placeholder="AES-256-GCM 静态加密存储"
                      className={`${SETTINGS_INPUT_CLS} font-mono`}
                    />
                  </div>
                  {meta.agentIdLabel ? (
                    <div>
                      <label className="mb-1 block text-ink-2">{meta.agentIdLabel}</label>
                      <input
                        value={imAgentId}
                        onChange={(e) => setImAgentId(e.target.value)}
                        placeholder={meta.agentIdPlaceholder}
                        className={`${SETTINGS_INPUT_CLS} font-mono`}
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="mb-1 block text-ink-2">
                        默认项目群 Chat ID（可选，用于推送公开统一澄清卡）
                      </label>
                      <input
                        value={imDefaultChatId}
                        onChange={(e) => setImDefaultChatId(e.target.value)}
                        placeholder="oc_xxxxxxxx..."
                        className={`${SETTINGS_INPUT_CLS} font-mono`}
                      />
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-ink-2">{meta.tokenLabel}</label>
                    <input
                      type="password"
                      value={imVerificationToken}
                      onChange={(e) => setImVerificationToken(e.target.value)}
                      className={`${SETTINGS_INPUT_CLS} font-mono`}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-ink-2">{meta.encryptLabel}</label>
                    <input
                      type="password"
                      value={imEncryptKey}
                      onChange={(e) => setImEncryptKey(e.target.value)}
                      className={`${SETTINGS_INPUT_CLS} font-mono`}
                    />
                  </div>
                  {meta.agentIdLabel && (
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-ink-2">
                        默认项目群会话 ID（可选，用于推送公开统一澄清卡）
                      </label>
                      <input
                        value={imDefaultChatId}
                        onChange={(e) => setImDefaultChatId(e.target.value)}
                        placeholder="群 OpenConversationId 或群 chatid"
                        className={`${SETTINGS_INPUT_CLS} font-mono`}
                      />
                    </div>
                  )}
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-ink-2">
                      开放平台 API Base URL（可选，国际版 Lark 可填 https://open.larksuite.com）
                    </label>
                    <input
                      value={imApiBaseUrl}
                      onChange={(e) => setImApiBaseUrl(e.target.value)}
                      placeholder="留空默认官方 API 地址"
                      className={`${SETTINGS_INPUT_CLS} font-mono`}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-3 pt-1">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
                    <input
                      type="checkbox"
                      checked={imEnableCards}
                      onChange={(e) => setImEnableCards(e.target.checked)}
                      className="accent-ink"
                    />
                    私聊与群双向交互卡片
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
                    <input
                      type="checkbox"
                      checked={imEnableIntake}
                      onChange={(e) => setImEnableIntake(e.target.checked)}
                      className="accent-ink"
                    />
                    群聊 @Rossy 提单入库
                  </label>
                  {meta.supportsCloudDoc && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink">
                      <input
                        type="checkbox"
                        checked={imEnableCloudDoc}
                        onChange={(e) => setImEnableCloudDoc(e.target.checked)}
                        className="accent-ink"
                      />
                      飞书云文档自动转 Markdown 快照
                    </label>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={savingIm}
                    onClick={() => void handleCreateImIntegration()}
                    className="rounded-btn bg-ink px-3.5 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                  >
                    {savingIm ? "保存中..." : "保存应用集成"}
                  </button>
                </div>
              </div>
            );
          })()}

        {/* Member IM Identity Bindings Panel */}
        {showBindingsPanel && (
          <div className="space-y-3 rounded-tag border border-rule bg-paper p-3.5 text-caption">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium text-ink">
                工作空间成员账号映射（用于私聊精准投递草稿与交接同意卡）
              </div>
              {isWorkspaceAdmin && (
                <button
                  type="button"
                  disabled={autoMatching}
                  onClick={() => void handleAutoMatchBindings()}
                  className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-0.5 font-medium text-ink hover:bg-sunken disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${autoMatching ? "animate-spin" : ""}`} />
                  {autoMatching ? "匹配中..." : "按成员邮箱自动匹配"}
                </button>
              )}
            </div>

            {(snapshot.imIdentityBindings?.length ?? 0) > 0 ? (
              <div className="divide-y divide-rule rounded-tag border border-rule bg-surface">
                {snapshot.imIdentityBindings!.map((b) => {
                  const member = snapshot.members.find((m) => m.id === b.memberId);
                  const canDelete = isWorkspaceAdmin || b.memberId === currentMemberId;
                  return (
                    <div
                      key={b.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">
                          {member?.displayName ?? b.memberId}
                        </span>
                        <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-ink-2">
                          {b.platform === "feishu"
                            ? "飞书"
                            : b.platform === "dingtalk"
                              ? "钉钉"
                              : "企业微信"}
                        </span>
                        <span className="font-mono text-ink-2">{b.externalUserId}</span>
                      </div>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await rossyApi.deleteWorkspaceImBinding(b.id);
                              onToast("已解除成员账号映射");
                              onRefresh();
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : String(err));
                            }
                          }}
                          className="text-ink-3 hover:text-collide"
                        >
                          解绑
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-ink-3">暂无成员映射，可在下方绑定飞书 open_id / 钉钉 staffId / 企微 UserID。</div>
            )}

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
              <select
                value={isWorkspaceAdmin ? bindMemberId : currentMemberId}
                onChange={(e) => setBindMemberId(e.target.value)}
                disabled={!isWorkspaceAdmin}
                className={SETTINGS_INPUT_CLS}
              >
                {snapshot.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                  </option>
                ))}
              </select>
              <select
                value={bindPlatform}
                onChange={(e) => setBindPlatform(e.target.value as ImChannelPlatform)}
                className={SETTINGS_INPUT_CLS}
              >
                <option value="feishu">飞书</option>
                <option value="dingtalk">钉钉</option>
                <option value="wecom">企业微信</option>
              </select>
              <input
                value={bindExternalId}
                onChange={(e) => setBindExternalId(e.target.value)}
                placeholder="open_id / staffId / UserID"
                className={`${SETTINGS_INPUT_CLS} font-mono`}
              />
              <button
                type="button"
                disabled={savingBinding || !bindExternalId.trim()}
                onClick={() => void handleSaveBinding()}
                className="rounded-btn bg-ink px-3 py-1 font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
              >
                {savingBinding ? "保存中..." : "绑定账号"}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Four-Platform Chat Bot Notification Channels */}
      <section
        data-testid="chat-bots-section"
        className="space-y-3.5 rounded-card border border-rule bg-surface p-5"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-accent" />
              <h4 className="text-section font-semibold text-ink">
                {t(
                  "群机器人实时通知（飞书 / 钉钉 / 企业微信 / Slack）",
                  "Chat Bot Channels (Feishu / DingTalk / WeCom / Slack)",
                )}
              </h4>
            </div>
            <p className="mt-1 text-caption text-ink-3">
              {t(
                "支持 7 类全链路协作与防撞事件推送并附带节点直达链接（group_only 私密节点绝不外推到公共群）。",
                "Push up to 7 collaboration & guardrail events with deep links (group_only nodes are never leaked).",
              )}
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
              {showAddBotForm ? t("收起表单", "Close") : t("添加群机器人", "Add Bot")}
            </button>
          )}
        </div>

        {(snapshot.chatBotChannels?.length ?? 0) > 0 ? (
          <div className="divide-y divide-rule rounded-tag border border-rule bg-paper">
            {snapshot.chatBotChannels!.map((bot) => {
              const platMeta =
                CHAT_BOT_PLATFORMS.find((p) => p.id === bot.platform) ?? CHAT_BOT_PLATFORMS[0]!;
              const busy = busyBotId === bot.id;
              return (
                <div
                  key={bot.id}
                  data-testid="chat-bot-row"
                  className="space-y-2.5 px-3.5 py-3 text-caption"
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

                  <div className="truncate font-mono text-ink-3">{bot.webhookUrl}</div>

                  {/* Interactive per-bot event pills */}
                  <div className="flex flex-wrap gap-1.5">
                    {CHAT_BOT_EVENT_OPTIONS.map((ev) => {
                      const on = bot.events.includes(ev.id);
                      return (
                        <button
                          key={ev.id}
                          type="button"
                          disabled={!isProjectAdmin || busy}
                          onClick={() => void handleToggleBotEvent(bot, ev.id)}
                          className={`rounded-tag border px-2 py-0.5 transition-colors disabled:cursor-default ${
                            on
                              ? "border-ink bg-surface font-medium text-ink"
                              : "border-rule bg-paper text-ink-3 hover:text-ink-2"
                          }`}
                        >
                          {ev.label}
                        </button>
                      );
                    })}
                  </div>

                  {bot.lastDeliveredAt && (
                    <div className={bot.lastStatus === "ok" ? "text-done" : "text-collide"}>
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
              {t(
                "暂未配置群机器人通知。点击右上角添加飞书、钉钉、企业微信或 Slack 群机器人 Webhook 即可生效。",
                "No chat bot channels configured yet.",
              )}
            </div>
          )
        )}

        {/* Add Chat Bot Form */}
        {isProjectAdmin &&
          showAddBotForm &&
          (() => {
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
                      className={SETTINGS_INPUT_CLS}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-ink-2">群机器人 Webhook URL</label>
                    <input
                      value={botWebhookUrl}
                      onChange={(e) => setBotWebhookUrl(e.target.value)}
                      placeholder={selectedPlat.placeholder}
                      className={`${SETTINGS_INPUT_CLS} font-mono`}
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
                      className={`${SETTINGS_INPUT_CLS} font-mono`}
                    />
                  </div>
                )}

                <div className="space-y-2 pt-1">
                  <div className="text-ink-2">订阅推送事件</div>
                  <div className="flex flex-wrap gap-2">
                    {CHAT_BOT_EVENT_OPTIONS.map((ev) => {
                      const checked = botEvents.includes(ev.id);
                      return (
                        <label
                          key={ev.id}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-tag border border-rule bg-surface px-2 py-1 text-ink"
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
                </div>

                <div className="flex justify-end">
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

      {/* GitHub PR & CI Webhook Integration */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitPullRequest className="h-4 w-4 text-ink-2" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("GitHub PR 与 CI Webhook 联动", "GitHub PR & CI Webhook")}
              </h4>
              <p className="text-ink-3">
                {t(
                  "将 GitHub 仓库 Webhook 指向下方端点后，PR 审核状态与 CI 失败将自动回写到对应任务节点",
                  "Point your GitHub repository webhook here to sync PR reviews & CI checks onto nodes",
                )}
              </p>
            </div>
          </div>
          <span
            className={`rounded-tag px-2 py-0.5 font-medium ${
              webhookSecretSet ? "bg-done-soft text-done" : "bg-sunken text-ink-3"
            }`}
          >
            {webhookSecretSet
              ? t("服务端签名校验已启用", "HMAC Secret Active")
              : t("未设 ROSSY_GITHUB_WEBHOOK_SECRET", "No Webhook Secret")}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-tag border border-rule bg-paper px-3 py-2">
          <span className="select-all break-all font-mono text-ink">{webhookUrl}</span>
          <button
            type="button"
            onClick={async () => {
              const ok = await copyTextToClipboard(webhookUrl);
              if (ok) {
                setCopiedWebhook(true);
                onToast(t("已复制 GitHub Webhook 地址", "Copied GitHub Webhook URL"));
                setTimeout(() => setCopiedWebhook(false), 1600);
              }
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-btn border border-rule bg-surface px-2 py-0.5 text-ink-2 hover:text-ink"
          >
            {copiedWebhook ? <Check className="h-3 w-3 text-done" /> : <Copy className="h-3 w-3" />}
            {t("复制端点", "Copy URL")}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="rounded-tag border border-rule bg-paper p-3">
            <div className="font-medium text-ink">{t("已关联项目仓库", "Linked Repositories")}</div>
            {snapshot.project.repoUrls.length > 0 ? (
              <div className="mt-1 space-y-0.5 font-mono text-ink-2">
                {snapshot.project.repoUrls.map((u) => (
                  <div key={u} className="truncate">
                    {u}
                  </div>
                ))}
              </div>
            ) : (
              <div className="mt-1 text-ink-3">
                {t("尚未配置，可在 项目 · 常规 中填写", "None yet — add in Project · General")}
              </div>
            )}
          </div>
          <div className="rounded-tag border border-rule bg-paper p-3">
            <div className="font-medium text-ink">{t("本机 GitHub CLI 状态", "Local gh CLI Status")}</div>
            <div className="mt-1 text-ink-2">
              {ghStatus
                ? ghStatus.authenticated
                  ? `已登录 @${ghStatus.account}`
                  : ghStatus.note
                : t("桌面端自动探测本机 gh CLI 登录态", "Auto-detected in Rossy Desktop")}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
