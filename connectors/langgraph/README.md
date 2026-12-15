# LangGraph 私人 Agent 接入 Rossy 指南

**适用定位**：需要强可控状态机、私有知识库/数据库查询、复杂多步审批或持久化断点（Checkpoint + `interrupt()`）的自研私人 Agent。

## 两种对接方式
1. **主动调用 Rossy（推荐）**：通过 `langchain-mcp-adapters` 直接挂载 Rossy 的 `rossy-mcp-server`（stdio 或 Streamable HTTP），即可在 LangGraph 节点里直接调用 Rossy 全部 10 个标准 Tool。
2. **被动接收事件推送**：用 FastAPI 暴露一个 Webhook Endpoint 注册到 Rossy 的 `AgentIdentity.webhookUrl`；收到 `request.created` 后按 `thread_id = request_id` 驱动 LangGraph 状态机。

参考模板见 [rossy_langgraph_agent.py](./rossy_langgraph_agent.py)。
