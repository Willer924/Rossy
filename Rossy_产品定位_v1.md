# Rossy 产品定位 v1

> 2026-12-17 · 草稿，用于 4 周验证前对齐思路。所有结论都应被验证数据推翻。

---

## 0. 一句话

**Rossy 是小团队的“人 + 个人 Agent”调度台：任务派给人，由人带着自己的 Agent 去完成，结果回到团队，责任始终在人。**

英文工作版：*The dispatch desk for teams where everyone brings their own agents.*

---

## 1. 前提（来自创始人）

| 问题 | 回答 | 对定位的影响 |
|---|---|---|
| 调度对象 | 人，或人 + Agent；初衷是**调动每个人各自的不同 Agent** | 核心单元是“人 + 他的 Agent 组合”，不是孤立的 Agent |
| 第一批客户 | 个人、小团队；同时轻度寄生飞书接触企业 | PLG 路线，飞书是渠道不是本体 |
| 现有飞书数据 | 没有 | 没有迁移包袱，可以从第一天数据自立 |
| 团队 | 1 人，可融资 | 必须极窄切入；融资前大概率需要合伙人 |
| 出海 | 可以 | 独立路线价值更大，Slack 与飞书同等对待 |

---

## 2. 过去 12 个月市场发生了什么（会改变判断的部分）

1. **“把任务派给编码 Agent”已经被巨头占住。**
   - Linear：2025 年起让 Agent 通过“委派”接任务（Agent 不能当负责人，负责人必须是人）；2026-03 推出内置 Linear Agent；2026-06 推出 coding sessions；**2026-12-09 发布 Workbench**，在一个地方启动、引导、审查 Linear Code、Codex、Cursor、Devin 或自建 Agent 的会话，免费版也可用。
   - GitHub：2025-10 发布 Agent HQ / Mission Control，“一个指挥中心给多个 Agent 派活、引导、跟踪”。
   - 开源：Multica（香港团队，约 5.7 万 GitHub star，已融两轮）主打“把编码 Agent 当队友”，支持 squads（人和 Agent 混编）、技能沉淀、按 Agent 计成本。
2. **这个赛道的小玩家在死。** Height（主打“自主项目管理”，融资 1830 万美元）2025-09 关停；Vibe Kanban 背后的公司 2026-04 关停；Conductor 据报道并入 Meta。
3. **平台都在把 Agent 收进自己体内。** Slack 把 Slackbot 做成 Agent 并开放第三方 Agent；飞书 2026-07 产品团队与豆包合并、GTM 并入火山引擎，方向正在被 AI 战略重塑。

**结论：Rossy 不能定位成“编码 Agent 看板”。**这是 Linear、GitHub、Multica 的正面战场，一个人打不赢。

---

## 3. 空位在哪里

现有产品几乎都在回答“**一个 Agent 怎么接一个 issue**”。Rossy 的初衷回答的是另一个问题：

> **一个团队里，每个人手上都有不同的 Agent（Claude、Cursor、Codex、Cowork、Manus、扣子、自建脚本……），团队怎么分工？**

这里有三个现有产品没有解决的问题：

| 痛点 | 现状 | Rossy 的回答 |
|---|---|---|
| **谁的 Agent 能干这件事？** | 工具只知道“有哪些 Agent”，不知道“谁有哪些 Agent、擅长什么” | 每个人登记自己的 Agent 与能力，调度时按“人 + Agent 能力”派 |
| **非编码工作没人管** | Linear、GitHub、Multica 都围绕代码仓库 | 覆盖设计、文案、调研、运营、数据分析等跨职能工作 |
| **个人 Agent 的结果怎么回到团队** | 个人用 Agent 的成果散落在各自聊天记录里 | 统一的交付、审核、归档；团队能看到谁用 Agent 产出了什么 |

关键设计原则（借鉴 Linear，但做得更彻底）：**Agent 不承担责任，人承担。**任务永远派给人，人决定交给自己的哪个 Agent，或者自己做。这让 Rossy 对“人、人+Agent、纯 Agent”三种情况天然兼容，也是和“Agent 编排平台”最清晰的区别。

---

## 4. 目标用户（ICP）

**首选：5–20 人、跨职能、AI 原生的小团队。**

- 典型形态：AI 创业公司、独立开发工作室、内容与设计 agency、出海小团队。
- 判断标准：团队里至少 3 个人**每周**都在用不同的 Agent 产出交付物，并且不全是工程师。
- 买单人：团队负责人或创始人（同时也是重度使用者）。

