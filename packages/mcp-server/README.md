# `@rossy/mcp-server`

标准 Rossy MCP Server（JSON-RPC 2.0 over stdio；Phase 1 在 `@rossy/server` 中同步提供 Streamable HTTP 端点）。

## 暴露能力
- **10 个核心 Tools**：增量读评论、拉取收件箱、静默归属投票、进度/Worktree 上报、双轨受控 Reply/Request 提交、统一澄清回答、热点文件冲突检测、个人待确认草稿查看。
- **3 个标准 Resources**：`rossy://projects/overview`、`rossy://me/inbox`、`rossy://engineering/worktrees`。

## 启动方式
```bash
# Mock 联调模式（未启动 Phase 1 Sync Server 前）
node packages/mcp-server/src/index.ts --mock

# 连接 Phase 1 Sync Server
ROSSY_SERVER_URL=http://localhost:4310 ROSSY_AGENT_TOKEN=xxx node packages/mcp-server/src/index.ts
```
