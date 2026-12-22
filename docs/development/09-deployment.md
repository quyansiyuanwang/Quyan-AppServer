# 09 — 构建与部署

## 构建流程

### 后端构建

```bash
# 标准构建
pnpm --filter @quyan/backend build

# 构建步骤：
# 1. clean (rimraf dist/) 与 build:info:inject（注入构建信息）
# 2. 并行执行 type-check (tsc --noEmit) 与打包
# 3. 打包内顺序执行 compile (esbuild) 与 copy:static（复制 JSON/HTML/CSS 到 dist/）
```

**构建工具：esbuild**

- 入口：`src/main.ts`
- 输出：`dist/index.cjs` (CommonJS)
- 原生模块标记为 external：Prisma client, Sharp
- 路径别名通过 `tsc-alias` 在构建时解析

**生产构建**：

```bash
pnpm --filter @quyan/backend build:prod
# NODE_ENV=production
```

### 前端构建

```bash
# 标准构建
pnpm --filter @quyan/frontend build

# 构建步骤：
# 1. type:generate (生成路由类型)
# 2. 并行执行 type-check (vue-tsc) 与 compile (vite build)
```

**构建工具：Rolldown-Vite**

- 目标：ES2018 (Chrome 63+)
- 压缩：Rolldown/esbuild（生产环境快速压缩）
- 代码分割：按 node_modules 自动分包
- Gzip 压缩：>10KB 的文件
- 混淆：javascript-obfuscator（生产环境）
- 仅在 `VITE_BUILD_ANALYZE=true` 时生成分析报告 `stats.html`
- 仅在静态主机已配置 `gzip_static` 或 `brotli_static` 时设置 `VITE_PRECOMPRESS_ASSETS=true`；默认由静态主机/CDN 动态压缩，以缩短构建时间

**生产构建**：

```bash
pnpm --filter @quyan/frontend build:production
```

### EdgeOne 前端部署

EdgeOne 等仓外构建平台不会随 Git 仓库同步控制台里的构建设置。推荐使用以下配置：

- 框架预设：`Other`
- 根目录：`./`
- 安装命令：`pnpm install --frozen-lockfile --prod=false`
- 编译命令：`pnpm run build:frontend`
- 输出目录：`apps/frontend/dist`

仓库根目录的 `edgeone.json` 声明 SPA fallback；EdgeOne Makers 会在没有匹配静态资源或函数时返回同一个 `index.html`，从而让 `/home`、`/auth/verify` 等深链直接打开并刷新时保持 200。

根 `package.json` 的 `"_13_edgeone"` 分组专门保留 `CD:check:frontend`、`CD:check:backend` 和 `CD:check:docs`，作为外部平台的兼容入口。命令名请勿随意重命名：EdgeOne 控制台可能直接引用它们。默认命令检查最近一次提交，命中返回 `0`，未命中返回 `1`，用于阻断不相关应用的部署。`*:strict` 是同义的显式门禁入口；只有明确需要放行未命中时才使用 `*:allow-no-match`。GitHub Actions 使用 `dorny/paths-filter`，不依赖这些脚本。

历史 EdgeOne 配置可能仍使用 `pnpm CD:check:frontend && pnpm install`。由于该检查在无前端改动时会按设计返回 `1`，这会阻断安装；EdgeOne 应改用上面的独立安装命令，不要把路径门禁串在安装命令前。删除或重命名这些脚本前，必须先检查 EdgeOne 等仓外构建平台的引用。

### Monorepo 构建

```bash
# 构建所有项目
pnpm run build
# 后端与前端优先并行；文档站随后占用空出的构建槽，避免在小型 CI
# runner 上同时启动过多 CPU 密集型任务。

# 完整构建（含 OpenAPI 生成）
pnpm run build:full
# = openapi:gen:all + build

# 完整生产构建：OpenAPI 必须先生成，随后各应用以 production 模式并行构建。
pnpm run build:full:production
```

完整构建会先串行完成 OpenAPI 流水线，因为前端 SDK 依赖后端生成的规范；此后后端、前端和文档站不再互相等待。单独执行前端 `build`、`build:production` 或 `build:staging` 时，路由类型生成后类型检查与 Vite 打包也会并行执行。若构建环境资源很少，可分别执行 `build:backend`、`build:frontend`、`build:docs`，以降低 CPU 与内存竞争。

## 运行

### 后端开发模式

```bash
pnpm run dev:backend
# nodemon 监听 src/ 和 prisma/schema.prisma
# 文件变更 → openapi:generate → bun src/main.ts
```

### 后端生产模式

