# Rossy 产品定位 v2

> 2026-12-17 · 正式基线版（综合 `Rossy_产品定位_v1.md`、竞品调研、`Rossy_定位报告评审.md` 事实与代码核查，以及创始人三条核心决策定稿）。
> 原则：自用驱动、开源口碑优先、诚实面对竞品与工程边界；所有承重假设均接受真实团队日常使用的检验。

---

## 0. 一句话定位

**Rossy 是开源可自托管的“人 + 异构私人 Agent”项目协作调度台：研发与非研发在同一张实时工作流上协作，任务派给人，由人带着各自的 Agent 完成，结果经本人预审确认后回到团队，责任始终在人。**

- **英文定位**：*The open-source dispatch desk for teams where everyone brings their own agents — uniting engineering and non-dev tracks on one live workflow.*
- **相对 v1 与初版调研的五项核心校准**：
  1. **目标切换**：从“1 人可融资 SaaS + 表格代运营验证”收敛为“**先打磨成自己和身边小团队每天离不开的工具 + 开源社区口碑**”，直接基于已建成的 Rossy 工程底座实战迭代。
  2. **生态与范围收窄**：首阶段只打透 **飞书 + GitHub**（而非多平台齐发）；外部同步采用**链接 + 单向入站同步 + 手动显式回推**，避免一人陷入全自动双向冲突合并的工程泥潭；架构保留极薄 `ChannelAdapter`，未来按需接入 Slack。
  3. **把“中立多 Agent”降级为入场门槛，重新锚定真正护城河**：2026 年 Linear Workbench、GitHub Agent HQ、Conductor、Multica 都已支持多模型/多 CLI，“中立”只是门槛而非壁垒。Rossy 真正区别于它们的，是**以人为中心 + 本人私密预审（`owner_private`）+ 跨人静默统一澄清 + 研发/非研发同图实时工作流**。
  4. **正面拆解最直接对手 Multica，并修正过时事实**：补齐 Multica（约 5.7 万 star，2026-11 转为 source-available）的直接对比；修正 Conductor 已有团队版（Conductor Cloud，2026-11 并入 Meta）、Vibe Kanban 背后公司已于 2026-04 关停（项目进入 sunsetting）等核查细节。
  5. **补齐非研发的真实入口与独立价值**：正视当前原生桌面端仅支持 macOS 的现状，明确 **Web 伴随端 + 飞书轻卡片** 是非研发及 Windows 成员的一等公民入口，并明确给出非研发同事每周主动使用 Rossy 的独立理由。

---

## 1. 战略前提（创始人已拍板的三条定海神针）

| 维度 | 创始人拍板 | 对产品与研发的直接约束 |
|---|---|---|
| **首要目标** | 自己和身边小团队长期自用 + 开源社区口碑 | 优先级 = **日常顺手度 > 5 分钟自托管 DX > 生态连接器**；暂不做多租户计费、企业审批流与销售向功能 |
| **核心宿主生态** | 飞书 + GitHub（每天最离不开） | 飞书负责高频 5 秒轻触达（建单、认领、批草稿、冲突提醒）；GitHub 负责 Issue / PR 状态入站与一键关联；架构层预留 `ChannelAdapter` 供社区扩展 Slack |
| **产品形态（定位 A）** | **独立控制面 + 轻寄生触达与同步层** | Rossy 保留独立 SQLite 主库、双轨实时 DAG 画布与本地引擎；通过飞书轻卡片、Web 伴随端与 GitHub 联动消除全员切换工具的阻力 |

---

## 2. 2025–2026 市场现实与真实空位

### 2.1 必须正视的四个行业事实（已逐条核查）