**次选（入口用户）：超级个人**——一个人同时用多个 Agent，需要给自己的 Agent 派活、跟踪、验收。免费，用来获客和打磨体验，但不靠它赚钱。

**暂不服务**：大企业、纯工程团队（让给 Linear/GitHub）、需要审批流和私有化的组织。

---

## 5. 竞品参照系（用户会拿 Rossy 和谁比）

| 用户心里的替代方案 | 为什么不够 | Rossy 的说法 |
|---|---|---|
| 飞书群 + 多维表格 / 微信群 + 表格 | 派活靠喊，进度靠问，Agent 产出不可见 | “把群里的派活变成一张调度台” |
| Linear + Workbench | 只管代码，非工程成员用不上 | “全队都能用，不只是工程师” |
| Multica / GitHub Agent HQ | 以 Agent 为中心，管的是编码 Agent 舰队 | “以人为中心，管的是团队” |
| Notion / ClickUp + 各自用 AI | 任务和 Agent 割裂，复制粘贴 | “任务直接流到你的 Agent 里，结果直接流回来” |

---

## 6. 产品形态与架构建议（一人可做的版本）

**核心思路：Rossy 不运行 Agent，只协调 Agent。**

- **拉模式，而非推模式**：Rossy 提供一个 MCP Server，任何支持 MCP 的 Agent（Claude、Cursor、Codex、Cowork 等）都能“领任务 → 汇报进度 → 提交结果”。Rossy 不需要为每家 Agent 写适配器，也不承担算力成本。
- **自带 Agent（BYOA）**：Agent 跑在每个人自己的电脑或订阅里，费用各自承担；Rossy 只收调度台的钱。对一人公司，这意味着毛利高、无算力风险。
- **数据模型**：`Person`（含其 Agent 清单与能力）→ `Task`（负责人永远是人）→ `Delegation`（委派给某个 Agent）→ `Run`（执行记录）→ `Outcome`（交付 + 人工验收）。全部存在 Rossy 自己的库。
- **界面分层**：调度台（Web + 桌面，键盘优先，延续“调度台”UI 方向）是本体；飞书、Slack 机器人只负责：消息转任务、通知、卡片上一键验收。

---

## 7. 独立 vs 飞书：最终建议

结合你的五个回答，建议比上一版更明确：**独立优先，飞书和 Slack 同为渠道，不做飞书应用市场的深度产品。**

理由：

1. 第一批客户是个人和小团队 → PLG 路线，入口是官网、社区、MCP 生态，不是飞书应用市场。
2. 可以出海 → 飞书只覆盖国内市场的一部分，绑定它等于给自己设天花板。
3. 没有飞书数据 → 没有迁移包袱，没有寄生的理由。
4. 飞书自身在被豆包和火山的 AI 战略重塑 → 平台规则和方向不确定性上升。
5. 一人团队 → 应用市场的商务、验收、定制化需求会吃掉你本就稀缺的时间。

飞书的正确用法：**一个“消息转任务 + 通知 + 验收卡片”的机器人**，大约 1–2 周工作量，作为国内团队的接入方式。Slack 版本同理，作为海外团队的接入方式。

---

## 8. 商业模式假设（待验证）

- 个人：免费（限定 Agent 数量或历史时长）。
- 团队：按人收费，约 8–12 美元/人/月，对标 Linear Basic 价位带；不对 Agent 收费，不加价转售 token。
- 为什么能收费：负责人能看到“谁在用 Agent、产出了什么、哪些被返工”，这是团队负责人愿意付钱的信息。

---

## 9. 不做清单

- 不做编码 Agent 的运行环境、沙箱、worktree（Linear、GitHub、Conductor 的战场）。
- 不自己托管、不转售模型算力。
- 不做审批流、工时、甘特图、自定义字段（Jira 和飞书项目的战场）。
- 不把核心数据放在多维表格或任何平台内。
- 不以“AI 项目管理”作为对外定位（Height 的教训：AI 是标配，不是定位）。

---

## 10. 四周验证计划

**第 1 周：访谈 15 个团队**（至少 5 个海外）。筛选条件：团队里至少 3 人每周用 Agent 产出交付物。必问问题：

1. 上周你们团队有哪些活是交给 Agent 做的？谁决定的？
2. Agent 做完的东西怎么交给同事？出过什么问题？
3. 负责人怎么知道谁在用 Agent、效果如何？
4. 现在用什么工具派活？为了它付多少钱？
5. 如果有一个工具解决上面的问题，你愿意每人每月付多少？

