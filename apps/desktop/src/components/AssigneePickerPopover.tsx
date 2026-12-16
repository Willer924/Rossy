import { Check, Search, Sparkles, UserCheck, UserMinus } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { rossyApi } from "../api";
import type { ProjectSnapshot } from "../types";
import { recommendMembersForNodeLocal } from "../utils/workflow";
import { Avatar } from "./Identity";

export interface AssigneePickerAnchor {
  nodeId: string;
  rect: DOMRect;
}

const POPOVER_WIDTH = 288;

export function AssigneePickerPopover({
  anchor,
  snapshot,
  currentMemberId,
  onClose,
  onRefresh,
  onAfterTriage,
  onToast,
}: {
  anchor: AssigneePickerAnchor | null;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  onClose: () => void;
  onRefresh: () => void;
  onAfterTriage?: (nodeId: string) => void;
  onToast: (
    msg: string,
    undo?: { label?: string; onUndo: () => void | Promise<void> },
  ) => void;
}) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; ready: boolean }>({
    left: 12,
    top: 12,
    ready: false,
  });

  const workNode = useMemo(
    () => (anchor ? snapshot.nodes.find((n) => n.id === anchor.nodeId) ?? null : null),
    [anchor, snapshot.nodes],
  );

  // Reset filter query whenever the anchored node changes
  useEffect(() => {
    setQuery("");
  }, [anchor?.nodeId]);

  // Compute clamped viewport position cleanly after mount and on content size changes
  useLayoutEffect(() => {
    if (!anchor || !workNode) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const measuredH = popoverRef.current?.offsetHeight ?? 340;
    const left = Math.min(
      Math.max(anchor.rect.right - POPOVER_WIDTH, 12),
      Math.max(12, vw - POPOVER_WIDTH - 12),
    );
    const fitsBelow = anchor.rect.bottom + 6 + measuredH <= vh - 12;
    const top = fitsBelow
      ? anchor.rect.bottom + 6
      : Math.max(12, anchor.rect.top - measuredH - 6);
    setPos({ left, top, ready: true });
  }, [anchor, workNode, query, snapshot.members.length]);

  // Capture-phase Esc closes popover without deselecting the focused node behind it
  useEffect(() => {
    if (!anchor) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (target.closest("[data-assignee-trigger]")) return;
      onClose();
    };
    const onResize = () => onClose();

    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("resize", onResize);
    };
  }, [anchor, onClose]);

  const recommendations = useMemo(() => {
    if (!workNode) return [];
    const list = recommendMembersForNodeLocal(snapshot, workNode);
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (r) =>
        r.displayName.toLowerCase().includes(q) ||
        (r.agentName?.toLowerCase().includes(q) ?? false) ||
        r.reasons.some((reason) => reason.toLowerCase().includes(q)),
    );
  }, [snapshot, workNode, query]);

  if (!anchor || !workNode || typeof document === "undefined") return null;

  const currentOwners = workNode.ownerMemberIds;
  const isUnassigned = currentOwners.length === 0;
  const isMine = currentOwners.includes(currentMemberId);
  const nameOf = (id: string) =>
    snapshot.members.find((m) => m.id === id)?.displayName ?? id;

  async function commitOwners(
    nextOwnerIds: string[],
    toastLabel: string,
    closeAfter: boolean,
  ) {
    if (!workNode || busy) return;
    const prevOwners = [...workNode.ownerMemberIds];
    const nodeId = workNode.id;
    setBusy(true);
    try {
      await rossyApi.assignNode({
        nodeId,
        memberIds: nextOwnerIds,
        actorMemberId: currentMemberId,
        mode: "assign",
      });
      if (closeAfter) onClose();
      onToast(toastLabel, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.assignNode({
            nodeId,
            memberIds: prevOwners,
            actorMemberId: currentMemberId,
            mode: "assign",
          });
          onRefresh();
        },
      });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleQuickSelfClaim() {
    if (!workNode || busy) return;
    const prevOwners = [...workNode.ownerMemberIds];
    const nodeId = workNode.id;
    const nodeTitle = workNode.title;
    setBusy(true);
    try {
      await rossyApi.assignNode({
        nodeId,
        memberIds: [currentMemberId],
        actorMemberId: currentMemberId,
        mode: "claim",
      });
      onClose();
      onToast(`已认领 ${nodeTitle}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.assignNode({
            nodeId,
            memberIds: prevOwners,
            actorMemberId: currentMemberId,
            mode: "assign",
          });
          onRefresh();
        },
      });
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleSilentTriage() {
    if (!workNode || busy) return;
    const nodeId = workNode.id;
    const nodeTitle = workNode.title;
    setBusy(true);
    try {
      const res = await rossyApi.assignNode({
        nodeId,
        memberIds: [],
        actorMemberId: currentMemberId,
        mode: "triage",
      });
      onClose();
      onToast(
        res.triageOutcome?.decision === "auto_assigned"
          ? `已自动分配：${res.triageOutcome.reason}`
          : `多名成员可能相关，请在 ${nodeTitle} 确认负责人`,
      );
      if (res.triageOutcome?.decision !== "auto_assigned") {
        onAfterTriage?.(nodeId);
      }
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={`修改 ${workNode.title} 的负责人`}
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        width: POPOVER_WIDTH,
        visibility: pos.ready ? "visible" : "hidden",
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="z-50 rounded-card border border-rule-strong bg-surface p-2 shadow-pop"
    >
      {/* Header */}
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1.5">
        <div className="min-w-0">
          <div className="text-caption font-semibold text-ink">负责人</div>
          <div className="text-caption text-ink-3">按职责与工作流匹配度排序</div>
        </div>
        {!isUnassigned && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void commitOwners([], `已清空 ${workNode.title} 的负责人`, true)
            }
            className="inline-flex shrink-0 items-center gap-1 rounded-btn px-1.5 py-0.5 text-caption text-ink-2 transition-colors hover:bg-sunken hover:text-ink disabled:opacity-50"
          >
            <UserMinus className="h-3.5 w-3.5" />
            清空
          </button>
        )}
      </div>

      {/* Optional search when team > 6 */}
      {snapshot.members.length > 6 && (
        <div className="relative mb-1.5 px-1">
          <Search className="pointer-events-none absolute left-3 top-2 h-3.5 w-3.5 text-ink-3" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选成员…"
            aria-label="筛选成员"
            className="w-full rounded-tag border border-rule bg-paper py-1 pl-7 pr-2 text-caption text-ink outline-none placeholder:text-ink-3 focus:border-ink"
          />
        </div>
      )}

      {/* One-click self-claim when node is unassigned */}
      {isUnassigned && !isMine && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleQuickSelfClaim()}
          className="mb-1.5 flex w-full items-center justify-between rounded-btn border border-rule bg-paper px-2 py-1.5 text-left text-body font-medium text-ink transition-colors hover:border-ink hover:bg-sunken disabled:opacity-50"
        >
          <span className="inline-flex items-center gap-1.5">
            <UserCheck className="h-3.5 w-3.5 text-ink-2" />
            由我认领
          </span>
          <span className="text-caption text-ink-3">{nameOf(currentMemberId)}</span>
        </button>
      )}

      {/* Match-ranked member list */}
      <div className="max-h-80 space-y-0.5 overflow-y-auto">
        {recommendations.length === 0 ? (
          <div className="px-2 py-4 text-center text-caption text-ink-3">没有匹配的成员</div>
        ) : (
          recommendations.map((rec) => {
            const checked = currentOwners.includes(rec.memberId);
            const isSoleOwner = checked && currentOwners.length === 1;
            const reasonText =
              rec.reasons[0] === "当前负责人" && rec.reasons[1]
                ? rec.reasons[1]
                : rec.reasons[0] ?? (rec.agentName || "成员");

            return (
              <div
                key={rec.memberId}
                className={`group/row flex items-center gap-1 rounded-btn px-1.5 py-1 transition-colors ${
                  checked ? "bg-sunken" : "hover:bg-paper"
                }`}
              >
                <button
                  type="button"
                  disabled={busy}
                  aria-pressed={checked}
                  onClick={() => {
                    if (isUnassigned) {
                      void commitOwners(
                        [rec.memberId],
                        `已将 ${workNode.title} 指派给 ${rec.displayName}`,
                        true,
                      );
                    } else if (checked) {
                      const next = currentOwners.filter((id) => id !== rec.memberId);
                      void commitOwners(
                        next,
                        next.length === 0
                          ? `已清空 ${workNode.title} 的负责人`
                          : `已移出 ${rec.displayName}`,
                        false,
                      );
                    } else {
                      const next = [...currentOwners, rec.memberId];
                      void commitOwners(
                        next,
                        `已添加 ${rec.displayName} 共同负责 ${workNode.title}`,
                        false,
                      );
                    }
                  }}
                  className="flex min-w-0 flex-1 items-start gap-2 text-left disabled:opacity-50"
                >
                  <span className="pt-0.5">
                    <Avatar
                      memberId={rec.memberId}
                      name={rec.displayName}
                      isMe={rec.memberId === currentMemberId}
                      size={20}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-1.5 text-body">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-medium text-ink">
                          {rec.displayName}
                        </span>
                        <span
                          title={rec.online ? "Agent 在线" : "Agent 离线"}
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            rec.online ? "bg-done" : "bg-rule-strong"
                          }`}
                        />
                      </span>
                      <span className="shrink-0 font-mono text-caption text-ink-3">
                        {rec.score}%
                      </span>
                    </span>
                    <span className="block truncate text-caption text-ink-2">
                      {reasonText}
                    </span>
                  </span>
                </button>

                {/* Right slot: fixed-width check column so match scores stay vertically aligned; swaps to 1-click exclusive assign on hover */}
                <div className="flex min-w-[22px] shrink-0 items-center justify-end">
                  {!isUnassigned && !isSoleOwner && (
                    <button
                      type="button"
                      disabled={busy}
                      title={`仅由 ${rec.displayName} 负责（替换当前负责人）`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void commitOwners(
                          [rec.memberId],
                          `已将 ${workNode.title} 改派给 ${rec.displayName}`,
                          true,
                        );
                      }}
                      className="hidden rounded-tag border border-rule bg-surface px-1.5 py-0.5 text-caption font-medium text-ink-2 transition-colors hover:border-ink hover:text-ink group-hover/row:inline-flex group-focus-within/row:inline-flex disabled:opacity-50"
                    >
                      仅指派
                    </button>
                  )}
                  {checked ? (
                    <span
                      className={`inline-flex h-5 w-5 items-center justify-center text-ink ${
                        !isSoleOwner ? "group-hover/row:hidden group-focus-within/row:hidden" : ""
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </span>
                  ) : (
                    !isUnassigned && (
                      <span className="inline-block h-5 w-5 group-hover/row:hidden group-focus-within/row:hidden" />
                    )
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Hint + Silent multi-agent triage footer */}
      <div className="mt-1.5 border-t border-rule pt-1.5">
        {!isUnassigned && (
          <div className="mb-1 px-1.5 text-caption text-ink-3">
            点成员可增减协作者，悬停点仅指派可直接替换
          </div>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleSilentTriage()}
          className="flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1.5 text-left text-caption font-medium text-ink-2 transition-colors hover:bg-sunken hover:text-ink disabled:opacity-50"
        >
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className="h-3.5 w-3.5 text-wait" />
            交给 Agent 静默判断
          </span>
          <span className="text-ink-3">自动研判</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
