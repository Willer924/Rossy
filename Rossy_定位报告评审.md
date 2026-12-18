# 《Rossy 产品定位与竞品深度调研报告》评审

> 2026-12-17 · 评审对象：`rossy-product-positioning-research.md`
> 方法：逐条检索核实报告中的事实性说法；对照 Rossy 代码仓库核实“当前原型”的能力描述；检查推理链与方案的可执行性。

---

## 一、总体结论

**方向大体正确，但支撑它的三根柱子里有两根不稳，推荐方案的范围对一个人来说做不完。**

| 维度 | 评价 |
|---|---|
| 大方向（独立控制面 + 轻寄生触达，中立 BYOA，不做纯研发） | 成立，与《Rossy_产品定位_v1》结论一致 |
| 事实准确性 | 约一半属实；有 3 处**错误或过时**，且恰好是论证“蓝海”的关键证据 |
| 竞品覆盖 | **漏掉了最直接的对手 Multica**，以及 Linear Workbench、GitHub Agent HQ |
| 推理一致性 | 有 3 处自相矛盾（见第四节） |
| 方案可行性 | 定位 A 包含 10 个以上子系统，一人团队需要砍掉一半以上才能落地 |

---

## 二、事实核查

| # | 报告说法 | 结论 | 依据 |
|---|---|---|---|
| 1 | Height 融资 1830 万美元，2024 年押注 Height 2.0，2025-09-24 关停 | ✅ 属实 | 多方来源一致 |
| 2 | Height 死因是“迁移摩擦大于体验增益” | ⚠️ 推测 | 官方关停公告几乎没有给出原因，这是报告作者的解读，可以作为假设，不能作为事实 |
| 3 | Vibe Kanban“关闭商业云，转为社区维护的开源工具” | ⚠️ 不准确 | 背后公司 2026-04-10 关停，项目处于 sunsetting 状态，本地仍可运行。比“转开源”更严重 |
| 4 | **Conductor / Vibe Kanban“全部是单人游戏”** | ❌ 错误 | Conductor 2026-07 上线 Conductor Cloud，支持多人共享工作区、实时一起给 Agent 下指令；2026-11 团队并入 Meta。报告完全没提 |
| 5 | **Linear“只能在 PR 之后感知”“看不到本机 Worktree”** | ⚠️ 过时 | Linear 2026-12-09 发布 Workbench，可在云端或**你自己的电脑上**启动、引导、审查 Codex/Cursor/Devin/自建 Agent 会话。不过跨人的文件冲突预警，目前没有看到 Linear 做 |
| 6 | Linear 外部 Agent 不计席位费 | ✅ 属实 | Linear 官方文档：Agent 不计为付费席位 |
| 7 | Linear AI 积分计费不可预测 | ⚠️ 部分属实 | 单价透明（模型 token 按原价 + 每 20 分钟沙箱 0.25 美元），不可预测的是用量 |
| 8 | **GitHub“强绑定 Copilot，无法统一编排异构 Agent”** | ⚠️ 部分过时 | 2025-10 起 Agent HQ 已接入 Claude、Codex 等第三方编码 Agent。但它仍只覆盖代码场景，OpenClaw、WorkBuddy、LangGraph 这类非编码 Agent 确实不在其中 |
| 9 | 飞书基础免费版自建应用限流 1 万次/月 | ✅ 规则属实，⚠️ 当前数值待查 | 2024-10 起为每**租户**每月 1 万次（所有自建应用共用），商业版和企业版不限。2026 年曾临时放宽到 5 万次、6 月限时 100 万次，12 月的实际额度需要在开放平台文档确认 |
| 10 | 飞书开放平台“审核趋严” | ❓ 未核实 | 没有找到支持材料 |
| 11 | 飞书官方主推 Meego + 多维表格 + Aily | ✅ 大体属实 | 但漏了更重要的变化：2026-07 飞书产品团队并入豆包、GTM 并入火山引擎 |
| 12 | 多维表格可脱离飞书独立运行，打通企微和钉钉 | ✅ 属实 | 2025-07 宣布登陆企微和钉钉，约 2025-09 推出浏览器独立版 |
| 13 | Rovo 超额约 0.01 美元/credit | ✅ 属实 | 2026-12-03 起开始收取超额费，默认开启 |
| 14 | **“目前没有强势对手把这四件事完整打通”** | ❌ 关键遗漏 | 见下文 Multica |
| 15 | Shortcut 内置 Korey AI | ❓ 未核实 | 影响不大 |

