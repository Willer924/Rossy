import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { rossyApi } from "../../api";
import type { ProjectSnapshot, UnifiedElicitation } from "../../types";
import { IdentityDot } from "../Identity";

/**
 * Single canonical Unified Elicitation card shared across Inbox and RightInspector.
 */
export function ElicitationCard({
  elicitation,
  snapshot,
  currentMemberId,
  compact = false,
  unread,
  onToggleRead,
  onMarkRead,
  onOpenNode,
  onRefresh,
  onToast,
}: {
  elicitation: UnifiedElicitation;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  compact?: boolean;
  unread?: boolean;
  onToggleRead?: () => void;
  onMarkRead?: () => void;
  onOpenNode?: (nodeId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;

  async function handleSplit() {
    setBusy(true);
    try {
      await rossyApi.resolveElicitation({
        elicitationId: elicitation.id,
        resolvedByMemberId: currentMemberId,
        splitPlan: elicitation.candidates.map((c) => ({
          memberId: c.memberId,
          scope: c.suggestedScope || c.reason,
        })),
      });
      onMarkRead?.();
      onToast("已按建议拆分分工");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignSingle(memberId: string) {
    setBusy(true);
    try {
      await rossyApi.resolveElicitation({
        elicitationId: elicitation.id,
        resolvedByMemberId: currentMemberId,
        assignedMemberIds: [memberId],
      });
      onMarkRead?.();
      onToast(`已交给 ${memberName(memberId)}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={`rounded-card border bg-surface ${compact ? "p-3.5" : "p-4"} ${
        unread ? "border-rule-strong" : "border-rule"
      }`}
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-caption">
        <div className="flex items-center gap-2">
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
          <span className="font-medium text-wait">分工待确认</span>
          {!compact && (
            <span className="font-medium text-ink">
              {nodeTitle(elicitation.nodeId)}
            </span>
          )}
        </div>
        {onOpenNode && (
          <button
            type="button"
            onClick={() => onOpenNode(elicitation.nodeId)}
            className="inline-flex items-center gap-1 font-medium text-ink-2 hover:text-ink"
          >
            查看节点
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <p className="mb-2.5 text-body leading-relaxed text-ink">
        {elicitation.question}
      </p>

      {elicitation.candidates.length > 0 && (
        <div className="mb-3 space-y-1 text-caption text-ink-2">
          {elicitation.candidates.map((c) => (
            <div key={c.memberId} className="flex flex-wrap items-center gap-1.5">
              <IdentityDot memberId={c.memberId} />
              <span className="font-medium text-ink">{memberName(c.memberId)}</span>
              <span>{c.suggestedScope || c.reason}</span>
              <span className="font-mono text-ink-3">
                {Math.round(c.confidence * 100)}%
              </span>
            </div>
          ))}
        </div>
      )}

      {elicitation.offlineHints.length > 0 && (
        <div className="mb-3 text-caption text-ink-3">
          {elicitation.offlineHints.map((h) => (
            <div key={h.memberId}>{h.reason}</div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {elicitation.candidates.length >= 2 && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSplit()}
            className="rounded-btn bg-ink px-2.5 py-1 text-caption font-medium text-ink-fg hover:bg-ink-hover disabled:opacity-50"
          >
            按建议拆分
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleAssignSingle(currentMemberId)}
          className="rounded-btn border border-rule bg-surface px-2.5 py-1 text-caption font-medium text-ink hover:bg-sunken disabled:opacity-50"
        >
          我来做
        </button>
        <select
          defaultValue=""
          disabled={busy}
          onChange={(e) => {
            if (e.target.value) {
              void handleAssignSingle(e.target.value);
              e.target.value = "";
            }
          }}
          aria-label="指定负责人"
          className="rounded-btn border border-rule bg-surface px-2 py-1 text-caption text-ink-2 outline-none focus:border-ink"
        >
          <option value="">指定给…</option>
          {snapshot.members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.displayName}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
