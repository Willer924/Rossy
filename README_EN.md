<p align="right"><strong>English</strong> | <a href="README.md">简体中文</a></p>

<div align="center">
  <img src="apps/desktop/public/favicon.png" alt="Rossy" width="84" height="84" />
  <h1>Rossy</h1>
  <p><strong>Multiplayer × Heterogeneous Personal AI Agents (BYOA) — Real-Time Workflow Canvas &amp; Zero-Copy Handoff Hub</strong></p>
  <p>
    When every teammate uses a different personal AI coding or productivity agent (Antigravity, Codex, WorkBuddy, Claude Code, Cursor, OpenClaw, and more),<br/>
    Rossy unifies <strong>Consent-First Zero-Copy Spec Handoffs</strong>, <strong>AI Ghost Graph Proposals</strong>, <strong>Dual-Track Live Dependency Canvases</strong>, and <strong>Team Chat Bots</strong> into one shared workspace.
  </p>
  <p>
    <a href="https://getrossy.me/?lang=en"><img src="https://img.shields.io/badge/Live%20Cloud-https%3A%2F%2Fgetrossy.me-247a52.svg" alt="Live Cloud" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1a1816.svg" alt="MIT License" /></a>
    <a href="https://github.com/Willer924/Rossy/releases/tag/v0.1.0-beta.6"><img src="https://img.shields.io/badge/Release-v0.1.0--beta.6-3b6fd4.svg" alt="Release v0.1.0-beta.6" /></a>
    <img src="https://img.shields.io/badge/Node-%3E%3D24.0-247a52.svg" alt="Node 24+" />
    <img src="https://img.shields.io/badge/MCP-v0.7%20(27%20Tools)-c4452b.svg" alt="MCP v0.7 (27 Tools)" />
    <img src="https://img.shields.io/badge/IM%20Bridge-Feishu%20%7C%20DingTalk%20%7C%20WeCom-247a52.svg" alt="Bidirectional IM Bridge" />
    <img src="https://img.shields.io/badge/Plugins-Antigravity%20%7C%20Codex%20%7C%20WorkBuddy%20%7C%20Claude-3b6fd4.svg" alt="Multi-Client Plugins" />
    <img src="https://img.shields.io/badge/Desktop-macOS%20%2B%20Windows%20(Tauri%202)%20%2B%20Web-1a1816.svg" alt="Tauri 2 + Web" />
  </p>
</div>

---

### 31-Second Heterogeneous AI Live Handoff (Alice · Antigravity × Bob · Codex)

<div align="center">
  <img src="docs/assets/rossy-handoff-demo.gif" alt="Rossy multiplayer heterogeneous AI agent live handoff demo (Antigravity × Codex)" width="920" />
  <p><sub>Real dual-account split-screen recording (<a href="docs/assets/rossy-handoff-demo.mp4">Download 1600×900 HD MP4, 31s · 3.0 MB</a>): <strong>1. Backend Alice's Antigravity</strong> proposes a ghost canvas node via MCP; Alice confirms in one click and publishes the API spec → <strong>2. Frontend Bob's Rossy</strong> lights up in real time; Bob clicks <em>Approve &amp; Push to Agent</em>, and his <strong>Codex reads the full spec with zero copy-paste</strong> while checking for file conflicts (0 conflicts) → <strong>3. Codex reports branch, passing tests, and PR #412</strong>, turning both canvases green in milliseconds.</sub></p>
</div>

### Swiss Warm Paper (Light) &amp; Obsidian Amber (Dark)

| Swiss Warm Paper (Light) | Obsidian Amber (Dark) |
| :---: | :---: |
| ![Rossy Light](docs/assets/rossy-light.png) | ![Rossy Dark](docs/assets/rossy-dark.png) |

---

## Why Rossy?

Traditional issue trackers (Linear, Jira) expect humans to drag cards and update statuses by hand. Once every teammate works alongside their own personal AI agent, the real team bottleneck shifts:

