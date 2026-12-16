import {
  AlertTriangle,
  ArrowRight,
  Check,
  Clock,
  HelpCircle,
  Lock,
  MessageSquare,
} from "lucide-react";
import { useMemo, useState } from "react";
import { rossyApi } from "../api";
import type {
  PrivateDraft,
  ProjectSnapshot,
  ThreadItem,
  UnifiedElicitation,
} from "../types";
import { formatRelativeTime } from "../utils/workflow";
import { Avatar, IdentityDot } from "./Identity";
import { PriorityBadge } from "./StatusBadge";

type InboxFilter = "all" | "requests" | "elicitations" | "drafts";

export function InboxView({
  snapshot,
  currentMemberId,
  isItemRead,
  onMarkItemRead,
  onToggleItemRead,
  onOpenNode,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  isItemRead: (itemKey: string, fingerprint: string) => boolean;
  onMarkItemRead: (itemKey: string, fingerprint: string) => void;
  onToggleItemRead: (itemKey: string, fingerprint: string) => void;
  onOpenNode: (nodeId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const [filterTab, setFilterTab] = useState<InboxFilter>("all");
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Draft inline edit state
  const [replyEdits, setReplyEdits] = useState<Record<string, string>>({});
  const [answerNotes, setAnswerNotes] = useState<Record<string, string>>({});

  // Request inline quick-reply state
  const [replyingReqId, setReplyingReqId] = useState<string | null>(null);
  const [quickReplyText, setQuickReplyText] = useState("");

  // Elicitation manual assignee picker state
  const [manualAssignMap, setManualAssignMap] = useState<Record<string, string>>({});

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeOf = (id: string) => snapshot.nodes.find((n) => n.id === id);
  const agentOf = (id?: string) => snapshot.agents.find((a) => a.id === id);

  const pendingDrafts = useMemo(
    () => snapshot.ownerDrafts.filter((d) => d.status === "pending_owner"),
    [snapshot.ownerDrafts],
  );
  const openElicitations = useMemo(
    () => snapshot.elicitations.filter((e) => e.status === "open"),
    [snapshot.elicitations],
  );
  const incomingRequests = useMemo(
    () =>
      snapshot.threadItems
        .filter(
          (ti) =>
            ti.kind === "request" &&
            ti.request?.status !== "resolved" &&
            (ti.request?.targetMemberIds ?? []).includes(currentMemberId),
        )
        .sort((a, b) => {
          const aBlock = a.request?.blocking ? 1 : 0;
          const bBlock = b.request?.blocking ? 1 : 0;
          if (aBlock !== bBlock) return bBlock - aBlock;
          return b.createdAt.localeCompare(a.createdAt);
        }),
    [snapshot.threadItems, currentMemberId],
  );

  const visibleDrafts = useMemo(() => {
    if (filterTab !== "all" && filterTab !== "drafts") return [];
    if (!onlyUnread) return pendingDrafts;
    return pendingDrafts.filter((d) => !isItemRead(`draft:${d.id}`, d.createdAt));
  }, [filterTab, onlyUnread, pendingDrafts, isItemRead]);

  const visibleElicitations = useMemo(() => {
    if (filterTab !== "all" && filterTab !== "elicitations") return [];
    if (!onlyUnread) return openElicitations;
    return openElicitations.filter((e) => !isItemRead(`el:${e.id}`, e.createdAt));
  }, [filterTab, onlyUnread, openElicitations, isItemRead]);

  const visibleRequests = useMemo(() => {
    if (filterTab !== "all" && filterTab !== "requests") return [];
    if (!onlyUnread) return incomingRequests;
    return incomingRequests.filter((r) => !isItemRead(`req:${r.id}`, r.createdAt));
  }, [filterTab, onlyUnread, incomingRequests, isItemRead]);

  const totalCount =
    pendingDrafts.length + openElicitations.length + incomingRequests.length;
  const visibleTotal =
    visibleDrafts.length + visibleElicitations.length + visibleRequests.length;

  async function handleApproveDraft(draft: PrivateDraft) {
    setBusyKey(`draft:${draft.id}`);
    try {
      await rossyApi.decideDraft({
        draftId: draft.id,
        actorMemberId: currentMemberId,
        decision: "approve",
        editedReplyBody: replyEdits[draft.id] ?? draft.proposedReplyBody ?? "",
        ownerAnswerNote: answerNotes[draft.id] ?? "",
      });
      onMarkItemRead(`draft:${draft.id}`, draft.createdAt);
      onToast(
        draft.proposedRequests.length > 0
          ? `已发布回复，并发出 ${draft.proposedRequests.length} 条后续请求`
          : "已发布回复",
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDismissDraft(draft: PrivateDraft) {
    setBusyKey(`draft:${draft.id}`);
    try {
      await rossyApi.decideDraft({
        draftId: draft.id,
        actorMemberId: currentMemberId,
        decision: "dismiss",
      });
      onToast("已丢弃草稿");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleResolveSplit(el: UnifiedElicitation) {
    setBusyKey(`el:${el.id}`);
    try {
      await rossyApi.resolveElicitation({
        elicitationId: el.id,
        resolvedByMemberId: currentMemberId,
        splitPlan: el.candidates.map((c) => ({
          memberId: c.memberId,
          scope: c.suggestedScope || c.reason,
        })),
      });
      onMarkItemRead(`el:${el.id}`, el.createdAt);
      onToast(`已拆分指派给 ${el.candidates.length} 位成员`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleResolveSingle(el: UnifiedElicitation, memberId: string) {
    if (!memberId) return;
    setBusyKey(`el:${el.id}`);
    try {
      await rossyApi.resolveElicitation({
        elicitationId: el.id,
        resolvedByMemberId: currentMemberId,
        assignedMemberIds: [memberId],
      });
      onMarkItemRead(`el:${el.id}`, el.createdAt);
      onToast(`已指派给 ${memberName(memberId)}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleQuickReplyRequest(req: ThreadItem) {
    const body = quickReplyText.trim();
    if (!body) return;
    setBusyKey(`req:${req.id}`);
    try {
      await rossyApi.addComment(req.nodeId, currentMemberId, body);
      onMarkItemRead(`req:${req.id}`, req.createdAt);
      setQuickReplyText("");
      setReplyingReqId(null);
      onToast("已回复");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  const tabs: Array<{ id: InboxFilter; label: string; count: number }> = [
    { id: "all", label: "全部", count: totalCount },
    { id: "requests", label: "发给我的请求", count: incomingRequests.length },
    { id: "elicitations", label: "分工待确认", count: openElicitations.length },
    { id: "drafts", label: "待确认草稿", count: pendingDrafts.length },
  ];

  return (
    <div className="h-full overflow-y-auto bg-paper p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        {/* Filter bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule">
          <div role="tablist" className="flex flex-wrap gap-5 text-body">
            {tabs.map((t) => {
              const active = filterTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilterTab(t.id)}
                  className={`-mb-px inline-flex items-center gap-1.5 border-b-2 pb-2.5 ${
                    active
                      ? "border-ink font-medium text-ink"
                      : "border-transparent text-ink-2 hover:text-ink"
                  }`}
                >
                  <span>{t.label}</span>
                  <span
                    className={`tabular-nums text-caption ${
                      active ? "text-ink" : t.count > 0 ? "text-wait" : "text-ink-3"
                    }`}
                  >
                    {t.count}
                  </span>
                </button>
              );
            })}
          </div>

          {totalCount > 0 && (
            <button
              type="button"
              aria-pressed={onlyUnread}
              onClick={() => setOnlyUnread((v) => !v)}
              className={`mb-2 rounded-tag border px-2.5 py-0.5 text-caption font-medium ${
                onlyUnread
                  ? "border-ink bg-surface text-ink"
                  : "border-rule bg-surface text-ink-2 hover:border-rule-strong hover:text-ink"
              }`}
            >
              只看未读
            </button>
          )}
        </div>

        {/* Empty state */}
        {visibleTotal === 0 ? (
          <div className="py-20 text-center">
            <div className="text-section font-semibold text-ink">
              {totalCount === 0
                ? "所有待办已清空"
                : onlyUnread
                  ? "没有未读项"
                  : "该分类下暂无待处理事项"}
            </div>
            <p className="mt-1.5 text-body text-ink-2">
              {totalCount === 0
                ? "发给你的请求、分工确认和 Agent 草稿会统一汇集在这里"
                : "切换上方分类或关闭未读筛选查看其他内容"}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* 1. Pending owner drafts */}
            {visibleDrafts.length > 0 && (
              <section className="space-y-3">
                {filterTab === "all" && (
                  <h3 className="text-section font-semibold text-ink">
                    待确认草稿（{visibleDrafts.length}）
                  </h3>
                )}
                {visibleDrafts.map((draft) => {
                  const ag = agentOf(draft.agentId);
                  const dn = nodeOf(draft.nodeId);
                  const readKey = `draft:${draft.id}`;
                  const readFp = draft.createdAt;
                  const read = isItemRead(readKey, readFp);
                  const busy = busyKey === readKey;
                  const replyValue = replyEdits[draft.id] ?? draft.proposedReplyBody ?? "";
                  return (
                    <div
                      key={draft.id}
                      className="rounded-card border border-rule bg-surface p-4"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-caption">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 font-medium text-wait">
                            <Lock className="h-3.5 w-3.5" />
                            仅你可见
                          </span>
                          <span className="text-ink-2">
                            {ag?.name ?? "Agent"} 代你起草，把握{" "}
                            <span className="tabular-nums">
                              {Math.round(draft.confidence * 100)}%
                            </span>
                            ，自评完成{" "}
                            <span className="tabular-nums">
                              {draft.completionPercent ?? 0}%
                            </span>
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onToggleItemRead(readKey, readFp)}
                            className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 hover:bg-sunken ${
                              read ? "text-ink-3" : "font-medium text-ink"
                            }`}
                            title={read ? "标为未读" : "标为已读"}
                          >
                            {!read && <span className="h-1.5 w-1.5 rounded-full bg-ink" />}
                            {read ? "已读" : "未读"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onMarkItemRead(readKey, readFp);
                              onOpenNode(draft.nodeId);
                            }}
                            className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                          >
                            定位节点
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="mb-2 text-section font-semibold text-ink">
                        {dn?.title ?? draft.nodeId}
                      </div>

                      {draft.evidence.length > 0 && (
                        <ul className="mb-3 space-y-0.5 text-caption text-ink-2">
                          {draft.evidence.map((ev, i) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-done" />
                              <span>{ev}</span>
                            </li>
                          ))}
                        </ul>
                      )}

                      {draft.riskFlags.length > 0 && (
                        <div className="mb-3 rounded-tag border border-collide/40 px-3 py-1.5 text-caption font-medium text-collide">
                          风险提示：{draft.riskFlags.join("、")}
                        </div>
                      )}

                      {draft.questionsForOwner.length > 0 && (
                        <div className="mb-3 border-t border-rule pt-3">
                          <div className="mb-1 text-caption font-medium text-wait">
                            发布前确认
                          </div>
                          <ul className="mb-2 list-inside list-disc space-y-0.5 text-body text-ink">
                            {draft.questionsForOwner.map((q, idx) => (
                              <li key={idx}>{q}</li>
                            ))}
                          </ul>
                          <input
                            value={answerNotes[draft.id] ?? ""}
                            onChange={(e) =>
                              setAnswerNotes((prev) => ({
                                ...prev,
                                [draft.id]: e.target.value,
                              }))
                            }
                            placeholder="补充说明（可选，会附在回复中）"
                            className="w-full rounded-tag border border-rule bg-paper px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                          />
                        </div>
                      )}

                      <textarea
                        rows={3}
                        value={replyValue}
                        onChange={(e) =>
                          setReplyEdits((prev) => ({
                            ...prev,
                            [draft.id]: e.target.value,
                          }))
                        }
                        className="w-full rounded-tag border border-rule bg-paper px-3 py-2 text-body text-ink outline-none focus:border-ink"
                      />

                      {draft.proposedRequests.length > 0 && (
                        <div className="mt-2.5 space-y-1 text-caption text-ink-2">
                          <div className="font-medium">
                            同时发出 {draft.proposedRequests.length} 条后续请求
                          </div>
                          {draft.proposedRequests.map((pr, idx) => (
                            <div
                              key={idx}
                              className="rounded-tag bg-sunken px-2.5 py-1.5 text-ink"
                            >
                              {pr.body}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="mt-3 flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleApproveDraft(draft)}
                          className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                        >
                          {busy ? "发布中…" : "确认并发布"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDismissDraft(draft)}
                          className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink-2 hover:bg-sunken hover:text-ink disabled:opacity-50"
                        >
                          丢弃
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {/* 2. Incoming requests addressed to me */}
            {visibleRequests.length > 0 && (
              <section className="space-y-3">
                {filterTab === "all" && (
                  <h3 className="text-section font-semibold text-ink">
                    发给我的请求（{visibleRequests.length}）
                  </h3>
                )}
                {visibleRequests.map((req) => {
                  const rn = nodeOf(req.nodeId);
                  const isConflict = /^(?:文件冲突：|\u3010文件冲突\u3011)/.test(req.body);
                  const isBlocking = Boolean(req.request?.blocking);
                  const otherTargets = (req.request?.targetMemberIds ?? [])
                    .filter((id) => id !== currentMemberId && id !== req.authorMemberId)
                    .map(memberName);
                  const readKey = `req:${req.id}`;
                  const readFp = req.createdAt;
                  const read = isItemRead(readKey, readFp);
                  const busy = busyKey === readKey;
                  const isReplying = replyingReqId === req.id;

                  return (
                    <div
                      key={req.id}
                      className={`rounded-card border bg-surface p-4 ${
                        isBlocking ? "border-collide" : "border-rule"
                      }`}
                    >
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-caption">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center gap-1.5 font-medium ${
                              isBlocking ? "text-collide" : "text-wait"
                            }`}
                          >
                            {isBlocking ? (
                              <AlertTriangle className="h-3.5 w-3.5" />
                            ) : (
                              <Clock className="h-3.5 w-3.5" />
                            )}
                            {isConflict ? "文件冲突" : isBlocking ? "阻塞请求" : "待你回复"}
                          </span>
                          {req.request?.priority && (
                            <PriorityBadge priority={req.request.priority} />
                          )}
                          <span className="inline-flex items-center gap-1.5 text-ink-2">
                            <Avatar
                              memberId={req.authorMemberId}
                              name={memberName(req.authorMemberId)}
                              size={16}
                            />
                            {memberName(req.authorMemberId)}
                          </span>
                          <span className="text-ink-3">{formatRelativeTime(req.createdAt)}</span>
                          {otherTargets.length > 0 && (
                            <span className="text-ink-3">
                              抄送 {otherTargets.join("、")}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onToggleItemRead(readKey, readFp)}
                            className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 hover:bg-sunken ${
                              read ? "text-ink-3" : "font-medium text-ink"
                            }`}
                            title={read ? "标为未读" : "标为已读"}
                          >
                            {!read && <span className="h-1.5 w-1.5 rounded-full bg-ink" />}
                            {read ? "已读" : "未读"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onMarkItemRead(readKey, readFp);
                              onOpenNode(req.nodeId);
                            }}
                            className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                          >
                            定位节点
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="text-body font-semibold text-ink">
                        {rn?.title ?? req.nodeId}
                      </div>
                      <p className="mt-1 whitespace-pre-wrap text-body text-ink-2">{req.body}</p>

                      {isReplying ? (
                        <div className="mt-3 flex items-end gap-2">
                          <textarea
                            rows={2}
                            autoFocus
                            value={quickReplyText}
                            onChange={(e) => setQuickReplyText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                                e.preventDefault();
                                void handleQuickReplyRequest(req);
                              }
                            }}
                            placeholder="输入回复内容（⌘+回车发送）"
                            className="min-w-0 flex-1 resize-none rounded-tag border border-rule bg-paper px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                          />
                          <button
                            type="button"
                            disabled={busy || !quickReplyText.trim()}
                            onClick={() => void handleQuickReplyRequest(req)}
                            className="shrink-0 rounded-btn bg-ink px-3 py-1.5 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                          >
                            发送
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setReplyingReqId(null);
                              setQuickReplyText("");
                            }}
                            className="shrink-0 rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-body text-ink-2 hover:bg-sunken hover:text-ink"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <div className="mt-3 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              onMarkItemRead(readKey, readFp);
                              setReplyingReqId(req.id);
                              setQuickReplyText("");
                            }}
                            className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover"
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            快速回复
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onMarkItemRead(readKey, readFp);
                              onOpenNode(req.nodeId);
                            }}
                            className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken"
                          >
                            查看完整讨论
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            )}

            {/* 3. Open elicitations (ownership confirmation) */}
            {visibleElicitations.length > 0 && (
              <section className="space-y-3">
                {filterTab === "all" && (
                  <h3 className="text-section font-semibold text-ink">
                    分工待确认（{visibleElicitations.length}）
                  </h3>
                )}
                {visibleElicitations.map((el) => {
                  const en = nodeOf(el.nodeId);
                  const readKey = `el:${el.id}`;
                  const readFp = el.createdAt;
                  const read = isItemRead(readKey, readFp);
                  const busy = busyKey === readKey;
                  const manualPick = manualAssignMap[el.id] ?? "";

                  return (
                    <div
                      key={el.id}
                      className="rounded-card border border-rule bg-surface p-4"
                    >
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-caption">
                        <div className="flex items-center gap-2">
                          <span className="inline-flex items-center gap-1.5 font-medium text-wait">
                            <HelpCircle className="h-3.5 w-3.5" />
                            分工待确认
                          </span>
                          <span className="text-ink-3">{formatRelativeTime(el.createdAt)}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onToggleItemRead(readKey, readFp)}
                            className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 hover:bg-sunken ${
                              read ? "text-ink-3" : "font-medium text-ink"
                            }`}
                            title={read ? "标为未读" : "标为已读"}
                          >
                            {!read && <span className="h-1.5 w-1.5 rounded-full bg-ink" />}
                            {read ? "已读" : "未读"}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onMarkItemRead(readKey, readFp);
                              onOpenNode(el.nodeId);
                            }}
                            className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
                          >
                            定位节点
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="text-body font-semibold text-ink">
                        {en?.title ?? el.nodeId}
                      </div>
                      <p className="mt-1 text-body text-ink-2">{el.question}</p>

                      {el.candidates.length > 0 && (
                        <div className="mt-3 divide-y divide-rule border-y border-rule">
                          {el.candidates.map((c) => (
                            <div
                              key={`${c.memberId}_${c.agentId ?? ""}`}
                              className="flex items-center justify-between gap-3 py-2 text-body"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <IdentityDot memberId={c.memberId} />
                                <span className="shrink-0 font-medium text-ink">
                                  {memberName(c.memberId)}
                                </span>
                                <span className="truncate text-caption text-ink-2">
                                  {c.suggestedScope || c.reason}
                                </span>
                              </div>
                              <div className="flex shrink-0 items-center gap-2">
                                <span className="font-mono text-caption text-ink-3">
                                  {Math.round(c.confidence * 100)}%
                                </span>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleResolveSingle(el, c.memberId)}
                                  className="rounded-btn border border-rule bg-surface px-2 py-0.5 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
                                >
                                  只给 {memberName(c.memberId)}
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {el.offlineHints.length > 0 && (
                        <div className="mt-2 text-caption text-ink-3">
                          离线提示：{el.offlineHints.map((h) => h.reason).join("；")}
                        </div>
                      )}

                      <div className="mt-3 flex flex-wrap items-center gap-2">
                        {el.candidates.length > 1 && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveSplit(el)}
                            className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                          >
                            按建议分给 {el.candidates.length} 人
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleResolveSingle(el, currentMemberId)}
                          className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken disabled:opacity-50"
                        >
                          我来做
                        </button>
                        <div className="ml-auto flex items-center gap-1.5">
                          <select
                            value={manualPick}
                            onChange={(e) =>
                              setManualAssignMap((prev) => ({
                                ...prev,
                                [el.id]: e.target.value,
                              }))
                            }
                            aria-label="指定其他负责人"
                            className="rounded-tag border border-rule bg-surface px-2 py-1 text-caption text-ink outline-none focus:border-ink"
                          >
                            <option value="">指派给其他人…</option>
                            {snapshot.members.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.displayName}
                              </option>
                            ))}
                          </select>
                          {manualPick && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleResolveSingle(el, manualPick)}
                              className="rounded-btn bg-ink px-2.5 py-1 text-caption font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                            >
                              确认
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