1. **“给编码 Agent 派活”已是巨头与明星项目的正面战场**：
   - **Linear**（2025-06 完成 8200 万美元 C 轮，估值 12.5 亿美元）：已推出 Agent Platform（委派归属模型，Agent 不计付费席位）、Coding Sessions / Diffs，并于 **2026-12-09 发布 Workbench**，支持在云端或用户本机启动、引导、审查 Linear Code、Codex、Cursor、Devin 及自建 Agent 会话（免费版可用）。
   - **GitHub**：2025-10 起推出 **Agent HQ / Mission Control**，已接入 Claude、Codex 等第三方编码 Agent，围绕代码仓库和 PR 形成闭环。
   - **Multica**：定位“The open-source managed agents platform”，GitHub 约 **5.7 万 star**（香港团队，已融两轮）。主打把编码 Agent 当队友，支持 Squads（人与 Agent 混编）、本地守护进程自动发现约 26–31 种 Agent CLI、技能沉淀与按 Agent 计成本；**2026-11 从纯开源转为 source-available**（托管使用需商业授权）。
   - **Conductor**：2026-07 已推出支持多人共享工作区的 **Conductor Cloud**，并于 **2026-11 并入 Meta**。
2. **纯独立“AI 项目管理”与纯本地单人看板面临高淘汰率**：
   - **Height.app**（累计融资 1830 万美元，2024 年底押注“自主 AI 项目管理 Height 2.0”）已于 **2025-09-24 永久关停**（官方未详述死因；行业普遍复盘认为，当既有巨头补齐 AI 后，仅靠“更智能的 AI + 更好看的界面”不足以抵消全员迁移记录系统的成本）。
   - **Vibe Kanban** 背后公司已于 **2026-04-10 关停**，项目处于 sunsetting 状态（仅保留本地运行）。
3. **协同大平台正在收口到各自 AI 体系**：
   - 字节跳动于 **2026-07 将飞书产品团队并入豆包、GTM 并入火山引擎**，方向正被重塑；飞书多维表格已可独立于飞书客户端运行并打通企微/钉钉。
   - 飞书基础免费版自建应用存在 **按租户共享的月度 API 调用限额**（2024-10 标准规则为 10,000 次/月，商业版/企业版不限；2026 年间曾有阶段性放宽，落地前需以开放平台最新额度为准）。
   - Jira（Rovo 超额按 credit 计费，2026-12 起默认开启）、Notion（Notion Agent）、Slack（Slackbot）均深度绑定自家平台生态。
4. **“中立多 Agent”已是入场门槛，不再是独家护城河**：
   - Linear Workbench、GitHub Agent HQ、Multica 都在接入第三方编码 Agent。Rossy 不能再把“支持多款编码 Agent”包装成核心卖点，必须把差异化建立在它们结构性不覆盖的地方。

### 2.2 正面拆解：为什么一个小团队会选 Rossy，而不是 Multica 或 Linear？

| 对比维度 | Multica | Linear + Workbench | 飞书群 + 多维表格 | **Rossy（定位 v2）** |
|---|---|---|---|---|
| **核心抽象单元** | 编码 Agent 作为自主队友（Squads） | 研发 Issue + 委派编码会话 | 聊天消息 + 手工维护的表格行 | **人 + 各自的异构私人 Agent（责任始终在人）** |
| **研发 / 非研发双轨** | 围绕代码仓库与编程 CLI | 极度偏向软件工程 | 偏向非研发，对代码分支和 PR 盲视 | **原生双轨同图实时 DAG**，研发与非研发在同一张图上上下游联动 |
| **对外发言与信任治理** | 侧重 Agent 自主执行与事后 Review | PR / Diff 审阅 | 无统一治理，成果散落私人聊天窗 | **本人私密预审草稿箱（`owner_private`，403 严格隔离）+ 单卡统一澄清** |
| **状态维护方式** | 跟随 Agent 任务生命周期 | 跟随 PR 与手工分诊 | 高度依赖人手填进度 | **讨论流 + 依赖图 + PR + 遥测客观推导状态**，零手工填表 |
| **开源协议与自托管** | 2026-11 已改为 source-available | 闭源海外 SaaS，与飞书割裂 | 封闭生态，绑定字节体系 | **完全开源（MIT/Apache-2.0）、Docker 5 分钟自托管、原生轻接飞书与 GitHub** |
| **跨人 PR 前本地冲突** | 无 | 无（目前仅单会话，无跨人文件冲突预警） | 无 | **研发轨内置只读本地 Worktree 文件冲突雷达**（实验性特色能力） |

