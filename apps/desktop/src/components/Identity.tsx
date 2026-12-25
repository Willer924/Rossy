import { identityColor, initialOf } from "../tokens";
import type { AgentKind } from "../types";
import { AgentBrandIcon, resolveAgentBrandKind } from "./BrandIcons";

/**
 * Identity primitives. Circles are people; personal agents render their crisp
 * brand emblem (Antigravity / Codex / Claude / WorkBuddy / Cursor / OpenClaw / LangGraph)
 * anchored in their human owner's identity hue. Squares are groups. See DESIGN.md §2.3.
 */

/** Small identity dot, e.g. in a conflict lane or a member list. */
export function IdentityDot({
  memberId,
  agent = false,
  className = "",
}: {
  memberId: string | null | undefined;
  agent?: boolean;
  className?: string;
}) {
  const color = identityColor(memberId);
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 shrink-0 rounded-full ${agent ? "border border-dashed" : ""} ${className}`}
      style={agent ? { borderColor: color } : { backgroundColor: color }}
    />
  );
}

/**
 * Crisp personal Agent avatar rendering the real `<AgentBrandIcon />` SVG inside
 * a machined circular frame accented with its human owner's identity color.
 */
export function AgentAvatar({
  memberId,
  agentKind,
  name,
  size = 20,
  active = false,
  title,
}: {
  memberId?: string | null;
  agentKind?: AgentKind | string | null;
  name?: string | null;
  size?: number;
  active?: boolean;
  title?: string;
}) {
  const ownerColor = identityColor(memberId);
  const resolvedKind = resolveAgentBrandKind(agentKind ?? name);
  const iconPx = Math.max(11, Math.round(size * 0.65));

  return (
    <span
      title={title ?? name ?? undefined}
      className="relative inline-flex shrink-0 items-center justify-center rounded-full border bg-surface text-ink"
      style={{
        width: size,
        height: size,
        borderColor: ownerColor,
      }}
    >
      <span
        className="inline-flex items-center justify-center"
        style={{ width: iconPx, height: iconPx }}
      >
        <AgentBrandIcon kind={resolvedKind} className="h-full w-full" />
      </span>
      {active && (
        <span
          aria-hidden
          className="absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full bg-done ring-[1.5px] ring-surface"
        />
      )}
    </span>
  );
}

/**
 * Human or Agent avatar. A human renders as a filled identity-colored circle with initial;
 * an agent (`agent={true}`) renders its real `<AgentBrandIcon />` emblem via `AgentAvatar`.
 * `isMe` adds an ink outer ring.
 */
export function Avatar({
  memberId,
  name,
  agent = false,
  agentKind,
  isMe = false,
  size = 20,
  title,
}: {
  memberId: string | null | undefined;
  name: string | null | undefined;
  agent?: boolean;
  agentKind?: AgentKind | string | null;
  isMe?: boolean;
  size?: number;
  title?: string;
}) {
  if (agent) {
    return (
      <AgentAvatar
        memberId={memberId}
        agentKind={agentKind ?? name}
        name={name}
        size={size}
        title={title}
      />
    );
  }

  const color = identityColor(memberId);
  return (
    <span
      title={title ?? name ?? undefined}
      className={`inline-flex shrink-0 items-center justify-center rounded-full text-caption font-semibold text-white ${
        isMe ? "ring-[1.5px] ring-ink ring-offset-1 ring-offset-surface" : ""
      }`}
      style={{
        width: size,
        height: size,
        fontSize: size <= 20 ? 11 : 12,
        lineHeight: 1,
        backgroundColor: color,
      }}
    >
      {initialOf(name)}
    </span>
  );
}

/** Square group swatch. Never used as a card spine. */
export function GroupSwatch({ color, className = "" }: { color: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 shrink-0 ${className}`}
      style={{ backgroundColor: color }}
    />
  );
}
