# Rossy 代码审查报告（2026-12-16）

范围：`apps/server/src`、`packages/protocol/src`、`packages/mcp-server/src`、`apps/desktop/src`、Tauri 配置。只读审查，未修改任何代码。

现有测试 21/21 通过，前端 `tsc --noEmit` 无错误。下面的问题都没有被现有测试覆盖。比如 `Scoped token access control enforces revocation` 只测了 MCP 路由，REST 路由上吊销的 token 仍然有效（见 S3）。

标注说明：**[实测]** 表示已在内存实例上用脚本复现；**[已复核]** 表示审查后我又回到源码逐行确认过。其余条目来自代码阅读，置信度见各条。

---

## 一、建议最先修的 6 件事

| # | 问题 | 位置 | 为什么先修 |
|---|---|---|---|
| S1 | 普通成员通过 `POST /members` 可以把自己提权为管理员 | `http.ts:1162` | 权限体系整体失效 |
| S2 | 带上已有 id 调 `POST /agents` 可以接管他人 Agent 并拿到 token | `http.ts:1177`、`service.ts:888` | 身份冒用 |
| S3 | 已吊销的 Agent token 在 REST 路由上照常可用 | `http.ts:169` | 吊销形同虚设 |
| S4 | SSE 订阅不带 projectId 时能收到所有私有项目的事件 | `http.ts:438`、`realtime.ts:77` | 私有数据外泄 |
| F1 | 前端无参刷新总是跳回第一个项目 | `App.tsx:145` | 多项目用户每次操作都会撞到 |
| F2 | 快照请求没有防乱序，旧响应会覆盖新项目甚至新账号 | `App.tsx:137-174` | 数据串号 |

---

## 二、服务端（Server / Protocol / MCP）

### 高

**S1. 普通成员可自提为管理员** [实测][已复核]
- 位置：`http.ts:1162-1175`。strict 模式下只校验 `body.id === auth.memberId`，然后把整个 body 交给 `upsertMember`，`workspaceRole` 也会一并写入。
- 修复：非管理员只能修改白名单字段（displayName / manifest / defaultAutonomy），`workspaceRole` 一律忽略。改角色只走 `updateMemberWorkspaceRole`。

**S2. 可接管他人 Agent 并获得原 token** [实测]
- 位置：`http.ts:1177-1206`、`service.ts:888-910`。`assertCanManageAgent(actor, ownerMemberId)` 里的 owner 就是调用者本人，所以检查总能通过。`registerAgent` 遇到已有 id 时，会改 owner、保留原 token，并把 token 返回给调用者。
- 修复：`existing` 存在时，校验 `assertCanManageAgent(auth.memberId, existing.ownerMemberId)`，禁止修改 owner，响应中不返回已有 token。

**S3. 吊销后的 Agent token 仍可访问 REST，scope 也不生效** [实测][已复核]
- 位置：`http.ts:169-176`。`resolveAuth` 通过 `getAgentByToken` 找到 Agent 后直接放行，没有检查 `revokedAt` 和 scope。
- 修复：`agent.revokedAt` 存在时返回 401。agent_token 访问非 MCP 路由时，按路由映射到所需 scope 后再校验，或者直接拒绝。

**S4. SSE 广播跨项目泄露** [实测]
- 位置：`http.ts:438-461`、`realtime.ts:77`。订阅时不校验 `canViewProject`。过滤条件是 `message.projectId && client.projectId && …`，客户端不带 projectId 时条件为假，于是收到全部事件，包括 request body 和 elicitation question。MCP SSE 客户端从不设置 projectId。
- 修复：订阅时校验可见性。broadcast 改为对每个 client 调用可见性判断。敏感事件只推 id，由客户端带鉴权去拉详情。

**S5. 出站 Webhook 发给所有 Agent（含已吊销、无项目权限的），并且存在 SSRF**
- 位置：`service.ts:1126`、`1254`，`webhooks.ts:19`。只过滤了“是否配置了 webhookUrl”，URL 本身不做校验，`test-webhook` 可以对内网地址发 POST。
- 修复：先过滤掉 revoked 的、不在 allowedProjectIds 里的、owner 不可见的 Agent。URL 只允许 https，并拒绝私有网段。