### 最大的遗漏：Multica

报告推荐的定位 A 是“开源/自托管的多 Agent 协作中枢”，而市场上已经有一个几乎同名同形态的产品：

- **Multica**：自称 “The open-source managed agents platform”，把编码 Agent 当队友，派活、跟踪、沉淀技能；
- 支持 **squads**（人和 Agent 混编，由 leader Agent 分配）、按 Agent 和按任务统计成本、审查闸门、定时 autopilot；
- 本地守护进程自动发现 Agent CLI（约 26–31 种），可 Docker 自托管，也有云版；
- GitHub 约 5.7 万 star；创始团队在香港，已融两轮，有头部美元基金；
- 2026-11 从开源改为 source-available，托管使用需商业授权，说明它也在摸索变现。

它和 Rossy 的差别主要在：Multica 以 Agent 和代码为中心，Rossy 以人为中心、覆盖非研发轨、有草稿本人预审和冲突雷达。**这个差别真实存在，但报告必须正面写出来，而不是声称“没有对手”。**

### “中立是护城河”的论证需要修正

报告说模型厂商存在商业冲突、不会做好别家 Agent 的协同，所以第三方中立层有长期护城河。前半句对模型厂商成立，但 2026 年在做“中立多 Agent 协同”的恰恰不是模型厂商：Linear（Workbench 支持 Codex/Cursor/Devin/自建 Agent）、GitHub（Agent HQ）、Conductor（模型无关）、Multica（31 种 CLI）都在做。**中立已经是入场门槛，不是护城河。**

---

## 三、报告对 Rossy“当前原型”的描述，对照代码核实

| 报告声称的能力 | 代码中的情况 | 结论 |
|---|---|---|
| 研发 / 非研发双轨 | `ProjectTrack = "engineering" \| "general"`，项目和节点都有 track | ✅ 已有 |
| DAG 依赖画布 | `WorkflowGraph.tsx`（约 1600 行），含拖拽连线、环路检测、前置节点推断 | ✅ 已有 |
| 事前文件冲突雷达 | `conflict.ts` + `scan_local_worktrees`：汇总各成员上报的 worktree 未提交改动，同一文件被多人或多分支改动即预警，锁文件、迁移、类型文件标为高风险 | ✅ 已有，但有局限：只比对文件路径，不看具体改动；依赖每个成员都开着 macOS 桌面端和 watcher；只对研发轨有意义 |
| 本地执行器（启动 codex / claude） | `start_agent_execution`，在隔离 worktree 中运行，可取消 | ✅ 已有 |
| BYOA 异构 Agent 接入 | MCP Server + Codex / Antigravity / WorkBuddy / OpenClaw / LangGraph 连接器配置样例 | ✅ 已有（以配置样例为主） |
| 草稿本人预审（Owner-Private） | 权限和服务层都有实现，有测试覆盖 | ✅ 已有 |
| 客观状态推导 | `state-inference.ts`（约 380 行） | ✅ 已有 |
| 与 Linear / GitHub / 飞书双向同步（`externalRef`） | 只在类型定义里有一个可选字段，**没有任何同步实现**；GitHub 侧只有通过 `gh` 读取 PR | ❌ 未实现 |
| 飞书 / Slack 交互卡片 | **没有**；飞书相关代码只是识别产物链接是不是飞书文档 | ❌ 未实现 |
| 跨平台 | Tauri 桌面端，密钥依赖 macOS Keychain，启动脚本是 `.command` | ⚠️ 实际只支持 macOS |

