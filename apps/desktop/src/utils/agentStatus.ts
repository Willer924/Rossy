import type { AgentInfo } from "../types";

/** Window within which a genuine MCP/REST heartbeat marks a personal Agent as actively working. */
export const AGENT_ACTIVE_WINDOW_MS = 15 * 60 * 1000;

export const AGENT_KIND_LABEL: Record<string, string> = {
  codex: "Codex",
  claude_code: "Claude",
  cursor: "Cursor",
  antigravity: "Antigravity",
  workbuddy: "WorkBuddy",
  openclaw: "OpenClaw",
  langgraph: "LangGraph",
  custom: "Agent",
};

export type PersonalAgentState = "active" | "standby" | "unconfigured";

export interface PersonalAgentStatus {
  state: PersonalAgentState;
  label: string;
  tooltip: string;
  myAgentCount: number;
  myActiveCount: number;
  teamConnectedCount: number;
  teamActiveCount: number;
}

export function isAgentRecentlyActive(
  agent: Pick<AgentInfo, "revokedAt" | "presence" | "lastHeartbeatAt">,
  nowMs: number,
): boolean {
  if (agent.revokedAt || agent.presence !== "online" || !agent.lastHeartbeatAt) {
    return false;
  }
  const hbMs = Date.parse(agent.lastHeartbeatAt);
  if (!Number.isFinite(hbMs)) return false;
  return nowMs - hbMs <= AGENT_ACTIVE_WINDOW_MS;
}

export function formatRelativeActivity(iso: string | undefined, nowMs: number): string {
  if (!iso) return "尚未调用";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "尚未调用";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  return `${Math.floor(diffHr / 24)} 天前`;
}

/**
 * Computes the left-rail personal Agent status for the currently signed-in member.
 * Always prioritizes the current member's own Agents so newly onboarded cloud users
 * are never misled by teammates' Agent counts.
 */
export function selectPersonalAgentStatus(
  agents: AgentInfo[],
  currentMemberId: string,
  nowMs = Date.now(),
): PersonalAgentStatus {
  const connected = agents.filter((a) => !a.revokedAt);
  const teamConnectedCount = connected.length;
  const teamActiveCount = connected.filter((a) => isAgentRecentlyActive(a, nowMs)).length;

  const myAgents = connected.filter((a) => a.ownerMemberId === currentMemberId);
  const myActive = myAgents.filter((a) => isAgentRecentlyActive(a, nowMs));
  const teamSuffix =
    teamConnectedCount > myAgents.length
      ? ` · 团队共 ${teamConnectedCount} 个已接入${teamActiveCount > 0 ? `（${teamActiveCount} 个活跃）` : ""}`
      : "";

  if (myAgents.length === 0) {
    return {
      state: "unconfigured",
      label: "接入我的 Agent",
      tooltip: `本人尚未接入个人 Agent，点击配置 MCP / Token${teamSuffix}`,
      myAgentCount: 0,
      myActiveCount: 0,
      teamConnectedCount,
      teamActiveCount,
    };
  }

  if (myAgents.length === 1) {
    const a = myAgents[0]!;
    const kind = AGENT_KIND_LABEL[a.kind] ?? a.kind;
    if (isAgentRecentlyActive(a, nowMs)) {
      return {
        state: "active",
        label: `${kind} 活跃`,
        tooltip: `${a.name} · 最近调用：${formatRelativeActivity(a.lastHeartbeatAt, nowMs)}${teamSuffix}`,
        myAgentCount: 1,
        myActiveCount: 1,
        teamConnectedCount,
        teamActiveCount,
      };
    }
    const hasEverCalled = Boolean(a.lastHeartbeatAt);
    return {
      state: "standby",
      label: hasEverCalled ? `${kind} 待命` : `${kind} 待接入`,
      tooltip: hasEverCalled
        ? `${a.name} · 已接入待命（最近调用：${formatRelativeActivity(a.lastHeartbeatAt, nowMs)}）${teamSuffix}`
        : `${a.name} · Token 已生成，尚未收到首次 MCP 调用，点击查看接入配置${teamSuffix}`,
      myAgentCount: 1,
      myActiveCount: 0,
      teamConnectedCount,
      teamActiveCount,
    };
  }

  const detail = myAgents
    .map((a) => {
      const k = AGENT_KIND_LABEL[a.kind] ?? a.kind;
      const st = isAgentRecentlyActive(a, nowMs)
        ? "活跃"
        : a.lastHeartbeatAt
          ? "待命"
          : "待接入";
      return `${k} ${st}`;
    })
    .join(" / ");

  if (myActive.length > 0) {
    return {
      state: "active",
      label: `我的 Agent · ${myActive.length}/${myAgents.length} 活跃`,
      tooltip: `${detail}${teamSuffix}`,
      myAgentCount: myAgents.length,
      myActiveCount: myActive.length,
      teamConnectedCount,
      teamActiveCount,
    };
  }

  return {
    state: "standby",
    label: `我的 Agent · ${myAgents.length} 待命`,
    tooltip: `${detail}${teamSuffix}`,
    myAgentCount: myAgents.length,
    myActiveCount: 0,
    teamConnectedCount,
    teamActiveCount,
  };
}
