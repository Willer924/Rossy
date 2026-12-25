import { Eye, EyeOff, Laptop, LogOut, Radio, RefreshCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { AutonomyLevel, PresencePrivacyMode, UserSessionInfo } from "../../types";
import { formatRelativeTime } from "../../utils/workflow";
import { SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

export function ProfileSecuritySection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const {
    snapshot,
    activeProfile,
    serverOnline,
    deviceSettings,
    onUpdateDeviceSettings,
    currentMember,
    onRefresh,
    onToast,
    onConfirm,
  } = ctx;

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

  const [sessions, setSessions] = useState<UserSessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [busySessionId, setBusySessionId] = useState<string | null>(null);

  useEffect(() => {
    if (!currentMember) return;
    setProfName(currentMember.displayName);
    setProfGithub(currentMember.githubLogin ?? "");
    setProfAutonomy(currentMember.defaultAutonomy);
    setProfRoles(currentMember.manifest.roles.join("、"));
    setProfKeywords(currentMember.manifest.keywords.join("、"));
    setProfSummary(currentMember.manifest.summary);
  }, [currentMember]);

  const loadSessions = useCallback(async () => {
    if (!serverOnline) return;
    setLoadingSessions(true);
    try {
      const res = await rossyApi.listMySessions();
      setSessions(res.sessions);
    } catch {
      setSessions([]);
    } finally {
      setLoadingSessions(false);
    }
  }, [serverOnline]);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  async function handleSaveProfile() {
    if (!profName.trim()) {
      onToast(t("显示名称不能为空", "Display name cannot be empty"));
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
      onToast(t("个人资料已保存", "Profile saved"));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingProfile(false);
    }
  }

  const presenceMode: PresencePrivacyMode = deviceSettings.presencePrivacy ?? "full";
  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;
  const workspaceCap = ctx.wsOverview?.workspace?.autonomyCap;

  return (
    <div className="space-y-5">
      {/* Identity & Responsibility Manifest */}
      {!snapshot ? (
        <div className="rounded-card border border-rule bg-surface p-4 text-body text-ink-2">
          {t(
            "离线状态下无法修改服务端资料，请先恢复连接。",
            "Server profile editing is unavailable while offline.",
          )}
        </div>
      ) : (
        <section className="space-y-4 rounded-card border border-rule bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("账号身份与分工画像", "Identity & Responsibility Manifest")}
              </h4>
              <p className="text-caption text-ink-3">
                {activeProfile.email || currentMember?.id}
                {currentMember?.githubLogin ? ` · GitHub @${currentMember.githubLogin}` : ""}
              </p>
            </div>
            <span className="rounded-tag border border-rule bg-paper px-2 py-0.5 text-caption text-ink-2">
              {ctx.isWorkspaceAdmin ? t("工作空间管理员", "Workspace Admin") : t("空间成员", "Member")}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-caption font-medium text-ink-2">
                {t("显示名称", "Display Name")}
              </label>
              <input
                value={profName}
                onChange={(e) => setProfName(e.target.value)}
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div>
              <label className="mb-1 block text-caption font-medium text-ink-2">
                {t("GitHub 用户名", "GitHub Handle")}
              </label>
              <input
                value={profGithub}
                onChange={(e) => setProfGithub(e.target.value)}
                placeholder={t("用于关联 PR 与分支归属", "Used to match PRs and branches")}
                className={SETTINGS_INPUT_CLS}
              />
            </div>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-caption font-medium text-ink-2">
                {t("我的默认 Agent 自治方式", "Default Agent Autonomy")}
              </label>
              {workspaceCap && (
                <span className="text-caption text-wait">
                  {t(`工作空间安全上限：${workspaceCap}`, `Workspace cap: ${workspaceCap}`)}
                </span>
              )}
            </div>
            <select
              value={profAutonomy}
              onChange={(e) => setProfAutonomy(e.target.value as AutonomyLevel)}
              className={SETTINGS_INPUT_CLS}
            >
              <option value="L1_STRICT_DRAFT">
                {t("L1 · 每次先确认（所有回复与请求都进草稿）", "L1 · Confirm every action (all drafts)")}
              </option>
              <option value="L2_SEMI_AUTO">
                {t(
                  "L2 · 完成前确认（进度自动同步，完工与发请求前先问我）",
                  "L2 · Confirm before publish (progress auto-syncs)",
                )}
              </option>
              <option value="L3_AUTONOMOUS">
                {t(
                  "L3 · 自动推进（低风险高把握自动发出，遇到风险再问我）",
                  "L3 · Autonomous (auto-send low risk, ask on risk flags)",
                )}
              </option>
            </select>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-caption font-medium text-ink-2">
                {t("角色标签（用于 Agent 分工研判）", "Role Tags (for Agent triage)")}
              </label>
              <input
                value={profRoles}
                onChange={(e) => setProfRoles(e.target.value)}
                placeholder={t("例如：后端、支付接口", "e.g. Backend, Payments API")}
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div>
              <label className="mb-1 block text-caption font-medium text-ink-2">
                {t("负责方向关键词（顿号或逗号分隔）", "Domain Keywords")}
              </label>
              <input
                value={profKeywords}
                onChange={(e) => setProfKeywords(e.target.value)}
                placeholder={t("例如：鉴权、订单、账单、API", "e.g. Auth, Orders, Billing, API")}
                className={SETTINGS_INPUT_CLS}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-caption font-medium text-ink-2">
              {t("职责说明", "Responsibility Summary")}
            </label>
            <textarea
              rows={2}
              value={profSummary}
              onChange={(e) => setProfSummary(e.target.value)}
              placeholder={t(
                "简述你负责的范围，方便同事和 Agent 准确推荐分工",
                "Briefly describe your ownership so teammates and Agents route work accurately",
              )}
              className={SETTINGS_INPUT_CLS}
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={savingProfile}
              onClick={() => void handleSaveProfile()}
              className="rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
            >
              {savingProfile ? t("正在保存…", "Saving…") : t("保存资料", "Save Profile")}
            </button>
          </div>
        </section>
      )}

      {/* Multiplayer Presence Privacy */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-section font-semibold text-ink">
              {t("画布在线状态与隐私", "Canvas Presence & Privacy")}
            </h4>
            <p className="text-caption text-ink-3">
              {t(
                "控制你在多人画布上向队友暴露的实时活动细粒度（不影响协作与消息推送）",
                "Control how much live activity teammates see on the multiplayer canvas",
              )}
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {(
            [
              {
                id: "full" as PresencePrivacyMode,
                title: t("完整实时状态", "Full Presence"),
                desc: t("展示在线、当前聚焦节点与光标，支持队友跟随视角", "Share focus node & cursor for follow mode"),
                icon: Radio,
              },
              {
                id: "online_only" as PresencePrivacyMode,
                title: t("仅显示在线", "Online Only"),
                desc: t("告知队友在线，但隐藏当前查看的具体节点和光标坐标", "Show online dot without node focus or cursor"),
                icon: Eye,
              },
              {
                id: "invisible" as PresencePrivacyMode,
                title: t("专注隐身", "Invisible"),
                desc: t("不上报画布在线心跳，适合深度专注时段", "Pause presence heartbeats during deep focus"),
                icon: EyeOff,
              },
            ] as const
          ).map((opt) => {
            const active = presenceMode === opt.id;
            const Icon = opt.icon;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  onUpdateDeviceSettings({ ...deviceSettings, presencePrivacy: opt.id });
                  onToast(t(`在线状态隐私已设为 ${opt.title}`, `Presence privacy: ${opt.title}`));
                }}
                className={`rounded-card border p-3 text-left transition-colors ${
                  active
                    ? "border-ink bg-sunken"
                    : "border-rule bg-paper hover:border-rule-strong"
                }`}
              >
                <div className="flex items-center gap-1.5 text-body font-medium text-ink">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-ink-2" />
                  <span>{opt.title}</span>
                </div>
                <div className="mt-1 text-caption text-ink-2">{opt.desc}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Password Security */}
      {snapshot && (
        <section className="rounded-card border border-rule bg-surface p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-body font-medium text-ink">
                <ShieldCheck className="h-4 w-4 text-ink-2" />
                {t("修改登录密码", "Change Password")}
              </div>
              <div className="text-caption text-ink-3">
                {t(
                  "修改后其他设备上的登录会话将自动下线",
                  "Other signed-in device sessions will be signed out automatically",
                )}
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
              {showChangePwd ? t("收起", "Hide") : t("修改密码", "Change Password")}
            </button>
          </div>
          {showChangePwd && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (newPwd.trim().length < 6) {
                  onToast(t("新密码长度至少为 6 位", "New password must be at least 6 characters"));
                  return;
                }
                if (newPwd !== confirmNewPwd) {
                  onToast(t("两次输入的新密码不一致", "New passwords do not match"));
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
                        ? t(
                            `密码已修改，已下线其他 ${res.revokedOtherSessions} 个设备会话`,
                            `Password changed; revoked ${res.revokedOtherSessions} other sessions`,
                          )
                        : t("登录密码已修改", "Password updated"),
                    );
                    void loadSessions();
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
                  {t("当前密码", "Current Password")}
                </label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={curPwd}
                  onChange={(e) => setCurPwd(e.target.value)}
                  className={SETTINGS_INPUT_CLS}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-caption font-medium text-ink-2">
                    {t("新密码（至少 6 位）", "New Password (min 6 chars)")}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={newPwd}
                    onChange={(e) => setNewPwd(e.target.value)}
                    className={SETTINGS_INPUT_CLS}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-caption font-medium text-ink-2">
                    {t("确认新密码", "Confirm New Password")}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmNewPwd}
                    onChange={(e) => setConfirmNewPwd(e.target.value)}
                    className={SETTINGS_INPUT_CLS}
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={changingPwd}
                  className="rounded-btn bg-ink px-4 py-1.5 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
                >
                  {changingPwd ? t("正在提交…", "Updating…") : t("确认修改密码", "Update Password")}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* Active Login Sessions */}
      {serverOnline && (
        <section className="space-y-3 rounded-card border border-rule bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t(`已登录设备与会话（${sessions.length}）`, `Active Sessions (${sessions.length})`)}
              </h4>
              <p className="text-caption text-ink-3">
                {t(
                  "查看当前账号在哪些桌面端或浏览器处于登录状态，可随时下线闲置设备",
                  "Inspect devices signed in to your account and revoke unused sessions",
                )}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={loadingSessions}
                onClick={() => void loadSessions()}
                className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
              >
                <RefreshCw className={`h-3 w-3 ${loadingSessions ? "animate-spin" : ""}`} />
                {t("刷新", "Refresh")}
              </button>
              {otherSessionsCount > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    onConfirm({
                      title: t("下线其他全部设备", "Sign out all other devices"),
                      description: t(
                        `将立即撤销除当前设备外的 ${otherSessionsCount} 个登录会话，其他设备需重新登录。`,
                        `This immediately revokes ${otherSessionsCount} other session(s).`,
                      ),
                      confirmLabel: t("全部下线", "Sign Out Others"),
                      danger: true,
                      run: async () => {
                        const res = await rossyApi.revokeOtherSessions();
                        onToast(
                          t(
                            `已下线 ${res.revokedCount} 个其他设备会话`,
                            `Revoked ${res.revokedCount} other session(s)`,
                          ),
                        );
                        await loadSessions();
                      },
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-btn border border-collide/40 bg-surface px-2.5 py-1 text-caption font-medium text-collide hover:bg-collide-soft"
                >
                  <LogOut className="h-3 w-3" />
                  {t("下线其他设备", "Revoke Others")}
                </button>
              )}
            </div>
          </div>

          {sessions.length === 0 ? (
            <div className="rounded-tag border border-dashed border-rule bg-paper px-4 py-3 text-caption text-ink-3">
              {loadingSessions
                ? t("正在读取会话列表…", "Loading active sessions…")
                : t("当前为免登录演示会话或暂无持久化设备记录", "No persisted login sessions found")}
            </div>
          ) : (
            <div className="divide-y divide-rule rounded-tag border border-rule bg-paper text-caption">
              {sessions.map((s) => (
                <div
                  key={s.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Laptop className="h-4 w-4 shrink-0 text-ink-3" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-body font-medium text-ink">
                        <span className="truncate">{s.deviceLabel}</span>
                        {s.isCurrent && (
                          <span className="rounded-tag bg-done-soft px-1.5 py-0.5 text-caption text-done">
                            {t("当前设备", "This device")}
                          </span>
                        )}
                      </div>
                      <div className="text-ink-3">
                        {t(
                          `最近活跃 ${formatRelativeTime(s.lastUsedAt)} · 登录于 ${formatRelativeTime(s.createdAt)}`,
                          `Active ${formatRelativeTime(s.lastUsedAt)} · signed in ${formatRelativeTime(s.createdAt)}`,
                        )}
                      </div>
                    </div>
                  </div>
                  {!s.isCurrent && (
                    <button
                      type="button"
                      disabled={busySessionId === s.id}
                      onClick={async () => {
                        setBusySessionId(s.id);
                        try {
                          await rossyApi.revokeMySession(s.id);
                          onToast(t("已下线该设备会话", "Session revoked"));
                          await loadSessions();
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : String(err));
                        } finally {
                          setBusySessionId(null);
                        }
                      }}
                      className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                    >
                      {t("下线", "Revoke")}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
