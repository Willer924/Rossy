import { Bot, Check, Copy, Lock } from "lucide-react";
import { useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { WorkspaceRole } from "../../types";
import { copyTextToClipboard } from "../../utils/clipboard";
import { IdentityDot } from "../Identity";
import type { SettingsSharedContext } from "./types";

export function MembersInvitesSection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const {
    snapshot,
    allProjects,
    activeProfile,
    isWorkspaceAdmin,
    wsOverview,
    onReloadWorkspace,
    onRefresh,
    onToast,
    onConfirm,
  } = ctx;

  const [inviteRole, setInviteRole] = useState<WorkspaceRole>("member");
  const [inviteMaxUses, setInviteMaxUses] = useState(5);
  const [inviteHours, setInviteHours] = useState(72);
  const [inviteProjectIds, setInviteProjectIds] = useState<string[]>([]);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const members = wsOverview?.members ?? snapshot?.members ?? [];
  const agents = snapshot?.agents ?? [];
  const activeProjects = allProjects.filter((p) => !p.archivedAt);

  return (
    <div className="space-y-6">
      {!isWorkspaceAdmin && (
        <div className="flex items-center gap-2 rounded-tag border border-rule bg-surface px-3.5 py-2 text-caption text-ink-2">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          {t("以下管理操作仅工作空间管理员可修改，当前为只读视图。", "Workspace admin required for changes; read-only view.")}
        </div>
      )}

      {/* Members list with bound Agent overview */}
      <section className="space-y-2.5">
        <h4 className="text-section font-semibold text-ink">
          {t(`成员列表（${members.length}）`, `Members (${members.length})`)}
        </h4>
        <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
          {members.map((m) => {
            const isAdm = m.workspaceRole === "admin";
            const boundAgents = agents.filter((a) => a.ownerMemberId === m.id && !a.revokedAt);
            const liveAgents = boundAgents.filter((a) => Boolean(a.lastHeartbeatAt));
            return (
              <div
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-body"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <IdentityDot memberId={m.id} />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium text-ink">{m.displayName}</span>
                      <span className="inline-flex items-center gap-1 rounded-tag bg-paper px-1.5 py-0.5 text-caption text-ink-2">
                        <Bot className="h-3 w-3 text-ink-3" />
                        {boundAgents.length > 0
                          ? t(
                              `${boundAgents.length} 个 Agent（${liveAgents.length} 在线）`,
                              `${boundAgents.length} agent(s) (${liveAgents.length} live)`,
                            )
                          : t("未绑 Agent", "No Agent")}
                      </span>
                    </div>
                    <div className="truncate text-caption text-ink-3">
                      {m.email || m.id}
                      {m.manifest.summary ? ` · ${m.manifest.summary}` : ""}
                    </div>
                  </div>
                </div>
                <select
                  disabled={!isWorkspaceAdmin}
                  value={isAdm ? "admin" : "member"}
                  onChange={(e) => {
                    const nextRole = e.target.value as WorkspaceRole;
                    onConfirm({
                      title: `修改 ${m.displayName} 的角色`,
                      description: `将把 ${m.displayName} 调整为${
                        nextRole === "admin" ? "工作空间管理员" : "普通成员"
                      }。`,
                      confirmLabel: "确认修改",
                      run: async () => {
                        await rossyApi.updateMemberRole(m.id, nextRole);
                        onToast("成员角色已更新");
                        await onReloadWorkspace();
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

      {/* Invites with optional initial project scope */}
      <section className="space-y-3">
        <h4 className="text-section font-semibold text-ink">{t("邀请链接与邀请码", "Invite Links & Codes")}</h4>
        {isWorkspaceAdmin && (
          <div className="space-y-3 rounded-card border border-rule bg-surface p-4 text-caption">
            <div className="flex flex-wrap items-end gap-2.5">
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
                      ...(inviteProjectIds.length > 0 ? { projectIds: inviteProjectIds } : {}),
                      maxUses: inviteMaxUses,
                      expiresInHours: inviteHours,
                    });
                    onToast("已生成新邀请码");
                    await onReloadWorkspace();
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

            {activeProjects.length > 1 && (
              <div className="space-y-1.5 border-t border-rule pt-2.5">
                <div className="text-ink-2">
                  {t(
                    "限定默认加入的初始项目（留空表示加入全部公开项目）：",
                    "Optional initial projects (blank = all projects):",
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {activeProjects.map((proj) => {
                    const selected = inviteProjectIds.includes(proj.id);
                    return (
                      <button
                        key={proj.id}
                        type="button"
                        onClick={() =>
                          setInviteProjectIds((prev) =>
                            prev.includes(proj.id)
                              ? prev.filter((id) => id !== proj.id)
                              : [...prev, proj.id],
                          )
                        }
                        className={`rounded-tag border px-2 py-0.5 transition-colors ${
                          selected
                            ? "border-ink bg-paper font-medium text-ink"
                            : "border-rule bg-surface text-ink-3 hover:text-ink"
                        }`}
                      >
                        {proj.name}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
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
                className={`flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 ${
                  inactive ? "text-ink-3" : ""
                }`}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 font-mono text-body text-ink">
                    <span className={inactive ? "text-ink-3 line-through" : ""}>{inv.code}</span>
                    <span className="font-sans text-caption text-ink-3">
                      {inv.role === "admin" ? "管理员" : "成员"} · 已用 {inv.usedCount}/{inv.maxUses}
                      {inv.projectIds.length > 0 ? ` · 限定 ${inv.projectIds.length} 个项目` : ""}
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
                        onConfirm({
                          title: "作废邀请码",
                          description: `作废后邀请码 ${inv.code} 将立即失效，无法再用于加入工作空间。`,
                          confirmLabel: "作废",
                          danger: true,
                          run: async () => {
                            await rossyApi.revokeInvite(inv.code);
                            onToast("邀请码已作废");
                            await onReloadWorkspace();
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
  );
}
