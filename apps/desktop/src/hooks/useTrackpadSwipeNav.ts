import { useEffect, useRef, useState } from "react";

export interface SwipeNavIndicator {
  direction: "back" | "forward";
  /** Normalized visual progress in [0, 1]. */
  progress: number;
}

const COMMIT_THRESHOLD_PX = 96;
const SHOW_INDICATOR_PX = 20;
const GESTURE_IDLE_MS = 160;
const POST_COMMIT_COOLDOWN_MS = 560;

function hasHorizontalScrollRoom(
  target: EventTarget | null,
  direction: "back" | "forward",
): boolean {
  let el = target instanceof HTMLElement ? target : null;
  while (el && el !== document.body) {
    const style = window.getComputedStyle(el);
    const overflowX = style.overflowX;
    if (
      (overflowX === "auto" || overflowX === "scroll") &&
      el.scrollWidth > el.clientWidth + 2
    ) {
      // Back = swiping fingers right (scrolling left); if scrollLeft > 1, let element scroll first.
      if (direction === "back" && el.scrollLeft > 1) return true;
      // Forward = swiping fingers left (scrolling right); if not at right edge, let element scroll first.
      if (
        direction === "forward" &&
        el.scrollLeft + el.clientWidth < el.scrollWidth - 2
      ) {
        return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

/**
 * macOS natural-scrolling two-finger horizontal swipe navigation for NON-canvas areas.
 * - Two fingers moving RIGHT (wheel deltaX < 0) => Back
 * - Two fingers moving LEFT  (wheel deltaX > 0) => Forward
 * Never hijacks 2D canvas panning (`[data-rossy-canvas="true"]`) or horizontally scrollable tables.
 */
export function useTrackpadSwipeNav({
  enabled,
  canGoBack,
  canGoForward,
  onBack,
  onForward,
}: {
  enabled: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
}): SwipeNavIndicator | null {
  const [indicator, setIndicator] = useState<SwipeNavIndicator | null>(null);
  const accumXRef = useRef(0);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cooldownUntilRef = useRef(0);
  const callbacksRef = useRef({ canGoBack, canGoForward, onBack, onForward });
  callbacksRef.current = { canGoBack, canGoForward, onBack, onForward };

  useEffect(() => {
    if (!enabled) {
      setIndicator(null);
      return;
    }

    const resetGesture = () => {
      accumXRef.current = 0;
      setIndicator(null);
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };

    const onWheel = (e: WheelEvent) => {
      // Ignore pinch-to-zoom or modified wheel events
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Ignore line-mode mouse wheels
      if (e.deltaMode !== 0) return;

      const now = Date.now();
      if (now < cooldownUntilRef.current) return;

      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      // Never intercept inside the 2D workflow canvas (canvas uses 2-finger scroll to pan!)
      if (targetEl?.closest("[data-rossy-canvas='true']")) {
        if (accumXRef.current !== 0) resetGesture();
        return;
      }
      // Don't swipe behind blocking modal dialogs (Settings Center marks data-allow-swipe-nav="true")
      const modal = targetEl?.closest("[role='dialog'][aria-modal='true']");
      if (modal && !modal.hasAttribute("data-allow-swipe-nav")) {
        if (accumXRef.current !== 0) resetGesture();
        return;
      }

      const absX = Math.abs(e.deltaX);
      const absY = Math.abs(e.deltaY);
      if (absX < 2.5 || absX <= absY * 1.55) {
        if (absY > absX * 1.4 && accumXRef.current !== 0) {
          resetGesture();
        }
        return;
      }

      const proposedDir: "back" | "forward" = e.deltaX < 0 ? "back" : "forward";
      if (hasHorizontalScrollRoom(e.target, proposedDir)) {
        if (accumXRef.current !== 0) resetGesture();
        return;
      }

      const { canGoBack: canBack, canGoForward: canFwd, onBack: goBack, onForward: goFwd } =
        callbacksRef.current;
      if (proposedDir === "back" && !canBack) {
        resetGesture();
        return;
      }
      if (proposedDir === "forward" && !canFwd) {
        resetGesture();
        return;
      }

      // If user reversed horizontal direction mid-gesture, restart accumulation cleanly
      if (
        (accumXRef.current < 0 && e.deltaX > 0) ||
        (accumXRef.current > 0 && e.deltaX < 0)
      ) {
        accumXRef.current = 0;
      }

      accumXRef.current += e.deltaX;
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
      resetTimerRef.current = setTimeout(resetGesture, GESTURE_IDLE_MS);

      const mag = Math.abs(accumXRef.current);
      if (mag >= COMMIT_THRESHOLD_PX) {
        cooldownUntilRef.current = now + POST_COMMIT_COOLDOWN_MS;
        resetGesture();
        if (proposedDir === "back") goBack();
        else goFwd();
        return;
      }

      if (mag >= SHOW_INDICATOR_PX) {
        const progress = Math.min(
          1,
          (mag - SHOW_INDICATOR_PX) / (COMMIT_THRESHOLD_PX - SHOW_INDICATOR_PX),
        );
        setIndicator({ direction: proposedDir, progress });
      }
    };

    window.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      window.removeEventListener("wheel", onWheel);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    };
  }, [enabled]);

  return indicator;
}
