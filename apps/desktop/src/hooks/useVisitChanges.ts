import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectSnapshot } from "../types";
import { changesSince, viewKey, visitPoints, type Visit } from "../utils/overviewState";

function readVisit(key: string): Visit | null {
  try {
    const visit = JSON.parse(localStorage.getItem(key) ?? "null");
    return typeof visit === "object" && !Array.isArray(visit) ? visit : null;
  } catch { return null; }
}

// Keep the baseline fixed until the user leaves the overview or marks the changes seen.
export function useVisitChanges(snapshot: ProjectSnapshot, me: string, visible: boolean) {
  const key = viewKey(snapshot, me, "visit");
  const points = useMemo(() => visitPoints(snapshot), [snapshot]);
  const [baseline, setBaseline] = useState(() => readVisit(key));
  const latest = useRef({ key, points });
  useEffect(() => {
    if (visible) latest.current = { key, points };
  }, [key, points, visible]);
  const save = useCallback(() => {
    if (latest.current.key !== key) return;
    try { localStorage.setItem(key, JSON.stringify(latest.current.points)); } catch { /* memory only */ }
  }, [key]);
  useEffect(() => {
    if (!visible) return;
    setBaseline(readVisit(key));
    // Do not commit the synthetic mount/unmount cycle used by React development checks.
    let mounted = false;
    const id = requestAnimationFrame(() => { mounted = true; });
    window.addEventListener("pagehide", save);
    return () => {
      if (mounted) save();
      cancelAnimationFrame(id);
      window.removeEventListener("pagehide", save);
    };
  }, [key, save, visible]);
  return {
    changed: useMemo(() => changesSince(baseline, points), [baseline, points]),
    markSeen() {
      latest.current = { key, points };
      try { localStorage.setItem(key, JSON.stringify(points)); } catch { /* memory only */ }
      setBaseline(points);
    },
  };
}