**第 2 周：人工代运营（concierge）**。挑 3 个团队，用一张共享表 + 你本人在群里充当“Rossy”，手动派活、追进度、收结果。观察他们真正在意的是派活、追踪，还是验收。

**第 3 周：最小可用版本**。只做：任务看板 + 人的 Agent 登记 + MCP Server（领任务、汇报、提交）+ 飞书/Slack 通知机器人。

**第 4 周：给这 3–5 个团队试用，量化判断。**

| 指标 | 继续的信号 | 转向的信号 |
|---|---|---|
| 每人每周经 Rossy 委派给 Agent 的任务数 | ≥ 3 | < 1 |
| 非工程成员的使用占比 | ≥ 30% | ≈ 0（说明只是编码场景，正面撞上 Linear） |
| 第 4 周仍在使用的团队 | ≥ 3/5 | ≤ 1/5 |
| 明确愿意付费的团队 | ≥ 2 | 0 |

如果“非工程成员占比 ≈ 0”，不要硬撑跨职能定位；要么转向“个人超级用户的 Agent 调度工具”，要么重新思考差异点。

---

## 11. 主要风险

| 风险 | 应对 |
|---|---|
| Linear / Notion / 飞书 把“跨职能 + 个人 Agent”也做了 | 保持速度和专注；以开放的 MCP 协议、跨平台中立作为护城河 |
| 非编码 Agent 难以被远程派活（缺乏 API） | 拉模式 + MCP；允许“人手动执行并回报”，不强求全自动 |
| 一人团队执行力和融资受限 | 验证期结束前寻找技术或增长合伙人；融资故事用第 4 周数据讲 |
| 目标用户太早（团队还没普遍用多个 Agent） | 第 1 周访谈就是用来测这个的；筛不到 15 个合格团队本身就是信号 |

---

## 12. 对上一轮调研的更正

上一轮对话里的部分数字没有经过检索核实，现更正如下：

- Linear C 轮是 **2025-06，8200 万美元**，估值 12.5 亿美元（上一轮写成了 2024 年 8000 万）。
- 飞书 2025 年营收超 30 亿元来自《财经》报道，飞书未正式确认；“月活约 3000 万”“订阅 ARR 超 21 亿”“飞书项目市占率 46.8% / 68.6%”本次**未能核实**，引用前请再查。
- 上一轮遗漏了两件大事：Linear Workbench（2026-12）和飞书并入豆包与火山体系（2026-07），已在本文第 2 节补上。

---

## 来源

- [Linear: Agent platform 文档](https://linear.app/docs/agents-in-linear)
- [Linear: Assign and delegate issues](https://linear.app/docs/assigning-issues)
- [Linear: Coding sessions for Linear Agent](https://linear.app/now/coding-sessions-for-linear-agent)
- [Linear Workbench 解读（第三方）](https://opentools.ai/news/linear-ai-workbench-review-agent-pricing-beta-guide)
- [Linear 发布 the new Linear（X）](https://launcharchive.ai/launches/linear-unveils-the-new-linear--x_2130790323647631450)
- [Linear C 轮 8200 万美元（Yahoo/TechCrunch）](https://finance.yahoo.com/news/atlassian-rival-linear-raises-82m-181122244.html)
- [GitHub: Introducing Agent HQ](https://blog.github.com/news-insights/company-news/welcome-home-agents/)
- [VentureBeat: GitHub Agent HQ](https://venturebeat.com/ai/githubs-agent-hq-aims-to-solve-enterprises-biggest-ai-coding-problem-too)
- [Multica 介绍与融资报道（Sulat）](https://news.sulat.com/2026/11/23/multica-agent-platform/)
- [Multica Guide: squads 与团队模型](https://agentpedia.codes/blog/multica-guide)
- [Conductor 与 Vibe Kanban 现状（Nimbalyst，竞品方撰写）](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- [Height 关停（Shortcut 博客）](https://www.shortcut.com/blog/alternatives-to-height-app/)
- [Slack 平台与 Agent](https://slack.com/features/agentic-platform)
- [飞书 2025 年营收超 30 亿元（新浪财经）](https://finance.sina.com.cn/tech/roll/2026-07-16/doc-inihyiym7998599.shtml)
- [飞书整合进豆包和火山引擎（虎嗅）](https://www.huxiu.com/article/4879565.html)
- [Dock: AI agent orchestration](https://trydock.ai/blog/ai-agent-orchestration)
