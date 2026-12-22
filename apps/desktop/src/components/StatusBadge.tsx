import { useI18n } from "../i18n";
import type { AgentKind, InferredNodeStatus, PriorityLevel, ProjectTrack } from "../types";

const STATUS_META: Record<
  InferredNodeStatus,
  { zh: string; en: string; dotColor: string; textColor: string }
> = {
  blocked: {
    zh: "已阻塞",
    en: "Blocked",
    dotColor: "bg-collide",
    textColor: "text-collide",
  },
  needs_clarification: {
    zh: "待确认",
    en: "Needs Input",
    dotColor: "bg-wait",
    textColor: "text-wait",
  },
  pending_owner_confirm: {
    zh: "待本人确认",
    en: "Pending Review",
    dotColor: "bg-wait",
    textColor: "text-wait",
  },
  completed: {
    zh: "已完成",
    en: "Done",
    dotColor: "bg-done",
    textColor: "text-done",
  },
  active: {
    zh: "进行中",
    en: "In Progress",
    dotColor: "bg-ink-3",
    textColor: "text-ink-2",
  },
  unassigned: {
    zh: "待认领",
    en: "Unassigned",
    dotColor: "bg-ink-3",
    textColor: "text-ink-2",
  },
  idle: {
    zh: "未开始",
    en: "Planned",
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
  const { t } = useI18n();
  const isPlannedWait = status === "blocked" && waitingOnPredecessor && !isManualOverride;
  const meta = isPlannedWait
    ? {
        label: t("等待前置", "Waiting"),
        dotColor: "bg-ink-3",
        textColor: "text-ink-2",
      }
    : {
        label: t(STATUS_META[status].zh, STATUS_META[status].en),
        dotColor: STATUS_META[status].dotColor,
        textColor: STATUS_META[status].textColor,
      };
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-caption font-medium ${meta.textColor}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotColor}`} />
      <span>{meta.label}</span>
      {isManualOverride && <span className="text-ink-3">{t("（手动）", "(manual)")}</span>}
    </span>
  );
}

export function TrackBadge({ track }: { track: ProjectTrack }) {
  const { t } = useI18n();
  return (
    <span className="text-caption text-ink-3">
      {track === "engineering" ? t("研发", "Engineering") : t("非研发", "General")}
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
  custom: "Custom Agent",
};

export function AgentPill({ kind, name }: { kind: AgentKind; name?: string }) {
  const { t } = useI18n();
  const label =
    name || (kind === "custom" ? t("自定义 Agent", "Custom Agent") : AGENT_KIND_LABELS[kind]) || "Agent";
  return (
    <span className="inline-flex items-center rounded-tag border border-rule px-1.5 text-caption text-ink-2">
      {label}
    </span>
  );
}
