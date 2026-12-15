#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PATH="$HOME/.cargo/bin:$PATH"

# 1. Start Rossy Sync Server in background if port 4310 is not responding
if ! curl -sf http://127.0.0.1:4310/health >/dev/null 2>&1; then
  echo "[Rossy] Starting Rossy Sync Server on http://127.0.0.1:4310 ..."
  mkdir -p "$ROOT_DIR/data"
  nohup node "$ROOT_DIR/apps/server/src/index.ts" > "$ROOT_DIR/data/server.log" 2>&1 &
  sleep 1
fi

# 2. Launch native Rossy.app or dev mode
APP_BUNDLE="$ROOT_DIR/apps/desktop/src-tauri/target/release/bundle/macos/Rossy.app"
if [[ "${1:-}" == "--dev" ]] || [[ ! -d "$APP_BUNDLE" ]]; then
  echo "[Rossy] Launching Rossy Desktop in dev mode..."
  cd "$ROOT_DIR"
  exec npm run tauri:dev
else
  echo "[Rossy] Launching native Rossy.app..."
  open "$APP_BUNDLE"
fi
