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
4. 浏览器打开 `https://rossy.yourteam.com`（或用 `Rossy.app` 填入该地址），在 **「初始化新空间」** 页输入 `ROSSY_BOOTSTRAP_TOKEN` 创建首个工作空间与首位管理员账号。
5. 进入工作空间后，点左侧顶栏 **「成员、邀请码与治理」** 生成邀请码 / `rossy://join?...` 链接发给同事加入。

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

## 模式 D：ClawCloud Run（0 元免信用卡 · GitHub 直登 · 自带 HTTPS 与持久化卷）

适合拥有注册满 180 天 GitHub 账号、不想绑定信用卡的个人或小团队免费试跑（每月 5 美元免费额度，跑 Rossy 容器每月消耗不到 2 美元）。

### 1. 自动构建并推送镜像到 GHCR
仓库已内置 [`.github/workflows/publish-ghcr.yml`](../.github/workflows/publish-ghcr.yml)：每次推送代码到 `main` 分支后，GitHub Actions 会自动运行全部自动化测试与 UI Token 校验，并将生产镜像推送至：
```text
ghcr.io/<你的GitHub小写用户名>/rossy:latest
```
> **拉取权限说明**：如果 GitHub 仓库是**私有仓**，生成的 GHCR 镜像包默认也是私有。在 ClawCloud Run 部署前可二选一：
> - **方式 1（最省事）**：在 GitHub → 个人主页 **Packages → rossy → Package settings → Change visibility** 仅把容器镜像包（不含源码）设为 Public；或
> - **方式 2（全私有拉取）**：在 ClawCloud Run 勾选 **Private Image**，填入你的 GitHub 用户名与一个带 `read:packages` 权限的 Classic PAT。

### 2. 在 ClawCloud Run 创建应用（App Launchpad）
打开 `https://run.claw.cloud` 用 GitHub 登录 → 选 **新加坡（Singapore）** 区域 → 进入 **App Launchpad → Create Application**，按下面逐项填写：

| 配置项 | 推荐填写值 | 说明 |
| :--- | :--- | :--- |
| **Application Name** | `rossy-sync` | 任意小写字母与连字符 |
| **Image Name** | `ghcr.io/<你的小写用户名>/rossy:latest` | 例如 `ghcr.io/willer924/rossy:latest` |
| **Deployment Mode / Replicas** | **固定 `1` 副本** | **重要！SQLite 为单文件数据库，切勿开多副本** |
| **CPU / Memory** | `0.5 Core` / `512 MB`（或 `1024 MB`） | 足够 20+ 人流畅协作，且远低于每月 5 美元免费额度 |
| **Network → Container Port** | `4310` | 开启 **Public Access**，协议选 `HTTP`（平台自动套 HTTPS） |
| **Environment Variables** | `ROSSY_AUTH_MODE=strict`<br>`ROSSY_PUBLIC_SIGNUP=true`（开放自助注册独立空间；若仅单团队私用设为 `false` 并配 `ROSSY_BOOTSTRAP_TOKEN`）<br>`ROSSY_SEED_DEMO=false`<br>`ROSSY_SERVE_WEB=true`<br>`ROSSY_DB_PATH=/data/rossy.sqlite`<br>`ROSSY_TRUST_PROXY=1`<br>`ROSSY_WEBHOOK_ALLOW_PRIVATE_HOSTS=0` | 位于平台反代后务必设 `ROSSY_TRUST_PROXY=1` 以防限流共享同一出口 IP；开放公测时每个注册用户自动获得严格隔离的独立工作空间，并内置项目数/节点数/附件空间限额；如需接入 GitHub Webhook 请同时配置 `ROSSY_GITHUB_WEBHOOK_SECRET` |
| **Local Storage（持久化卷，必配！）** | Mount Path: **`/data`**，Capacity: **`1 Gi`** | **必须挂载！** 否则容器重启会清空 SQLite 数据库 |

### 3. 点击 Deploy 并开始公测或团队协作
1. 等待状态变为 **Running**，点击面板自动分配的 **`https://xxxx.ap-southeast-1.clawcloudrun.com`** 链接。
2. 若已开启 `ROSSY_PUBLIC_SIGNUP=true`：任意访客打开网址即可在 **「免费注册」** 页 30 秒注册出自己严格隔离的独立工作空间（附带 3 个可随时删除的双轨入门节点），注册后点左栏 **「成员与权限」** 一键复制浏览器邀请链接拉队友加入；
3. 若为单团队私有模式（`ROSSY_PUBLIC_SIGNUP=false`）：首次打开进入 **「创建工作空间」** 页，填入 `ROSSY_BOOTSTRAP_TOKEN` 初始化管理员账号后再发邀请链接。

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
   - 云端或跨设备 Agent（OpenClaw / LangGraph / Codex 等）可直接连接 `https://rossy.yourteam.com/mcp`，携带成员在「Agent 桥接中心」签发的个人 `Bearer` Token。

---

## SQLite 单文件热备

```bash
docker compose exec rossy node -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('/data/rossy.sqlite');
  db.exec(\"VACUUM INTO '/data/rossy-backup-' + Date.now() + '.sqlite'\");
"
```
