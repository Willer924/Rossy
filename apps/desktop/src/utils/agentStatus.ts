import { CURRENT_ROSSY_PLUGIN_VERSION } from "../../../../packages/protocol/src/types.ts";
import type { RossyLocale } from "./i18nCore";
import type { AgentInfo } from "../types";

/** Window within which a genuine MCP/REST heartbeat marks a personal Agent as actively working. */
export const AGENT_ACTIVE_WINDOW_MS = 15 * 60 * 1000;

/** Latest recommended local Rossy plugin bundle version (single source of truth from @rossy/protocol). */
export const CURRENT_PLUGIN_VERSION = CURRENT_ROSSY_PLUGIN_VERSION;

function parseSemverTuple(raw: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isAgentPluginOutdated(
  agent: Pick<AgentInfo, "revokedAt" | "kind" | "pluginVersion">,
  targetVersion = CURRENT_PLUGIN_VERSION,
): boolean {
  if (agent.revokedAt) return false;
  const raw = (agent.pluginVersion ?? "").trim();
  if (!raw) return false;
  if (raw.toLowerCase() === "legacy") return true;
  const cur = parseSemverTuple(raw);
  const req = parseSemverTuple(targetVersion);
  if (!cur || !req) return false;
  for (let i = 0; i < 3; i += 1) {
    if (cur[i]! < req[i]!) return true;
    if (cur[i]! > req[i]!) return false;
  }
  return false;
}

export function selectOutdatedPersonalAgents(
  agents: AgentInfo[],
  currentMemberId: string,
  targetVersion = CURRENT_PLUGIN_VERSION,
): AgentInfo[] {
  return agents.filter(
    (a) =>
      a.ownerMemberId === currentMemberId &&
      !a.revokedAt &&
      isAgentPluginOutdated(a, targetVersion),
  );
}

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

export function formatRelativeActivity(
  iso: string | undefined,
  nowMs: number,
  locale: RossyLocale = "zh",
): string {
  const en = locale === "en";
  if (!iso) return en ? "never called" : "尚未调用";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return en ? "never called" : "尚未调用";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return en ? "just now" : "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return en ? `${diffMin}m ago` : `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return en ? `${diffHr}h ago` : `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return en ? `${diffDay}d ago` : `${diffDay} 天前`;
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
  locale: RossyLocale = "zh",
): PersonalAgentStatus {
  const en = locale === "en";
  const connected = agents.filter((a) => !a.revokedAt);
  const teamConnectedCount = connected.length;
  const teamActiveCount = connected.filter((a) => isAgentRecentlyActive(a, nowMs)).length;

  const myAgents = connected.filter((a) => a.ownerMemberId === currentMemberId);
  const myActive = myAgents.filter((a) => isAgentRecentlyActive(a, nowMs));
  const teamSuffix =
    teamConnectedCount > myAgents.length
      ? en
        ? ` · ${teamConnectedCount} team agents connected${teamActiveCount > 0 ? ` (${teamActiveCount} live)` : ""}`
        : ` · 团队共 ${teamConnectedCount} 个已接入${teamActiveCount > 0 ? `（${teamActiveCount} 个活跃）` : ""}`
      : "";

  if (myAgents.length === 0) {
    return {
      state: "unconfigured",
      label: en ? "Connect My Agent" : "接入我的 Agent",
      tooltip: en
        ? `No personal agent connected yet. Click to set up MCP / Token.${teamSuffix}`
        : `本人尚未接入个人 Agent，点击配置 MCP / Token${teamSuffix}`,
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
        label: en ? `${kind} Live` : `${kind} 活跃`,
        tooltip: en
          ? `${a.name} · Last call: ${formatRelativeActivity(a.lastHeartbeatAt, nowMs, locale)}${teamSuffix}`
          : `${a.name} · 最近调用：${formatRelativeActivity(a.lastHeartbeatAt, nowMs, locale)}${teamSuffix}`,
        myAgentCount: 1,
        myActiveCount: 1,
        teamConnectedCount,
        teamActiveCount,
      };
    }
    const hasEverCalled = Boolean(a.lastHeartbeatAt);
    return {
      state: "standby",
      label: hasEverCalled
        ? en
          ? `${kind} Standby`
          : `${kind} 待命`
        : en
          ? `${kind} Pending`
          : `${kind} 待接入`,
      tooltip: hasEverCalled
        ? en
          ? `${a.name} · Standby (last call: ${formatRelativeActivity(a.lastHeartbeatAt, nowMs, locale)})${teamSuffix}`
          : `${a.name} · 已接入待命（最近调用：${formatRelativeActivity(a.lastHeartbeatAt, nowMs, locale)}）${teamSuffix}`
        : en
          ? `${a.name} · Token issued, waiting for first MCP call. Click for setup.${teamSuffix}`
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
        ? en
          ? "live"
          : "活跃"
        : a.lastHeartbeatAt
          ? en
            ? "standby"
            : "待命"
          : en
            ? "pending"
            : "待接入";
      return `${k} ${st}`;
    })
    .join(" / ");

  if (myActive.length > 0) {
    return {
      state: "active",
      label: en
        ? `My Agents · ${myActive.length}/${myAgents.length} Live`
        : `我的 Agent · ${myActive.length}/${myAgents.length} 活跃`,
      tooltip: `${detail}${teamSuffix}`,
      myAgentCount: myAgents.length,
      myActiveCount: myActive.length,
      teamConnectedCount,
      teamActiveCount,
    };
  }

  return {
    state: "standby",
    label: en
      ? `My Agents · ${myAgents.length} Standby`
      : `我的 Agent · ${myAgents.length} 待命`,
    tooltip: `${detail}${teamSuffix}`,
    myAgentCount: myAgents.length,
    myActiveCount: 0,
    teamConnectedCount,
    teamActiveCount,
  };
}
