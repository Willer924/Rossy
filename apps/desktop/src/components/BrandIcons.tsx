import { useId, type SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

/** Google Antigravity: ascending gravity arch with four-color Google spectrum */
export function AntigravityIcon({ className = "h-4 w-4", ...props }: IconProps) {
  const gradId = useId();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <defs>
        <linearGradient id={gradId} x1="3" y1="20" x2="21" y2="4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="38%" stopColor="#34A853" />
          <stop offset="72%" stopColor="#FBBC05" />
          <stop offset="100%" stopColor="#EA4335" />
        </linearGradient>
      </defs>
      <path
        d="M5.2 19.2C7.4 13.1 9.5 4.8 12 4.8C14.5 4.8 16.6 13.1 18.8 19.2C19.2 20.1 18.1 20.8 17.3 20.1C15.4 18.5 13.9 16.9 12 16.9C10.1 16.9 8.6 18.5 6.7 20.1C5.9 20.8 4.8 20.1 5.2 19.2Z"
        fill={`url(#${gradId})`}
      />
      <circle cx="12" cy="12.2" r="2.1" fill="var(--color-surface)" />
    </svg>
  );
}

/** OpenAI Codex: official 6-lobe geometric knot */
export function CodexIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" {...props}>
      <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.896zm16.597 3.855-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08L8.704 5.46a.795.795 0 0 0-.393.681zm1.097-2.365 2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5Z" />
    </svg>
  );
}

/** Anthropic Claude Code: warm terracotta starburst */
export function ClaudeIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <g stroke="#D97757" strokeWidth="2.15" strokeLinecap="round">
        <line x1="12" y1="2.8" x2="12" y2="21.2" />
        <line x1="2.8" y1="12" x2="21.2" y2="12" />
        <line x1="5.5" y1="5.5" x2="18.5" y2="18.5" />
        <line x1="18.5" y1="5.5" x2="5.5" y2="18.5" />
        <line x1="8.3" y1="3.7" x2="15.7" y2="20.3" />
        <line x1="20.3" y1="8.3" x2="3.7" y2="15.7" />
      </g>
      <circle cx="12" cy="12" r="2.6" fill="#D97757" />
    </svg>
  );
}

/** Tencent WorkBuddy: vibrant blue collaborative spark badge */
export function WorkBuddyIcon({ className = "h-4 w-4", ...props }: IconProps) {
  const gradId = useId();
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <defs>
        <linearGradient id={gradId} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1A73FF" />
          <stop offset="100%" stopColor="#0044CC" />
        </linearGradient>
      </defs>
      <rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill={`url(#${gradId})`} />
      <path
        d="M6.4 8.2L8.7 15.6L11.2 10.1L13.7 15.6L16.1 8.2"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="17.8" cy="15.2" r="1.4" fill="#67E8F9" />
    </svg>
  );
}

/** Feishu / Lark: iconic dual-tone folded wing */
export function FeishuIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path d="M4 5.5L13.2 11.4L9.2 19.2L4 14.5V5.5Z" fill="#00D6B9" />
      <path d="M13.2 11.4L20.5 7.4L15.4 17.6L9.2 19.2L13.2 11.4Z" fill="#3370FF" />
      <path d="M4 5.5L14.8 4.4L13.2 11.4L4 5.5Z" fill="#1456F0" />
    </svg>
  );
}

/** DingTalk: iconic winged lightning emblem */
export function DingTalkIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <circle cx="12" cy="12" r="9.8" fill="#0089FF" />
      <path
        d="M7.2 8.2C9.6 9.1 13.8 10.1 16.8 9.8C16.1 11.5 14.9 12.8 13.6 13.4L15.4 13.9L11.1 18.6L11.9 14.8L9.6 14.4C8.4 13.4 7.5 11.2 7.2 8.2Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

