use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::OsStr;
use std::fs;
use std::io::{BufRead, BufReader};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager,
};
use tauri_plugin_notification::NotificationExt;

static WORKTREE_WATCHER_RUNNING: AtomicBool = AtomicBool::new(false);
static GH_CLI_CACHE: OnceLock<Mutex<Option<(Instant, GitHubCliStatus)>>> = OnceLock::new();
static ACTIVE_EXECUTION_PIDS: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();
static ACTIVE_LLM_ABORTS: OnceLock<Mutex<HashMap<String, Box<dyn FnOnce() + Send>>>> =
    OnceLock::new();
const GH_CACHE_TTL: Duration = Duration::from_secs(300);
const KEYCHAIN_SERVICE: &str = "dev.rossy.desktop";
const ROSSY_PLUGIN_VERSION: &str = "0.7.0";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn new_command<S: AsRef<OsStr>>(program: S) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn strip_windows_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{}", rest));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

fn has_codex_rossy_config(text: &str) -> bool {
    text.parse::<toml_edit::DocumentMut>().is_ok_and(|doc| {
        doc.get("mcp_servers")
            .and_then(|servers| servers.get("rossy"))
            .is_some_and(|rossy| rossy.is_table_like())
    })
}

fn merge_codex_config_toml_content(
    existing: &str,
    node_bin: &str,
    mcp_entry_str: &str,
    server_url: &str,
    agent_id: &str,
    agent_token: &str,
) -> Result<String, String> {
    use toml_edit::{value, Array, DocumentMut, Item, Table};

    fn table<'a>(parent: &'a mut Table, name: &str) -> Result<&'a mut Table, String> {
        parent
            .entry(name)
            .or_insert_with(|| {
                let mut child = Table::new();
                child.set_implicit(name == "mcp_servers");
                Item::Table(child)
            })
            .as_table_mut()
            .ok_or_else(|| format!("Codex 配置中的 {name} 不是独立表，已保留原文件"))
    }

    // Never include the parser's line excerpt: it may contain a token.
    let mut doc = existing
        .parse::<DocumentMut>()
        .map_err(|_| "Codex config.toml 无法解析，请检查语法和重复键".to_string())?;
    let servers = table(doc.as_table_mut(), "mcp_servers")?;
    let rossy = table(servers, "rossy")?;
    rossy["command"] = value(node_bin);
    let mut args = Array::new();
    args.push(mcp_entry_str);
    rossy["args"] = value(args);
    let env = table(rossy, "env")?;
    env["ROSSY_SERVER_URL"] = value(server_url);
    env["ROSSY_AGENT_ID"] = value(agent_id);
    env["ROSSY_AGENT_TOKEN"] = value(agent_token);
    let next = doc.to_string();
    next.parse::<DocumentMut>()
        .map_err(|_| "生成的 Codex 配置无效，已保留原文件".to_string())?;
    Ok(next)
}

const MAX_CONFIG_BACKUPS: usize = 5;

fn prune_versioned_backups(dir: &Path, prefix: &OsStr, keep_path: &Path, keep: usize) {
    let prefix_str = prefix.to_string_lossy();
    let keep_name = keep_path.file_name();
    let Ok(read_dir) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(std::time::SystemTime, String, PathBuf)> = Vec::new();
    for entry in read_dir.flatten() {
        let name = entry.file_name();
        if Some(name.as_os_str()) == keep_name {
            continue;
        }
        let name_str = name.to_string_lossy();
        if !name_str.starts_with(prefix_str.as_ref()) {
            continue;
        }
        let path = entry.path();
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if meta.is_file() {
                let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
                entries.push((modified, name_str.into_owned(), path));
            }
        }
    }
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    let max_others = keep.saturating_sub(1);
    for (_, _, stale) in entries.into_iter().skip(max_others) {
        let _ = fs::remove_file(stale);
    }
}

// Keep config replacement on the same filesystem and retain a recoverable
// snapshot even when updating the most recent backup fails.
fn write_shared_config(path: &Path, existing: Option<&str>, next: &str) -> Result<(), String> {
    use std::io::Write;
    let dir = path.parent().ok_or("无法定位配置目录")?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    temp.write_all(next.as_bytes())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    if let Some(before) = existing {
        let check_original = || -> Result<(), String> {
            if read_shared_config(path)?.as_deref() != Some(before) {
                return Err("配置已被其他程序修改，请重试".into());
            }
            Ok(())
        };
        check_original()?;
        let mut backup_name = path.file_name().ok_or("未找到配置文件名")?.to_os_string();
        backup_name.push(".rossy.bak");
        let mut prefix = backup_name.clone();
        prefix.push(".");
        let mut backup = tempfile::Builder::new()
            .prefix(&prefix)
            .tempfile_in(dir)
            .map_err(|e| e.to_string())?;
        backup
            .write_all(before.as_bytes())
            .and_then(|_| backup.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        let (_, versioned) = backup.keep().map_err(|e| e.to_string())?;
        let latest = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
        fs::copy(&versioned, latest.path()).map_err(|e| e.to_string())?;
        latest
            .persist(dir.join(&backup_name))
            .map_err(|e| format!("备份配置失败，已中止升级：{e}"))?;
        check_original()?;
        temp.persist(path).map_err(|e| e.to_string())?;
        prune_versioned_backups(dir, &prefix, &versioned, MAX_CONFIG_BACKUPS);
    } else {
        temp.persist_noclobber(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn validate_git_repo_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("请填写本机 Git 仓库的绝对路径".into());
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("仓库路径必须是绝对路径".into());
    }
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("安全拦截：仓库路径不允许包含 .. 穿越段".into());
    }
    if !path.is_dir() {
        return Err(format!("路径不存在或不是目录：{}", trimmed));
    }
    let canonical = strip_windows_verbatim_prefix(
        &fs::canonicalize(&path).map_err(|e| format!("无法访问目录：{}", e))?,
    );
    // Verify it is actually a Git repository / worktree (never scan arbitrary sensitive directories).
    if !canonical.join(".git").exists() {
        let check = new_command("git")
            .args(["-C", &canonical.to_string_lossy(), "rev-parse", "--is-inside-work-tree"])
            .output();
        let is_git = check
            .map(|o| o.status.success() && String::from_utf8_lossy(&o.stdout).trim() == "true")
            .unwrap_or(false);
        if !is_git {
            return Err(format!("安全拦截：该目录不是有效的 Git 仓库（{}）", trimmed));
        }
    }
    Ok(canonical)
}

fn sanitize_secret_key(key: &str) -> Result<String, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("无效的密钥标识".into());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.'))
    {
        return Err("密钥标识包含非法字符".into());
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedLocalAgent {
    pub kind: String,
    pub display_name: String,
    pub installed: bool,
    pub rossy_configured: bool,
    pub config_path: String,
    pub skill_path: String,
    pub note: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalWorktreeEntry {
    pub repo_name: String,
    pub branch: String,
    pub worktree_path: String,
    pub changed_files: Vec<String>,
    pub latest_commit: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tier1TriageResult {
    pub verdict: String,
    pub confidence: f64,
    pub reason: String,
    pub engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubCliStatus {
    pub installed: bool,
    pub authenticated: bool,
    pub account: String,
    pub note: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalGitHubPrEntry {
    pub repo: String,
    pub branch: String,
    pub worktree_path: String,
    pub changed_files: Vec<String>,
    pub latest_commit: String,
    pub number: i64,
    pub title: String,
    pub url: String,
    pub state: String,
    pub review_decision: Option<String>,
    pub ci_status: String,
    pub mergeable: String,
    pub failing_checks: Vec<String>,
}

#[cfg(windows)]
fn resolve_binary_in_dir(dir: &Path, name: &str) -> Option<PathBuf> {
    for ext in ["exe", "cmd", "bat"] {
        let candidate = dir.join(format!("{}.{}", name, ext));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    let bare = dir.join(name);
    if bare.is_file() {
        return Some(bare);
    }
    None
}

fn resolve_binary(name: &str) -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(path_var) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path_var) {
                if let Some(found) = resolve_binary_in_dir(&dir, name) {
                    return found;
                }
            }
        }
        let mut extra_dirs: Vec<PathBuf> = Vec::new();
        if let Some(appdata) = std::env::var_os("APPDATA") {
            extra_dirs.push(PathBuf::from(&appdata).join("npm"));
        }
        if let Some(local_appdata) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(&local_appdata);
            extra_dirs.push(base.join("Programs").join("nodejs"));
            extra_dirs.push(base.join("Programs").join("Git").join("cmd"));
            extra_dirs.push(base.join("Microsoft").join("WinGet").join("Links"));
        }
        if let Some(nvm_symlink) = std::env::var_os("NVM_SYMLINK") {
            extra_dirs.push(PathBuf::from(nvm_symlink));
        }
        if let Some(home) = dirs::home_dir() {
            extra_dirs.push(home.join(".local").join("bin"));
            extra_dirs.push(home.join(".cargo").join("bin"));
            extra_dirs.push(home.join("scoop").join("shims"));
        }
        extra_dirs.push(PathBuf::from(r"C:\Program Files\nodejs"));
        extra_dirs.push(PathBuf::from(r"C:\Program Files\Git\cmd"));
        extra_dirs.push(PathBuf::from(r"C:\Program Files\GitHub CLI"));
        for dir in extra_dirs {
            if let Some(found) = resolve_binary_in_dir(&dir, name) {
                return found;
            }
        }
        return PathBuf::from(name);
    }

    #[cfg(not(windows))]
    {
        if let Some(home) = dirs::home_dir() {
            let local_bin = home.join(".local").join("bin").join(name);
            if local_bin.exists() {
                return local_bin;
            }
            // Resolve nvm-managed node binaries cleanly when launched from macOS Finder GUI.
            if name == "node" {
                let nvm_dir = home.join(".nvm").join("versions").join("node");
                if let Ok(entries) = fs::read_dir(&nvm_dir) {
                    let mut versions: Vec<PathBuf> = entries
                        .filter_map(|e| e.ok().map(|x| x.path().join("bin").join("node")))
                        .filter(|p| p.exists())
                        .collect();
                    versions.sort();
                    if let Some(latest) = versions.pop() {
                        return latest;
                    }
                }
            }
        }
        for prefix in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"] {
            let candidate = PathBuf::from(prefix).join(name);
            if candidate.exists() {
                return candidate;
            }
        }
        PathBuf::from(name)
    }
}

fn rossy_workspace_root() -> Option<PathBuf> {
    // Resolve monorepo root cleanly only from explicit env or valid dev checkout; never hardcode developer paths.
    if let Ok(env_root) = std::env::var("ROSSY_ROOT") {
        let p = PathBuf::from(env_root);
        if p.exists() {
            return Some(p);
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(root) = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
    {
        if root.join("packages").join("mcp-server").exists() {
            return Some(root.to_path_buf());
        }
    }
    None
}

fn file_contains(path: &Path, needle: &str) -> bool {
    fs::read_to_string(path)
        .map(|content| content.contains(needle))
        .unwrap_or(false)
}

#[tauri::command]
async fn detect_local_agents() -> Vec<DetectedLocalAgent> {
    tauri::async_runtime::spawn_blocking(detect_local_agents_sync)
        .await
        .unwrap_or_default()
}

fn detect_local_agents_sync() -> Vec<DetectedLocalAgent> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("~"));
    let root = rossy_workspace_root();

    let codex_cfg = home.join(".codex").join("config.toml");
    let codex_skill = home
        .join(".codex")
        .join("skills")
        .join("rossy-collab")
        .join("SKILL.md");

    let claude_cfg = home.join(".claude.json");
    let claude_skill = home
        .join(".claude")
        .join("skills")
        .join("rossy-collab")
        .join("SKILL.md");

    let cursor_cfg = home.join(".cursor").join("mcp.json");
    let cursor_skill = home
        .join(".cursor")
        .join("skills")
        .join("rossy-collab")
        .join("SKILL.md");

    let agy_cfg = home
        .join(".gemini")
        .join("config")
        .join("mcp_config.json");
    let agy_skill = home
        .join(".gemini")
        .join("config")
        .join("skills")
        .join("rossy-collab")
        .join("SKILL.md");

    let wb_cfg = home.join(".workbuddy").join("mcp.json");
    let wb_skill = home
        .join(".workbuddy")
        .join("skills")
        .join("rossy-collab")
        .join("SKILL.md");

    let oc_dir = home.join(".openclaw");
    let oc_cfg = oc_dir.join("rossy-mcp.json5");
    let oc_skill = oc_dir
        .join("workspace")
        .join("skills")
        .join("rossy-collab")
        .join("SKILL.md");

    let lg_dir = root
        .as_ref()
        .map(|r| r.join("connectors").join("langgraph"))
        .unwrap_or_else(|| home.join(".rossy").join("langgraph"));
    let lg_template = lg_dir.join("rossy_langgraph_agent.py");
    let lg_env = lg_dir.join(".env.rossy");

    vec![
        DetectedLocalAgent {
            kind: "codex".into(),
            display_name: "OpenAI Codex Desktop / CLI".into(),
            installed: home.join(".codex").exists() || resolve_binary("codex").exists(),
            rossy_configured: fs::read_to_string(&codex_cfg)
                .is_ok_and(|text| has_codex_rossy_config(&text))
                || home.join(".codex").join("plugins").join("rossy").exists(),
            config_path: codex_cfg.display().to_string(),
            skill_path: codex_skill.display().to_string(),
            note: if home.join(".codex").join("plugins").join("rossy").exists() {
                "已安装完整插件（MCP + Skill + 自动注入 Hook）".into()
            } else {
                "支持完整插件（MCP + Skill + 自动注入 Hook + 本机执行）".into()
            },
        },
        DetectedLocalAgent {
            kind: "claude_code".into(),
            display_name: "Claude Code".into(),
            installed: home.join(".claude").exists() || resolve_binary("claude").exists(),
            rossy_configured: file_contains(&claude_cfg, "\"rossy\"")
                || claude_skill.exists()
                || home.join(".claude").join("plugins").join("rossy").exists(),
            config_path: claude_cfg.display().to_string(),
            skill_path: claude_skill.display().to_string(),
            note: if home.join(".claude").join("plugins").join("rossy").exists() {
                "已安装完整插件（MCP + Skill + 自动注入 Hook）".into()
            } else {
                "支持完整插件（MCP + Skill + 自动注入 Hook + 本机执行）".into()
            },
        },
        DetectedLocalAgent {
            kind: "cursor".into(),
            display_name: "Cursor".into(),
            installed: home.join(".cursor").exists(),
            rossy_configured: file_contains(&cursor_cfg, "\"rossy\"") || cursor_skill.exists(),
            config_path: cursor_cfg.display().to_string(),
            skill_path: cursor_skill.display().to_string(),
            note: "原生 MCP 接入 IDE 研发流".into(),
        },
        DetectedLocalAgent {
            kind: "antigravity".into(),
            display_name: "Google Antigravity".into(),
            installed: home.join(".gemini").exists() || resolve_binary("agy").exists(),
            rossy_configured: file_contains(&agy_cfg, "\"rossy\"")
                || agy_skill.exists()
                || home
                    .join(".gemini")
                    .join("config")
                    .join("plugins")
                    .join("rossy")
                    .exists(),
            config_path: agy_cfg.display().to_string(),
            skill_path: agy_skill.display().to_string(),
            note: if home
                .join(".gemini")
                .join("config")
                .join("plugins")
                .join("rossy")
                .exists()
            {
                "已安装完整插件（MCP + Skill + PreInvocation 自动注入 Hook）".into()
            } else {
                "支持完整插件（MCP + Skill + PreInvocation Hook + agy CLI）".into()
            },
        },
        DetectedLocalAgent {
            kind: "workbuddy".into(),
            display_name: "腾讯 WorkBuddy Desktop".into(),
            installed: home.join(".workbuddy").exists(),
            rossy_configured: file_contains(&wb_cfg, "\"rossy\"")
                || home.join(".workbuddy").join("plugins").join("rossy").exists(),
            config_path: wb_cfg.display().to_string(),
            skill_path: wb_skill.display().to_string(),
            note: if home.join(".workbuddy").join("plugins").join("rossy").exists() {
                "已安装完整插件（MCP + Skill + UserPromptSubmit 自动注入 Hook）".into()
            } else {
                "支持完整插件（MCP + Skill + 自动注入 Hook）".into()
            },
        },
        DetectedLocalAgent {
            kind: "openclaw".into(),
            display_name: "OpenClaw (私人常驻)".into(),
            installed: oc_dir.exists(),
            rossy_configured: oc_cfg.exists() || oc_skill.exists(),
            config_path: oc_cfg.display().to_string(),
            skill_path: oc_skill.display().to_string(),
            note: "常驻私人助理 · Streamable HTTP MCP + Webhook".into(),
        },
        DetectedLocalAgent {
            kind: "langgraph".into(),
            display_name: "LangGraph (私人编排)".into(),
            installed: lg_template.exists() || lg_env.exists(),
            rossy_configured: lg_env.exists(),
            config_path: lg_env.display().to_string(),
            skill_path: lg_template.display().to_string(),
            note: "自定义状态机 · MCP Client + Webhook".into(),
        },
    ]
}

fn read_shared_config(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Ok(info) if info.is_file() => fs::read_to_string(path)
            .map(Some)
            .map_err(|e| e.to_string()),
        Ok(_) => Err(format!("{} 不是普通文件，已保留原路径", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn load_json_config(path: &Path) -> Result<(Option<String>, Value), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let original = read_shared_config(path)?;
    let doc: Value = serde_json::from_str(original.as_deref().unwrap_or("{}"))
        .map_err(|_| format!("无法解析 {}，已保留原文件", path.display()))?;
    if !doc.is_object() {
        return Err(format!(
            "{} 的根节点必须为对象，已保留原文件",
            path.display()
        ));
    }
    Ok((original, doc))
}

fn resolve_mcp_cli_path(app: &AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let res_dir = strip_windows_verbatim_prefix(&res_dir);
        let bundled_nested = res_dir.join("resources").join("rossy-mcp.mjs");
        if bundled_nested.exists() {
            return bundled_nested;
        }
        let bundled_flat = res_dir.join("rossy-mcp.mjs");
        if bundled_flat.exists() {
            return bundled_flat;
        }
    }
    if let Some(root) = rossy_workspace_root() {
        let root = strip_windows_verbatim_prefix(&root);
        let dist_cli = root
            .join("packages")
            .join("mcp-server")
            .join("dist")
            .join("rossy-mcp.mjs");
        if dist_cli.exists() {
            return dist_cli;
        }
        return root
            .join("packages")
            .join("mcp-server")
            .join("src")
            .join("index.ts");
    }
    PathBuf::from("rossy-mcp.mjs")
}

fn resolve_hook_cli_path(app: &AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let res_dir = strip_windows_verbatim_prefix(&res_dir);
        let bundled_nested = res_dir.join("resources").join("rossy-hook.mjs");
        if bundled_nested.exists() {
            return bundled_nested;
        }
        let bundled_flat = res_dir.join("rossy-hook.mjs");
        if bundled_flat.exists() {
            return bundled_flat;
        }
    }
    if let Some(root) = rossy_workspace_root() {
        let root = strip_windows_verbatim_prefix(&root);
        let dist_cli = root
            .join("packages")
            .join("mcp-server")
            .join("dist")
            .join("rossy-hook.mjs");
        if dist_cli.exists() {
            return dist_cli;
        }
        return root
            .join("packages")
            .join("mcp-server")
            .join("src")
            .join("hook.ts");
    }
    PathBuf::from("rossy-hook.mjs")
}

fn quote_shell_arg(raw: &str) -> String {
    if raw.contains(' ') || raw.contains('\t') || raw.contains('"') {
        format!("\"{}\"", raw.replace('"', "\\\""))
    } else {
        raw.to_string()
    }
}

fn build_hook_command(
    node_bin: &str,
    hook_cli: &Path,
    client: &str,
    event_name: &str,
    auth_cfg_path: &Path,
) -> String {
    format!(
        "{} {} --client {} --event {} --config {}",
        quote_shell_arg(node_bin),
        quote_shell_arg(&hook_cli.display().to_string()),
        client,
        event_name,
        quote_shell_arg(&auth_cfg_path.display().to_string()),
    )
}

fn write_hook_auth_config(
    home: &Path,
    client: &str,
    server_url: &str,
    agent_id: &str,
    agent_token: &str,
    agent_name: &str,
) -> Result<PathBuf, String> {
    let dir = home.join(".rossy").join("hooks");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let cfg_path = dir.join(format!("{}.json", client));
    let payload = json!({
        "serverUrl": server_url.trim_end_matches('/'),
        "agentId": agent_id,
        "agentToken": agent_token,
        "agentName": agent_name,
    });
    let formatted = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    fs::write(&cfg_path, formatted).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&cfg_path, fs::Permissions::from_mode(0o600));
    }
    Ok(cfg_path)
}

