import type { AgentKind, InferredNodeStatus, PriorityLevel, ProjectTrack } from "../types";

const STATUS_META: Record<
  InferredNodeStatus,
  { label: string; dotColor: string; textColor: string }
> = {
  blocked: {
    label: "已阻塞",
    dotColor: "bg-collide",
    textColor: "text-collide",
  },
  needs_clarification: {
    label: "待确认",
    dotColor: "bg-wait",
    textColor: "text-wait",
  },
  pending_owner_confirm: {
    label: "待本人确认",
    dotColor: "bg-wait",
    textColor: "text-wait",
  },
  completed: {
    label: "已完成",
    dotColor: "bg-done",
    textColor: "text-done",
  },
  active: {
    label: "进行中",
    dotColor: "bg-ink-3",
    textColor: "text-ink-2",
  },
  unassigned: {
    label: "待认领",
    dotColor: "bg-ink-3",
    textColor: "text-ink-2",
  },
  idle: {
    label: "未开始",
    dotColor: "bg-rule-strong",
    textColor: "text-ink-3",
  },
};

export function InferredStatusBadge({
  status,
  isManualOverride,
  waitingOnPredecessor = false,
}: {
  status: InferredNodeStatus;
  isManualOverride?: boolean;
  waitingOnPredecessor?: boolean;
}) {
  const isPlannedWait = status === "blocked" && waitingOnPredecessor && !isManualOverride;
  const meta = isPlannedWait
    ? {
        label: "等待前置",
        dotColor: "bg-ink-3",
        textColor: "text-ink-2",
      }
    : STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-caption font-medium ${meta.textColor}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotColor}`} />
      <span>{meta.label}</span>
      {isManualOverride && <span className="text-ink-3">（手动）</span>}
    </span>
  );
}

export function TrackBadge({ track }: { track: ProjectTrack }) {
  return (
    <span className="text-caption text-ink-3">
      {track === "engineering" ? "研发" : "非研发"}
    </span>
  );
}

const PRIORITY_STYLE: Record<PriorityLevel, string> = {
  P0: "bg-collide-soft text-collide border-transparent",
  P1: "bg-sunken text-ink border-transparent",
  P2: "bg-sunken text-ink-2 border-transparent",
  P3: "bg-sunken text-ink-3 border-transparent",
};

export function PriorityBadge({ priority }: { priority?: PriorityLevel }) {
  const p = priority ?? "P2";
  return (
    <span
      className={`inline-flex items-center rounded-tag border px-1.5 py-0.5 font-mono text-caption font-semibold leading-none tabular-nums ${PRIORITY_STYLE[p]}`}
    >
      {p}
    </span>
  );
}

const AGENT_KIND_LABELS: Record<AgentKind, string> = {
  codex: "Codex",
  claude_code: "Claude Code",
  cursor: "Cursor",
  antigravity: "Antigravity",
  workbuddy: "WorkBuddy",
  openclaw: "OpenClaw",
  langgraph: "LangGraph",
  custom: "自定义 Agent",
};

export function AgentPill({ kind, name }: { kind: AgentKind; name?: string }) {
  const label = name || AGENT_KIND_LABELS[kind] || "Agent";
  return (
    <span className="inline-flex items-center rounded-tag border border-rule px-1.5 text-caption text-ink-2">
      {label}
    </span>
  );
}
