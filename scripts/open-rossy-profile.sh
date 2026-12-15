#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Rossy Multi-Account Side-by-Side Testing Launcher
# Opens an isolated browser Web Companion window (clean cookies/localStorage)
# alongside your Rossy.app desktop client so you can test real multiplayer SSE,
# owner-private draft isolation, and Peer Group visibility side by side!
#
# Usage:
#   ./scripts/open-rossy-profile.sh alice
#   ./scripts/open-rossy-profile.sh bob https://rossy.yourteam.com
# ==============================================================================

PROFILE_NAME="${1:-tester2}"
TARGET_URL="${2:-http://127.0.0.1:4310}"
PROFILE_DIR="/tmp/rossy-profile-${PROFILE_NAME}"

mkdir -p "${PROFILE_DIR}"

CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if [[ -x "${CHROME_BIN}" ]]; then
  echo "[Rossy] 启动独立测试窗口（profile=${PROFILE_NAME}）→ ${TARGET_URL}"
  "${CHROME_BIN}" \
    --user-data-dir="${PROFILE_DIR}" \
    --app="${TARGET_URL}" \
    --window-size=1320,860 \
    >/dev/null 2>&1 &
  disown || true
  exit 0
fi

echo "[Rossy] 未找到 Google Chrome，使用系统默认浏览器打开：${TARGET_URL}"
open "${TARGET_URL}"
