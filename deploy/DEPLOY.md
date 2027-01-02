# Rossy 云端 Docker 部署指南

Rossy Sync Server 采用 **Node 24+ 原生 `node:sqlite`（WAL 模式）**，同时内置托管 **Rossy Web 伴侣端**（浏览器直连登录、非研发成员免装端访问、同屏多账号实测），单容器即可支撑完整团队协作。

---

## 模式 A：空白新云主机 + Caddy 全自动 HTTPS（最推荐）

1. 将域名（如 `rossy.yourteam.com`）的 `A` 记录解析到云服务器公网 IP，并放行防火墙 `80` / `443` 端口。
2. 在服务器克隆/同步 Rossy 仓库后配置环境变量：
   ```bash
   cp .env.example .env
   # 编辑 .env，填写 ROSSY_DOMAIN 与随机生成的 ROSSY_BOOTSTRAP_TOKEN
   ```
3. 一键构建并启动（Caddy 会自动申请并永久续期 HTTPS 证书，且原生零缓冲支持 SSE 与远端 `/mcp`）：
   ```bash
   docker compose up -d --build
   ```
4. 浏览器打开 `https://rossy.yourteam.com`（或用 `Rossy.app` 填入该地址），在 **“初始化新空间”** 页输入 `ROSSY_BOOTSTRAP_TOKEN` 创建首个工作空间与首位管理员账号。
5. 进入工作空间后，点左侧顶栏 **“成员、邀请码与治理”** 生成邀请码 / `rossy://join?...` 链接发给同事加入。

---

## 模式 B：暂时还没有域名，先用公网 IP 快速试用

1. 放行云主机安全组 `4310` 端口，并在 `.env` 中设置：
   ```dotenv
   ROSSY_BIND_ADDR=0.0.0.0:4310
   ROSSY_BOOTSTRAP_TOKEN=your-random-secret
   ROSSY_AUTH_MODE=strict
   ```
2. 使用独立编排文件启动：
   ```bash
   docker compose -f docker-compose.standalone.yml up -d --build
   ```
3. 浏览器打开 `http://<服务器公网IP>:4310` 即可初始化并邀请同事测试；等后续绑好域名再切回模式 A 自动启用 HTTPS。

---

## 模式 C：复用服务器已有的宿主机 Nginx

1. 在 `.env` 中保持 `ROSSY_BIND_ADDR=127.0.0.1:4310`（仅本机监听，不与宿主机 Nginx 抢 `80/443` 端口）。
2. 启动容器：
   ```bash
   docker compose -f docker-compose.standalone.yml up -d --build
   ```
3. 参考 [`deploy/nginx.conf.example`](./nginx.conf.example) 将站点配置写入 `/etc/nginx/conf.d/rossy.conf`（已调好 SSE 与 `/mcp` 所需的 `proxy_buffering off` 与长连接超时），然后执行：
   ```bash
   sudo nginx -t && sudo nginx -s reload
   ```

---

## 模式 D：Ubuntu / Debian 云主机原生 Node 24 + `systemd` 部署（国内云主机推荐，免拉 Docker 镜像）

Rossy Sync Server 与协议包均为 **Node 24+ 原生零第三方依赖**，内置前端与独立插件安装器产物总计约 3 MB。在国内云主机（如阿里云/腾讯云轻量机或 ECS）上直接以原生 `systemd` 服务运行，无需拉取 Docker Hub / GHCR 镜像，内存占用仅约 50–80 MB：

1. 本机构建 **MCP / Hook / 独立插件安装器** 与 **Web 前端** 并打生产运行包（**务必先跑 `npm run mcp:build`**，否则 `/api/v1/plugins/install-rossy-plugin.mjs` 会返回 404）：
   ```bash
   npm run mcp:build
   npm --workspace @rossy/desktop run build
   COPYFILE_DISABLE=1 tar -czf rossy-release.tar.gz \
     package.json package-lock.json README.md README_EN.md .env.example \
     packages/protocol/package.json packages/protocol/src \
     packages/mcp-server/package.json packages/mcp-server/src packages/mcp-server/dist \
     packages/plugins packages/skill \
     apps/server/package.json apps/server/src \
     apps/desktop/dist scripts
   scp rossy-release.tar.gz root@<服务器IP>:/tmp/
   ```
