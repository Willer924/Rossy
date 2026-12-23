import { EyeOff, Lock, Plus, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import { GROUP_COLOR_TOKENS } from "../../tokens";
import type { GroupColor, NodeGroupVisibility, ProjectGroup } from "../../types";
import { GroupSwatch, IdentityDot } from "../Identity";
import { resolveProjectCollabPolicy, SETTINGS_INPUT_CLS, type SettingsSharedContext } from "./types";

const GROUP_COLORS: Array<{ id: GroupColor; label: string }> = [
  { id: "terracotta", label: "陶土" },
  { id: "sage", label: "鼠尾草" },
  { id: "ochre", label: "赭石" },
  { id: "slate", label: "石板蓝" },
  { id: "plum", label: "梅紫" },
  { id: "stone", label: "暖灰" },
];

export function GroupsVisibilitySection({ ctx }: { ctx: SettingsSharedContext }) {
  const { t } = useI18n();
  const { snapshot, currentMemberId, isProjectAdmin, onRefresh, onToast, onConfirm } = ctx;

  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [grpName, setGrpName] = useState("");
  const [grpDesc, setGrpDesc] = useState("");
  const [grpColor, setGrpColor] = useState<GroupColor>("terracotta");
  const [grpMemberIds, setGrpMemberIds] = useState<string[]>([]);
  const [savingGroup, setSavingGroup] = useState(false);

  const policy = resolveProjectCollabPolicy(snapshot?.project.collabPolicy);
  const [defaultVis, setDefaultVis] = useState<NodeGroupVisibility>(policy.defaultNodeVisibility);
  const [savingVis, setSavingVis] = useState(false);

  useEffect(() => {
    setDefaultVis(resolveProjectCollabPolicy(snapshot?.project.collabPolicy).defaultNodeVisibility);
  }, [snapshot?.project.id, snapshot?.project.collabPolicy]);

  if (!snapshot) {
    return (
      <div className="rounded-card border border-rule bg-surface p-5 text-body text-ink-2">
        {t("请先连接服务器并选择一个项目。", "Select an active project first.")}
      </div>
    );
  }

  function startEditGroup(g: ProjectGroup) {
    setEditingGroupId(g.id);
    setGrpName(g.name);
    setGrpDesc(g.description);
    setGrpColor(g.color);
    setGrpMemberIds(g.memberIds);
  }

  function startNewGroup() {
    setEditingGroupId("__new__");
    setGrpName("");
    setGrpDesc("");
    setGrpColor("terracotta");
    setGrpMemberIds([currentMemberId]);
  }

  async function handleSaveGroup() {
    if (!snapshot || !grpName.trim()) {
      onToast(t("小组名称不能为空", "Group name cannot be empty"));
      return;
    }
    setSavingGroup(true);
    try {
      if (editingGroupId === "__new__") {
        await rossyApi.createGroup(snapshot.project.id, {
          name: grpName.trim(),
          description: grpDesc.trim(),
          color: grpColor,
          memberIds: grpMemberIds,
        });
        onToast(`已新建小组 ${grpName.trim()}`);
      } else if (editingGroupId) {
        await rossyApi.updateGroup(editingGroupId, {
          name: grpName.trim(),
          description: grpDesc.trim(),
          color: grpColor,
          memberIds: grpMemberIds,
        });
        onToast(`已更新小组 ${grpName.trim()}`);
      }
      setEditingGroupId(null);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingGroup(false);
    }
  }

  async function handleChangeDefaultVisibility(next: NodeGroupVisibility) {
    if (!snapshot || !isProjectAdmin) return;
    setDefaultVis(next);
    setSavingVis(true);
    try {
      await rossyApi.updateProjectSettings(snapshot.project.id, {
        collabPolicy: { defaultNodeVisibility: next },
      });
      onToast(
        next === "group_only"
          ? t("新节点默认可见性已设为 仅小组可见", "Default node visibility: group_only")
          : t("新节点默认可见性已设为 全项目可见", "Default node visibility: project"),
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingVis(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Default Visibility & Redacted Hop Preview */}
      <section className="space-y-3 rounded-card border border-rule bg-surface p-5 text-caption">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-done" />
            <div>
              <h4 className="text-section font-semibold text-ink">
                {t("默认可见性与跨小组隐私隔离", "Default Visibility & Privacy Isolation")}
              </h4>
              <p className="text-ink-3">
                {t(
                  "group_only 节点绝不推到公共群机器人，跨组链路协调时自动以脱敏节点占位",
                  "group_only nodes never leak to public bots and appear as redacted hops across squads",
                )}
              </p>
            </div>
          </div>
          {!isProjectAdmin && (
            <span className="inline-flex items-center gap-1 text-ink-3">
              <Lock className="h-3.5 w-3.5" />
              {t("仅管理员可改", "Admin only")}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {(
            [
              {
                id: "project" as NodeGroupVisibility,
                title: t("全项目成员可见（默认）", "Project-Wide (Default)"),
                desc: t("所有项目成员与本项目的 Agent 可看到上下文与依赖", "Visible to all members of this project"),
              },
              {
                id: "group_only" as NodeGroupVisibility,
                title: t("仅所属小组可见 (group_only)", "Group Only (group_only)"),
                desc: t("仅同小组成员与管理员可见详情，其他成员与外部模型自动脱敏", "Details restricted to group peers & admins"),
              },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              disabled={!isProjectAdmin || savingVis}
              aria-pressed={defaultVis === opt.id}
              onClick={() => void handleChangeDefaultVisibility(opt.id)}
              className={`rounded-card border p-3 text-left transition-colors disabled:opacity-60 ${
                defaultVis === opt.id
                  ? "border-ink bg-sunken"
                  : "border-rule bg-paper hover:border-rule-strong"
              }`}
            >
              <div className="text-body font-medium text-ink">{opt.title}</div>
              <div className="mt-0.5 text-ink-2">{opt.desc}</div>
            </button>
          ))}
        </div>

        <div className="flex items-start gap-2 rounded-tag border border-rule bg-paper px-3 py-2.5 text-ink-2">
          <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-3" />
          <div className="space-y-0.5">
            <div className="font-medium text-ink">
              {t("跨组 Redacted Hop 脱敏示例（自动生效、不可绕过）", "Redacted Hop Example (Always Enforced)")}
            </div>
            <div className="font-mono text-ink-3">
              [受限小组节点 redacted:7f2a · 状态:blocked · 归属小组:安全合规组 · 内容已隔离]
            </div>
          </div>
        </div>
      </section>

      {/* Groups CRUD */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <span className="text-caption text-ink-2">
            {t(
              `当前项目：${snapshot.project.name}（共 ${snapshot.groups.length} 个小组）`,
              `Project: ${snapshot.project.name} (${snapshot.groups.length} groups)`,
            )}
          </span>
          <button
            type="button"
            onClick={startNewGroup}
            className="inline-flex items-center gap-1 rounded-btn bg-ink px-3 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("新建小组", "New Group")}
          </button>
        </div>

        {editingGroupId && (
          <div className="space-y-3 rounded-card border border-rule-strong bg-surface p-4">
            <div className="text-section font-semibold text-ink">
              {editingGroupId === "__new__" ? t("新建小组", "New Group") : t("编辑小组", "Edit Group")}
            </div>
            <div className="grid grid-cols-1 gap-3 text-caption sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-ink-2">{t("小组名称", "Group Name")}</label>
                <input
                  value={grpName}
                  onChange={(e) => setGrpName(e.target.value)}
                  placeholder="例如：支付与账单"
                  className={SETTINGS_INPUT_CLS}
                />
              </div>
              <div>
                <label className="mb-1 block text-ink-2">{t("标识色", "Color")}</label>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {GROUP_COLORS.map((c) => {
                    const gt = GROUP_COLOR_TOKENS[c.id];
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setGrpColor(c.id)}
                        className={`inline-flex items-center gap-1 rounded-tag border px-2 py-0.5 ${
                          grpColor === c.id
                            ? "border-ink font-medium text-ink"
                            : "border-rule text-ink-2"
                        }`}
                      >
                        <GroupSwatch color={gt.spine} />
                        {c.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="text-caption">
              <label className="mb-1 block text-ink-2">{t("说明", "Description")}</label>
              <input
                value={grpDesc}
                onChange={(e) => setGrpDesc(e.target.value)}
                placeholder="小组协作目标（可选）"
                className={SETTINGS_INPUT_CLS}
              />
            </div>
            <div className="text-caption">
              <label className="mb-1.5 block text-ink-2">{t("小组成员", "Members")}</label>
              <div className="flex flex-wrap gap-1.5">
                {snapshot.members.map((m) => {
                  const on = grpMemberIds.includes(m.id);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        setGrpMemberIds((prev) =>
                          prev.includes(m.id) ? prev.filter((id) => id !== m.id) : [...prev, m.id],
                        )
                      }
                      className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-1 ${
                        on
                          ? "border-ink bg-paper font-medium text-ink"
                          : "border-rule bg-surface text-ink-2"
                      }`}
                    >
                      <IdentityDot memberId={m.id} />
                      {m.displayName}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingGroupId(null)}
                className="rounded-btn border border-rule bg-surface px-3 py-1 text-caption font-medium text-ink hover:bg-sunken"
              >
                {t("取消", "Cancel")}
              </button>
              <button
                type="button"
                disabled={savingGroup || !grpName.trim()}
                onClick={() => void handleSaveGroup()}
                className="rounded-btn bg-ink px-3.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
              >
                {savingGroup ? t("保存中…", "Saving…") : t("保存小组", "Save Group")}
              </button>
            </div>
          </div>
        )}

        <div className="divide-y divide-rule rounded-card border border-rule bg-surface">
          {snapshot.groups.map((g) => {
            const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
            const archived = Boolean(g.archivedAt);
            const canEdit = isProjectAdmin || g.createdByMemberId === currentMemberId;
            return (
              <div
                key={g.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-body font-medium text-ink">
                    <GroupSwatch color={gt.spine} />
                    <span className={archived ? "text-ink-3 line-through" : ""}>{g.name}</span>
                    <span className="text-caption text-ink-3">{g.memberIds.length} 人</span>
                    {archived && (
                      <span className="rounded-tag bg-sunken px-1.5 py-0.5 text-caption text-ink-3">
                        已归档
                      </span>
                    )}
                  </div>
                  {g.description && (
                    <div className="mt-0.5 text-caption text-ink-3">{g.description}</div>
                  )}
                </div>
                <div className="flex items-center gap-1.5 text-caption">
                  {canEdit && !archived && (
                    <button
                      type="button"
                      onClick={() => startEditGroup(g)}
                      className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 font-medium text-ink hover:bg-sunken"
                    >
                      编辑
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() =>
                        onConfirm({
                          title: archived ? `恢复小组 ${g.name}` : `归档小组 ${g.name}`,
                          description: archived
                            ? "恢复后该小组会重新显示在侧栏和筛选器中。"
                            : "归档后小组会从侧栏隐藏，已有节点和讨论记录保持不变。",
                          confirmLabel: archived ? "恢复" : "确认归档",
                          danger: !archived,
                          run: async () => {
                            await rossyApi.archiveGroup(g.id, !archived);
                            onToast(archived ? `已恢复 ${g.name}` : `已归档 ${g.name}`);
                            onRefresh();
                          },
                        })
                      }
                      className="rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-ink-2 hover:bg-sunken hover:text-ink"
                    >
                      {archived ? "恢复" : "归档"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {snapshot.groups.length === 0 && (
            <div className="px-4 py-5 text-center text-caption text-ink-3">
              {t("暂无协作小组，点击右上角新建即可。", "No groups yet.")}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