### 2.3 Rossy 真正的三根差异化支柱（+ 一项研发特色能力）

1. **以人为中心的可信协作治理（责任始终在人）**：
   - 任务永远派给人，不把责任甩给黑盒 Agent；每人登记自己的职责边界（`ResponsibilityManifest`）与个人 Agent（含 Scope、项目隔离、吊销与 MCP 审计）。
   - **本人私密预审闸门（`owner_private`）**：研发轨默认 `L2`（完工汇报、派发下游请求先进入本人私密草稿箱，确认后才署名公开）；非研发轨默认 `L3` 高自主，仅在低置信度或触发风险红线（对外承诺、预算、法务、生产发布等）时暂停请示本人。
   - **两阶段静默分诊 → 1 张统一澄清卡**：新请求发出后，各成员 Agent 先静默研判归属，出现模糊或跨领域时服务端自动聚合为唯一一张实时澄清卡，避免多 Agent 刷屏。
2. **研发 + 非研发双轨同图实时工作流（DAG + 客观状态推导）**：
   - 产品方案、调研、设计、接口开发、前端联调、宣发在同一张空间依赖画布上实时流转，支持多父节点挂载与客观状态推导（`推进中 / 待澄清 / 待本人确认 / 已阻塞 / 已完成 / 待认领`），彻底消灭“每天在群里挨个问做到哪了”。
3. **独立控制面 + 飞书轻触达（不逼全员换工具）**：
   - 团队不用把历史数据全量迁出飞书或 GitHub；高频 5 秒协同动作留在飞书卡片和浏览器 Web 端，高密度全局视角留在 Rossy 控制面。
4. **研发轨特色加分项（诚实定级，不夸大）**：
   - **轻量只读本机 Git Worktree 事前冲突雷达**：在 PR 提出之前，通过比对团队成员本机未提交的修改路径，提前预警多人同时改动同一核心文件（尤其是锁文件、schema、共享类型）。当前版本存在明确局限——仅比对文件路径、需成员运行本地 macOS 桌面端/监听器、仅服务研发轨——因此定位为**研发轨实用特色功能，用真实团队命中率与采纳率验证价值，而不作为压倒一切的对外唯一卖点**。

---

## 3. 目标用户（ICP）与非研发成员的独立价值

### 3.1 目标用户画像

- **首要打磨对象**：**3–20 人、跨职能（研发 + 产品/设计/运营/调研）、日常重度使用飞书 + GitHub 的小团队**。
  - 典型特征：至少 3 个人每周用各自不同的 Agent（Codex / Claude Code / Antigravity / WorkBuddy / OpenClaw / LangGraph 等）产出交付物；痛恨 Jira/Meego 的填表负担，又不满足于飞书群喊话 + 多维表格。
- **开源社区传播入口**：**多 Agent 重度个人开发者与技术负责人**——5 分钟 Docker 自托管即可自用，随后把小团队拉进同一套协作调度台。
- **明确不服务的对象**：需要复杂审批流、工时统计与重型合规的大企业；全员只写代码且已深度绑定 Linear/GitHub Copilot 的纯工程团队。

### 3.2 必须回答清楚：非研发同事每周主动用 Rossy 能得到什么？

如果非研发同事在 Rossy 里只能“被老板催进度”，双轨必然失败。非研发成员主动使用 Rossy 的三个独立收益是：

1. **个人 AI 产出不再困在私人聊天窗里来回复制粘贴**：用 WorkBuddy / OpenClaw / LangGraph / ChatGPT 产出的调研表、PRD、宣发文案，经本人私密草稿 1 键确认后直接落到对应节点并附带在线预览，不再需要在文档、群聊、进度表之间重复贴 3 遍。
2. **确认即交接，不用反复在群里催下游**：产品确认完价格方案或文案节点后，下游依赖它的后端/前端节点自动解除阻塞并通知对应负责人（及他的 Agent），省掉反复“@人问看了没有”的心智消耗。
3. **零安装成本，不强迫用 macOS 桌面端**：非研发（及 Windows）成员的主入口是 **飞书交互卡片 + 浏览器 Web 伴随端**，无需安装客户端、无需懂 MCP 即可 30 秒上手。