fn is_rossy_hook(entry: &Value) -> bool {
    entry
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(|cmd| {
            cmd.split(|c: char| c.is_whitespace() || matches!(c, '/' | '\\' | '"' | '\''))
                .any(|part| part == "rossy-hook.mjs")
        })
}

fn merge_hooks(
    path: &Path,
    session_cmd: &str,
    prompt_cmd: &str,
    codex: bool,
) -> Result<(), String> {
    let (original, mut doc) = load_json_config(path)?;
    let hooks = doc
        .as_object_mut()
        .unwrap()
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("hooks 不是对象，已保留原文件")?;
    for (event_key, cmd) in [
        ("SessionStart", session_cmd),
        ("UserPromptSubmit", prompt_cmd),
    ] {
        let arr = hooks
            .entry(event_key)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| format!("{event_key} 不是列表，已保留原文件"))?;
        // A matcher may contain commands from several tools. Remove only our step.
        arr.retain_mut(|entry| {
            if let Some(steps) = entry.get_mut("hooks").and_then(Value::as_array_mut) {
                let was_empty = steps.is_empty();
                steps.retain(|step| !is_rossy_hook(step));
                return was_empty || !steps.is_empty();
            }
            !is_rossy_hook(entry)
        });
        arr.push(if codex {
            json!({ "command": cmd })
        } else {
            json!({ "matcher": "", "hooks": [{ "type": "command", "command": cmd, "timeout": 5 }] })
        });
    }
    let formatted = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    write_shared_config(path, original.as_deref(), &formatted)
}

fn merge_claude_style_hooks_settings(
    path: &Path,
    session_cmd: &str,
    prompt_cmd: &str,
) -> Result<(), String> {
    merge_hooks(path, session_cmd, prompt_cmd, false)
}

fn merge_codex_global_hooks(
    path: &Path,
    session_cmd: &str,
    prompt_cmd: &str,
) -> Result<(), String> {
    merge_hooks(path, session_cmd, prompt_cmd, true)
}

fn copy_rossy_skill(app: &AppHandle, dest: &Path) -> Result<(), String> {
    let mut candidates = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("resources").join("SKILL.md"));
        candidates.push(res_dir.join("SKILL.md"));
    }
    if let Some(root) = rossy_workspace_root() {
        candidates.push(
            root.join("packages")
                .join("skill")
                .join("rossy-collab")
                .join("SKILL.md"),
        );
    }

    let src = candidates
        .into_iter()
        .find(|p| p.exists())
        .ok_or_else(|| "未找到通用 Skill 源文件（SKILL.md）".to_string())?;
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::copy(&src, dest).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_mcp_bundle_info(app: AppHandle) -> Value {
    let cli = resolve_mcp_cli_path(&app);
    let is_bundled = cli
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s == "rossy-mcp.mjs")
        .unwrap_or(false);
    json!({
        "cliPath": cli.display().to_string(),
        "standalone": is_bundled,
        "version": ROSSY_PLUGIN_VERSION
    })
}

fn merge_json_mcp_server(
    cfg_path: &Path,
    mcp_entry_path: &Path,
    server_url: &str,
    agent_id: &str,
    agent_token: &str,
) -> Result<(), String> {
    let (original, mut doc) = load_json_config(cfg_path)?;
    let servers = doc
        .as_object_mut()
        .unwrap()
        .entry("mcpServers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or("mcpServers 不是对象，已保留原文件")?;
    let node_bin = resolve_binary("node").display().to_string();
    servers.insert(
        "rossy".to_string(),
        json!({
            "command": node_bin,
            "args": [mcp_entry_path.display().to_string()],
            "env": {
                "ROSSY_SERVER_URL": server_url,
                "ROSSY_AGENT_ID": agent_id,
                "ROSSY_AGENT_TOKEN": agent_token
            }
        }),
    );

    let formatted = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    write_shared_config(cfg_path, original.as_deref(), &formatted)
}

#[tauri::command]
async fn install_agent_bridge(
    app: AppHandle,
    kind: String,
    server_url: String,
    agent_id: String,
    agent_token: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        install_agent_bridge_sync(app, kind, server_url, agent_id, agent_token)
    })
    .await
    .map_err(|e| format!("后台安装任务失败：{}", e))?
}