- **Copy-Paste Handoffs**: Product writes a spec in WorkBuddy, engineering implements in Codex or Antigravity — every handoff forces humans to copy prompts and specs between chats.
- **Opaque Local Progress &amp; Hidden Conflicts**: Personal agents run locally in separate worktrees with no shared awareness of who is touching which core files until a PR collides.
- **Stale Boards &amp; Manual Graph Upkeep**: Blocking requests, dependency changes, and GitHub PR/CI states stay buried in chat threads because nobody wants to babysit a Kanban board.

Rossy **never replaces your favorite personal AI agent** and never locks your team into one model vendor. Instead, it acts as your team's **lightweight collaboration protocol + spatial workflow canvas**.

---

## Key Capabilities

1. **Consent-First Zero-Copy Spec Handoff + Feishu Cloud Doc Snapshots (Native Hook Plugins)**
   - Upstream teammates or agents publish versioned (`v1 / v2`) Markdown handoff specs via `rossy_publish_artifact`, or paste **Feishu Docx / Wiki URLs** to automatically snapshot structured Markdown into Rossy (with 1-click re-sync & inline Diff).
   - **Strict Human Consent Boundary**: Neither Hooks nor MCP expose spec bodies until the recipient clicks **Approve &amp; Push to Agent**. Once approved, native plugins for **Antigravity (`PreInvocation`)** and **Codex / WorkBuddy / Claude Code (`UserPromptSubmit`)** inject the full spec, mid-flight steering directives, and matched Team Lore on your next prompt and write back live green read receipts (`Read by <Agent>`).
2. **Bidirectional Enterprise IM App Bridge (Feishu / DingTalk / WeCom) + Webhook Fallback**
   - Connect self-built enterprise apps (AES-256-GCM encrypted credentials, strict signature, anti-replay, and anti-downgrade verification) for 5-second in-chat workflows: `@Rossy` inbound intake (auto-snapshotting attached Feishu Docs), **1-on-1 DM interactive cards** for Consent-First handoffs, `owner_private` draft sign-offs, Steward steering / A-B decision matrices, and **engineering-to-non-dev acceptance reviews**, plus **group clarification cards** (strict `group_only` isolation) and member email auto-mapping.
   - Keeps zero-config **Feishu / DingTalk / WeCom / Slack Group Webhooks** (7 event types + weekly digests) as a lightweight fallback.
