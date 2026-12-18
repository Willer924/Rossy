import type { AgentKind } from "../types.ts";

export interface RemoteMcpGuide {
  kind: AgentKind;
  displayName: string;
  endpointUrl: string;
  skillUrl: string;
  configPathMac: string;
  configPathWin: string;
  skillPathMac: string;
  skillPathWin: string;
  formatLabel: string;
  snippet: string;
  quickCommand?: {
    label: string;
    command: string;
  };
  note: string;
}

export interface RemoteMcpGuideInput {
  kind: AgentKind;
  serverUrl: string;
  agentId: string;
  token: string;
}

const AGENT_META: Record<
  AgentKind,
  {
    displayName: string;
    configPathMac: string;
    configPathWin: string;
    skillPathMac: string;
    skillPathWin: string;
  }
> = {
  codex: {
    displayName: "OpenAI Codex CLI",
    configPathMac: "~/.codex/config.toml",
    configPathWin: "%USERPROFILE%\\.codex\\config.toml",
    skillPathMac: "~/.codex/skills/rossy-collab/SKILL.md",
    skillPathWin: "%USERPROFILE%\\.codex\\skills\\rossy-collab\\SKILL.md",
  },
  claude_code: {
    displayName: "Claude Code",
    configPathMac: "~/.claude.json",
    configPathWin: "%USERPROFILE%\\.claude.json",
    skillPathMac: "~/.claude/skills/rossy-collab/SKILL.md",
    skillPathWin: "%USERPROFILE%\\.claude\\skills\\rossy-collab\\SKILL.md",
  },
  cursor: {
    displayName: "Cursor",
    configPathMac: "~/.cursor/mcp.json",
    configPathWin: "%USERPROFILE%\\.cursor\\mcp.json",
    skillPathMac: "~/.cursor/skills/rossy-collab/SKILL.md",
    skillPathWin: "%USERPROFILE%\\.cursor\\skills\\rossy-collab\\SKILL.md",
  },
  antigravity: {
    displayName: "Google Antigravity",
    configPathMac: "~/.gemini/config/mcp_config.json",
    configPathWin: "%USERPROFILE%\\.gemini\\config\\mcp_config.json",
    skillPathMac: "~/.gemini/config/skills/rossy-collab/SKILL.md",
    skillPathWin: "%USERPROFILE%\\.gemini\\config\\skills\\rossy-collab\\SKILL.md",
  },
  workbuddy: {
    displayName: "腾讯 WorkBuddy",
    configPathMac: "~/.workbuddy/mcp.json",
    configPathWin: "%USERPROFILE%\\.workbuddy\\mcp.json",
    skillPathMac: "~/.workbuddy/skills/rossy-collab/SKILL.md",
    skillPathWin: "%USERPROFILE%\\.workbuddy\\skills\\rossy-collab\\SKILL.md",
  },
  openclaw: {
    displayName: "OpenClaw",
    configPathMac: "~/.openclaw/config.json5",
    configPathWin: "%USERPROFILE%\\.openclaw\\config.json5",
    skillPathMac: "~/.openclaw/workspace/skills/rossy-collab/SKILL.md",
    skillPathWin: "%USERPROFILE%\\.openclaw\\workspace\\skills\\rossy-collab\\SKILL.md",
  },
  langgraph: {
    displayName: "LangGraph",
    configPathMac: "connectors/langgraph/.env.rossy",
    configPathWin: "connectors\\langgraph\\.env.rossy",
    skillPathMac: "packages/skill/rossy-collab/SKILL.md",
    skillPathWin: "packages\\skill\\rossy-collab\\SKILL.md",
  },
  custom: {
    displayName: "通用 MCP 客户端",
    configPathMac: "客户端 MCP 配置文件",
    configPathWin: "客户端 MCP 配置文件",
    skillPathMac: "Agent Skills 目录/rossy-collab/SKILL.md",
    skillPathWin: "Agent Skills 目录\\rossy-collab\\SKILL.md",
  },
};

export function normalizeServerBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return "http://127.0.0.1:4310";
  }
  return trimmed.endsWith("/mcp") ? trimmed.slice(0, -4) : trimmed;
}

export function normalizeMcpEndpoint(rawUrl: string): string {
  return `${normalizeServerBaseUrl(rawUrl)}/mcp`;
}

