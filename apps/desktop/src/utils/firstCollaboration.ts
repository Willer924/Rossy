import type { AgentDispatchItem, AgentInfo, EnrichedWorkNode, ProjectSnapshot } from "../types";
import { canViewProject } from "../../../../packages/protocol/src/permissions.ts";
import { canReceiveGrant } from "../../../../packages/protocol/src/delivery.ts";
import { isAgentPluginOutdated, isAgentRecentlyActive } from "./agentStatus.ts";

export type AgentConnectionState = "online" | "registered" | "pending";

export function classifyAgentConnection(
  agent: Pick<AgentInfo, "revokedAt" | "presence" | "lastHeartbeatAt"> | undefined,
  now = Date.now(),
): AgentConnectionState {
  if (!agent || agent.revokedAt) return "pending";
  if (isAgentRecentlyActive(agent, now)) return "online";
  if (agent.lastHeartbeatAt) return "registered";
  return "pending";
}

export const isDemoId = (id?: string) => !!id && /^(?:node|m|agent|art|req|cs)_sim_/.test(id);
export const isDemoNode = (node: EnrichedWorkNode) => !!node.demo || isDemoId(node.id) || node.ownerMemberIds.some(isDemoId);
export function demoDispatch(d: AgentDispatchItem, snapshot: ProjectSnapshot) {
  return [d.nodeId, d.sourceNodeId, d.senderMemberId, d.recipientMemberId, d.artifactId].some(isDemoId) ||
    snapshot.nodes.some(n => (n.id === d.nodeId || n.id === d.sourceNodeId) && isDemoNode(n));
}

export function firstCollaboration(snapshot: ProjectSnapshot, me: string, now = Date.now()) {
  const { project, agents, members, nodes, threadItems } = snapshot;
  const self = members.find(m => m.id === me);
  const teammates = members.filter(m => m.id !== me && !isDemoId(m.id) && canViewProject(project, m));
  const others = new Set(teammates.map(m => m.id));
  const account = !!self && !isDemoId(me);
  const access = account && canViewProject(project, self);
  const mine = agents.filter(a => !a.revokedAt && a.ownerMemberId === me && !isDemoId(a.id));
  const eligible = mine.filter(a => canReceiveGrant(a, me, project.id, "collaboration"));
  const online = eligible.filter(a => classifyAgentConnection(a, now) === "online");
  const registered = eligible.filter(a => classifyAgentConnection(a, now) === "registered");
  const connected = online.length > 0;
  const outdated = online.length > 0 && online.every(a => isAgentPluginOutdated(a, snapshot.serverPluginVersion));
  const dispatches = (snapshot.agentDispatches ?? []).filter(d => d.recipientMemberId === me && d.projectId === project.id);
  const received = dispatches.filter(d => others.has(d.senderMemberId) && !demoDispatch(d, snapshot));
  const demoRead = dispatches.some(d => d.status === "consumed_by_agent" && demoDispatch(d, snapshot));
  const allowed = received.filter(d => d.status === "approved_for_agent" || d.status === "consumed_by_agent");
  const read = allowed.some(d => d.status === "consumed_by_agent" && !!d.consumedAt && !!d.consumedByAgentId &&
    !isDemoId(d.consumedByAgentId));
  const real = new Map(nodes.filter(n => !isDemoNode(n)).map(n => [n.id, n]));
  const pairs = (a?: string, b?: string) => !!a && !!b &&
    ((a === me && others.has(b)) || (b === me && others.has(a)));
  const requests = new Map(threadItems.filter(r => r.kind === "request" && r.request && real.has(r.nodeId))
    .map(r => [r.request!.requestId, r]));
  const reply = threadItems.find(item => {
    if (item.kind !== "reply" || item.visibility !== "public" || !item.body.trim()) return false;
    const req = requests.get(item.reply?.inReplyToRequestId ?? "");
    return req && item.nodeId === req.nodeId && pairs(req.authorMemberId, item.authorMemberId) &&
      req.request?.targetMemberIds.includes(item.authorMemberId);
  });
  const artifact = [...real.values()].some(n => n.artifactRefs.some(a =>
    !isDemoId(a.id) && a.status !== "draft" && a.status !== "superseded" && a.role !== "working_draft" &&
    (a.handoffToMemberIds?.some(id => pairs(a.uploadedByMemberId, id)) ||
      (snapshot.agentDispatches ?? []).some(d => d.artifactId === a.id && !demoDispatch(d, snapshot) &&
        pairs(d.senderMemberId, d.recipientMemberId)))));
  const output = !!reply || artifact;
  return { account, access, mine, eligible, online, registered, teammates, connected, outdated, authorized: allowed.length > 0,
    read, demoRead, output, reply, waiting: allowed.some(d => d.status === "approved_for_agent") };
}

export function webTaskUrl(base: string, projectId: string, nodeId: string) {
  const url = new URL(base);
  if (!["https:", "http:"].includes(url.protocol)) throw new Error("Web address unavailable");
  url.username = url.password = url.search = url.hash = "";
  url.searchParams.set("project", projectId);
  url.searchParams.set("node", nodeId);
  url.searchParams.set("view", "inbox");
  return url.toString();
}