/** WeCom (企业微信): clean overlapping blue & green bubbles */
export function WeComIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M3.2 10.6C3.2 6.8 6.8 3.8 11.2 3.8C15.6 3.8 19.2 6.8 19.2 10.6C19.2 14.4 15.6 17.4 11.2 17.4C10.1 17.4 9.1 17.2 8.1 16.9L4.7 18.7L5.5 15.4C4.1 14.2 3.2 12.5 3.2 10.6Z"
        fill="#1E80FF"
      />
      <circle cx="8.6" cy="10.4" r="1.15" fill="#FFFFFF" />
      <circle cx="13.4" cy="10.4" r="1.15" fill="#FFFFFF" />
      <circle cx="17.4" cy="16.2" r="4.2" fill="#07C160" stroke="var(--color-surface)" strokeWidth="1.4" />
    </svg>
  );
}

/** Slack: classic four-color octothorpe */
export function SlackIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path d="M6.2 14.5a2.1 2.1 0 1 1-2.1-2.1h2.1v2.1zm1 0a2.1 2.1 0 1 1 4.2 0v5.2a2.1 2.1 0 1 1-4.2 0v-5.2z" fill="#E01E5A" />
      <path d="M9.3 6.2a2.1 2.1 0 1 1 2.1-2.1v2.1H9.3zm0 1a2.1 2.1 0 1 1 0 4.2H4.1a2.1 2.1 0 1 1 0-4.2h5.2z" fill="#36C5F0" />
      <path d="M17.8 9.3a2.1 2.1 0 1 1 2.1 2.1h-2.1V9.3zm-1 0a2.1 2.1 0 1 1-4.2 0V4.1a2.1 2.1 0 1 1 4.2 0v5.2z" fill="#2EB67D" />
      <path d="M14.7 17.8a2.1 2.1 0 1 1-2.1 2.1v-2.1h2.1zm0-1a2.1 2.1 0 1 1 0-4.2h5.2a2.1 2.1 0 1 1 0 4.2h-5.2z" fill="#ECB22E" />
    </svg>
  );
}

/** Apple / macOS silhouette (uses currentColor for light/dark contrast) */
export function AppleOsIcon({ className = "h-3.5 w-3.5", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" {...props}>
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
  );
}

/** Microsoft Windows 4-pane emblem (uses currentColor for light/dark contrast) */
export function WindowsOsIcon({ className = "h-3.5 w-3.5", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" {...props}>
      <path d="M3 4.5 11.2 3.3v8.1H3V4.5zm9.4-1.4L21 2v9.4h-8.6V3.1zM3 12.6h8.2v8.1L3 19.5v-6.9zm9.4 0H21V22l-8.6-1.1v-8.3z" />
    </svg>
  );
}

/** GitHub Octocat mark (uses currentColor for light/dark contrast) */
export function GitHubIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true" {...props}>
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2z" />
    </svg>
  );
}

/**
 * Rossy 1:1 architectural monogram mark for compact chrome (54px Left Rail, small badges).
 * Echoes the watercolor Rossy wordmark spectrum (coral -> amber -> berry -> cobalt -> teal)
 * inside a crisp machined frame with zero heavy 3D gloss.
 */
export function RossyMonogramIcon({ className = "h-7 w-7", ...props }: IconProps) {
  const stemGradId = useId();
  const legGradId = useId();
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true" {...props}>
      <defs>
        <linearGradient id={stemGradId} x1="5" y1="6" x2="25" y2="17" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#EF6C57" />
          <stop offset="48%" stopColor="#F0A83A" />
          <stop offset="100%" stopColor="#D6498B" />
        </linearGradient>
        <linearGradient id={legGradId} x1="12" y1="15" x2="26" y2="27" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#D6498B" />
          <stop offset="52%" stopColor="#4F79F0" />
          <stop offset="100%" stopColor="#1FA184" />
        </linearGradient>
      </defs>
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="6"
        fill="var(--color-surface)"
        stroke="var(--color-rule-strong)"
        strokeWidth="1.2"
      />
      {/* Architectural flourish R echoing the Rossy watercolor ribbon */}
      <path
        d="M8.5 10.6C8.5 7.9 11.4 6.5 15.4 6.5C19.8 6.5 22.8 8.7 22.8 12.1C22.8 15.2 20.1 17.3 15.5 17.3H11.5V24.6"
        stroke={`url(#${stemGradId})`}
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11.5 17.2C14.8 17.2 17.6 18.8 19.7 21.8C20.9 23.5 22.4 24.7 24.4 24.5"
        stroke={`url(#${legGradId})`}
        strokeWidth="3.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="11.5" cy="11.9" r="1.45" fill="#F0A83A" />
    </svg>
  );
}