**小结**：报告对已有能力的描述基本属实，没有夸大。但报告方案里**最关键的降风险部件**（双向同步、飞书卡片）都还没做，而且是最难做的部分。

---

> **2026-12-17 补充更正（创始人澄清后）**：Rossy 的初衷不是避开研发，而是打通研发与非研发之间的断层，让双方在同一张 DAG 上看到整体进度和卡点；Rossy 定位为项目进度的实时看台，每个人的 Agent 都能收发与自己相关的 request。据此，下面第 1 条应理解为“非研发侧需要自己的理由”，而不是“研发侧是红海所以要避开”；第 2 条所说的“迁移”，准确含义是**项目结构（节点和依赖）需要在 Rossy 中建立，若团队继续使用 Linear 等工具，会出现双重维护**。另核实：Multica 目前只有 Board / List / Swimlane / Table 视图，图视图仍是用户需求（issue #8750），尚未内置。

## 四、推理上的三处矛盾

### 1. 护城河在研发侧，而报告又建议避开研发红海

报告列出的独有能力（冲突雷达、本地 worktree、本地执行器）全部只对研发轨有意义，而研发轨恰恰是 Linear Workbench、GitHub Agent HQ、Conductor（Meta）、Multica 的主战场。报告给非研发轨的价值只有“在飞书卡片里点一下”和“在 DAG 上看到进度”，这不足以让运营、产品、调研同事每周主动使用。

**要回答的问题**：非研发成员用 Rossy，能得到什么在飞书、Notion 里得不到的东西？如果答案只是“能看到研发进度”，那双轨的价值实际是给负责人的，不是给非研发成员的。

### 2. 用 Height 的教训论证，却推荐了一条同样需要迁移的路

报告用 Height 说明“记录系统迁移成本太高”，然后推荐定位 A：Rossy 有自己的主库、自己的桌面端，外部工具通过 `externalRef` **可选**挂接。这意味着团队仍然需要把工作搬进 Rossy，与报告自己总结的教训冲突。能化解这个矛盾的是双向同步，但它尚未实现，且是工程上最容易陷进去的部分（字段映射、冲突合并、父子结构不对齐，报告自己在定位 B 里也承认了）。

### 3. 非研发成员住在飞书里，而目标客户正是飞书免费版用户

报告说非研发同事的高频动作必须留在飞书卡片里，否则一周就放弃。但第一批目标客户是个人和小团队，大多用飞书免费版：API 额度按租户共享（标准规则每月 1 万次），一个活跃的 5–10 人团队，加上通知、卡片回调、同步轮询，很容易用完。额度用完后卡片失效，非研发入口就断了。商业版不限额，但那已经不是小团队了。

---

## 五、方案可行性

### 定位 A 的工程范围

报告的定位 A 实际包含：桌面端、同步服务、DAG 画布、本地守护进程、冲突雷达、本地执行器、MCP 令牌与权限审计中枢、飞书桥、Slack 桥、Linear / Jira / GitHub / 多维表格双向同步、自托管、开源社区运营、团队云版计费。

**一个人同时做不完。**前七项你已经有了原型，执行力很强；但后面几项（尤其是多平台双向同步和开源社区）每一项都可能吃掉数月，并且都需要持续维护。

### 三个定位的可行性

| 定位 | 报告评价 | 我的评价 |
|---|---|---|
| A：独立的多 Agent 协作中枢 | 最推荐 | 方向可取，**但需要砍范围**，并直接说明与 Multica 的差别 |
| B：飞书 / Linear 之上的同步层 | 可选 | 迁移摩擦最低，但双向同步工程量最大，也最依赖宿主平台；一个人做 B 风险很高 |
| C：多人版 Conductor（纯研发） | 不推荐 | 同意不推荐。Conductor 已经做了多人云工作区，又有 Meta 撑腰 |

---

## 六、修正建议

**保留**

- 独立控制面 + 轻触达层的总体架构；
- 中立 BYOA，但把它当门槛而不是卖点；
- 草稿本人预审、负责人始终是人——这是以人为中心的核心，与 Multica、Linear 的差别最清楚；
- 双轨数据模型。

