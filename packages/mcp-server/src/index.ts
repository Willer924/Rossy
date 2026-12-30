#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { CURRENT_ROSSY_PLUGIN_VERSION } from "../../protocol/src/types.ts";
import {
  ROSSY_MCP_PROMPTS,
  ROSSY_MCP_RESOURCES,
  ROSSY_MCP_RESOURCE_TEMPLATES,
  ROSSY_MCP_TOOLS,
} from "./tools.ts";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface RossyMcpServerOptions {
  serverUrl?: string;
  apiToken?: string;
  agentId?: string;
  mockMode?: boolean;
}

const PROTOCOL_VERSION = "2025-03-26";
export const ROSSY_PLUGIN_VERSION = CURRENT_ROSSY_PLUGIN_VERSION;

function buildPromptMessages(
  name: string,
  args: Record<string, unknown>,
): { description: string; messages: Array<{ role: "user"; content: { type: "text"; text: string } }> } | null {
  if (name === "rossy_triage_inbox") {
    const projectHint = typeof args.projectId === "string" ? `（项目 ${args.projectId}）` : "";
    return {
      description: "静默巡检收件箱并提交归属研判投票",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `请执行 Rossy 静默归属巡检${projectHint}：\n1. 先读取资源 rossy://me/inbox 或调用 rossy_get_my_inbox(includeUnassigned=true)。\n2. 对每条未指定负责人的 triaging Request，结合所属成员的职责画像与活跃 Worktree 客观研判。\n3. 调用 rossy_vote_ownership 提交静默投票（mine / not_mine / partial / unsure），严禁直接在公共评论区发问刷屏。\n4. 汇总需要本人拍板的统一澄清卡与私密预检草稿。`,
          },
        },
      ],
    };
  }
  if (name === "rossy_complete_and_handoff") {
    const nodeId = typeof args.nodeId === "string" ? args.nodeId : "<nodeId>";
    return {
      description: "完工核验、冲突与 PR 检查、双轨汇报与下游接力",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `请为节点 ${nodeId} 执行 Rossy 完工与接力流程：\n1. 读取资源 rossy://nodes/${nodeId}/context 获取完整上下文、上游交接文档（upstreamHandoffArtifacts）、验收标准与当前 threadVersion；如有可读上游交接文档，在本人于 Rossy 界面授权后调用 rossy_read_artifact 阅读要点（若返回 403 consent_required，请引导用户在 Rossy 界面确认授权，切勿循环重试）。\n2. 若产出了给下游的 Markdown 规范、接口文档或云文档链接，调用 rossy_publish_artifact（role="handoff" + logicalKey + summary）交付给下游节点。\n3. 若为研发轨节点，先调用 rossy_check_file_conflicts 确认无热点冲突，并通过 rossy_report_progress 同步最新 Worktree 与 GitHub PR / CI 状态。\n4. 逐条核对验收标准与客观证据，调用 rossy_submit_reply 提交完工汇报；如有拿不准的细节写入 questionsForOwner，涉及高风险写入 riskFlags。\n5. 如需拆出下游子项，务必使用 rossy_create_or_link_subrequest 并提供 groundedInEventIds，若命中相似项优先共享挂载。`,
          },
        },
      ],
    };
  }
  if (name === "rossy_daily_standup_brief") {
    const projectHint = typeof args.projectId === "string" ? `（项目 ${args.projectId}）` : "";
    return {
      description: "生成今日 P0/P1 阻塞、卡滞 >48h 与冲突协作简报",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `请基于 Rossy 生成今日项目协作简报${projectHint}：\n1. 读取 rossy://projects/overview 与 rossy://engineering/worktrees。\n2. 调用 rossy_search_workspace 分别筛出 priority=P0_P1 与 timeRange=stale_48h 的节点。\n3. 输出极简三段简报：① P0/P1 与 GitHub CI 阻塞项；② 卡滞 >48h 风险项；③ 需人工确认的统一澄清卡与热点冲突。`,
          },
        },
      ],
    };
  }
  if (name === "rossy_plan_from_document") {
    const projectId = typeof args.projectId === "string" ? args.projectId : "<projectId>";
    const docHint =
      typeof args.documentHint === "string" && args.documentHint.trim()
        ? `（文档：${args.documentHint.trim()}）`
        : "";
    return {
      description: "从 PRD / 会议纪要 / 需求文档生成研发与非研发双轨工作流建图提案",
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `请为 Rossy 项目 ${projectId} 执行文档建图${docHint}：\n1. 先调用 rossy_get_graph_context(projectId="${projectId}") 读取现有节点与成员职责画像。\n2. 阅读文档，提取 2–6 个交付物级节点（覆盖研发与非研发双轨），已有相近节点优先复用其 nodeId，不要重复新建。\n3. 每个节点填写 quote（原文依据）与建议负责人（按成员画像匹配，拿不准留空）。\n4. 只有原文明确存在先后因果时才用 kind="blocks" 并附 quote，不确定顺序一律用 kind="related"。\n5. 调用 rossy_propose_graph_changes（设置 planFromDocument=true），提交后告知用户前往 Rossy 画布确认。`,
          },
        },
      ],
    };
  }
  return null;
}