### 3.3 三层渐进接入阶梯

| 层级 | 面向人群 | 主入口 | 接入方式 |
|---|---|---|---|
| **Layer 1：零门槛轻触达** | 非研发同事、Windows 成员 | 飞书交互卡片 + 浏览器 Web 伴随端 | 群 `@Rossy` 建单、点卡片认领/批草稿、浏览器看实时画布与交付物预览（不懂 MCP 也能用） |
| **Layer 2：轻量个人自动化** | 使用 WorkBuddy / OpenClaw / LangGraph / 脚本的成员 | Webhook + 非研发轨 `L3` 自主度 | Agent 自动整理调研/文案/表格草稿，仅在红线或低置信度时经飞书卡片请示本人 |
| **Layer 3：深度工程闭环** | 研发成员（macOS 优先） | Rossy 原生桌面端 + MCP（stdio / HTTP）+ GitHub | 一键配置 5+ 主流 Agent、本机只读 Worktree 冲突雷达、GitHub Issue/PR 自动入站联动 |

---

## 4. 产品形态与系统架构边界

### 4.1 独立控制面 + 轻寄生触达层

```mermaid
flowchart TB
    subgraph Touch["轻寄生触达与同步层（零切换成本 · 严格控范围）"]
        FS["飞书轻桥（FeishuAdapter）\n4 个 5 秒动作：建单 · 批草稿 · 澄清认领 · 冲突拉齐"]
        GH["GitHub 轻量同步（externalRef）\n入站自动同步 Issue/PR 状态 + 显式一键回推"]
        EXT["可插拔 ChannelAdapter 接口\n架构预留：后续按需由社区扩展 Slack"]
    end

    subgraph Core["Rossy 独立控制面（核心护城河）"]
        WEB["Web 伴随端（跨平台 · 非研发与全员通用入口）"]
        APP["macOS 原生桌面端（Tauri 2 · 研发深度工作台）"]
        SRV["Thin Sync Server（SQLite + SSE + MCP）\n双轨 DAG · 客观状态推导 · 静默分诊 · owner_private 预审 · 权限审计"]
        LOC["本机轻量工具链（仅研发可选）\n只读 Worktree 冲突雷达 · 5+ Agent 一键 MCP 配置器"]
    end

    FS <--> SRV
    GH <--> SRV
    EXT -. "按需插拔" .-> SRV
    SRV <--> WEB
    SRV <--> APP
    APP <--> LOC
```

### 4.2 飞书轻桥的两条工程硬约束（先算账，再写代码）

1. **开发前先核实并预算飞书免费版 API 额度**：
   - 飞书免费版标准规则为**按租户共享 10,000 次/月**（所有自建应用共用；实际落地前先在飞书开放平台确认当月最新免费额度）。
   - 估算一个 10 人活跃小团队的月度调用预算：假设每人每天触发 5 次卡片推送/交互 ≈ 10 × 5 × 22 = 1,100 次/月；若配合 **WebSocket 长连接 / 事件回调驱动（零轮询）** 与 **单卡片就地更新**，月调用量可稳控在 2,000–3,000 次以内，留出充足安全余量。
   - **降级兜底**：支持仅配置轻量群自定义机器人 Webhook 作为低配模式（只推不回交互，跳转 Web 伴随端操作），确保即便租户免费额度紧张也不会截断非研发入口。
2. **只做“团队自建应用” + 只覆盖 4 个高频 5 秒动作**：
   - 提供 5 分钟自建应用配置指南（填写 `FEISHU_APP_ID / FEISHU_APP_SECRET` 即用），不做重型飞书应用市场商业上架。
   - 严格限定 4 个高频动作：① 群 `@Rossy` / 快捷消息建节点或发 `Request`；② `owner_private` 草稿就绪私聊卡片一键“发布 / 丢弃”；③ 统一澄清卡一键“我来做 / 指派”；④ Worktree 冲突告警卡片一键通知对齐。