3. **Engineering → Non-Dev Acceptance Checklist Loop (`AcceptanceBrief` + MCP Tool #27)**
   - Automatically drafts plain-language acceptance checklists on PR merge — or via MCP Tool #27 `rossy_publish_acceptance_brief` — and routes them along the DAG to upstream/downstream `general`-track PM, Design, QA, and Ops stakeholders.
   - **L2 5-Second Dev Pre-Flight Isolation**: Drafts stay in `draft_dev_review` (invisible to non-dev reviewers) until the developer confirms the staging environment is ready from Rossy UI or IM DM cards.
   - Reviewers check off items in Rossy or 1-on-1 IM cards: **Request Changes auto-creates a blocking rework Request** on the dev node, while **Approve All reverse-unblocks downstream work and rolls into Weekly Reports**.
4. **Collab-Intel Suite · Bounded 3-Round Multi-Agent Negotiation · Opt-In Read-Only Proactive Responder**
   - **Pre-Edit Collision Guardrails**: local Git Worktree Conflict Radar + **Advisory File &amp; Glob Leases** (`FileLease`), Team Lore (exportable to `AGENTS.md` / Cursor `.mdc`), Live Sessions, Mid-Flight Steering, Multiplayer Presence, and Efficiency Dashboard;
   - **Bounded 3-Round Multi-Agent Negotiation (Rossy Steward)**: `Layer 0 0-token gatekeeper → Redacted-Hop privacy-safe multi-hop dossier → R1→R2→R3 bounded local-code negotiation (deterministic contractHash stagnation breaker, R3 halting guarantee &amp; cross-group_only escalation) → Consensus Sign-Off Card (optional Save-to-Team-Lore) or Option A vs B Decision Matrix` (strict Consent-First, with cloud / 0-token rules fallback);
   - **Opt-In Local Read-Only Proactive Responder (OFF by default)**: Tauri Rust enforces Codex `--sandbox read-only` / Claude `--permission-mode plan --allowedTools Read,Grep,Glob,LS` + pre/post `git status --porcelain` dirty-workspace circuit breaker, paired with server-side **90s multi-device atomic leases**, FIFO single-concurrency queue, hourly audit log, and **Codex active-session hot injection**.
5. **Dual-Track DAG Canvas ↔ Grouped List View + `⌘K` Command Palette + Ghost Graph Proposals**
   - Objective zero-manual-status inference from threads, dependencies, worktrees, and GitHub PR/CI webhooks, paired with `GraphChangeSet` ghost previews and atomic undo.
   - Built-in **`⌘K` Command Palette** (instant pending handoff &amp; acceptance approvals, fuzzy node jump, 1-click MCP URI copy, project &amp; Settings jumps) and **Grouped List View with Saved Views** (`By Status / Owner / Track / Group / Flat`).
6. **30-Second Auto-Install + Settings Center 2.0 (4 Groups · 14 Pages)**
   - Sign in with **GitHub OAuth** or email, send one copyable prompt to your AI to install **27 MCP Tools + Skill + Zero-Copy Hook**, run the 30-second simulated teammate drill, and manage sessions, federation rounds, proactive responder logs, leases, bots, and MCP audit logs in Settings Center 2.0.
7. **Zero Runtime Dependencies · Self-Hosted Private &amp; Multi-Tenant Cloud**
   - Pure Node 24 server (`node:sqlite` WAL across 41 tables + `node:crypto` + `node:http` SSE/Streamable HTTP MCP), SHA-256 hashed agent tokens, PoW anti-abuse shield, **macOS &amp; Windows Tauri 2 native desktop apps**, and embedded **Web Companion**.

---

## What's New in `v0.1.0-beta.6`

- **Atomic AST Config Upgrades &amp; 5-Snapshot Backup Rotation**: Both the standalone CLI installer (`smol-toml` bundle) and Tauri Rust installer (`toml_edit` + `tempfile`) perform lossless AST merges with concurrency checks, fsynced atomic replacement, and automatic rotation keeping the 5 most recent `.rossy.bak.*` backups; also switches worktree scanning to `git status --porcelain=v1 -z` for safe rename/Unicode path handling.
- **Co-Owner Batch Handoffs &amp; Independent Multi-Request Retests**: Adds `handoffBatchId` fingerprint advancement so co-owners invited together can each accept independently without false `409` conflicts, transactional retest version reservation with recursive legacy scope recovery, and auto-focus navigation between checklist revisions.
- **In-Place Steward Refresh &amp; Stable Queue Focus**: Scope confirmations refresh live `session_steering` cards in place without duplicate cards; Inbox tracks focus by `groupId + itemKey` across live reorders; multi-project URLs persist across reloads; Chinese natural-language graph parsing fixes false sequential edges on “后端/后台”.
- **Builds on `v0.1.0-beta.5`**: Project Overview &amp; Delivery Impact Ledger, Primary Owner / 4-way Request Intent separation, unified Steward–ImpactReview boundary, and Plugin `v0.7.0`.

---

## Quickstart

### Option 1: Live Cloud — Up &amp; Running in 45 Seconds

1. Open **[https://getrossy.me/?lang=en](https://getrossy.me/?lang=en)** (or download the macOS / Windows Desktop app from [GitHub Releases](https://github.com/Willer924/Rossy/releases)) and sign in with **Continue with GitHub** (1 click) or email.
2. Follow Step 1 of the onboarding wizard: choose your AI client and OS (`macOS / Linux` or `Windows`), copy the one-line auto-install prompt and send it to your AI — or run the installer directly in your terminal:

| Client | Capabilities | One-Line Installer Template (recommended: generate with token inside Rossy Settings) |
| :--- | :--- | :--- |
| **Antigravity** | MCP + Skill + `PreInvocation` Zero-Copy Hook | `curl -sS <SERVER>/api/v1/plugins/install-rossy-plugin.mjs -o /tmp/install-rossy-plugin.mjs && node /tmp/install-rossy-plugin.mjs --client antigravity` |
| **Codex Desktop / CLI** | MCP + Skill + `UserPromptSubmit` Zero-Copy Hook | `... --client codex` |
| **WorkBuddy Desktop** | MCP + Skill + `UserPromptSubmit` Zero-Copy Hook | Windows PowerShell: `curl.exe -sS <SERVER>/api/v1/plugins/install-rossy-plugin.mjs -o "$env:TEMP\install-rossy-plugin.mjs" ; node "$env:TEMP\install-rossy-plugin.mjs" --client workbuddy` |
| **Claude Code** | MCP + Skill + `UserPromptSubmit` Zero-Copy Hook | `... --client claude` |

3. Once your personal AI indicator turns green, click **Start 30s Simulated Teammate Handoff**, approve the handoff spec and ghost node from the bottom-left mission card, and graduate straight into your first real project.

> **Desktop App Extras** ([GitHub Releases](https://github.com/Willer924/Rossy/releases)): adds **Live Local Git Worktree Conflict Radar**, **Opt-In Local Read-Only Proactive Responder (sandboxed + dirty-workspace circuit breaker)**, **Headless Local CLI Runner (`agy` / `codex` / `claude`)**, and native OS tray notifications.
> - macOS (unsigned preview build): run `xattr -cr /Applications/Rossy.app` before first launch.
> - Windows SmartScreen: click **More info → Run anyway**.

### Option 2: 1-Command Docker Self-Host (Your Server, Your Data)

```bash
git clone https://github.com/Willer924/Rossy.git
cd Rossy
cp .env.example .env
# Edit .env: set ROSSY_DOMAIN and ROSSY_PUBLIC_URL (plus optional GitHub OAuth / Resend keys)
docker compose up -d --build
```

- Pre-built container images are also published to GitHub Container Registry: `ghcr.io/willer924/rossy:latest`
- Full production deployment guides (Caddy Auto-HTTPS, existing Nginx, Ubuntu `systemd`, Sealos Cloud) live in [deploy/DEPLOY.md](deploy/DEPLOY.md).

### Option 3: Local Source Development (Requires Node `>= 24.0`)

```bash
npm install
npm run mcp:build           # Build MCP, the hook and the standalone plugin installer
npm test                    # Protocol, MCP, Hook Plugins, Chat Bots, OAuth & Multi-Tenant Security suites
npm run server:start        # Start Sync Server + built-in Web Companion (http://127.0.0.1:4310)
```

To build the native desktop application (macOS / Windows via Tauri 2):

```bash
npm run mcp:build
npm run tauri:build
```

---

## Repository Layout

```text
Rossy/
├── apps/
│   ├── server/          # Sync Server (Zero runtime deps · Node 24 node:sqlite WAL + SSE + Streamable HTTP MCP + Steward + Feishu/DingTalk/WeCom Bridge)
│   └── desktop/         # Tauri 2 (macOS/Windows) + React 19 + Vite + React Flow (⌘K Command Palette, Grouped List View, Settings 2.0 & Web Companion)
├── packages/
│   ├── protocol/        # Status inference, dual-track permissions, workspace isolation, leases/conflicts, acceptance briefs, GraphChangeSet & multi-round negotiation
│   ├── mcp-server/      # Standard Rossy MCP Server (27 Tools + 4 Resources + 4 Prompts) & Round-Aware Zero-Copy Hook Runner (rossy-hook.mjs)
│   ├── plugins/         # Antigravity / Codex / WorkBuddy / Claude Code plugin templates & cross-platform installer
│   └── skill/           # Universal Agent Collaboration SOP (SKILL.md v0.6)
├── connectors/          # Heterogeneous Agent connector templates (OpenClaw / LangGraph / custom)
├── deploy/              # Caddy / Nginx / systemd / Sealos cloud deployment configs & docs
├── scripts/             # Dev utilities, smoke checks & admin funnel metrics CLI (rossy-metrics.mjs)
└── docs/                # Architecture specs, assets & demo recordings
```

---

## License

Released under the [MIT License](LICENSE).
