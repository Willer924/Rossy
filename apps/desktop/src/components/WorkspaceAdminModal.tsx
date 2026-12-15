import {
  Archive,
  Check,
  Copy,
  GitBranch,
  KeyRound,
  RotateCcw,
  Shield,
  Ticket,
  User,
  Users,
  X,
} from "lucide-react";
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
        `已将 ${target.displayName} 调整为${nextRole === "admin" ? "工作空间管理员" : "正式成员"}`,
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
      onToast("已更新当前项目的管理员配置");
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
    void navigator.clipboard.writeText(payload);
    setCopiedCode(`${code}_${asLink ? "link" : "code"}`);
    onToast(asLink ? "已复制一键加入链接（同事粘贴到 Rossy 即可入驻）" : `已复制邀请码 ${code}`);
    setTimeout(() => setCopiedCode(null), 2000);
  }

  async function handleDetectLocalGitHub() {
    setBusy(true);
    try {
      const gh = await nativeBridge.detectGitHubCli();
      if (!gh) {
        onToast("浏览器 Web 端不支持读取本机 gh CLI，请直接手填 GitHub 用户名");
        return;
      }
      if (!gh.installed || !gh.authenticated || !gh.account) {
        onToast(gh.note || "本机 gh CLI 尚未登录");
        return;
      }
      setMyGithub(gh.account);
      onToast(`已读取本机 GitHub 账号 @${gh.account}，点击保存即可绑定`);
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
      onToast("个人资料与 GitHub 绑定已更新");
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
      onToast(archived ? "已恢复该协作小组" : "已归档该协作小组（历史节点保留不受影响）");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#1B1A18]/40 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[86vh] w-full max-w-[780px] flex-col overflow-hidden rounded-2xl border border-[#E5DFD3] bg-[#FAF9F5] shadow-[0_24px_64px_rgba(27,26,24,0.18)]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E5DFD3] bg-[#F3F0E8] px-6 py-4">
          <div>
            <h3 className="font-editorial text-[19px] font-semibold text-[#1B1A18]">
              {snapshot.workspace?.name ?? "工作空间"} · 成员、邀请与治理
            </h3>
            <p className="mt-0.5 text-[11.5px] text-[#625E55]">
              两层结构（工作空间 → 项目）· 仅 admin / member 两角色 · 成员平等自建协作小组
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[#E5DFD3] bg-white p-1.5 text-[#625E55] hover:text-[#1B1A18]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="flex items-center gap-1.5 border-b border-[#E5DFD3] bg-[#F6F4EE] px-6 py-2.5 text-xs font-medium">
          <button
            type="button"
            onClick={() => setTab("members")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
              tab === "members"
                ? "border border-[#E5DFD3] bg-white text-[#1B1A18] shadow-xs"
                : "text-[#625E55] hover:bg-[#EAE5DA]"
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            成员与小组统管 ({members.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("invites")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
              tab === "invites"
                ? "border border-[#E5DFD3] bg-white text-[#1B1A18] shadow-xs"
                : "text-[#625E55] hover:bg-[#EAE5DA]"
            }`}
          >
            <Ticket className="h-3.5 w-3.5" />
            邀请新成员
            {isWsAdmin && invites.filter((i) => !i.revokedAt).length > 0 && (
              <span className="font-tech rounded-full bg-[#F9EAE3] px-1.5 py-0.2 text-[10px] text-[#C96442]">
                {invites.filter((i) => !i.revokedAt).length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab("profile")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
              tab === "profile"
                ? "border border-[#E5DFD3] bg-white text-[#1B1A18] shadow-xs"
                : "text-[#625E55] hover:bg-[#EAE5DA]"
            }`}
          >
            <User className="h-3.5 w-3.5" />
            我的资料与 GitHub 绑定
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {tab === "members" && (
            <div className="space-y-6">
              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#1B1A18]">
                    工作空间成员与多管理员配置（当前项目：{snapshot.project.name}）
                  </span>
                  <span className="text-[11px] text-[#938E82]">
                    空间管理员天然拥有所有项目的兜底管理权
                  </span>
                </div>
                <div className="space-y-2">
                  {members.map((m) => {
                    const isMemberWsAdmin = m.workspaceRole === "admin";
                    const isMemberProjAdmin = Boolean(
                      snapshot.project.adminMemberIds?.includes(m.id),
                    );
                    const memberGroups = snapshot.groups.filter(
                      (g) => !g.archivedAt && g.memberIds.includes(m.id),
                    );
                    return (
                      <div
                        key={m.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E5DFD3] bg-white px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-[#1B1A18]">
                              {m.displayName}
                            </span>
                            {m.id === activeProfile.memberId && (
                              <span className="rounded-full bg-[#F9EAE3] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#C96442]">
                                当前本人
                              </span>
                            )}
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                isMemberWsAdmin
                                  ? "bg-[#E9F3EE] text-[#2D6A4F]"
                                  : "bg-[#F3F0E8] text-[#625E55]"
                              }`}
                            >
                              {isMemberWsAdmin ? "空间管理员" : "成员"}
                            </span>
                            {isMemberProjAdmin && (
                              <span className="rounded-full bg-[#FBF1DF] px-2 py-0.5 text-[10px] font-medium text-[#A86411]">
                                项目管理员
                              </span>
                            )}
                            {m.githubLogin && (
                              <span className="font-tech inline-flex items-center gap-1 rounded-full bg-[#F2EFE7] px-2 py-0.5 text-[10px] text-[#625E55]">
                                <GitBranch className="h-2.5 w-2.5" />@{m.githubLogin}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#938E82]">
                            <span className="font-tech">{m.email ?? m.id}</span>
                            {memberGroups.length > 0 && (
                              <span>
                                · 参与小组：{memberGroups.map((g) => `#${g.name}`).join("、")}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isProjAdmin && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleProjectAdmin(m.id)}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                                isMemberProjAdmin
                                  ? "border-[#E8CCA0] bg-[#FBF1DF] text-[#844E0D] hover:bg-[#F5E4C3]"
                                  : "border-[#E5DFD3] bg-[#FAF9F5] text-[#625E55] hover:bg-[#F3F0E8]"
                              }`}
                            >
                              {isMemberProjAdmin ? "取消项目管理员" : "设为项目管理员"}
                            </button>
                          )}
                          {isWsAdmin && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleWorkspaceRole(m)}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1 text-[11px] font-medium text-[#625E55] hover:border-[#C96442] hover:text-[#1B1A18]"
                            >
                              <Shield className="h-3 w-3" />
                              {isMemberWsAdmin ? "降为成员" : "升为空间管理员"}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Admin Oversight of All Project Peer Groups */}
              <div>
                <div className="mb-2.5 flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#1B1A18]">
                    本项目协作小组总览（{snapshot.groups.length} 个 · 成员平等自建，管理员统一治理）
                  </span>
                </div>
                {snapshot.groups.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[#DDD6C8] bg-white p-4 text-center text-xs text-[#938E82]">
                    当前项目暂无协作小组，任何成员均可在主视图左侧随时发起。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {snapshot.groups.map((g) => {
                      const palette = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                      const archived = Boolean(g.archivedAt);
                      return (
                        <div
                          key={g.id}
                          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 ${
                            archived
                              ? "border-[#E5DFD3] bg-[#F3F0E8]/60 opacity-75"
                              : "border-[#E5DFD3] bg-white"
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className="h-3 w-3 shrink-0 rounded-full"
                              style={{ backgroundColor: palette.spine }}
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 text-xs font-semibold text-[#1B1A18]">
                                <span>#{g.name}</span>
                                <span className="font-tech text-[10px] font-normal text-[#938E82]">
                                  {g.memberIds.length} 人平等协作
                                </span>
                                {archived && (
                                  <span className="rounded-full bg-[#EAE5DA] px-1.5 py-0.5 text-[9.5px] text-[#625E55]">
                                    已归档
                                  </span>
                                )}
                              </div>
                              {g.description && (
                                <div className="truncate text-[11px] text-[#625E55]">
                                  {g.description}
                                </div>
                              )}
                            </div>
                          </div>
                          {isProjAdmin && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleToggleArchiveGroup(g.id, archived)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1 text-[11px] font-medium text-[#625E55] hover:bg-white hover:text-[#1B1A18]"
                            >
                              {archived ? (
                                <>
                                  <RotateCcw className="h-3 w-3" /> 恢复
                                </>
                              ) : (
                                <>
                                  <Archive className="h-3 w-3" /> 归档
                                </>
                              )}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "invites" && (
            <div className="space-y-5">
              {!isWsAdmin ? (
                <div className="rounded-xl border border-[#E5DFD3] bg-white p-6 text-center text-xs text-[#625E55]">
                  仅工作空间管理员可生成或作废成员邀请码。请联系空间管理员获取加入链接。
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-[#E5DFD3] bg-white p-4">
                    <div className="mb-3 text-xs font-semibold text-[#1B1A18]">
                      生成新的团队邀请码 / 一键加入链接
                    </div>
                    <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] text-[#625E55]">加入角色</label>
                        <select
                          value={inviteRole}
                          onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                          className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1.5 text-xs outline-none focus:border-[#C96442]"
                        >
                          <option value="member">正式成员 (member)</option>
                          <option value="admin">工作空间管理员 (admin)</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-[#625E55]">最多使用人数</label>
                        <input
                          type="number"
                          min={1}
                          max={200}
                          value={inviteMaxUses}
                          onChange={(e) => setInviteMaxUses(Number(e.target.value) || 1)}
                          className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1.5 text-xs outline-none focus:border-[#C96442]"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-[#625E55]">有效期</label>
                        <select
                          value={inviteHours}
                          onChange={(e) => setInviteHours(Number(e.target.value))}
                          className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1.5 text-xs outline-none focus:border-[#C96442]"
                        >
                          <option value={24}>24 小时</option>
                          <option value={168}>7 天（推荐）</option>
                          <option value={720}>30 天</option>
                        </select>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center justify-between">
                      <span className="text-[11px] text-[#938E82]">
                        同事打开桌面端或浏览器 Web 端粘贴链接即可直接注册并进入（共 {projects.length} 个可见项目）
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCreateInvite()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#C96442] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#B55535] disabled:opacity-50"
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        生成邀请码
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    {invites.map((inv) => {
                      const expired = Date.parse(inv.expiresAt) <= Date.now();
                      const inactive = Boolean(inv.revokedAt) || expired || inv.usedCount >= inv.maxUses;
                      return (
                        <div
                          key={inv.code}
                          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${
                            inactive
                              ? "border-[#E5DFD3] bg-[#F3F0E8]/60 opacity-70"
                              : "border-[#E5DFD3] bg-white"
                          }`}
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-tech text-xs font-semibold text-[#1B1A18]">
                                {inv.code}
                              </span>
                              <span className="rounded-full bg-[#F3F0E8] px-2 py-0.5 text-[10px] text-[#625E55]">
                                {inv.role === "admin" ? "管理员" : "成员"}
                              </span>
                              <span className="font-tech text-[10.5px] text-[#938E82]">
                                已用 {inv.usedCount}/{inv.maxUses}
                              </span>
                              {inv.revokedAt && (
                                <span className="rounded-full bg-[#FCECEC] px-2 py-0.5 text-[10px] text-[#B83B3B]">
                                  已作废
                                </span>
                              )}
                            </div>
                            <div className="mt-1 text-[10.5px] text-[#938E82]">
                              有效期至 {new Date(inv.expiresAt).toLocaleString()}
                            </div>
                          </div>

                          {!inactive && (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleCopyInvite(inv.code, false)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1 text-[11px] font-medium text-[#625E55] hover:bg-white hover:text-[#1B1A18]"
                              >
                                {copiedCode === `${inv.code}_code` ? (
                                  <Check className="h-3 w-3 text-[#2D6A4F]" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                                复制邀请码
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCopyInvite(inv.code, true)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#ECD0C3] bg-[#F9EAE3] px-2.5 py-1 text-[11px] font-medium text-[#9C4629] hover:bg-[#F4DCD0]"
                              >
                                {copiedCode === `${inv.code}_link` ? (
                                  <Check className="h-3 w-3" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                                复制加入链接
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleRevokeInvite(inv.code)}
                                className="rounded-lg border border-[#EABABA] bg-white px-2.5 py-1 text-[11px] font-medium text-[#B83B3B] hover:bg-[#FCECEC]"
                              >
                                作废
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {tab === "profile" && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium text-[#625E55]">显示昵称</label>
                  <input
                    value={myName}
                    onChange={(e) => setMyName(e.target.value)}
                    className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs outline-none focus:border-[#C96442]"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium text-[#625E55]">
                    默认 Agent 自主档位
                  </label>
                  <select
                    value={myAutonomy}
                    onChange={(e) => setMyAutonomy(e.target.value as AutonomyLevel)}
                    className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs outline-none focus:border-[#C96442]"
                  >
                    <option value="L3_AUTONOMOUS">L3 高自主（非研发默认直接推进）</option>
                    <option value="L2_SEMI_AUTO">L2 半自动（研发完工先经本人确认）</option>
                    <option value="L1_STRICT_DRAFT">L1 严格草稿（所有外发先确认）</option>
                  </select>
                </div>
              </div>

              <div className="rounded-xl border border-[#E5DFD3] bg-white p-4">
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="inline-flex items-center gap-1.5 font-semibold text-[#1B1A18]">
                    <GitBranch className="h-3.5 w-3.5 text-[#C96442]" />
                    GitHub 账号绑定（可选 · 研发成员精确映射 PR 与 Review）
                  </label>
                  {isTauriRuntime() && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDetectLocalGitHub()}
                      className="rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1 text-[11px] font-medium text-[#1B1A18] hover:border-[#C96442]"
                    >
                      一键读取本机 gh 账号
                    </button>
                  )}
                </div>
                <input
                  value={myGithub}
                  onChange={(e) => setMyGithub(e.target.value)}
                  placeholder="例如：willer-dev（非研发成员可留空）"
                  className="font-tech w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs outline-none focus:border-[#C96442] focus:bg-white"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-[#625E55]">
                  我的职责关键词（逗号分隔 · 供全队私人 Agent 静默初筛与拖拽推荐）
                </label>
                <input
                  value={myKeywords}
                  onChange={(e) => setMyKeywords(e.target.value)}
                  className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs outline-none focus:border-[#C96442]"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-[#625E55]">职责一句话简介</label>
                <textarea
                  rows={2}
                  value={mySummary}
                  onChange={(e) => setMySummary(e.target.value)}
                  className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs outline-none focus:border-[#C96442]"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveMyProfile()}
                  className="rounded-xl bg-[#C96442] px-4 py-2 text-xs font-semibold text-white hover:bg-[#B55535] disabled:opacity-50"
                >
                  {busy ? "保存中…" : "保存个人资料"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