### 4.3 GitHub 同步务实边界（防工程泥潭）

- **Phase 1 不做全自动双向冲突合并**（字段映射、父子拓扑错位与回环同步是单人开发最大的维护黑洞）。
- 采用 **“链接 + 单向自动入站 + 显式手动回推”** 的轻量策略：
  - **自动入站（GitHub → Rossy）**：通过签名 Webhook / PR 事件自动更新关联节点的 `externalRef` 状态、CI/Review 进展与交付物链接；支持从 GitHub Issue 一键导入为 Rossy 节点。
  - **显式回推（Rossy → GitHub）**：用户在节点上手动点击“创建对应 GitHub Issue”或“同步一条结论评论到 PR”时单次触发，清晰可控、永不死循环。

### 4.4 核心数据模型（已落地 + 轻量补强）

- **已有主干**：`Workspace → Project → ProjectGroup`（平权协作小组，无组长层级）；`Member`（`ResponsibilityManifest` + 默认自主度）与 `AgentIdentity`（BYOA 身份、Scope、允许项目、吊销、MCP 审计）；`WorkNode`（双轨 DAG、多父挂载、`dependsOn`、`artifactRefs`、`externalRef`、客观状态推导、软删恢复）；`ThreadItem`、`ElicitationCard`、`PrivateDraft`、`WorktreeSnapshot`。
- **规划补强（借鉴 v1 的 Delegation 洞察）**：从现有线程与 MCP 审计日志自动聚合轻量的 **委派归因汇总视图（Delegation Summary）**——直观看到“哪位成员把哪项节点交给了哪个 Agent、产出了什么交付物”，不增加任何手工填表字段。

---

## 5. 严格的不做清单（Scope Discipline）

单人/极小团队必须靠“砍范围”换取质量与速度，以下事项明确**不做**：

| 不做项 | 明确边界与理由 |
|---|---|
| **不做重型云端代码沙箱、云端 IDE 与托管 Agent 运行时** | Linear Workbench、GitHub Agent HQ、Conductor、Multica 已重兵投入。Rossy **只协调 Agent，不托管算力与执行容器**；本机 Worktree 仅保留极薄的只读冲突感知与轻量本地唤起。 |
| **不托管、不转售模型 API / Token** | 坚持 BYOA，零算力成本、零密钥代管风险。 |
| **不做全自动多平台双向冲突合并引擎** | GitHub 先做链接 + 单向入站 + 手动显式回推；Linear / Jira / 飞书多维表格暂不接入，避免一个人陷进同步状态机泥潭。 |
| **不做企业级审批流、工时表、甘特图与自定义字段** | 那是 Jira 和飞书项目 Meego 的战场，引入即破坏 Rossy 的轻盈感。 |
| **不把核心主数据放在飞书多维表格或第三方表里** | 飞书与 GitHub 是触达和镜像，工作流主库永远在 Rossy 自己的 SQLite Server。 |
| **不做飞书应用市场重型上架与商业化多租户计费（当前阶段）** | 先拿真实自用留存和开源口碑说话，不被商业外围功能分散精力。 |
| **不以空泛的“AI 项目管理”对外宣传** | AI 是标配不是定位；对外只讲清楚“多人 × 个人 Agent 调度台 × 研发/非研发同图协作”。 |

---

## 6. 代码现状盘点与三阶段推进路线

### 6.1 已有工程底座（经代码核实）