**S6. 大量 REST 路由没有项目级鉴权** [实测：PATCH 节点]
- 位置：`http.ts` 里的 createNode(779)、updateNode(825)、position(928)、override-status(942)、comments(958)、requests(975)、assign(872)、link/unlink(887/901)、check-duplicate(680)、auto-layout(694)、groups(703-712)、recommendations(914)、finalize-triage(1033)、simulate-triage(1042)、elicitation resolve(1054)、worktrees(1137)、audit/mcp(1280)。
- 不在项目里的成员也能改私有节点的标题；`check-duplicate` 会返回私有项目的节点标题。
- 修复：抽出 `assertCanAccessProject / assertCanAccessNode`，在这些路由入口统一调用。audit 接口只允许管理员访问。

**S7. GitHub Webhook 没配 secret 时完全不鉴权** [实测]
- 位置：`http.ts:577-600`、`service.ts:1891`。可以伪造 PR merged 事件，把节点标记为完成（L3 节点会自动发布）。
- 修复：strict 模式下如果没有配置 `ROSSY_GITHUB_WEBHOOK_SECRET`，直接返回 503 或 401。

**S8. MCP 项目白名单可被绕过**
- 位置：`service.ts:2127-2158`（resolveTargetContext），以及 2461、2499、2618、2767。权限检查用的是从 nodeId 推导出的项目，工具实际执行时却用 `args.projectId`。如果没传 projectId，会默认取 `listProjects()[0]`。
- 修复：工具执行只使用校验过的 `ctx.projectId`，与 args 不一致时报错。

### 中

**S9. `rossy_get_my_inbox` 绕过 `owner_private` scope**（`service.ts:2636`）。返回 `pendingOwnerDrafts` 时，应与 `rossy://me/inbox` 资源一样按 scope 过滤。

**S10. 运算符优先级错误** [实测][已复核]（`service.ts:2059-2063`）。`a ?? b ? c : d` 实际解析为 `(a ?? b) ? c : d`，所以即使从评论里解析出了节点，也总被替换成第一个项目的第一个节点。没有项目时会抛 TypeError。
```ts
const firstProject = this.store.listProjects()[0];
const node =
  this.resolveNodeForGitHubEvent(undefined, `${issue.body ?? ""} ${body}`) ??
  (firstProject ? this.store.listNodes(firstProject.id)[0] : undefined);
```

**S11. 置信度或版本号为 NaN 时，所有审批闸门都被绕过** [实测]（`http.ts:1099,1104`、`service.ts:2690,2695`、`autonomy.ts:87,166,184`）。`NaN < 0.9` 的结果为 false。入口处应校验 `Number.isFinite`，不通过返回 400。

**S12. 带 targets 的 `createRequest` 会把刚递增的 threadVersion 写回旧值** [实测]（`service.ts:1094/1099`）。先 bump，再用旧的 node 对象 upsert，导致过期上下文保护失效。修复：upsert 前重新 `getNode`，或者只用 UPDATE 改 owners 字段。

**S13. 分诊定时器从不清理** [实测]（`service.ts:1102-1111, 1191-1265`）。人工裁决之后，定时器到期仍会重新分诊、改派负责人、把已解决的澄清卡重新打开。`finalizeTriage` 开头应先清除定时器，并检查状态是否还是 `triaging`。

**S14. 草稿审批和澄清卡解决没有状态检查** [实测]（`service.ts:1547-1609, 1267-1343`）。已 dismiss 的草稿再 approve 仍会发布；重复 approve 会抛 UNIQUE 异常并留下不一致状态；重复 resolve 会重复生成子请求。应要求 `status === "pending_owner"/"open"`，否则返回 409。

**S15. agentId 取自请求体，可以冒充他人的 Agent**（`http.ts:1020/1084/1141/562`）。投票、agent-action、worktree 上报都存在这个问题。存在 `auth.agentId` 时应强制使用它，否则校验 Agent 归属。

