# Rossy · DESIGN.md（暖纸编辑室 · Warm Editorial Studio）

> 本文件为 Rossy 全项目的权威 UI 设计契约（参考 `getdesign.md` `DESIGN.md` 规范）。所有参与开发的工程师与 AI Coding Agent（Codex / Antigravity / WorkBuddy / OpenClaw / LangGraph）在编写或修改任何前端界面前，必须严格遵循本文件中的色彩 Token、字体阶梯、表面层级与克制准则。

---

## 1. Visual Theme & Atmosphere（视觉基调与氛围）

- **定位**：**Warm Editorial Studio（暖纸编辑室）** — 融合 Claude / Anthropic 的温润人文纸感与 Craft 的精致桌面排版。
- **核心感受**：安静、温暖、可读性极高、长时间盯屏零视觉疲劳；让研发人员与非研发协作者（产品、运营、设计、调研）在同一张画布上都感到亲切、秩序井然。
- **核心设计哲学**：**克制即高级（Restraint as Craft）**。绝不使用廉价的深蓝暗黑底、紫青霓虹渐变或满屏高饱和彩色胶囊标签；信息层级依靠留白、字号对比、1px 极细暖灰描边与精准的单一点缀色建立。

---

## 2. Color Palette & Semantic Roles（色彩与语义规范）

### Surface & Neutral Hierarchy（表面与中性层级）
| Token | Hex | 用途 |
| :--- | :--- | :--- |
| `--bg-canvas` | `#FAF9F5` | 主工作画布（温润象牙纸白） |
| `--bg-chrome` | `#F6F4EE` | 顶部操作栏、右侧协作检查抽屉底色 |
| `--bg-sidebar` | `#F3F0E8` | 左侧固定导航栏（暖砂纸色） |
| `--bg-card` | `#FFFFFF` | 节点卡片、评论卡片、模态窗主体 |
| `--bg-subtle` | `#F2EFE7` | 等宽分支信息条、引用块、输入框次级底色 |
| `--bg-hover` | `#EAE5DA` | 列表项悬停反馈 |
| `--border` | `#E5DFD3` | 全局 1px 极细暖灰描边与分割线 |
| `--border-strong` | `#D1C9BA` | 强化分隔或次级按钮描边 |
| `--grid-dot` | `#DCD5C7` | Workflow 点阵画布背景圆点 |

### Typography Colors（墨色体系）
| Token | Hex | 用途 |
| :--- | :--- | :--- |
| `--text-primary` | `#1B1A18` | 主标题、正文、核心内容（深炭墨色，绝不用刺眼纯黑 `#000`） |
| `--text-secondary` | `#625E55` | 次级说明、推导依据、元数据文字 |
| `--text-muted` | `#938E82` | 时间戳、轨道小标、占位提示文字 |

### Brand & Semantic Accents（极度克制的点缀色）
| Token | Hex | Soft Tint | 语义角色 |
| :--- | :--- | :--- | :--- |
| `--accent` | `#C96442` | `#F9EAE3` | **全界面唯一主点缀色（焦陶土赤橙）**：主操作按钮、选中节点描边、个人待确认草稿左侧装饰条 |
| `--accent-hover` | `#B55535` | — | 主按钮悬停态 |
| `--ok` | `#2D6A4F` | `#E9F3EE` | **鼠尾草深绿**：已完成状态圆点、通过单测、已完成依赖连线 |
| `--warn` | `#A86411` | `#FBF1DF` | **暖琥珀赭石**：统一实时澄清卡、待上游状态、需人类确认提示 |
| `--danger` | `#B83B3B` | `#FCECEC` | **克制砖红**：已阻塞节点、跨人 Worktree 热点文件冲突预警 |

---

## 3. Typography Rules（字体与排版层级）

- **Display / 标题字体（`--font-display`）**：`"Newsreader", "Songti SC", "STSong", "Noto Serif SC", Georgia, serif`
  - 用于 App 品牌字标、项目标题、Workflow 节点标题、右侧抽屉标题与模态窗标题；字距收紧 `-0.015em`，呈现书卷编辑感。
- **UI 正文字体（`--font-sans`）**：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", "Hiragino Sans GB", sans-serif`
  - 正文 `12.5px–13px`，行高 `1.55–1.6`，保证长评论与 Request 轻松通读。
- **技术等宽字体（`--font-mono`）**：`"Geist Mono", "SF Mono", Menlo, monospace`
  - 严格用于轨道小标（`ENGINEERING · WORKTREE` / `GENERAL · L3 AUTO`）、Git 分支名、文件路径、百分比与置信度数字（开启 `font-variant-numeric: tabular-nums`）。

---

## 4. Layout & Elevation Principles（布局与空间层级）

- **三栏 macOS 编辑室架构**：
  1. 左侧固定导航栏（`224px`，`#F3F0E8`）：工作空间切换 + 在线协作者与异构 Agent 名单 + 当前成员身份与同步状态；
  2. 中央主舞台（弹性宽，`#FAF9F5` 点阵画布）：顶部 `52px` 极简顶栏 + 双轨 Workflow 画布（或 Worktree 冲突雷达）；
  3. 右侧协作抽屉（`404px`，`#F6F4EE`）：当前选中节点的自动推导依据、个人待确认草稿卡、统一澄清卡与公共评论流。
- **圆角与阴影**：
  - 卡片圆角 `12px–14px`，按钮/输入框圆角 `8px–9px`；
  - 依靠 **1px 暖灰描边 + 极轻微纸面阴影 `0 1px 2px rgba(27,26,24,0.04)`** 区分层次，禁止大范围模糊发光阴影。

---

## 5. Component Styling Rules（组件规范）

- **状态指示**：禁止大块高饱和彩色胶囊！统一采用 **`6px` 实心状态圆点 + 中性深灰文字**（如 `● 已完成`、`● 待本人确认`）。
- **重点卡片（私密预检 / 统一澄清）**：采用白底 + `1px` 暖灰边框 + **左侧 `3px` 语义色竖条**（私密预检用 `#C96442`，统一澄清用 `#A86411`），如夹在书页里的便签卡片。
- **按钮层级**：
  - 主按钮（Primary）：焦陶土 `#C96442` 底 + 白字；
  - 次按钮（Secondary）：纯白 `#FFFFFF` 底 + `1px solid #DDD6C8` 描边 + 深炭字；
  - 危险/忽略操作：透明或极淡描边，克制呈现。

---

## 6. Do's and Don'ts（铁律）

- **DO**：保持 85% 以上面积为温润暖白与中性暖灰；让内容（评论、需求、代码分支、交付物）成为绝对主角。
- **DO**：对不同 Agent（Codex / Antigravity / WorkBuddy / OpenClaw / LangGraph）仅用极简等宽文字或低调浅暖灰标签标识，保持统一秩序。
- **DON'T**：严禁引入紫色/靛蓝/青色霓虹渐变、发光边框、纯黑 `#000` 或冷蓝暗黑背景。
- **DON'T**：严禁在同一张节点卡片上堆叠超过 2 个提醒条，避免视觉过载。
- **DON'T（文案红线）**：严禁在界面、提示词或文档中使用任何带等级或从属关系的拟人称谓；涉及人机确认与隐私边界时，统一使用专业中性的协作术语（如「待确认草稿」「仅本人可见」「个人私密通道」「待本人确认」「负责人确认」）。
