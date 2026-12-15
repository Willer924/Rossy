import type { AgentKind, InferredNodeStatus, PriorityLevel, ProjectTrack } from "../types";

const STATUS_META: Record<
  InferredNodeStatus,
  { label: string; dotColor: string; textColor: string }
> = {
  blocked: {
    label: "已阻塞",
    dotColor: "bg-[#B83B3B]",
    textColor: "text-[#B83B3B]",
  },
  needs_clarification: {
    label: "待统一澄清",
    dotColor: "bg-[#A86411]",
    textColor: "text-[#A86411]",
  },
  pending_owner_confirm: {
    label: "待本人确认",
    dotColor: "bg-[#C96442]",
    textColor: "text-[#C96442]",
  },
  completed: {
    label: "已完成",
    dotColor: "bg-[#2D6A4F]",
    textColor: "text-[#2D6A4F]",
  },
  active: {
    label: "推进中",
    dotColor: "bg-[#C96442]",
    textColor: "text-[#625E55]",
  },
  unassigned: {
    label: "待认领",
    dotColor: "bg-[#938E82]",
    textColor: "text-[#625E55]",
  },
  idle: {
    label: "待启动",
    dotColor: "bg-[#C4BEB2]",
    textColor: "text-[#938E82]",
  },
};

export function InferredStatusBadge({
  status,
  isManualOverride,
}: {
  status: InferredNodeStatus;
  isManualOverride?: boolean;
}) {
  const meta = STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[11.5px] font-medium ${meta.textColor}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dotColor}`} />
      <span>{meta.label}</span>
      {isManualOverride && <span className="text-[10px] opacity-70">(人工)</span>}
    </span>
  );
}

export function TrackBadge({ track }: { track: ProjectTrack }) {
  return (
    <span className="font-tech text-[10px] font-medium tracking-[0.03em] text-[#938E82] uppercase">
      {track === "engineering" ? "ENG · WORKTREE" : "GEN · L3 AUTO"}
    </span>
  );
}

const PRIORITY_STYLE: Record<PriorityLevel, string> = {
  P0: "bg-[#FCECEC] text-[#B83B3B] border-[#F0CBCB]",
  P1: "bg-[#F9EAE3] text-[#C96442] border-[#ECD0C3]",
  P2: "bg-[#F2EFE7] text-[#625E55] border-[#E5DFD3]",
  P3: "bg-[#F7F5F0] text-[#938E82] border-[#ECE7DC]",
};

export function PriorityBadge({ priority }: { priority?: PriorityLevel }) {
  const p = priority ?? "P2";
  return (
    <span
      className={`font-tech inline-flex items-center rounded border px-1.5 py-[1px] text-[10px] font-semibold leading-tight ${PRIORITY_STYLE[p]}`}
    >
      {p}
    </span>
  );
}

const AGENT_KIND_LABELS: Record<AgentKind, string> = {
  codex: "Codex",
  antigravity: "Antigravity",
  workbuddy: "WorkBuddy",
  openclaw: "OpenClaw",
  langgraph: "LangGraph",
  custom: "Private Agent",
};

export function AgentPill({ kind, name }: { kind: AgentKind; name?: string }) {
  const label = name || AGENT_KIND_LABELS[kind] || "Agent";
  return (
    <span className="font-tech inline-flex items-center rounded-md border border-[#E5DFD3] bg-[#F2EFE7] px-1.5 py-0.5 text-[10px] font-medium text-[#625E55]">
      {label}
    </span>
  );
}