| 模块 | 当前状态 | 真实边界说明 |
|---|---|---|
| 双轨实时 DAG 画布与暖纸 UI | ✅ 已落地 | `WorkflowGraph.tsx`、多父挂载、环路检测、就地点击指派、节点右键菜单、软删与回收站、macOS 触控板手势与 `⌘←/⌘→` 历史栈、`lint:ui` 门禁 |
| Thin Sync Server + BYOA 治理 | ✅ 已落地 | SQLite + SSE + stdio/Streamable HTTP MCP + 签名 Webhook；静默分诊统一澄清卡、`owner_private` 403 严格隔离、Scope/项目隔离、吊销与 MCP 审计、59 项自动化测试通过 |
| 客观状态推导与本机 Worktree 雷达 | ✅ 已落地 | `state-inference.ts` + `conflict.ts` + 本地执行唤起；当前冲突雷达基于路径比对，依赖 macOS 桌面端 |
| Web 伴随端 & Docker 自托管 | ✅ 已落地 | Sync Server 直接托管前端产物（跨平台浏览器可访问）；已有 Dockerfile 与一键启动脚本 |
| 飞书交互卡片桥 | ❌ 待建设 | 当前仅支持识别飞书文档交付物链接，尚无机器人卡片与事件回调 |
| GitHub `externalRef` 同步闭环 | ❌ 待建设 | 当前 `externalRef` 仅在类型层定义，GitHub 侧仅有基础 PR 读取/Webhook |

### 6.2 下一阶段推进路线（克制、可单人落地）

#### Phase A：飞书轻桥 + `ChannelAdapter` + Web 非研发体验打磨（约 1 周）
1. 先核实飞书开放平台当月免费版调用额度并确定零轮询事件回调方案（含自定义群机器人 Webhook 降级模式）。
2. 在 `apps/server/src/channels/` 抽象极薄 `ChannelAdapter` 接口，并实现 `FeishuAdapter` 的 4 个高频动作（建单、草稿批复、澄清认领、冲突拉齐）。
3. 补齐设置中心飞书接入配置与成员映射，并专项检查 **Web 伴随端** 在非 macOS 浏览器里的登录、看板与交付物预览体验。

#### Phase B：GitHub 轻量同步闭环（约 3–5 天）
1. 将 `WorkNode.externalRef`（`provider: "github"`）接入真实同步逻辑：支持 GitHub Issue/PR **单向入站**（Webhook 自动同步节点状态、PR 检查结果与交付物）+ **一键导入 Issue**。
2. 增加节点上**手动显式回推**（一键推送创建 GitHub Issue / 向关联 PR 同步一条摘要评论）与画布外链状态徽标。

#### Phase C：连续自用实战 + 开源首发打磨（约 2–4 周）
1. **真实项目实战**：自己和身边小团队连续 3–4 周在真实项目上使用 Rossy + 飞书 + GitHub（必须包含非研发节点），记录并消灭日常卡点，同步亲手试用一次 Multica 以验证差异化感知。
2. **补齐轻量委派归因视图**：从现有事件自动聚合“谁把哪项任务委派给了哪个 Agent、产出了什么”。
3. **开源首发准备**：完善中英双语 `README.md` / `README.zh-CN.md`（含与 Multica / Linear 的诚实对比表）、1 条命令 `docker compose up` 自托管文档、隐私与演示数据清理，正式开源发布。

---

## 7. 四个承重假设的真实验证标准

用客观日常数据而非主观感觉判断方向是否成立（每 2 周复盘一次）：

| 承重假设 | 衡量指标 | 继续深耕的信号 | 必须复盘/调整的信号 |
|---|---|---|---|
| **1. 非研发成员会持续主动使用** | 非研发成员经飞书卡片 / Web 伴随端的每周活跃比例与参与节点占比 | 第 4 周非研发成员周活 ≥ 30%，且非研发节点流转顺畅 | 非研发参与 ≈ 0（说明非研发价值未立住，必须先修非研发闭环，绝不硬撑） |
| **2. DAG 不会演变成维护负担** | 每周新增/维护的依赖边中，系统推断或轻量一键关联的占比 | 多数依赖轻量建立、团队每周主动打开画布看全局瓶颈 | 大家只看飞书消息、连续 2 周懒得打开画布（说明画布入口重或维护成本高） |
| **3. 冲突雷达有真实干预价值** | 每周真阳性预警数，以及促使两人真正对齐/调整计划的比例 | 研发成员每两周至少有 1 次有效采纳 | 频繁误报或长期零触发（降级为后台静音提示，不再占用主交互权重） |
| **4. 开源用户能 10 分钟跑通并听懂定位** | 外部开发者 Docker 自托管 + 接入 1 个 Agent 的跑通率与社区提问焦点 | 反馈聚焦在“求加 Slack/Linear 适配器或新 Agent 模板” | 反馈集中在部署卡壳或“这和 Multica / Linear 有什么区别” |

