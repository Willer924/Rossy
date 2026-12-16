import { AlertTriangle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rossyApi } from "../api";
import { GROUP_COLOR_TOKENS } from "../tokens";
import type {
  NodeGroupVisibility,
  PriorityLevel,
  ProjectSnapshot,
  ProjectTrack,
} from "../types";
import {
  extractMentionedMemberIds,
  findSimilarNodesLocal,
  isSubNode,
  suggestPredecessorNodes,
} from "../utils/workflow";
import { GroupSwatch } from "./Identity";
import { MentionTextarea } from "./MentionTextarea";
import { PredecessorPicker } from "./PredecessorPicker";
import { Dialog } from "./ui/Dialog";

export interface NodeCreatePreset {
  parentId?: string;
  dependsOn?: string[];
  groupIds?: string[];
  track?: ProjectTrack;
  priority?: PriorityLevel;
  title?: string;
  description?: string;
  groundedInEventIds?: string[];
  posX?: number;
  posY?: number;
}

/**
 * Single unified node creation dialog hoisted to App level (B-4 fix: works in BOTH
 * Canvas and List modes, and from Inbox/Detail/Shortcuts). Resets cleanly on every open
 * without being clobbered by background SSE snapshot updates while open.
 */
export function NodeCreateDialog({
  open,
  preset,
  snapshot,
  currentMemberId,
  activeGroupId,
  onClose,
  onCreated,
  onToast,
}: {
  open: boolean;
  preset: NodeCreatePreset | null;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  activeGroupId: string | null;
  onClose: () => void;
  onCreated: (nodeId?: string) => void;
  onToast: (msg: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [track, setTrack] = useState<ProjectTrack>(snapshot.project.defaultTrack);
  const [priority, setPriority] = useState<PriorityLevel>("P2");
  const [ownerId, setOwnerId] = useState("");
  const [parentId, setParentId] = useState("");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [groupVis, setGroupVis] = useState<NodeGroupVisibility>("project");
  const [manualDepIds, setManualDepIds] = useState<string[]>([]);
  const [dismissedAutoDepIds, setDismissedAutoDepIds] = useState<string[]>([]);
  const [mentionTargets, setMentionTargets] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  // Reset all fields ONLY when the modal transitions to open (never while open on SSE refresh!)
  useEffect(() => {
    if (!open) return;
    setTitle(preset?.title ?? "");
    setDescription(preset?.description ?? "");
    setTrack(preset?.track ?? snapshot.project.defaultTrack);
    setPriority(preset?.priority ?? "P2");
    setOwnerId("");
    setParentId(preset?.parentId ?? "");
    const initialGroups =
      preset?.groupIds !== undefined
        ? preset.groupIds
        : activeGroupId
          ? [activeGroupId]
          : [];
    setGroupIds(initialGroups);
    setGroupVis("project");
    setManualDepIds(preset?.dependsOn ?? []);
    setDismissedAutoDepIds([]);
    setMentionTargets([]);
    setCreating(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const activeGroups = useMemo(
    () => snapshot.groups.filter((g) => !g.archivedAt),
    [snapshot.groups],
  );

  const primaryGroupId = groupIds[0] ?? activeGroupId;
  const draftCombined = `${title} ${description}`.trim();

  const suggestions = useMemo(
    () =>
      suggestPredecessorNodes(snapshot.nodes, draftCombined, {
        activeGroupId: primaryGroupId,
      }),
    [snapshot.nodes, draftCombined, primaryGroupId],
  );

  const autoDepIds = useMemo(
    () =>
      suggestions
        .filter(
          (s) =>
            s.autoSelect &&
            !dismissedAutoDepIds.includes(s.nodeId) &&
            !manualDepIds.includes(s.nodeId),
        )
        .map((s) => s.nodeId),
    [suggestions, dismissedAutoDepIds, manualDepIds],
  );

  const effectiveDepIds = useMemo(
    () => Array.from(new Set([...manualDepIds, ...autoDepIds])),
    [manualDepIds, autoDepIds],
  );

  const similarMatches = useMemo(
    () => (draftCombined.length >= 4 ? findSimilarNodesLocal(snapshot.nodes, draftCombined) : []),
    [snapshot.nodes, draftCombined],
  );

  async function handleCreate() {
    const cleanTitle = title.trim();
    if (!cleanTitle || creating) return;
    if (groupVis === "group_only" && groupIds.length === 0) {
      onToast("勾选仅小组可见时，请至少选择一个小组");
      return;
    }
    setCreating(true);
    try {
      const textMentioned = extractMentionedMemberIds(
        `${cleanTitle} ${description}`,
        snapshot.members,
        snapshot.groups,
      );
      const targetIds = Array.from(
        new Set([
          ...(ownerId ? [ownerId] : []),
          ...mentionTargets,
          ...textMentioned,
        ]),
      );
      const res = await rossyApi.createNode({
        projectId: snapshot.project.id,
        title: cleanTitle,
        description: description.trim() || cleanTitle,
        track,
        priority,
        ...(parentId ? { parentId } : {}),
        dependsOn: effectiveDepIds,
        ownerMemberIds: ownerId ? [ownerId] : [],
        groupIds,
        groupVisibility: groupIds.length > 0 ? groupVis : "project",
        ...(preset?.groundedInEventIds?.length
          ? { groundedInEventIds: preset.groundedInEventIds }
          : {}),
        ...(preset?.posX !== undefined ? { posX: preset.posX } : {}),
        ...(preset?.posY !== undefined ? { posY: preset.posY } : {}),
        initialRequest: {
          authorMemberId: currentMemberId,
          body: description.trim() || cleanTitle,
          targetMemberIds: targetIds,
          blocking: false,
          acceptanceCriteria: [],
        },
      });
      onToast(
        effectiveDepIds.length > 0
          ? `已创建 ${cleanTitle}，关联 ${effectiveDepIds.length} 个前置`
          : `已创建 ${cleanTitle}`,
      );
      onClose();
      onCreated(res.node?.id);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        preset?.parentId
          ? "新建子项"
          : preset?.dependsOn?.length
            ? "新建后续节点"
            : "新建节点"
      }
      subtitle="研发与非研发节点可在同一张工作流中共同推进"
      maxWidth="max-w-lg"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
          >
            取消
          </button>
          <button
            type="button"
            disabled={creating || !title.trim()}
            onClick={() => void handleCreate()}
            className="rounded-btn bg-ink px-3.5 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
          >
            {creating ? "正在创建…" : "创建"}
          </button>
        </>
      }
    >
      <div className="space-y-3.5 text-body">
        <div>
          <label className="mb-1 block text-caption font-medium text-ink-2">
            标题
          </label>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && title.trim()) {
                e.preventDefault();
                void handleCreate();
              }
            }}
            placeholder="例如：价格方案确认后，后端提供查询接口"
            className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
        </div>

        <div>
          <label className="mb-1 block text-caption font-medium text-ink-2">
            说明（输入 @ 指定成员，# 关联前置节点）
          </label>
          <MentionTextarea
            value={description}
            onChange={setDescription}
            members={snapshot.members}
            groups={snapshot.groups}
            nodes={snapshot.nodes}
            activeGroupId={primaryGroupId}
            onMentionMemberIds={(ids) =>
              setMentionTargets((prev) => Array.from(new Set([...prev, ...ids])))
            }
            onReferenceNodeId={(nid) => {
              setDismissedAutoDepIds((prev) => prev.filter((id) => id !== nid));
              setManualDepIds((prev) => (prev.includes(nid) ? prev : [...prev, nid]));
            }}
            onSubmitShortcut={() => {
              if (title.trim() && !creating) void handleCreate();
            }}
            rows={3}
            placeholder="补充目标、验收标准或交付要求"
            className="w-full resize-none rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
        </div>

        {similarMatches.length > 0 && (
          <div className="rounded-tag border border-wait/40 bg-wait-soft/50 px-3 py-2 text-caption text-wait">
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-3.5 w-3.5" />
              发现相似节点：{similarMatches[0]?.title}（相似度{" "}
              {Math.round((similarMatches[0]?.score ?? 0) * 100)}%）
            </div>
            <div className="mt-1 text-ink-2">
              避免重复建卡，可直接挂到已有节点下，或继续创建。
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-caption font-medium text-ink-2">
              类型
            </label>
            <div className="grid grid-cols-2 gap-1 rounded-tag border border-rule bg-paper p-0.5 text-caption">
              {(["engineering", "general"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTrack(t)}
                  className={`rounded-tag py-1 font-medium ${
                    track === t
                      ? "bg-surface text-ink shadow-xs"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {t === "engineering" ? "研发" : "非研发"}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-caption font-medium text-ink-2">
              优先级
            </label>
            <div className="grid grid-cols-4 gap-1 rounded-tag border border-rule bg-paper p-0.5 text-caption">
              {(["P0", "P1", "P2", "P3"] as PriorityLevel[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriority(p)}
                  className={`rounded-tag py-1 font-mono font-medium ${
                    priority === p
                      ? "bg-surface text-ink shadow-xs"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-caption font-medium text-ink-2">
            前置节点（可选，支持先后顺序依赖）
          </label>
          <PredecessorPicker
            nodes={snapshot.nodes}
            groups={snapshot.groups}
            activeGroupId={primaryGroupId}
            selectedIds={effectiveDepIds}
            autoSelectedIds={autoDepIds}
            suggestions={suggestions}
            onAdd={(nid) => {
              setDismissedAutoDepIds((prev) => prev.filter((id) => id !== nid));
              setManualDepIds((prev) => (prev.includes(nid) ? prev : [...prev, nid]));
            }}
            onRemove={(nid) => {
              setManualDepIds((prev) => prev.filter((id) => id !== nid));
              setDismissedAutoDepIds((prev) =>
                prev.includes(nid) ? prev : [...prev, nid],
              );
            }}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-caption font-medium text-ink-2">
              所属父节点（可选）
            </label>
            <select
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none focus:border-ink"
            >
              <option value="">作为主节点</option>
              {snapshot.nodes
                .filter((n) => !isSubNode(n))
                .map((n) => (
                  <option key={n.id} value={n.id}>
                    挂在 {n.title} 下
                  </option>
                ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-caption font-medium text-ink-2">
              负责人
            </label>
            <select
              value={ownerId}
              onChange={(e) => setOwnerId(e.target.value)}
              className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none focus:border-ink"
            >
              <option value="">暂不指定（由 Agent 研判）</option>
              {snapshot.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          </div>
        </div>

        {activeGroups.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-caption">
              <span className="font-medium text-ink-2">关联小组（可选）</span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink-2">
                <input
                  type="checkbox"
                  checked={groupVis === "group_only"}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setGroupVis(checked ? "group_only" : "project");
                  }}
                  className="accent-ink"
                />
                仅小组成员和管理员可见
              </label>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {activeGroups.map((g) => {
                const checked = groupIds.includes(g.id);
                const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                return (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={checked}
                    onClick={() =>
                      setGroupIds((prev) =>
                        prev.includes(g.id)
                          ? prev.filter((id) => id !== g.id)
                          : [...prev, g.id],
                      )
                    }
                    className={`inline-flex items-center gap-1.5 rounded-tag border px-2 py-0.5 text-caption font-medium ${
                      checked
                        ? "border-ink text-ink"
                        : "border-rule bg-surface text-ink-2 hover:border-rule-strong"
                    }`}
                  >
                    <GroupSwatch color={gt.spine} />
                    {g.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