```bash
# 直接运行
pnpm --filter @quyan/backend start:prod

# 或通过 PM2
pnpm --filter @quyan/backend pm2:start:prod
```

### 前端开发模式

```bash
pnpm run dev:frontend
# Vite dev server (port 5173)
# /api/* 请求代理到 localhost:10001
```

### 本地启动模式

本地开发有两种模式，完整说明与故障排查见 [16-local-development.md](./16-local-development.md)。

**多域名 HTTPS（`pnpm run dev`，别名 `pnpm run dev:domains`）**：与生产一致的多域名 SPA 与中心认证拓扑，使用 `*.qysyw.test`。这是默认的开发入口，站点按 hostname 前缀区分。

**免特权单站点（`pnpm run dev:localhost`）**：单一注册站点运行在 `http://localhost:5173`，不需要 hosts 改动、证书或管理员权限。后端由 `scripts/dev-local-backend.mjs` 注入进程级覆盖（`CORS_ALLOWED_ORIGINS`、`FRONTEND_BASE_URL` 指向该 origin，三个 Cookie 域为空即主机级 Cookie），前端以 `vite --mode localhost` 读取 `apps/frontend/.env.localhost`。该模式下 Passkey、社交 OAuth 回跳、扫码登录与站点切换不可用。

`pnpm run dev` 会先调用 `scripts/setup-local-domains.mjs`：脚本只在 hosts 区块或证书确实需要变化时才请求提权与重签证书，已配置时直接跳过，因此重复启动不会再弹出 UAC/`sudo`。退出后 hosts 记录与证书**保留**，需要清理时显式执行：

```powershell
# 首次需要安装 mkcert；脚本会在需要变化时按当前平台请求 hosts 写入权限
pnpm run local:setup

# 强制重写 hosts 区块并重签证书
pnpm run local:setup -- --force

# 移除本项目添加的 hosts 记录和本地证书（不会移除 mkcert 根证书）
pnpm run local:teardown
```

`local:setup` 会在 hosts 文件中维护一个专用标记区块，并生成 `apps/frontend/.certs/` 中的本地 HTTPS 证书。重复执行可安全更新该区块；卸载不会修改其他项目的 hosts 记录或系统信任根。脚本在 Windows 通过 UAC、在 macOS/Linux 通过 `sudo` 写入 hosts，但始终以开发者自己的用户身份安装并生成 `mkcert` 证书，确保浏览器能信任它。请直接执行 `pnpm run local:setup`，不要以 `sudo pnpm` 启动。`mkcert` 未安装时会给出当前平台的安装提示。证书文件存在时，前端 Vite 配置会自动启用 HTTPS。

启动前端后，请从站点注册表中的完整域名访问，例如 `https://www.<LOCAL_ROOT_DOMAIN>:5173/`、`https://terminal.<LOCAL_ROOT_DOMAIN>:5173/` 或 `https://management.<LOCAL_ROOT_DOMAIN>:5173/`；在**多域名模式**下 `localhost` 与未注册 hostname 会显示拒绝页面，这是多域名隔离的预期行为（免特权的 `pnpm run dev:localhost` 则按设计只服务一个站点）。

原版单域名前端使用独立的 `legacy.<LOCAL_ROOT_DOMAIN>` Host，不由多域名 Vite 进程提供。先启动当前分支的前端于 `5173`，再在 `origin/master` 的独立工作树中使用同一套本地证书启动前端于 `5174`。原版工作树设置 `VITE_HTTPS_KEY_PATH` 和 `VITE_HTTPS_CERT_PATH` 指向生成的证书，并设置 `VITE_MULTI_DOMAIN_ENTRY_ORIGIN=https://www.<LOCAL_ROOT_DOMAIN>:5173`；多域名工作树可选设置 `VITE_LEGACY_APP_ORIGIN=https://legacy.<LOCAL_ROOT_DOMAIN>:5174`。

如果本机设置了 HTTP(S) 代理，必须将本地域名绕过代理。Windows Schannel 还可能需要关闭本地开发证书的吊销检查：

```powershell
$env:NO_PROXY = 'localhost,127.0.0.1,.<LOCAL_ROOT_DOMAIN>'
$env:no_proxy = $env:NO_PROXY
curl.exe --noproxy '*' --ssl-no-revoke -I https://www.<LOCAL_ROOT_DOMAIN>:5173/
```

不要用 `http://` 访问 HTTPS Vite 端口；否则会得到 `HTTP/0.9` 或类似协议错误。

