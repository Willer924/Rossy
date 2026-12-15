# `@rossy/server`

Rossy 轻量多人协作同步中枢（Node 26 原生 `node:sqlite` + SSE 实时流 + Streamable HTTP MCP + 签名 Outbound Webhooks）。

## 关键端点
- `GET /health`：服务健康检查
- `GET /api/v1/projects/:id/snapshot?viewerMemberId=...`：完整项目快照（自动推导节点状态 + Worktree 冲突 + 严格按 `viewerMemberId` 隔离的私密草稿）
- `GET /api/v1/events?projectId=...&memberId=...`：SSE 实时推送流（`draft.created` 仅推送给对应 Owner）
- `POST /mcp`：标准 Streamable HTTP MCP JSON-RPC 2.0 端点（面向 OpenClaw / WorkBuddy HTTP / LangGraph）
- `POST /api/v1/mcp/tools/:toolName`：面向 `packages/mcp-server` stdio 桥接的工具调用端点

## 启动与测试
```bash
npm start
npm test
```
