import { Bell, Check, Copy, GitPullRequest, Plus, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { getServerUrl, rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type {
  ChatBotEventType,
  ChatBotPlatform,
  GitHubCliStatus,
  ProjectChatBotChannel,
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

export function IntegrationsBotsSection({
  ctx,
  ghStatus,
}: {
  ctx: SettingsSharedContext;
  ghStatus: GitHubCliStatus | null;
}) {
  const { t } = useI18n();
  const { snapshot, activeProfile, isProjectAdmin, wsOverview, onRefresh, onToast } = ctx;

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

  const webhookUrl = `${(activeProfile.serverUrl || getServerUrl()).replace(/\/+$/, "")}/api/v1/integrations/github/webhook`;
  const webhookSecretSet = wsOverview?.securitySummary?.githubWebhookConfigured;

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
                {t("尚未配置，可在 项目常规与自动化 中填写", "None yet — add in Project General")}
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
