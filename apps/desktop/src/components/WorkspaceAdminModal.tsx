import { Check, Copy, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { getServerUrl, isTauriRuntime, nativeBridge, rossyApi } from "../api";
import { updateProfileMemberMetadata } from "../authStorage";
import type {
  AutonomyLevel,
  Member,
  Project,
  ProjectSnapshot,
  SavedAccountProfile,
  WorkspaceInvite,
  WorkspaceRole,
} from "../types";
import { GROUP_COLOR_TOKENS } from "../utils/workflow";
import { Avatar, GroupSwatch } from "./Identity";

type AdminTab = "members" | "invites" | "profile";

export function WorkspaceAdminModal({
  snapshot,
  activeProfile,
  onClose,
  onRefresh,
  onProfileUpdated,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  activeProfile: SavedAccountProfile;
  onClose: () => void;
  onRefresh: () => void;
  onProfileUpdated: () => void;
  onToast: (msg: string) => void;
}) {
  const [tab, setTab] = useState<AdminTab>("members");
  const [invites, setInvites] = useState<WorkspaceInvite[]>([]);
  const [members, setMembers] = useState<Member[]>(snapshot.members);
  const [projects, setProjects] = useState<Project[]>([snapshot.project]);
  const [busy, setBusy] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Invite creation state
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>("member");
  const [inviteMaxUses, setInviteMaxUses] = useState(10);
  const [inviteHours, setInviteHours] = useState(168);

  // My profile form
  const me =
    members.find((m) => m.id === activeProfile.memberId) ??
    snapshot.members.find((m) => m.id === activeProfile.memberId);
  const [myName, setMyName] = useState(me?.displayName ?? activeProfile.displayName);
  const [myGithub, setMyGithub] = useState(me?.githubLogin ?? activeProfile.githubLogin ?? "");
  const [myKeywords, setMyKeywords] = useState(me?.manifest.keywords.join("、") ?? "");
  const [mySummary, setMySummary] = useState(me?.manifest.summary ?? "");
  const [myAutonomy, setMyAutonomy] = useState<AutonomyLevel>(
    me?.defaultAutonomy ?? "L3_AUTONOMOUS",
  );

  const isWsAdmin = me?.workspaceRole === "admin";
  const isProjAdmin =
    isWsAdmin || Boolean(snapshot.project.adminMemberIds?.includes(activeProfile.memberId));

  const loadWorkspace = useCallback(async () => {
    try {
      const data = await rossyApi.getWorkspaceOverview();
      setMembers(data.members);
      setProjects(data.projects);
      setInvites(data.invites);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  }, [onToast]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  async function handleToggleWorkspaceRole(target: Member) {
    setBusy(true);
    try {
      const nextRole: WorkspaceRole = target.workspaceRole === "admin" ? "member" : "admin";
      await rossyApi.updateMemberRole(target.id, nextRole);
      onToast(
        `${target.displayName} 现在是${nextRole === "admin" ? "工作空间管理员" : "成员"}`,
      );
      await loadWorkspace();
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleProjectAdmin(memberId: string) {
    setBusy(true);
    try {
      const currentAdmins = snapshot.project.adminMemberIds ?? [];
      const nextAdmins = currentAdmins.includes(memberId)
        ? currentAdmins.filter((id) => id !== memberId)
        : [...currentAdmins, memberId];
      await rossyApi.updateProjectGovernance(snapshot.project.id, {
        adminMemberIds: nextAdmins,
      });
      onToast("已更新项目管理员");
      onRefresh();
      await loadWorkspace();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateInvite() {
    setBusy(true);
    try {
      const res = await rossyApi.createInvite({
        role: inviteRole,
        projectIds: [snapshot.project.id],
        maxUses: inviteMaxUses,
        expiresInHours: inviteHours,
      });
      onToast(`已生成邀请码 ${res.invite.code}`);
      await loadWorkspace();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeInvite(code: string) {
    setBusy(true);
    try {
      await rossyApi.revokeInvite(code);
      onToast(`已作废邀请码 ${code}`);
      await loadWorkspace();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function handleCopyInvite(code: string, asLink: boolean) {
    const serverUrl = getServerUrl();
    const payload = asLink
      ? `rossy://join?server=${encodeURIComponent(serverUrl)}&code=${encodeURIComponent(code)}`
      : code;
    // F13: clipboard access can be denied (permissions / insecure context).
    navigator.clipboard
      .writeText(payload)
      .then(() => {
        setCopiedCode(`${code}_${asLink ? "link" : "code"}`);
        onToast(
          asLink ? "已复制加入链接。同事把它粘贴到 Rossy 就能加入。" : `已复制邀请码 ${code}`,
        );
        setTimeout(() => setCopiedCode(null), 2000);
      })
      .catch(() => {
        onToast(`没能复制，请手动复制：${payload}`);
      });
  }

  async function handleDetectLocalGitHub() {
    setBusy(true);
    try {
      const gh = await nativeBridge.detectGitHubCli();
      if (!gh) {
        onToast("浏览器里读不到本机 gh CLI，请直接填写 GitHub 用户名");
        return;
      }
      if (!gh.installed || !gh.authenticated || !gh.account) {
        onToast(gh.note || "本机 gh CLI 还没登录。先在终端运行 gh auth login。");
        return;
      }
      setMyGithub(gh.account);
      onToast(`读到本机 GitHub 账号 @${gh.account}，点「保存」后生效`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveMyProfile() {
    setBusy(true);
    try {
      const res = await rossyApi.updateMyProfile({
        displayName: myName.trim(),
        githubLogin: myGithub.trim() ? myGithub.trim().replace(/^@/, "") : null,
        defaultAutonomy: myAutonomy,
        manifest: {
          keywords: myKeywords
            .split(/[,，、\s]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          summary: mySummary.trim(),
        },
      });
      updateProfileMemberMetadata(activeProfile.id, {
        displayName: res.member.displayName,
        workspaceRole: res.member.workspaceRole ?? "member",
        githubLogin: res.member.githubLogin,
      });
      onProfileUpdated();
      onRefresh();
      await loadWorkspace();
      onToast("已保存");
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleArchiveGroup(groupId: string, archived: boolean) {
    setBusy(true);
    try {
      await rossyApi.archiveGroup(groupId, !archived);
      onToast(archived ? "已恢复小组" : "已归档小组，节点不受影响");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const activeInviteCount = invites.filter((i) => !i.revokedAt).length;
  const tabs: Array<{ id: AdminTab; label: string }> = [
    { id: "members", label: `成员和小组（${members.length}）` },
    {
      id: "invites",
      label: isWsAdmin && activeInviteCount > 0 ? `邀请（${activeInviteCount}）` : "邀请",
    },
    { id: "profile", label: "我的资料" },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4">
      <div className="flex max-h-[86vh] w-full max-w-[780px] flex-col overflow-hidden rounded-modal border border-rule bg-paper shadow-modal">
        {/* Header */}
        <div className="border-b border-rule px-6 pt-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-title font-semibold text-ink">
                {snapshot.workspace?.name ?? "工作空间"}
              </h3>
              <p className="mt-0.5 text-caption text-ink-2">
                只有管理员和成员两种角色。成员可以自己建小组。
              </p>
            </div>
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
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`-mb-px border-b-2 pb-2.5 ${
                  tab === t.id
                    ? "border-ink font-medium text-ink"
                    : "border-transparent text-ink-2 hover:text-ink"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 text-body">
          {tab === "members" && (
            <div className="space-y-8">
              <section>
                <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
                  <h4 className="text-section font-semibold text-ink">成员</h4>
                  <span className="text-caption text-ink-3">
                    当前项目：{snapshot.project.name}。空间管理员可以管理所有项目。
                  </span>
                </div>
                <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                  {members.map((m) => {
                    const isMemberWsAdmin = m.workspaceRole === "admin";
                    const isMemberProjAdmin = Boolean(
                      snapshot.project.adminMemberIds?.includes(m.id),
                    );
                    const memberGroups = snapshot.groups.filter(
                      (g) => !g.archivedAt && g.memberIds.includes(m.id),
                    );
                    const isSelf = m.id === activeProfile.memberId;
                    return (
                      <div
                        key={m.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <Avatar memberId={m.id} name={m.displayName} isMe={isSelf} />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                              <span className="font-medium text-ink">{m.displayName}</span>
                              {isSelf && <span className="text-caption text-ink-3">你</span>}
                              <span className="text-caption text-ink-2">
                                {isMemberWsAdmin ? "空间管理员" : "成员"}
                              </span>
                              {isMemberProjAdmin && (
                                <span className="text-caption text-ink-2">项目管理员</span>
                              )}
                              {m.githubLogin && (
                                <span className="font-mono text-caption text-ink-3">@{m.githubLogin}</span>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-ink-3">
                              <span>{m.email ?? m.id}</span>
                              {memberGroups.map((g) => (
                                <span key={g.id} className="inline-flex items-center gap-1">
                                  <GroupSwatch
                                    color={(GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta).spine}
                                  />
                                  {g.name}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isProjAdmin && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleProjectAdmin(m.id)}
                              className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                            >
                              {isMemberProjAdmin ? "取消项目管理员" : "设为项目管理员"}
                            </button>
                          )}
                          {isWsAdmin && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleWorkspaceRole(m)}
                              className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                            >
                              {isMemberWsAdmin ? "降为成员" : "设为空间管理员"}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="border-t border-rule pt-6">
                <h4 className="mb-2.5 text-section font-semibold text-ink">
                  小组（{snapshot.groups.length}）
                </h4>
                {snapshot.groups.length === 0 ? (
                  <p className="text-body text-ink-2">
                    这个项目还没有小组。任何成员都可以在左侧栏建一个。
                  </p>
                ) : (
                  <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                    {snapshot.groups.map((g) => {
                      const palette = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                      const archived = Boolean(g.archivedAt);
                      return (
                        <div
                          key={g.id}
                          className={`flex items-center justify-between gap-3 px-4 py-2.5 ${
                            archived ? "text-ink-3" : ""
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <GroupSwatch color={palette.spine} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-3">
                                <span className={`font-medium ${archived ? "text-ink-3" : "text-ink"}`}>
                                  {g.name}
                                </span>
                                <span className="text-caption text-ink-3">{g.memberIds.length} 人</span>
                                {archived && <span className="text-caption text-ink-3">已归档</span>}
                              </div>
                              {g.description && (
                                <div className="truncate text-caption text-ink-2">{g.description}</div>
                              )}
                            </div>
                          </div>
                          {isProjAdmin && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleArchiveGroup(g.id, archived)}
                              className="shrink-0 rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                            >
                              {archived ? "恢复" : "归档"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === "invites" && (
            <div className="space-y-6">
              {!isWsAdmin ? (
                <p className="py-6 text-center text-body text-ink-2">
                  只有空间管理员能生成邀请码。请找空间管理员要加入链接。
                </p>
              ) : (
                <>
                  <section>
                    <h4 className="mb-3 text-section font-semibold text-ink">新邀请</h4>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-caption text-ink-2">加入后的角色</label>
                        <select
                          value={inviteRole}
                          onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                          className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                        >
                          <option value="member">成员</option>
                          <option value="admin">空间管理员</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-caption text-ink-2">最多几人使用</label>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          value={inviteMaxUses}
                          onChange={(e) => setInviteMaxUses(Number(e.target.value) || 1)}
                          className="w-full tabular-nums rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-caption text-ink-2">有效期</label>
                        <select
                          value={inviteHours}
                          onChange={(e) => setInviteHours(Number(e.target.value))}
                          className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                        >
                          <option value={24}>24 小时</option>
                          <option value={168}>7 天（推荐）</option>
                          <option value={720}>30 天</option>
                        </select>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-3">
                      <span className="text-caption text-ink-3">
                        同事在桌面端或浏览器粘贴链接就能注册并加入。工作空间里共有 {projects.length} 个项目。
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCreateInvite()}
                        className="shrink-0 rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                      >
                        生成邀请码
                      </button>
                    </div>
                  </section>

                  {invites.length > 0 && (
                    <section className="border-t border-rule pt-6">
                      <h4 className="mb-2.5 text-section font-semibold text-ink">已生成的邀请</h4>
                      <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
                        {invites.map((inv) => {
                          const expired = Date.parse(inv.expiresAt) <= Date.now();
                          const inactive =
                            Boolean(inv.revokedAt) || expired || inv.usedCount >= inv.maxUses;
                          return (
                            <div
                              key={inv.code}
                              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                            >
                              <div>
                                <div className="flex items-center gap-3">
                                  <span
                                    className={`font-mono font-medium ${
                                      inactive ? "text-ink-3 line-through" : "text-ink"
                                    }`}
                                  >
                                    {inv.code}
                                  </span>
                                  <span className="text-caption text-ink-2">
                                    {inv.role === "admin" ? "空间管理员" : "成员"}
                                  </span>
                                  <span className="text-caption text-ink-3">
                                    已用 <span className="tabular-nums">{inv.usedCount}/{inv.maxUses}</span>
                                  </span>
                                  {inv.revokedAt ? (
                                    <span className="text-caption text-ink-3">已作废</span>
                                  ) : expired ? (
                                    <span className="text-caption text-ink-3">已过期</span>
                                  ) : inv.usedCount >= inv.maxUses ? (
                                    <span className="text-caption text-ink-3">已用完</span>
                                  ) : null}
                                </div>
                                <div className="mt-0.5 text-caption text-ink-3">
                                  {new Date(inv.expiresAt).toLocaleString()} 前有效
                                </div>
                              </div>

                              {!inactive && (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleCopyInvite(inv.code, true)}
                                    className="inline-flex items-center gap-1 rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-caption font-medium text-ink hover:bg-sunken"
                                  >
                                    {copiedCode === `${inv.code}_link` ? (
                                      <Check className="h-3.5 w-3.5 text-done" />
                                    ) : (
                                      <Copy className="h-3.5 w-3.5" />
                                    )}
                                    复制加入链接
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyInvite(inv.code, false)}
                                    className="inline-flex items-center gap-1 rounded-btn px-2 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
                                  >
                                    {copiedCode === `${inv.code}_code` ? (
                                      <Check className="h-3.5 w-3.5 text-done" />
                                    ) : (
                                      <Copy className="h-3.5 w-3.5" />
                                    )}
                                    只复制邀请码
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => void handleRevokeInvite(inv.code)}
                                    className="rounded-btn px-2 py-0.5 text-caption font-medium text-collide hover:bg-collide-soft disabled:opacity-50"
                                  >
                                    作废
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "profile" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-caption font-medium text-ink-2">名字</label>
                  <input
                    value={myName}
                    onChange={(e) => setMyName(e.target.value)}
                    className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-caption font-medium text-ink-2">
                    你的 Agent 默认能自己做多少
                  </label>
                  <select
                    value={myAutonomy}
                    onChange={(e) => setMyAutonomy(e.target.value as AutonomyLevel)}
                    className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                  >
                    <option value="L3_AUTONOMOUS">L3 直接推进（非研发事项默认）</option>
                    <option value="L2_SEMI_AUTO">L2 研发完成后先等你确认</option>
                    <option value="L1_STRICT_DRAFT">L1 所有对外发言都先等你确认</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between gap-3">
                  <label className="text-caption font-medium text-ink-2">
                    GitHub 用户名（可选，用来把 PR 和 Review 对应到你）
                  </label>
                  {isTauriRuntime() && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDetectLocalGitHub()}
                      className="rounded-btn px-2 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                    >
                      从本机 gh 读取
                    </button>
                  )}
                </div>
                <input
                  value={myGithub}
                  onChange={(e) => setMyGithub(e.target.value)}
                  placeholder="例如 willer-dev，不写代码可以留空"
                  className="w-full font-mono placeholder:font-sans rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>

              <div>
                <label className="mb-1 block text-caption font-medium text-ink-2">
                  你负责的方向，用逗号分隔。Agent 据此判断消息该不该给你，拖拽分配时也会参考。
                </label>
                <input
                  value={myKeywords}
                  onChange={(e) => setMyKeywords(e.target.value)}
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>

              <div>
                <label className="mb-1 block text-caption font-medium text-ink-2">一句话介绍你的职责</label>
                <textarea
                  rows={2}
                  value={mySummary}
                  onChange={(e) => setMySummary(e.target.value)}
                  className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveMyProfile()}
                  className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                >
                  {busy ? "正在保存…" : "保存"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