---

## 8. 主要风险与务实应对

| 风险 | 概率 | 应对策略 |
|---|---|---|
| **非研发 Agent 生态碎片化、缺乏统一 MCP** | 高 | 不强求全自动：飞书卡片 + Web 伴随端让非研发同事 5 秒手动完成认领、贴文档与批草稿；高级用户再叠加 Webhook / OpenClaw / LangGraph |
| **飞书免费版租户额度耗尽导致卡片中断** | 中 | 全程事件回调零轮询 + 卡片就地合并更新；内置群 Webhook 极简降级模式；所有核心能力在 Web 伴随端随时可用 |
| **功能膨胀超出单人维护上限** | 高 | 严格执行第 5 节不做清单；新需求上线前必须过两道门：“自己团队这周真用得上吗？”“会让开源用户首次上手变复杂吗？” |
| **开源后的社区运营精力消耗** | 中 | 先用 1 个月团队自用把核心链路磨稳再公开推广；坚持清晰边界，对超出范围的适配器优先提供 `ChannelAdapter` 规范引导社区共建 |

---

## 9. 核查来源（2025–2026）

- **Linear**：[Agents in Linear](https://linear.app/docs/agents-in-linear) · [Assign and delegate issues](https://linear.app/docs/assigning-issues) · [Coding sessions](https://linear.app/now/coding-sessions-for-linear-agent) · [Coding sessions 计费说明](https://www.sinatra.dev/blog/linear-coding-sessions-explained) · [Linear Workbench 解读](https://opentools.ai/news/linear-ai-workbench-review-agent-pricing-beta-guide) · [Linear C 轮 8200 万美元（Yahoo Finance）](https://finance.yahoo.com/news/atlassian-rival-linear-raises-82m-181122244.html)
- **GitHub**：[Introducing Agent HQ](https://blog.github.com/news-insights/company-news/welcome-home-agents/) · [VentureBeat: GitHub Agent HQ](https://venturebeat.com/ai/githubs-agent-hq-aims-to-solve-enterprises-biggest-ai-coding-problem-too)
- **Multica**：[Multica 融资与协议变化（Sulat）](https://news.sulat.com/2026/11/23/multica-agent-platform/) · [Multica Guide](https://agentpedia.codes/blog/multica-guide)
- **Conductor / Vibe Kanban / Height**：[Conductor 多人工作区与并入 Meta（innfactory）](https://innfactory.ai/en/ai-harness/conductor/) · [Vibe Kanban 与 Conductor 现状（Nimbalyst）](https://nimbalyst.com/blog/best-agent-management-tools-2026/) · [Height 关停复盘（Shortcut Blog）](https://www.shortcut.com/blog/alternatives-to-height-app/)
- **飞书 & Jira & Slack**：[飞书自建应用 API 调用量上限说明](https://open.feishu.cn/document/platform-notices/platform-updates-/custom-app-api-call-limit?lang=zh-CN) · [飞书 2024 API 规则公告](https://www.feishu.cn/new-announcement/pricing-adjustment2024) · [飞书整合进豆包与火山引擎（虎嗅）](https://www.huxiu.com/article/4879565.html) · [多维表格打通企微与钉钉（每日经济新闻）](https://www.nbd.com.cn/articles/2025-07-10/3939922.html) · [Jira Rovo 按量计费（Softwr）](https://www.softwr.com/news/atlassian-usage-based-pricing-december-2026) · [Slack Agentic Platform](https://slack.com/features/agentic-platform)
