# OpenClaw 接入 Rossy 指南

**适用定位**：24 小时常驻在线的私人助理，特别适合负责 Rossy 中的 **非研发高自主节点（`general` track / `L3_AUTONOMOUS`）** 与快速静默归属研判。

## 接入步骤
1. **安装协作 Skill**：
   ```bash
   mkdir -p ~/.openclaw/workspace/skills/rossy-collab
   cp ../../packages/skill/rossy-collab/SKILL.md ~/.openclaw/workspace/skills/rossy-collab/SKILL.md
   ```
2. **配置 MCP 与实时事件推送**：参考 [openclaw-rossy.json5.example](./openclaw-rossy.json5.example)，将 Rossy 的 MCP Server（stdio 或 Streamable HTTP）以及 Webhook / `mcp-events` 回调注册到 OpenClaw。
3. **在 Rossy 桌面端登记 Agent**：
   - `kind`: `openclaw`
   - `autonomyCap`: `L3_AUTONOMOUS`（允许在非研发节点高置信自动 Reply / 推进；遇到风险标签或不确定问题时仍会自动转入你的私密预检箱）
   - `webhookUrl`: 指向你的 OpenClaw Gateway `/hooks/agent`（或由桌面端本地中继）。
