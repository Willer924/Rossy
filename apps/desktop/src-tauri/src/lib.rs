use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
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
const GH_CACHE_TTL: Duration = Duration::from_secs(300);
const KEYCHAIN_SERVICE: &str = "dev.rossy.desktop";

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
    let canonical = fs::canonicalize(&path).map_err(|e| format!("无法访问目录：{}", e))?;
    // Verify it is actually a Git repository / worktree (never scan arbitrary sensitive directories).
    if !canonical.join(".git").exists() {
        let check = Command::new("git")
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

fn resolve_binary(name: &str) -> PathBuf {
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

fn rossy_workspace_root() -> PathBuf {
    // Resolve monorepo root cleanly whether running via `tauri dev` or bundled binary.
    if let Ok(env_root) = std::env::var("ROSSY_ROOT") {
        let p = PathBuf::from(env_root);
        if p.exists() {
            return p;
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(root) = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
    {
        if root.join("packages").join("mcp-server").exists() {
            return root.to_path_buf();
        }
    }
    PathBuf::from("/Users/willer/special/Rossy")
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

    let lg_template = root
        .join("connectors")
        .join("langgraph")
        .join("rossy_langgraph_agent.py");
    let lg_env = root
        .join("connectors")
        .join("langgraph")
        .join(".env.rossy");

    vec![
        DetectedLocalAgent {
            kind: "codex".into(),
            display_name: "OpenAI Codex CLI".into(),
            installed: home.join(".codex").exists(),
            rossy_configured: file_contains(&codex_cfg, "mcp_servers.rossy"),
            config_path: codex_cfg.display().to_string(),
            skill_path: codex_skill.display().to_string(),
            note: "研发主力 · 支持 MCP + codex exec 无头初筛".into(),
        },
        DetectedLocalAgent {
            kind: "antigravity".into(),
            display_name: "Google Antigravity".into(),
            installed: home.join(".gemini").exists(),
            rossy_configured: file_contains(&agy_cfg, "\"rossy\"") || agy_skill.exists(),
            config_path: agy_cfg.display().to_string(),
            skill_path: agy_skill.display().to_string(),
            note: "总控与多模态评审 · 原生 MCP + SKILL.md".into(),
        },
        DetectedLocalAgent {
            kind: "workbuddy".into(),
            display_name: "腾讯 WorkBuddy".into(),
            installed: home.join(".workbuddy").exists(),
            rossy_configured: file_contains(&wb_cfg, "\"rossy\""),
            config_path: wb_cfg.display().to_string(),
            skill_path: wb_skill.display().to_string(),
            note: "非研发办公与文档交付强项 · 原生 MCP 连接器".into(),
        },
        DetectedLocalAgent {
            kind: "openclaw".into(),
            display_name: "OpenClaw (私人常驻)".into(),
            installed: oc_dir.exists(),
            rossy_configured: oc_cfg.exists() || oc_skill.exists(),
            config_path: oc_cfg.display().to_string(),
            skill_path: oc_skill.display().to_string(),
            note: "24h 在线私人助理 · Streamable HTTP MCP + Webhook".into(),
        },
        DetectedLocalAgent {
            kind: "langgraph".into(),
            display_name: "LangGraph (私人编排)".into(),
            installed: lg_template.exists(),
            rossy_configured: lg_env.exists(),
            config_path: lg_env.display().to_string(),
            skill_path: lg_template.display().to_string(),
            note: "代码级高可控状态机 · MCP Client + HITL Checkpoint".into(),
        },
    ]
}

fn backup_if_exists(path: &Path) {
    if path.exists() {
        let mut bak = path.as_os_str().to_os_string();
        bak.push(".rossy.bak");
        let _ = fs::copy(path, PathBuf::from(bak));
    }
}

fn resolve_mcp_cli_path(app: &AppHandle) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled_nested = res_dir.join("resources").join("rossy-mcp.mjs");
        if bundled_nested.exists() {
            return bundled_nested;
        }
        let bundled_flat = res_dir.join("rossy-mcp.mjs");
        if bundled_flat.exists() {
            return bundled_flat;
        }
    }
    let root = rossy_workspace_root();
    let dist_cli = root
        .join("packages")
        .join("mcp-server")
        .join("dist")
        .join("rossy-mcp.mjs");
    if dist_cli.exists() {
        return dist_cli;
    }
    root.join("packages")
        .join("mcp-server")
        .join("src")
        .join("index.ts")
}

fn copy_rossy_skill(app: &AppHandle, dest: &Path) -> Result<(), String> {
    let mut candidates = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("resources").join("SKILL.md"));
        candidates.push(res_dir.join("SKILL.md"));
    }
    let root = rossy_workspace_root();
    candidates.push(
        root.join("packages")
            .join("skill")
            .join("rossy-collab")
            .join("SKILL.md"),
    );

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
        "version": "0.2.0"
    })
}

