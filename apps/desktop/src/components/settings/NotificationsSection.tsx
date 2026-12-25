import { Bell, BellOff, Volume2 } from "lucide-react";
import { useI18n } from "../../i18n";
import type { NotificationPrefs, NotificationSoundMode } from "../../types";
import { playNotificationChime } from "../../utils/sound";
import type { SettingsSharedContext } from "./types";

type BoolPrefKey =
  | "requests"
  | "elicitations"
  | "drafts"
  | "conflicts"
  | "handoffs"
  | "annotations"
  | "coordinatorProposals"
  | "coordinationTickets"
  | "planReviews"
  | "agentErrors"
  | "leaseConflicts"
  | "steering";

export function NotificationsSection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const { deviceSettings, onUpdateDeviceSettings, allProjects, onToast } = ctx;
  const prefs = deviceSettings.notifications;
  const soundMode: NotificationSoundMode = prefs.soundMode ?? "subtle";
  const allowUrgentBypassDnd = prefs.allowUrgentBypassDnd ?? true;
  const mutedIds = prefs.mutedProjectIds ?? [];

  const updateNotif = (patch: Partial<NotificationPrefs>) => {
    onUpdateDeviceSettings({
      ...deviceSettings,
      notifications: { ...prefs, ...patch },
    });
  };

  const groups: Array<{
    title: string;
    items: Array<{ key: BoolPrefKey; label: string; desc: string }>;
  }> = [
    {
      title: t("协作与文档交接", "Collaboration & Handoffs"),
      items: [
        {
          key: "requests",
          label: t("发给我的协作请求", "Direct collaboration requests"),
          desc: t("队友或 Agent 指派给你的新请求与阻塞提醒", "Requests targeted to you, including blockers"),
        },
        {
          key: "elicitations",
          label: t("需要我回答的分工确认", "Ownership & triage questions"),
          desc: t("跨成员分工研判存在不确定性时的确认卡片", "Ambiguous ownership questions awaiting your choice"),
        },
        {
          key: "handoffs",
          label: t("上游 AI 文档交接送达", "Upstream AI document handoffs"),
          desc: t("上游发布新版本交付文档等待你确认或转发给本机 Agent", "New handoff revisions awaiting consent or ack"),
        },
        {
          key: "annotations",
          label: t("文档行内批注与 Diff 提醒", "Inline diff annotations"),
          desc: t("队友在交接文档差异行上直接留下的修订意见", "Comments pinned to handoff diff lines"),
        },
      ],
    },
    {
      title: t("Agent 运行态与审批", "Agent Lifecycle & Plan Reviews"),
      items: [
        {
          key: "drafts",
          label: t("Agent 草稿待确认", "Agent drafts awaiting approval"),
          desc: t("你的 Agent 生成回复或建图提案等待本人把关", "Draft replies or graph proposals waiting on you"),
        },
        {
          key: "planReviews",
          label: t("Agent 预执行方案 (Plan) 待审批", "Agent proposed plan reviews"),
          desc: t("Agent 在动手改多文件前提交的执行方案需要确认", "Execution plans submitted before broad edits"),
        },
        {
          key: "agentErrors",
          label: t("Agent 会话异常或心跳超时", "Agent errors & stale heartbeats"),
          desc: t("运行中的 Agent 意外中断、卡住或进入 awaiting_input 状态", "Session errors, stalls, or awaiting input"),
        },
        {
          key: "steering",
          label: t("紧急中途纠偏指令", "Urgent mid-flight steering"),
          desc: t("队友或管理员对正在执行的节点下发紧急纠偏", "Urgent course corrections sent to active work"),
        },
      ],
    },
    {
      title: t("联合协同与防撞预警", "Co-Coordination & Collision Alerts"),
      items: [
        {
          key: "coordinatorProposals",
          label: t("协作助手待确认提案", "Steward proactive proposals"),
          desc: t("交接漂移、方案撞车或上游阻塞级联预警卡片", "Handoff drift, plan overlap, or blocker cascades"),
        },
        {
          key: "coordinationTickets",
          label: t("跨成员联合评估工单到达", "Federated coordination tickets"),
          desc: t("需要你的本地 Agent 参与跨节点影响评估的新工单", "New federated review tickets targeting your Agent"),
        },
        {
          key: "leaseConflicts",
          label: t("文件租约撞车预警", "File & glob lease overlaps"),
          desc: t("其他成员或 Agent 申请的文件租约与你的区域重叠", "Pre-edit lease overlap detected with teammates"),
        },
        {
          key: "conflicts",
          label: t("本机分支文件冲突", "Git worktree file conflicts"),
          desc: t("本地 Git 监听发现与队友并行修改了相同代码文件", "Overlapping modified files across teammate branches"),
        },
      ],
    },
  ];

  const activeProjects = allProjects.filter((p) => !p.archivedAt);

  return (
    <div className="space-y-5">
      {/* Master Switch & Sound */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5 text-body">
        <label className="flex cursor-pointer items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Bell className="mt-0.5 h-4 w-4 shrink-0 text-ink-2" />
            <div>
              <div className="font-medium text-ink">
                {t("开启桌面系统通知", "Enable Desktop Notifications")}
              </div>
              <div className="text-caption text-ink-3">
                {t(
                  "按下方分级矩阵推送需要你关注的高信号事件，避免信息噪音",
                  "Deliver only high-signal events selected below",
                )}
              </div>
            </div>
          </div>
          <input
            type="checkbox"
            checked={prefs.desktopEnabled}
            onChange={(e) => updateNotif({ desktopEnabled: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-ink"
          />
        </label>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rule pt-3.5 text-caption">
          <div className="flex items-center gap-2">
            <Volume2 className="h-4 w-4 text-ink-2" />
            <div>
              <div className="text-body font-medium text-ink">{t("通知提示音", "Notification Chime")}</div>
              <div className="text-ink-3">
                {t("收到桌面提醒时播放轻量提示音（参考 Orca 状态提示）", "Play a lightweight audio cue when alerts arrive")}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: "off" as NotificationSoundMode, label: t("静音", "Off") },
                { id: "subtle" as NotificationSoundMode, label: t("柔和", "Subtle") },
                { id: "crisp" as NotificationSoundMode, label: t("清脆", "Crisp") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={soundMode === opt.id}
                onClick={() => {
                  updateNotif({ soundMode: opt.id });
                  if (opt.id !== "off") {
                    playNotificationChime(opt.id);
                  }
                }}
                className={`rounded-btn border px-3 py-1 font-medium transition-colors ${
                  soundMode === opt.id
                    ? "border-ink bg-ink text-ink-fg"
                    : "border-rule bg-paper text-ink-2 hover:text-ink"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Granular 3-Group Event Matrix */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-section font-semibold text-ink">
            {t("分级事件订阅矩阵", "Event Subscription Matrix")}
          </h4>
          <div className="flex items-center gap-2 text-caption">
            <button
              type="button"
              disabled={!prefs.desktopEnabled}
              onClick={() =>
                updateNotif({
                  requests: true,
                  elicitations: true,
                  drafts: true,
                  conflicts: true,
                  handoffs: true,
                  annotations: true,
                  coordinatorProposals: true,
                  coordinationTickets: true,
                  planReviews: true,
                  agentErrors: true,
                  leaseConflicts: true,
                  steering: true,
                })
              }
              className="rounded-btn border border-rule bg-paper px-2.5 py-0.5 text-ink-2 hover:text-ink disabled:opacity-40"
            >
              {t("全部开启", "Enable All")}
            </button>
            <button
              type="button"
              disabled={!prefs.desktopEnabled}
              onClick={() =>
                updateNotif({
                  requests: true,
                  elicitations: true,
                  drafts: false,
                  conflicts: true,
                  handoffs: true,
                  annotations: false,
                  coordinatorProposals: true,
                  coordinationTickets: false,
                  planReviews: true,
                  agentErrors: true,
                  leaseConflicts: true,
                  steering: true,
                })
              }
              className="rounded-btn border border-rule bg-paper px-2.5 py-0.5 text-ink-2 hover:text-ink disabled:opacity-40"
            >
              {t("仅高优先精简模式", "Focus Mode")}
            </button>
          </div>
        </div>

        <div className="space-y-4">
          {groups.map((grp) => (
            <div key={grp.title} className="space-y-2 border-t border-rule pt-3 first:border-t-0 first:pt-0">
              <div className="text-caption font-semibold text-ink-2">{grp.title}</div>
              <div className="space-y-2.5">
                {grp.items.map((item) => {
                  const checked = prefs[item.key] ?? true;
                  return (
                    <label
                      key={item.key}
                      className={`flex cursor-pointer items-center justify-between gap-3 ${
                        !prefs.desktopEnabled ? "opacity-50" : ""
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-body text-ink">{item.label}</div>
                        <div className="text-caption text-ink-3">{item.desc}</div>
                      </div>
                      <input
                        type="checkbox"
                        disabled={!prefs.desktopEnabled}
                        checked={checked}
                        onChange={(e) => updateNotif({ [item.key]: e.target.checked })}
                        className="h-4 w-4 shrink-0 accent-ink"
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* DND & Per-Project Mute */}
      <section className="space-y-4 rounded-card border border-rule bg-surface p-5 text-body">
        <div className="space-y-3">
          <label className="flex cursor-pointer items-center justify-between gap-3">
            <div>
              <div className="font-medium text-ink">{t("夜间免打扰时段 (DND)", "Quiet Hours (DND)")}</div>
              <div className="text-caption text-ink-3">
                {t("免打扰期间暂停常规桌面弹窗与提示音", "Pause routine desktop alerts and chimes during quiet hours")}
              </div>
            </div>
            <input
              type="checkbox"
              checked={prefs.dndEnabled}
              onChange={(e) => updateNotif({ dndEnabled: e.target.checked })}
              className="h-4 w-4 shrink-0 accent-ink"
            />
          </label>
          {prefs.dndEnabled && (
            <div className="space-y-2.5 rounded-tag border border-rule bg-paper p-3 text-caption">
              <div className="flex flex-wrap items-center gap-2 text-ink-2">
                <span>{t("时段：", "Window:")}</span>
                <input
                  type="time"
                  value={prefs.dndStart}
                  onChange={(e) => updateNotif({ dndStart: e.target.value })}
                  className="rounded-tag border border-rule bg-surface px-2 py-1 text-ink"
                />
                <span>{t("至", "to")}</span>
                <input
                  type="time"
                  value={prefs.dndEnd}
                  onChange={(e) => updateNotif({ dndEnd: e.target.value })}
                  className="rounded-tag border border-rule bg-surface px-2 py-1 text-ink"
                />
              </div>
              <label className="flex cursor-pointer items-center justify-between gap-2 text-ink-2">
                <span>
                  {t(
                    "允许 P0 阻塞请求、文件冲突与紧急纠偏穿透免打扰",
                    "Allow blocking requests, file conflicts & urgent steering to bypass DND",
                  )}
                </span>
                <input
                  type="checkbox"
                  checked={allowUrgentBypassDnd}
                  onChange={(e) => updateNotif({ allowUrgentBypassDnd: e.target.checked })}
                  className="h-4 w-4 shrink-0 accent-ink"
                />
              </label>
            </div>
          )}
        </div>

        {/* Per-Project Mute List */}
        {activeProjects.length > 0 && (
          <div className="space-y-2 border-t border-rule pt-4">
            <div className="flex items-center gap-1.5 text-caption font-semibold text-ink-2">
              <BellOff className="h-3.5 w-3.5" />
              {t("按项目静音桌面提醒（保留未读角标）", "Mute Notifications by Project")}
            </div>
            <div className="flex flex-wrap gap-2">
              {activeProjects.map((proj) => {
                const muted = mutedIds.includes(proj.id);
                return (
                  <button
                    key={proj.id}
                    type="button"
                    aria-pressed={muted}
                    onClick={() => {
                      const next = muted
                        ? mutedIds.filter((id) => id !== proj.id)
                        : [...mutedIds, proj.id];
                      updateNotif({ mutedProjectIds: next });
                      onToast(
                        muted
                          ? t(`已恢复项目 ${proj.name} 的桌面通知`, `Unmuted ${proj.name}`)
                          : t(`已静音项目 ${proj.name} 的桌面通知`, `Muted ${proj.name}`),
                      );
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-tag border px-2.5 py-1 text-caption transition-colors ${
                      muted
                        ? "border-wait bg-wait-soft font-medium text-wait"
                        : "border-rule bg-paper text-ink-2 hover:text-ink"
                    }`}
                  >
                    {muted ? <BellOff className="h-3 w-3" /> : <Bell className="h-3 w-3" />}
                    <span>{proj.name}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
