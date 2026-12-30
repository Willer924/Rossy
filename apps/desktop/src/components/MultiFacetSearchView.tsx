import {
  ArrowUpRight,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  GitFork,
  GitPullRequest,
  Layers,
  Trash2,
  UserPlus,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rossyApi } from "../api";
import type {
  EnrichedWorkNode,
  ProjectSnapshot,
  WorkflowFilterState,
} from "../types";
import { selectLatestActiveArtifacts } from "../utils/handoff";
import {
  BUILTIN_SAVED_VIEWS,
  applySavedViewPreset,
  groupNodesForListView,
  loadCustomSavedViews,
  saveCustomSavedViews,
  type ListGroupByMode,
  type SavedListView,
} from "../utils/listGrouping";
import {
  GROUP_COLOR_TOKENS,
  canMemberDeleteNode,
  formatRelativeTime,
  getAllParentIds,
  isNodeStale48h,
  isSharedSubNode,
  isSubNode,
  isWaitingOnPredecessorsOnly,
} from "../utils/workflow";
import {
  AssigneePickerPopover,
  type AssigneePickerAnchor,
} from "./AssigneePickerPopover";
import { Avatar, GroupSwatch } from "./Identity";
import { InferredStatusBadge, PriorityBadge, TrackBadge } from "./StatusBadge";

const AGENT_SHORT: Record<string, string> = {
  codex: "Codex",
  claude_code: "Claude",
  cursor: "Cursor",
  antigravity: "Antigravity",
  workbuddy: "WorkBuddy",
  openclaw: "OpenClaw",
  langgraph: "LangGraph",
  custom: "Agent",
};

const GROUP_BY_OPTIONS: Array<{ id: ListGroupByMode; label: string }> = [
  { id: "status", label: "按状态" },
  { id: "owner", label: "按负责人" },
  { id: "track", label: "按轨道" },
  { id: "group", label: "按小组" },
  { id: "none", label: "平铺" },
];