async function postBridge(
  options: RossyMcpServerOptions,
  path: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; text: string }> {
  const res = await fetch(`${options.serverUrl!.replace(/\/$/, "")}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-rossy-plugin-version": ROSSY_PLUGIN_VERSION,
      ...(options.apiToken ? { authorization: `Bearer ${options.apiToken}` } : {}),
      ...(options.agentId ? { "x-rossy-agent-id": options.agentId } : {}),
    },
    body: JSON.stringify(payload),
  });
  return { ok: res.ok, status: res.status, text: await res.text() };
}

function sendInitializeHeartbeat(options: RossyMcpServerOptions): void {
  if (options.mockMode || !options.serverUrl || !options.apiToken) return;
  const url = `${options.serverUrl.replace(/\/$/, "")}/api/v1/mcp/heartbeat`;
  void fetch(url, {
    method: "GET",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${options.apiToken}`,
      "x-rossy-plugin-version": ROSSY_PLUGIN_VERSION,
      ...(options.agentId ? { "x-rossy-agent-id": options.agentId } : {}),
    },
    signal: AbortSignal.timeout(2000),
  }).catch(() => {
    // Non-blocking best-effort startup heartbeat (never falls back to /agent-dispatches/pending)
  });
}

export async function handleJsonRpcRequest(
  req: JsonRpcRequest,
  options: RossyMcpServerOptions = {},
): Promise<JsonRpcResponse | null> {
  // JSON-RPC notifications have no id and expect no response.
  if (req.id === undefined) {
    return null;
  }

  switch (req.method) {
    case "initialize":
      sendInitializeHeartbeat(options);
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: true, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: "rossy-mcp-server",
            version: ROSSY_PLUGIN_VERSION,
          },
        },
      };

    case "ping":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {},
      };

    case "tools/list":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          tools: ROSSY_MCP_TOOLS,
        },
      };

    case "resources/list":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          resources: ROSSY_MCP_RESOURCES,
        },
      };

    case "resources/templates/list":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          resourceTemplates: ROSSY_MCP_RESOURCE_TEMPLATES,
        },
      };

    case "resources/read": {
      const uri = typeof req.params?.uri === "string" ? req.params.uri : "";
      if (!uri) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32602, message: "Missing resource uri" },
        };
      }

      if (options.mockMode || !options.serverUrl) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify(
                  {
                    mode: "mock",
                    uri,
                    hint: "Set ROSSY_SERVER_URL to read live Rossy workspace resources.",
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        };
      }

      try {
        const res = await postBridge(options, "/api/v1/mcp/resources/read", { uri });
        if (!res.ok) {
          return {
            jsonrpc: "2.0",
            id: req.id,
            error: { code: -32002, message: res.text || `Failed to read resource: ${uri}` },
          };
        }
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: res.text,
              },
            ],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32000,
            message: `Failed to reach Rossy Sync Server: ${err instanceof Error ? err.message : String(err)}`,
          },
        };
      }
    }

    case "prompts/list":
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: {
          prompts: ROSSY_MCP_PROMPTS,
        },
      };

    case "prompts/get": {
      const promptName = typeof req.params?.name === "string" ? req.params.name : "";
      const promptArgs =
        req.params?.arguments && typeof req.params.arguments === "object"
          ? (req.params.arguments as Record<string, unknown>)
          : {};
      const built = buildPromptMessages(promptName, promptArgs);
      if (!built) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: { code: -32602, message: `Unknown Rossy MCP prompt: ${promptName}` },
        };
      }
      return {
        jsonrpc: "2.0",
        id: req.id,
        result: built,
      };
    }

    case "tools/call": {
      const toolName = typeof req.params?.name === "string" ? req.params.name : "";
      const args =
        req.params?.arguments && typeof req.params.arguments === "object"
          ? (req.params.arguments as Record<string, unknown>)
          : {};

      const knownTool = ROSSY_MCP_TOOLS.find((t) => t.name === toolName);
      if (!knownTool) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32602,
            message: `Unknown Rossy MCP tool: ${toolName}`,
          },
        };
      }

      if (options.mockMode || !options.serverUrl) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    mode: "mock",
                    tool: toolName,
                    receivedArguments: args,
                    hint: "Set ROSSY_SERVER_URL and ROSSY_AGENT_TOKEN once Sync Server is running.",
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        };
      }

      try {
        const res = await postBridge(
          options,
          `/api/v1/mcp/tools/${encodeURIComponent(toolName)}`,
          args,
        );
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            isError: !res.ok,
            content: [{ type: "text", text: res.text }],
          },
        };
      } catch (err) {
        return {
          jsonrpc: "2.0",
          id: req.id,
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: `Failed to reach Rossy Sync Server: ${err instanceof Error ? err.message : String(err)}`,
              },
            ],
          },
        };
      }
    }

    default:
      return {
        jsonrpc: "2.0",
        id: req.id,
        error: {
          code: -32601,
          message: `Method not found: ${req.method}`,
        },
      };
  }
}