本地前端仍通过 Vite 的 `/api` 代理访问 `http://localhost:10001`。多域名模式使用域级 Cookie（`Domain=.<LOCAL_ROOT_DOMAIN>`）以便中心登录跨子站回落；免特权模式使用主机级 Cookie，因此不能用于验证跨源部署行为，需要验证时应使用独立的本地 HTTPS 反向代理，而不是把 API 域名指向 Vite。

### 多域名路由与迁移

前端按完整 hostname 动态挂载对应 app，只注册该站点所属的路由。`ai.console`、`developer.console` 与 `ram.console` 是用户控制台；`terminal` 是云终端的唯一用户入口，默认显示 `/overview`，工作区与订阅页分别为 `/workspace` 和 `/subscriptions`。`kv.console`、`short-link.console`、`secret.console`、`status.console`、`verification.console`、`ip-geolocation.console`、`push.console` 与 `oj.console` 是独立产品入口，并分别使用其能力路径。开发者产品目录不再提供入口；OJ Submitter 的 API 密钥、用量和定价统一由 `oj.console` 的 `/api-keys`、`/usage` 和 `/pricing` 承载。`management`、`ai.management`、`developer.management`、`terminal.management` 面向运营管理。站点选择器仅显示当前用户拥有任一功能权限的入口，路由和服务端授权仍独立生效。活动域名的旧路径可临时 `302` 到规范 origin/path 并保留 query string；停用的 `console`、`terminal.console` 与 `developer` 域名、未知 hostname 均拒绝访问。

`legacy.<SITE_ROOT_DOMAIN>` 是唯一例外：它由 `origin/master` 的独立静态前端构建提供完整的单域名 UI，而不是多域名构建注册的 profile。两个版本均在已登录用户的侧栏登出入口之前显示版本切换按钮。新版使用受控的单一路径映射回原版；原版把当前安全路径交给新版主站，由新版迁移规则解析最终 Host。切换保留普通 query string 与 hash，但会删除 token、refresh token 和未验证回跳参数。生产反向代理必须将 `legacy.<SITE_ROOT_DOMAIN>` 指向原版静态构建，其余已注册 Host 指向多域名构建；留空的 CORS 与中央登录白名单会自动包含其精确 Origin。

前端构建使用闭合站点注册表：`SITE_ROOT_DOMAIN` 明确指定该构件的站点族根域，`VITE_PUBLIC_SITE_HOST` 明确指定公共站 hostname。浏览器仅接受公共站以及目录中声明的 `<prefix>.<SITE_ROOT_DOMAIN>`；例如 `noexist.qysyw.cn` 不会被推断为新站点，而是显示 404。EO 仍必须将已注册的根域及站点子域实际绑定到静态构件，并为深链配置 SPA fallback。后端不会根据任意请求 Origin 自动放行认证和 CORS；新增根域时，将它追加到 `ADDITIONAL_ROOT_DOMAINS`（或设为主 `ROOT_DOMAIN`），服务端会生成该根域全部站点的精确 CORS 与中央登录 Origin，不接受通配符。

构建仍输出一个可部署构件，但浏览器会先按完整 hostname 解析 profile，再异步挂载该 profile 的应用根和路由树。公共站与认证站使用轻量根，不加载业务壳；业务站只注册当前 profile 的业务路由。禁止在启动、登录完成或空闲回调中预加载全部业务页面；仅可在用户明确指向的下一目标上进行按需预加载。

SPA 的迁移守卫覆盖本地开发和边缘 SPA fallback，并在浏览器可见时保留 query string 与 hash。HTTP 请求不包含 hash，因此生产部署仍应优先在边缘层完成路径和 query 的迁移，避免用户下载错误站点的应用壳层。不得把认证 token、refresh token 或不受验证的回跳 URL 放入迁移地址。

## PM2 部署

### 配置文件

`apps/backend/ecosystem.config.cjs`：

```javascript
module.exports = {
  apps: [
    {
      name: 'backend',
      script: './dist/index.cjs',
      interpreter: 'bun',
      instances: 1,
      exec_mode: 'cluster',
      wait_ready: true,
      listen_timeout: 8000,
      env: {
        NODE_ENV: 'development',
      },
      env_production: {
        NODE_ENV: 'production',
        ENV_FILE_PATH: '/home/service/Quyan-Backend/.env',
      },
    },
  ],
}
```

### PM2 命令

