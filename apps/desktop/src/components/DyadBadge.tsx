import { memo } from "react";
import { identityColor, initialOf } from "../tokens";
import type { AgentInfo, AgentKind } from "../types";
import { AgentBrandIcon, resolveAgentBrandKind } from "./BrandIcons";

export interface DyadBadgeProps {
  /** Human owner ID (determines consistent identity circle hue). */
  memberId?: string | null;
  /** Human owner display name (used for initial + tooltip + optional label). */
  memberName?: string | null;
  /** Optional AgentInfo object; overrides agentKind / agentName / active when provided. */
  agent?: Pick<AgentInfo, "kind" | "name" | "presence"> | null;
  /** Explicit agent kind or display name string (auto-normalized via resolveAgentBrandKind). */
  agentKind?: AgentKind | string | null;
  /** Optional agent display name for tooltips & expanded labels. */
  agentName?: string | null;
  /** Highlights human circle with ink ring when representing current signed-in user. */
  isMe?: boolean;
  /** Shows subtle Botanical Sage live activity dot next to the agent emblem. */
  active?: boolean;
  /** Size variant: "sm" (canvas cards), "md" (inspector/sheets), "xs" (tight lists). */
  size?: "xs" | "sm" | "md";
  /** Show human + agent names inline (for Inspector headers, Airlock bars, Diplomacy rows). */
  showLabel?: boolean;
  /** Optional custom tooltip title. */
  title?: string;
  className?: string;
}

const SIZE_SPEC = {
  xs: {
    avatarPx: 16,
    avatarFont: 10,
    iconCls: "h-3 w-3",
    padCls: "p-[2px] pr-1.5 gap-1",
    tetherCls: "w-1",
    dotCls: "h-1.5 w-1.5",
  },
  sm: {
    avatarPx: 18,
    avatarFont: 11,
    iconCls: "h-[13px] w-[13px]",
    padCls: "p-[2px] pr-1.5 gap-1",
    tetherCls: "w-1.5",
    dotCls: "h-1.5 w-1.5",
  },
  md: {
    avatarPx: 20,
    avatarFont: 11,
    iconCls: "h-3.5 w-3.5",
    padCls: "p-[3px] pr-2 gap-1.5",
    tetherCls: "w-2",
    dotCls: "h-2 w-2",
  },
} as const;

const KIND_DISPLAY_NAMES: Record<string, string> = {
  antigravity: "Antigravity",
  codex: "Codex",
  claude_code: "Claude Code",
  workbuddy: "WorkBuddy",
  cursor: "Cursor",
  openclaw: "OpenClaw",
  langgraph: "LangGraph",
};

/**
 * Human x Personal Agent Dyad Badge (`[Human Initial Circle]─[<AgentBrandIcon />]`).
 * Surfaces Rossy's BYOA heterogeneous personal agent pairing directly on canvas cards,
 * inspectors, consent airlocks, and Steward diplomacy views.
 */
export const DyadBadge = memo(function DyadBadge({
  memberId,
  memberName,
  agent,
  agentKind,
  agentName,
  isMe = false,
  active,
  size = "sm",
  showLabel = false,
  title,
  className = "",
}: DyadBadgeProps) {
  const spec = SIZE_SPEC[size];
  const color = identityColor(memberId);

  const rawKind = agent?.kind ?? agentKind ?? agent?.name ?? agentName ?? null;
  const resolvedKind = rawKind ? resolveAgentBrandKind(rawKind) : null;
  const hasAgent = Boolean(resolvedKind);
  const resolvedAgentName =
    agent?.name ??
    agentName ??
    (resolvedKind ? KIND_DISPLAY_NAMES[resolvedKind] ?? resolvedKind : undefined);
  const isLive = active ?? agent?.presence === "online";

  const tooltip =
    title ??
    [memberName, resolvedAgentName ? `· ${resolvedAgentName}` : null]
      .filter(Boolean)
      .join(" ")
      .trim();

  return (
    <span
      title={tooltip || undefined}
      className={`inline-flex shrink-0 items-center rounded-full border border-rule bg-surface text-ink transition-colors ${
        hasAgent || showLabel ? spec.padCls : "p-[2px]"
      } ${className}`}
    >
      {/* Human sovereign circle */}
      <span
        className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${
          isMe ? "ring-[1.5px] ring-ink ring-offset-1 ring-offset-surface" : ""
        }`}
        style={{
          width: spec.avatarPx,
          height: spec.avatarPx,
          fontSize: spec.avatarFont,
          lineHeight: 1,
          backgroundColor: color,
        }}
      >
        {initialOf(memberName)}
      </span>

      {showLabel && memberName && (
        <span className="max-w-[96px] truncate pl-0.5 text-caption font-medium text-ink">
          {memberName}
        </span>
      )}

      {hasAgent && resolvedKind && (
        <>
          {/* Physical hairline tether binding personal agent to its human owner */}
          <span aria-hidden className={`h-px shrink-0 bg-rule-strong ${spec.tetherCls}`} />
          <span className="inline-flex shrink-0 items-center gap-1 text-ink">
            <AgentBrandIcon kind={resolvedKind} className={`${spec.iconCls} shrink-0`} />
            {showLabel && resolvedAgentName && (
              <span className="max-w-[112px] truncate font-mono text-caption text-ink-2">
                {resolvedAgentName}
              </span>
            )}
            {isLive && (
              <span
                aria-hidden
                className={`${spec.dotCls} shrink-0 rounded-full bg-done`}
              />
            )}
          </span>
        </>
      )}
    </span>
  );
});
