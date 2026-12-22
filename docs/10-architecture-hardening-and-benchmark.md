# Rossy 架构治理、安全加固与性能压测基准报告

> 对应命令：`npm run bench`（[scripts/benchmark-rossy.mjs](../scripts/benchmark-rossy.mjs)）、`npm run typecheck`、`npm test`
> 测试环境：macOS · Node.js `v26.13.1` · SQLite WAL (`node:sqlite`) · 独立隔离临时库

---

## 一、本次工程治理变更清单

### 1. 服务端领域模块化拆分（消除 11,018 行上帝类）
将原单文件 `apps/server/src/service.ts`（11,018 行）重构为 **薄组合根（Composition Root）+ 10 个高内聚领域服务**（[apps/server/src/services/](../apps/server/src/services/)），保持 `RossyService` 公共契约 100% 向后兼容：

| 模块文件 | 职责边界 | 行数 |
| :--- | :--- | :---: |
| `apps/server/src/service.ts` | 组合根与公共门面（装配 10 个领域服务与生命周期钩子） | ~1,330 |
| `apps/server/src/services/access.service.ts` | 跨租户可见性、项目/节点/请求鉴权守卫、SSE 票据与 Webhook 过滤 | ~390 |
| `apps/server/src/services/snapshot.service.ts` | O(N+M) 快照推导、O(1) ETag/缓存、增量 `/changes` 变更流与多维检索 | ~555 |
| `apps/server/src/services/project-node.service.ts` | 项目/节点/共享子项、成员/Agent 生命周期、执行记录与协作小组 | ~1,640 |
| `apps/server/src/services/handoff.service.ts` | 产物版本管理、上游交接摘要、本人同意优先分发队列与新手模拟演练 | ~1,530 |
| `apps/server/src/services/collaboration.service.ts` | 评论/请求、持久化分诊调度与重启恢复、统一澄清、双轨自主闸门与 Worktree | ~1,070 |
| `apps/server/src/services/github.service.ts` | 本机 `gh` PR 同步与 GitHub App 签名 Webhook 接入 | ~450 |
| `apps/server/src/services/mcp.service.ts` | 17 个标准 MCP Tools、Resources、Prompts、JSON-RPC 与审计日志 | ~1,105 |
| `apps/server/src/services/auth-workspace.service.ts` | 账号会话（60s 节流续期）、OTP、PoW、GitHub OAuth、邀请与管理漏斗指标 | ~1,880 |
| `apps/server/src/services/graph-changeset.service.ts` | `GraphChangeSet` 提案/审批/撤回、Scheme B 自动建图与边溯源指标 | ~2,440 |
| `apps/server/src/services/chatbot.service.ts` | 飞书 / 钉钉 / 企业微信 / Slack 群机器人推送与周报分发 | ~320 |