```bash
# 启动
pnpm --filter @quyan/backend pm2:start          # 开发
pnpm --filter @quyan/backend pm2:start:prod     # 生产

# 监控
pnpm --filter @quyan/backend pm2:status          # 状态
pnpm --filter @quyan/backend pm2:logs            # 日志

# 管理
pnpm --filter @quyan/backend pm2:stop            # 停止
pnpm --filter @quyan/backend pm2:restart         # 重启
pnpm --filter @quyan/backend pm2:delete          # 删除

# 重建（清旧构建 + 生产构建 + 启动）
pnpm --filter @quyan/backend pm2:rebuild
# = pm2:delete + build:prod + pm2:start:prod
```

### 优雅关闭

服务监听 `SIGTERM`/`SIGINT`：

1. 关闭 HTTP 服务器（12 分钟强制超时）
2. 清理连接（Redis 等）
3. 在 PM2 集群模式下发送 `ready` 信号

### 服务超时配置

- `keepAliveTimeout`: 65 秒
- `headersTimeout`: 66 秒
- `requestTimeout`: 10 分钟

## 增加独立 AI Relay 节点

需要让用户手动切换 AI Base URL、同时复用现有令牌和额度时，使用[独立 Relay 节点部署手册](./18-relay-node-deployment.md)。旧 API 和默认 AI 域名不变，不做自动分流。

## 环境变量

### 域名、Cookie 与 CORS 上线清单

部署前先确定一个站点族根域，例如 `qysyw.example.com`。同一份前端构件由完整 hostname 选择对应应用，至少应为实际启用的站点配置 DNS 和 HTTPS：

- 公共与认证：`www.<ROOT_DOMAIN>`、`auth.<ROOT_DOMAIN>`。
- 账户与用户控制台：`account`、`chat`、`terminal`、`ai.console`、`developer.console`、`ram.console`。
- 产品控制台：`kv.console`、`short-link.console`、`secret.console`、`status.console`、`verification.console`、`ip-geolocation.console`、`push.console`、`oj.console`。
- 运营：`management`、`ai.management`、`developer.management`、`terminal.management`。
- API：`api.<ROOT_DOMAIN>`，只承载后端接口，不部署前端 SPA。

所有 SPA hostname 指向同一静态前端构件，并为未知的应用内路径返回该构件的 `index.html`（SPA fallback）。不要把 `api.<ROOT_DOMAIN>` 指向前端静态站，也不要把 `/relay/tokens`、`/relay/settings` 这类前端路径代理到后端；只有 `/relay/proxy/*` 是中转 API 路径。`api.<ROOT_DOMAIN>` 承载 `/v1/*`、`/auth-center/*`、`/docs/*` 和 `/relay/proxy/*`，并保留 `Host`、`X-Forwarded-Proto` 与真实客户端 IP 链；SPA 域名不代理这些后端路径。

可从 [`deployment/nginx/appserver-spa.conf.example`](../../deployment/nginx/appserver-spa.conf.example) 复制 Nginx 路由边界。替换示例域名、静态目录、证书和后端地址后，用 `nginx -t` 验证并 reload；该示例特意不代理宽泛的 `/relay/` 或 `/services`，从而避免页面深链直接显示后端 JSON。完整的多域名、Cookie 和精确 CORS 配置见 [14-domain-deployment.md](./14-domain-deployment.md)。

后端使用 HttpOnly Cookie 保存刷新令牌和认证会话 ID，浏览器侧只在内存中保存 access token。Cookie 跨同一站点族的认证跳转需要父域作用域，生产环境推荐：

```bash
ROOT_DOMAIN=qysyw.example.com
AUTH_REFRESH_COOKIE_DOMAIN=.qysyw.example.com
AUTH_SESSION_COOKIE_DOMAIN=.qysyw.example.com
AUTH_REFRESH_COOKIE_SAMESITE=strict
AUTH_SESSION_COOKIE_SAMESITE=strict
```

留空两个 `*_COOKIE_DOMAIN` 时，当前后端也会默认使用 `.${ROOT_DOMAIN}`。仅当登录页面与 API 处于不同**站点**时才使用 `SameSite=none`；这要求 HTTPS，并应只与精确 CORS Origin 一起使用。不要用 `*`，不要把刷新令牌写入前端环境变量、localStorage 或反向代理日志。

`CORS_ALLOWED_ORIGINS` 和 `CENTRAL_LOGIN_ALLOWED_ORIGINS` 都必须是逗号分隔的精确 origin，例如：

```bash
CORS_ALLOWED_ORIGINS=https://www.qysyw.example.com,https://auth.qysyw.example.com,https://ai.console.qysyw.example.com,https://ai.management.qysyw.example.com
CENTRAL_LOGIN_ALLOWED_ORIGINS=https://www.qysyw.example.com,https://auth.qysyw.example.com,https://ai.console.qysyw.example.com,https://ai.management.qysyw.example.com
```

