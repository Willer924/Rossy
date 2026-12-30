import type { WorkflowFilterState } from "../types";
export interface OverviewPanel {
  selection: { kind: "handoff" | "versions" | "acceptance" | "review" | "node"; id: string } | null;
  version: string | null;
  node: string | null;
}
export type NavTab = "workflow" | "inbox" | "worktrees";
export type NavWorkflowViewMode = "overview" | "map" | "list";

export interface NavEntry {
  filter?: WorkflowFilterState;
  overview?: OverviewPanel | null;
  tab: NavTab;
  workflowViewMode: NavWorkflowViewMode;
  groupId: string;
  nodeId: string | null;
  settingsSection: string | null;
}

export interface NavHistoryState {
  entries: NavEntry[];
  index: number;
}

export const MAX_NAV_HISTORY = 50;

export function navEntriesEqual(a: NavEntry, b: NavEntry): boolean {
  return (
    a.tab === b.tab &&
    a.workflowViewMode === b.workflowViewMode &&
    a.groupId === b.groupId &&
    a.nodeId === b.nodeId &&
    a.settingsSection === b.settingsSection &&
    JSON.stringify(a.overview ?? null) === JSON.stringify(b.overview ?? null)
  );
}

export function createNavHistory(initial: NavEntry): NavHistoryState {
  return { entries: [initial], index: 0 };
}

export function pushNavEntry(
  state: NavHistoryState,
  next: NavEntry,
): NavHistoryState {
  const current = state.entries[state.index];
  if (current && navEntriesEqual(current, next)) {
    // Editing a filter updates the current location without creating one history entry per keystroke.
    if (next.filter && current.filter !== next.filter) {
      const entries = [...state.entries];
      entries[state.index] = next;
      return { ...state, entries };
    }
    return state;
  }
  const truncated = state.entries.slice(0, state.index + 1);
  truncated.push(next);
  if (truncated.length > MAX_NAV_HISTORY) {
    truncated.shift();
  }
  return {
    entries: truncated,
    index: truncated.length - 1,
  };
}

export function canNavBack(state: NavHistoryState): boolean {
  return state.index > 0;
}

export function canNavForward(state: NavHistoryState): boolean {
  return state.index < state.entries.length - 1;
}

export function stepNavBack(
  state: NavHistoryState,
): { state: NavHistoryState; entry: NavEntry | null } {
  if (!canNavBack(state)) return { state, entry: null };
  const nextIndex = state.index - 1;
  return {
    state: { entries: state.entries, index: nextIndex },
    entry: state.entries[nextIndex] ?? null,
  };
}

export function stepNavForward(
  state: NavHistoryState,
): { state: NavHistoryState; entry: NavEntry | null } {
  if (!canNavForward(state)) return { state, entry: null };
  const nextIndex = state.index + 1;
  return {
    state: { entries: state.entries, index: nextIndex },
    entry: state.entries[nextIndex] ?? null,
  };
}

/**
 * True when keyboard focus is inside a text input / editable surface where
 * macOS Cmd+Left / Cmd+Right must remain native jump-to-start/end-of-line.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  const tag = (el.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  if (el.getAttribute?.("contenteditable") === "true") return true;
  return false;
}
