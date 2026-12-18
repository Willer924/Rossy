import { RotateCcw, X } from "lucide-react";

export interface ToastNotice {
  id: string;
  message: string;
  undoLabel?: string;
  onUndo?: () => void | Promise<void>;
}

/**
 * Bottom-right toast stack (max 3 notices) that never obscures composers and
 * supports one-click undo for reversible actions.
 */
export function ToastStack({
  items,
  onDismiss,
  liftForFooter = false,
}: {
  items: ToastNotice[];
  onDismiss: (id: string) => void;
  liftForFooter?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className={`pointer-events-none fixed right-4 z-[60] flex max-w-md flex-col items-end gap-2 ${
        liftForFooter ? "bottom-16" : "bottom-4"
      }`}
    >
      {items.slice(-3).map((item) => (
        <div
          key={item.id}
          className="pointer-events-auto flex items-center gap-2.5 rounded-card border border-rule bg-ink px-3.5 py-2 text-body text-ink-fg shadow-modal"
        >
          <span className="min-w-0 leading-snug">{item.message}</span>
          {item.onUndo && (
            <button
              type="button"
              onClick={() => {
                onDismiss(item.id);
                void item.onUndo?.();
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-tag bg-ink-fg/15 px-2 py-0.5 text-caption font-medium text-ink-fg hover:bg-ink-fg/25"
            >
              <RotateCcw className="h-3 w-3" />
              {item.undoLabel ?? "撤销"}
            </button>
          )}
          <button
            type="button"
            onClick={() => onDismiss(item.id)}
            aria-label="关闭提示"
            className="shrink-0 rounded-tag p-0.5 text-ink-fg/70 hover:text-ink-fg"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