如果预发布站使用 `auth.staging.qysyw.example.com` 这类两级子域，必须显式配置实际 Origin，不能依赖 `ROOT_DOMAIN=qysyw.example.com` 的默认一层域名推导：

```bash
CORS_ALLOWED_ORIGINS=https://staging.qysyw.example.com,https://auth.staging.qysyw.example.com
CENTRAL_LOGIN_ALLOWED_ORIGINS=https://staging.qysyw.example.com,https://auth.staging.qysyw.example.com
```

修改 CORS 或中央登录白名单后重启后端；浏览器请求会从这些站点直接发送到 `https://api.qysyw.example.com`。

若所有站点均为本应用的同一根域，推荐两项留空，由 `ROOT_DOMAIN`（以及可选 `ADDITIONAL_ROOT_DOMAINS`）自动生成完整的精确第一方 origin 清单。新增第二个根域时，将其加入 `ADDITIONAL_ROOT_DOMAINS`，不要手工添加通配符。每次域名、Cookie 或 CORS 变更后，依次验证：登录后从 `auth` 返回业务站、刷新页面后的 Cookie 会话恢复、登出后 Cookie 清除，以及浏览器 Network 面板中跨域请求具有 `Access-Control-Allow-Credentials: true` 和精确的 `Access-Control-Allow-Origin`。

### 后端 (`.env`)

```bash
# 服务器
PORT=10001
NODE_ENV=production
ROOT_DOMAIN=md.qysyw.cn
# 同一 API 还需服务其他根域时，使用逗号分隔的可信根域列表。
ADDITIONAL_ROOT_DOMAINS=qysyw.cn,md.qysyw.cn

# 数据库
DATABASE_URL=mysql://user:password@localhost:3306/database

# JWT (>= 64 字符)
JWT_ACCESS_SECRET=<64+字符>
JWT_REFRESH_SECRET=<64+字符>
JWT_ACCESS_EXPIRES_IN=5        # 开发：5 秒
JWT_REFRESH_EXPIRES_IN=28800   # 开发：8 小时

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=

# CORS and central login continuation: leave blank to derive every exact first-party
# origin from ROOT_DOMAIN. Overrides must remain exact Origins; wildcards are rejected.
CORS_ALLOWED_ORIGINS=
CENTRAL_LOGIN_ALLOWED_ORIGINS=
CENTRAL_LOGIN_FLOW_TTL_SECONDS=600
# These production defaults derive from ROOT_DOMAIN. Set only to override them.
WEBAUTHN_RP_ID=
# 留空时只允许 auth.<ROOT_DOMAIN>。预发布共用后端时使用精确列表，例如：
# https://auth.qysyw.example,https://auth.staging.qysyw.example
WEBAUTHN_ALLOWED_ORIGINS=
# 旧版单 Origin 配置；新部署请使用 WEBAUTHN_ALLOWED_ORIGINS。
WEBAUTHN_ORIGIN=
FRONTEND_BASE_URL=
ANDROID_APP_LINK_ORIGIN=
AUTH_CENTER_ISSUER=

# 登录密码传输加密（生产必须提供匹配的 3072+ 位密钥对，不得复用 JWT/Auth Center 密钥）
PASSWORD_ENCRYPTION_PRIVATE_KEY=<PKCS8 PEM>
PASSWORD_ENCRYPTION_PUBLIC_KEY=<SPKI PEM>
PASSWORD_ENCRYPTION_KEY_ID=<可选；留空按公钥指纹生成>

# 安全 (>= 64 字符，必须与 JWT 密钥不同)
REPLAY_SIGNING_MASTER_SECRET=<64+字符>
SUPPORT_AI_CONFIG_MASTER_SECRET=<64+字符，独立于 JWT 与重放保护密钥>
# docs-site 客服知识 manifest。后端轮询小 manifest；语言目录和文档章节均按 hash 校验并按需读取，
# 不会下载整份知识库。
SUPPORT_KNOWLEDGE_URL=https://<docs-domain>/support-knowledge.json
SUPPORT_KNOWLEDGE_CACHE_TTL_SECONDS=300
TWO_FACTOR_TRUSTED_DEVICE_SECRET=<64+字符>
```

客服知识 JSON 是 docs-site 的构建产物，不提交到 Git。`pnpm --filter @quyan/docs-site run build`、
`build:production` 以及文档站开发启动都会先从 `src/content/` 生成 manifest、语言目录和文档章节，
随后由 Vite 原样复制到 `dist/`。部署时必须发布同一次构建生成的整套 `dist/` 文件；不要只覆盖
`support-knowledge.json`，否则它指向的带 hash 目录或文档分片可能尚未部署。

