import { GitCommitHorizontal, Link2, Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { EnrichedWorkNode, ProjectGroup } from "../types";
import { GROUP_COLOR_TOKENS, type PredecessorSuggestion } from "../utils/workflow";
import { GroupSwatch } from "./Identity";

/**
 * Non-blocking inline predecessor dependency picker + smart suggestion strip.
 * Shared across the Group Quick Composer and the New Node Modal so creating
 * sequential workflow nodes feels immediate without interrupting modals.
 */
export function PredecessorPicker({
  nodes,
  groups,
  activeGroupId = null,
  excludeNodeId,
  selectedIds,
  autoSelectedIds,
  suggestions,
  onAdd,
  onRemove,
  compact = false,
}: {
  nodes: EnrichedWorkNode[];
  groups: ProjectGroup[];
  activeGroupId?: string | null;
  excludeNodeId?: string;
  selectedIds: string[];
  autoSelectedIds: string[];
  suggestions: PredecessorSuggestion[];
  onAdd: (nodeId: string) => void;
  onRemove: (nodeId: string) => void;
  compact?: boolean;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");

  const activeGroups = useMemo(() => groups.filter((g) => !g.archivedAt), [groups]);
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const autoSet = useMemo(() => new Set(autoSelectedIds), [autoSelectedIds]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const suggestionById = useMemo(
    () => new Map(suggestions.map((s) => [s.nodeId, s])),
    [suggestions],
  );

  // Unselected medium/high suggestions shown as 1-click inline chips
  const pendingSuggestions = useMemo(
    () => suggestions.filter((s) => !selectedSet.has(s.nodeId)).slice(0, 2),
    [suggestions, selectedSet],
  );

  const pickableNodes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return nodes
      .filter((n) => n.id !== excludeNodeId && !selectedSet.has(n.id))
      .filter(
        (n) =>
          !q ||
          n.title.toLowerCase().includes(q) ||
          n.description.toLowerCase().includes(q),
      )
      .sort((a, b) => {
        const aInGrp = activeGroupId && (a.groupIds ?? []).includes(activeGroupId) ? 1 : 0;
        const bInGrp = activeGroupId && (b.groupIds ?? []).includes(activeGroupId) ? 1 : 0;
        if (aInGrp !== bInGrp) return bInGrp - aInGrp;
        return b.createdAt.localeCompare(a.createdAt);
      });
  }, [nodes, excludeNodeId, selectedSet, search, activeGroupId]);

  const autoHighlight = selectedIds
    .filter((id) => autoSet.has(id))
    .map((id) => suggestionById.get(id))
    .find((s): s is PredecessorSuggestion => Boolean(s));

  return (
    <div className="space-y-1.5 text-caption">
      {/* Row 1: selected predecessors + quiet "+ 添加前置" popover trigger */}
      <div className="relative flex flex-wrap items-center gap-1.5">
        <span className="inline-flex shrink-0 items-center gap-1 text-ink-3">
          <Link2 className="h-3.5 w-3.5" />
          先等完成
        </span>

        {selectedIds.length === 0 ? (
          <span className="text-ink-3">无</span>
        ) : (
          selectedIds.map((id) => {
            const target = nodeById.get(id);
            if (!target) return null;
            const isAuto = autoSet.has(id);
            return (
              <span
                key={id}
                title={
                  isAuto
                    ? `${suggestionById.get(id)?.reason ?? "自动识别的前置节点"}（点 × 取消）`
                    : target.title
                }
                className={`inline-flex max-w-[230px] items-center gap-1 rounded-tag border px-1.5 py-0.5 text-ink ${
                  isAuto ? "border-ink bg-surface" : "border-rule bg-paper"
                }`}
              >
                {isAuto && <GitCommitHorizontal className="h-3 w-3 shrink-0 text-wait" />}
                <span className="truncate">{target.title}</span>
                {isAuto && <span className="shrink-0 text-ink-3">自动</span>}
                <button
                  type="button"
                  onClick={() => onRemove(id)}
                  aria-label={`取消前置 ${target.title}`}
                  className="shrink-0 rounded-tag p-0.5 text-ink-3 hover:bg-sunken hover:text-ink"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            );
          })
        )}

        <button
          type="button"
          onClick={() => setPickerOpen((v) => !v)}
          aria-expanded={pickerOpen}
          className="inline-flex items-center gap-0.5 rounded-tag border border-rule bg-surface px-1.5 py-0.5 text-ink-2 hover:border-rule-strong hover:text-ink"
        >
          <Plus className="h-3 w-3" />
          {selectedIds.length === 0 ? "选前置" : "再加"}
        </button>

        {pickerOpen && (
          <div
            className={`absolute ${
              compact ? "bottom-full mb-1.5" : "top-full mt-1.5"
            } left-0 z-40 w-full min-w-[260px] max-w-[340px] rounded-card border border-rule bg-surface p-2 shadow-pop`}
          >
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索已有节点（同组优先）"
              autoFocus
              className="mb-1.5 w-full rounded-tag border border-rule bg-paper px-2 py-1 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
            />
            <div className="max-h-44 space-y-0.5 overflow-y-auto">
              {pickableNodes.length === 0 ? (
                <div className="px-2 py-2 text-center text-ink-3">没有可选的前置节点</div>
              ) : (
                pickableNodes.slice(0, 12).map((n) => {
                  const firstGrp = activeGroups.find((g) => (n.groupIds ?? []).includes(g.id));
                  const gt = firstGrp
                    ? GROUP_COLOR_TOKENS[firstGrp.color] ?? GROUP_COLOR_TOKENS.terracotta
                    : null;
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => {
                        onAdd(n.id);
                        setSearch("");
                        setPickerOpen(false);
                      }}
                      className="flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1 text-left text-body text-ink hover:bg-sunken"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        {gt ? (
                          <GroupSwatch color={gt.spine} />
                        ) : (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-rule-strong" />
                        )}
                        <span className="truncate">{n.title}</span>
                      </span>
                      {firstGrp && (
                        <span className="shrink-0 text-caption text-ink-3">{firstGrp.name}</span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
            <div className="mt-1.5 flex justify-end border-t border-rule pt-1.5">
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setPickerOpen(false);
                }}
                className="rounded-btn px-2 py-0.5 text-caption text-ink-2 hover:bg-sunken hover:text-ink"
              >
                收起
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Auto-selected explanation line (transparent & reversible in 1 click) */}
      {autoHighlight && (
        <div className="flex items-center justify-between gap-2 rounded-tag bg-paper px-2 py-1 text-ink-2">
          <span className="truncate">{autoHighlight.reason}，创建后自动连线</span>
          <button
            type="button"
            onClick={() => onRemove(autoHighlight.nodeId)}
            className="shrink-0 font-medium text-ink-2 hover:text-ink hover:underline"
          >
            取消
          </button>
        </div>
      )}

      {/* Optional medium-confidence suggestions (never forced, 1-click attach) */}
      {pendingSuggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-tag bg-paper px-2 py-1 text-ink-2">
          <span className="shrink-0 text-ink-3">可能先等：</span>
          {pendingSuggestions.map((s) => (
            <button
              key={s.nodeId}
              type="button"
              onClick={() => onAdd(s.nodeId)}
              title={s.reason}
              className="inline-flex max-w-[220px] items-center gap-1 rounded-tag border border-rule bg-surface px-1.5 py-0.5 text-ink hover:border-ink"
            >
              <Plus className="h-3 w-3 shrink-0 text-ink-3" />
              <span className="truncate">{s.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