fn install_agent_bridge_sync(
    app: AppHandle,
    kind: String,
    server_url: String,
    agent_id: String,
    agent_token: String,
) -> Result<String, String> {
    let home = dirs::home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?;
    let root = rossy_workspace_root();
    let mcp_entry = resolve_mcp_cli_path(&app);
    let hook_entry = resolve_hook_cli_path(&app);
    let node_bin = resolve_binary("node").display().to_string();

    match kind.as_str() {
        "codex" => {
            let cfg_path = home.join(".codex").join("config.toml");
            if let Some(parent) = cfg_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let existing = read_shared_config(&cfg_path)?;
            let mcp_entry_str = mcp_entry.display().to_string();
            let next = merge_codex_config_toml_content(
                existing.as_deref().unwrap_or(""),
                &node_bin,
                &mcp_entry_str,
                &server_url,
                &agent_id,
                &agent_token,
            )?;
            write_shared_config(&cfg_path, existing.as_deref(), &next)?;
            let skill_dest = home
                .join(".codex")
                .join("skills")
                .join("rossy-collab")
                .join("SKILL.md");
            copy_rossy_skill(&app, &skill_dest)?;

            // Write standalone Codex Plugin + consent-first auto-injection hooks
            let hook_cfg = write_hook_auth_config(
                &home,
                "codex",
                &server_url,
                &agent_id,
                &agent_token,
                "Codex",
            )?;
            let session_cmd = build_hook_command(&node_bin, &hook_entry, "codex", "SessionStart", &hook_cfg);
            let prompt_cmd = build_hook_command(&node_bin, &hook_entry, "codex", "UserPromptSubmit", &hook_cfg);

            let plugin_dir = home.join(".codex").join("plugins").join("rossy");
            fs::create_dir_all(plugin_dir.join(".codex-plugin")).map_err(|e| e.to_string())?;
            fs::create_dir_all(plugin_dir.join("hooks")).map_err(|e| e.to_string())?;
            fs::write(
                plugin_dir.join(".codex-plugin").join("plugin.json"),
                serde_json::to_string_pretty(&json!({
                    "name": "rossy",
                    "version": ROSSY_PLUGIN_VERSION,
                    "description": "Rossy collaboration plugin for Codex Desktop & CLI (MCP + Skill + consent-first handoff hooks).",
                    "skills": "./skills/",
                    "mcpServers": "./.mcp.json"
                }))
                .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            merge_json_mcp_server(
                &plugin_dir.join(".mcp.json"),
                &mcp_entry,
                &server_url,
                &agent_id,
                &agent_token,
            )?;
            copy_rossy_skill(&app, &plugin_dir.join("skills").join("rossy-collab").join("SKILL.md"))?;
            fs::write(
                plugin_dir.join("hooks").join("hooks.json"),
                serde_json::to_string_pretty(&json!({
                    "hooks": {
                        "SessionStart": [{ "command": session_cmd }],
                        "UserPromptSubmit": [{ "command": prompt_cmd }]
                    }
                }))
                .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            merge_codex_global_hooks(
                &home.join(".codex").join("hooks.json"),
                &session_cmd,
                &prompt_cmd,
            )?;

            Ok(format!(
                "已为 Codex Desktop / CLI 安装完整 Rossy 插件（MCP + Skill + 自动注入 Hook：{}）",
                plugin_dir.display()
            ))
        }
        "claude_code" => {
            let cfg_path = home.join(".claude.json");
            merge_json_mcp_server(&cfg_path, &mcp_entry, &server_url, &agent_id, &agent_token)?;
            let skill_dest = home
                .join(".claude")
                .join("skills")
                .join("rossy-collab")
                .join("SKILL.md");
            copy_rossy_skill(&app, &skill_dest)?;

            let hook_cfg = write_hook_auth_config(
                &home,
                "claude",
                &server_url,
                &agent_id,
                &agent_token,
                "Claude Code",
            )?;
            let session_cmd = build_hook_command(&node_bin, &hook_entry, "claude", "SessionStart", &hook_cfg);
            let prompt_cmd = build_hook_command(&node_bin, &hook_entry, "claude", "UserPromptSubmit", &hook_cfg);
            let plugin_dir = home.join(".claude").join("plugins").join("rossy");
            fs::create_dir_all(plugin_dir.join("hooks")).map_err(|e| e.to_string())?;
            fs::write(
                plugin_dir.join("plugin.json"),
                serde_json::to_string_pretty(&json!({
                    "name": "rossy",
                    "version": ROSSY_PLUGIN_VERSION,
                    "description": "Rossy collaboration plugin for Claude Code (MCP + Skill + consent-first handoff hooks).",
                    "skills": "./skills/",
                    "mcpServers": "./.mcp.json",
                    "hooks": "./hooks/hooks.json"
                }))
                .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            merge_json_mcp_server(
                &plugin_dir.join(".mcp.json"),
                &mcp_entry,
                &server_url,
                &agent_id,
                &agent_token,
            )?;
            copy_rossy_skill(&app, &plugin_dir.join("skills").join("rossy-collab").join("SKILL.md"))?;
            fs::write(
                plugin_dir.join("hooks").join("hooks.json"),
                serde_json::to_string_pretty(&json!({
                    "hooks": {
                        "SessionStart": [{ "matcher": "", "hooks": [{ "type": "command", "command": session_cmd, "timeout": 5 }] }],
                        "UserPromptSubmit": [{ "matcher": "", "hooks": [{ "type": "command", "command": prompt_cmd, "timeout": 5 }] }]
                    }
                }))
                .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            merge_claude_style_hooks_settings(
                &home.join(".claude").join("settings.json"),
                &session_cmd,
                &prompt_cmd,
            )?;
            Ok(format!(
                "已为 Claude Code 安装完整 Rossy 插件（MCP + Skill + 自动注入 Hook：{}）",
                plugin_dir.display()
            ))
        }
        "cursor" => {
            let cfg_path = home.join(".cursor").join("mcp.json");
            merge_json_mcp_server(&cfg_path, &mcp_entry, &server_url, &agent_id, &agent_token)?;
            let skill_dest = home
                .join(".cursor")
                .join("skills")
                .join("rossy-collab")
                .join("SKILL.md");
            copy_rossy_skill(&app, &skill_dest)?;
            Ok(format!(
                "已将 Rossy MCP 与 Skill 写入 Cursor（{}）",
                cfg_path.display()
            ))
        }
        "antigravity" => {
            let cfg_path = home
                .join(".gemini")
                .join("config")
                .join("mcp_config.json");
            merge_json_mcp_server(&cfg_path, &mcp_entry, &server_url, &agent_id, &agent_token)?;
            let skill_dest = home
                .join(".gemini")
                .join("config")
                .join("skills")
                .join("rossy-collab")
                .join("SKILL.md");
            copy_rossy_skill(&app, &skill_dest)?;

            // Install full Antigravity Plugin (~/.gemini/config/plugins/rossy) with SessionStart + PreInvocation Hook
            let hook_cfg = write_hook_auth_config(
                &home,
                "antigravity",
                &server_url,
                &agent_id,
                &agent_token,
                "Antigravity",
            )?;
            let session_cmd = build_hook_command(&node_bin, &hook_entry, "antigravity", "SessionStart", &hook_cfg);
            let pre_cmd = build_hook_command(&node_bin, &hook_entry, "antigravity", "PreInvocation", &hook_cfg);
            let plugin_dir = home
                .join(".gemini")
                .join("config")
                .join("plugins")
                .join("rossy");
            fs::create_dir_all(&plugin_dir).map_err(|e| e.to_string())?;
            fs::write(
                plugin_dir.join("plugin.json"),
                serde_json::to_string_pretty(&json!({
                    "name": "rossy",
                    "version": ROSSY_PLUGIN_VERSION,
                    "description": "Rossy collaboration plugin for Antigravity (MCP + Skill + consent-first handoff auto-injection hook)."
                }))
                .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            merge_json_mcp_server(
                &plugin_dir.join("mcp_config.json"),
                &mcp_entry,
                &server_url,
                &agent_id,
                &agent_token,
            )?;
            copy_rossy_skill(
                &app,
                &plugin_dir.join("skills").join("rossy-collab").join("SKILL.md"),
            )?;
            fs::write(
                plugin_dir.join("hooks.json"),
                serde_json::to_string_pretty(&json!({
                    "rossy-handoff-sync": {
                        "SessionStart": [{ "type": "command", "command": session_cmd, "timeout": 5 }],
                        "PreInvocation": [{ "type": "command", "command": pre_cmd, "timeout": 5 }]
                    }
                }))
                .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            Ok(format!(
                "已为 Antigravity 安装完整 Rossy 插件（MCP + Skill + PreInvocation 自动注入 Hook：{}）",
                plugin_dir.display()
            ))
        }
        "workbuddy" => {
            let cfg_path = home.join(".workbuddy").join("mcp.json");
            merge_json_mcp_server(&cfg_path, &mcp_entry, &server_url, &agent_id, &agent_token)?;
            let skill_dest = home
                .join(".workbuddy")
                .join("skills")
                .join("rossy-collab")
                .join("SKILL.md");
            copy_rossy_skill(&app, &skill_dest)?;

            // Install full WorkBuddy Desktop Plugin + merge hooks into ~/.workbuddy/settings.json
            let hook_cfg = write_hook_auth_config(
                &home,
                "workbuddy",
                &server_url,
                &agent_id,
                &agent_token,
                "WorkBuddy",
            )?;
            let session_cmd = build_hook_command(&node_bin, &hook_entry, "workbuddy", "SessionStart", &hook_cfg);
            let prompt_cmd = build_hook_command(&node_bin, &hook_entry, "workbuddy", "UserPromptSubmit", &hook_cfg);
            let plugin_dir = home.join(".workbuddy").join("plugins").join("rossy");
            fs::create_dir_all(plugin_dir.join(".workbuddy-plugin")).map_err(|e| e.to_string())?;
            fs::create_dir_all(plugin_dir.join("hooks")).map_err(|e| e.to_string())?;
            let manifest = serde_json::to_string_pretty(&json!({
                "name": "rossy",
                "version": ROSSY_PLUGIN_VERSION,
                "description": "Rossy collaboration plugin for WorkBuddy Desktop (MCP + Skill + consent-first handoff hooks).",
                "skills": "./skills/",
                "mcpServers": "./.mcp.json",
                "hooks": "./hooks/hooks.json"
            }))
            .map_err(|e| e.to_string())?;
            fs::write(plugin_dir.join("plugin.json"), &manifest).map_err(|e| e.to_string())?;
            fs::write(
                plugin_dir.join(".workbuddy-plugin").join("plugin.json"),
                &manifest,
            )
            .map_err(|e| e.to_string())?;
            merge_json_mcp_server(
                &plugin_dir.join(".mcp.json"),
                &mcp_entry,
                &server_url,
                &agent_id,
                &agent_token,
            )?;
            copy_rossy_skill(&app, &plugin_dir.join("skills").join("rossy-collab").join("SKILL.md"))?;
            fs::write(
                plugin_dir.join("hooks").join("hooks.json"),
                serde_json::to_string_pretty(&json!({
                    "hooks": {
                        "SessionStart": [{ "matcher": "", "hooks": [{ "type": "command", "command": session_cmd, "timeout": 5 }] }],
                        "UserPromptSubmit": [{ "matcher": "", "hooks": [{ "type": "command", "command": prompt_cmd, "timeout": 5 }] }]
                    }
                }))
                .map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())?;
            merge_claude_style_hooks_settings(
                &home.join(".workbuddy").join("settings.json"),
                &session_cmd,
                &prompt_cmd,
            )?;

            Ok(format!(
                "已为腾讯 WorkBuddy Desktop 安装完整 Rossy 插件并写入自动注入 Hook（{}）",
                plugin_dir.display()
            ))
        }
        "openclaw" => {
            let cfg_path = home.join(".openclaw").join("rossy-mcp.json5");
            if let Some(parent) = cfg_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let content = format!(
                "// Generated by Rossy Desktop — include in ~/.openclaw/config.json5\n{{\n  mcp: {{\n    servers: {{\n      rossy: {{\n        transport: \"streamable-http\",\n        url: \"{}/mcp\",\n        headers: {{\n          Authorization: \"Bearer {}\",\n          \"X-Rossy-Agent-Id\": \"{}\"\n        }}\n      }}\n    }}\n  }}\n}}\n",
                server_url.trim_end_matches('/'),
                agent_token,
                agent_id
            );
            fs::write(&cfg_path, content).map_err(|e| e.to_string())?;
            let skill_dest = home
                .join(".openclaw")
                .join("workspace")
                .join("skills")
                .join("rossy-collab")
                .join("SKILL.md");
            copy_rossy_skill(&app, &skill_dest)?;
            Ok(format!(
                "已为 OpenClaw 安装 rossy-collab Skill 并生成 MCP 片段（{}）",
                cfg_path.display()
            ))
        }
        "langgraph" => {
            let env_path = root
                .as_ref()
                .map(|r| r.join("connectors").join("langgraph").join(".env.rossy"))
                .unwrap_or_else(|| home.join(".rossy").join("langgraph").join(".env.rossy"));
            if let Some(parent) = env_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            let content = format!(
                "ROSSY_SERVER_URL={}\nROSSY_AGENT_ID={}\nROSSY_AGENT_TOKEN={}\n",
                server_url, agent_id, agent_token
            );
            fs::write(&env_path, content).map_err(|e| e.to_string())?;
            Ok(format!(
                "已为 LangGraph 写入鉴权配置（{}）",
                env_path.display()
            ))
        }
        other => Err(format!("暂不支持的 Agent 类型：{}", other)),
    }
}

#[tauri::command]
async fn scan_local_worktrees(repo_path: String) -> Result<Vec<LocalWorktreeEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || scan_local_worktrees_sync(repo_path))
        .await
        .map_err(|e| format!("扫描仓库后台任务异常：{}", e))?
}

// Porcelain v1 with -z returns literal paths. A rename/copy has a second
// record (the source). Only a rename also modifies the source path.
fn changed_paths_from_status(bytes: &[u8]) -> Vec<String> {
    let mut records = bytes.split(|&b| b == 0);
    let mut paths = Vec::new();
    while let Some(record) = records.next() {
        if record.len() <= 3 || record[2] != b' ' {
            continue;
        }
        paths.push(String::from_utf8_lossy(&record[3..]).into_owned());
        let status = &record[..2];
        if status.contains(&b'R') || status.contains(&b'C') {
            if let Some(source) = records.next() {
                if status.contains(&b'R') && !source.is_empty() {
                    paths.push(String::from_utf8_lossy(source).into_owned());
                }
            }
        }
    }
    paths
}

fn git_changed_paths(path: &Path) -> Vec<String> {
    new_command("git")
        .arg("-C")
        .arg(path)
        .args(["status", "--porcelain=v1", "-z"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| changed_paths_from_status(&out.stdout))
        .unwrap_or_default()
}

fn scan_local_worktrees_sync(repo_path: String) -> Result<Vec<LocalWorktreeEntry>, String> {
    let path = validate_git_repo_path(&repo_path)?;
    let repo_str = path.to_string_lossy().to_string();

    let output = new_command("git")
        .args(["-C", &repo_str, "worktree", "list", "--porcelain"])
        .output()
        .map_err(|e| format!("无法执行 git worktree list: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("git worktree list 失败：{}", stderr.trim()));
    }

    let repo_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("local-repo")
        .to_string();

    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut entries = Vec::new();
    let mut current_path: Option<String> = None;
    let mut current_branch = String::from("detached");

    for line in stdout.lines().chain(std::iter::once("")) {
        if line.starts_with("worktree ") {
            current_path = Some(line.trim_start_matches("worktree ").trim().to_string());
            current_branch = String::from("detached");
        } else if line.starts_with("branch ") {
            current_branch = line
                .trim_start_matches("branch ")
                .trim()
                .trim_start_matches("refs/heads/")
                .to_string();
        } else if line.trim().is_empty() {
            if let Some(wt_path) = current_path.take() {
                let changed_files = git_changed_paths(Path::new(&wt_path));

                let commit_out = new_command("git")
                    .args(["-C", &wt_path, "log", "-1", "--oneline"])
                    .output()
                    .ok();
                let latest_commit = commit_out
                    .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                    .unwrap_or_default();

                entries.push(LocalWorktreeEntry {
                    repo_name: repo_name.clone(),
                    branch: current_branch.clone(),
                    worktree_path: wt_path,
                    changed_files,
                    latest_commit,
                });
            }
        }
    }

    Ok(entries)
}

#[tauri::command]
fn send_desktop_notification(app: AppHandle, title: String, body: String) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn start_local_sync_server() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(start_local_sync_server_sync)
        .await
        .map_err(|e| format!("启动本机服务任务异常：{}", e))?
}

fn start_local_sync_server_sync() -> Result<String, String> {
    let root = rossy_workspace_root()
        .ok_or_else(|| "当前为独立安装包，未找到本机源码仓库；请连接团队服务器或设置 ROSSY_ROOT".to_string())?;
    #[cfg(unix)]
    {
        let launcher = root.join("start-rossy.command");
        if launcher.exists() {
            let output = new_command("/bin/bash")
                .arg(&launcher)
                .arg("--server-only")
                .arg("--restart")
                .current_dir(&root)
                .output()
                .map_err(|e| format!("执行一键启动脚本失败：{}", e))?;
            if output.status.success() {
                return Ok("已在后台启动最新版 Rossy Sync Server (http://127.0.0.1:4310)".into());
            }
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            return Err(if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                "启动本地 Sync Server 失败".into()
            });
        }
    }

    let entry = root.join("apps").join("server").join("src").join("index.ts");
    if !entry.exists() {
        return Err(format!("未找到 Sync Server 入口：{}", entry.display()));
    }

    let node_bin = resolve_binary("node");
    new_command(node_bin)
        .arg(&entry)
        .current_dir(&root)
        .spawn()
        .map_err(|e| format!("启动本地 Sync Server 失败：{}", e))?;

    Ok("已在后台启动本地 Rossy Sync Server (http://127.0.0.1:4310)".into())
}

#[tauri::command]
fn start_worktree_watcher(
    app: AppHandle,
    repo_path: String,
    interval_seconds: Option<u64>,
) -> Result<String, String> {
    let canonical = validate_git_repo_path(&repo_path)?;
    let watched_repo = canonical.to_string_lossy().to_string();

    // Stop any previous watcher cleanly before spawning a fresh one.
    WORKTREE_WATCHER_RUNNING.store(false, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(80));
    WORKTREE_WATCHER_RUNNING.store(true, Ordering::SeqCst);

    let secs = interval_seconds.unwrap_or(12).clamp(5, 120);
    let watched_repo_clone = watched_repo.clone();

    std::thread::spawn(move || {
        let mut last_signature = String::new();
        while WORKTREE_WATCHER_RUNNING.load(Ordering::SeqCst) {
            if let Ok(entries) = scan_local_worktrees_sync(watched_repo_clone.clone()) {
                let sig = serde_json::to_string(&entries).unwrap_or_default();
                if sig != last_signature {
                    last_signature = sig;
                    let _ = app.emit("rossy://worktree-changed", &entries);
                }
            }
            for _ in 0..(secs * 4) {
                if !WORKTREE_WATCHER_RUNNING.load(Ordering::SeqCst) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(250));
            }
        }
    });

    Ok(format!(
        "已开启本地 Worktree 静默监听（{}，每 {}s 检测变更）",
        watched_repo, secs
    ))
}

#[tauri::command]
fn stop_worktree_watcher() -> String {
    WORKTREE_WATCHER_RUNNING.store(false, Ordering::SeqCst);
    "已停止本地 Worktree 静默监听".into()
}

fn parse_github_repo_slug(remote_url: &str) -> Option<String> {
    let trimmed = remote_url.trim().trim_end_matches(".git");
    if let Some(idx) = trimmed.find("github.com:") {
        return Some(trimmed[(idx + "github.com:".len())..].to_string());
    }
    if let Some(idx) = trimmed.find("github.com/") {
        return Some(trimmed[(idx + "github.com/".len())..].to_string());
    }
    None
}

fn detect_github_cli_sync(force: bool) -> GitHubCliStatus {
    let cache = GH_CLI_CACHE.get_or_init(|| Mutex::new(None));
    if !force {
        if let Ok(guard) = cache.lock() {
            if let Some((ts, cached)) = guard.as_ref() {
                if ts.elapsed() < GH_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
    }

    let gh_bin = resolve_binary("gh");
    let ver = new_command(&gh_bin).arg("--version").output();
    let fresh = if ver.is_err() || !ver.as_ref().unwrap().status.success() {
        GitHubCliStatus {
            installed: false,
            authenticated: false,
            account: String::new(),
            note: "未检测到本机 gh CLI；安装 gh 并运行 gh auth login 即可零配置直连 GitHub PR/CI".into(),
        }
    } else {
        let auth = new_command(&gh_bin)
            .env_remove("GITHUB_TOKEN")
            .args(["auth", "status"])
            .output();
        match auth {
            Ok(out) if out.status.success() => {
                let combined = format!(
                    "{}\n{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                let account = combined
                    .lines()
                    .find_map(|line| {
                        let marker = "Logged in to github.com account ";
                        if let Some(idx) = line.find(marker) {
                            let rest = &line[(idx + marker.len())..];
                            return rest.split_whitespace().next().map(|s| s.to_string());
                        }
                        None
                    })
                    .unwrap_or_else(|| "github-user".into());
                GitHubCliStatus {
                    installed: true,
                    authenticated: true,
                    account: account.clone(),
                    note: format!("已通过本机 gh CLI 认证（@{}），可直接拉取私有仓 PR、CI 与 Review 状态", account),
                }
            }
            _ => GitHubCliStatus {
                installed: true,
                authenticated: false,
                account: String::new(),
                note: "已安装 gh CLI，但尚未登录；在终端运行 gh auth login 即可启用本地直连".into(),
            },
        }
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), fresh.clone()));
    }
    fresh
}

#[tauri::command]
async fn detect_github_cli(force: Option<bool>) -> GitHubCliStatus {
    let bypass = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || detect_github_cli_sync(bypass))
        .await
        .unwrap_or_else(|_| GitHubCliStatus {
            installed: false,
            authenticated: false,
            account: String::new(),
            note: "本机 gh CLI 检测异常".into(),
        })
}

#[tauri::command]
async fn scan_local_github_prs(repo_path: String) -> Result<Vec<LocalGitHubPrEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || scan_local_github_prs_sync(repo_path))
        .await
        .map_err(|e| format!("同步 GitHub PR 后台任务异常：{}", e))?
}