### Relay 目录缓存

后端 `.env` 的 `RELAY_CATALOG_CACHE_RECOMPUTE_ON_WRITE` 默认 `false`，仅接受 `true` / `false`；修改后重启全部 worker。默认在成功写入后失效、下次读取时计算；设为 `true` 时，事务提交后等待已有有效缓存项顺序重算。预热错误只记录脱敏诊断，不改变已提交写入的结果。开启前评估写延迟及多进程数据库负载。

通用 `WriteInvalidatingCache` 提供 TTL、容量限制、并发读取合并、返回值复制及写后失效。调用者负责每次读取的版本与授权校验；`write` 必须包含完整的最外层事务，禁止在未提交事务内失效或预热。Relay 仓储的 `afterRelayCatalogWrite` 在提交后清空图和路径计算缓存，shadow 写入不触发。跨进程通过新鲜 SQL 快照的版本摘要验证，不能缓存最终 IAM 决策或用户响应。

### 前端 (`.env`)

```bash
# 浏览器请求统一发送到公共 API 域名，不能回退到当前 SPA host。
VITE_BACKEND_URL=https://api.qysyw.example
# ai.qysyw.example forwards requests to api.qysyw.example/relay/proxy.
VITE_AI_PROXY_URL=https://ai.qysyw.example
VITE_RELAY_PUBLIC_BASE_URL=https://ai.qysyw.example
VITE_RECAPTCHA_SITE_KEY=
VITE_TURNSTILE_SITE_KEY=
```

### 生产环境建议

```bash
# 正式环境：浏览器直接调用受 CORS 保护的公共 API。
# PLATFORM_ROOT_DOMAIN=qysyw.cn SITE_ROOT_DOMAIN=qysyw.cn VITE_PUBLIC_SITE_HOST=www.qysyw.cn pnpm --filter @quyan/frontend run build:production
# 预览环境：同样调用受 CORS 保护的公共 API。
# PLATFORM_ROOT_DOMAIN=qysyw.cn SITE_ROOT_DOMAIN=staging.qysyw.cn VITE_PUBLIC_SITE_HOST=staging.qysyw.cn pnpm --filter @quyan/frontend run build:staging

# 生产环境调整
JWT_ACCESS_EXPIRES_IN=900        # 15 分钟
JWT_REFRESH_EXPIRES_IN=604800    # 7 天
NODE_ENV=production
```

## 预提交验证

```bash
cd AppServerMonorepo
pnpm run precommit
```

执行步骤：

1. `openapi:gen:all` — OpenAPI 生成流水线
2. `validate:permissions` — 权限一致性校验
3. `lint:check` — 所有项目 ESLint 检查
4. `format:check` — 所有项目 Prettier 检查
5. `type-check` — 所有项目 TypeScript 类型检查

## 后端脚本

| 脚本                                           | 用途                                        |
| ---------------------------------------------- | ------------------------------------------- |
| `relay-token:backfill-used-quota`              | 回填 relay token 已用配额（`--apply` 执行） |
| `trusted-device:cleanup-legacy`                | 清理旧版信任设备记录                        |
| `balance:cleanup-consumption-older-than-month` | 清理超过 1 个月的消费记录（`--apply` 执行） |
| `generate-operation-ids`                       | 生成操作 ID                                 |

## 部署检查清单

- [ ] 所有环境变量已配置（特别是 3 个安全密钥 >= 64 字符）
- [ ] 数据库迁移已运行 (`pnpm run db:migrate`)
- [ ] CI 构建产物已包含 Prisma Client（Runner 执行 `pnpm --filter @quyan/backend run db:generate`）
- [ ] 生产构建成功 (`pnpm run build:full`)
- [ ] 后端与 docs-site 已配置 `ROOT_DOMAIN`；前端已配置 `PLATFORM_ROOT_DOMAIN`、`SITE_ROOT_DOMAIN` 与 `VITE_PUBLIC_SITE_HOST`
- [ ] 根域及每个 SPA host 都已在边缘层绑定到静态构件；根域可直接作为公共站点，未知 host 被拒绝
- [ ] 每个 SPA host 都有 HTTPS、SPA fallback 和深链刷新验证；`docs`、`api`、`ai` 不指向 SPA
- [ ] 已知旧路径和错误 hostname 返回保留 query 的临时迁移；SPA fallback 保留 hash，未知 hostname 与未知路径保持拒绝
- [ ] CORS 与 `CENTRAL_LOGIN_ALLOWED_ORIGINS` 只包含精确 origin，未使用通配符
- [ ] refresh/session Cookie 使用 `.${ROOT_DOMAIN}`（或显式的更窄作用域）；URL 中不含 access token、refresh token 或裸 return URL
- [ ] JWT 过期时间已调整为生产值
- [ ] Redis 连接可访问
- [ ] PM2 配置正确（`ecosystem.config.cjs`）

