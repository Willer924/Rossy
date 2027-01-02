#!/usr/bin/env bash
set -euo pipefail

# Rossy 一键启动脚本（支持 macOS Finder 双击 / 终端直接运行 / npm start）
# 用法：
#   ./start-rossy.command              确保最新本机服务就绪并直接打开 Rossy.app
#   ./start-rossy.command --web        确保最新本机服务就绪并用浏览器打开 Web 版
#   ./start-rossy.command --dev        确保最新本机服务就绪并启动 Tauri 开发模式
#   ./start-rossy.command --restart    强制重启本机 Sync Server 后打开 Rossy.app
#   ./start-rossy.command --server-only 仅确保本机 Sync Server 在后台就绪（不弹窗口）
#   ./start-rossy.command --stop       安全停止后台运行的本机 Rossy Sync Server

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-4310}"
HOST="${HOST:-127.0.0.1}"
BASE_URL="http://${HOST}:${PORT}"
DATA_DIR="$ROOT_DIR/data"
PID_FILE="$DATA_DIR/server.pid"
LOG_FILE="$DATA_DIR/server.log"
STAMP_FILE="$DATA_DIR/.server-code-stamp"
APP_BUNDLE="$ROOT_DIR/apps/desktop/src-tauri/target/release/bundle/macos/Rossy.app"

MODE="app"
FORCE_RESTART="0"

for arg in "$@"; do
  case "$arg" in
    --web) MODE="web" ;;
    --app) MODE="app" ;;
    --dev) MODE="dev" ;;
    --server-only) MODE="server-only" ;;
    --restart) FORCE_RESTART="1" ;;
    --stop) MODE="stop" ;;
    -h|--help)
      sed -n '4,11p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "[Rossy] 未知参数：${arg}（支持 --app / --web / --dev / --restart / --server-only / --stop）" >&2
      exit 1
      ;;
  esac
done

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