fn scan_local_github_prs_sync(repo_path: String) -> Result<Vec<LocalGitHubPrEntry>, String> {
    let canonical = validate_git_repo_path(&repo_path)?;
    let repo_str = canonical.to_string_lossy().to_string();
    let status = detect_github_cli_sync(false);
    if !status.installed || !status.authenticated {
        return Err(status.note);
    }

    let remote_out = new_command("git")
        .args(["-C", &repo_str, "remote", "get-url", "origin"])
        .output()
        .map_err(|e| format!("无法读取 git remote: {}", e))?;
    let remote_url = String::from_utf8_lossy(&remote_out.stdout).trim().to_string();
    let repo_slug = parse_github_repo_slug(&remote_url)
        .ok_or_else(|| format!("当前仓库 origin 不是 GitHub 地址：{}", remote_url))?;

    let gh_bin = resolve_binary("gh");
    let worktrees = scan_local_worktrees_sync(repo_str.clone())?;
    let mut results = Vec::new();

    for wt in worktrees {
        if wt.branch.is_empty() || wt.branch == "detached" {
            continue;
        }
        let pr_out = new_command(&gh_bin)
            .env_remove("GITHUB_TOKEN")
            .args([
                "pr",
                "view",
                &wt.branch,
                "--repo",
                &repo_slug,
                "--json",
                "number,title,url,state,reviewDecision,mergeable,statusCheckRollup",
            ])
            .current_dir(&repo_str)
            .output();

        let Ok(out) = pr_out else { continue };
        if !out.status.success() {
            continue;
        }
        let Ok(parsed) = serde_json::from_slice::<Value>(&out.stdout) else {
            continue;
        };

        let mut failing_checks = Vec::new();
        let mut has_pending = false;
        let mut has_checks = false;
        if let Some(arr) = parsed.get("statusCheckRollup").and_then(|v| v.as_array()) {
            for item in arr {
                has_checks = true;
                let conclusion = item
                    .get("conclusion")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_uppercase();
                let st = item
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_uppercase();
                let name = item
                    .get("name")
                    .or_else(|| item.get("context"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("CI check")
                    .to_string();
                if conclusion == "FAILURE" || conclusion == "TIMED_OUT" || conclusion == "CANCELLED" {
                    failing_checks.push(name);
                } else if st == "IN_PROGRESS" || st == "QUEUED" || st == "PENDING" || conclusion.is_empty() {
                    has_pending = true;
                }
            }
        }
        let ci_status = if !failing_checks.is_empty() {
            "failing".to_string()
        } else if has_pending {
            "pending".to_string()
        } else if has_checks {
            "passing".to_string()
        } else {
            "unknown".to_string()
        };

        let review_decision = parsed
            .get("reviewDecision")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());

        results.push(LocalGitHubPrEntry {
            repo: repo_slug.clone(),
            branch: wt.branch,
            worktree_path: wt.worktree_path,
            changed_files: wt.changed_files,
            latest_commit: wt.latest_commit,
            number: parsed.get("number").and_then(|v| v.as_i64()).unwrap_or(0),
            title: parsed
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            url: parsed
                .get("url")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            state: parsed
                .get("state")
                .and_then(|v| v.as_str())
                .unwrap_or("OPEN")
                .to_string(),
            review_decision,
            ci_status,
            mergeable: parsed
                .get("mergeable")
                .and_then(|v| v.as_str())
                .unwrap_or("UNKNOWN")
                .to_string(),
            failing_checks,
        });
    }

    Ok(results)
}

fn run_tier1_triage_heuristic(
    request_text: &str,
    member_summary: &str,
    keywords: &[String],
) -> Tier1TriageResult {
    let lower = request_text.to_lowercase();
    let hits: Vec<String> = keywords
        .iter()
        .filter(|kw| !kw.trim().is_empty() && lower.contains(&kw.to_lowercase()))
        .cloned()
        .collect();

    if hits.len() >= 2 {
        Tier1TriageResult {
            verdict: "mine".into(),
            confidence: 0.88,
            reason: format!("Tier-1 轻量初筛命中多项职责关键词（{}）", hits.join("、")),
            engine: "local_fast_manifest".into(),
        }
    } else if hits.len() == 1 {
        Tier1TriageResult {
            verdict: "unsure".into(),
            confidence: 0.62,
            reason: format!(
                "命中单个关键词 {}（{}），建议确认分工",
                hits[0], member_summary
            ),
            engine: "local_fast_manifest".into(),
        }
    } else {
        Tier1TriageResult {
            verdict: "not_mine".into(),
            confidence: 0.92,
            reason: "未命中当前成员职责关键词，静默跳过".into(),
            engine: "local_fast_manifest".into(),
        }
    }
}

async fn post_chat_completion(
    api_base_url: &str,
    model: &str,
    api_key: Option<&str>,
    messages: Value,
    max_tokens: u32,
    timeout_secs: u64,
) -> Result<String, String> {
    let base = api_base_url.trim().trim_end_matches('/');
    let mdl = model.trim();
    if mdl.is_empty() || !(base.starts_with("http://") || base.starts_with("https://")) {
        return Err("请先配置有效的模型接口地址与模型名称".into());
    }
    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{}/chat/completions", base)
    };
    let payload = json!({
        "model": mdl,
        "temperature": 0.1,
        "max_tokens": max_tokens,
        "messages": messages,
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败：{}", e))?;

    let mut req = client.post(&endpoint).json(&payload);
    if let Some(k) = api_key.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.bearer_auth(k);
    }

    let resp = req.send().await.map_err(|e| {
        if e.is_timeout() {
            format!("模型响应超时（超过 {} 秒）", timeout_secs)
        } else {
            format!("请求模型服务失败：{}", e)
        }
    })?;

    let status = resp.status();
    if !status.is_success() {
        let code = status.as_u16();
        if code == 401 || code == 403 {
            return Err(format!("模型认证失败（HTTP {}），请检查本机配置的 API Key", code));
        }
        if code == 429 {
            return Err("模型接口限流（HTTP 429），请稍后重试".into());
        }
        return Err(format!("模型接口返回错误（HTTP {}）", code));
    }

    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("解析模型响应失败：{}", e))?;
    let content = body
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "模型返回内容为空".to_string())?;
    Ok(content)
}