export function getAgentDisplayName(kind: AgentKind): string {
  return AGENT_META[kind]?.displayName ?? kind;
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildStandardJsonSnippet(
  endpointUrl: string,
  agentId: string,
  token: string,
  extraFields: Record<string, unknown> = {},
): string {
  return JSON.stringify(
    {
      mcpServers: {
        rossy: {
          ...extraFields,
          url: endpointUrl,
          headers: {
            Authorization: `Bearer ${token}`,
            "X-Rossy-Agent-Id": agentId,
          },
        },
      },
    },
    null,
    2,
  );
}

export function buildRemoteMcpGuide(input: RemoteMcpGuideInput): RemoteMcpGuide {
  const baseUrl = normalizeServerBaseUrl(input.serverUrl);
  const endpointUrl = `${baseUrl}/mcp`;
  const skillUrl = `${baseUrl}/api/v1/skills/rossy-collab`;
  const meta = AGENT_META[input.kind] ?? AGENT_META.custom;
  const agentId = input.agentId.trim();
  const token = input.token.trim();

  if (input.kind === "codex") {
    const snippet = [
      "[mcp_servers.rossy]",
      `url = "${escapeTomlString(endpointUrl)}"`,
      "",
      "[mcp_servers.rossy.http_headers]",
      `Authorization = "Bearer ${escapeTomlString(token)}"`,
      `"X-Rossy-Agent-Id" = "${escapeTomlString(agentId)}"`,
    ].join("\n");

    return {
      kind: input.kind,
      displayName: meta.displayName,
      endpointUrl,
      skillUrl,
      configPathMac: meta.configPathMac,
      configPathWin: meta.configPathWin,
      skillPathMac: meta.skillPathMac,
      skillPathWin: meta.skillPathWin,
      formatLabel: "TOML（Codex 远端 Streamable HTTP）",
      snippet,
      note: "追加到 Codex 的 config.toml 末尾并重开会话，无需安装本机 Node 脚本。",
    };
  }

  if (input.kind === "claude_code") {
    const quickCmd = `claude mcp add --transport http rossy ${endpointUrl} --header "Authorization: Bearer ${token}" --header "X-Rossy-Agent-Id: ${agentId}"`;
    return {
      kind: input.kind,
      displayName: meta.displayName,
      endpointUrl,
      skillUrl,
      configPathMac: meta.configPathMac,
      configPathWin: meta.configPathWin,
      skillPathMac: meta.skillPathMac,
      skillPathWin: meta.skillPathWin,
      formatLabel: "JSON（Claude Code 远端 HTTP）",
      snippet: buildStandardJsonSnippet(endpointUrl, agentId, token, { type: "http" }),
      quickCommand: {
        label: "推荐：终端一行命令直接添加（Windows / macOS 通用）",
        command: quickCmd,
      },
      note: "在终端执行上方命令，或将 JSON 合并进 ~/.claude.json 的 mcpServers。",
    };
  }

  if (input.kind === "openclaw") {
    const snippet = [
      "{",
      "  mcp: {",
      "    servers: {",
      "      rossy: {",
      '        transport: "streamable-http",',
      `        url: "${escapeTomlString(endpointUrl)}",`,
      "        headers: {",
      `          Authorization: "Bearer ${escapeTomlString(token)}",`,
      `          "X-Rossy-Agent-Id": "${escapeTomlString(agentId)}",`,
      "        },",
      "      },",
      "    },",
      "  },",
      "}",
    ].join("\n");

    return {
      kind: input.kind,
      displayName: meta.displayName,
      endpointUrl,
      skillUrl,
      configPathMac: meta.configPathMac,
      configPathWin: meta.configPathWin,
      skillPathMac: meta.skillPathMac,
      skillPathWin: meta.skillPathWin,
      formatLabel: "JSON5（OpenClaw Streamable HTTP）",
      snippet,
      note: "合并到 OpenClaw 的 config.json5 中，可配合下方 Webhook 实现实时唤醒。",
    };
  }

  if (input.kind === "langgraph") {
    const snippet = [
      `ROSSY_SERVER_URL=${baseUrl}`,
      `ROSSY_MCP_URL=${endpointUrl}`,
      `ROSSY_AGENT_ID=${agentId}`,
      `ROSSY_AGENT_TOKEN=${token}`,
    ].join("\n");

    return {
      kind: input.kind,
      displayName: meta.displayName,
      endpointUrl,
      skillUrl,
      configPathMac: meta.configPathMac,
      configPathWin: meta.configPathWin,
      skillPathMac: meta.skillPathMac,
      skillPathWin: meta.skillPathWin,
      formatLabel: ".env 环境变量（LangGraph）",
      snippet,
      note: "保存为 .env.rossy 供 LangGraph MCP Client 与 Webhook 服务加载。",
    };
  }

  const noteByKind: Partial<Record<AgentKind, string>> = {
    cursor: "粘贴到 Cursor 设置 -> MCP（mcp.json）并开启 rossy，无需安装本机桥接脚本。",
    antigravity: "合并到 Antigravity 的 mcp_config.json，重启或刷新 MCP Servers 即可生效。",
    workbuddy: "在 WorkBuddy 客户端 -> 连接器中添加该远端 MCP，或合并至 mcp.json。",
  };

  return {
    kind: input.kind,
    displayName: meta.displayName,
    endpointUrl,
    skillUrl,
    configPathMac: meta.configPathMac,
    configPathWin: meta.configPathWin,
    skillPathMac: meta.skillPathMac,
    skillPathWin: meta.skillPathWin,
    formatLabel: "JSON（Streamable HTTP MCP）",
    snippet: buildStandardJsonSnippet(endpointUrl, agentId, token),
    note: noteByKind[input.kind] ?? "将该 Streamable HTTP 配置粘贴到你的 MCP 客户端即可直连。",
  };
}