2. 登录服务器安装 **Node.js 24 LTS**（国内可使用 `https://npmmirror.com/mirrors/node/latest-v24.x/` 官方二进制包），解压至 `/opt/rossy`，将数据目录 `/var/lib/rossy` 授权给非 root 系统用户 `rossy`。
3. 在 `/etc/rossy/rossy.env` 配置环境变量（纯公网 IP 直连时务必设 `ROSSY_TRUST_PROXY=0` 防止伪造 `X-Forwarded-For` 绕过限流；前面套了 Caddy / Nginx / Cloudflare 后改为 `1`）：
   ```dotenv
   NODE_ENV=production
   HOST=127.0.0.1
   PORT=4310
   ROSSY_AUTH_MODE=strict
   ROSSY_PUBLIC_SIGNUP=true
   ROSSY_SEED_DEMO=false
   ROSSY_SERVE_WEB=true
   ROSSY_DB_PATH=/var/lib/rossy/rossy.sqlite
   ROSSY_WEB_DIST_DIR=/opt/rossy/apps/desktop/dist
   ROSSY_PUBLIC_URL=https://rossy.yourteam.com
   ROSSY_TRUST_PROXY=1
   ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS=0
   ```
4. 配置 `/etc/systemd/system/rossy.service` 指向 `/usr/local/bin/node /opt/rossy/apps/server/src/index.ts` 并执行 `systemctl enable --now rossy`。后续升级发布前建议先热备 SQLite、清理旧前端哈希产物再解压重启（`/var/lib/rossy/rossy.sqlite` 数据完整保留）：
   ```bash
   # 1. 热备 SQLite（WAL 安全）
   mkdir -p /var/lib/rossy/backups
   /usr/local/bin/node -e "
     const { DatabaseSync } = require('node:sqlite');
     const db = new DatabaseSync('/var/lib/rossy/rossy.sqlite');
     db.exec(\"VACUUM INTO '/var/lib/rossy/backups/rossy.sqlite.bak-' + Date.now() + '.sqlite'\");
     db.close();
   "
   # 2. 清理旧产物、解压新版并重启
   rm -rf /opt/rossy/apps/desktop/dist /opt/rossy/apps/server/src \
          /opt/rossy/packages/protocol/src /opt/rossy/packages/mcp-server/src /opt/rossy/packages/mcp-server/dist
   tar -xzf /tmp/rossy-release.tar.gz -C /opt/rossy
   chown -R rossy:rossy /opt/rossy
   rm -f /tmp/rossy-release.tar.gz
   systemctl restart rossy
   # 3. 核验健康状态与独立安装器
   curl -fsS http://127.0.0.1:4310/health
   curl -fsS http://127.0.0.1:4310/api/v1/plugins/install-rossy-plugin.mjs | head -n 3
   ```

---

## 模式 E：Sealos Cloud 容器托管（免运维 · 自带免费 HTTPS 域名）

适合不想维护 Linux 宿主机、希望直接托管容器并自带免费 HTTPS 域名的个人或小团队（国内站 `https://hzh.sealos.run` 支持支付宝/微信按量计费，国际站 `https://cloud.sealos.io` 支持 GitHub 登录）。

### 1. 使用自动发布的 GHCR 镜像
仓库已内置 [`.github/workflows/publish-ghcr.yml`](../.github/workflows/publish-ghcr.yml)：每次推送到 `main` 分支会自动运行全部测试与 UI Token 校验，并将生产镜像发布至：
```text
ghcr.io/<你的GitHub小写用户名>/rossy:latest
```
> 若仓库为私有，请在 GitHub **Packages → rossy → Package settings → Change visibility** 将镜像包设为 Public，或在容器平台填入带 `read:packages` 权限的 PAT。

### 2. 在应用管理（App Launchpad）创建应用