fn extract_json_object(raw: &str) -> Option<Value> {
    let start = raw.find('{')?;
    let end = raw.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<Value>(&raw[start..=end]).ok()
}

async fn try_tier1_llm_triage(
    request_text: &str,
    member_summary: &str,
    keywords: &[String],
    api_base_url: &str,
    model: &str,
    api_key: Option<&str>,
) -> Option<Tier1TriageResult> {
    let system_prompt = "你是 Rossy 静默归属研判器。根据成员职责与关键词判断一条未指派的协作请求是否归该成员负责。只输出严格 JSON：{\"verdict\":\"mine|not_mine|partial|unsure\",\"confidence\":0.0-1.0,\"reason\":\"30字以内中文理由\"}。";
    let user_prompt = format!(
        "成员职责：{}\n负责关键词：{}\n待研判请求：{}",
        member_summary,
        keywords.join("、"),
        request_text
    );
    let raw_content = post_chat_completion(
        api_base_url,
        model,
        api_key,
        json!([
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ]),
        160,
        8,
    )
    .await
    .ok()?;
    let parsed = extract_json_object(&raw_content)?;
    let verdict = match parsed.get("verdict").and_then(|v| v.as_str())? {
        "mine" => "mine",
        "not_mine" => "not_mine",
        "partial" => "partial",
        "unsure" => "unsure",
        _ => return None,
    };
    let confidence = parsed
        .get("confidence")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite())
        .map(|n| n.clamp(0.05, 0.99))
        .unwrap_or(0.65);
    let reason = parsed
        .get("reason")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Tier-1 轻量模型研判完成")
        .to_string();

    Some(Tier1TriageResult {
        verdict: verdict.into(),
        confidence,
        reason,
        engine: format!("llm:{}", model.trim()),
    })
}

fn load_secret_token_sync(key: &str) -> Result<Option<String>, String> {
    let account = sanitize_secret_key(key)?;
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("/usr/bin/security")
            .args([
                "find-generic-password",
                "-s",
                KEYCHAIN_SERVICE,
                "-a",
                &account,
                "-w",
            ])
            .output()
            .map_err(|e| format!("读取 macOS 钥匙串失败：{}", e))?;
        if out.status.success() {
            let token = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Ok(if token.is_empty() { None } else { Some(token) })
        } else {
            Ok(None)
        }
    }
    #[cfg(target_os = "windows")]
    {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &account)
            .map_err(|e| format!("读取 Windows 凭据管理器失败：{}", e))?;
        match entry.get_password() {
            Ok(token) => {
                let trimmed = token.trim().to_string();
                Ok(if trimmed.is_empty() { None } else { Some(trimmed) })
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("读取 Windows 凭据管理器失败：{}", e)),
        }
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = account;
        Ok(None)
    }
}

#[tauri::command]
async fn run_tier1_triage(
    request_text: String,
    member_summary: String,
    keywords: Vec<String>,
    api_base_url: Option<String>,
    model: Option<String>,
    api_key: Option<String>,
) -> Tier1TriageResult {
    let effective_key = api_key
        .filter(|k| !k.trim().is_empty())
        .or_else(|| load_secret_token_sync("tier1_api_key").ok().flatten());
    if let (Some(base), Some(mdl)) = (api_base_url.as_deref(), model.as_deref()) {
        if let Some(llm_res) = try_tier1_llm_triage(
            &request_text,
            &member_summary,
            &keywords,
            base,
            mdl,
            effective_key.as_deref(),
        )
        .await
        {
            return llm_res;
        }
    }
    run_tier1_triage_heuristic(&request_text, &member_summary, &keywords)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParsedGraphTier1Result {
    summary: String,
    ops: Vec<Value>,
    per_op_confidence: Vec<f64>,
    truncated: bool,
    original_length: usize,
    used_length: usize,
    engine: String,
}

fn truncate_utf8_chars(text: &str, max_chars: usize) -> (String, bool, usize, usize) {
    let original_len = text.chars().count();
    if original_len <= max_chars {
        return (text.to_string(), false, original_len, original_len);
    }
    let truncated_str: String = text.chars().take(max_chars).collect();
    (truncated_str, true, original_len, max_chars)
}

fn build_graph_ops_from_llm_json(parsed: &Value) -> Result<(String, Vec<Value>, Vec<f64>), String> {
    let summary = parsed
        .get("summary")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("文档语义建图提案")
        .chars()
        .take(120)
        .collect::<String>();

    let raw_nodes = parsed
        .get("nodes")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "模型返回中缺少 nodes 数组".to_string())?;

    let mut ops: Vec<Value> = Vec::new();
    let mut confs: Vec<f64> = Vec::new();
    let mut valid_temp_ids: Vec<String> = Vec::new();

    for (idx, item) in raw_nodes.iter().take(10).enumerate() {
        let title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        if title.is_empty() {
            continue;
        }
        let temp_id = item
            .get("tempId")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .unwrap_or_else(|| format!("tmp_{}", idx + 1));
        if valid_temp_ids.contains(&temp_id) {
            continue;
        }
        valid_temp_ids.push(temp_id.clone());

        let track = match item.get("track").and_then(|v| v.as_str()) {
            Some("engineering") => "engineering",
            _ => "general",
        };
        let priority = match item.get("priority").and_then(|v| v.as_str()) {
            Some("P0") => "P0",
            Some("P1") => "P1",
            Some("P3") => "P3",
            _ => "P2",
        };
        let desc = item
            .get("description")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .unwrap_or("");
        let quote = item
            .get("quote")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let reuse = item
            .get("reuseExistingNodeId")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let owners: Vec<String> = item
            .get("suggestedOwnerMemberIds")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        let conf = item
            .get("confidence")
            .and_then(|v| v.as_f64())
            .filter(|n| n.is_finite())
            .map(|n| n.clamp(0.1, 0.99))
            .unwrap_or(0.85);

        let mut obj = json!({
            "op": "add_node",
            "tempId": temp_id,
            "title": title,
            "description": desc,
            "track": track,
            "priority": priority,
            "suggestedOwnerMemberIds": owners,
        });
        if let Some(q) = quote {
            obj["quote"] = json!(q);
        }
        if let Some(r) = reuse {
            obj["reuseExistingNodeId"] = json!(r);
        }
        ops.push(obj);
        confs.push(conf);
    }

    if let Some(raw_edges) = parsed.get("edges").and_then(|v| v.as_array()) {
        for edge in raw_edges.iter().take(14) {
            if ops.len() >= 24 {
                break;
            }
            let from_ref = edge.get("fromRef").and_then(|v| v.as_str()).map(str::trim).unwrap_or("");
            let to_ref = edge.get("toRef").and_then(|v| v.as_str()).map(str::trim).unwrap_or("");
            if from_ref.is_empty() || to_ref.is_empty() || from_ref == to_ref {
                continue;
            }
            let quote = edge
                .get("quote")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let conf = edge
                .get("confidence")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite())
                .map(|n| n.clamp(0.1, 0.99))
                .unwrap_or(0.75);
            let raw_kind = edge.get("kind").and_then(|v| v.as_str()).unwrap_or("related");
            let kind = if raw_kind == "blocks" && quote.is_some() && conf >= 0.75 {
                "blocks"
            } else {
                "related"
            };
            let reason = edge
                .get("reason")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("语义依赖关系");
            let mut obj = json!({
                "op": "add_edge",
                "fromRef": from_ref,
                "toRef": to_ref,
                "kind": kind,
                "reason": reason,
            });
            if let Some(q) = quote {
                obj["quote"] = json!(q);
            }
            ops.push(obj);
            confs.push(conf);
        }
    }

    if ops.is_empty() {
        return Err("未能从文本中提取出有效交付物节点".into());
    }
    Ok((summary, ops, confs))
}

#[tauri::command]
async fn parse_workflow_graph_tier1(
    request_id: String,
    source_text: String,
    existing_nodes_json: String,
    members_json: String,
    api_base_url: String,
    model: String,
    api_key: Option<String>,
) -> Result<ParsedGraphTier1Result, String> {
    let effective_key = api_key
        .filter(|k| !k.trim().is_empty())
        .or_else(|| load_secret_token_sync("tier1_api_key").ok().flatten());
    let (clean_text, truncated, original_length, used_length) =
        truncate_utf8_chars(source_text.trim(), 12_000);
    if clean_text.is_empty() {
        return Err("请输入需求或会议纪要文本".into());
    }

    let system_prompt = concat!(
        "你是 Rossy 双轨项目工作流拆图器。按两步思考并只输出严格 JSON：\n",
        "1) 提取 2–10 个交付物级节点（engineering=代码/接口/客户端，general=产品/设计/调研/运营/文案），已有相近节点优先填 reuseExistingNodeId；\n",
        "2) 仅在原文存在明确先后依赖时输出 kind=\"blocks\" 且必须填原文片段 quote；不确定的关系一律输出 kind=\"related\"。\n",
        "严格输出格式：{\"summary\":\"30字内摘要\",\"nodes\":[{\"tempId\":\"tmp_1\",\"title\":\"...\",\"description\":\"...\",\"track\":\"engineering|general\",\"priority\":\"P0|P1|P2|P3\",\"suggestedOwnerMemberIds\":[\"...\"],\"reuseExistingNodeId\":\"\",\"quote\":\"原文片段\",\"confidence\":0.88}],\"edges\":[{\"fromRef\":\"tmp_1或已有nodeId\",\"toRef\":\"tmp_2或已有nodeId\",\"kind\":\"blocks|related\",\"reason\":\"简短原因\",\"quote\":\"原文片段\",\"confidence\":0.88}]}"
    );
    let user_prompt = format!(
        "团队成员（id/名字/职责）：\n{}\n\n已有节点（最多120个）：\n{}\n\n待拆解文本：\n{}",
        members_json, existing_nodes_json, clean_text
    );

    let base_owned = api_base_url.clone();
    let model_owned = model.clone();
    let req_id_key = request_id.clone();

    let handle = tauri::async_runtime::spawn(async move {
        let messages = json!([
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ]);
        let mut last_err = String::from("JSON 解析失败");
        for attempt in 0..2 {
            let prompt_msgs = if attempt == 0 {
                messages.clone()
            } else {
                json!([
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": format!("{}\n\n上次输出不是有效 JSON，请仅输出一个合法 JSON 对象，不要包含解释文字。", user_prompt) }
                ])
            };
            let raw = post_chat_completion(
                &base_owned,
                &model_owned,
                effective_key.as_deref(),
                prompt_msgs,
                2400,
                60,
            )
            .await?;
            if let Some(parsed) = extract_json_object(&raw) {
                match build_graph_ops_from_llm_json(&parsed) {
                    Ok((summary, ops, per_op_confidence)) => {
                        return Ok(ParsedGraphTier1Result {
                            summary,
                            ops,
                            per_op_confidence,
                            truncated,
                            original_length,
                            used_length,
                            engine: format!("llm:{}", model_owned.trim()),
                        });
                    }
                    Err(e) => last_err = e,
                }
            }
        }
        Err(format!("模型返回格式解析失败（{}），建议改用离线切分或交给私人 Agent", last_err))
    });

    {
        let abort_h = handle.inner().abort_handle();
        let map = ACTIVE_LLM_ABORTS.get_or_init(|| Mutex::new(HashMap::new()));
        if let Ok(mut guard) = map.lock() {
            guard.insert(req_id_key.clone(), Box::new(move || abort_h.abort()));
        }
    }

    let joined = handle.await;
    {
        if let Some(map) = ACTIVE_LLM_ABORTS.get() {
            if let Ok(mut guard) = map.lock() {
                guard.remove(&req_id_key);
            }
        }
    }

    match joined {
        Ok(res) => res,
        Err(_) => Err("已取消本次语义拆图".into()),
    }
}