fn merge_json_mcp_server(
    cfg_path: &Path,
    mcp_entry_path: &Path,
    server_url: &str,
    agent_id: &str,
    agent_token: &str,
) -> Result<(), String> {
    if let Some(parent) = cfg_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    backup_if_exists(cfg_path);

    let mut doc: Value = if cfg_path.exists() {
        let raw = fs::read_to_string(cfg_path).map_err(|e| e.to_string())?;
        serde_json::from_str(&raw).unwrap_or_else(|_| json!({}))
    } else {
        json!({})
    };

    if !doc.is_object() {
        doc = json!({});
    }
    let obj = doc.as_object_mut().unwrap();
    let servers = obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| json!({}));
    if !servers.is_object() {
        *servers = json!({});
    }
    let node_bin = resolve_binary("node").display().to_string();
    servers.as_object_mut().unwrap().insert(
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
    fs::write(cfg_path, formatted).map_err(|e| e.to_string())?;
    Ok(())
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

    match kind.as_str() {
        "codex" => {
            let cfg_path = home.join(".codex").join("config.toml");
            if let Some(parent) = cfg_path.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            backup_if_exists(&cfg_path);
            let existing = fs::read_to_string(&cfg_path).unwrap_or_default();
            let marker_start = "# --- Added by Rossy Desktop ---";
            let marker_end = "# --- End Rossy Desktop ---";
            let node_bin = resolve_binary("node").display().to_string();
            let block = format!(
                "\n{}\n[mcp_servers.rossy]\ncommand = \"{}\"\nargs = [\"{}\"]\n\n[mcp_servers.rossy.env]\nROSSY_SERVER_URL = \"{}\"\nROSSY_AGENT_ID = \"{}\"\nROSSY_AGENT_TOKEN = \"{}\"\n{}\n",
                marker_start,
                node_bin,
                mcp_entry.display(),
                server_url,
                agent_id,
                agent_token,
                marker_end
            );
            let next = if let (Some(s), Some(e)) = (existing.find(marker_start), existing.find(marker_end)) {
                let mut replaced = String::new();
                replaced.push_str(existing[..s].trim_end());
                replaced.push_str(&block);
                replaced.push_str(existing[(e + marker_end.len())..].trim_start_matches('\n'));
                replaced
            } else if !existing.contains("[mcp_servers.rossy]") {
                let mut appended = existing;
                appended.push_str(&block);
                appended
            } else {
                existing
            };
            fs::write(&cfg_path, next).map_err(|e| e.to_string())?;
            let skill_dest = home
                .join(".codex")
                .join("skills")
                .join("rossy-collab")
                .join("SKILL.md");
            copy_rossy_skill(&app, &skill_dest)?;
            Ok(format!(
                "已将独立打包版 Rossy MCP（{}）与 Skill 写入 Codex（{}）",
                mcp_entry.file_name().and_then(|n| n.to_str()).unwrap_or("rossy-mcp"),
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
            Ok(format!(
                "已将独立打包版 Rossy MCP 与 Skill 写入 Antigravity（{}）",
                skill_dest.display()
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
            Ok(format!(
                "已将独立打包版 Rossy MCP 与 Skill 写入腾讯 WorkBuddy（{}）",
                cfg_path.display()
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
                .join("connectors")
                .join("langgraph")
                .join(".env.rossy");
            let content = format!(
                "ROSSY_SERVER_URL={}\nROSSY_AGENT_ID={}\nROSSY_AGENT_TOKEN={}\n",
                server_url, agent_id, agent_token
            );
            fs::write(&env_path, content).map_err(|e| e.to_string())?;
            Ok(format!(
                "已为 LangGraph 模板写入鉴权配置（{}）",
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

fn scan_local_worktrees_sync(repo_path: String) -> Result<Vec<LocalWorktreeEntry>, String> {
    let path = validate_git_repo_path(&repo_path)?;
    let repo_str = path.to_string_lossy().to_string();

    let output = Command::new("git")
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
                let status_out = Command::new("git")
                    .args(["-C", &wt_path, "status", "--porcelain"])
                    .output()
                    .ok();
                let changed_files: Vec<String> = status_out
                    .map(|o| {
                        String::from_utf8_lossy(&o.stdout)
                            .lines()
                            .filter_map(|l| {
                                if l.len() > 3 {
                                    Some(l[3..].trim().to_string())
                                } else {
                                    None
                                }
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                let commit_out = Command::new("git")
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
    let root = rossy_workspace_root();
    let launcher = root.join("start-rossy.command");
    if launcher.exists() {
        let output = Command::new("/bin/bash")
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

    let entry = root.join("apps").join("server").join("src").join("index.ts");
    if !entry.exists() {
        return Err(format!("未找到 Sync Server 入口：{}", entry.display()));
    }

    let node_bin = resolve_binary("node");
    Command::new(node_bin)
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
    let ver = Command::new(&gh_bin).arg("--version").output();
    let fresh = if ver.is_err() || !ver.as_ref().unwrap().status.success() {
        GitHubCliStatus {
            installed: false,
            authenticated: false,
            account: String::new(),
            note: "未检测到本机 gh CLI；安装 gh 并运行 gh auth login 即可零配置直连 GitHub PR/CI".into(),
        }
    } else {
        let auth = Command::new(&gh_bin)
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

    let remote_out = Command::new("git")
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
        let pr_out = Command::new(&gh_bin)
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
                "命中单个关键词「{}」（{}），建议统一澄清确认",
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

fn try_tier1_llm_triage(
    request_text: &str,
    member_summary: &str,
    keywords: &[String],
    api_base_url: &str,
    model: &str,
    api_key: Option<&str>,
) -> Option<Tier1TriageResult> {
    let base = api_base_url.trim().trim_end_matches('/');
    let mdl = model.trim();
    if mdl.is_empty() || !(base.starts_with("http://") || base.starts_with("https://")) {
        return None;
    }
    let endpoint = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{}/chat/completions", base)
    };
    let system_prompt = "你是 Rossy 静默归属研判器。根据成员职责与关键词判断一条未指派的协作请求是否归该成员负责。只输出严格 JSON：{\"verdict\":\"mine|not_mine|partial|unsure\",\"confidence\":0.0-1.0,\"reason\":\"30字以内中文理由\"}。";
    let user_prompt = format!(
        "成员职责：{}\n负责关键词：{}\n待研判请求：{}",
        member_summary,
        keywords.join("、"),
        request_text
    );
    let payload = json!({
        "model": mdl,
        "temperature": 0.1,
        "max_tokens": 160,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": user_prompt }
        ]
    });
    let body_str = serde_json::to_string(&payload).ok()?;

    let mut cmd = Command::new("/usr/bin/curl");
    cmd.args([
        "-sS",
        "--max-time",
        "8",
        "-X",
        "POST",
        &endpoint,
        "-H",
        "Content-Type: application/json",
    ]);
    if let Some(k) = api_key.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.arg("-H").arg(format!("Authorization: Bearer {}", k));
    }
    cmd.arg("-d").arg(&body_str);

    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let resp: Value = serde_json::from_slice(&out.stdout).ok()?;
    let raw_content = resp
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|v| v.as_str())?
        .trim();

    let start = raw_content.find('{')?;
    let end = raw_content.rfind('}')?;
    if end <= start {
        return None;
    }
    let parsed: Value = serde_json::from_str(&raw_content[start..=end]).ok()?;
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
        engine: format!("llm:{}", mdl),
    })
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
    tauri::async_runtime::spawn_blocking(move || {
        if let (Some(base), Some(mdl)) = (api_base_url.as_deref(), model.as_deref()) {
            if let Some(llm_res) =
                try_tier1_llm_triage(&request_text, &member_summary, &keywords, base, mdl, api_key.as_deref())
            {
                return llm_res;
            }
        }
        run_tier1_triage_heuristic(&request_text, &member_summary, &keywords)
    })
    .await
    .unwrap_or_else(|_| Tier1TriageResult {
        verdict: "unsure".into(),
        confidence: 0.5,
        reason: "Tier-1 后台初筛未完成，交由统一澄清".into(),
        engine: "local_fast_manifest".into(),
    })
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
        #[cfg(not(target_os = "macos"))]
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
    tauri::async_runtime::spawn_blocking(move || {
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
        #[cfg(not(target_os = "macos"))]
        {
            let _ = account;
            Ok(None)
        }
    })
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
        #[cfg(not(target_os = "macos"))]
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
        #[cfg(not(target_os = "macos"))]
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
            let show_i = MenuItem::with_id(app, "show", "打开 Rossy 协作中枢", true, None::<&str>)?;
            let hide_i = MenuItem::with_id(app, "hide", "隐藏到托盘", true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", "退出 Rossy", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &hide_i, &quit_i])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("Rossy · 多人 × 多异构 Agent 协作中枢")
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

            // Auto-ensure local Rossy Sync Server is running and up to date on app launch.
            let root = rossy_workspace_root();
            let launcher = root.join("start-rossy.command");
            if launcher.exists() {
                std::thread::spawn(move || {
                    let _ = Command::new("/bin/bash")
                        .arg(&launcher)
                        .arg("--server-only")
                        .current_dir(&root)
                        .output();
                });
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
            save_secret_token,
            load_secret_token,
            delete_secret_token,
            open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Rossy desktop application");
}