/** Cursor IDE: faceted geometric prism */
export function CursorIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path d="M12 2.5L20.5 7.4V16.6L12 21.5L3.5 16.6V7.4L12 2.5Z" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" />
      <path d="M12 2.5V12L20.5 7.4" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" opacity="0.7" />
      <path d="M12 12L3.5 7.4M12 12V21.5" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" opacity="0.45" />
    </svg>
  );
}

/** OpenClaw: crisp geometric dual-arc pincer */
export function OpenClawIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M6.5 17.5C4.5 14.5 4.8 9.7 7.8 6.8C9.8 4.9 12.6 4.4 14.8 5.2L11.5 9.2C10.4 10.6 10.5 12.6 11.8 13.8"
        stroke="#D05A32"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path
        d="M17.5 6.5C19.5 9.5 19.2 14.3 16.2 17.2C14.2 19.1 11.4 19.6 9.2 18.8L12.5 14.8C13.6 13.4 13.5 11.4 12.2 10.2"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** LangGraph: directed 3-node state-machine loop */
export function LangGraphIcon({ className = "h-4 w-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true" {...props}>
      <circle cx="6.5" cy="12" r="2.6" stroke="#1F7A52" strokeWidth="1.9" />
      <circle cx="17.5" cy="6.8" r="2.6" stroke="#1F7A52" strokeWidth="1.9" />
      <circle cx="17.5" cy="17.2" r="2.6" stroke="#1F7A52" strokeWidth="1.9" />
      <path d="M9 10.8L15 7.9M9 13.2L15 16.1M17.5 9.6V14.4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity="0.7" />
    </svg>
  );
}

/** Normalize an agent kind OR free-text agent display name to a canonical brand key. */
export function resolveAgentBrandKind(input?: string | null): string {
  const raw = (input ?? "").trim().toLowerCase();
  if (!raw) return "custom";
  if (raw.includes("antigravity") || raw === "agy") return "antigravity";
  if (raw.includes("codex") || raw.includes("openai")) return "codex";
  if (raw.includes("claude")) return "claude_code";
  if (raw.includes("workbuddy")) return "workbuddy";
  if (raw.includes("cursor")) return "cursor";
  if (raw.includes("openclaw")) return "openclaw";
  if (raw.includes("langgraph")) return "langgraph";
  return raw;
}

/** Unified brand icon selector for personal AI clients */
export function AgentBrandIcon({
  kind,
  className = "h-4 w-4",
}: {
  kind: string;
  className?: string;
}) {
  switch (resolveAgentBrandKind(kind)) {
    case "antigravity":
      return <AntigravityIcon className={className} />;
    case "codex":
      return <CodexIcon className={className} />;
    case "claude_code":
      return <ClaudeIcon className={className} />;
    case "workbuddy":
      return <WorkBuddyIcon className={className} />;
    case "cursor":
      return <CursorIcon className={className} />;
    case "openclaw":
      return <OpenClawIcon className={className} />;
    case "langgraph":
      return <LangGraphIcon className={className} />;
    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className} aria-hidden="true">
          <rect x="4" y="6" width="16" height="12" rx="3" />
          <circle cx="9.5" cy="12" r="1.2" fill="currentColor" />
          <circle cx="14.5" cy="12" r="1.2" fill="currentColor" />
        </svg>
      );
  }
}