### 2. 全仓严格 TypeScript 类型门禁 + 修复 6 处隐藏线上 Bug
- 补齐 `@types/node` 与 `packages/protocol/tsconfig.json`、`packages/mcp-server/tsconfig.json`、`apps/server/tsconfig.json`，新增根脚本 `npm run typecheck` 并接入 [.github/workflows/publish-ghcr.yml](../.github/workflows/publish-ghcr.yml) 与 [.github/workflows/release-desktop.yml](../.github/workflows/release-desktop.yml)。
- 启用严格 `tsc --noEmit`（`strict` + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`）后，直接暴露并修复了 **6 处原本仅在运行时冷分支崩溃/越权的真实 Bug**：
  1. `addNodeArtifact` 调用 `store.listMembers(wsId)`（忽略参数导致跨工作空间成员校验放宽）→ 修复为 `listMembersForWorkspace(wsId)`；
  2. `approveRequestForAgent` 与 `getPendingAgentDispatchesForMcp` 调用不存在的 `store.getThreadItemByRequestId` → 补齐索引查询实现；
  3. `getPendingAgentDispatchesForMcp` 与 `consumeAgentDispatchesForMcp` 读取 `verdict.message / verdict.statusCode`（实际字段为 `verdict.reason / verdict.httpStatus`）；
  4. `unlinkSharedSubNode` 残留未定义变量 `status / nodeId / memberId`（调用必抛 `ReferenceError`）；
  5. `simulateTeammateHandoff` 传入非法 `source: "mcp_agent"` → 修正为 `"agent_proposal"`；
  6. `wave0-wave2.test.ts` 传入无效配置键 `defaultTriageWindowMs` → 修正为 `triageWindowMs`。

### 3. 数据库索引、安全纵深与持久化恢复
- **SQLite 25 项高频二级索引**：覆盖 `work_nodes(project_id, deleted_at)`、`thread_items(node_id, created_at)`、`thread_items(request_id)`（消除原全表扫描 + 逐行 JSON 解析）、`agents(token_hash)`、`private_drafts(owner_member_id, status)`、`triage_schedules(due_at)` 等核心路径。
- **Agent Token 落库零明文 + 无停机平滑迁移**：新增 `agents.token_hash` 唯一索引，`migrate()` 自动将历史库中的明文 `agents.token` 计算 SHA-256 哈希写入 `token_hash` 并清空明文列；旧 Agent 无需重新配置即可继续鉴权，新签发/轮换仅在响应中一次性返回明文。
- **生产默认安全收紧**：
  - `strict` 模式下未显式设置 `ROSSY_CORS_ORIGINS` 时不再返回 `*`，默认仅放行同源、`ROSSY_PUBLIC_URL`/`ROSSY_DOMAIN` 及 Tauri Desktop Origin（同步更新 `docker-compose.yml`、`docker-compose.standalone.yml`、`.env.example`）；
  - `strict` 模式下禁用 `GET /api/v1/events?token=<明文>` 回退，强制使用一次性短命 `POST /api/v1/events/ticket` 或 `Authorization` Header。
- **持久化分诊调度恢复**：新增 `triage_schedules` 表持久化静默分诊截止时间；服务端重启时 `recoverPendingTriages()` 自动扫描并恢复未到期/已逾期分诊任务，彻底消除重启导致 Request 永久停滞在 `triaging` 的隐患。

### 4. 增量同步、算法去平方与前端代码分割
- **消除 `getProjectSnapshot` 内部三处 $O(N^2 \log N + N \cdot M)$ 瓶颈**：状态推导循环前按 `nodeId` 一次预建 `Map` 索引，并将节点 ID→标题正则替换表提到循环外预计算，将快照构造降为 $O(N + M)$；同步将 `touchUserSession` 节流至 60s 一次，避免读请求争抢 SQLite 写锁。
- **O(1) 快照 `ETag` / `304 Not Modified` + 增量接口 `GET /api/v1/projects/:id/changes?sinceRevision=`**：后端零节点扫描即可返回 `304` 与预序列化/Gzip 快照；前端 [apps/desktop/src/api.ts](../apps/desktop/src/api.ts) 自动携带 `If-None-Match` 并在退出/切号时清理缓存。
- **静态资源内存缓存 + 预压缩 Gzip + `ETag`/`304`**：消除每次请求同步 `readFileSync` 读盘与未捕获畸形 URI 解码异常。
- **前端 Vite 拆包与 `React.lazy` 按需加载**：[apps/desktop/vite.config.ts](../apps/desktop/vite.config.ts) 拆分 `vendor-react / vendor-xyflow / vendor-icons / vendor-tauri`，[apps/desktop/src/App.tsx](../apps/desktop/src/App.tsx) 将 12 个重型视图与弹窗改为懒加载 + 按需挂载。

---

## 二、可复现性能与可靠性对比（优化前 vs 优化后）

压测数据集（由 `node scripts/benchmark-rossy.mjs` 自动构造）：
- **5 个多租户 Workspace、10 个项目、992 个总节点**（目标压测项目含 **200 个带依赖 DAG 节点 + 1,200 条公开讨论/请求/回复记录**，其余 9 个干扰项目含 792 个节点 + 2,376 条记录）、25 位成员、20 个 Agent。

| 压测项 | 优化前（Baseline） | 优化后（After） | 变化幅度 |
| :--- | :--- | :--- | :--- |
| **MCP 鉴权 + 收件箱读取**<br>（`rossy_get_my_inbox` · 200 reqs · 并发 10） | P50 **93.35 ms** · P95 **153.66 ms**<br>P99 **252.49 ms** · **93.4 req/s** | P50 **32.82 ms** · P95 **53.20 ms**<br>P99 **96.92 ms** · **267.1 req/s** | **P50 -64.8%**<br>**P99 -61.6% · 吞吐 2.86×** |
| **200 节点全量快照冷读**<br>（`GET /snapshot` · 40 reqs · 并发 4） | P50 **46.36 ms** · P95 **68.25 ms**<br>P99 **70.51 ms** · **85.6 req/s** | P50 **6.99 ms** · P95 **13.08 ms**<br>P99 **16.16 ms** · **518.1 req/s** | **P50 -84.9% (6.6×)**<br>**P99 -77.1% · 吞吐 6.05×** |
| **快照条件重验证（无变更轮询/SSE 重刷）**<br>（`If-None-Match` · 100 reqs · 并发 10） | P50 **111.92 ms** · P99 **210.84 ms**<br>**83.4 req/s** · 0× `304` · **67.98 MB** | P50 **1.14 ms** · P99 **3.79 ms**<br>**7,100.2 req/s** · **100/100 `304`** · **0 B** | **P50 -99.0% (98×)**<br>**吞吐 85.1× · 流量 -100%** |
| **50 并发 SSE + 100 并发 REST/MCP 写入**<br>（50 REST 评论 + 50 MCP 进度） | P50 **18.67 ms** · P95 **42.30 ms**<br>**431.8 req/s** · 0 错误 · 5000 SSE | P50 **19.45 ms** · P95 **35.58 ms**<br>**436.9 req/s** · 0 错误 · 5000 SSE | **P95 -15.9%**<br>**5000/5000 零丢消息零锁冲突** |
| **前端首屏入口 JS 体积**<br>（`apps/desktop/dist`） | **1,139.4 KB**（gzip 329.0 KB）<br>2 chunks（触发 Vite >500 KB 警告） | **146.9 KB**（gzip 47.3 KB）<br>24 chunks（0 警告） | **入口体积 -87.1%**<br>（gzip -85.6%） |
| **Web 伴侣端静态资源托管**<br>（200 reqs · 并发 20 · 含 100 条件请求） | P50 **13.46 ms** · P99 **79.87 ms**<br>0 gzip · 0× `304` · **227.89 MB** | P50 **3.44 ms** · P99 **14.83 ms**<br>**100 gzip + 100× `304`** · **14.69 MB**\* | **P50 -74.4% · P99 -81.4%**<br>**实际线上带宽约 -97.9%** |
| **压测进程峰值 RSS 内存** | **527.4 MB** | **361.8 MB** | **-31.4%（-165.6 MB）** |
| **服务重启后未决分诊自动恢复** | `false`（重启丢失定时任务） | `true`（SQLite 持久化恢复） | **可靠性缺陷已闭环** |

> \* 注：Node `fetch().arrayBuffer()` 会自动透明解压 `Content-Encoding: gzip`，因此脚本统计的 `14.69 MB` 为解压后 100 次 200 响应原始字节之和；实际在线传输字节约为 `47.25 KB × 100 ≈ 4.73 MB`（相比基线 `227.89 MB` 节省约 **97.9%**）。

---

## 三、全量质量门禁验收记录

- `npm run typecheck`：4 个包（`protocol` / `mcp-server` / `server` / `desktop`）全部 **0 错误**；
- `npm run lint:ui`：**通过**；
- `npm test`：**114 / 114 通过**（含新增 [apps/server/test/hardcore-upgrade.test.ts](../apps/server/test/hardcore-upgrade.test.ts) 4 项安全/持久化/同步/索引专项集成测试）；
- `npm run mcp:build` & `npm run desktop:build`：**通过**（0 警告）；
- `cargo test --lib`（Rust Tauri 端）：**6 / 6 通过**。

### 复现命令

```bash
npm run desktop:build
npm run bench -- --label verify
npm run typecheck && npm run lint:ui && npm test
```
