import { identityColor, initialOf } from "../tokens";

/**
 * Identity primitives. Circles are people and agents (identity hue by
 * memberId hash). Squares are groups. See DESIGN.md §2.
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
 * 20px avatar with initial. A person is a filled circle; an agent is a dashed
 * ring in its owner's hue. `isMe` adds an ink outer ring.
 */
export function Avatar({
  memberId,
  name,
  agent = false,
  isMe = false,
  size = 20,
  title,
}: {
  memberId: string | null | undefined;
  name: string | null | undefined;
  agent?: boolean;
  isMe?: boolean;
  size?: number;
  title?: string;
}) {
  const color = identityColor(memberId);
  return (
    <span
      title={title ?? name ?? undefined}
      className={`inline-flex shrink-0 items-center justify-center rounded-full text-caption font-semibold ${
        agent ? "border-[1.5px] border-dashed bg-surface" : "text-white"
      } ${isMe ? "ring-[1.5px] ring-ink ring-offset-1 ring-offset-surface" : ""}`}
      style={{
        width: size,
        height: size,
        fontSize: size <= 20 ? 11 : 12,
        lineHeight: 1,
        ...(agent ? { borderColor: color, color } : { backgroundColor: color }),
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