**S16. 注册、加入、初始化流程没有事务** [实测]（`service.ts:3235-3244, 3129-3155`）。密码校验失败时，member 和 workspace 已经写入，留下孤儿数据。bootstrap 失败后重试会生成第二个 workspace，而后续代码到处用 `listWorkspaces()[0]`。修复：先完成所有校验和哈希，再用 BEGIN/COMMIT 包住多步写入。

**S17. MCP 路径下防循环 hop 计数无效**（`service.ts:2675-2726`）。chainDepth 永远是 1。应由服务端根据 `inReplyToRequestId` 推算，不信任客户端传值。

**S18. 请求体大小不设上限**（`http.ts:128-134`）。未鉴权的 login、join 路由就能把内存打爆。超过 1MB 时应 `req.destroy()` 并返回 413。

**S19. 限流可以伪造 X-Forwarded-For 绕过，限流 Map 还会无限增长**（`http.ts:250`、`auth.ts:52-73`）。

**S20. `upsertMember` 中的 COALESCE 不起作用** [已复核]（`store.ts:520`）。传参写成了 `workspaceRole ?? "member"`，管理员更新某人档案时只要没带 role，对方就会被降级，还能绕过“至少一名管理员”的检查。改为 `?? null` 即可。

**S21. 项目快照泄露全局数据**（`service.ts:167, 189-190`）。快照里带上了所有 Agent（含 webhookUrl）、全局 webhook 投递记录和全局审计日志。应按 projectId 过滤，并去掉 webhookUrl。

### 低

- **S22.** MCP SSE 直接用客户端提供的 `mcp-session-id` 作为 Map key，重连时旧连接 close 会把新连接一起删掉（`http.ts:494-512`）。
- **S23.** 查看者看不到的依赖节点会让节点被误判为 blocked，原因文案里还会泄露隐藏节点的 id（`service.ts:169-194`）。
- **S24.** 拖拽位置或 auto-layout 会刷新 `updatedAt`，导致“卡滞 >48h”筛选失效（`service.ts:786/810/828`）。
- **S25.** `rossy_check_file_conflicts` 总会报出与自己的冲突，因为预览用的 branch 是 `__check__`（`service.ts:2752`）。
- **S26.** demo 模式下，未鉴权请求会落到 `listMembers()[0]`，即管理员身份（`http.ts:210`）。另外 `"m_bob"` 这个种子 id 被硬编码进了业务逻辑（`http.ts:210`、`service.ts:1759, 2066`）。Docker 默认是 strict，本地默认只监听 127.0.0.1，所以风险低。建议 demo 模式启动时打印醒目警告，并移除 `"m_bob"`。

---

## 三、前端（apps/desktop）

前端调用的路径、方法和字段名与 `http.ts` 全部匹配，没有契约错配。代码中没有 `dangerouslySetInnerHTML`。

### 高

**F1. 无参刷新会跳回第一个项目** [已复核]（`App.tsx:145`，所有子组件的 `onRefresh` 都受影响）。在第二个项目里认领节点、发 Request、刷新，界面都会跳到第一个项目，WorkspaceAdminModal 也会因此改错项目。
```ts
const chosenId = targetProjectId || activeProjectIdRef.current || list.projects[0]?.id || "";
```

**F2. 快照加载没有序号或取消**（`App.tsx:137-174`）。每个 SSE 事件都会触发一次全量加载，晚到的旧响应会依次执行 `setSnapshot(旧)` 和 `setActiveProjectId(旧)`，遇到 401 还会移除旧 profile，把用户切到另一个账号。修复：用 `reqSeqRef` 递增序号，每次 await 之后比对；SSE 回调加 200–300ms 去抖。

**F3. 全景页“快捷发起 Request”读到的是旧的 `composerMode`**（`RightInspector.tsx:1020-1022`）。`setComposerMode("request")` 之后立刻调用提交函数，闭包里拿到的还是旧值，结果可能变成拆子项或评论，还会带上隐藏的 @成员。应改为显式传入 `modeOverride`。

### 中

