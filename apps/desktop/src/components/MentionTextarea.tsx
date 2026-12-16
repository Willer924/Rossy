import { useMemo, useRef, useState } from "react";
import { GROUP_COLOR_TOKENS } from "../tokens";
import type { Member, ProjectGroup } from "../types";
import { Avatar, GroupSwatch } from "./Identity";

interface MentionOption {
  kind: "member" | "group";
  id: string;
  label: string;
  hint: string;
  memberIds: string[];
  color?: string;
}

/**
 * Textarea with `@` mention autocomplete for members and peer groups.
 * Selecting a member or group inserts `@名称 ` and reports the referenced
 * member IDs via `onMentionMemberIds` so request targets stay synced automatically.
 */
export function MentionTextarea({
  value,
  onChange,
  onMentionMemberIds,
  onSubmitShortcut,
  members,
  groups,
  rows = 2,
  placeholder,
  disabled = false,
  className = "",
}: {
  value: string;
  onChange: (next: string) => void;
  onMentionMemberIds?: (memberIds: string[]) => void;
  onSubmitShortcut?: () => void;
  members: Member[];
  groups: ProjectGroup[];
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const [mentionRange, setMentionRange] = useState<{ start: number; end: number; query: string } | null>(
    null,
  );
  const [activeIdx, setActiveIdx] = useState(0);

  const activeGroups = useMemo(() => groups.filter((g) => !g.archivedAt), [groups]);

  const options = useMemo<MentionOption[]>(() => {
    if (!mentionRange) return [];
    const q = mentionRange.query.trim().toLowerCase();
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
  }, [mentionRange, members, activeGroups]);

  function detectMention(text: string, caret: number) {
    const before = text.slice(0, caret);
    const m = /(?:^|[\s，。；：、(!（【])@([^\s@，。；：、)）】]{0,20})$/.exec(before);
    if (!m) {
      setMentionRange(null);
      return;
    }
    const query = m[1] ?? "";
    const start = caret - query.length - 1;
    setMentionRange({ start, end: caret, query });
    setActiveIdx(0);
  }

  function applyOption(opt: MentionOption) {
    if (!mentionRange) return;
    const inserted = `@${opt.label} `;
    const next = `${value.slice(0, mentionRange.start)}${inserted}${value.slice(mentionRange.end)}`;
    const nextCaret = mentionRange.start + inserted.length;
    onChange(next);
    if (opt.memberIds.length > 0) {
      onMentionMemberIds?.(opt.memberIds);
    }
    setMentionRange(null);
    requestAnimationFrame(() => {
      if (ref.current) {
        ref.current.focus();
        ref.current.setSelectionRange(nextCaret, nextCaret);
      }
    });
  }

  const menuOpen = mentionRange !== null && options.length > 0;

  return (
    <div className="relative flex-1">
      {menuOpen && (
        <div
          role="listbox"
          aria-label="提及成员或小组"
          className="absolute bottom-full left-0 z-30 mb-1.5 max-h-56 w-full min-w-[220px] overflow-y-auto rounded-card border border-rule bg-surface p-1 shadow-pop"
        >
          <div className="px-2 py-1 text-caption text-ink-3">选择要提及的成员或小组</div>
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
                  ) : (
                    <span className="inline-flex h-[18px] w-[18px] items-center justify-center">
                      <GroupSwatch color={opt.color ?? "var(--color-group-slate)"} />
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
          detectMention(nextVal, e.target.selectionStart ?? nextVal.length);
        }}
        onClick={(e) => {
          const el = e.currentTarget;
          detectMention(el.value, el.selectionStart ?? el.value.length);
        }}
        onBlur={() => {
          setTimeout(() => setMentionRange(null), 120);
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
              setMentionRange(null);
              return;
            }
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
