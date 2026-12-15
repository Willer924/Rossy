import { ArrowRight, Check, CheckCircle2, Lock, Trash2, X } from "lucide-react";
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
      onToast("已确认发送！公开 Reply 与下游 Request 已自动推进项目进度。");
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
      onToast("已暂存忽略该草稿");
      onRefresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#1B1A18]/30 backdrop-blur-[2px]">
      <div className="flex h-full w-full max-w-xl flex-col border-l border-[#E5DFD3] bg-[#FAF9F5] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E5DFD3] bg-[#F6F4EE] px-6 py-4">
          <div>
            <div className="font-editorial flex items-center gap-2 text-base font-semibold text-[#1B1A18]">
              <Lock className="h-4 w-4 text-[#C96442]" />
              待确认草稿 · 仅 {memberName(currentMemberId)} 本人可见
            </div>
            <p className="mt-0.5 text-[11.5px] text-[#625E55]">
              服务端按身份严格隔离（非本人访问返回 403），其他队友和外部 Agent 均不可见。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[#625E55] hover:bg-[#EAE5DA] hover:text-[#1B1A18]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {pendingDrafts.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#DDD6C8] bg-white/70 p-12 text-center">
              <CheckCircle2 className="mx-auto mb-2.5 h-8 w-8 text-[#2D6A4F]/60" />
              <div className="font-editorial text-base font-semibold text-[#1B1A18]">
                当前没有待确认的草稿
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#625E55]">
                可在左下角切换身份（例如切换到「后端小王」）查看他的专属预检草稿，或在研发节点点击触发 Agent 完工汇报。
              </p>
            </div>
          ) : (
            pendingDrafts.map((draft) => {
              const ag = agentOf(draft.agentId);
              const replyValue =
                replyEdits[draft.id] ?? draft.proposedReplyBody ?? "";
              return (
                <div
                  key={draft.id}
                  className="rounded-[14px] border border-[#E5DFD3] border-l-[3px] border-l-[#C96442] bg-white p-5 shadow-[0_2px_8px_rgba(27,26,24,0.04)]"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {ag && <AgentPill kind={ag.kind} name={ag.name} />}
                      <span className="font-editorial text-sm font-semibold text-[#1B1A18]">
                        {nodeTitle(draft.nodeId)}
                      </span>
                    </div>
                    <span className="font-tech rounded-full bg-[#F2EFE7] px-2.5 py-0.5 text-[11px] text-[#625E55]">
                      自评 {draft.completionPercent ?? 0}% · 置信{" "}
                      {Math.round(draft.confidence * 100)}%
                    </span>
                  </div>

                  {draft.evidence.length > 0 && (
                    <div className="mb-3 rounded-lg bg-[#FAF9F5] px-3 py-2 text-[11.5px] text-[#625E55]">
                      <div className="mb-1 text-[10.5px] font-semibold text-[#938E82]">
                        客观完工证据
                      </div>
                      <ul className="list-inside list-disc space-y-0.5">
                        {draft.evidence.map((ev, i) => (
                          <li key={i}>{ev}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {draft.riskFlags.length > 0 && (
                    <div className="mb-3 rounded-lg bg-[#FCECEC] px-3 py-2 text-xs font-medium text-[#B83B3B]">
                      命中风险红线：{draft.riskFlags.join(", ")}
                    </div>
                  )}

                  {draft.questionsForOwner.length > 0 && (
                    <div className="mb-3.5 rounded-xl border border-[#F2DCBC] bg-[#FBF1DF]/70 p-3.5">
                      <div className="mb-1.5 text-xs font-semibold text-[#A86411]">
                        Agent 发前先向你确认：
                      </div>
                      <ul className="mb-2.5 list-inside list-disc space-y-1 text-xs leading-relaxed text-[#1B1A18]">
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
                        placeholder="输入你的确认答复（将自动附入正式回复）…"
                        className="w-full rounded-lg border border-[#E5DFD3] bg-white px-3 py-1.5 text-xs text-[#1B1A18] outline-none focus:border-[#C96442]"
                      />
                    </div>
                  )}

                  <div className="mb-3.5">
                    <label className="mb-1.5 block text-[11px] font-medium text-[#625E55]">
                      拟公开发布的 Reply（署名：{memberName(draft.ownerMemberId)} · via{" "}
                      {ag?.name ?? draft.agentId}）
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
                      className="w-full rounded-lg border border-[#E5DFD3] bg-[#FAF9F5] px-3 py-2 text-xs leading-relaxed text-[#1B1A18] outline-none focus:border-[#C96442] focus:bg-white"
                    />
                  </div>

                  {draft.proposedRequests.length > 0 && (
                    <div className="mb-4 space-y-2">
                      <div className="text-[11px] font-medium text-[#625E55]">
                        拟顺带发起的下游 Request（{draft.proposedRequests.length}）
                      </div>
                      {draft.proposedRequests.map((req, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-[#E5DFD3] bg-[#F6F4EE] p-3 text-xs"
                        >
                          <div className="flex items-center gap-1.5 font-semibold text-[#1B1A18]">
                            <ArrowRight className="h-3.5 w-3.5 text-[#C96442]" />
                            {req.title}
                            {req.targetMemberIds.length > 0 && (
                              <span className="font-normal text-[#625E55]">
                                → {req.targetMemberIds.map(memberName).join("、")}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 leading-relaxed text-[#625E55]">{req.body}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={busyId === draft.id}
                      onClick={() => void handleDismiss(draft)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-white px-3 py-1.5 text-xs font-medium text-[#625E55] hover:bg-[#F3F0E8]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      暂不发送
                    </button>
                    <button
                      type="button"
                      disabled={busyId === draft.id}
                      onClick={() => void handleApprove(draft)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#C96442] px-4 py-1.5 text-xs font-medium text-white hover:bg-[#B55535] disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      {busyId === draft.id ? "发布中..." : "确认并一并发送"}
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
