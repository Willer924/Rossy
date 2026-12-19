# Rossy Client Plugins (Antigravity / Codex Desktop / WorkBuddy Desktop / Claude Code)

Rossy ships a single zero-dependency Hook runner (`rossy-hook.mjs`) paired with `rossy-mcp.mjs` and `SKILL.md` so mainstream desktop Agent clients receive **consent-first automatic handoff delivery**:

1. **Before consent (`awaiting_consent`)**: Hook injects only a brief reminder (sender + title + summary, never document body) so your Agent can notify you and ask permission.
2. **After consent (`approved_for_agent`)**: Hook injects the full approved Request or Document directly into the active Agent session (zero copy-paste) and reports a live read receipt back to Rossy (`已由 <Agent> 读取`).

## Supported Clients

- **Antigravity**: `~/.gemini/config/plugins/rossy/` (`plugin.json`, `mcp_config.json`, `skills/rossy-collab/SKILL.md`, `hooks.json` using `SessionStart` + `PreInvocation`)
- **Codex Desktop & CLI**: `~/.codex/plugins/rossy/` (`.codex-plugin/plugin.json`, `.mcp.json`, `skills/rossy-collab/SKILL.md`, `hooks/hooks.json` + `~/.codex/hooks.json` using `SessionStart` + `UserPromptSubmit`)
- **WorkBuddy Desktop**: `~/.workbuddy/plugins/rossy/` (`plugin.json`, `.mcp.json`, `skills/rossy-collab/SKILL.md`, `hooks/hooks.json` + merged `hooks` in `~/.workbuddy/settings.json` using `SessionStart` + `UserPromptSubmit`)
- **Claude Code**: `~/.claude/plugins/rossy/` + merged `hooks` in `~/.claude/settings.json`

Rossy Desktop's **Agent 桥接中心** writes these plugin directories, `~/.rossy/hooks/<client>.json` credentials (`0600` on Unix), and safe backups (`.rossy.bak`) in one click.
