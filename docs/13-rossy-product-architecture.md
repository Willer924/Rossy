# Rossy 与 Linear 的产品架构对比

**建议 Rossy 保留交付依赖图，把日常入口简化为“我的工作”。** 日常协作先回答“谁负责、下一步是什么、做到哪一步算完成”。需要解释影响范围或追查错版时，再展开依赖、成果引用和验收证据。

2026 年 12 月 29 日调研，12 月 30 日复核 · 面向[使用飞书与 GitHub 的 3–20 人跨职能团队](../Rossy_产品定位_v2.md) · 以当前工作区为准

## 1　决策摘要

| 要决定的事 | 建议 | 决策依据 |
|---|---|---|
| Rossy 的主入口 | 成员先看个人工作，负责人先看项目交付，飞书卡片直达具体事项。画布保留在项目内 | [Linear 的 My Issues](https://linear.app/docs/my-issues) 把持续责任放在个人视角。Rossy 已有项目内待办和多视图，可以在现有基础上聚合 |
| 产品核心 | 沿用 `WorkNode` 承载工作，把“谁在等谁”和“结果依据哪版”分开表达 | 本地样例中，只为登记来源添加前置依赖，会把原本可并行的工作标成阻塞 |
| 下一版第一件事 | 让“请答复”和“请接手”有不同后果。接手前沿用原主责人，执行 Agent 和验收人分别显示 | 实验里请同事答复一次，关闭请求后，他仍被列为以后改版的候选接收人 |
| 对外主张 | 让不同成员带着各自的 Agent 或手工交付，能追到谁采用了哪版规则、谁验证了结果 | [Linear 已保留人类责任](https://linear.app/docs/assigning-issues)，[Workbench 支持私密会话和本地执行](https://linear.app/docs/workbench)，[飞书项目已有节点流和交付物](https://project.feishu.cn/home/product)。这些单项都难以支撑独有性 |

**哪些团队更适合哪种架构？** 团队主要在排研发优先级、规划迭代和跟踪 PR 时，Linear 的工作项模型更直接。需要在产品规则、代码、文案、设计稿之间反复确认同一版本时，Rossy 的细粒度记录才更可能抵消维护成本。对已用 Linear 的团队，可以先保留工单，只让少数确实需要跨人交接的事项进入 Rossy。

**对外介绍可以更具体。** [当前项目介绍](../README.md)强调传统工具需要手动拖卡。这个比较容易受到质疑，因为 [Linear 能在发布时更新状态](https://linear.app/docs/releases)，[Jira 也能在状态变化时触发 Agent](https://support.atlassian.com/jira-software-cloud/docs/collaborate-on-work-items-with-ai-agents/)。建议把演示重点放在一个可验证的场景上。产品规则改版后，团队能从已登记的引用中找出要复核的接口和文案，查到每份成果采用的版本及验收证据。

**证据口径。** 竞品来自官方文档、帮助中心和技术文章，未登录各家租户进行同条件操作或性能对测。Rossy 以 12 月 30 日的 `main`（`b9701b3`）和本地未提交改动为准，另用专项测试和独立内存实验验证关键流程。代码事实不代表已部署，产品优劣和优先级是判断，未使用生产数据或客户访谈。下图为产品对象关系简图，省略了部分可选关系和权限规则。

## 2　两套架构怎样组织同一件工作

### Linear 以 Issue 串联计划、执行和反馈

```mermaid
flowchart LR
    W["Workspace 工作区"] --> T["Team 团队"]
    T -->|"拥有与定义流程"| I["Issue 工作项"]
    T --> C["Cycle 迭代周期"]
    C -.->|"可选排期"| I
    A["Initiative 战略目标"] --> P["Project 跨团队项目"]
    P --> M["Milestone 里程碑"]
    P -.->|"可选归入"| I
    M -.->|"项目内分段"| I
    F["Asks 等入口"] -->|"创建"| I
    I -.->|"按团队设置进入"| Q["Triage 分诊"]
    I --> H["负责人及 Agent 委派"]
    I --> R["关联 PR 与发布"]
    I --> V["个人与团队视图"]
```

- **归属、目标、时间彼此独立。** Issue 归属一个 Team，按团队工作流流转。项目可跨团队，里程碑在项目内分段，Initiative 汇总多个项目。Cycle 属于团队，Issue 可以不进项目或周期。一个小修复不必先搭完目标树。[核心概念](https://linear.app/docs/conceptual-model) · [项目](https://linear.app/docs/projects)
- **入口和责任有各自的对象。** Asks 把 Slack、邮件、表单请求转成 Issue，团队可在 Triage 接受、拒绝、合并重复或稍后处理。Customer Requests 还能把多条客户反馈关联到已有工作并保留来源。[Asks](https://linear.app/docs/linear-asks) · [Triage](https://linear.app/docs/triage) · [客户反馈](https://linear.app/docs/customer-requests)
- **任务、关系与执行并存。** 子 Issue 用于拆分，阻塞、相关、重复描述不同关系，项目也有依赖。Issue 同时只指派给一个人，可另行委派 Agent。Agent 会话有自己的活动和状态。Workbench 可以围绕项目讨论，也可以从 Issue 启动本地或云端编码，查看差异和测试。[子事项](https://linear.app/docs/parent-and-sub-issues) · [事项关系](https://linear.app/docs/issue-property) · [项目依赖](https://linear.app/docs/project-dependencies) · [责任与委派](https://linear.app/docs/assigning-issues) · [Agent 会话](https://linear.app/developers/agent-interaction) · [Workbench](https://linear.app/docs/workbench)
- **个人工作、通知和团队判断分开。** My Issues 聚合本人负责、创建或订阅的工作，Inbox 处理更新，Custom Views 保存可共享的筛选条件。Project Updates 由负责人说明健康度、风险与下一步。个人文档可以从私有草稿开始。[个人工作](https://linear.app/docs/my-issues) · [通知](https://linear.app/docs/inbox) · [共享视图](https://linear.app/docs/custom-views) · [项目更新](https://linear.app/docs/initiative-and-project-updates) · [文档](https://linear.app/docs/documents)
- **合并与发布分别记录。** Reviews 支持 PR 和事项关联。配置 CI/CD 后，Releases 可按流水线和环境聚合已发内容，并可在发布时更新 Issue 状态。官方明确举例，合并后仍可保留进行中状态。Releases 适用于 Business 和 Enterprise。[代码评审](https://linear.app/docs/reviews) · [发布](https://linear.app/docs/releases)

**产品效果。** 一个 Issue 就能开工，后续按需增加项目、周期、依赖、会话和代码证据。代价出现在另一类问题上。例如，要证明“邮件 v5 采用了定价文档 v3 的退款条款，且运营已在预览环境核验”，仅凭 Issue、关联 PR 和发布记录仍缺少条款到结果的对应关系。团队可用文档、子事项或集成补足。所查文档没有展示该组合的默认流程。

### Rossy 以项目里的工作节点串联请求、交接和验收

```mermaid
flowchart LR
    P["工作区 / 项目"] --> N["WorkNode 研发或通用节点"]
    N --> D["父子 / 前置 / 相关"]
    N --> Q["线程里的请求与回复"]
    Q --> T["分工、澄清与认领"]
    T --> H["成员及其个人 Agent"]
    H -.->|"按策略预审"| Q
    N --> V["成果及版本"]
    V --> G["签收、派发授权与读取回执"]
    V --> L["下游成果引用及影响复核"]
    N --> B["验收清单、逐项证据与复验"]
    B -.->|"关联请求通过或退回返工"| Q
    D --> S["节点推导状态"]
    Q --> S
    E["进度、工作区测试及 PR"] --> S
```

| 层次 | 工作区中已找到的机制 | 对产品设计的含义 |
|---|---|---|
| 组织和范围 | `Workspace → Project → WorkNode`。项目有成员和管理员，节点分研发、通用两轨，可带小组可见性。一个节点能有多个父节点、多个负责人、前置依赖和软关联。[协议](../packages/protocol/src/types.ts) | 小组主要承载项目内协作范围，不能直接当作 Linear 中拥有工作流与周期的 Team |
| 工作和请求 | 节点可容纳多条请求。请求有目标人、优先级、阻塞标记和验收条件。静默投票可收敛为一次澄清，部分阻塞请求会触发建图或关联已有节点。[分工](../packages/protocol/src/triage.ts) · [请求](../apps/server/src/services/collaboration.service.ts) · [建图](../apps/server/src/services/graph-changeset.service.ts) | 一条 Linear Issue 有时对应 Rossy 节点，有时只是一条请求。独立负责人、独立成果或独立验收值得建节点，临时问答留在线程 |
| 人与 Agent | 个人 Agent 有所属成员、项目与权限范围。研发轨默认预审正式回复，通用轨默认允许低风险自动发布。最终取决于自主级别、风险和上下文。个人草稿审批与接收方授权读取是两个动作。[自主策略](../packages/protocol/src/autonomy.ts) · [授权用途](../packages/protocol/src/delivery.ts) · [交接](../apps/server/src/services/handoff.service.ts) | 人工交付也要成立。允许低风险动作自动发布时，不能笼统承诺所有 Agent 输出都由本人逐条审核。用途限制描述 Rossy 令牌能力，不能据此保证外部工具行为 |
| 协调与执行 | 个人 Agent 通过 [MCP 工具](../apps/server/src/services/mcp.service.ts)查阅待办、提交回复或发布成果。项目里的 [Steward](../apps/server/src/services/coordinator.service.ts) 依据[规则引擎](../apps/server/src/coordinator/rules-engine.ts)识别交接内容变化、计划冲突和阻塞，提供协调建议 | 让成员能区分“系统发现可能冲突”“负责人已作决定”“接收人已授权执行”。采纳协调建议不能代替另一位成员授权其 Agent 读取材料 |
| 成果和变更 | `ArtifactRef` 记录版本和回执，`DeliveryReference` 将下游成果与上游版本、规则关联。发布者选择变更规则后，预览按可见的直接下游列出复核、范围未知或保留，提交时再检查版本与接收人。[协议](../packages/protocol/src/delivery.ts) · [交付服务](../apps/server/src/services/delivery.service.ts) | “已收到”“Agent 已读取”“结果声明采用”“验收人已检查”各有证据。引用靠人确认，缺失引用或范围不全时须说明判断边界 |
| 进度和验收 | 状态综合依赖、公开线程、澄清、待审草稿、测试、PR、子节点和人工修正。验收清单另有送验、退回、复验及旧证据沿用。显式业务验收与复验要求逐项处理，普通清单可记整体结论。[状态推导](../packages/protocol/src/state-inference.ts) · [验收](../apps/server/src/services/acceptance.service.ts) | 节点完成、业务验收、部署到哪个环境分别回答三个问题。应分别给出依据 |
| 使用入口 | 项目概览、画布、列表与收件箱已有实现。概览覆盖交接、版本、验收、评审。个人队列可合并同源动作，列表已有“与我相关”等预设。暂缓和自定义列表视图按项目与成员在本地保存。[概览](../apps/desktop/src/components/overview/ProjectOverview.tsx) · [待办](../apps/desktop/src/hooks/useActionQueue.ts) · [列表](../apps/desktop/src/utils/listGrouping.ts) | 值得补的是跨项目个人责任、团队可分享的筛选条件和一致的交付判断。避免重复建设收件箱或版本面板 |

[既有路线图](12-rossy-product-roadmap.md)中的部分候选项已进入当前工作区。这里将待办归并、按规则预览、按项复验、Agent 选择与中断接续视为已有基础。尚未证明每条路径都已在真实飞书租户、GitHub 仓库或不同 Agent 客户端中跑通。

### 两种架构的收益与代价

| 场景 | Linear 的收益与代价 | Rossy 的收益与代价 | 优先选择 |
|---|---|---|---|
| 单人修一个小问题 | 填一张 Issue 就能进入队列，项目和周期可选。更深的交付约束需额外约定 | 可用节点或请求，支持带证据交付。先判断该用哪种对象会增加理解成本 | Linear。Rossy 应让新手只选“独立任务”或“问一句” |
| 同时负责多个项目 | 同一人负责的 Issue 可跨工作区内多个项目收拢，更新另进 Inbox。多人共同负责时需明确主要负责人或拆分 | 多人及多父节点能表达共享产出。主界面按当前项目组织，跨项目判断优先级需要切换 | Linear。Rossy 先聚合决定和责任，再做组合规划 |
| 多组并行交付 | 项目、依赖与共享视图便于排期，跨成果采用关系需要单独记录 | 图能解释前置、汇合与阻塞，引用能精确到成果。连线语义不清时会制造额外等待 | 对频繁改版的交付，Rossy 更值得试 |
| 委派给 Agent | 人保留责任，私密会话、编码、评审与工作项相连。外部材料的逐版交接仍要约定 | 接收人可选择个人 Agent、用途或人工接手。需处理离线、过期授权、多端回执与重复提醒 | 单仓编码优先 Linear 或 GitHub，跨人交接优先验证 Rossy |
| 上线与复验 | 发布流水线可回答哪个环境包含哪些 Issue。业务验证范围要另行表达 | 可记录哪一项被谁核验、哪条证据沿用。显式要求业务验收时，等待也会传递给依赖方 | 工程发布跟踪学 Linear，跨角色验收保留 Rossy |

以上是按相同工作场景作出的架构判断，没有假设任何一方一定更快，也未将公开材料中没有写明的能力判为不存在。

### 在现有团队里怎样分工

一个已在使用 Linear 的团队，可以先只选一个活动做试点。保留原有需求排期和代码评审，把双重维护降到最低。下表是共存方案，现有 `externalRef` 字段可表达来源，[协议](../packages/protocol/src/types.ts)中出现提供方名称不能证明已具备完整连接器。

| 哪个问题 | 以哪份记录为准 | 在 Rossy 中保留什么 |
|---|---|---|
| 这项功能优先级如何、哪轮做 | Linear Issue、Project、Cycle | 原事项链接。只有形成独立交付时建节点，多条意见保留来源，合并到同一件工作 |
| 这条规则哪个版本生效 | 团队确认的飞书原文与已交接版本 | 来源链接、版本和已确认的关键规则。原文更新时提示差异，保留已有引用的上版 |
| 哪段代码合并、部署到哪里 | GitHub 的 PR、检查和实际部署系统 | [现有 GitHub 处理](../apps/server/src/services/github.service.ts)提供 PR 和检查事实。另有环境证据才能声明已部署 |
| 这份交付采用了哪版、谁验过 | Rossy 的成果引用、复核和验收清单 | 新旧成果、谁确认引用、哪条证据可以沿用、谁还要做决定 |

例如一条“新价格上线”的需求只保留一份排期。后端接口和销售报价页需要分别验收，可以作为两个节点。请财务核对一句税费说明，只生成一次答复请求。财务若明确接手制定税费规则，再形成有独立结果的工作。这样可以直接验证用户在哪一步愿意离开原工具进入 Rossy。

## 3　其他六个产品，分别学什么

除 Linear 外，选两款直接对手、三种协作方式和一款专业追溯工具。中间列为公开机制，右侧两列为 Rossy 的设计取舍。

| 产品及可比原因 | 经官方资料核实的机制 | Rossy 可以借鉴 | 成本与边界 |
|---|---|---|---|
| **飞书项目**，同一批协作者 | [节点流](https://project.feishu.cn/home/product)支持流转条件、角色与节点裁剪、分角色评审。[交付物管理](https://project.feishu.cn/b/helpcenter/1ykiuvvj/n7xe623s)涵盖评审、变更、版本归档 | 允许把一次成功的“规则确认 → 并行交付 → 验收”存为模板，下一次只选必要角色。个人在飞书完成简单动作，复杂内容直达 Web | 配置模板也消耗时间。先提供一条可裁剪的示范流程，避免复制完整空间配置后台 |
| **Multica**，多 Agent 交接 | [工作流](https://multica.ai/docs/workflows)可在进入阶段时交给人、Agent 或小组，沿用同一 Issue 的历史。[指派](https://multica.ai/docs/assigning-issues)支持暂不启动，单次提问也可不改变归属 | 交接前并列显示接收人、材料版本、执行指令、何时开始。提供“只交给人”“本人确认后执行” | 自动流转适用于固定流程。跨成员边界时保留接收人的选择，不转发私人会话或沿用上一次授权 |
| **GitHub Projects + Copilot**，研发事实来源 | [Projects](https://docs.github.com/en/issues/planning-and-tracking-with-projects/learning-about-projects/about-projects)基于 Issue、PR 等展示表格、看板和路线图。[把 Issue 指派给 Copilot](https://docs.github.com/en/copilot/how-tos/copilot-on-github/use-copilot-agents/kick-off-a-task)会创建 PR 并请求评审 | 保留仓库、PR、提交及检查的原始链接，让一份业务验收能指向实际被测版本 | PR 合并能说明集成进度，生产可用性还需要环境证据。避免再做一套代码评审器 |
| **Jira Cloud + Rovo**，流程约束 | [工作流](https://support.atlassian.com/jira-software-cloud/docs/what-are-jira-workflows/)由状态和转换构成，符合条件的方案可设置[审批](https://support.atlassian.com/jira-software-cloud/docs/what-are-approvals/)，也可[在转换时触发 Agent](https://support.atlassian.com/jira-software-cloud/docs/collaborate-on-work-items-with-ai-agents/) | 为具体转移声明条件，如“联调只需工程完成”“对外发布还需业务通过”。缺项直接定位到人和证据 | 任意流程编辑器会扩大配置和迁移成本。首版用两种策略即可 |
| **Asana**，跨职能协作 | [同一任务可归入多个项目](https://help.asana.com/s/article/multi-home-tasks-to-avoid-information-silos?language=en_US)，[审批任务](https://help.asana.com/s/article/giving-feedback-and-approvals?language=en_US)明确区分通过、要求修改和拒绝 | 同一交付在团队列表、个人待办和验收视图共用一个标识。区分“需要改后再交”和“此方向终止” | 多处展示带来权限范围问题。先复用项目内多父节点，跨项目只做有权限的引用和个人汇总 |
| **Jama Connect**，追溯的参照 | [方向性关系](https://help.jamasoftware.com/ah/en/manage-content/coverage-and-traceability/relationships.html)连接需求、实现与验证。上游改变可使关系存疑，[影响分析](https://help.jamasoftware.com/ah/en/manage-content/coverage-and-traceability/run-impact-analysis.html)帮助查看可能波及的项 | 把“需要复核”落到某条引用。保留旧版通过记录，新增本次变化的判断。已知受影响、范围未知、已核实无关分别展示 | 完整追溯依赖细致维护。只要求关键规则和被测版本，普通工作可跳过 |

**一条可借鉴的模板设计细节。** [Linear Automations](https://linear.app/docs/automations) 支持复用指令和适用配置，但模板不会顺带继承原拥有者、团队访问和连接器授权。Rossy 的交付模板同样只应复用角色占位、依赖、规则名称与验收标准。个人 Agent、凭据、私有草稿、历史通过结论和已发出的授权都要留在原项目。

## 4　同一条规则变更，两种走法

假设产品把邀请有效期从 24 小时改到 72 小时。接口和邀请邮件用到了这条规则，访客权限只引用另一条。以下是按公开能力和本地机制设计的示例，非用户实测。

| 时点 | Linear 可行做法 | Rossy 可行做法 |
|---|---|---|
| 收到变更 | 用一个 Issue 记录变更及来源，在同一项目建立或关联接口与邮件事项，分别指派负责人 | 在现有产品节点发布新版前，选中“有效期”。检查有权查看的直接下游成果和已登记引用 |
| 判断范围 | 用子事项、依赖、文档和负责人判断哪些要更新。团队可用模板写明核验要求 | 若接口和邮件已明确引用这条规则，两份成果需复核。访客权限有完整的独立引用时保留。若邮件只关联整篇文档，先由发布人确认范围 |
| 安排执行 | 两位负责人可分别手工处理或委派 Agent，关联 PR 和文档 | 各自选择人工或本人 Agent。读到新版后若提交结果仍引用旧版，应继续显示两条记录 |
| 验证结果 | 借 PR、发布流水线确认工程到达目标环境，业务核验可另开子事项或在项目更新中记录 | 接口用测试结果、邮件用预览截图。按项记录版本和验收人。复验时可保留有依据且未选中重测的旧项，来源指回上版 |
| 复盘 | 从项目追到相关 Issue、负责人、评审和发布 | 从“有效期”追到需要复核的具体结果、采用版本和验收清单。能否减少漏改取决于引用是否完整 |

**最能区分价值的一次演示。** 让同一个人负责两封采用不同规则的邮件。他的 Agent 读到了新版，两封邮件中只有一封应修改。让第三人回答“改哪一封、为何只改这一封、哪份证据支持发布”。如果仍要翻聊天记录，说明 Rossy 的对象虽然更丰富，却还没降低协调成本。

## 5　三处决定产品可信度的细节

以下结果来自合成成员、空白内存数据库和真实服务函数。没有使用生产项目，也没有启动真实 Agent、发送外部消息或执行上线。第一个场景验证当前实现，后两个场景展示需要改善的边界。

### 5.1　已核实的能力 · 工程回复与业务验收可以分开

设置两个工程前置节点，一个普通请求已完成，另一个请求明确要求业务验收，已送验。第二个节点的个人 Agent 提交针对该请求的回复，进度 100%，未显式标记整个节点完成，负责人批准了回复。下表采用同一个验收人的项目快照，运行实际概览与收件箱计算函数。

| 时点 | 概览前置就绪 | 业务请求 | 验收人的待验收数 | 汇合节点状态 |
|---|---|---|---|---|
| 工程回复前 | 1/2 | 已指派 | 1 | 阻塞 |
| 工程回复获批 | **1/2** | **仍已指派** | **1** | 仍阻塞 |
| 逐项检查并通过 | 2/2 | 已解决 | 0 | 空闲 |

**复核结果。** 按最新[状态推导](../packages/protocol/src/state-inference.ts)和[项目快照](../apps/server/src/services/snapshot.service.ts)，显式要求业务验收的请求在工程回复后仍未完成。[概览](../apps/desktop/src/utils/overview.ts)和[收件箱](../apps/desktop/src/utils/inbox.ts)在此样例下一致。调研早期曾观察到提前显示 2/2，工作区代码更新后已无法复现。现有[交付回归测试](../apps/server/test/delivery.test.ts)还覆盖了 PR 已合并且工程已回复的情形，验证逐项验收前依赖仍保留，手工标记完成也会被拒绝。

**设计取舍。** 该约束适合必须经过业务签字的工作。若联调可以早于验收，建议先用独立工序或解除非必要前置，让试用者说明哪一步需要等待。确有重复需求再为前置关系增加“等工程完成”与“等业务验收”两种条件。是否已部署到生产，仍应单看环境和版本证据。

### 5.2　引用资料与等待上游需要不同的关系

令规则文档和营销页各有一份已提交成果，规则节点仍未完成。营销页希望登记采用的版本，以便以后收到变更提醒。

| 关系 | 能否登记规则引用 | 营销页状态 | 变更预览 |
|---|---|---|---|
| 无关系 | 不能 | 空闲 | 不在范围内 |
| 仅有 `relatedTo` 软关联 | 不能 | 空闲 | 不在范围内 |
| 增加 `dependsOn` 直接前置并登记 | 可以 | 仅因等待前置而阻塞 | 命中一份复核 |

[引用登记和预览](../apps/server/src/services/delivery.service.ts)都依赖同项目直接前置。[待办计算](../apps/desktop/src/utils/actionQueue.ts)也会过滤已不符合前置关系的复核。**预览里没有一行，不能证明它不受影响。** 范围内引用证据不足才可能被列为“未知”，范围之外的成果当前不会进入这次判断。

**建议。** 允许在同项目、两端可见、本人明确确认的前提下建立独立的“采用此版”关系。临时关联不自动变成引用。变更按已确认的来源和成果匹配，工作顺序仍按硬依赖推导。迁移时保留旧前置，联动调整预览、派发、复核、待办和删边处理，区分“解除等待”和“撤销引用”。

### 5.3　请同事答疑不一定意味着移交责任

同一张营销页原有一位负责人。请第二位成员回答一个非阻塞请求。该成员回复并关闭请求后，下一次改规则的预览仍把两人都列为候选接收人。实验看的是候选名单，没有实际发出提醒。

[请求创建](../apps/server/src/services/collaboration.service.ts)会把显式目标人合入 `ownerMemberIds`，[影响预览](../apps/server/src/services/delivery.service.ts)再从中筛出有权限的接收人。这个默认值适合共同负责的场景。对于临时咨询，它会扩大后续决策名单。

**建议。** 参考 [Linear 的单一指派人](https://linear.app/docs/assigning-issues)和 [Multica 的单次提问](https://multica.ai/docs/assigning-issues)，保留多人协作，另标一位当前主责。发请求时区分“请答复”和“请接手”。接手经确认后才改变后续交接对象。历史多人节点先保留原成员和权限，主责未知时请人确认，避免按数组第一位推断。

### 5.4　Steward 与 ImpactReview 的边界需要统一收口

当前 [rules-engine.ts](../apps/server/src/coordinator/rules-engine.ts) 以 `nextArtifact.impactScoped` 一刀切隔离 Steward (`handoff_drift`) 与 `DeliveryService` (`ImpactReview`)，导致普通发布在收件箱产生双卡、规则预览发布时运行中会话失去中途纠偏、跨版本混发产生僵尸提案或账本断链，且两套路径的 `logicalKey` 规范化算法不一致。

**已定稿收敛方案（详见 [14 · Steward vs ImpactReview 边界与 P0 主责/答疑分离设计](14-steward-impact-and-ownership-design.md)）：** 确立 `DeliveryService` + `HandoffService` 为唯一版本影响与交接事实账本，`Steward` 收敛为无权威写入权的分层副驾——对 `keep` 分支硬静音、对 `unknown` 行仅向发布者提供范围预判、仅在下游存在运行中旧版 `AgentSession` 时生成中途纠偏并归并进同一 `release:<artifactId>` 卡片，并打通跨版本与决议的双向自动闭环。

## 6　建议的产品结构与先后顺序

```mermaid
flowchart LR
    ME["我的工作 (跨项目个人责任/决定)"] --> DTL["事项详情 (四角色: 主责/答疑/Agent/验收)"]
    NTF["通知 (增量变更, 阅后不改责任)"] --> DTL
    PRJ["项目 (概览 / 共享视图 / DAG 画布)"] --> DTL
    DTL --> REQ["合作意图: 请答复 | 请接手 | 请验收 | 请产出前置"]
    DTL --> LEDGER["事实账本: DeliveryReference + ImpactReview + Handoff"]
    LEDGER -.->|"仅辅助 unknown & 运行中会话纠偏"| STW["Steward 副驾 (同源卡片归并)"]
```

### 用户先看到什么

| 入口 | 默认回答 | 复用的现有能力 | 需要补的最小改动 |
|---|---|---|---|
| **我的工作** | 我负责什么，现在要处理什么，哪些在等别人 | `actionGroups`、当前项目收件箱、列表中的“与我相关” | 跨可见项目汇总“需我决定、我负责、等待中”。没有新通知的长期责任仍要留在“我负责” |
| **通知** | 自上次查看后，什么变了 | 访问差异、事件、飞书卡片 | 阅读或稍后处理不改变业务责任。与“我的工作”可先做成同一页面的不同标签 |
| **项目** | 这次交付想达到什么，卡在哪里，谁能解除 | 概览、列表、画布、周报 | 增加一句交付目标、主责人、关键判断与最近确认时间。成员可保存共用视图，例如“待业务验收”。共享筛选条件，结果按访问者权限实时计算 |
| **事项详情** | 下一步、依据版本、决定人和证据是什么 | 节点详情、交接、版本、验收、评审 | 页首放一个明确动作。把“读取 v3、交付仍引用 v2、待复核”放在一起。要看完整上下游时才展开图 |

这是一套导航建议，沿用现有节点和请求标识。飞书、GitHub 与 Agent 均指回相同事项，个人消息、公开动态和业务状态各自保存。无需增加一套与 `WorkNode` 平行的 Issue 数据。

### 第一版交互可以怎样落地

以营销页负责人请同事核对一句文案为例。现有请求已能指定目标人，首版只需要让用户表达合作意图，再把这个选择用到后续通知和责任展示中。

| 发起人选择 | 接收人看到 | 请求处理后的责任 | 下一次规则更新 |
|---|---|---|---|
| 请答复 | 待我答复，可附意见或证据 | 保留原节点负责人，回答留在线程中 | 不因这次答复自动加入复核名单 |
| 请接手 | 邀请接手，显示成果、范围和未完成条件 | 接受前由原负责人负责。接受后记录新主责，拒绝时保留原状 | 按当前交付责任和可见范围生成名单 |
| 请验收 | 打开指定版本和逐项清单 | 验收人对结论负责，交付负责人处理返工 | 只在相关验收项需要复核时提醒 |

沿用既有权限。候选人必须有相应访问权，咨询不额外授予节点权限。角色变化不能代表接收人同意把材料交给其个人 Agent。历史请求缺少意图时沿用原关系，允许负责人逐项校正。

### 建议迭代队列

成本为相对估计。“低”以展示与既有数据复用为主，“中”涉及服务端与多入口，“高”涉及关系迁移和多条写入路径。排序以避免错误决定为先，团队试用结果可以改变后续顺序。

| 顺序 | 投入与参考 | 首个可交付结果 | 验收标准 |
|---|---|---|---|
| **P0 · 区分主责与被咨询人 + Steward/ImpactReview 收口 + 插件 v0.7.0** | 中 · Linear、Multica（[详细设计](14-steward-impact-and-ownership-design.md)） | 新请求区分答复/接手/产出前置，主责/执行 Agent/验收人分离；Steward 与 ImpactReview 统一账本防双卡断链；同步升级插件 v0.7.0 与单源版本治理 | 同事只答疑时不新增持续责任、不乱建图；确认接手才变更（原主责默认退为历史参与者）；`keep` 分支 Steward 硬静音、无活跃旧版会话不发重复升级卡 |
| **P1 · 让成果可以独立引用** | 高 · Jama、Linear 关系模型 | 先在现有成果面板支持手动选择同项目来源，不改变工序。同一来源版本对同一成果只发起一次复核 | 复跑第 5.2 节。两项工作可并行，引用仍命中。仅软关联不会群发。删除前置、撤销引用、旧授权、来源不可见分别检查 |
| **P1 · 聚合个人工作与共享视图** | 中 · My Issues、Custom Views、Asana | 两个项目一处处理，先提供“我负责”和“需我决定”，支持链接到团队筛选 | 同一交付被多个入口引用仍只计一次。本人可看到无新消息的责任。换成员后只显示其可见对象，隐藏项不泄露名称和数量 |
| **P2 · 按下游需要区分完成条件** | 中 · Linear Releases、Jira | 保留显式业务验收。需要时增加“只等工程完成”选项，并给部署记录标注环境和版本 | 第 5.1 节普通前置仍等验收。若另设仅需工程完成的联调分支，它可先行。缺少环境证据时不标成已上线 |
| **P2 · 交付模板与项目更新** | 低至中 · 飞书项目、Linear Updates | 把重复出现的流程存为角色模板。周报从平均进度补充到目标、风险、证据缺口与下一负责人 | 第二位发起人能独立复用，未继承原人员授权和历史验收。关键项未验收时，即使平均进度很高，也能定位缺项 |

**如果只投入一次迭代，先把“请答复”和“请接手”拆开。** 其他变化可在同一张交付详情草图上验证。另有三项暂缓。

- **完整目标树、迭代管理和任意工作流配置。** 若试用团队跨项目排期的频率高于跨人交接，再评估里程碑和周期。已有 Linear 或 Jira 的团队先关联原事项。
- **托管所有人的 Agent、复制整套云端开发环境。** 首先保证当事人可以手工接续、换自己的 Agent，并知道上一次确认到哪里。
- **全平台双向同步与多跳自动派发。** 优先保留原系统链接和单向工程事实。向外回写前让负责人预览，引用范围未知时先交给人确认。

### 如何验证差异化有价值

以[试用手册](12-rossy-pilot-guide.md)为基础，用同一批人比较现有工具和 Rossy。先各走一件简单修复和一件跨角色规则变更，再换发起人走第二轮。记录时保留每次失败，演示账号和真人数据分开。

1. **先看是否减少错误。** 由责任人在看预览前标注应复核对象。比较漏改、误提醒、待确认及“验收未过却被理解为可以发布”的次数。旧版通过的证据必须可以追到旧版。
2. **再看是否省事。** 分别记录首个有效回应的等待、重复解释次数、维护引用与核验用时。若维护关系多花的时间超过少追问和少返工节省的时间，就把追踪缩到关键规则。
3. **最后看重复使用。** 记录 14 天内在不同日期完成至少两次独立跨人交付的团队数，分母包含接入失败的试用团队。若样本只有一队，逐条展示过程。出现错误放行、私有内容外露或重要分支被静默遗漏就暂停扩大试用。

若团队主要卡在找不到工作，提前做个人工作入口。若团队本来很少改规则，先验证轻量请求与交接。只有成员愿意主动维护关键引用，并能减少实际漏改，才值得增加跨项目追踪。

## 7　技术实现对产品体验的影响

[Linear 公开的增量同步设计](https://linear.app/now/rebuilding-delta-sync-read-path)使用客户端检查点和工作区有序变更日志，按访问权限和订阅过滤需要补回的变更。它为大工作区重连提供了具体做法，不能据此推断其所有服务的内部结构。

Rossy 当前采用 [SQLite 存储](../apps/server/src/store.ts)、[按访问人生成的项目快照与版本记录](../apps/server/src/services/snapshot.service.ts)、[SSE 与 ETag 客户端缓存](../apps/desktop/src/api.ts)。[主界面](../apps/desktop/src/App.tsx)会合并部分事件后刷新项目快照。服务端已有短期事件记录和变更查询，与完整的离线对象重放有不同的恢复能力。

**建议保留易自托管的部署方式。** 先给跨项目个人工作做按权限过滤的轻量摘要，点开再取详情。观测重连后待办恢复时间、传输量与跨端不一致次数，确认快照是瓶颈后，再评估持久化增量和局部更新。没有同条件性能数据，当前不建议仅因竞品的实现选择而换库或拆服务。同步有三项低成本、高收益的工程补强值得并入演进：

- **写路径乐观更新（Optimistic UI）**：在高频个人操作（批准草稿、同意派发、接受/拒绝接手、逐项勾选验收）上先行更新本地状态，降低弱网下的点击滞后感。
- **统一权限查询守卫与单体分域拆分**：当前单 SQLite 已达 45 张表（[store.ts](../apps/server/src/store.ts) 6,282 行、[App.tsx](../apps/desktop/src/App.tsx) 4,978 行、[http.ts](../apps/server/src/http.ts) 4,173 行）。扩展跨项目“我的工作”与共享视图前，应统一末跳权限校验并按领域逐步拆分单体模块，避免概念膨胀与维护熵增。
- **Remote Streamable HTTP MCP 权限强化**：在插件 `v0.7.0` 升级之后，进一步探索 OAuth 2.1 动态注册与独立的 `/mcp/readonly` 只读端点，从传输层补齐 `analysis` 只读边界。

## 附录　核验范围与复现

2026 年 12 月 30 日在本地工作区用 Node.js 26.13.1 核验以下五组测试，共 **46 项**（协议 10 项、依赖排序 3 项、总览 17 项、交付 12 项、专项回归 4 项；注：总览已较早先记录新增 1 项）。第 5 节另有三组跨模块内存观察。未做全量发布验收。

```sh
node --test packages/protocol/test/protocol.test.ts apps/server/test/dependency-ordering.test.ts apps/desktop/test/overview.test.ts apps/server/test/delivery.test.ts apps/server/test/p0-stopgap-regressions.test.ts
```

<details>
<summary>复现第 5 节的三组观察（仓库根目录，临时内存数据库）</summary>

以下代码直接调用当前工作区的服务和前端计算函数。模拟成员 A、Bob 和 Chen，不连接真实的 Agent，不读取已有数据库。第一组输出依次为前置就绪数、请求状态、待验收动作数和汇合节点状态。第二组输出登记结果、节点状态和复核结论。第三组仅打印预览名单。后续若业务规则调整，观察结果应随之改变。

```sh
node --input-type=module <<'JS'
import { RossyService } from "./apps/server/src/service.ts";
import { RossyStore } from "./apps/server/src/store.ts";
import { RealtimeHub } from "./apps/server/src/realtime.ts";
import { overviewData } from "./apps/desktop/src/utils/overview.ts";
import { selectInboxSummary } from "./apps/desktop/src/utils/inbox.ts";
import { actionGroups } from "./apps/desktop/src/utils/actionQueue.ts";

const store = new RossyStore(":memory:");
const service = new RossyService(store, new RealtimeHub(), {
  authMode: "strict", bootstrapToken: "fixture", coordinatorOptions: { disablePeriodicPatrol: true },
});
try {
  const owner = service.bootstrapWorkspace({
    bootstrapToken: "fixture", workspaceName: "Sample", initialProjectName: "Example",
    displayName: "A", email: "a@example.test", password: "example-only",
  });
  const projectId = owner.project.id;
  const a = { memberId: owner.user.member.id, principalKind: "user_session" };
  const invite = service.createWorkspaceInvite(a.memberId, { role: "member", maxUses: 2, expiresInHours: 1 });
  function join(name) {
    const user = service.joinWithInvite({
      inviteCode: invite.code, displayName: name, email: name + "@example.test", password: "example-only",
    }).user;
    return { memberId: user.member.id, principalKind: "user_session" };
  }
  const b = join("Bob"), c = join("Chen");
  const node = (title, user, track = "general", dependsOn = []) => service.createNode({
    projectId, title, track, dependsOn, ownerMemberIds: [user.memberId], forceCreate: true,
  });
  const snapshot = () => service.getProjectSnapshot(projectId, c.memberId);
  const request = (n, gate) => service.createRequest({
    nodeId: n.id, authorMemberId: a.memberId, targetMemberIds: [b.memberId],
    body: "交付", requiresBusinessAcceptance: gate, autoScheduleTriage: false, blocking: false,
  }).request;
  const agent = service.registerAgent({
    name: "Fixture", kind: "codex", transport: "mcp_http", reuseExisting: false, ownerMemberId: b.memberId,
  });
  function reply(n, req) {
    const action = service.submitAgentAction({
      nodeId: n.id, agentId: agent.id, ownerMemberId: b.memberId, actionType: "reply",
      inReplyToRequestId: req.requestId, replyBody: "工程完成", marksNodeComplete: false,
      completionPercent: 100, confidence: 0.98, baseThreadVersion: store.getNode(n.id).threadVersion,
      idempotencyKey: "sample_" + req.requestId,
    });
    if (action.draft) service.decidePrivateDraft({
      draftId: action.draft.id, actorMemberId: b.memberId, decision: "approve",
    });
  }

  // 5.1 两项工程汇合，其中一项需要业务验收。
  const x = node("价格接口", b, "engineering"), y = node("展示样式", b, "engineering");
  node("汇合", c, "general", [x.id, y.id]);
  const rx = request(x, true);
  reply(y, request(y, false));
  const brief = service.acceptance.createAcceptanceBrief(b, x.id, {
    businessRequestId: rx.requestId, reviewerMemberIds: [c.memberId],
    checklist: [{ title: "检查定价" }], sendImmediately: true,
  });
  function check(label) {
    const s = snapshot(), ov = overviewData(s, s.nodes, c.memberId);
    const queue = actionGroups(s, c.memberId, selectInboxSummary(s, c.memberId));
    const item = s.threadItems.find(t => t.request?.requestId === rx.requestId);
    console.log(label, ov.ready + "/" + ov.join?.dependsOn.length, item.request.status,
      queue.flatMap(g => g.items).filter(i => i.kind === "acceptance").length, ov.join?.derivedState.status);
  }
  check("工程回复前");
  reply(x, rx);
  check("工程回复获批");
  service.acceptance.updateCheckItem(c, brief.id, brief.checklist[0].id,
    { status: "passed", verification: { target: "build-demo" } });
  service.acceptance.decideAcceptanceBrief(c, brief.id, { decision: "accept" });
  check("逐项验收后");

  // 5.2 两份独立成果，先不连线，再加软关联，最后加前置。
  const src = node("规则文档", a), dest = node("营销页", b);
  const publish = (n, u, title) => service.addNodeArtifact({
    nodeId: n.id, mode: "text", logicalKey: title, title, content: "30 days", uploadedByMemberId: u.memberId,
  }).artifact;
  const policy = publish(src, a, "policy"), page = publish(dest, b, "page");
  const [rule] = service.delivery.setRules(a, src.id, policy.id, [{ label: "有效期" }]);
  const preview = () => service.delivery.preview(a, src.id, {
    baseId: policy.id, changedRuleIds: [rule.id],
  }).rows;
  function link(label) {
    let result = "可登记";
    try {
      service.delivery.link(b, dest.id, {
        sourceNodeId: src.id, artifactId: policy.id, outputId: page.id, ruleIds: [rule.id],
      });
    } catch (e) { result = e.message; }
    console.log(label, result, snapshot().nodes.find(n => n.id === dest.id).derivedState.status,
      preview().map(row => row.decision));
  }
  link("无关系");
  service.graph.addNodeRelated(b, dest.id, src.id);
  link("仅软关联");
  service.updateNode(dest.id, { dependsOn: [src.id] });
  link("加入前置");

  // 5.3 非阻塞咨询，比较关闭前后的预览名单。
  const recipients = () => preview()[0].memberIds.map(id => store.getMember(id).displayName).sort();
  console.log("咨询前", recipients());
  const question = service.createRequest({
    nodeId: dest.id, authorMemberId: b.memberId, body: "请确认一句文案",
    targetMemberIds: [c.memberId], blocking: false, autoScheduleTriage: false,
  }).request;
  console.log("咨询中", recipients());
  service.projects.resolveRequest({ requestId: question.requestId, actorMemberId: c.memberId, replyBody: "已核实" });
  console.log("咨询关闭后", recipients());
} finally {
  service.dispose();
}
JS
```

</details>