| 配置项 | 推荐填写值 | 说明 |
| :--- | :--- | :--- |
| **Application Name** | `rossy-sync` | 任意小写字母与连字符 |
| **Image Name** | `ghcr.io/<你的小写用户名>/rossy:latest` | 例如 `ghcr.io/willer924/rossy:latest` |
| **Replicas** | **固定 `1` 副本** | **重要！SQLite 为单文件数据库，切勿开多副本** |
| **CPU / Memory** | `0.5 Core` / `512 MB`（或 `1024 MB`） | 足够 20+ 人流畅协作 |
| **Network → Container Port** | `4310` | 开启 **Public Access**，协议选 `HTTP`（平台自动套 HTTPS） |
| **Environment Variables** | `ROSSY_AUTH_MODE=strict`<br>`ROSSY_PUBLIC_SIGNUP=true`（开放自助注册独立空间；单团队私用设为 `false` 并配 `ROSSY_BOOTSTRAP_TOKEN`）<br>`ROSSY_SEED_DEMO=false`<br>`ROSSY_SERVE_WEB=true`<br>`ROSSY_DB_PATH=/data/rossy.sqlite`<br>`ROSSY_TRUST_PROXY=1`<br>`ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS=0` | 位于平台反代后务必设 `ROSSY_TRUST_PROXY=1`；如需接入 GitHub Webhook 请同时配置 `ROSSY_GITHUB_WEBHOOK_SECRET` |
| **Local Storage（必配）** | Mount Path: **`/data`**，Capacity: **`1 Gi`** | **必须挂载持久化卷！** 否则容器重启会清空 SQLite 数据库 |

部署变为 **Running** 后打开平台分配的 `https://...` 地址即可使用。

---

## 开放公测多租户配额说明（`ROSSY_PUBLIC_SIGNUP=true`）

开启公开自助注册后，服务端自动按 `workspace_id` 隔离工作空间、成员、项目、节点、私有草稿、Agent、MCP 审计日志与 SSE 实时通道，并启用以下默认防滥用保护（均可通过环境变量覆盖）：
- IP 级注册频控：每 IP 每小时最多创建 10 个工作空间；
- `ROSSY_MAX_PROJECTS_PER_WORKSPACE`：默认 `10` 个项目；
- `ROSSY_MAX_NODES_PER_PROJECT`：默认 `200` 个活跃节点；
- `ROSSY_MAX_UPLOAD_BYTES_PER_WORKSPACE`：默认 `52428800`（50 MiB 附件空间）。

---

## 进阶：云端上线后直接激活的两项能力

1. **GitHub Webhook（Tier 2 团队实时同步）**：
   - 在 GitHub 仓库/组织 Settings → Webhooks 添加：
     - Payload URL: `https://rossy.yourteam.com/api/v1/integrations/github/webhook`
     - Content type: `application/json`
     - Secret: 与 `.env` 中 `ROSSY_GITHUB_WEBHOOK_SECRET` 保持一致
     - 勾选 4 类高信号事件：`Pull requests`、`Check runs`、`Pull request reviews`、`Issue comments`
2. **远端 Streamable HTTP MCP**：
   - 云端或跨设备 Agent（OpenClaw / LangGraph / Codex 等）可直接连接 `https://rossy.yourteam.com/mcp`，携带成员在“Agent 桥接中心”签发的个人 `Bearer` Token。

---

## SQLite 单文件热备

Docker 部署：
```bash
docker compose exec rossy node -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('/data/rossy.sqlite');
  db.exec(\"VACUUM INTO '/data/rossy-backup-' + Date.now() + '.sqlite'\");
"
```

原生 `systemd` 部署（可配 `cron` / `systemd timer` 每日自动热备并保留最近 14 天）：
```bash
mkdir -p /var/lib/rossy/backups
/usr/local/bin/node -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('/var/lib/rossy/rossy.sqlite');
  db.exec(\"VACUUM INTO '/var/lib/rossy/backups/rossy-backup-' + Date.now() + '.sqlite'\");
  db.close();
"
find /var/lib/rossy/backups -name 'rossy-*.sqlite' -mtime +14 -delete
```
