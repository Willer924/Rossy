import {
  AlertTriangle,
  ArrowRight,
  Check,
  CornerDownLeft,
  GitBranch,
  Layers,
  Link2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { rossyApi } from "../api";
import type {
  GraphChangeSet,
  GraphOp,
  GraphOpOverride,
  GraphOpValidationIssue,
  PriorityLevel,
  ProjectSnapshot,
  ProjectTrack,
} from "../types";
import { canMemberApproveChangeSetOp } from "../utils/workflow";
import { DyadBadge } from "./DyadBadge";

function sourceLabel(
  cs: GraphChangeSet,
  snapshot: ProjectSnapshot,
): string {
  const proposer =
    snapshot.members.find((m) => m.id === cs.proposedByMemberId)?.displayName ??
    cs.proposedByMemberId;
  if (cs.source === "agent_proposal") return `来自 ${proposer} 的个人 Agent`;
  if (cs.source === "doc_plan_agent") return `来自 ${proposer} 的文档建图`;
  if (cs.source === "doc_plan_local") return "来自文档建图";
  return "来自阻塞请求";
}

export function GraphChangeSetReviewPanel({
  changeSet,
  snapshot,
  currentMemberId,
  overrides,
  onOverridesChange,
  onClose,
  onApplied,
  onRejected,
  onToast,
}: {
  changeSet: GraphChangeSet;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  overrides: Record<number, GraphOpOverride>;
  onOverridesChange: (next: Record<number, GraphOpOverride>) => void;
  onClose: () => void;
  onApplied: (result: { changeSetId: string; batchId: string | null; createdCount: number; awaitingCount: number }) => void;
  onRejected: () => void;
  onToast: (msg: string) => void;
}) {
  const currentMember = snapshot.members.find((m) => m.id === currentMemberId);
  const isAdmin = Boolean(
    currentMember?.workspaceRole === "admin" ||
      snapshot.project.adminMemberIds?.includes(currentMemberId),
  );

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const proposerAgent = snapshot.agents.find(
    (a) =>
      (changeSet.proposedByAgentId && a.id === changeSet.proposedByAgentId) ||
      (a.ownerMemberId === changeSet.proposedByMemberId && !a.revokedAt),
  );

  const priorIdMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const b of changeSet.batches) {
      if (!b.revertedAt) Object.assign(map, b.idMap);
    }
    return map;
  }, [changeSet.batches]);

  const refTitle = (ref: string): string => {
    const resolved = priorIdMap[ref] ?? ref;
    const existing = snapshot.nodes.find((n) => n.id === resolved);
    if (existing) return existing.title;
    const addNode = changeSet.ops.find(
      (o): o is Extract<GraphOp, { op: "add_node" }> => o.op === "add_node" && o.tempId === ref,
    );
    if (addNode) {
      const idx = changeSet.ops.indexOf(addNode);
      const ovr = overrides[idx];
      if (ovr?.reuseExistingNodeId) {
        return snapshot.nodes.find((n) => n.id === ovr.reuseExistingNodeId)?.title ?? addNode.title;
      }
      return ovr?.title ?? addNode.title;
    }
    return ref;
  };

  const actionableIndexes = useMemo(() => {
    const list: number[] = [];
    changeSet.ops.forEach((_, idx) => {
      const st = changeSet.opStates[idx];
      if (st !== "pending" && st !== "awaiting_others") return;
      const appr = changeSet.approvals.find((a) => a.opIndex === idx);
      if (canMemberApproveChangeSetOp(currentMemberId, appr, isAdmin)) {
        list.push(idx);
      }
    });
    return list;
  }, [changeSet, currentMemberId, isAdmin]);

  const [selected, setSelected] = useState<number[]>(actionableIndexes);
  const [submitting, setSubmitting] = useState(false);
  const [newWarnings, setNewWarnings] = useState<GraphOpValidationIssue[] | null>(null);

  useEffect(() => {
    setSelected(actionableIndexes);
    setNewWarnings(null);
  }, [changeSet.id, actionableIndexes.join(",")]);

  const avgConfidence = useMemo(() => {
    if (changeSet.perOpConfidence.length === 0) return 0;
    const sum = changeSet.perOpConfidence.reduce((s, n) => s + n, 0);
    return Math.round((sum / changeSet.perOpConfidence.length) * 100);
  }, [changeSet.perOpConfidence]);

  const selectedNodeCount = selected.filter((idx) => changeSet.ops[idx]?.op === "add_node").length;
  const selectedEdgeCount = selected.filter((idx) => changeSet.ops[idx]?.op !== "add_node").length;

  const setOverride = (idx: number, patch: GraphOpOverride) => {
    onOverridesChange({
      ...overrides,
      [idx]: { ...(overrides[idx] ?? {}), ...patch },
    });
  };

  const toggleIndex = (idx: number) => {
    setSelected((prev) => (prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx]));
  };

  async function handleApply(acknowledgeNewWarnings = false) {
    if (selected.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const relevantOverrides: Record<number, GraphOpOverride> = {};
      for (const idx of selected) {
        if (overrides[idx] && Object.keys(overrides[idx]!).length > 0) {
          relevantOverrides[idx] = overrides[idx]!;
        }
      }
      const res = await rossyApi.applyGraphChangeSet(changeSet.id, {
        acceptedOpIndexes: selected,
        ...(Object.keys(relevantOverrides).length > 0 ? { opOverrides: relevantOverrides } : {}),
        ...(acknowledgeNewWarnings ? { acknowledgeNewWarnings: true } : {}),
      });
      setNewWarnings(null);
      onApplied({
        changeSetId: changeSet.id,
        batchId: res.batchId,
        createdCount: res.createdNodes.length,
        awaitingCount: res.awaitingOps.length,
      });
    } catch (err) {
      const e = err as Error & { code?: string; details?: { newWarnings?: GraphOpValidationIssue[] } };
      if (e.code === "new_since_proposal" && Array.isArray(e.details?.newWarnings)) {
        setNewWarnings(e.details.newWarnings);
      } else {
        onToast(e.message || "确认落图失败");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReject() {
    if (submitting) return;
    setSubmitting(true);
    try {
      await rossyApi.rejectGraphChangeSet(changeSet.id, {
        ...(actionableIndexes.length > 0 ? { opIndexes: actionableIndexes } : {}),
      });
      onToast("已拒绝该建图提案");
      onRejected();
    } catch (err) {
      onToast(err instanceof Error ? err.message : "拒绝失败");
    } finally {
      setSubmitting(false);
    }
  }

  const nodeEntries = changeSet.ops
    .map((op, idx) => ({ op, idx }))
    .filter((e): e is { op: Extract<GraphOp, { op: "add_node" }>; idx: number } => e.op.op === "add_node");

  const edgeEntries = changeSet.ops
    .map((op, idx) => ({ op, idx }))
    .filter((e) => e.op.op !== "add_node");

  const missingApproverLabel = (idx: number): string | null => {
    const appr = changeSet.approvals.find((a) => a.opIndex === idx);
    if (!appr) return null;
    const needed: string[] = [];
    appr.requiredApproverGroups.forEach((group, gIdx) => {
      if (appr.satisfiedGroupIndexes.includes(gIdx)) return;
      if (!isAdmin && !group.includes(currentMemberId)) {
        needed.push(group.map(memberName).join("/"));
      }
    });
    return needed.length > 0 ? `需 ${needed.join("、")} 确认` : null;
  };

  return (
    <aside
      className="flex h-full w-full min-w-[360px] flex-col border-l border-ghost/40 bg-surface"
      data-testid="graph-changeset-review-panel"
    >
      {/* Drafting Cobalt Blueprint Header */}
      <div className="border-b border-ghost/30 bg-ghost-soft/55 px-5 py-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-caption font-semibold text-ghost">
              <span className="inline-flex items-center gap-1 rounded-tag border border-dashed border-ghost/55 bg-surface px-1.5 py-0.5">
                <Layers className="h-3 w-3 shrink-0" />
                <span>AI 建图提案</span>
              </span>
              <span className="font-mono font-normal text-ink-2 tabular-nums">
                置信度 {avgConfidence}%
              </span>
            </div>
            <div className="mt-2 text-section font-semibold tracking-tight text-ink">
              {changeSet.summary}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-caption text-ink-2">
              <DyadBadge
                memberId={changeSet.proposedByMemberId}
                memberName={memberName(changeSet.proposedByMemberId)}
                agent={proposerAgent ?? null}
                size="xs"
                showLabel
              />
              <span className="text-ink-3">{sourceLabel(changeSet, snapshot)}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-btn p-1 text-ink-2 hover:bg-surface hover:text-ink"
            aria-label="关闭建图提案预览"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-2.5 font-mono text-caption text-ghost">
          未经本人确认不会写入正式图 · 支持按条勾选与撤销
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {newWarnings && newWarnings.length > 0 && (
          <div className="rounded-card border border-wait/45 bg-wait-soft p-3 text-caption text-wait">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>提案后项目中出现了新的相似节点</span>
            </div>
            <ul className="mt-1.5 space-y-1">
              {newWarnings.map((w, i) => (
                <li key={i}>{w.message}</li>
              ))}
            </ul>
            <div className="mt-2.5 flex gap-2">
              <button
                type="button"
                onClick={() => void handleApply(true)}
                className="rounded-btn bg-ghost px-2.5 py-1 text-caption font-medium text-accent-fg hover:opacity-90"
              >
                仍继续落图
              </button>
              <button
                type="button"
                onClick={() => setNewWarnings(null)}
                className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption text-ink-2 hover:bg-hover"
              >
                返回调整
              </button>
            </div>
          </div>
        )}

        {/* Nodes section */}
        {nodeEntries.length > 0 && (
          <div>
            <div className="mb-1 flex items-center justify-between border-b border-ghost/45 pb-1.5 font-mono text-caption font-semibold text-ghost tabular-nums">
              <span>01 拟新增节点</span>
              <span>+{nodeEntries.length} OP</span>
            </div>
            <div className="divide-y divide-rule">
              {nodeEntries.map(({ op, idx }) => {
                const st = changeSet.opStates[idx];
                const ovr = overrides[idx] ?? {};
                const canAct = actionableIndexes.includes(idx);
                const checked = selected.includes(idx);
                const appr = changeSet.approvals.find((a) => a.opIndex === idx);
                const lockedPartial = Boolean(appr && appr.satisfiedGroupIndexes.length > 0);
                const issues = changeSet.validationIssues.filter((i) => i.opIndex === idx);
                const dupIssue = issues.find((i) => i.code === "duplicate_node" && i.suggestedExistingNodeId);
                const missingGrounding = issues.find((i) => i.code === "missing_grounding");
                const otherNeeded = missingApproverLabel(idx);
                const effectiveTitle = ovr.title ?? op.title;
                const effectiveTrack = ovr.track ?? op.track;
                const effectivePriority = ovr.priority ?? op.priority ?? "P2";
                const effectiveReuse =
                  ovr.reuseExistingNodeId !== undefined
                    ? ovr.reuseExistingNodeId ?? undefined
                    : op.reuseExistingNodeId;
                const effectiveOwners = ovr.suggestedOwnerMemberIds ?? op.suggestedOwnerMemberIds ?? [];

                return (
                  <div
                    key={idx}
                    className={`py-3 ${
                      st === "applied"
                        ? "rounded-tag bg-done-soft/50 px-2"
                        : st === "invalid" || st === "rejected"
                          ? "opacity-60"
                          : ""
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!canAct}
                        onChange={() => toggleIndex(idx)}
                        className="mt-1 h-3.5 w-3.5 accent-ghost"
                      />
                      <div className="min-w-0 flex-1 space-y-1.5">
                        {effectiveReuse ? (
                          <div className="flex items-center justify-between gap-2 text-body font-medium text-ink">
                            <span className="truncate">复用：{refTitle(effectiveReuse)}</span>
                            {canAct && !lockedPartial && (
                              <button
                                type="button"
                                onClick={() => setOverride(idx, { reuseExistingNodeId: null })}
                                className="shrink-0 text-caption text-ghost underline hover:opacity-80"
                              >
                                改回新建
                              </button>
                            )}
                          </div>
                        ) : (
                          <input
                            type="text"
                            value={effectiveTitle}
                            disabled={!canAct || lockedPartial}
                            onChange={(e) => setOverride(idx, { title: e.target.value })}
                            className="w-full rounded-btn border border-dashed border-ghost/45 bg-ghost-soft/25 px-2 py-1 text-body font-medium text-ink focus:border-ghost focus:bg-surface focus:outline-none disabled:border-transparent disabled:bg-transparent"
                          />
                        )}

                        <div className="flex flex-wrap items-center gap-1.5 text-caption">
                          <button
                            type="button"
                            disabled={!canAct || lockedPartial || Boolean(effectiveReuse)}
                            onClick={() =>
                              setOverride(idx, {
                                track: (effectiveTrack === "engineering" ? "general" : "engineering") as ProjectTrack,
                              })
                            }
                            className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 text-ink-2 hover:bg-hover disabled:opacity-60"
                          >
                            {effectiveTrack === "engineering" ? "研发" : "非研发"}
                          </button>

                          <select
                            value={effectivePriority}
                            disabled={!canAct || lockedPartial || Boolean(effectiveReuse)}
                            onChange={(e) =>
                              setOverride(idx, { priority: e.target.value as PriorityLevel })
                            }
                            className="rounded-tag border border-rule bg-paper px-1.5 py-0.5 font-mono text-caption text-ink-2"
                          >
                            {(["P0", "P1", "P2", "P3"] as PriorityLevel[]).map((p) => (
                              <option key={p} value={p}>
                                {p}
                              </option>
                            ))}
                          </select>

                          <select
                            value={effectiveOwners[0] ?? ""}
                            disabled={!canAct || lockedPartial || Boolean(effectiveReuse)}
                            onChange={(e) =>
                              setOverride(idx, {
                                suggestedOwnerMemberIds: e.target.value ? [e.target.value] : [],
                              })
                            }
                            className="max-w-[136px] rounded-tag border border-rule bg-paper px-1.5 py-0.5 text-caption text-ink-2"
                          >
                            <option value="">待分诊</option>
                            {snapshot.members.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.id === currentMemberId ? `${m.displayName}（本人）` : `待 ${m.displayName} 认领`}
                              </option>
                            ))}
                          </select>

                          {st === "applied" && (
                            <span className="inline-flex items-center gap-0.5 rounded-tag bg-done-soft px-1.5 py-0.5 font-medium text-done">
                              <Check className="h-3 w-3" /> 已落图
                            </span>
                          )}
                          {otherNeeded && st !== "applied" && (
                            <span className="rounded-tag bg-wait-soft px-1.5 py-0.5 text-wait">
                              {otherNeeded}
                            </span>
                          )}
                        </div>

                        {op.quote && (
                          <div className="border-t border-rule/70 pt-1 text-caption text-ink-2">
                            依据：{op.quote}
                          </div>
                        )}

                        {dupIssue && !effectiveReuse && (
                          <div className="flex items-center justify-between gap-2 rounded-tag bg-wait-soft px-2 py-1 text-caption text-wait">
                            <span className="truncate">{dupIssue.message}</span>
                            {canAct && !lockedPartial && (
                              <button
                                type="button"
                                onClick={() =>
                                  setOverride(idx, {
                                    reuseExistingNodeId: dupIssue.suggestedExistingNodeId ?? null,
                                  })
                                }
                                className="shrink-0 font-medium underline"
                              >
                                改为复用
                              </button>
                            )}
                          </div>
                        )}

                        {missingGrounding && (
                          <div className="text-caption text-wait">无来源依据，请核对必要性</div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Edges & parent links section */}
        {edgeEntries.length > 0 && (
          <div>
            <div className="mb-1 flex items-center justify-between border-b border-ghost/45 pb-1.5 font-mono text-caption font-semibold text-ghost tabular-nums">
              <span>02 拟建立依赖</span>
              <span>+{edgeEntries.length} LINK</span>
            </div>
            <div className="divide-y divide-rule">
              {edgeEntries.map(({ op, idx }) => {
                const st = changeSet.opStates[idx];
                const ovr = overrides[idx] ?? {};
                const canAct = actionableIndexes.includes(idx);
                const checked = selected.includes(idx);
                const appr = changeSet.approvals.find((a) => a.opIndex === idx);
                const lockedPartial = Boolean(appr && appr.satisfiedGroupIndexes.length > 0);
                const issues = changeSet.validationIssues.filter((i) => i.opIndex === idx);
                const otherNeeded = missingApproverLabel(idx);
                const effectiveKind =
                  op.op === "add_edge" ? (ovr.kind ?? op.kind) : op.op === "remove_edge" ? op.kind : undefined;

                return (
                  <div
                    key={idx}
                    className={`py-3 ${
                      st === "applied"
                        ? "rounded-tag bg-done-soft/50 px-2"
                        : st === "invalid" || st === "rejected"
                          ? "opacity-60"
                          : ""
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!canAct}
                        onChange={() => toggleIndex(idx)}
                        className="mt-1 h-3.5 w-3.5 accent-ghost"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        {op.op === "add_edge" && (
                          <>
                            <div className="flex flex-wrap items-center gap-1 text-body font-medium text-ink">
                              <span className="truncate">{refTitle(op.fromRef)}</span>
                              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-ghost" />
                              <span className="truncate">{refTitle(op.toRef)}</span>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 text-caption">
                              <span
                                className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 ${
                                  effectiveKind === "blocks"
                                    ? "bg-collide-soft text-collide"
                                    : "bg-ghost-soft text-ghost"
                                }`}
                              >
                                <Link2 className="h-3 w-3" />
                                {effectiveKind === "blocks" ? "硬依赖（阻塞）" : "软关联（参考）"}
                              </span>
                              {effectiveKind === "blocks" && canAct && !lockedPartial && (
                                <button
                                  type="button"
                                  onClick={() => setOverride(idx, { kind: "related" })}
                                  className="text-ghost underline hover:opacity-80"
                                >
                                  改为软关联
                                </button>
                              )}
                              {otherNeeded && st !== "applied" && (
                                <span className="rounded-tag bg-wait-soft px-1.5 py-0.5 text-wait">
                                  {otherNeeded}
                                </span>
                              )}
                              {st === "applied" && (
                                <span className="rounded-tag bg-done-soft px-1.5 py-0.5 text-done">
                                  已应用
                                </span>
                              )}
                            </div>
                            <div className="text-caption text-ink-2">{op.reason}</div>
                            {op.quote && (
                              <div className="border-t border-rule/70 pt-1 text-caption text-ink-2">
                                依据：{op.quote}
                              </div>
                            )}
                          </>
                        )}

                        {op.op === "link_parent" && (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1 text-body font-medium text-ink">
                              <GitBranch className="h-3.5 w-3.5 text-ghost" />
                              <span className="truncate">
                                挂载 {refTitle(op.childRef)} 至 {refTitle(op.parentRef)} 下
                              </span>
                            </div>
                            {otherNeeded && st !== "applied" && (
                              <span className="inline-block rounded-tag bg-wait-soft px-1.5 py-0.5 text-caption text-wait">
                                {otherNeeded}
                              </span>
                            )}
                          </div>
                        )}

                        {op.op === "remove_edge" && (
                          <div className="text-body text-ink">
                            移除{op.kind === "blocks" ? "硬依赖" : "软关联"}：{refTitle(op.fromNodeId)} →{" "}
                            {refTitle(op.toNodeId)}（{op.reason}）
                          </div>
                        )}

                        {issues.map((iss, i) => (
                          <div
                            key={i}
                            className={`text-caption ${
                              iss.severity === "error" ? "text-collide" : "text-wait"
                            }`}
                          >
                            {iss.message}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Drafting Cobalt Pinned Action Footer */}
      <div className="flex items-center gap-2 border-t border-ghost/30 bg-ghost-soft/35 px-5 py-3.5">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleReject()}
          className="rounded-btn border border-rule bg-surface px-3 py-1.5 text-body font-medium text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-50"
        >
          拒绝
        </button>
        <button
          type="button"
          disabled={submitting || selected.length === 0}
          onClick={() => void handleApply(false)}
          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-btn bg-ghost px-3.5 py-1.5 text-body font-semibold text-accent-fg transition-opacity hover:opacity-90 disabled:opacity-50"
          data-testid="confirm-graph-changeset-btn"
        >
          <span className="inline-flex h-4 w-4 items-center justify-center rounded-tag bg-surface text-ghost">
            <CornerDownLeft className="h-2.5 w-2.5" />
          </span>
          <span>
            {submitting
              ? "落图中..."
              : `确认落图（${selectedNodeCount} 节点 · ${selectedEdgeCount} 连线）`}
          </span>
        </button>
      </div>
    </aside>
  );
}