resolve_node() {
  local candidates=()
  if command -v node >/dev/null 2>&1; then
    candidates+=("$(command -v node)")
  fi
  if [[ -d "$HOME/.nvm/versions/node" ]]; then
    while IFS= read -r p; do
      candidates+=("$p")
    done < <(ls -d "$HOME/.nvm/versions/node"/*/bin/node 2>/dev/null | sort -V -r)
  fi
  for p in "$HOME/.local/bin/node" "/opt/homebrew/bin/node" "/usr/local/bin/node"; do
    [[ -x "$p" ]] && candidates+=("$p")
  done

  for bin in "${candidates[@]}"; do
    [[ -x "$bin" ]] || continue
    local major
    major="$("$bin" -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
    if [[ "$major" -ge 22 ]]; then
      echo "$bin"
      return 0
    fi
  done
  return 1
}

listening_pids() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -t -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | sort -u || true
  fi
}

is_rossy_process() {
  local pid="$1"
  local cmd
  cmd="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  if [[ "$cmd" == *"apps/server/src/index.ts"* ]] || [[ "$cmd" == *"Rossy"* ]]; then
    return 0
  fi
  if [[ -f "$PID_FILE" ]] && [[ "$(cat "$PID_FILE" 2>/dev/null || true)" == "$pid" ]]; then
    return 0
  fi
  if curl -fsS --max-time 1 "$BASE_URL/health" 2>/dev/null | grep -q "rossy-sync-server"; then
    return 0
  fi
  return 1
}

stop_rossy_server() {
  local pids
  pids="$(listening_pids)"
  if [[ -z "$pids" ]] && [[ -f "$PID_FILE" ]]; then
    local saved_pid
    saved_pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    if [[ -n "$saved_pid" ]] && kill -0 "$saved_pid" 2>/dev/null; then
      pids="$saved_pid"
    fi
  fi

  if [[ -z "$pids" ]]; then
    rm -f "$PID_FILE"
    echo "[Rossy] 端口 $PORT 当前没有运行中的 Rossy 服务。"
    return 0
  fi

  for pid in $pids; do
    if ! is_rossy_process "$pid"; then
      local other_cmd
      other_cmd="$(ps -p "$pid" -o command= 2>/dev/null || echo "unknown")"
      echo "[Rossy] 端口 ${PORT} 正被其他程序占用（PID ${pid}：${other_cmd}），为避免误杀已中止。" >&2
      echo "[Rossy] 请关闭该程序，或改用其他端口启动：PORT=4311 ./start-rossy.command" >&2
      exit 1
    fi
  done

  echo "[Rossy] 正在停止旧版/运行中的 Rossy Sync Server (PID: $(echo "$pids" | tr '\n' ' '))..."
  for pid in $pids; do
    kill "$pid" 2>/dev/null || true
  done

  for _ in $(seq 1 30); do
    if [[ -z "$(listening_pids)" ]]; then
      rm -f "$PID_FILE"
      return 0
    fi
    sleep 0.1
  done

  for pid in $(listening_pids); do
    if is_rossy_process "$pid"; then
      kill -9 "$pid" 2>/dev/null || true
    fi
  done
  sleep 0.2
  rm -f "$PID_FILE"
}

if [[ "$MODE" == "stop" ]]; then
  stop_rossy_server
  echo "[Rossy] 本机 Sync Server 已停止。"
  exit 0
fi

NODE_BIN="$(resolve_node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "[Rossy] 未找到 Node.js >= 22，请先安装 Node 22+ 后重试。" >&2
  exit 1
fi

mkdir -p "$DATA_DIR"

# 确保 MCP / Hook 本地插件产物与源码保持最新，避免源码直跑或升级后插件下载 404 / 落后
MCP_NEEDS_BUILD="$("$NODE_BIN" -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const root = process.argv[1];
  const distFiles = [
    path.join(root, "packages", "mcp-server", "dist", "rossy-mcp.mjs"),
    path.join(root, "packages", "mcp-server", "dist", "rossy-hook.mjs"),
    path.join(root, "packages", "mcp-server", "dist", "install-rossy-plugin.mjs"),
  ];
  if (distFiles.some((f) => !fs.existsSync(f))) { console.log("1"); process.exit(0); }
  const minDist = Math.min(...distFiles.map((f) => fs.statSync(f).mtimeMs));
  let maxSrc = 0;
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(".ts") || e.name.endsWith(".mjs")) {
        maxSrc = Math.max(maxSrc, fs.statSync(full).mtimeMs);
      }
    }
  }
  walk(path.join(root, "packages", "mcp-server", "src"));
  walk(path.join(root, "packages", "mcp-server", "scripts"));
  walk(path.join(root, "packages", "plugins"));
  console.log(maxSrc > minDist ? "1" : "0");
' "$ROOT_DIR")"

if [[ "$MCP_NEEDS_BUILD" == "1" ]] && command -v npm >/dev/null 2>&1; then
  echo "[Rossy] 检测到 MCP / Hook 插件产物缺失或源码已更新，自动构建中..."
  (cd "$ROOT_DIR" && npm run mcp:build)
fi

if [[ "$MODE" == "web" || ( "$MODE" == "app" && ! -d "$APP_BUNDLE" ) ]]; then
  WEB_NEEDS_BUILD="$("$NODE_BIN" -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const root = process.argv[1];
    const distIndex = path.join(root, "apps", "desktop", "dist", "index.html");
    if (!fs.existsSync(distIndex)) { console.log("1"); process.exit(0); }
    const distMtime = fs.statSync(distIndex).mtimeMs;
    let maxSrc = 0;
    function touch(filePath) {
      if (fs.existsSync(filePath)) {
        maxSrc = Math.max(maxSrc, fs.statSync(filePath).mtimeMs);
      }
    }
    function walk(dir, filter) {
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, filter);
        else if (!filter || filter(e.name)) {
          maxSrc = Math.max(maxSrc, fs.statSync(full).mtimeMs);
        }
      }
    }
    touch(path.join(root, "apps", "desktop", "index.html"));
    touch(path.join(root, "apps", "desktop", "package.json"));
    touch(path.join(root, "apps", "desktop", "vite.config.ts"));
    walk(path.join(root, "apps", "desktop", "src"));
    walk(
      path.join(root, "packages", "protocol", "src"),
      (name) => name.endsWith(".ts") || name.endsWith(".mjs"),
    );
    console.log(maxSrc > distMtime ? "1" : "0");
  ' "$ROOT_DIR")"

  if [[ "$WEB_NEEDS_BUILD" == "1" ]] && command -v npm >/dev/null 2>&1; then
    echo "[Rossy] 检测到 Web 前端产物缺失或源码已更新（apps/desktop/dist），自动构建中..."
    (cd "$ROOT_DIR" && npm run desktop:build)
  fi
fi

# 计算服务端与协议层源码最新修改时间，避免旧版本后台进程残留导致路由不匹配
CODE_STAMP="$("$NODE_BIN" -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const root = process.argv[1];
  let maxMs = 0;
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".ts") || entry.name.endsWith(".mjs")) {
        const ms = fs.statSync(full).mtimeMs;
        if (ms > maxMs) maxMs = ms;
      }
    }
  }
  walk(path.join(root, "apps", "server", "src"));
  walk(path.join(root, "packages", "protocol", "src"));
  console.log(Math.floor(maxMs));
' "$ROOT_DIR")"

auth_status_ok() {
  local code
  code="$(curl -sS --max-time 1 -o /dev/null -w "%{http_code}" "$BASE_URL/api/v1/auth/status" 2>/dev/null || echo 000)"
  [[ "$code" == "200" ]]
}

NEED_START="1"
if [[ "$FORCE_RESTART" == "0" ]] && auth_status_ok; then
  SAVED_STAMP="$(cat "$STAMP_FILE" 2>/dev/null || echo "")"
  if [[ "$SAVED_STAMP" == "$CODE_STAMP" ]]; then
    NEED_START="0"
    echo "[Rossy] 本机 Sync Server 已在运行且为最新版本 ($BASE_URL)"
  else
    echo "[Rossy] 检测到服务端代码已更新，自动平滑重启 Sync Server..."
  fi
fi

if [[ "$NEED_START" == "1" ]]; then
  if [[ -n "$(listening_pids)" ]]; then
    stop_rossy_server
  fi

  echo "[Rossy] 正在后台启动最新版 Sync Server (${BASE_URL})..."
  # 使用 Node spawn({ detached: true }) 创建独立会话（macOS 原生无 setsid CLI），
  # 确保关闭终端窗口或退出脚本后 Sync Server 仍稳定驻留后台。
  "$NODE_BIN" -e '
    const fs = require("node:fs");
    const { spawn } = require("node:child_process");
    const [nodeBin, entry, rootDir, logFile, pidFile] = process.argv.slice(1);
    const out = fs.openSync(logFile, "w");
    const child = spawn(nodeBin, [entry], {
      cwd: rootDir,
      detached: true,
      stdio: ["ignore", out, out],
    });
    fs.writeFileSync(pidFile, String(child.pid) + "\n", "utf8");
    child.unref();
  ' "$NODE_BIN" "$ROOT_DIR/apps/server/src/index.ts" "$ROOT_DIR" "$LOG_FILE" "$PID_FILE"

  READY="0"
  for _ in $(seq 1 50); do
    if auth_status_ok; then
      READY="1"
      break
    fi
    sleep 0.2
  done

  if [[ "$READY" != "1" ]]; then
    echo "[Rossy] Sync Server 启动失败，最近日志如下（${LOG_FILE}）：" >&2
    tail -n 30 "$LOG_FILE" >&2 || true
    exit 1
  fi

  echo "$CODE_STAMP" > "$STAMP_FILE"
  echo "[Rossy] Sync Server 已就绪：${BASE_URL}（日志：${LOG_FILE}）"
fi

if [[ "$MODE" == "server-only" ]]; then
  exit 0
fi

if [[ "$MODE" == "dev" ]]; then
  echo "[Rossy] 启动 Tauri 开发模式..."
  cd "$ROOT_DIR"
  exec npm run tauri:dev
fi

if [[ "$MODE" == "web" ]]; then
  echo "[Rossy] 正在浏览器中打开 Rossy：${BASE_URL}"
  open "$BASE_URL"
  exit 0
fi

if [[ -d "$APP_BUNDLE" ]]; then
  echo "[Rossy] 正在打开 Rossy 桌面端..."
  open "$APP_BUNDLE"
else
  echo "[Rossy] 未找到已打包的 Rossy.app，改为在浏览器打开：${BASE_URL}"
  open "$BASE_URL"
fi
