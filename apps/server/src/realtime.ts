import type { ServerResponse } from "node:http";

export interface SseClient {
  id: string;
  memberId?: string;
  workspaceId?: string;
  projectId?: string;
  /** "rossy" for desktop UI SSE events; "mcp" for Streamable HTTP MCP JSON-RPC notifications. */
  protocol?: "rossy" | "mcp";
  /**
   * S4: per-client visibility predicate. When provided, a message is delivered ONLY if this
   * returns true (e.g. viewer can see the message's project / node). Evaluated per broadcast.
   */
  canReceive?: (message: RealtimeMessage) => boolean;
  res: ServerResponse;
}

export interface RealtimeMessage {
  event: string;
  workspaceId?: string;
  projectId?: string;
  /** If set, ONLY clients belonging to this member receive the payload (strict private isolation). */
  onlyMemberId?: string;
  /** If set, ONLY clients belonging to one of these member IDs receive the payload. */
  onlyMemberIds?: string[];
  data: Record<string, unknown>;
}

export class RealtimeHub {
  private readonly clients = new Map<string, SseClient>();
  private readonly broadcastListeners = new Set<(message: RealtimeMessage) => void>();
  private heartbeatTimer?: ReturnType<typeof setInterval>;

  constructor() {
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients.values()) {
        try {
          client.res.write(": ping\n\n");
        } catch {
          this.clients.delete(client.id);
        }
      }
    }, 20_000);
    this.heartbeatTimer.unref?.();
  }

  addClient(client: SseClient): () => void {
    this.clients.set(client.id, client);
    return () => {
      // S22: only remove the entry if it is still THIS client (a reconnect may have reused the id).
      if (this.clients.get(client.id) === client) {
        this.clients.delete(client.id);
      }
    };
  }

  activeMcpSessionCount(): number {
    let count = 0;
    for (const c of this.clients.values()) {
      if (c.protocol === "mcp") count++;
    }
    return count;
  }

  onBroadcast(listener: (message: RealtimeMessage) => void): () => void {
    this.broadcastListeners.add(listener);
    return () => {
      this.broadcastListeners.delete(listener);
    };
  }

  broadcast(message: RealtimeMessage): void {
    for (const listener of this.broadcastListeners) {
      try {
        listener(message);
      } catch {
        // never let a listener break SSE delivery
      }
    }
    const rossyPayload = `event: ${message.event}\ndata: ${JSON.stringify(message.data)}\n\n`;
    const nodeId = typeof message.data.nodeId === "string" ? message.data.nodeId : undefined;
    const mcpResourceUri =
      message.event === "worktree.conflict_detected" || message.event === "github.pr_synced"
        ? "rossy://engineering/worktrees"
        : message.event === "draft.created" ||
            message.event === "request.created" ||
            message.event === "elicitation.opened" ||
            message.event === "graph_changeset.created" ||
            message.event === "graph_changeset.awaiting_you"
          ? "rossy://me/inbox"
          : nodeId
            ? `rossy://nodes/${nodeId}/context`
            : "rossy://projects/overview";

    const mcpNotification = JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/resources/updated",
      params: {
        uri: mcpResourceUri,
        event: message.event,
        projectId: message.projectId,
        ...(nodeId ? { nodeId } : {}),
      },
    });
    const mcpPayload = `event: message\ndata: ${mcpNotification}\n\n`;

    for (const client of this.clients.values()) {
      if (message.workspaceId && client.workspaceId && client.workspaceId !== message.workspaceId) {
        continue;
      }
      if (message.projectId && client.projectId && client.projectId !== message.projectId) {
        continue;
      }
      if (message.onlyMemberId && client.memberId !== message.onlyMemberId) {
        continue;
      }
      if (
        message.onlyMemberIds &&
        (!client.memberId || !message.onlyMemberIds.includes(client.memberId))
      ) {
        continue;
      }
      if (client.canReceive) {
        let allowed = false;
        try {
          allowed = client.canReceive(message);
        } catch {
          allowed = false;
        }
        if (!allowed) continue;
      }
      try {
        client.res.write(client.protocol === "mcp" ? mcpPayload : rossyPayload);
      } catch {
        this.clients.delete(client.id);
      }
    }
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
    }
    for (const client of this.clients.values()) {
      try {
        client.res.end();
      } catch {
        // ignore closed sockets
      }
    }
    this.clients.clear();
  }
}
