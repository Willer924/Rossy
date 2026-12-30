import { ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { rossyApi } from "../../api";
import { useI18n } from "../../i18n";
import type { AgentInfo, ProjectSnapshot, UnifiedElicitation } from "../../types";
import { DyadBadge } from "../DyadBadge";

/**
 * Single canonical Unified Elicitation card shared across Inbox and RightInspector.
 * Surfaces silent multi-agent ownership voting with real Human x Personal Agent DyadBadges.
 */
export function ElicitationCard({
  elicitation,
  snapshot,
  currentMemberId,
  compact = false,
  variant = "card",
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
  variant?: "card" | "stage";
  unread?: boolean;
  onToggleRead?: () => void;
  onMarkRead?: () => void;
  onOpenNode?: (nodeId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const isStage = variant === "stage";

  const memberName = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;
  const nodeTitle = (id: string) =>
    snapshot.nodes.find((n) => n.id === id)?.title ?? id;
  const primaryAgentOf = (memberId: string): AgentInfo | null => {
    const active = snapshot.agents.filter(
      (a) => a.ownerMemberId === memberId && !a.revokedAt,
    );
    return active.find((a) => a.presence === "online") ?? active[0] ?? null;
  };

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
      onToast(t("已按建议拆分分工", "Split ownership as recommended"));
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
      onToast(t(`已交给 ${memberName(memberId)}`, `Assigned to ${memberName(memberId)}`));
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={`overflow-hidden rounded-card border bg-surface ${
        isStage
          ? "border-rule shadow-paper"
          : unread
            ? "border-rule-strong"
            : "border-rule"
      }`}
    >
      <div className={isStage ? "px-6 pt-5 pb-5 sm:px-7" : compact ? "p-3.5" : "p-4"}>
        {/* Top protocol header */}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-caption">
          <div className="flex flex-wrap items-center gap-2">
            {onToggleRead && !isStage && (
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
                {unread ? t("未读", "Unread") : t("已读", "Read")}
              </button>
            )}
            <span className="inline-flex items-center gap-1.5 font-mono text-ink-3">
              <span className="h-1.5 w-1.5 rounded-full bg-wait" />
              <span>
                {isStage
                  ? "OWNERSHIP TRIAGE · SILENT VOTE"
                  : t("分工待确认", "Ownership check")}
              </span>
            </span>
            {!compact && !isStage && (
              <span className="font-medium text-ink">{nodeTitle(elicitation.nodeId)}</span>
            )}
          </div>

          {onOpenNode && (
            <button
              type="button"
              onClick={() => onOpenNode(elicitation.nodeId)}
              className="inline-flex items-center gap-1 rounded-tag border border-rule bg-paper px-2 py-0.5 font-medium text-ink-2 transition-colors hover:border-rule-strong hover:text-ink"
            >
              <span className="max-w-[180px] truncate">{nodeTitle(elicitation.nodeId)}</span>
              <ArrowUpRight className="h-3 w-3 shrink-0" />
            </button>
          )}
        </div>

        {/* Question statement */}
        <p
          className={`leading-relaxed text-ink ${
            isStage ? "mt-2 text-title font-semibold tracking-tight" : "mb-3 text-body font-medium"
          }`}
        >
          {elicitation.question}
        </p>

        {/* Silent multi-agent candidate voting ledger */}
        {elicitation.candidates.length > 0 && (
          <div className="mt-4 divide-y divide-rule border border-rule bg-paper">
            {elicitation.candidates.map((c, idx) => {
              const pct = Math.max(0, Math.min(100, Math.round(c.confidence * 100)));
              const boundAgent = primaryAgentOf(c.memberId);
              return (
                <div
                  key={c.memberId}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-caption"
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="shrink-0 font-mono text-ink-3 tabular-nums">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    <span className="min-w-0 max-w-full overflow-hidden">
                      <DyadBadge
                        memberId={c.memberId}
                        memberName={memberName(c.memberId)}
                        agent={boundAgent}
                        isMe={c.memberId === currentMemberId}
                        size="xs"
                        showLabel
                      />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-ink-2">
                      {c.suggestedScope || c.reason}
                    </span>
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-2">
                    <div className="h-1 w-12 overflow-hidden rounded-full bg-sunken">
                      <div
                        className="h-full rounded-full bg-ink"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="w-8 text-right font-mono text-ink-2 tabular-nums">
                      {pct}%
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {elicitation.offlineHints.length > 0 && (
          <div className="mt-3 space-y-1 border-t border-rule pt-2.5 text-caption text-ink-3">
            {elicitation.offlineHints.map((h) => (
              <div key={h.memberId} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="shrink-0 whitespace-nowrap font-medium text-ink-2">
                  {memberName(h.memberId)}
                </span>
                <span className="min-w-0">{h.reason}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Action Footer */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 border-t border-rule ${
          isStage ? "bg-sunken/50 px-6 py-3.5 sm:px-7" : "bg-paper/60 px-4 py-2.5"
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          {elicitation.candidates.length >= 2 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSplit()}
              className="inline-flex items-center gap-1.5 rounded-btn bg-ink px-3 py-1.5 text-caption font-medium text-ink-fg transition-colors hover:bg-ink-hover disabled:opacity-50"
            >
              {t("按建议拆分", "Split as Recommended")}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAssignSingle(currentMemberId)}
            className="rounded-btn border border-rule bg-surface px-3 py-1.5 text-caption font-medium text-ink transition-colors hover:bg-sunken disabled:opacity-50"
          >
            {t("我来做", "Assign to Me")}
          </button>
        </div>

        <select
          defaultValue=""
          disabled={busy}
          onChange={(e) => {
            if (e.target.value) {
              void handleAssignSingle(e.target.value);
              e.target.value = "";
            }
          }}
          aria-label={t("指定负责人", "Assign owner")}
          className="rounded-btn border border-rule bg-surface px-2.5 py-1.5 text-caption text-ink-2 outline-none focus:border-ink"
        >
          <option value="">{t("指定给…", "Assign to…")}</option>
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
