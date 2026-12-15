import { ArrowUpRight, Clock, GitFork, Hand } from "lucide-react";
import { rossyApi } from "../api";
import type { EnrichedWorkNode, ProjectSnapshot } from "../types";
import {
  GROUP_COLOR_TOKENS,
  PRIORITY_ORDER,
  formatRelativeTime,
  getAllParentIds,
  isNodeStale48h,
  isSharedSubNode,
  isSubNode,
} from "../utils/workflow";
import { InferredStatusBadge, PriorityBadge, TrackBadge } from "./StatusBadge";

const AGENT_SHORT: Record<string, string> = {
  codex: "Codex",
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
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  filteredNodes: EnrichedWorkNode[];
  currentMemberId: string;
  onLocateOnMap: (nodeId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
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
      onToast(`已认领「${node.title}」`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div className="h-full overflow-y-auto bg-[#FAF9F5] p-5">
      <div className="mx-auto max-w-5xl">
        <div className="mb-3 flex items-center justify-between text-xs text-[#625E55]">
          <div>
            共命中 <strong className="font-tech text-[#1B1A18]">{sorted.length}</strong> 项（含主节点与子 Request，按重要程度 P0 → P3 排序）
          </div>
          <div className="text-[11px] text-[#938E82]">
            点击任意行右侧「在地图聚焦 →」可平滑飞镜至对应上下文
          </div>
        </div>

        <div className="overflow-hidden rounded-[13px] border border-[#E5DFD3] bg-white shadow-[0_1px_3px_rgba(27,26,24,0.04)]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#E5DFD3] bg-[#F6F4EE] text-[10.5px] font-semibold tracking-[0.04em] text-[#938E82] uppercase">
                <th className="px-4 py-2.5">级别</th>
                <th className="px-4 py-2.5">节点 / 子 Request</th>
                <th className="px-4 py-2.5">推导状态</th>
                <th className="px-4 py-2.5">负责人 · Agent</th>
                <th className="px-4 py-2.5">活跃时间</th>
                <th className="px-4 py-2.5 text-right">定位</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0ECE3]">
              {sorted.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-xs text-[#938E82]">
                    当前组合筛选条件下暂无匹配项，请尝试放宽优先级、成员或时间范围。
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
                      className="cursor-pointer transition hover:bg-[#FAF9F5]"
                    >
                      <td className="px-4 py-3 align-top">
                        <PriorityBadge priority={n.priority} />
                      </td>
                      <td className="px-4 py-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-[#1B1A18]">{n.title}</span>
                          {shared ? (
                            <span className="font-tech inline-flex items-center gap-0.5 rounded bg-[#FBF1DF] px-1.5 py-[1px] text-[10px] font-medium text-[#A86411]">
                              <GitFork className="h-2.5 w-2.5" />
                              共享挂载 ×{parents.length}
                            </span>
                          ) : sub ? (
                            <span className="font-tech rounded bg-[#F2EFE7] px-1.5 py-[1px] text-[10px] text-[#625E55]">
                              子项
                            </span>
                          ) : null}
                          {isMine && (
                            <span className="rounded-full bg-[#F9EAE3] px-1.5 py-[1px] text-[9.5px] font-semibold text-[#C96442]">
                              指派给我
                            </span>
                          )}
                          {(n.groupIds ?? []).map((gid) => {
                            const g = snapshot.groups.find((x) => x.id === gid && !x.archivedAt);
                            if (!g) return null;
                            const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
                            return (
                              <span
                                key={gid}
                                style={{ backgroundColor: gt.bg, color: gt.text }}
                                className="whitespace-nowrap rounded-full px-1.5 py-[1px] text-[9.5px] font-medium"
                              >
                                #{g.name}
                              </span>
                            );
                          })}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#625E55]">
                          <TrackBadge track={n.track} />
                          {parents.length > 0 && (
                            <span className="text-[#938E82]">
                              所属：{parents.map(titleOf).join(" + ")}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top">
                        <InferredStatusBadge
                          status={n.derivedState.status}
                          isManualOverride={n.derivedState.isManualOverride}
                        />
                        <div className="font-tech mt-1 text-[10.5px] text-[#938E82]">
                          进度 {n.derivedState.completionPercent}%
                        </div>
                      </td>
                      <td className="px-4 py-3 align-top text-[#625E55]">
                        <div>
                          {owners.length > 0
                            ? owners.map((o) => o.displayName).join("、")
                            : "待认领"}
                        </div>
                        {ag && (
                          <div className="font-tech mt-0.5 text-[10.5px] text-[#938E82]">
                            {AGENT_SHORT[ag.kind] ?? ag.kind}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 align-top">
                        {stale ? (
                          <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-[#FBF1DF] px-2 py-0.5 text-[10.5px] font-medium text-[#A86411]">
                            <Clock className="h-3 w-3 shrink-0" />
                            卡滞 &gt;48h
                          </span>
                        ) : (
                          <span className="font-tech text-[11px] text-[#938E82]">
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
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-[#C96442]/45 bg-[#F9EAE3]/70 px-2 py-1 text-[11px] font-medium text-[#C96442] hover:bg-[#C96442] hover:text-white"
                            >
                              <Hand className="h-3 w-3 shrink-0" />
                              认领
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onLocateOnMap(n.id);
                            }}
                            className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-[#E5DFD3] bg-[#FAF9F5] px-2.5 py-1 text-[11px] font-medium text-[#1B1A18] hover:border-[#C96442] hover:bg-[#F9EAE3] hover:text-[#C96442]"
                          >
                            在地图聚焦
                            <ArrowUpRight className="h-3 w-3 shrink-0" />
                          </button>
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
    </div>
  );
}