### Prisma Client 的 CI 构建与服务器部署

GitHub CD 在 Runner 上生成 Prisma Client，并使用 `pnpm deploy --prod --legacy` 生成完整的后端生产运行包，再把构建产物复制到包内的 `dist`。运行包包含生产依赖、Prisma Client、Prisma Query Engine、bcrypt 及其间接依赖，不在服务器重新解析或编译依赖。

服务器固定使用部署根目录（例如 `/home/appserver/Quyan-Backend`），PM2 始终加载：

```text
./dist/index.cjs
```

服务器 CD 流程为：上传运行包、执行包内 `./node_modules/.bin/prisma migrate deploy`，然后执行：

```bash
pm2 startOrReload ecosystem.config.cjs --env production --update-env
```

服务器不执行 `pnpm install`，不执行 `prisma generate`，也不执行 bcrypt/sharp 的编译。`.env` 和 `logs` 保留在部署根目录，不随运行包覆盖。

### 首次启用 IAM：独立的一次性数据迁移

标准 `deploy.yml` 只运行原有 Prisma 结构迁移和 PM2 reload，不再提供 IAM 专用输入、确认或数据回填步骤。IAM 回填也不属于默认后端编译。数据库结构迁移不会自动转换旧权限数据；已有账户需在**首次启用 IAM 前单独安排维护窗口**。后续普通发布无需重复执行。

迁移位于 `apps/backend/migrations/20261023-iam-policy-authorization/`。有源码环境从仓库根目录执行：

```bash
# 默认只读预检；两种范围互斥，必须明确选择一种
pnpm --filter @quyan/backend run migration:iam -- --all-accounts
# 或仅预检一个明确账户：
pnpm --filter @quyan/backend run migration:iam -- --account-owner-id <account-owner-id>

# 仅在备份、暂停写入、结构迁移及预检完成后执行
pnpm --filter @quyan/backend run migration:iam -- --all-accounts --apply
```

`iam:migrate` 保留为 `migration:iam` 的兼容别名。命令从当前工作目录读取 `.env`，也可用 `ENV_FILE_PATH` 指定已有环境文件；使用 pnpm filter 时工作目录为 `apps/backend/`。不要在命令行粘贴数据库密码。预检与 apply 必须使用相同范围和环境。

生产无源码环境先在与发布对应的可信构建环境**单独打包**，不修改标准 deploy：

```bash
pnpm --filter @quyan/backend run migration:iam:bundle
# 独立产物：apps/backend/.tmp/migrations/20261023-iam-policy-authorization/runner.cjs
```

将该 runner 单独上传到已部署后端根目录下的 `migrations/20261023-iam-policy-authorization/runner.cjs`，与该版本的生产依赖、Prisma Client 和目标平台 Query Engine 配套使用，不要求上传 TypeScript 源码。从后端部署根目录执行：

```bash
# 先完成备份、维护窗口暂停所有写入与标准 Prisma 结构迁移
./node_modules/.bin/prisma migrate deploy --schema ./prisma/schema.prisma
NODE_ENV=production node ./migrations/20261023-iam-policy-authorization/runner.cjs --all-accounts
# 上一命令成功、人工审阅报告后再 apply；成功时包含 verify 及 verified: true
NODE_ENV=production node ./migrations/20261023-iam-policy-authorization/runner.cjs --all-accounts --apply
```

运维顺序固定为：**验证备份 → 维护窗口暂停全部写入（含其他节点、后台任务和管理操作）→ 标准 Prisma 结构迁移 → IAM 数据只读预检 → apply 与完整性验证 → 审阅报告并恢复业务**。可以在暂停写入期间按标准流程部署，但须由运维保证工作流 reload 不会提前对外放开写入。runner 本身不停止/启动 PM2、不改变授权模式或密钥、不自动备份，也不会向 Prisma 迁移表登记 TypeScript 回填。不要使用 `deploy-iam.sh` 或已移除的工作流输入。