#[tauri::command]
fn cancel_workflow_graph_parse(request_id: String) -> bool {
    if let Some(map) = ACTIVE_LLM_ABORTS.get() {
        if let Ok(mut guard) = map.lock() {
            if let Some(abort_fn) = guard.remove(&request_id) {
                abort_fn();
                return true;
            }
        }
    }
    false
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SemanticPredecessorItem {
    node_id: String,
    reason: String,
    confidence: String,
    score: f64,
}

#[tauri::command]
async fn infer_semantic_predecessors_tier1(
    draft_text: String,
    candidate_nodes_json: String,
    api_base_url: String,
    model: String,
    api_key: Option<String>,
) -> Vec<SemanticPredecessorItem> {
    let trimmed = draft_text.trim();
    if trimmed.len() < 4 {
        return Vec::new();
    }
    let effective_key = api_key
        .filter(|k| !k.trim().is_empty())
        .or_else(|| load_secret_token_sync("tier1_api_key").ok().flatten());
    let system_prompt = "你是 Rossy 工作流隐式前置依赖推断器。判断新节点在业务逻辑上是否必须等待候选节点中的某 1–2 个先完成。如果没有明确依赖请返回空数组。只输出严格 JSON：{\"suggestions\":[{\"nodeId\":\"...\",\"reason\":\"20字内中文原因\",\"score\":0.75}]}。";
    let user_prompt = format!(
        "候选节点（最多40个）：\n{}\n\n新建节点描述：\n{}",
        candidate_nodes_json, trimmed
    );
    let Ok(raw) = post_chat_completion(
        &api_base_url,
        &model,
        effective_key.as_deref(),
        json!([
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ]),
        400,
        10,
    )
    .await
    else {
        return Vec::new();
    };
    let Some(parsed) = extract_json_object(&raw) else {
        return Vec::new();
    };
    let Some(arr) = parsed.get("suggestions").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .take(2)
        .filter_map(|item| {
            let node_id = item.get("nodeId").and_then(|v| v.as_str())?.trim().to_string();
            if node_id.is_empty() {
                return None;
            }
            let score = item
                .get("score")
                .and_then(|v| v.as_f64())
                .filter(|n| n.is_finite())
                .unwrap_or(0.68)
                .clamp(0.4, 0.95);
            let reason = item
                .get("reason")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("语义推断可能存在前置顺序")
                .to_string();
            Some(SemanticPredecessorItem {
                node_id,
                reason,
                confidence: if score >= 0.8 { "high".into() } else { "medium".into() },
                score,
            })
        })
        .collect()
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionRunnerInfo {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub binary_path: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionStartResponse {
    pub run_id: String,
    pub runner: String,
    pub mode: String,
    pub branch: Option<String>,
    pub worktree_path: Option<String>,
    pub working_dir: String,
}

fn sanitize_slug(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    let collapsed: String = trimmed
        .split('-')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    if collapsed.is_empty() {
        "task".to_string()
    } else {
        collapsed.chars().take(28).collect()
    }
}

fn register_active_pid(run_id: &str, pid: u32) {
    let map = ACTIVE_EXECUTION_PIDS.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = map.lock() {
        guard.insert(run_id.to_string(), pid);
    }
}

fn unregister_active_pid(run_id: &str) {
    if let Some(map) = ACTIVE_EXECUTION_PIDS.get() {
        if let Ok(mut guard) = map.lock() {
            guard.remove(run_id);
        }
    }
}

fn is_binary_available(name: &str) -> (bool, String) {
    let resolved = resolve_binary(name);
    if resolved.exists() {
        return (true, resolved.display().to_string());
    }
    #[cfg(windows)]
    {
        if let Ok(o) = new_command("where").arg(name).output() {
            if o.status.success() {
                let stdout = String::from_utf8_lossy(&o.stdout);
                let lines: Vec<&str> = stdout
                    .lines()
                    .map(|l| l.trim())
                    .filter(|l| !l.is_empty())
                    .collect();
                let preferred = lines
                    .iter()
                    .find(|l| {
                        let lower = l.to_ascii_lowercase();
                        lower.ends_with(".exe")
                            || lower.ends_with(".cmd")
                            || lower.ends_with(".bat")
                    })
                    .or_else(|| lines.first());
                if let Some(p) = preferred {
                    return (true, (*p).to_string());
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        let check = new_command("/usr/bin/which").arg(name).output().ok();
        if let Some(o) = check {
            if o.status.success() {
                let p = String::from_utf8_lossy(&o.stdout).trim().to_string();
                if !p.is_empty() {
                    return (true, p);
                }
            }
        }
    }
    (false, String::new())
}

#[tauri::command]
async fn detect_execution_runners() -> Vec<ExecutionRunnerInfo> {
    tauri::async_runtime::spawn_blocking(|| {
        let (has_agy, agy_path) = is_binary_available("agy");
        let (has_codex, codex_path) = is_binary_available("codex");
        let (has_claude, claude_path) = is_binary_available("claude");
        let (has_git, git_path) = is_binary_available("git");
        let (has_gh, gh_path) = is_binary_available("gh");
        vec![
            ExecutionRunnerInfo {
                id: "agy".into(),
                label: "Antigravity CLI (agy -p)".into(),
                installed: has_agy,
                binary_path: agy_path,
            },
            ExecutionRunnerInfo {
                id: "codex".into(),
                label: "Codex CLI (codex exec)".into(),
                installed: has_codex,
                binary_path: codex_path,
            },
            ExecutionRunnerInfo {
                id: "claude".into(),
                label: "Claude Code (claude -p)".into(),
                installed: has_claude,
                binary_path: claude_path,
            },
            ExecutionRunnerInfo {
                id: "git".into(),
                label: "Git Worktree".into(),
                installed: has_git,
                binary_path: git_path,
            },
            ExecutionRunnerInfo {
                id: "gh".into(),
                label: "GitHub CLI".into(),
                installed: has_gh,
                binary_path: gh_path,
            },
        ]
    })
    .await
    .unwrap_or_default()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReadonlyEvalResult {
    ok: bool,
    runner: String,
    output: String,
    stderr: String,
    duration_ms: u64,
    dirty_workspace_detected: bool,
    error: Option<String>,
}

fn build_readonly_eval_args(runner: &str, prompt: &str, repo_path: &Path) -> Vec<String> {
    match runner {
        "codex" => vec![
            "exec".into(),
            "--sandbox".into(),
            "read-only".into(),
            "--skip-git-repo-check".into(),
            "-C".into(),
            repo_path.to_string_lossy().to_string(),
            prompt.into(),
        ],
        "claude" | "claude_code" => vec![
            "-p".into(),
            "--permission-mode".into(),
            "plan".into(),
            "--allowedTools".into(),
            "Read,Grep,Glob,LS".into(),
            prompt.into(),
        ],
        _ => vec!["-p".into(), prompt.into()],
    }
}

fn capture_git_porcelain(repo_path: &Path) -> String {
    new_command("git")
        .args(["-C", &repo_path.to_string_lossy(), "status", "--porcelain"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default()
}

fn detect_dirty_workspace_delta(before_status: &str, after_status: &str) -> bool {
    before_status.trim() != after_status.trim()
}

fn truncate_utf8_bytes(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_string()
}

#[tauri::command]
async fn run_readonly_agent_eval(
    runner: String,
    prompt: String,
    repo_path: String,
    timeout_seconds: Option<u64>,
    custom_binary_path: Option<String>,
) -> Result<ReadonlyEvalResult, String> {
    let clean_prompt = prompt.trim().to_string();
    if clean_prompt.is_empty() {
        return Err("缺少评估提示词".into());
    }
    let canonical_repo = validate_git_repo_path(&repo_path)?;
    let timeout_sec = timeout_seconds.unwrap_or(60).clamp(15, 120);

    tauri::async_runtime::spawn_blocking(move || {
        let started = std::time::Instant::now();
        let (chosen_runner, runner_bin) = if let Some(custom) = custom_binary_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && Path::new(s).exists())
        {
            let norm = match runner.as_str() {
                "codex" | "claude" | "claude_code" | "agy" | "antigravity" => runner.clone(),
                _ => "codex".to_string(),
            };
            (norm, custom.to_string())
        } else {
            match runner.as_str() {
                "codex" => {
                    let (ok, p) = is_binary_available("codex");
                    if !ok {
                        return Err("未检测到本机 Codex CLI (codex)".into());
                    }
                    ("codex".to_string(), p)
                }
                "claude" | "claude_code" => {
                    let (ok, p) = is_binary_available("claude");
                    if !ok {
                        return Err("未检测到本机 Claude Code CLI (claude)".into());
                    }
                    ("claude".to_string(), p)
                }
                "agy" | "antigravity" => {
                    let (ok, p) = is_binary_available("agy");
                    if !ok {
                        return Err("未检测到本机 Antigravity CLI (agy)".into());
                    }
                    ("agy".to_string(), p)
                }
                _ => {
                    let (has_codex, codex_p) = is_binary_available("codex");
                    if has_codex {
                        ("codex".to_string(), codex_p)
                    } else {
                        let (has_claude, claude_p) = is_binary_available("claude");
                        if has_claude {
                            ("claude".to_string(), claude_p)
                        } else {
                            let (has_agy, agy_p) = is_binary_available("agy");
                            if has_agy {
                                ("agy".to_string(), agy_p)
                            } else {
                                return Err("本机未检测到 codex、claude 或 agy CLI".into());
                            }
                        }
                    }
                }
            }
        };

        let before_status = capture_git_porcelain(&canonical_repo);
        let args = build_readonly_eval_args(&chosen_runner, &clean_prompt, &canonical_repo);
        let mut cmd = new_command(&runner_bin);
        cmd.args(&args)
            .current_dir(&canonical_repo)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("启动只读评估进程 {} 失败：{}", chosen_runner, e))?;

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(timeout_sec);
        let mut timed_out = false;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {
                    if std::time::Instant::now() >= deadline {
                        timed_out = true;
                        let _ = child.kill();
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                Err(_) => break,
            }
        }

        let output_res = child.wait_with_output();
        let after_status = capture_git_porcelain(&canonical_repo);
        let dirty = detect_dirty_workspace_delta(&before_status, &after_status);
        let duration_ms = started.elapsed().as_millis() as u64;

        let (stdout_str, stderr_str, exit_ok) = match output_res {
            Ok(out) => (
                truncate_utf8_bytes(&String::from_utf8_lossy(&out.stdout), 32 * 1024),
                truncate_utf8_bytes(&String::from_utf8_lossy(&out.stderr), 8 * 1024),
                out.status.success(),
            ),
            Err(e) => (String::new(), format!("读取输出失败：{}", e), false),
        };

        if dirty {
            return Ok(ReadonlyEvalResult {
                ok: false,
                runner: chosen_runner,
                output: String::new(),
                stderr: stderr_str,
                duration_ms,
                dirty_workspace_detected: true,
                error: Some("安全拦截：检测到只读评估期间工作区出现未授权改动，已中止提交并建议暂停自动响应".into()),
            });
        }

        if timed_out {
            return Ok(ReadonlyEvalResult {
                ok: false,
                runner: chosen_runner,
                output: stdout_str,
                stderr: stderr_str,
                duration_ms,
                dirty_workspace_detected: false,
                error: Some(format!("只读评估超过 {} 秒超时已自动终止", timeout_sec)),
            });
        }

        Ok(ReadonlyEvalResult {
            ok: exit_ok && !stdout_str.trim().is_empty(),
            runner: chosen_runner,
            output: stdout_str,
            stderr: stderr_str,
            duration_ms,
            dirty_workspace_detected: false,
            error: if exit_ok {
                None
            } else {
                Some("只读评估进程返回非零退出码".into())
            },
        })
    })
    .await
    .map_err(|e| format!("后台只读评估线程异常：{}", e))?
}

#[tauri::command]
async fn queue_codex_session(
    thread_id: String,
    message: String,
    cwd: Option<String>,
) -> Result<String, String> {
    let clean_thread = thread_id.trim().to_string();
    let clean_msg = message.trim().to_string();
    if clean_thread.is_empty() || clean_msg.is_empty() {
        return Err("缺少 Codex 会话 ID 或待投递消息".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let (has_codex, codex_bin) = is_binary_available("codex");
        if !has_codex {
            return Err("未检测到本机 Codex CLI（codex）".into());
        }
        let mut cmd = new_command(&codex_bin);
        cmd.args(["queue", "--thread", &clean_thread, "--message", &clean_msg, "--resume"]);
        if let Some(dir) = cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            cmd.args(["--cd", dir]);
        }
        let out = cmd.output().map_err(|e| format!("执行 codex queue 失败：{}", e))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "投递到 Codex 会话失败".into()
            } else {
                stderr
            });
        }
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    })
    .await
    .map_err(|e| format!("后台任务失败：{}", e))?
}

fn ensure_worktree_excluded(repo_root: &Path) {
    let exclude = repo_root.join(".git").join("info").join("exclude");
    if exclude.exists() {
        if let Ok(content) = fs::read_to_string(&exclude) {
            if !content.contains(".rossy-worktrees") {
                let mut next = content;
                if !next.ends_with('\n') {
                    next.push('\n');
                }
                next.push_str(".rossy-worktrees/\n");
                let _ = fs::write(&exclude, next);
            }
        }
    }
}

#[tauri::command]
async fn start_agent_execution(
    app: AppHandle,
    run_id: String,
    mode: String,
    runner: String,
    prompt: String,
    repo_path: Option<String>,
    node_slug: Option<String>,
) -> Result<ExecutionStartResponse, String> {
    let clean_run_id = sanitize_secret_key(&run_id)?;
    let slug = sanitize_slug(node_slug.as_deref().unwrap_or("task"));
    let short_id: String = clean_run_id
        .chars()
        .rev()
        .take(6)
        .collect::<String>()
        .chars()
        .rev()
        .collect();

    let (chosen_runner, runner_bin) = match runner.as_str() {
        "agy" | "antigravity" => {
            let (ok, p) = is_binary_available("agy");
            if !ok {
                return Err("未检测到本机 Antigravity CLI（agy），请先安装或改选 Codex / Claude".into());
            }
            ("agy".to_string(), p)
        }
        "claude" | "claude_code" => {
            let (ok, p) = is_binary_available("claude");
            if !ok {
                return Err("未检测到本机 Claude Code CLI（claude），请先安装或改选 Codex CLI".into());
            }
            ("claude".to_string(), p)
        }
        "codex" => {
            let (ok, p) = is_binary_available("codex");
            if !ok {
                return Err("未检测到本机 Codex CLI（codex），请先安装或改选 Claude Code".into());
            }
            ("codex".to_string(), p)
        }
        _ => {
            let (has_codex, codex_p) = is_binary_available("codex");
            if has_codex {
                ("codex".to_string(), codex_p)
            } else {
                let (has_agy, agy_p) = is_binary_available("agy");
                if has_agy {
                    ("agy".to_string(), agy_p)
                } else {
                    let (has_claude, claude_p) = is_binary_available("claude");
                    if has_claude {
                        ("claude".to_string(), claude_p)
                    } else {
                        return Err("本机未检测到 codex、agy 或 claude CLI，无法拉起本地执行".into());
                    }
                }
            }
        }
    };

    let (work_dir, branch_opt, worktree_opt, repo_name_opt) = if mode == "engineering_worktree" {
        let raw_repo = repo_path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "研发模式需要先填写本机 Git 仓库绝对路径".to_string())?;
        let canonical_repo = validate_git_repo_path(raw_repo)?;
        ensure_worktree_excluded(&canonical_repo);
        let wt_parent = canonical_repo.join(".rossy-worktrees");
        fs::create_dir_all(&wt_parent).map_err(|e| format!("无法创建 worktree 目录：{}", e))?;
        let branch_name = format!("rossy/{}-{}", slug, short_id);
        let wt_dir = wt_parent.join(format!("{}-{}", slug, short_id));
        if !wt_dir.exists() {
            let out = new_command("git")
                .args([
                    "-C",
                    &canonical_repo.to_string_lossy(),
                    "worktree",
                    "add",
                    "-b",
                    &branch_name,
                    &wt_dir.to_string_lossy(),
                    "HEAD",
                ])
                .output()
                .map_err(|e| format!("执行 git worktree add 失败：{}", e))?;
            if !out.status.success() {
                let err_msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(format!("创建隔离分支失败：{}", err_msg));
            }
        }
        let repo_name = canonical_repo
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("local-repo")
            .to_string();
        (
            wt_dir.clone(),
            Some(branch_name),
            Some(wt_dir.display().to_string()),
            Some(repo_name),
        )
    } else {
        let home = dirs::home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?;
        let run_dir = home
            .join(".rossy")
            .join("runs")
            .join(format!("{}-{}", slug, short_id));
        fs::create_dir_all(&run_dir).map_err(|e| format!("创建任务工作目录失败：{}", e))?;
        (run_dir, None, None, None)
    };

    let response = ExecutionStartResponse {
        run_id: clean_run_id.clone(),
        runner: chosen_runner.clone(),
        mode: mode.clone(),
        branch: branch_opt.clone(),
        worktree_path: worktree_opt.clone(),
        working_dir: work_dir.display().to_string(),
    };

    let app_clone = app.clone();
    std::thread::spawn(move || {
        let full_prompt = if mode == "general_task" {
            format!(
                "{}\n\n请将最终交付文档（Markdown 格式）写入当前目录的 deliverable.md，并在输出末尾给出简洁的完成摘要。",
                prompt
            )
        } else {
            prompt
        };

        let mut cmd = new_command(&runner_bin);
        if chosen_runner == "codex" {
            cmd.args(["exec", "--skip-git-repo-check", &full_prompt]);
        } else if chosen_runner == "agy" {
            cmd.args(["-p", &full_prompt]);
        } else {
            cmd.args(["-p", &full_prompt]);
        }
        cmd.current_dir(&work_dir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let _ = app_clone.emit(
            "rossy://run-log",
            json!({
                "runId": clean_run_id,
                "chunk": format!("[rossy] 已在 {} 启动 {} 执行任务…\n", work_dir.display(), chosen_runner)
            }),
        );

        let spawned = cmd.spawn();
        let mut child = match spawned {
            Ok(c) => c,
            Err(e) => {
                let _ = app_clone.emit(
                    "rossy://run-finished",
                    json!({
                        "runId": clean_run_id,
                        "ok": false,
                        "error": format!("启动执行进程失败：{}", e),
                        "branch": branch_opt,
                        "worktreePath": worktree_opt,
                        "repoName": repo_name_opt
                    }),
                );
                return;
            }
        };

        register_active_pid(&clean_run_id, child.id());

        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let mut collected = String::new();

        let app_err = app_clone.clone();
        let run_id_err = clean_run_id.clone();
        let err_handle = std::thread::spawn(move || {
            let mut err_buf = String::new();
            if let Some(se) = stderr {
                let reader = BufReader::new(se);
                for line in reader.lines().map_while(Result::ok) {
                    err_buf.push_str(&line);
                    err_buf.push('\n');
                    let _ = app_err.emit(
                        "rossy://run-log",
                        json!({ "runId": run_id_err, "chunk": format!("{}\n", line) }),
                    );
                }
            }
            err_buf
        });

        if let Some(so) = stdout {
            let reader = BufReader::new(so);
            for line in reader.lines().map_while(Result::ok) {
                collected.push_str(&line);
                collected.push('\n');
                let _ = app_clone.emit(
                    "rossy://run-log",
                    json!({ "runId": clean_run_id, "chunk": format!("{}\n", line) }),
                );
            }
        }

        let stderr_text = err_handle.join().unwrap_or_default();
        let status = child.wait();
        unregister_active_pid(&clean_run_id);

        let (ok, exit_code) = match status {
            Ok(s) => (s.success(), s.code().unwrap_or(-1)),
            Err(_) => (false, -1),
        };

        // Scan worktree changes if engineering mode
        let mut changed_files: Vec<String> = Vec::new();
        let mut latest_commit = String::new();
        if mode == "engineering_worktree" {
            changed_files = git_changed_paths(&work_dir);
            if let Ok(c_out) = new_command("git")
                .args(["-C", &work_dir.to_string_lossy(), "log", "-1", "--oneline"])
                .output()
            {
                latest_commit = String::from_utf8_lossy(&c_out.stdout).trim().to_string();
            }
        }

        // For non-dev track, ensure deliverable.md exists if agent only printed markdown to stdout
        let mut deliverable_path: Option<String> = None;
        let mut deliverable_content: Option<String> = None;
        if mode == "general_task" {
            let deliv = work_dir.join("deliverable.md");
            if deliv.exists() {
                if let Ok(text) = fs::read_to_string(&deliv) {
                    deliverable_path = Some(deliv.display().to_string());
                    deliverable_content = Some(text.chars().take(32000).collect());
                }
            } else if ok && !collected.trim().is_empty() {
                let _ = fs::write(&deliv, &collected);
                deliverable_path = Some(deliv.display().to_string());
                deliverable_content = Some(collected.chars().take(32000).collect());
            }
        }

        let summary_tail: String = collected
            .lines()
            .rev()
            .filter(|l| !l.trim().is_empty())
            .take(4)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");

        let _ = app_clone.emit(
            "rossy://run-finished",
            json!({
                "runId": clean_run_id,
                "ok": ok,
                "exitCode": exit_code,
                "branch": branch_opt,
                "worktreePath": worktree_opt,
                "repoName": repo_name_opt,
                "changedFiles": changed_files,
                "latestCommit": latest_commit,
                "outputText": summary_tail,
                "deliverablePath": deliverable_path,
                "deliverableContent": deliverable_content,
                "error": if ok { Value::Null } else { Value::String(stderr_text.chars().take(600).collect()) }
            }),
        );
    });

    Ok(response)
}

#[tauri::command]
fn cancel_agent_execution(run_id: String) -> Result<bool, String> {
    let clean_run_id = sanitize_secret_key(&run_id)?;
    let pid_opt = ACTIVE_EXECUTION_PIDS
        .get()
        .and_then(|m| m.lock().ok().and_then(|mut g| g.remove(&clean_run_id)));
    if let Some(pid) = pid_opt {
        #[cfg(unix)]
        {
            let _ = new_command("/bin/kill")
                .args(["-TERM", &pid.to_string()])
                .status();
        }
        #[cfg(windows)]
        {
            let _ = new_command("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .status();
        }
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
async fn save_secret_token(key: String, value: String) -> Result<bool, String> {
    let account = sanitize_secret_key(&key)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let out = Command::new("/usr/bin/security")
                .args([
                    "add-generic-password",
                    "-s",
                    KEYCHAIN_SERVICE,
                    "-a",
                    &account,
                    "-w",
                    &value,
                    "-U",
                ])
                .output()
                .map_err(|e| format!("写入 macOS 钥匙串失败：{}", e))?;
            if out.status.success() {
                Ok(true)
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
            }
        }
        #[cfg(target_os = "windows")]
        {
            let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &account)
                .map_err(|e| format!("写入 Windows 凭据管理器失败：{}", e))?;
            entry
                .set_password(&value)
                .map_err(|e| format!("写入 Windows 凭据管理器失败：{}", e))?;
            Ok(true)
        }
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            let _ = (account, value);
            Ok(false)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn load_secret_token(key: String) -> Result<Option<String>, String> {
    let account = sanitize_secret_key(&key)?;
    tauri::async_runtime::spawn_blocking(move || load_secret_token_sync(&account))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn delete_secret_token(key: String) -> Result<bool, String> {
    let account = sanitize_secret_key(&key)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let out = Command::new("/usr/bin/security")
                .args([
                    "delete-generic-password",
                    "-s",
                    KEYCHAIN_SERVICE,
                    "-a",
                    &account,
                ])
                .output()
                .map_err(|e| format!("清理 macOS 钥匙串失败：{}", e))?;
            Ok(out.status.success())
        }
        #[cfg(target_os = "windows")]
        {
            let entry = keyring::Entry::new(KEYCHAIN_SERVICE, &account)
                .map_err(|e| format!("清理 Windows 凭据管理器失败：{}", e))?;
            match entry.delete_credential() {
                Ok(()) => Ok(true),
                Err(keyring::Error::NoEntry) => Ok(false),
                Err(e) => Err(format!("清理 Windows 凭据管理器失败：{}", e)),
            }
        }
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        {
            let _ = account;
            Ok(false)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err("安全拦截：仅允许通过系统浏览器打开 http(s) 链接".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        let status = Command::new("/usr/bin/open").arg(&trimmed).status();
        #[cfg(target_os = "windows")]
        let status = new_command("rundll32")
            .args(["url.dll,FileProtocolHandler", &trimmed])
            .status();
        #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
        let status = Command::new("xdg-open").arg(&trimmed).status();
        status
            .map_err(|e| format!("无法打开外部链接：{}", e))
            .and_then(|s| if s.success() { Ok(()) } else { Err("外部浏览器打开失败".into()) })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let show_i = MenuItem::with_id(app, "show", "打开 Rossy", true, None::<&str>)?;
            let hide_i = MenuItem::with_id(app, "hide", "隐藏到托盘", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "退出 Rossy", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &hide_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Rossy")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "hide" => {
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.hide();
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _tray = tray_builder.build(app)?;

            // Auto-ensure local Rossy Sync Server is running and up to date when running from a dev checkout.
            #[cfg(unix)]
            if let Some(root) = rossy_workspace_root() {
                let launcher = root.join("start-rossy.command");
                if launcher.exists() {
                    std::thread::spawn(move || {
                        let _ = new_command("/bin/bash")
                            .arg(&launcher)
                            .arg("--server-only")
                            .current_dir(&root)
                            .output();
                    });
                }
            }

            // Pre-warm gh CLI status cache in background so opening "分支和冲突" is instantaneous.
            std::thread::spawn(|| {
                let _ = detect_github_cli_sync(false);
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            detect_local_agents,
            get_mcp_bundle_info,
            install_agent_bridge,
            scan_local_worktrees,
            send_desktop_notification,
            start_local_sync_server,
            start_worktree_watcher,
            stop_worktree_watcher,
            detect_github_cli,
            scan_local_github_prs,
            run_tier1_triage,
            parse_workflow_graph_tier1,
            cancel_workflow_graph_parse,
            infer_semantic_predecessors_tier1,
            detect_execution_runners,
            start_agent_execution,
            cancel_agent_execution,
            queue_codex_session,
            run_readonly_agent_eval,
            save_secret_token,
            load_secret_token,
            delete_secret_token,
            open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rossy desktop application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_status_preserves_literal_names_and_both_sides_of_renames() {
        let status = " M 邀请说明.md\0R  new title.txt\0old.txt\0C  copy.txt\0original.txt\0?? a\nb\0";
        assert_eq!(
            changed_paths_from_status(status.as_bytes()),
            ["邀请说明.md", "new title.txt", "old.txt", "copy.txt", "a\nb"]
        );
    }

    #[test]
    fn codex_toml_roundtrips_paths_quotes_and_preserves_custom_tables() {
        let win_path = r#"C:\Program Files\nodejs\node.exe"#;
        let original = "[mcp_servers . \"rossy\"] # old\ncustom = true\n[mcp_servers.'rossy'.env]\nEXTRA = 'keep'\n[mcp_servers.calendar] # keep\ncommand = 'calendar'\n";
        assert!(has_codex_rossy_config(original));
        assert!(!has_codex_rossy_config(
            "# [mcp_servers.rossy]\n[mcp_servers.rossy_other]"
        ));
        let once = merge_codex_config_toml_content(original, win_path, "a\"b\nc", "url", "id", "t")
            .unwrap();
        let twice =
            merge_codex_config_toml_content(&once, win_path, "a\"b\nc", "url", "id", "t2").unwrap();
        let parsed = twice.parse::<toml_edit::DocumentMut>().unwrap();
        let servers = &parsed["mcp_servers"];
        assert_eq!(servers["rossy"]["command"].as_str(), Some(win_path));
        assert_eq!(servers["rossy"]["args"][0].as_str(), Some("a\"b\nc"));
        assert_eq!(
            servers["rossy"]["env"]["ROSSY_AGENT_TOKEN"].as_str(),
            Some("t2")
        );
        assert_eq!(servers["rossy"]["env"]["EXTRA"].as_str(), Some("keep"));
        assert_eq!(servers["rossy"]["custom"].as_bool(), Some(true));
        assert_eq!(servers["calendar"]["command"].as_str(), Some("calendar"));
        assert!(twice.contains("calendar] # keep"));
        assert!(merge_codex_config_toml_content("a=1\na=2", "n", "r", "u", "i", "t").is_err());
    }

    #[test]
    fn codex_atomic_write_rejects_failed_backup_and_concurrent_change() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.toml");
        let backup = path.with_extension("toml.rossy.bak");
        write_shared_config(&path, None, "a=1").unwrap();
        assert!(write_shared_config(&path, Some("a=0"), "a=2").is_err());
        fs::create_dir(&backup).unwrap();
        assert!(write_shared_config(&path, Some("a=1"), "a=2").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "a=1");
        fs::remove_dir(&backup).unwrap();
        write_shared_config(&path, Some("a=1"), "a=2").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "a=2");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "a=1");
    }

    #[test]
    fn shared_json_preserves_invalid_files_and_other_tools_in_the_same_hook_group() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let merge = || {
            merge_claude_style_hooks_settings(&path, "node rossy-hook.mjs", "node rossy-hook.mjs")
        };
        for raw in [
            r#"{"invalid":"example","#,
            "[]",
            r#"{"hooks":{"SessionStart":1}}"#,
        ] {
            fs::write(&path, raw).unwrap();
            assert!(merge().is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), raw);
        }
        let before = r#"{"hooks":{"SessionStart":[{"matcher":"js","hooks":[{"command":"echo keep"},{"command":"node /old/rossy-hook.mjs"}]}]}}"#;
        let backup = dir.path().join("settings.json.rossy.bak");
        fs::write(&path, before).unwrap();
        fs::create_dir(&backup).unwrap();
        assert!(merge().is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
        fs::remove_dir(&backup).unwrap();
        merge().unwrap();
        assert_eq!(fs::read_to_string(&backup).unwrap(), before);
        let (_, doc) = load_json_config(&path).unwrap();
        let start = &doc["hooks"]["SessionStart"];
        assert_eq!(start[0]["matcher"], "js");
        assert_eq!(start[0]["hooks"], json!([{ "command": "echo keep" }]));
        assert_eq!(start[1]["hooks"][0]["command"], "node rossy-hook.mjs");
    }

    #[test]
    fn strip_windows_verbatim_prefix_removes_extended_prefixes() {
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\C:\Users\demo\Rossy")),
            PathBuf::from(r"C:\Users\demo\Rossy")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\server\share\Rossy")),
            PathBuf::from(r"\\server\share\Rossy")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new("/Users/demo/Rossy")),
            PathBuf::from("/Users/demo/Rossy")
        );
    }

    #[test]
    fn sanitize_secret_key_validates_strictly() {
        assert_eq!(sanitize_secret_key("session_abc123").unwrap(), "session_abc123");
        assert!(sanitize_secret_key("").is_err());
        assert!(sanitize_secret_key("../bad").is_err());
    }

    #[test]
    fn quote_shell_arg_quotes_spaces_and_preserves_plain_paths() {
        assert_eq!(quote_shell_arg("/usr/local/bin/node"), "/usr/local/bin/node");
        assert_eq!(
            quote_shell_arg(r"C:\Program Files\nodejs\node.exe"),
            "\"C:\\Program Files\\nodejs\\node.exe\""
        );
    }

    #[test]
    fn merge_claude_style_hooks_settings_preserves_existing_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("rossy-hook-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let settings_path = dir.join("settings.json");
        fs::write(
            &settings_path,
            r#"{"theme":"dark","customFlag":true,"hooks":{"SessionStart":[{"matcher":"","hooks":[{"type":"command","command":"echo existing"}]}]}}"#,
        )
        .unwrap();

        merge_claude_style_hooks_settings(
            &settings_path,
            "node /a/rossy-hook.mjs --client workbuddy --event SessionStart",
            "node /a/rossy-hook.mjs --client workbuddy --event UserPromptSubmit",
        )
        .unwrap();
        // Run twice to ensure idempotency
        merge_claude_style_hooks_settings(
            &settings_path,
            "node /b/rossy-hook.mjs --client workbuddy --event SessionStart",
            "node /b/rossy-hook.mjs --client workbuddy --event UserPromptSubmit",
        )
        .unwrap();

        let parsed: Value =
            serde_json::from_str(&fs::read_to_string(&settings_path).unwrap()).unwrap();
        assert_eq!(parsed["theme"], "dark");
        assert_eq!(parsed["customFlag"], true);
        let ss = parsed["hooks"]["SessionStart"].as_array().unwrap();
        assert_eq!(ss.len(), 2);
        assert!(ss[0].to_string().contains("echo existing"));
        assert!(ss[1].to_string().contains("/b/rossy-hook.mjs"));
        let ups = parsed["hooks"]["UserPromptSubmit"].as_array().unwrap();
        assert_eq!(ups.len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_codex_global_hooks_uses_strict_schema_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("rossy-codex-hook-test-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let hooks_path = dir.join("hooks.json");
        merge_codex_global_hooks(
            &hooks_path,
            "node /a/rossy-hook.mjs --client codex --event SessionStart",
            "node /a/rossy-hook.mjs --client codex --event UserPromptSubmit",
        )
        .unwrap();
        merge_codex_global_hooks(
            &hooks_path,
            "node /b/rossy-hook.mjs --client codex --event SessionStart",
            "node /b/rossy-hook.mjs --client codex --event UserPromptSubmit",
        )
        .unwrap();
        let parsed: Value =
            serde_json::from_str(&fs::read_to_string(&hooks_path).unwrap()).unwrap();
        assert!(parsed.get("description").is_none());
        assert_eq!(parsed["hooks"]["SessionStart"].as_array().unwrap().len(), 1);
        assert_eq!(
            parsed["hooks"]["UserPromptSubmit"][0]["command"],
            "node /b/rossy-hook.mjs --client codex --event UserPromptSubmit"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn build_readonly_eval_args_enforces_sandbox_and_readonly_tools() {
        let repo = Path::new("/tmp/demo-repo");
        let codex_args = build_readonly_eval_args("codex", "check api", repo);
        assert!(codex_args.contains(&"--sandbox".to_string()));
        assert!(codex_args.contains(&"read-only".to_string()));
        assert!(codex_args.contains(&"/tmp/demo-repo".to_string()));

        let claude_args = build_readonly_eval_args("claude", "check api", repo);
        assert!(claude_args.contains(&"--permission-mode".to_string()));
        assert!(claude_args.contains(&"plan".to_string()));
        assert!(claude_args.contains(&"--allowedTools".to_string()));
        assert!(claude_args.contains(&"Read,Grep,Glob,LS".to_string()));
    }

    #[test]
    fn detect_dirty_workspace_delta_flags_unexpected_modifications() {
        assert!(!detect_dirty_workspace_delta(" M src/a.ts\n", " M src/a.ts\n"));
        assert!(detect_dirty_workspace_delta(" M src/a.ts\n", " M src/a.ts\n?? rogue.txt\n"));
        assert!(detect_dirty_workspace_delta("", " M src/a.ts\n"));
    }

    #[test]
    fn merge_codex_config_toml_replaces_manual_rossy_and_preserves_other_sections() {
        let manual = [
            r#"model = "gpt-5""#,
            "",
            "[mcp_servers.rossy] # manually configured",
            r#"command = "node""#,
            r#"args = ["/old/rossy-mcp.mjs"]"#,
            "",
            "[mcp_servers.rossy.env]",
            r#"ROSSY_SERVER_URL = "http://old.local""#,
            r#"ROSSY_AGENT_TOKEN = "rossy_tok_OLD""#,
            "",
            "[mcp_servers.rossy_other]",
            r#"command = "echo""#,
            "",
            "[mcp_servers.other]",
            r#"command = "npx""#,
            "",
        ]
        .join("\n");

        let updated = merge_codex_config_toml_content(
            &manual,
            "/usr/local/bin/node",
            "/new/rossy-mcp.mjs",
            "http://127.0.0.1:4310",
            "ag_codex_1",
            "rossy_tok_FRESH",
        )
        .unwrap();

        assert!(!updated.contains("rossy_tok_OLD"));
        assert!(!updated.contains("/old/rossy-mcp.mjs"));
        assert!(updated.contains("rossy_tok_FRESH"));
        assert!(updated.contains("/new/rossy-mcp.mjs"));
        assert!(updated.contains(r#"model = "gpt-5""#));
        assert!(updated.contains("[mcp_servers.rossy_other]"));
        assert!(updated.contains("[mcp_servers.other]"));

        // Second run must update the marked block idempotently without duplicating sections
        let updated_again = merge_codex_config_toml_content(
            &updated,
            "/usr/local/bin/node",
            "/new/rossy-mcp.mjs",
            "http://127.0.0.1:4310",
            "ag_codex_1",
            "rossy_tok_V2",
        )
        .unwrap();
        assert!(!updated_again.contains("rossy_tok_FRESH"));
        assert!(updated_again.contains("rossy_tok_V2"));
        assert_eq!(updated_again.matches("[mcp_servers.rossy]").count(), 1);
        assert_eq!(updated_again.matches("[mcp_servers.rossy.env]").count(), 1);
        assert!(updated_again.contains("[mcp_servers.other]"));
        assert_eq!(ROSSY_PLUGIN_VERSION, "0.7.0");
    }

    #[test]
    fn write_shared_config_rotates_versioned_backups_to_five() {
        let dir = tempfile::tempdir().unwrap();
        let cfg = dir.path().join("config.toml");
        let unrelated = dir.path().join("notes.txt");
        fs::write(&unrelated, "keep me").unwrap();
        fs::write(&cfg, "v = 0\n").unwrap();

        for i in 1..=8 {
            let before = fs::read_to_string(&cfg).unwrap();
            write_shared_config(&cfg, Some(&before), &format!("v = {i}\n")).unwrap();
        }

        assert_eq!(fs::read_to_string(&cfg).unwrap(), "v = 8\n");
        assert_eq!(
            fs::read_to_string(dir.path().join("config.toml.rossy.bak")).unwrap(),
            "v = 7\n"
        );
        assert_eq!(fs::read_to_string(&unrelated).unwrap(), "keep me");

        let versioned: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("config.toml.rossy.bak.")
            })
            .collect();
        assert_eq!(versioned.len(), MAX_CONFIG_BACKUPS);
    }
}
