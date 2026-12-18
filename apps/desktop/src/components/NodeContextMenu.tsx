import {
  ChevronRight,
  GitFork,
  Pin,
  Plus,
  Trash2,
  UserCheck,
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { rossyApi } from "../api";
import type { EnrichedWorkNode, PriorityLevel, ProjectSnapshot } from "../types";
import { canMemberDeleteNode, getAllParentIds, isSubNode } from "../utils/workflow";
import { getShortcutHints } from "../utils/platform";

export interface NodeContextMenuAnchor {
  nodeId: string;
  x: number;
  y: number;
}

const MENU_WIDTH = 224;
const PRIORITIES: PriorityLevel[] = ["P0", "P1", "P2", "P3"];

export function NodeContextMenu({
  anchor,
  snapshot,
  currentMemberId,
  onClose,
  onOpenAssigneePicker,
  onOpenFollowUpModal,
  onRequestDeleteNode,
  onRefresh,
  onToast,
}: {
  anchor: NodeContextMenuAnchor | null;
  snapshot: ProjectSnapshot;
  currentMemberId: string;
  onClose: () => void;
  onOpenAssigneePicker: (nodeId: string, rect: DOMRect) => void;
  onOpenFollowUpModal?: (node: EnrichedWorkNode) => void;
  onRequestDeleteNode: (node: EnrichedWorkNode) => void;
  onRefresh: () => void;
  onToast: (
    msg: string,
    undo?: { label?: string; onUndo: () => void | Promise<void> },
  ) => void;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [showParentList, setShowParentList] = useState(false);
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

  useEffect(() => {
    setShowParentList(false);
  }, [anchor?.nodeId]);

  useLayoutEffect(() => {
    if (!anchor || !workNode) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const measuredH = menuRef.current?.offsetHeight ?? 260;
    const left = Math.min(Math.max(anchor.x, 12), Math.max(12, vw - MENU_WIDTH - 12));
    const top = Math.min(Math.max(anchor.y, 12), Math.max(12, vh - measuredH - 12));
    setPos({ left, top, ready: true });
  }, [anchor, workNode, showParentList]);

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
      const target = e.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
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

  const parentCandidates = useMemo(() => {
    if (!workNode) return [];
    const existingParents = new Set(getAllParentIds(workNode));
    return snapshot.nodes.filter(
      (candidate) =>
        candidate.id !== workNode.id &&
        !existingParents.has(candidate.id) &&
        !getAllParentIds(candidate).includes(workNode.id),
    );
  }, [snapshot.nodes, workNode]);

  if (!anchor || !workNode || typeof document === "undefined") return null;

  const currentPriority = workNode.priority ?? "P2";
  const sub = isSubNode(workNode);
  const canDelete = canMemberDeleteNode(snapshot, workNode, currentMemberId);

  async function handleSetPriority(nextP: PriorityLevel) {
    if (!workNode || busy || nextP === currentPriority) return;
    const prevP = currentPriority;
    setBusy(true);
    try {
      await rossyApi.updateNode(workNode.id, { priority: nextP });
      onClose();
      onToast(`${workNode.title} 优先级改为 ${nextP}`, {
        label: "撤销",
        onUndo: async () => {
          await rossyApi.updateNode(workNode.id, { priority: prevP });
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

  async function handleLinkToParent(targetParentId: string) {
    if (!workNode || busy) return;
    const parentTitle =
      snapshot.nodes.find((n) => n.id === targetParentId)?.title ?? targetParentId;
    setBusy(true);
    try {
      await rossyApi.linkSharedSubNode({
        targetParentId,
        subNodeId: workNode.id,
        actorMemberId: currentMemberId,
      });
      onClose();
      onToast(`已将 ${workNode.title} 关联到 ${parentTitle}`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePromote() {
    if (!workNode || busy) return;
    const next = !workNode.promotedToCanvas;
    setBusy(true);
    try {
      await rossyApi.updateNode(workNode.id, { promotedToCanvas: next });
      onClose();
      onToast(next ? "已固定在画布显示" : "已恢复自动层级显示");
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`${workNode.title} 快捷菜单`}
      style={{
        position: "fixed",
        left: pos.left,
        top: pos.top,
        width: MENU_WIDTH,
        visibility: pos.ready ? "visible" : "hidden",
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      className="z-50 rounded-card border border-rule-strong bg-surface p-1.5 shadow-pop"
    >
      <div className="mb-1 truncate border-b border-rule px-2 pb-1.5 pt-0.5 text-caption font-medium text-ink-2">
        {workNode.title}
      </div>

      {/* Assignee */}
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const syntheticRect = new DOMRect(anchor.x, anchor.y, 1, 1);
          onClose();
          onOpenAssigneePicker(workNode.id, syntheticRect);
        }}
        className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-left text-body text-ink transition-colors hover:bg-sunken"
      >
        <UserCheck className="h-3.5 w-3.5 text-ink-2" />
        修改负责人…
      </button>

      {/* Priority inline switcher */}
      <div className="flex items-center justify-between gap-2 px-2 py-1.5">
        <span className="text-caption text-ink-2">优先级</span>
        <div className="inline-flex items-center gap-1">
          {PRIORITIES.map((p) => (
            <button
              key={p}
              type="button"
              disabled={busy}
              aria-pressed={currentPriority === p}
              onClick={() => void handleSetPriority(p)}
              className={`rounded-tag border px-1.5 py-0.5 font-mono text-caption font-medium transition-colors ${
                currentPriority === p
                  ? "border-ink bg-ink text-ink-fg"
                  : "border-rule bg-paper text-ink-2 hover:border-rule-strong hover:text-ink"
              }`}
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {/* Follow-up node */}
      {onOpenFollowUpModal && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onClose();
            onOpenFollowUpModal(workNode);
          }}
          className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-left text-body text-ink transition-colors hover:bg-sunken"
        >
          <Plus className="h-3.5 w-3.5 text-ink-2" />
          创建后续节点…
        </button>
      )}

      {/* Link as child of another node */}
      <button
        type="button"
        role="menuitem"
        aria-expanded={showParentList}
        onClick={() => setShowParentList((v) => !v)}
        className="flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1.5 text-left text-body text-ink transition-colors hover:bg-sunken"
      >
        <span className="inline-flex items-center gap-2">
          <GitFork className="h-3.5 w-3.5 text-ink-2" />
          关联到其他节点下
        </span>
        <ChevronRight
          className={`h-3.5 w-3.5 text-ink-3 ${showParentList ? "rotate-90" : ""}`}
        />
      </button>

      {showParentList && (
        <div className="my-1 max-h-36 space-y-0.5 overflow-y-auto rounded-btn border border-rule bg-paper p-1">
          {parentCandidates.length === 0 ? (
            <div className="px-2 py-1 text-caption text-ink-3">没有可关联的父节点</div>
          ) : (
            parentCandidates.map((cand) => (
              <button
                key={cand.id}
                type="button"
                disabled={busy}
                onClick={() => void handleLinkToParent(cand.id)}
                className="block w-full truncate rounded-tag px-2 py-1 text-left text-caption text-ink-2 transition-colors hover:bg-surface hover:text-ink disabled:opacity-50"
              >
                {cand.title}
              </button>
            ))
          )}
        </div>
      )}

      {sub && (
        <button
          type="button"
          role="menuitem"
          disabled={busy}
          onClick={() => void handleTogglePromote()}
          className="flex w-full items-center gap-2 rounded-btn px-2 py-1.5 text-left text-body text-ink transition-colors hover:bg-sunken disabled:opacity-50"
        >
          <Pin className="h-3.5 w-3.5 text-ink-2" />
          {workNode.promotedToCanvas ? "取消画布固定" : "固定在画布显示"}
        </button>
      )}

      {/* Delete node */}
      <div className="mt-1 border-t border-rule pt-1">
        <button
          type="button"
          role="menuitem"
          disabled={!canDelete}
          title={
            canDelete
              ? `删除节点（8 秒内可撤销，快捷键 ${getShortcutHints().deleteNode}）`
              : "只有节点负责人或管理员可以删除已有负责人的节点"
          }
          onClick={() => {
            if (!canDelete) return;
            onClose();
            onRequestDeleteNode(workNode);
          }}
          className="flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1.5 text-left text-body text-collide transition-colors hover:bg-collide-soft disabled:cursor-not-allowed disabled:opacity-45"
        >
          <span className="inline-flex items-center gap-2">
            <Trash2 className="h-3.5 w-3.5" />
            删除节点
          </span>
          <span className="font-mono text-caption text-ink-3">{getShortcutHints().deleteNode}</span>
        </button>
      </div>
    </div>,
    document.body,
  );
}
