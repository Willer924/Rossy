#!/bin/sh
set -e

DATA_DIR="$(dirname "${ROSSY_DB_PATH:-/data/rossy.sqlite}")"
mkdir -p "$DATA_DIR"

# Kubernetes / ClawCloud Run mounts fresh Persistent Volumes as root:root.
# Fix ownership cleanly and drop privileges to non-root `node` user when possible.
if [ "$(id -u)" = "0" ] && chown -R node:node "$DATA_DIR" 2>/dev/null; then
  exec su -s /bin/sh node -c "exec node apps/server/src/index.ts"
fi

exec node apps/server/src/index.ts
