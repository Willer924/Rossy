import { ArrowRight, Clock, Lock, X } from "lucide-react";
import { useState } from "react";
import { rossyApi } from "../api";
import type { PrivateDraft, ProjectSnapshot } from "../types";
import { AgentPill } from "./StatusBadge";

export function OwnerPreFlightPanel({
  snapshot,
  currentMemberId,
  onClose,
  onRefresh,
  onToast,
}: {
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  onClose: () => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const pendingDrafts = snapshot.ownerDrafts.filter((d) => d.status === "pending_owner");
  const [replyEdits, setReplyEdits] = useState<Record<string, string>>({});
  const [answerNotes, setAnswerNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;
  const agentOf = (id: string) => snapshot.agents.find((a) => a.id === id);

  async function handleApprove(draft: PrivateDraft) {
    setBusyId(draft.id);
    try {
      await rossyApi.decideDraft({
        draftId: draft.id,
        actorMemberId: currentMemberId,
        decision: "approve",
        editedReplyBody: replyEdits[draft.id] ?? draft.proposedReplyBody ?? "",
        ownerAnswerNote: answerNotes[draft.id] ?? "",
      });
      onToast(
        draft.proposedRequests.length > 0
          ? `已发布回复，并发出 ${draft.proposedRequests.length} 个请求`
          : "已发布回复",
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleDismiss(draft: PrivateDraft) {
    setBusyId(draft.id);
    try {
      await rossyApi.decideDraft({
        draftId: draft.id,
        actorMemberId: currentMemberId,
        decision: "dismiss",
      });
      onToast("已丢弃草稿");
      onRefresh();
    } catch (err) {
      // F13
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/30">
      <div className="flex h-full w-full max-w-xl flex-col border-l border-rule bg-paper shadow-modal">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-rule px-6 py-4">
          <div>
            <h2 className="text-title font-semibold text-ink">等你确认的草稿</h2>
            <p className="mt-0.5 inline-flex items-center gap-1.5 text-caption text-ink-2">
              <Lock className="h-3.5 w-3.5" />
              只有 {memberName(currentMemberId)} 能看到。队友和其他 Agent 都看不到。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="rounded-btn p-1.5 text-ink-2 hover:bg-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {pendingDrafts.length === 0 ? (
            <div className="py-16 text-center">
              <div className="text-section font-semibold text-ink">没有等你确认的草稿</div>
              <p className="mt-1.5 text-body text-ink-2">
                你的 Agent 起草回复后会出现在这里，确认前不会发出去。
              </p>
            </div>
          ) : (
            pendingDrafts.map((draft) => {
              const ag = agentOf(draft.agentId);
              const replyValue =
                replyEdits[draft.id] ?? draft.proposedReplyBody ?? "";
              const busy = busyId === draft.id;
              return (
                <div key={draft.id} className="rounded-card border border-rule bg-surface p-4">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-caption font-medium text-wait">
                      <Clock className="h-3.5 w-3.5" />
                      等你确认
                    </span>
                    <span className="text-caption text-ink-2">
                      {ag?.name ?? "Agent"} 代你起草，把握{" "}
                      <span className="tabular-nums">{Math.round(draft.confidence * 100)}%</span>
                      ，自评完成{" "}
                      <span className="tabular-nums">{draft.completionPercent ?? 0}%</span>
                    </span>
                  </div>
                  <div className="mb-3 text-body font-semibold text-ink">
                    {nodeTitle(draft.nodeId)}
                  </div>

                  {draft.evidence.length > 0 && (
                    <div className="mb-3 text-caption text-ink-2">
                      <div className="mb-1 font-medium text-ink-2">完成依据</div>
                      <ul className="list-inside list-disc space-y-0.5">
                        {draft.evidence.map((ev, i) => (
                          <li key={i}>{ev}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {draft.riskFlags.length > 0 && (
                    <div className="mb-3 rounded-tag border border-collide/40 px-3 py-2 text-caption font-medium text-collide">
                      有风险，发布前请确认：{draft.riskFlags.join("，")}
                    </div>
                  )}

                  {draft.questionsForOwner.length > 0 && (
                    <div className="mb-3 border-t border-rule pt-3">
                      <div className="mb-1.5 text-caption font-medium text-wait">
                        发布前需要你回答
                      </div>
                      <ul className="mb-2 list-inside list-disc space-y-1 text-section text-ink">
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
                        placeholder="你的回答会附在回复里"
                        className="w-full rounded-tag border border-rule bg-surface px-3 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
                      />
                    </div>
                  )}

                  <div className="mb-3">
                    <label className="mb-1.5 block text-caption text-ink-2">
                      回复内容，以 {memberName(draft.ownerMemberId)} 的名义发布，经{" "}
                      {ag?.name ?? draft.agentId}
                    </label>
                    <textarea
                      value={replyValue}
                      onChange={(e) =>
                        setReplyEdits((prev) => ({
                          ...prev,
                          [draft.id]: e.target.value,
                        }))
                      }
                      rows={3}
                      className="w-full rounded-tag border border-rule bg-sunken px-3 py-2 text-body text-ink outline-none focus:border-ink focus:bg-surface"
                    />
                  </div>

                  {draft.proposedRequests.length > 0 && (
                    <div className="mb-3 space-y-2">
                      <div className="text-caption text-ink-2">
                        发布时一起发出的请求（{draft.proposedRequests.length}）
                      </div>
                      {draft.proposedRequests.map((req, idx) => (
                        <div key={idx} className="border-l border-rule pl-3 text-caption">
                          <div className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
                            <ArrowRight className="h-3.5 w-3.5 text-ink-2" />
                            {req.title}
                            {req.targetMemberIds.length > 0 && (
                              <span className="font-normal text-ink-2">
                                发给 {req.targetMemberIds.map(memberName).join("、")}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 leading-relaxed text-ink-2">{req.body}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApprove(draft)}
                      className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-white hover:bg-ink-hover disabled:opacity-50"
                    >
                      {busy ? "正在发布…" : "发布"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDismiss(draft)}
                      className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken disabled:opacity-50"
                    >
                      丢弃
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
