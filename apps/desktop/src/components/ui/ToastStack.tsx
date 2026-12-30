import { RotateCcw, X } from "lucide-react";

export interface ToastNotice {
  id: string;
  message: string;
  undoLabel?: string;
  onUndo?: () => void | Promise<void>;
}

/**
 * Bottom-center toast stack (max 3 notices) positioned cleanly clear of the
 * top onboarding bar, modal steppers, bottom-left canvas mission cards, and
 * bottom-right inspector Consent Airlock buttons.
 */
export function ToastStack({
  items,
  onDismiss,
}: {
  items: ToastNotice[];
  onDismiss: (id: string) => void;
  liftForFooter?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 left-1/2 z-[60] flex w-max max-w-[92vw] -translate-x-1/2 flex-col items-center gap-2 sm:max-w-md"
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