- **F4.** RightInspector 切换节点时不重置表单，节点 A 的溯源事件和负责人会带到节点 B（`RightInspector.tsx:75-90`）。修复：`<RightInspector key={selectedNodeId ?? activeGroupId ?? "overview"} />`。
- **F5.** 所有非 401 错误都被当成“服务器离线”，SSE 随之关闭，不会自动恢复（`App.tsx:160-171`）。只有网络错误或 5xx 才应判为离线，并按指数退避重试。
- **F6.** 401 自动切换账号和登出时，状态重置不完整：`activeProjectId`、`filter`、`projects` 都残留（`App.tsx:162-168, 286-302`）。应抽出 `resetWorkspaceState()`，三条路径共用。
- **F7.** URL 中的 `?profile=` 优先级最高，切换账号后 UI 显示的账号与实际发请求的 token 不一致（`authStorage.ts:40-48`）。
- **F8.** Tier-1 的“启用”开关只写不读，关闭后仍会自动投票；异步 IIFE 没有 catch；服务器地址设置被 profile 覆盖（`App.tsx:206-235`、`AgentBridgeModal.tsx:133-141`）。
- **F9.** WorkflowGraph 重建节点时会用快照坐标覆盖拖拽中的位置。App 传下来的回调每次渲染都是新引用，导致全量重建；拖拽保存失败没有任何提示（`WorkflowGraph.tsx:999-1036, 1203`）。
- **F10.** WorktreeRadarView 的 `targetNodeId` 只在首次挂载时初始化，切换项目后扫描结果会报到旧项目的节点上。默认路径硬编码为 `/Users/willer/special/Rossy`（`WorktreeRadarView.tsx:26-31`）。
- **F11.** Agent 审计日志在快照刷新后被重置成未筛选的列表，下拉框却仍显示之前选的 Agent（`AgentBridgeModal.tsx:180-182`）。
- **F12.** Tauri 配置为 `csp: null`；`install_agent_bridge` 和 `start_local_sync_server` 两个命令没有经过 capability 限制；所有 token 明文存放在 localStorage；SSE token 放在 URL 里。目前没有发现 XSS 注入点，这些属于纵深防御缺失。
- **F13.** 多处异步操作没有 catch，出错时没有提示：handleCreateProject、handleStartLocalServer（打包版必然失败）、优先级/自主级别/可见性设置、OwnerPreFlightPanel dismiss、桌面通知等。

### 低

- **F14.** 小组输入框没有处理中文输入法组合态，选词时按回车会直接提交（`RightInspector.tsx:653`）。修复：判断 `e.nativeEvent.isComposing`。
- **F15.** `handleSelectGroup` 是切换语义，在节点上点同一个 #小组 标签反而会退出透镜（`App.tsx:264-271`）。
- **F16.** 先建节点再建 Request，两步不是原子操作，失败重试会产生重复节点。
- **F17.** 自己没有 Agent 时，会冒用 `snapshot.agents[0]`（别人的 Agent）上报 worktree。
- **F18.** 列表 key 可能重复（`RightInspector.tsx:1897, 1975`），需要加上 repoName。
- **F19.** AuthScreen 的探测请求存在竞态；粘贴邀请链接时会静默替换服务器地址，存在钓鱼风险。
- **F20.** SSE 重连后不补拉数据；冲突通知按 worktree 数量重复弹出，可能刷屏。

---

## 四、修复顺序建议

1. **权限补丁**：S1、S2、S3、S6、S20。这几条都集中在 `http.ts` 的鉴权层，可以一次 PR 改完，并为每条补一个 strict 模式的负例测试。
2. **数据隔离**：S4、S5、S8、S9、S21。统一走一个 `canViewProject/Node` 可见性函数。
3. **状态机**：S10–S14、S17。给请求、草稿、澄清卡加上状态前置检查和 409 响应。
4. **前端数据流**：F1、F2、F4、F5、F6。用 ref 记录当前项目，加请求序号，抽出 `resetWorkspaceState`，给 RightInspector 加 key。
5. 其余条目可以随 UI 改版顺带处理。
