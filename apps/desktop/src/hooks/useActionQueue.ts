import { useEffect, useMemo, useState } from "react";
import type { ProjectSnapshot } from "../types";
import { selectInboxSummary } from "../utils/inbox";
import { actionGroups, type ActionGroup, type Deferred } from "../utils/actionQueue";

function read(key: string): Deferred {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch { return {}; }
}

export function useActionQueue(snapshot: ProjectSnapshot | null | undefined, me: string) {
  const key = ["rossy:later:v1", snapshot?.project.workspaceId, snapshot?.project.id, me].join(":");
  const [saved, update] = useState(() => ({ key, entries: read(key) }));
  const [tick, refresh] = useState(0);
  useEffect(() => {
    const sync = () => update({ key, entries: read(key) });
    const change = (event: StorageEvent) => { if (event.key === key || event.key === null) sync(); };
    sync();
    window.addEventListener("storage", change);
    window.addEventListener("focus", sync);
    return () => {
      window.removeEventListener("storage", change);
      window.removeEventListener("focus", sync);
    };
  }, [key]);
  const raw = useMemo(() => selectInboxSummary(snapshot, me), [snapshot, me]);
  const groups = useMemo(() => actionGroups(snapshot, me, raw, key === saved.key ? saved.entries : read(key)),
    [snapshot, me, raw, saved, key, tick]);
  const active = useMemo(() => groups.filter(g => !g.until && g.primary.queue !== "waiting"), [groups]);
  const next = groups.reduce((min, group) => Math.min(min, group.until ?? Infinity), Infinity);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timeout = window.setTimeout(() => refresh(v => v + 1), Math.max(10, next - Date.now() + 10));
    return () => window.clearTimeout(timeout);
  }, [next, tick]);

  function postpone(group: ActionGroup, minutes: number) {
    const entries: Deferred = {};
    for (const g of groups) if (g.until) entries[g.id] = { until: g.until, signature: g.signature };
    if (minutes > 0) entries[group.id] = { until: Date.now() + minutes * 60000, signature: group.signature };
    else delete entries[group.id];
    update({ key, entries });
    try { localStorage.setItem(key, JSON.stringify(entries)); } catch { return false; }
    return true;
  }
  return {
    groups, active, postpone, inboxCount: active.length, conflictCount: raw.conflictCount,
    hasBlockingRequest: active.some(g => g.blocking),
  };
}
export type ActionQueue = ReturnType<typeof useActionQueue>;
