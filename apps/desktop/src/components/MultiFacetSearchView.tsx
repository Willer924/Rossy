import { ArrowUpRight, Clock, GitFork, Trash2, UserPlus } from "lucide-react";
import { useState } from "react";
import { rossyApi } from "../api";
import type { EnrichedWorkNode, ProjectSnapshot } from "../types";
import {
  GROUP_COLOR_TOKENS,
  PRIORITY_ORDER,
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

export function MultiFacetSearchView({
  snapshot,
  filteredNodes,
  currentMemberId,
  onLocateOnMap,
  onRequestDeleteNode,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  filteredNodes: EnrichedWorkNode[];
  currentMemberId: string;
  onLocateOnMap: (nodeId: string) => void;
  onRequestDeleteNode?: (node: EnrichedWorkNode) => void;
  onRefresh: () => void;
  onToast: (
    msg: string,
    undo?: { label?: string; onUndo: () => void | Promise<void> },
  ) => void;
}) {
  const [assigneeAnchor, setAssigneeAnchor] = useState<AssigneePickerAnchor | null>(null);
  const sorted = [...filteredNodes].sort((a, b) => {
    const pDiff =
      (PRIORITY_ORDER[a.priority ?? "P2"] ?? 2) - (PRIORITY_ORDER[b.priority ?? "P2"] ?? 2);
    if (pDiff !== 0) return pDiff;
    if (a.derivedState.status === "blocked" && b.derivedState.status !== "blocked") return -1;
    if (b.derivedState.status === "blocked" && a.derivedState.status !== "blocked") return 1;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });

  const titleOf = (id: string) => snapshot.nodes.find((n) => n.id === id)?.title ?? id;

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
      className="h-full overflow-y-auto bg-paper p-5"
      onScroll={() => {
        if (assigneeAnchor) setAssigneeAnchor(null);
      }}
    >
      <div className="mx-auto max-w-5xl">
        <div className="mb-3 flex items-baseline justify-between gap-4 text-caption text-ink-2">
          <div>
            <span className="tabular-nums font-medium text-ink">{sorted.length}</span> 项，按优先级排序
          </div>
          <div className="text-ink-3">点一行在右侧查看详情</div>
        </div>

        <div className="overflow-x-auto rounded-card border border-rule bg-surface">
          <table className="w-full min-w-[620px] border-collapse text-left text-body">
            <thead>
              <tr className="border-b border-rule text-caption font-medium text-ink-2">
                <th className="whitespace-nowrap px-4 py-2.5">优先级</th>
                <th className="px-4 py-2.5">事项</th>
                <th className="px-4 py-2.5">状态</th>
                <th className="px-4 py-2.5">负责人</th>
                <th className="px-4 py-2.5">最近更新</th>
                <th className="px-4 py-2.5 text-right">
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-caption text-ink-3">
                    没有符合筛选条件的事项。试试放宽优先级、成员或时间范围。
                  </td>
                </tr>
              ) : (
                sorted.map((n) => {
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

                  return (
                    <tr
                      key={n.id}
                      onClick={() => onLocateOnMap(n.id)}
                      className="cursor-pointer hover:bg-paper"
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
                            const g = snapshot.groups.find((x) => x.id === gid && !x.archivedAt);
                            if (!g) return null;
                            const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                            return (
                              <span key={gid} className="inline-flex items-center gap-1 whitespace-nowrap">
                                <GroupSwatch color={gt.spine} />
                                {g.name}
                              </span>
                            );
                          })}
                          {parents.length > 0 && (
                            <span className="text-ink-3">属于 {parents.map(titleOf).join("、")}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <InferredStatusBadge
                          status={n.derivedState.status}
                          isManualOverride={n.derivedState.isManualOverride}
                          waitingOnPredecessor={isWaitingOnPredecessorsOnly(n)}
                        />
                        <div className="mt-1 text-caption text-ink-3">
                          完成 <span className="tabular-nums">{n.derivedState.completionPercent}%</span>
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
                              : `inline-flex h-[22px] items-center gap-1 rounded-full border border-dashed px-2 text-caption transition-colors ${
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
                            超过 48 小时没动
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
                              className="whitespace-nowrap rounded-btn border border-rule bg-surface px-2.5 py-0.5 text-caption font-medium text-ink hover:bg-sunken"
                            >
                              认领
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onLocateOnMap(n.id);
                            }}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-btn px-2 py-0.5 text-caption font-medium text-ink-2 hover:bg-sunken hover:text-ink"
                          >
                            在画布上定位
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
                })
              )}
            </tbody>
          </table>
        </div>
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
