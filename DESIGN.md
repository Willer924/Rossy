# Rossy · DESIGN.md（Atelier Instrument · 工坊调度台）

> 本文件是 Rossy 前端的设计契约。改任何界面之前先读这一页。所有 token 定义在 `apps/desktop/src/index.css` 的 `@theme static` 里，TS 里需要用颜色时从 `apps/desktop/src/tokens.ts` 取。`npm run lint:ui` 会校验本文 §6 的硬性规则与 `@theme` 白名单。

---

## 1. 定位与视觉哲学

Rossy 是**以人为核心的多人 × 多异构个人 Agent（BYOA）协作调度台**。界面回答四个问题：

1. 谁（人 × 其个人 Agent）在负责哪件事；
2. 哪份交接文档或草稿正在等你批准放行（人类主权边界）；
3. 哪两条分支或文件租约撞车了；
4. 多 Agent 协商（R1→R3）与交付验收推进到了哪一步。

视觉语言遵循 **Atelier Instrument（工坊调度台）**：
- **92% 无彩色克制底材**（日间 Mineral Linen 矿物暖纸 / 夜间 Carbon Obsidian 纯碳黑曜石，零蓝灰暗底、零奶白圆角卡片堆叠），靠 `1px` 结构细线、阶梯明度平面与字阶构建秩序；
- **8% 严格四态信号色**：每一处彩色必须回答“它代表什么状态”，说不出来就改为中性色；
- **品牌呼应**：登录与首屏使用校准后的水彩/彩带 `Rossy` 手写字标（`public/rossy-wordmark-watercolor.png` / `public/rossy-wordmark-dark.png`），紧凑侧栏使用几何彩韵 `RossyMonogramIcon`。

---

## 2. 颜色系统（双极等权 + 四态语义分离）

### 2.1 纸与墨（Mineral Linen Light / Carbon Obsidian Dark）

| Token | Light（Mineral Linen） | Dark（Carbon Obsidian） | Tailwind | 用途 |
|---|---|---|---|---|
| `--color-paper` | `#f1efe9` | `#0e0e0d` | `bg-paper` | 画布、主底色 |
| `--color-surface` | `#fcfbf9` | `#171615` | `bg-surface` | 节点板、面板、抽屉、输入框 |
| `--color-sunken` | `#e6e2d9` | `#0a0a09` | `bg-sunken` | 侧栏、下沉槽、代码条 |
| `--color-elevated` | `#ffffff` | `#1f1e1c` | `bg-elevated` | 浮层、弹窗、聚焦阅读纸面 |
| `--color-hover` | `#dfdad0` | `#242320` | `bg-hover` | 悬停反馈 |
| `--color-rule` | `#d6d1c6` | `rgba(242,239,233,0.10)` | `border-rule` | 结构细线与分隔线 |
| `--color-rule-strong` | `#bdb7aa` | `rgba(242,239,233,0.18)` | `border-rule-strong` | 强调描边、无负责人虚线框 |
| `--color-ink` | `#151412` | `#efece6` | `text-ink` / `bg-ink` | 正文；主按钮底色；选中外框 |
| `--color-ink-2` | `#5d5850` | `#9a948a` | `text-ink-2` | 次要说明文字 |
| `--color-ink-3` | `#8c867c` | `#6c675f` | `text-ink-3` | 时间戳、占位符、辅助信息 |

### 2.2 严格四态信号色（严禁 `accent === collide` 混用）

| 信号角色 | Token | Light | Dark | 唯一含义 |
|---|---|---|---|---|
| **人类把关 / 焦针** | `--color-accent` / `-soft` | `#d05a32` / `#faeae3` | `#e59555` / `rgba(229,149,85,0.14)` | 人类授权闸门（Consent Airlock）、待你批准直读、当前焦点指针 |
| **危险冲突 / 阻断** | `--color-collide` / `-soft` | `#dc2626` / `#fee8e8` | `#f43f5e` / `rgba(244,63,94,0.15)` | Worktree / FileLease 文件撞车、CI 失败、不可逆危险操作 |
| **客观核验 / 已读** | `--color-done` / `-soft` | `#1f7a52` / `#e6f4ed` | `#38b27d` / `rgba(56,178,125,0.14)` | Hook 已读回执、CI 通过、验收通过、Agent 在线脉搏 |
| **AI 暂定提案** | `--color-ghost` / `-soft` | `#2563eb` / `#eaf1fe` | `#60a5fa` / `rgba(96,165,250,0.15)` | `GraphChangeSet` 虚线草图节点与未落图连线 |
| **等待 / 协商中** | `--color-wait` / `-soft` | `#b85d19` / `#faefe3` | `#e59555` / `rgba(229,149,85,0.14)` | 待回答澄清、协商推进中、超时提醒 |

### 2.3 人 × Agent 结对（`DyadBadge`）与小组

- **人**：实心身份色圆点 + 单字缩写（6 档低眩光身份色 `--color-id-*`，按 `memberId` 顺序或 FNV-1a 哈希分配）。
- **个人 Agent**：不再退化为 20px 虚线单字母，优先使用 `DyadBadge`（`[人头像圆]─[<AgentBrandIcon />]`）展示真实个人 AI 品牌图标（Antigravity、Codex、Claude Code、WorkBuddy、Cursor、OpenClaw、LangGraph）并在活跃时带 `bg-done` 脉搏点。
- **小组**：`8px` 方形低饱和色块（`--color-group-*`）+ 组名，绝不做卡片左侧色条。
- **私密暗房（`owner_private`）**：使用 `.darkroom-tray`（浅色模式下反相纯碳黑板，深色模式下凹陷斜纹暗槽），一眼区分“仅本人可见的发布前拦截草稿”与公开协作画布。

