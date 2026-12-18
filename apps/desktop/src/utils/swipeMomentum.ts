export interface MomentumDrainState {
  active: boolean;
  /** Direction sign of the committed swipe's deltaX (-1 for back / right swipe, +1 for forward / left swipe). */
  sign: -1 | 1;
  startedAt: number;
  lastEventAt: number;
  lastAbsX: number;
  peakAbsX: number;
  hasDecayed: boolean;
}

export interface WheelSample {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/** Silence duration that reliably signals macOS trackpad momentum has settled. */
export const DRAIN_IDLE_GAP_MS = 140;
/** Short window immediately after commit where residual finger motion is always absorbed. */
export const DRAIN_GRACE_MS = 220;
/** Hard safety ceiling so an abnormal stream can never stall canvas interaction. */
export const DRAIN_MAX_MS = 1400;

export function createMomentumDrain(
  sign: -1 | 1,
  now: number,
  initialAbsX: number,
): MomentumDrainState {
  const mag = Math.abs(initialAbsX);
  return {
    active: true,
    sign,
    startedAt: now,
    lastEventAt: now,
    lastAbsX: mag,
    peakAbsX: mag,
    hasDecayed: false,
  };
}

/**
 * Decides whether a wheel event arriving right after a swipe-nav commit belongs
 * to the trailing macOS trackpad inertia of that swipe (and should be swallowed
 * before reaching React Flow's `panOnScroll`), or represents a fresh user gesture.
 */
export function evaluateMomentumDrain(
  state: MomentumDrainState | null,
  sample: WheelSample,
  now: number,
): { absorb: boolean; nextState: MomentumDrainState | null } {
  if (!state || !state.active) {
    return { absorb: false, nextState: null };
  }

  // Always let pinch-to-zoom, modified wheels, or stepped mouse wheels through immediately.
  if (sample.ctrlKey || sample.metaKey || sample.altKey || sample.deltaMode !== 0) {
    return { absorb: false, nextState: null };
  }

  const elapsed = now - state.startedAt;
  const gap = now - state.lastEventAt;
  if (elapsed >= DRAIN_MAX_MS || gap >= DRAIN_IDLE_GAP_MS) {
    return { absorb: false, nextState: null };
  }

  const absX = Math.abs(sample.deltaX);
  const absY = Math.abs(sample.deltaY);

  if (elapsed >= DRAIN_GRACE_MS) {
    // User reversed horizontal direction intentionally
    if (sample.deltaX !== 0 && Math.sign(sample.deltaX) !== state.sign && absX >= 6) {
      return { absorb: false, nextState: null };
    }
    // User switched to a clear vertical scroll gesture
    if (absY >= 10 && absY > absX * 2.2) {
      return { absorb: false, nextState: null };
    }
    // Velocity spiked sharply after already decaying (new two-finger touch-down)
    if (state.hasDecayed && absX > state.lastAbsX * 2.2 + 8) {
      return { absorb: false, nextState: null };
    }
  }

  const nextPeak = Math.max(state.peakAbsX, absX);
  const nextDecayed =
    state.hasDecayed || (nextPeak >= 8 && absX <= nextPeak * 0.65);

  return {
    absorb: true,
    nextState: {
      ...state,
      lastEventAt: now,
      lastAbsX: absX,
      peakAbsX: nextPeak,
      hasDecayed: nextDecayed,
    },
  };
}
