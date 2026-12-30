import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  CornerDownLeft,
  Edit3,
  Lock,
  ShieldAlert,
} from "lucide-react";
import { useState } from "react";
import { rossyApi } from "../../api";
import type { PrivateDraft, ProjectSnapshot } from "../../types";
import { DyadBadge } from "../DyadBadge";

/**
 * Single canonical Private Pre-Flight Draft vault card shared across Inbox and detail flows.
 * Uses inverted-material `.darkroom-tray` to make `owner_private` 403-isolated staging
 * visually unmistakable from public collaboration surfaces.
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
  const [editing, setEditing] = useState(!draft.proposedReplyBody?.trim());
  const [busy, setBusy] = useState(false);
  const [requestIntents, setRequestIntents] = useState<Array<"ask" | "handoff" | "deliver">>(() =>
    draft.proposedRequests.map((r) =>
      r.intent === "handoff" || r.intent === "deliver" ? r.intent : "ask",
    ),
  );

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
      const editedRequests =
        draft.proposedRequests.length > 0
          ? draft.proposedRequests.map((req, idx) => ({
              ...req,
              intent: requestIntents[idx] ?? req.intent ?? "ask",
            }))
          : undefined;
      await rossyApi.decideDraft({
        draftId: draft.id,
        actorMemberId: currentMemberId,
        decision: "approve",
        editedReplyBody: replyBody,
        ...(answerNote.trim() ? { ownerAnswerNote: answerNote.trim() } : {}),
        ...(editedRequests ? { editedRequests } : {}),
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
      data-testid={`private-draft-card-${draft.id}`}
      className="darkroom-tray overflow-hidden"
      style={unread ? { boxShadow: "0 0 0 1px var(--vault-accent)" } : undefined}
    >
      {/* Recessed Darkroom Vault Header */}
      <div className="darkroom-tray-header flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-caption">
        <div className="flex flex-wrap items-center gap-2">
          {onToggleRead && (
            <button
              type="button"
              onClick={onToggleRead}
              className="inline-flex items-center gap-1 rounded-tag px-1.5 py-0.5 font-medium transition-opacity hover:opacity-90"
              style={{
                backgroundColor: unread ? "rgba(229, 149, 85, 0.18)" : "rgba(242, 239, 233, 0.08)",
                color: unread ? "var(--vault-accent)" : "var(--vault-ink-2)",
              }}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor: unread ? "var(--vault-accent)" : "var(--vault-ink-2)",
                }}
              />
              {unread ? "未读" : "已读"}
            </button>
          )}
          <span className="inline-flex items-center gap-1.5 font-semibold">
            <Lock className="h-3.5 w-3.5 shrink-0" />
            仅本人可见 · 发布前拦截
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <span
            className="font-mono tabular-nums"
            style={{ color: "var(--vault-ink-2)" }}
          >
            L2 Pre-Flight · 403 隔离
          </span>
          {onOpenNode && (
            <button
              type="button"
              onClick={() => onOpenNode(draft.nodeId)}
              className="inline-flex items-center gap-1 font-medium transition-opacity hover:opacity-80"
              style={{ color: "var(--vault-ink)" }}
            >
              查看节点
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Vault Body */}
      <div className="space-y-3 p-3.5">
        {/* Attribution Dyad + Telemetry */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <DyadBadge
              memberId={draft.ownerMemberId}
              memberName={memberName(draft.ownerMemberId)}
              agent={agent ?? null}
              agentName={agent?.name ?? draft.agentId}
              isMe={draft.ownerMemberId === currentMemberId}
              size="xs"
              showLabel
            />
            <span
              className="truncate font-semibold text-body"
              style={{ color: "var(--vault-ink)" }}
            >
              {nodeTitle(draft.nodeId)}
            </span>
          </div>
          <span
            className="shrink-0 font-mono tabular-nums"
            style={{ color: "var(--vault-ink-2)" }}
          >
            把握 {Math.round(draft.confidence * 100)}%
            {typeof draft.completionPercent === "number"
              ? ` · 进度 ${draft.completionPercent}%`
              : ""}
          </span>
        </div>

        {/* Risk redline banner */}
        {draft.riskFlags.length > 0 && (
          <div className="flex items-start gap-2 rounded-tag border border-collide/50 bg-collide-soft px-3 py-2 text-caption font-medium text-collide">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>存在风险红线，发布前请核对：{draft.riskFlags.join("、")}</span>
          </div>
        )}

        {/* Draft Preview or Editor */}
        {editing ? (
          <div>
            <label
              className="mb-1 block text-caption"
              style={{ color: "var(--vault-ink-2)" }}
            >
              将以 {memberName(draft.ownerMemberId)} 名义公开（由 {agent?.name ?? draft.agentId} 起草）
            </label>
            <textarea
              value={replyBody}
              onChange={(e) => setReplyBody(e.target.value)}
              rows={3}
              className="w-full rounded-btn border px-3 py-2 text-body outline-none"
              style={{
                backgroundColor: "var(--vault-header)",
                borderColor: "var(--vault-border)",
                color: "var(--vault-ink)",
              }}
            />
          </div>
        ) : (
          <div className="space-y-1.5">
            <p
              className="whitespace-pre-wrap text-body leading-relaxed"
              style={{ color: "var(--vault-ink)" }}
            >
              {replyBody}
            </p>
            <div className="text-caption" style={{ color: "var(--vault-ink-2)" }}>
              由 {agent?.name ?? draft.agentId} 起草 · 确认前对其他成员 403 严格隔离
            </div>
          </div>
        )}

        {/* Evidence bullets */}
        {draft.evidence.length > 0 && (
          <div
            className="border-t pt-2.5 text-caption"
            style={{ borderColor: "var(--vault-border)", color: "var(--vault-ink-2)" }}
          >
            <div className="mb-1 font-medium" style={{ color: "var(--vault-ink)" }}>
              完成依据
            </div>
            <ul className="space-y-1">
              {draft.evidence.map((ev, i) => (
                <li key={i} className="flex items-start gap-1.5">
                  <Check className="mt-0.5 h-3 w-3 shrink-0 text-done" />
                  <span>{ev}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Mandatory B-10 Owner Questions */}
        {needsAnswer && (
          <div
            className="rounded-btn border p-3"
            style={{
              backgroundColor: "var(--vault-header)",
              borderColor: "rgba(229, 149, 85, 0.42)",
            }}
          >
            <div
              className="mb-1.5 flex items-center gap-1.5 text-caption font-semibold"
              style={{ color: "var(--vault-accent)" }}
            >
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>发布前需先回答（必填）</span>
            </div>
            <ul
              className="mb-2 list-inside list-disc space-y-1 text-body"
              style={{ color: "var(--vault-ink)" }}
            >
              {draft.questionsForOwner.map((q, idx) => (
                <li key={idx}>{q}</li>
              ))}
            </ul>
            <input
              value={answerNote}
              onChange={(e) => setAnswerNote(e.target.value)}
              placeholder="填写你的确认答复，将随回复一起发出"
              className="w-full rounded-btn border px-2.5 py-1.5 text-body outline-none"
              style={{
                backgroundColor: "var(--vault-bg)",
                borderColor: "var(--vault-border)",
                color: "var(--vault-ink)",
              }}
            />
          </div>
        )}

        {/* Proposed downstream requests with L2 intent override safety net */}
        {draft.proposedRequests.length > 0 && (
          <div
            className="space-y-2 border-t pt-2.5 text-caption"
            style={{ borderColor: "var(--vault-border)" }}
          >
            <div className="font-medium" style={{ color: "var(--vault-ink)" }}>
              发布时附带发出 {draft.proposedRequests.length} 个协作请求（可在发布前切换意图）
            </div>
            {draft.proposedRequests.map((req, idx) => {
              const currentIntent = requestIntents[idx] ?? "ask";
              return (
                <div
                  key={idx}
                  className="space-y-1.5 rounded-tag border p-2"
                  style={{ borderColor: "var(--vault-border)", color: "var(--vault-ink-2)" }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-medium" style={{ color: "var(--vault-ink)" }}>
                        {req.title}
                      </span>
                      {req.targetMemberIds.length > 0 && (
                        <span> · 发给 {req.targetMemberIds.map(memberName).join("、")}</span>
                      )}
                    </div>
                    <div className="inline-flex items-center gap-1">
                      {(
                        [
                          ["ask", "请答复"],
                          ["handoff", "请接手"],
                          ["deliver", "请产出前置"],
                        ] as const
                      ).map(([intentKey, label]) => {
                        const active = currentIntent === intentKey;
                        return (
                          <button
                            key={intentKey}
                            type="button"
                            onClick={() =>
                              setRequestIntents((prev) => {
                                const next = [...prev];
                                next[idx] = intentKey;
                                return next;
                              })
                            }
                            className="rounded-tag px-2 py-0.5 text-caption font-medium transition-opacity"
                            style={{
                              backgroundColor: active ? "var(--vault-ink)" : "transparent",
                              color: active ? "var(--vault-bg)" : "var(--vault-ink-2)",
                              border: "1px solid var(--vault-border)",
                            }}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="opacity-85">{req.body}</div>
                </div>
              );
            })}
          </div>
        )}

        {/* Hardware Tactile Action Row */}
        <div
          className="flex flex-wrap items-center gap-2 border-t pt-3"
          style={{ borderColor: "var(--vault-border)" }}
        >
          <button
            type="button"
            disabled={busy || missingRequiredAnswer}
            onClick={() => void handleApprove()}
            title={missingRequiredAnswer ? "请先回答上方问题再发布" : "确认并发布"}
            className="inline-flex items-center gap-1.5 rounded-btn px-3 py-1.5 text-caption font-semibold transition-opacity hover:opacity-90 disabled:opacity-45"
            style={{
              backgroundColor: "var(--vault-ink)",
              color: "var(--vault-bg)",
            }}
          >
            <span
              className="inline-flex h-4 w-4 items-center justify-center rounded-tag font-mono"
              style={{
                backgroundColor: "var(--vault-bg)",
                color: "var(--vault-ink)",
              }}
            >
              <CornerDownLeft className="h-2.5 w-2.5" />
            </span>
            <span>{busy ? "正在发布…" : "确认发布"}</span>
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => setEditing((v) => !v)}
            className="inline-flex items-center gap-1 rounded-btn border px-2.5 py-1.5 text-caption font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              borderColor: "var(--vault-border)",
              backgroundColor: "var(--vault-header)",
              color: "var(--vault-ink)",
            }}
          >
            <Edit3 className="h-3 w-3" />
            {editing ? "收起编辑" : "编辑草稿"}
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDismiss()}
            className="rounded-btn border px-2.5 py-1.5 text-caption font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              borderColor: "var(--vault-border)",
              color: "var(--vault-ink-2)",
            }}
          >
            丢弃
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePromoteToLore()}
            title="将本条审批修正意见沉淀为项目持久团队约定（Team Lore）"
            className="ml-auto inline-flex items-center gap-1 rounded-btn px-2 py-1 text-caption font-medium transition-opacity hover:opacity-100 disabled:opacity-50"
            style={{ color: "var(--vault-accent)" }}
          >
            <BookOpen className="h-3.5 w-3.5" />
            沉淀约定
          </button>
        </div>

        {missingRequiredAnswer && (
          <div className="text-caption" style={{ color: "var(--vault-accent)" }}>
            请先填写上方问题的答复后再确认发布
          </div>
        )}
      </div>
    </div>
  );
}