function startStdioServer(): void {
  const options: RossyMcpServerOptions = {
    ...(process.env.ROSSY_SERVER_URL ? { serverUrl: process.env.ROSSY_SERVER_URL } : {}),
    ...(process.env.ROSSY_AGENT_TOKEN ? { apiToken: process.env.ROSSY_AGENT_TOKEN } : {}),
    ...(process.env.ROSSY_AGENT_ID ? { agentId: process.env.ROSSY_AGENT_ID } : {}),
    mockMode: process.argv.includes("--mock") || !process.env.ROSSY_SERVER_URL,
  };

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as JsonRpcRequest;
      const response = await handleJsonRpcRequest(parsed, options);
      if (response) {
        process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    } catch (err) {
      const errorResponse: JsonRpcResponse = {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
      process.stdout.write(`${JSON.stringify(errorResponse)}\n`);
    }
  });
}

function isDirectCliInvocation(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entry);
  } catch {
    return import.meta.url === `file://${entry}`;
  }
}

if (isDirectCliInvocation()) {
  if (process.argv.includes("--version") || process.argv.includes("-v")) {
    process.stdout.write(`rossy-mcp ${ROSSY_PLUGIN_VERSION} (MCP ${PROTOCOL_VERSION})\n`);
    process.exit(0);
  }
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write(
      [
        "Usage: rossy-mcp [--mock] [--version]",
        "",
        "Environment variables:",
        "  ROSSY_SERVER_URL   Rossy Sync Server URL (e.g. http://127.0.0.1:4310)",
        "  ROSSY_AGENT_TOKEN  Scoped Bearer token issued by Rossy Desktop / Sync Server",
        "  ROSSY_AGENT_ID     Registered Agent ID",
        "",
      ].join("\n"),
    );
    process.exit(0);
  }
  startStdioServer();
}
