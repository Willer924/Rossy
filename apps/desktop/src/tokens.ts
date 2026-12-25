import type { GroupColor } from "./types";

/**
 * Single source for colours used outside className strings (inline styles,
 * React Flow edge / minimap props). Every value is a CSS variable declared in
 * index.css `@theme`, so the palette lives in exactly one place.
 */
export const COLOR = {
  paper: "var(--color-paper)",
  surface: "var(--color-surface)",
  sunken: "var(--color-sunken)",
  elevated: "var(--color-elevated)",
  rule: "var(--color-rule)",
  ruleStrong: "var(--color-rule-strong)",
  ink: "var(--color-ink)",
  ink2: "var(--color-ink-2)",
  ink3: "var(--color-ink-3)",
  accent: "var(--color-accent)",
  accentSoft: "var(--color-accent-soft)",
  collide: "var(--color-collide)",
  collideSoft: "var(--color-collide-soft)",
  wait: "var(--color-wait)",
  waitSoft: "var(--color-wait-soft)",
  done: "var(--color-done)",
  doneSoft: "var(--color-done-soft)",
  ghost: "var(--color-ghost)",
  ghostSoft: "var(--color-ghost-soft)",
} as const;

/** Six identity hues. Circles only: people and their agents. */
export const IDENTITY_HUES = [
  "var(--color-id-blue)",
  "var(--color-id-teal)",
  "var(--color-id-purple)",
  "var(--color-id-orange)",
  "var(--color-id-olive)",
  "var(--color-id-rose)",
] as const;

let identityOrder = new Map<string, number>();

/**
 * Registers the workspace member order (server listing order is creation order and stable).
 * The first six members get six distinct hues; later members wrap around. Call before render
 * of anything that uses identityColor (App does this when the member list changes).
 */
export function setIdentityOrder(memberIds: readonly string[]): void {
  identityOrder = new Map(memberIds.map((id, i) => [id, i]));
}

/** memberId -> identity hue. Registered members by order; unknown ids fall back to FNV-1a. */
export function identityColor(memberId: string | null | undefined): string {
  if (!memberId) return COLOR.ink3;
  const idx = identityOrder.get(memberId);
  if (idx !== undefined) return IDENTITY_HUES[idx % IDENTITY_HUES.length];
  let h = 0x811c9dc5;
  for (let i = 0; i < memberId.length; i += 1) {
    h ^= memberId.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return IDENTITY_HUES[(h >>> 0) % IDENTITY_HUES.length];
}

/**
 * Avatar initial. Names containing Latin letters use the first letter
 * ("小王的 Codex" -> "C"); Chinese names use the last character, which is
 * usually the given name ("后端小王" -> "王").
 */
export function initialOf(name: string | null | undefined): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return "?";
  const latin = trimmed.match(/[A-Za-z]/);
  if (latin) return latin[0].toUpperCase();
  const chars = Array.from(trimmed.replace(/\s+/g, ""));
  return chars[chars.length - 1] ?? "?";
}

/**
 * Group palette. Groups are drawn as a small square swatch + name, never as a
 * card spine, and their hues are muted so they never read as identity colours.
 * Field names are kept for compatibility with existing call sites:
 *  - spine: swatch colour
 *  - bg / border / text: neutral chip styling around the swatch
 *  - halo: light wash used by the group lens on the canvas
 */
export const GROUP_COLOR_TOKENS: Record<
  GroupColor,
  { label: string; spine: string; bg: string; border: string; text: string; halo: string }
> = {
  terracotta: groupTokens("赤陶", "terracotta"),
  sage: groupTokens("鼠尾草", "sage"),
  ochre: groupTokens("赭石", "ochre"),
  slate: groupTokens("暮蓝", "slate"),
  plum: groupTokens("梅紫", "plum"),
  stone: groupTokens("岩灰", "stone"),
};

function groupTokens(label: string, key: GroupColor) {
  const swatch = `var(--color-group-${key})`;
  return {
    label,
    spine: swatch,
    bg: COLOR.surface,
    border: COLOR.rule,
    text: COLOR.ink2,
    halo: `color-mix(in srgb, ${swatch} 16%, transparent)`,
  };
}