---

## 3. 字体与字号阶梯

- **无衬线主字体**：`"Host Grotesk", "Avenir Next", "Helvetica Neue", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", -apple-system, sans-serif`（等宽感拉丁几何无衬线，悬停加粗零抖动；中文使用清晰系统无衬线，绝不在工具界面使用宋体标题）。
- **协议等宽字体**：`"Fragment Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace`，强制开启 `tabular-nums`，仅用于分支名、PR 号、文件路径、commit、协商轮次（`R2/3`）、快捷键帽与百分比。
- **5 级字号阶梯（`@theme static`）**：

| 级别 | Tailwind | 字号 / 行高 | 用途 |
|---|---|---|---|
| caption | `text-caption` | 12 / 16 | 时间、元信息、标签（最小中文可读字号） |
| body | `text-body` | 14 / 20 | 正文、节点标题、按钮、输入框 |
| section | `text-section` | 16 / 24 | 分区标题、问题正文、卡片主标题 |
| title | `text-title` | 20 / 28 | 项目名、视图标题、抽屉主标题 |
| display | `text-display` | 24 / 32 | 专注阅读页大标题、核心指标与登录主标 |

---

## 4. 几何、材质与层级

- **4px 基准精密圆角（4 档，对齐 Fluent 2 + Atlassian `workspace` 体系）**：`rounded-tag` 4px（徽章/微标签）、`rounded-btn` 4px（按钮/输入框）、`rounded-card` 8px（节点板/面板卡片）、`rounded-modal` 12px（弹窗/大浮层）。
- **间距刻度与控件高度（严格 4px / 8px 网格）**：
  - 间距仅使用 `0, 2, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64px`；遵守“组内间距 ≤ 容器内边距 < 同级卡片间距 < 大区块间距”。
  - 顶栏统一 `48px`（`h-12`）；标准控件高度收敛为 5 档：`24px`（微标签/行内操作）、`32px`（紧凑按钮）、`36px`（桌面标准控件）、`40px`（表单输入框）、`44px`（主 CTA 与移动端最小触控目标）。
- **响应式断点**：`<600px` 移动端单栏/抽屉（禁意外水平溢出、触控热区 ≥44px）；`600–839px` 中屏窄栏；`840–1199px` 双栏；`≥1200px` 标准三栏工作台。
- **细线优先，拒绝卡片套卡片**：停靠式侧栏、检查器与设置页分区之间使用 `1px` `border-rule` 横线与留白分层；静态面板不堆叠重阴影，阴影仅留给浮起元素（`shadow-paper` / `shadow-pop` / `shadow-modal` / `shadow-drag`）。
- **内置工具类（`apps/desktop/src/index.css`）**：
  - `.atelier-grid-bg`：低对比建筑结构细线网格（替代厚重圆点）；
  - `.surface-plate`：表层板（深色模式下自带顶部 `1px` 极细高光线）；
  - `.darkroom-tray` / `.darkroom-tray-header`：`owner_private` 仅本人可见拦截托盘；
  - `.hardware-keycap`：内嵌物理快捷键帽（`[↵]`、`⌘K`）；
  - `.rossy-wordmark-watercolor` / `.rossy-wordmark-dark`：校准后的 Rossy 品牌字标无痕融合样式。

---

## 5. 组件与交互规范

- **节点板（`WorkflowGraph.tsx`）**：清晰区分研发轨（工程板、等宽分支/PR/CI 底条）、非研发轨（文档交付物与验收进度底条）与 AI 虚线提案（`border-ghost` + `bg-ghost-soft`）。
- **人类把关（Consent Airlock）**：使用明确动词按钮与快捷键提示（如 `同意并推给 Codex`），拒绝含糊的“确定/提交”。
- **表单与分段开关**：激活项采用 `bg-surface text-ink ring-1 ring-rule`（零高度抖动），不使用未定义的 `shadow-xs` 或 `rounded-input`。

---

## 6. 铁律（由 `npm run lint:ui` 自动门禁）

1. **禁止 `Sparkles` 图标**（AI 味模板陈词滥调）；使用 `Compass`、`Layers`、`Cpu`、`GitBranch`、`ShieldCheck` 或真实 `AgentBrandIcon`。
2. **所有 Tailwind 颜色/圆角/阴影语义类必须在 `apps/desktop/src/index.css` 的 `@theme` 中声明**；严禁 `bg-ok`、`text-warn`、`border-danger`、`rounded-input`、`rounded-panel`、`shadow-xs` 等死类名。
3. **禁止在 `className` 里硬编码十六进制色值**（`bg-[#…]`）。
4. **禁止小于 12px 的任意字号**（`text-[9px]` / `text-[10px]` / `text-[11px]`）。
5. **严禁在任何卡片、框、按钮、标签页或列表项的任意边缘（上、下、左、右）加装饰性色条或胶囊**（禁止 `border-[tlrb]-[…]`、`border-[tlrb]-2/4/8`、`top-0/bottom-0` 配 `h-0.5/h-1`、`left-0/right-0` 配 `w-0.5/w-1` 以及 `before:/after:` 同类边缘条；选中态或类型区分一律使用柔和底色填充、字重或完整四周细线边框表达）。
6. **禁止在中文界面使用 `uppercase` 英文装饰眉标**。
7. **禁止在中文界面使用 `「」` 和 `【】` 装饰前缀**，保持平实、清晰的动词文案。
