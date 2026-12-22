import { ArrowRight, BookOpen, Clock, Lock } from "lucide-react";
import { useState } from "react";
import { rossyApi } from "../../api";
import type { PrivateDraft, ProjectSnapshot } from "../../types";

/**
 * Single canonical Private Pre-Flight Draft card shared across Inbox and detail flows.
 * Enforces B-10: drafts with questionsForOwner cannot be published until answered.
 */
export function DraftCard({
  draft,
  snapshot,
  currentMemberId,
  unread,
  onToggleRead,
  onMarkRead,
  onOpenNode,
  onRefresh,
  onToast,
}: {
  draft: PrivateDraft;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  unread?: boolean;
  onToggleRead?: () => void;
  onMarkRead?: () => void;
  onOpenNode?: (nodeId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const [replyBody, setReplyBody] = useState(draft.proposedReplyBody ?? "");
  const [answerNote, setAnswerNote] = useState("");
  const [busy, setBusy] = useState(false);

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;
  const agent = snapshot.agents.find((a) => a.id === draft.agentId);

  const needsAnswer = draft.questionsForOwner.length > 0;
  const missingRequiredAnswer = needsAnswer && answerNote.trim().length === 0;

  async function handleApprove() {
    if (missingRequiredAnswer) {
      onToast("发布前请先回答 Agent 提出的问题");
      return;
    }
    setBusy(true);
    try {
      await rossyApi.decideDraft({
        draftId: draft.id,
        actorMemberId: currentMemberId,
        decision: "approve",
        editedReplyBody: replyBody,
        ...(answerNote.trim() ? { ownerAnswerNote: answerNote.trim() } : {}),
      });
      onMarkRead?.();
      onToast(
        draft.proposedRequests.length > 0
          ? `已发布回复，并发出 ${draft.proposedRequests.length} 个请求`
          : "已发布回复",
      );
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDismiss() {
    setBusy(true);
    try {
      await rossyApi.decideDraft({
        draftId: draft.id,
        actorMemberId: currentMemberId,
        decision: "dismiss",
      });
      onMarkRead?.();
      onToast("已丢弃草稿");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePromoteToLore() {
    const content = (answerNote.trim() || replyBody.trim()).slice(0, 1200);
    if (!content) {
      onToast("请先填写可沉淀的约定内容");
      return;
    }
    setBusy(true);
    try {
      await rossyApi.createProjectLore(snapshot.project.id, {
        title: `${nodeTitle(draft.nodeId)} · 审批约定`.slice(0, 100),
        body: content,
        category: "convention",
        sourceNodeId: draft.nodeId,
        sourceDraftId: draft.id,
        pinned: true,
      });
      onToast("已沉淀为项目团队约定（Team Lore），所有异构 Agent 将自动对齐");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={`rounded-card border bg-surface p-4 ${
        unread ? "border-rule-strong" : "border-rule"
      }`}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-caption">
        <div className="flex flex-wrap items-center gap-2">
          {onToggleRead && (
            <button
              type="button"
              onClick={onToggleRead}
              className={`inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium ${
                unread
                  ? "bg-wait-soft text-wait"
                  : "text-ink-3 hover:bg-sunken hover:text-ink-2"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  unread ? "bg-wait" : "bg-rule-strong"
                }`}
              />
              {unread ? "未读" : "已读"}
            </button>
          )}
          <span className="inline-flex items-center gap-1 font-medium text-wait">
            <Clock className="h-3.5 w-3.5" />
            待本人确认
          </span>
          <span className="inline-flex items-center gap-1 text-ink-3">
            <Lock className="h-3 w-3" />
            仅你可见
          </span>
          <span className="text-ink-2">
            {agent?.name ?? "Agent"} · 把握 {Math.round(draft.confidence * 100)}%
            {typeof draft.completionPercent === "number"
              ? ` · 完成 ${draft.completionPercent}%`
              : ""}
          </span>
        </div>
        {onOpenNode && (
          <button
            type="button"
            onClick={() => onOpenNode(draft.nodeId)}
            className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
          >
            查看节点
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="mb-2.5 text-body font-semibold text-ink">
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
        <div className="mb-3 rounded-tag border border-collide/40 bg-collide-soft px-3 py-1.5 text-caption font-medium text-collide">
          存在风险项，发布前请核对：{draft.riskFlags.join("、")}
        </div>
      )}

      {needsAnswer && (
        <div className="mb-3 rounded-tag border border-wait/30 bg-wait-soft/40 p-3">
          <div className="mb-1 text-caption font-medium text-wait">
            发布前需先回答（必填）
          </div>
          <ul className="mb-2 list-inside list-disc space-y-1 text-body text-ink">
            {draft.questionsForOwner.map((q, idx) => (
              <li key={idx}>{q}</li>
            ))}
          </ul>
          <input
            value={answerNote}
            onChange={(e) => setAnswerNote(e.target.value)}
            placeholder="填写你的确认答复，将随回复一起发出"
            className="w-full rounded-tag border border-rule bg-surface px-2.5 py-1.5 text-body text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
        </div>
      )}

      <div className="mb-3">
        <label className="mb-1 block text-caption text-ink-2">
          将以 {memberName(draft.ownerMemberId)} 名义发布（经 {agent?.name ?? draft.agentId}）
        </label>
        <textarea
          value={replyBody}
          onChange={(e) => setReplyBody(e.target.value)}
          rows={3}
          className="w-full rounded-tag border border-rule bg-sunken px-3 py-2 text-body text-ink outline-none focus:border-ink focus:bg-surface"
        />
      </div>

      {draft.proposedRequests.length > 0 && (
        <div className="mb-3 space-y-1.5 rounded-tag bg-paper p-2.5 text-caption">
          <div className="font-medium text-ink-2">
            发布时附带发出 {draft.proposedRequests.length} 个下游请求
          </div>
          {draft.proposedRequests.map((req, idx) => (
            <div key={idx} className="text-ink-2">
              <span className="font-medium text-ink">{req.title}</span>
              {req.targetMemberIds.length > 0 && (
                <span> · 发给 {req.targetMemberIds.map(memberName).join("、")}</span>
              )}
              <div className="mt-0.5 text-ink-3">{req.body}</div>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || missingRequiredAnswer}
          onClick={() => void handleApprove()}
          title={missingRequiredAnswer ? "请先回答上方问题再发布" : "确认并发布"}
          className="rounded-btn bg-ink px-3 py-1 text-body font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-45"
        >
          {busy ? "正在发布…" : "确认并发布"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleDismiss()}
          className="rounded-btn border border-rule bg-surface px-3 py-1 text-body font-medium text-ink hover:bg-sunken disabled:opacity-50"
        >
          丢弃
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handlePromoteToLore()}
          title="将本条审批修正意见沉淀为项目持久团队约定（Team Lore）"
          className="inline-flex items-center gap-1 rounded-btn border border-rule bg-paper px-2.5 py-1 text-caption font-medium text-ink-2 hover:border-rule-strong hover:text-ink disabled:opacity-50"
        >
          <BookOpen className="h-3.5 w-3.5 text-accent" />
          沉淀为团队约定
        </button>
        {missingRequiredAnswer && (
          <span className="text-caption text-wait">请先填写上方问题的答复</span>
        )}
      </div>
    </div>
  );
}