预检、源数据漂移、回填或验证失败均非零退出，不得恢复写入或自动切换模式。回填按记录事务提交，保留旧权限字段与绑定，可幂等重跑和逐记录恢复，**不是全库原子事务**。中途失败时保留维护窗口，先定位并修复报告中的记录，再使用相同范围重跑预检与 apply；不要手写“已迁移”标记或修改历史 SQL。

无法识别的权限、损坏版本、跨账户绑定及源数据变化均阻止完成。报告中的 `rolesRequiringTrustPolicy` 必须在切换 enforce 前解决；enforce 配置下缺失角色信任策略会导致预检失败，不会自动补宽泛信任。先在 legacy/shadow 完成数据与授权等价性审查，再单独决定 enforce 切换。恢复业务仍使用标准运维/PM2 流程；本命令不保证零停机。

当前服务器环境为 x86_64 glibc Linux + OpenSSL 3.x，适用于 `debian-openssl-3.0.x` Prisma Query Engine。Alpine/musl、ARM 或旧 OpenSSL 环境必须先调整 CI 构建目标。

## 设备码登录升级

上线顺序为：**数据库迁移 → 后端及网站 → 官方客户端配置更新 → CLI 发布**。

1. 按标准流程运行 `prisma migrate deploy`，应用 `oauth_device_login` 迁移。新增设备授权、设备会话和可空令牌关联，保留已有 OAuth 数据。
2. 部署配套后端与认证网站，确认现有社交认证配置的 `frontendBaseUrl` 指向认证站；未配置时沿用 WebAuthn 的首个可信 origin。验证网址从这些配置推导，不读取请求 Host。认证站需提供 `/oauth/device`，账户安全页需提供分页设备管理。
3. 使用现有系统客户端初始化入口同步 `SYSTEM_OAUTH_CLIENTS`。官方公共 CLI 客户端须处于启用、已批准状态，并包含设备授权与刷新授权类型；不要另建同名客户端或扩大第三方客户端权限。初始化复用统一定义，已存在客户端也会同步授权类型。
4. 发布 CLI。无参数登录默认设备码，旧版客户端仍可使用浏览器或二维码登录；已有凭证不自动升级为长期设备会话，用户需重新执行设备登录。

设备访问令牌固定 15 分钟，刷新轮换并延长 180 天闲置期限，属于代码内安全策略。撤销设备和修改/重置密码立即阻止对应设备访问；刷新令牌重用会撤销整个设备会话。日志必须屏蔽设备码、验证码、令牌及完整授权链接。上线前验证官方客户端可授权、拒绝与过期能返回终态，并核对网站撤销后 CLI 立即失效。

## 2 核 2 GB：AI 资源预算

在“系统管理 → 服务器配置 → AI 资源保护（高级配置）”调整准入、内存、流解析与转换、聊天与客服、审计、连接池、图片与探针及编译规则缓存。所有字段的默认值、单位及约束由服务端提供；无需新增 AI 预算环境变量。

后端、MySQL 和 Redis 同机时，建议从并发 3、等待 4、总排队 10 秒开始；RSS 高水位 512 MiB、恢复 448 MiB；文本/图片缓冲响应各 16 MiB，图片并发 1。编译规则缓存建议 512 项、估算 8 MiB。建议值需通过实际负载验证。

保存整份版本化配置后，本进程立即生效，其他进程每 5 秒刷新；刷新失败保持上次有效配置。运行中的请求保留内容预算，新请求使用新预算；准入、RSS 和审计调度使用最新设置。降低并发不杀死运行中的请求，旧连接池在相关请求结束后关闭。

尚未保存管理配置时，历史 AI/CHAT/Relay 资源环境变量仍作为兼容回退；首次保存后以数据库配置为准，界面会提示旧变量。全站 REQUEST\_\* HTTP 解析预算仍是部署配置，修改后需重启。配置存在现有 ServerConfig 中，无数据库迁移；KB/MB 按 1024 换算。预算是每后端进程的保护，Redis 继续协调用户/图片并发。

等待人数 0 表示不排队；上下文条数 0 取消独立条数限制，但仍检查上下文字节数。输入、输出及上下文超限明确拒绝，不裁剪历史。聊天输出建议 60 KiB，单条 MySQL TEXT 仍受 65535 字节的存储契约约束。恢复水位必须低于高水位；连接数满足空闲 ≤ 单上游 ≤ 总数。

正文审计继续保留，截断或损坏内容只保存安全摘要。写入积压先省略正文，仍满则丢弃并计数告警；审计缺失不能作为未执行或未计费的依据。

上线观察 RSS、429、审计丢弃和响应大小，每次调整一类预算，并重复突发请求、慢客户端及慢审计数据库测试。检查完成后额度和队列应归零。