**降级或延后**

- **冲突雷达**：保留为研发轨的功能，不作为对外的核心卖点，直到有数据证明它在 3–30 人团队里频繁命中、并且被采纳；
- **外部双向同步**：先只做 `externalRef` 链接加单向导入（从 Linear / GitHub / 多维表格拉任务进来），等有客户明确要求再做双向；
- **开源与自托管**：先不急着决定。开源能带来传播，但对一个人来说社区运营成本高，Multica 改协议也说明变现有难度；
- **Slack、Jira、多维表格连接器**：第一阶段只选一个触达渠道。

**补上**

- **Multica 竞品拆解**：亲手装一遍，写清楚“为什么一个团队会选 Rossy 而不是 Multica”；
- **非研发轨的独立价值**：至少找到一个非研发成员每周会主动用的理由（例如：调研和文案任务派给自己的 Agent，由本人预审后发布，负责人在同一张图上看到）；
- **飞书额度预算**：做飞书桥之前，先确认当前免费版的实际额度，并估算一个 10 人团队每月的调用量；
- **非研发成员的使用入口**：桌面端只支持 macOS，非研发成员的主要入口应该是 Web 或飞书，而不是桌面端。

**验证三个承重假设（可以并入定位 v1 的 4 周验证计划）**

| 假设 | 衡量方式 | 继续的信号 |
|---|---|---|
| 非研发成员会持续使用 | 非研发成员每周活跃比例 | 第 4 周仍有 ≥ 30% 的非研发成员每周使用 |
| 冲突雷达有真实价值 | 每周真阳性预警数，以及被采纳（拉人对齐、改计划）的比例 | 每个研发成员每两周至少 1 次被采纳 |
| DAG 不会变成负担 | 每周新增和维护的依赖边数，其中自动推断的占比 | 大部分依赖由系统推断，人工维护很少 |

---

## 七、对报告末尾三个问题的建议回答

1. **首要目标**：先做自己和身边几个团队天天在用的工具，同时按商业化 SaaS 的数据模型设计。不必现在决定开源。
2. **宿主工具**：取决于你能拿到的前 3–5 个种子团队用什么。国内团队选飞书桥，海外团队选 Slack，只做一个。
3. **A 还是 B**：选 A（Rossy 自有主库），`externalRef` 先只做链接和单向导入，不做双向同步。

---

## 来源

- [Height 关停（Shortcut 博客）](https://www.shortcut.com/blog/alternatives-to-height-app/)
- [Vibe Kanban 与 Conductor 现状（Nimbalyst，竞品方撰写）](https://nimbalyst.com/blog/best-agent-management-tools-2026/)
- [Conductor 多人工作区与并入 Meta（innfactory）](https://innfactory.ai/en/ai-harness/conductor/)
- [Linear Agent platform 文档（Agent 不计席位）](https://linear.app/docs/agents-in-linear)
- [Linear coding sessions 计费](https://www.sinatra.dev/blog/linear-coding-sessions-explained)
- [Linear Workbench 解读](https://opentools.ai/news/linear-ai-workbench-review-agent-pricing-beta-guide)
- [GitHub: Introducing Agent HQ](https://blog.github.com/news-insights/company-news/welcome-home-agents/)
- [Multica Guide](https://agentpedia.codes/blog/multica-guide)
- [Multica 融资与协议变化（Sulat）](https://news.sulat.com/2026/11/23/multica-agent-platform/)
- [飞书开放平台：自建应用 API 调用量上限调整说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit?lang=zh-CN)
- [飞书 2024 API 使用规则公告](https://www.feishu.cn/new-announcement/pricing-adjustment2024)
- [多维表格打通钉钉、企微（每日经济新闻）](https://www.nbd.com.cn/articles/2025-07-10/3939922.html)
- [飞书整合进豆包和火山引擎（虎嗅）](https://www.huxiu.com/article/4879565.html)
- [Rovo credits 计费（Softwr）](https://www.softwr.com/news/atlassian-usage-based-pricing-december-2026)
