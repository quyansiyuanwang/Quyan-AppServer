# 17 — Quyan 图形客户端

Quyan 图形客户端位于 `apps/client`，首版以 Android 真机为验收目标，同时保留 Windows、macOS、Linux 的 Tauri 桌面构建。终端产品仍由 `apps/cli-native` 提供；两边拥有独立凭证存储、设备会话和发布流程。

## 架构边界

```
Vue View / service
  -> Tauri invoke
    -> Rust auth / API client
      -> OAuth server and AppServer API
    -> Android Keystore or desktop app data
```

Vue 只管理界面状态和可展示数据，不读取、记录或持久化 access token、refresh token、PKCE verifier、签名密钥和完整 Relay Token。Rust 负责：

- Authorization Code + S256 PKCE 与 RFC 8628 设备码两种登录；
- 访问令牌提前刷新、并发刷新合并、过期后只重试一次；
- 受重放保护写请求的 HMAC-SHA256 签名；
- Relay 操作遇到 2FA challenge 时验证并重试一次；
- `{ code, message, data }` 响应解包和认证错误映射；
- Android App Link 回调与冷启动待处理链接。

Android 会话使用系统 Keystore 的 AES-GCM 密钥加密，密文写入 Tauri `app_data_dir()` 的应用私有目录。Android 的云备份与设备迁移排除该目录。桌面开发环境允许 `QUYAN_CLIENT_DATA_DIR` 覆盖数据目录；测试不得使用真实用户密钥。

## 登录与会话

Android OAuth 客户端 ID 为 `quyan-android`。Authorization Code 流程强制 `code_challenge_method=S256`，回调由 `ANDROID_APP_LINK_ORIGIN` 或管理后台配置派生为 `/oauth/android/callback`。授权码与设备码兑换都创建 `OAuthDeviceSession`，可由网站“已登录设备”统一撤销。

PKCE 待处理状态在打开浏览器前保存，并记录绝对过期时间；回调必须同时具有匹配的 `state` 与未过期 verifier。设备码轮询分别处理 `authorization_pending`、`slow_down` 和取消。两种登录最终都经过同一凭据保存与用户资料读取路径。

Android 开发机通常无法用 `localhost` 访问电脑上的认证站。真机验证可以：

```bash
adb reverse tcp:5173 tcp:5173
adb reverse tcp:10001 tcp:10001
```

构建 Android 客户端时必须显式注入认证站与 API 地址，例如：

```bash
QUYAN_AUTH_BASE_URL=https://auth.example.com \
QUYAN_API_BASE_URL=https://api.example.com \
pnpm run build:client:android
```

默认生成 release 构建；仅在本地调试时追加 `-- --debug`。上述地址在编译期写入客户端。未配置时登录和 API 调用会返回明确的配置错误，不会回退到手机自身的 `localhost`。`adb reverse` 只用于开发，不能替代正式 App Link 与证书验证。

## 请求与权限

客户端只请求首版需要的 scopes：`profile`、`balance:read`、`relay:token:read`、`relay:token:create`、`relay:token:delete`、`relay:channel:read`、`relay:usage:read`。创建或删除 Relay Token 仍由后端 IAM、账户状态、scope、重放保护和 2FA 中间件逐次授权。

受重放保护的写请求先获取 `GET /v1/auth/replay-signing-session`，按服务端的 nonce、timestamp、path、JSON body 和 session ID 规则签名。签名会话缺失或过期时只刷新签名会话并重签一次；不能复用 nonce，也不能在客户端自造签名密钥。

2FA step-up 会返回 `CustomCode.TWO_FACTOR_REQUIRED`。客户端通过 `POST /v1/auth/verify-2fa` 完成当前挑战，使用返回的一次性令牌重试原写请求一次。用户取消、挑战过期、验证码错误或重试仍要求 2FA 时停止写入，不循环提交。

## 构建与验证

常用命令：

```bash
pnpm run dev:client
pnpm run dev:client:tauri
pnpm run type-check:client
pnpm run type-check:client:native
pnpm run test:client
pnpm run check:client
pnpm run build:client
pnpm run build:client:android
```

Android 构建需要 JDK 17、Android SDK、NDK、Rust Android target 和可访问的 Gradle 发行包。生成工程位于 `apps/client/src-tauri/gen/android`；`generated/`、`jniLibs/`、构建目录和本机 SDK/signing 配置不进入 Git。真机测试应覆盖：

1. 清空应用数据后的冷启动、两种登录入口和取消登录；
2. PKCE 回调、设备码授权、授权码/state 过期；
3. 进程被杀后凭据恢复、系统锁定与 Keystore 失效后的安全降级；
4. 访问令牌过期、并发请求刷新、刷新失败与远端撤销；
5. Relay 读取、创建/删除、重放失败重签和 2FA 取消/成功；
6. 断网、慢网、后台切换、屏幕旋转和系统返回。

## App Links 与发布

正式 App Link 的 `/.well-known/assetlinks.json` 必须部署在 `ANDROID_APP_LINK_ORIGIN` 对应的 HTTPS 站点，包含包名 `com.quyan.client` 与**实际发布签名证书**的 SHA-256 指纹。不要提交 keystore、密码或调试证书指纹；部署时用环境变量生成或挂载该 JSON，并验证其 `Content-Type: application/json`、无登录拦截和无重定向。

未完成 App Link 验证时，设备码登录仍可使用。发布前还要验证 scope 收缩、被禁用 OAuth 客户端、远端撤销会话、升级后密钥变化、备份恢复和 Android 版本矩阵。聊天、产品控制台、桌面 Agent、其他设备列表与自动更新属于后续独立范围。
