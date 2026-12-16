import { useMemo, useRef, useState } from "react";
import { GROUP_COLOR_TOKENS } from "../tokens";
import type { EnrichedWorkNode, Member, ProjectGroup } from "../types";
import { Avatar, GroupSwatch } from "./Identity";

interface MentionOption {
  kind: "member" | "group" | "node";
  id: string;
  label: string;
  hint: string;
  memberIds: string[];
  color?: string;
}

type TriggerKind = "@" | "#";

/**
 * Textarea with `@` mention autocomplete (members & peer groups) and optional `#`
 * predecessor node reference autocomplete.
 * Selecting a member/group inserts `@名称 ` and reports member IDs; selecting a node
 * inserts `#节点标题 ` and reports the node ID via `onReferenceNodeId`.
 */
export function MentionTextarea({
  value,
  onChange,
  onMentionMemberIds,
  onReferenceNodeId,
  onSubmitShortcut,
  members,
  groups,
  nodes,
  activeGroupId = null,
  excludeNodeId,
  submitOnEnter = false,
  rows = 2,
  placeholder,
  disabled = false,
  className = "",
}: {
  value: string;
  onChange: (next: string) => void;
  onMentionMemberIds?: (memberIds: string[]) => void;
  onReferenceNodeId?: (nodeId: string) => void;
  onSubmitShortcut?: () => void;
  members: Member[];
  groups: ProjectGroup[];
  nodes?: EnrichedWorkNode[];
  activeGroupId?: string | null;
  excludeNodeId?: string;
  submitOnEnter?: boolean;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [triggerRange, setTriggerRange] = useState<{
    trigger: TriggerKind;
    start: number;
    end: number;
    query: string;
  } | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);

  const activeGroups = useMemo(() => groups.filter((g) => !g.archivedAt), [groups]);

  const options = useMemo<MentionOption[]>(() => {
    if (!triggerRange) return [];
    const q = triggerRange.query.trim().toLowerCase();

    if (triggerRange.trigger === "#") {
      if (!nodes || nodes.length === 0) return [];
      const matching = nodes
        .filter((n) => n.id !== excludeNodeId)
        .filter(
          (n) =>
            !q ||
            n.title.toLowerCase().includes(q) ||
            n.description.toLowerCase().includes(q) ||
            n.id.toLowerCase().includes(q),
        )
        .sort((a, b) => {
          const aInGrp = activeGroupId && (a.groupIds ?? []).includes(activeGroupId) ? 1 : 0;
          const bInGrp = activeGroupId && (b.groupIds ?? []).includes(activeGroupId) ? 1 : 0;
          if (aInGrp !== bInGrp) return bInGrp - aInGrp;
          return b.createdAt.localeCompare(a.createdAt);
        });

      return matching.slice(0, 8).map((n) => {
        const firstGrp = activeGroups.find((g) => (n.groupIds ?? []).includes(g.id));
        const gt = firstGrp
          ? GROUP_COLOR_TOKENS[firstGrp.color] ?? GROUP_COLOR_TOKENS.terracotta
          : null;
        return {
          kind: "node",
          id: n.id,
          label: n.title,
          hint: firstGrp ? `${n.priority ?? "P2"} ${firstGrp.name}` : (n.priority ?? "P2"),
          memberIds: [],
          ...(gt ? { color: gt.spine } : {}),
        };
      });
    }

    const memberOpts: MentionOption[] = members
      .filter(
        (m) =>
          !q ||
          m.displayName.toLowerCase().includes(q) ||
          m.id.toLowerCase().includes(q) ||
          (m.manifest?.roles ?? []).some((r) => r.toLowerCase().includes(q)),
      )
      .map((m) => ({
        kind: "member",
        id: m.id,
        label: m.displayName,
        hint: (m.manifest?.roles ?? []).slice(0, 2).join(" / ") || "成员",
        memberIds: [m.id],
      }));

    const groupOpts: MentionOption[] = activeGroups
      .filter((g) => !q || g.name.toLowerCase().includes(q))
      .map((g) => {
        const gt = GROUP_COLOR_TOKENS[g.color] ?? GROUP_COLOR_TOKENS.terracotta;
        return {
          kind: "group",
          id: g.id,
          label: g.name,
          hint: `小组 ${g.memberIds.length} 人`,
          memberIds: g.memberIds,
          color: gt.spine,
        };
      });

    return [...memberOpts, ...groupOpts].slice(0, 8);
  }, [triggerRange, members, activeGroups, nodes, activeGroupId, excludeNodeId]);

  function detectTrigger(text: string, caret: number) {
    const before = text.slice(0, caret);
    const mentionMatch = /(?:^|[\s，。；：、(!（\u3010])@([^\s@，。；：、)）\u3011]{0,20})$/.exec(before);
    if (mentionMatch) {
      const query = mentionMatch[1] ?? "";
      const start = caret - query.length - 1;
      setTriggerRange({ trigger: "@", start, end: caret, query });
      setActiveIdx(0);
      return;
    }
    if (nodes && nodes.length > 0 && onReferenceNodeId) {
      const nodeMatch = /(?:^|[\s，。；：、(!（\u3010])#([^\s#，。；：、)）\u3011]{0,24})$/.exec(before);
      if (nodeMatch) {
        const query = nodeMatch[1] ?? "";
        const start = caret - query.length - 1;
        setTriggerRange({ trigger: "#", start, end: caret, query });
        setActiveIdx(0);
        return;
      }
    }
    setTriggerRange(null);
  }

  function applyOption(opt: MentionOption) {
    if (!triggerRange) return;
    const shortLabel =
      opt.kind === "node" && opt.label.length > 18 ? `${opt.label.slice(0, 18)}…` : opt.label;
    const inserted = `${triggerRange.trigger}${shortLabel} `;
    const next = `${value.slice(0, triggerRange.start)}${inserted}${value.slice(triggerRange.end)}`;
    const nextCaret = triggerRange.start + inserted.length;
    onChange(next);
    if (opt.kind === "node") {
      onReferenceNodeId?.(opt.id);
    } else if (opt.memberIds.length > 0) {
      onMentionMemberIds?.(opt.memberIds);
    }
    setTriggerRange(null);
    requestAnimationFrame(() => {
      if (ref.current) {
        ref.current.focus();
        ref.current.setSelectionRange(nextCaret, nextCaret);
      }
    });
  }

  const menuOpen = triggerRange !== null && options.length > 0;

  return (
    <div className="relative flex-1">
      {menuOpen && (
        <div
          role="listbox"
          aria-label={triggerRange.trigger === "#" ? "选择前置节点" : "提及成员或小组"}
          className="absolute bottom-full left-0 z-30 mb-1.5 max-h-56 w-full min-w-[240px] overflow-y-auto rounded-card border border-rule bg-surface p-1 shadow-pop"
        >
          <div className="px-2 py-1 text-caption text-ink-3">
            {triggerRange.trigger === "#" ? "选择要设为前置的节点" : "选择要提及的成员或小组"}
          </div>
          {options.map((opt, idx) => {
            const focused = idx === activeIdx;
            return (
              <button
                key={`${opt.kind}:${opt.id}`}
                type="button"
                role="option"
                aria-selected={focused}
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyOption(opt);
                }}
                onMouseEnter={() => setActiveIdx(idx)}
                className={`flex w-full items-center justify-between gap-2 rounded-btn px-2 py-1.5 text-left text-body ${
                  focused ? "bg-sunken text-ink" : "text-ink-2 hover:bg-sunken hover:text-ink"
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {opt.kind === "member" ? (
                    <Avatar memberId={opt.id} name={opt.label} size={18} />
                  ) : opt.kind === "group" ? (
                    <span className="inline-flex h-[18px] w-[18px] items-center justify-center">
                      <GroupSwatch color={opt.color ?? "var(--color-group-slate)"} />
                    </span>
                  ) : (
                    <span className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center">
                      {opt.color ? (
                        <GroupSwatch color={opt.color} />
                      ) : (
                        <span className="h-2 w-2 rounded-full bg-rule-strong" />
                      )}
                    </span>
                  )}
                  <span className="truncate font-medium text-ink">{opt.label}</span>
                </span>
                <span className="shrink-0 text-caption text-ink-3">{opt.hint}</span>
              </button>
            );
          })}
        </div>
      )}

      <textarea
        ref={ref}
        rows={rows}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        className={className}
        onChange={(e) => {
          const nextVal = e.target.value;
          onChange(nextVal);
          detectTrigger(nextVal, e.target.selectionStart ?? nextVal.length);
        }}
        onClick={(e) => {
          const el = e.currentTarget;
          detectTrigger(el.value, el.selectionStart ?? el.value.length);
        }}
        onBlur={() => {
          setTimeout(() => setTriggerRange(null), 120);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (menuOpen) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActiveIdx((i) => (i + 1) % options.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setActiveIdx((i) => (i - 1 + options.length) % options.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              const chosen = options[activeIdx];
              if (chosen) applyOption(chosen);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setTriggerRange(null);
              return;
            }
          }
          if (submitOnEnter && e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onSubmitShortcut?.();
            return;
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            onSubmitShortcut?.();
          }
        }}
      />
    </div>
  );
}