export function MultiFacetSearchView({
  selectedNodeId, onShowInOverview,
  snapshot,
  filteredNodes,
  currentMemberId,
  filter,
  requestedViewId,
  onApplyFilter,
  onLocateOnMap,
  onSwitchToCanvas,
  onRequestDeleteNode,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  filteredNodes: EnrichedWorkNode[];
  currentMemberId: string;
  filter?: WorkflowFilterState;
  requestedViewId?: { id: string; nonce: number } | null;
  onApplyFilter?: (patch: Partial<WorkflowFilterState>) => void;
  onLocateOnMap: (nodeId: string) => void;
  selectedNodeId?: string | null;
  onShowInOverview?: (nodeId:string) => void;
  onSwitchToCanvas?: (nodeId: string) => void;
  onRequestDeleteNode?: (node: EnrichedWorkNode) => void;
  onRefresh: () => void;
  onToast: (
    msg: string,
    undo?: { label?: string; onUndo: () => void | Promise<void> },
  ) => void;
}) {
  const [assigneeAnchor, setAssigneeAnchor] = useState<AssigneePickerAnchor | null>(null);
  const [groupBy, setGroupBy] = useState<ListGroupByMode>("status");
  const [activeViewId, setActiveViewId] = useState<string>("builtin_all");
  const [customViews, setCustomViews] = useState<SavedListView[]>(() =>
    loadCustomSavedViews(snapshot.project.id, currentMemberId),
  );
  const [savingViewOpen, setSavingViewOpen] = useState(false);
  const [newViewName, setNewViewName] = useState("");
  const [collapsedBuckets, setCollapsedBuckets] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setCustomViews(loadCustomSavedViews(snapshot.project.id, currentMemberId));
    setActiveViewId("builtin_all");
    setCollapsedBuckets({});
  }, [snapshot.project.id, currentMemberId]);

  useEffect(() => {
    if (!requestedViewId) return;
    setActiveViewId(requestedViewId.id);
    const matched = [...BUILTIN_SAVED_VIEWS, ...customViews].find(
      (v) => v.id === requestedViewId.id,
    );
    if (matched) setGroupBy(matched.groupBy);
  }, [requestedViewId]);

  const allSavedViews = useMemo(
    () => [...BUILTIN_SAVED_VIEWS, ...customViews],
    [customViews],
  );
  const activeView = useMemo(
    () => allSavedViews.find((v) => v.id === activeViewId) ?? BUILTIN_SAVED_VIEWS[0]!,
    [allSavedViews, activeViewId],
  );

  const viewFilteredNodes = useMemo(
    () => applySavedViewPreset(filteredNodes, snapshot.nodes, activeView, currentMemberId),
    [filteredNodes, snapshot.nodes, activeView, currentMemberId],
  );

  const buckets = useMemo(
    () =>
      groupNodesForListView(viewFilteredNodes, groupBy, {
        members: snapshot.members,
        groups: snapshot.groups,
        currentMemberId,
      }),
    [viewFilteredNodes, groupBy, snapshot.members, snapshot.groups, currentMemberId],
  );

  // Precompute downstream dependents count per node so blocked bottlenecks stand out clearly
  const downstreamCountByNode = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of snapshot.nodes) {
      for (const dep of n.dependsOn) {
        counts.set(dep, (counts.get(dep) ?? 0) + 1);
      }
    }
    return counts;
  }, [snapshot.nodes]);

  const prByNode = useMemo(() => {
    const map = new Map<string, { number: number; state: string; ciStatus: string }>();
    for (const wt of snapshot.worktrees) {
      if (wt.githubPr) {
        map.set(wt.nodeId, {
          number: wt.githubPr.number,
          state: wt.githubPr.state,
          ciStatus: wt.githubPr.ciStatus,
        });
      }
    }
    return map;
  }, [snapshot.worktrees]);

  const titleOf = (id: string) => snapshot.nodes.find((n) => n.id === id)?.title ?? id;

  function handleSelectView(view: SavedListView) {
    setActiveViewId(view.id);
    setGroupBy(view.groupBy);
    if (onApplyFilter) {
      if (view.filter) {
        onApplyFilter(view.filter);
      } else {
        onApplyFilter({
          priority: "all",
          memberId: "all",
          groupId: "all",
          timeRange: "all",
          track: "all",
          q: "",
        });
      }
    }
  }

  function handleSaveCurrentView() {
    const name = newViewName.trim().slice(0, 24);
    if (!name) return;
    const saved: SavedListView = {
      id: `custom_${Date.now().toString(36)}`,
      name,
      groupBy,
      ...(filter
        ? {
            filter: {
              priority: filter.priority,
              memberId: filter.memberId,
              groupId: filter.groupId,
              timeRange: filter.timeRange,
              track: filter.track,
              q: filter.q,
            },
          }
        : {}),
    };
    const next = [...customViews, saved];
    setCustomViews(next);
    saveCustomSavedViews(snapshot.project.id, currentMemberId, next);
    setActiveViewId(saved.id);
    setNewViewName("");
    setSavingViewOpen(false);
    onToast(`已保存常用视图 ${name}`);
  }

  function handleDeleteCustomView(id: string) {
    const next = customViews.filter((v) => v.id !== id);
    setCustomViews(next);
    saveCustomSavedViews(snapshot.project.id, currentMemberId, next);
    if (activeViewId === id) {
      setActiveViewId("builtin_all");
    }
    onToast("已移除自定义视图");
  }

  async function handleQuickClaim(node: EnrichedWorkNode) {
    try {
      await rossyApi.assignNode({
        nodeId: node.id,
        memberIds: [currentMemberId],
        actorMemberId: currentMemberId,
        mode: "claim",
      });
      onToast(`已认领 ${node.title}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div
      data-testid="grouped-list-view"
      className="h-full overflow-y-auto bg-paper p-5"
      onScroll={() => {
        if (assigneeAnchor) setAssigneeAnchor(null);
      }}
    >
      <div className="mx-auto max-w-5xl space-y-4">
        {/* Saved Views + Grouping Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {allSavedViews.map((v) => {
              const active = v.id === activeView.id;
              return (
                <div
                  key={v.id}
                  className={`inline-flex items-center rounded-btn border text-caption font-medium transition-colors ${
                    active
                      ? "border-ink bg-ink text-ink-fg"
                      : "border-rule bg-surface text-ink-2 hover:border-rule-strong hover:text-ink"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectView(v)}
                    className="px-2.5 py-1"
                  >
                    {v.name}
                  </button>
                  {!v.builtIn && (
                    <button
                      type="button"
                      aria-label={`删除视图 ${v.name}`}
                      onClick={() => handleDeleteCustomView(v.id)}
                      className={`pr-1.5 ${
                        active ? "text-ink-fg/80 hover:text-ink-fg" : "text-ink-3 hover:text-collide"
                      }`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}

            {savingViewOpen ? (
              <div className="inline-flex items-center gap-1 rounded-btn border border-ink bg-surface px-1.5 py-0.5">
                <input
                  value={newViewName}
                  onChange={(e) => setNewViewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleSaveCurrentView();
                    if (e.key === "Escape") setSavingViewOpen(false);
                  }}
                  placeholder="视图名称"
                  autoFocus
                  className="w-28 bg-transparent px-1 text-caption text-ink outline-none placeholder:text-ink-3"
                />
                <button
                  type="button"
                  onClick={handleSaveCurrentView}
                  className="rounded-tag bg-ink px-2 py-0.5 text-caption font-medium text-ink-fg hover:bg-ink-hover"
                >
                  保存
                </button>
                <button
                  type="button"
                  onClick={() => setSavingViewOpen(false)}
                  className="p-0.5 text-ink-3 hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setSavingViewOpen(true)}
                className="inline-flex items-center gap-1 rounded-btn border border-dashed border-rule-strong bg-paper px-2.5 py-1 text-caption text-ink-2 transition-colors hover:border-ink hover:text-ink"
              >
                <BookmarkPlus className="h-3.5 w-3.5" />
                保存视图
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1 text-caption text-ink-3">
              <Layers className="h-3.5 w-3.5" />
              分组
            </span>
            <div
              role="tablist"
              aria-label="列表分组方式"
              className="inline-flex items-center rounded-btn border border-rule bg-sunken p-0.5 text-caption"
            >
              {GROUP_BY_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={groupBy === opt.id}
                  onClick={() => setGroupBy(opt.id)}
                  className={`rounded-tag px-2 py-0.5 font-medium transition-colors ${
                    groupBy === opt.id
                      ? "bg-surface text-ink"
                      : "text-ink-2 hover:text-ink"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Summary Line */}
        <div className="flex items-baseline justify-between gap-4 text-caption text-ink-2">
          <div>
            共 <span className="font-mono font-medium text-ink">{viewFilteredNodes.length}</span> 项
            {groupBy !== "none" && buckets.length > 1 ? `，分为 ${buckets.length} 组` : ""}
          </div>
          <div className="text-ink-3">点一行在右侧审阅讨论与交接文档，点箭头切回画布定位</div>
        </div>

        {/* Grouped Buckets */}
        {viewFilteredNodes.length === 0 ? (
          <div className="rounded-card border border-rule bg-surface px-4 py-12 text-center text-caption text-ink-3">
            当前视图下没有符合条件的事项。试试切换上方预设视图或放宽筛选条件。
          </div>
        ) : (
          <div className="space-y-3">
            {buckets.map((bucket) => {
              const isCollapsed =
                collapsedBuckets[bucket.id] ?? Boolean(bucket.defaultCollapsed && buckets.length > 1);
              const headerToneClass =
                bucket.tone === "collide"
                  ? "text-collide"
                  : bucket.tone === "wait"
                    ? "text-wait"
                    : bucket.tone === "done"
                      ? "text-done"
                      : "text-ink";

              return (
                <section
                  key={bucket.id}
                  data-testid={`list-bucket-${bucket.id}`}
                  className="overflow-hidden rounded-card border border-rule bg-surface"
                >
                  {groupBy !== "none" && (
                    <button
                      type="button"
                      onClick={() =>
                        setCollapsedBuckets((prev) => ({
                          ...prev,
                          [bucket.id]: !isCollapsed,
                        }))
                      }
                      className="flex w-full items-center justify-between border-b border-rule bg-sunken/60 px-4 py-2 text-left transition-colors hover:bg-sunken"
                    >
                      <div className="flex items-center gap-2">
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 text-ink-3" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 text-ink-3" />
                        )}
                        <span className={`text-body font-semibold ${headerToneClass}`}>
                          {bucket.label}
                        </span>
                        <span className="font-mono text-caption text-ink-3">
                          {bucket.nodes.length}
                        </span>
                      </div>
                      {isCollapsed && (
                        <span className="text-caption text-ink-3">点击展开</span>
                      )}
                    </button>
                  )}

                  {!isCollapsed && (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[660px] border-collapse text-left text-body">
                        <thead>
                          <tr className="border-b border-rule text-caption font-medium text-ink-2">
                            <th className="whitespace-nowrap px-4 py-2">优先级</th>
                            <th className="px-4 py-2">事项与上下游</th>
                            <th className="px-4 py-2">状态与交付</th>
                            <th className="px-4 py-2">负责人</th>
                            <th className="px-4 py-2">更新</th>
                            <th className="px-4 py-2 text-right">
                              <span className="sr-only">操作</span>
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-rule">
                          {bucket.nodes.map((n) => {
                            const owners = snapshot.members.filter((m) =>
                              n.ownerMemberIds.includes(m.id),
                            );
                            const ag = snapshot.agents.find((a) =>
                              n.ownerMemberIds.includes(a.ownerMemberId),
                            );
                            const isMine = n.ownerMemberIds.includes(currentMemberId);
                            const sub = isSubNode(n);
                            const shared = isSharedSubNode(n);
                            const parents = getAllParentIds(n);
                            const stale = isNodeStale48h(n);
                            const canClaim =
                              !isMine &&
                              (n.derivedState.status === "unassigned" ||
                                n.derivedState.status === "needs_clarification" ||
                                owners.length === 0);
                            const unmetDeps = (n.derivedState.unmetDependencyIds ?? []).length;
                            const downCount = downstreamCountByNode.get(n.id) ?? 0;
                            const activeDocs = selectLatestActiveArtifacts(n.artifactRefs);
                            const latestDoc = activeDocs[0];
                            const pr = prByNode.get(n.id);

                            return (
                              <tr
                                key={n.id}
                                onClick={() => onLocateOnMap(n.id)}
                                tabIndex={0}
                                aria-selected={selectedNodeId === n.id}
                                onKeyDown={e => {
                                  if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
                                  if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    if (e.shiftKey && onShowInOverview) onShowInOverview(n.id);
                                    else onLocateOnMap(n.id);
                                  }
                                }}
                                className="cursor-pointer transition-colors hover:bg-paper aria-selected:bg-sunken focus-visible:outline focus-visible:outline-accent"
                              >
                                <td className="px-4 py-3 align-top">
                                  <PriorityBadge priority={n.priority} />
                                </td>
                                <td className="px-4 py-3 align-top">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-semibold text-ink">{n.title}</span>
                                  </div>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-2">
                                    <TrackBadge track={n.track} />
                                    {shared ? (
                                      <span className="inline-flex items-center gap-1">
                                        <GitFork className="h-3.5 w-3.5" />
                                        挂在 {parents.length} 处
                                      </span>
                                    ) : sub ? (
                                      <span>子项</span>
                                    ) : null}
                                    {(n.groupIds ?? []).map((gid) => {
                                      const g = snapshot.groups.find(
                                        (x) => x.id === gid && !x.archivedAt,
                                      );
                                      if (!g) return null;
                                      const gt =
                                        GROUP_COLOR_TOKENS[g.color] ??
                                        GROUP_COLOR_TOKENS.terracotta;
                                      return (
                                        <span
                                          key={gid}
                                          className="inline-flex items-center gap-1 whitespace-nowrap"
                                        >
                                          <GroupSwatch color={gt.spine} />
                                          {g.name}
                                        </span>
                                      );
                                    })}
                                    {unmetDeps > 0 && (
                                      <span className="text-wait">等待 {unmetDeps} 项前置</span>
                                    )}
                                    {downCount > 0 && n.derivedState.status !== "completed" && (
                                      <span
                                        className={
                                          n.derivedState.status === "blocked"
                                            ? "text-collide"
                                            : "text-ink-3"
                                        }
                                      >
                                        影响下游 {downCount} 项
                                      </span>
                                    )}
                                    {parents.length > 0 && (
                                      <span className="text-ink-3">
                                        属于 {parents.map(titleOf).join("、")}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-4 py-3 align-top">
                                  <InferredStatusBadge
                                    status={n.derivedState.status}
                                    isManualOverride={n.derivedState.isManualOverride}
                                    waitingOnPredecessor={isWaitingOnPredecessorsOnly(n)}
                                  />
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-caption text-ink-3">
                                    <span>
                                      完成{" "}
                                      <span className="font-mono">
                                        {n.derivedState.completionPercent}%
                                      </span>
                                    </span>
                                    {latestDoc && (
                                      <span
                                        title={`最新交付物: ${latestDoc.title}`}
                                        className="inline-flex items-center gap-1 text-ink-2"
                                      >
                                        <FileText className="h-3 w-3" />
                                        v{latestDoc.version ?? 1}
                                      </span>
                                    )}
                                    {pr && (
                                      <span
                                        className={`inline-flex items-center gap-1 font-mono ${
                                          pr.ciStatus === "failing"
                                            ? "text-collide"
                                            : pr.state === "MERGED"
                                              ? "text-done"
                                              : "text-ink-2"
                                        }`}
                                      >
                                        <GitPullRequest className="h-3 w-3" />#{pr.number}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-4 py-3 align-top text-ink-2">
                                  <button
                                    type="button"
                                    data-assignee-trigger="true"
                                    aria-haspopup="dialog"
                                    aria-expanded={assigneeAnchor?.nodeId === n.id}
                                    title={owners.length > 0 ? "点击修改负责人" : "点击指派负责人"}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      setAssigneeAnchor((prev) =>
                                        prev?.nodeId === n.id ? null : { nodeId: n.id, rect },
                                      );
                                    }}
                                    className={
                                      owners.length > 0
                                        ? "inline-flex flex-wrap items-center gap-x-2 gap-y-1 rounded-btn px-1.5 py-0.5 text-left transition-colors hover:bg-sunken"
                                        : `inline-flex h-6 items-center gap-1 rounded-full border border-dashed px-2 text-caption transition-colors ${
                                            assigneeAnchor?.nodeId === n.id
                                              ? "border-ink bg-hover text-ink"
                                              : "border-rule-strong bg-sunken text-ink-3 hover:border-ink hover:bg-hover hover:text-ink"
                                          }`
                                    }
                                  >
                                    {owners.length > 0 ? (
                                      owners.map((o) => (
                                        <span key={o.id} className="inline-flex items-center gap-1.5">
                                          <Avatar
                                            memberId={o.id}
                                            name={o.displayName}
                                            isMe={o.id === currentMemberId}
                                            size={18}
                                          />
                                          {o.displayName}
                                        </span>
                                      ))
                                    ) : (
                                      <>
                                        <UserPlus className="h-3 w-3 shrink-0" />
                                        <span>待指派</span>
                                      </>
                                    )}
                                  </button>
                                  {ag && (
                                    <div className="mt-0.5 whitespace-nowrap px-1.5 text-caption text-ink-3">
                                      Agent：{AGENT_SHORT[ag.kind] ?? ag.kind}
                                    </div>
                                  )}
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 align-top">
                                  {stale ? (
                                    <span className="inline-flex items-center gap-1 whitespace-nowrap text-caption font-medium text-wait">
                                      <Clock className="h-3.5 w-3.5 shrink-0" />
                                      超 48h 未动
                                    </span>
                                  ) : (
                                    <span className="text-caption text-ink-3">
                                      {formatRelativeTime(n.updatedAt)}
                                    </span>
                                  )}
                                </td>
                                <td className="whitespace-nowrap px-4 py-3 text-right align-top">
                                  <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
                                    {canClaim && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void handleQuickClaim(n);
                                        }}
                                        className="whitespace-nowrap rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-caption font-medium text-ink transition-colors hover:bg-sunken"
                                      >
                                        认领
                                      </button>
                                    )}
                                    {onShowInOverview && <button type="button"
                                      title="Shift + Enter"
                                      onClick={e => { e.stopPropagation(); onShowInOverview(n.id); }}
                                      className="rounded-btn px-2 py-0.5 text-caption text-ink-2 hover:bg-sunken">项目总览</button>}
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (onSwitchToCanvas) onSwitchToCanvas(n.id);
                                        else onLocateOnMap(n.id);
                                      }}
                                      className="inline-flex items-center gap-1 whitespace-nowrap rounded-btn px-2 py-0.5 text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink"
                                    >
                                      画布定位
                                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" />
                                    </button>
                                    {onRequestDeleteNode &&
                                      canMemberDeleteNode(snapshot, n, currentMemberId) && (
                                        <button
                                          type="button"
                                          title="删除节点（8 秒内可撤销）"
                                          aria-label={`删除 ${n.title}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onRequestDeleteNode(n);
                                          }}
                                          className="rounded-btn p-1 text-ink-3 transition-colors hover:bg-collide-soft hover:text-collide"
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                      )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      <AssigneePickerPopover
        anchor={assigneeAnchor}
        snapshot={snapshot}
        currentMemberId={currentMemberId}
        onClose={() => setAssigneeAnchor(null)}
        onRefresh={onRefresh}
        onAfterTriage={(nid) => onLocateOnMap(nid)}
        onToast={onToast}
      />
    </div>
  );
}
