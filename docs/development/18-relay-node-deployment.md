# 17 — 独立 AI Relay 节点部署

原服务器继续运行管理 API、原 AI 入口和所有调度任务。新服务器只通过本机 Nginx 提供独立的 HTTPS Relay 域名。用户只换 Base URL，旧 Token、余额、额度和用量记录不变。不要改现有前端构建变量、登录域名或原 API DNS，也不要把新节点配置成主域名的第二个上游。

## 1. 建立私网连接和共享目录

- 在两台 Linux 服务器间建立 WireGuard。示例：原机 `10.77.0.1/32`，新机 `10.77.0.2/32`；双方 `AllowedIPs` 仅包含对端隧道地址 `/32`，用各自的公钥，私钥只保存在本机受保护的配置文件。新机一侧的 `Endpoint` 指向原机的 WireGuard UDP 地址和端口；如果新机在 NAT 后，可为该 peer 设置 `PersistentKeepalive = 25`。启用 `wg-quick@wg0.service` 和系统时间同步。
  原机的 `wg0.conf` 示例（端口和地址不要与现有网段冲突）：

  ```ini
  [Interface]
  Address = 10.77.0.1/32
  ListenPort = 51820
  PrivateKey = <PRIMARY_PRIVATE_KEY>

  [Peer]
  PublicKey = <RELAY_PUBLIC_KEY>
  AllowedIPs = 10.77.0.2/32
  ```

  新机的 `wg0.conf`：

  ```ini
  [Interface]
  Address = 10.77.0.2/32
  PrivateKey = <RELAY_PRIVATE_KEY>

  [Peer]
  PublicKey = <PRIMARY_PUBLIC_KEY>
  AllowedIPs = 10.77.0.1/32
  Endpoint = <PRIMARY_WIREGUARD_ENDPOINT>:51820
  PersistentKeepalive = 25
  ```

  将文件放在对应机器的 `/etc/wireguard/wg0.conf`，限制为 root 读写。执行 `sudo systemctl enable --now wg-quick@wg0`，用 `sudo wg show wg0` 检查握手和流量。原机允许端口 51820/UDP（有固定新机公网地址时可限制来源）。

- 原机继续保留本地访问，并仅在 WireGuard 接口向新机隧道地址开放 MySQL、Redis 和 NFSv4（通常为 TCP 3306、6379、2049）。不要公开这些端口或后端监听端口。为新机创建限制来源和业务 schema 的 MySQL 运行账户，保留运行所需 DML 和迁移状态查询权限，不授予 DDL；Redis 通过密码验证，两边使用同一实例和逻辑库。新机应能够直接访问现有 Relay 渠道上游；需要上游 IP 白名单时，加入新机实际出口 IP。
- 在原机创建独立于发布目录的日志目录，例如 `/var/lib/appserver-relay-logs`，由两机共用的服务 UID/GID 管理。示例 `/etc/exports` 条目如下；保留 `root_squash`，不要对其他 IP 或网段导出，不要给世界写权限。

  ```text
  /var/lib/appserver-relay-logs 10.77.0.2(rw,sync,root_squash,no_subtree_check)
  ```

- 新机用相同路径作为 NFSv4 挂载点。未挂载时将占位目录设为 root 所有且服务用户不可写，用 `RequiresMountsFor=/var/lib/appserver-relay-logs` 为实际启动 PM2 的 systemd 单元加上挂载依赖。下例假定 `wg0` 由 systemd 管理，挂载时使用实际 NFSv4 导出路径。

  ```fstab
  10.77.0.1:/var/lib/appserver-relay-logs /var/lib/appserver-relay-logs nfs4 rw,hard,_netdev,x-systemd.requires=wg-quick@wg0.service 0 0
  ```

  将导出配置加载到原机（例如 `sudo exportfs -ra`），先启动 WireGuard，再挂载；用 `findmnt -M /var/lib/appserver-relay-logs` 确认类型和来源，并以实际 PM2 用户检查目录的读写/遍历权限。预检要求路径本身是 NFSv4 挂载点，不接受仅检查目录存在。原机写导出后端目录，不需要回挂 NFS。保持旧日志目录作为备份；要在后台看到历史文件，可在原进程停止后复制其 `combined-`、`error-` 日志文件及分片（保留 mtime，不覆盖同名文件），不要把 Winston 审计文件或 PM2/Nginx 日志复制进去。

## 2. 发布相同版本并校验依赖

1. 先按现有主节点流程备份并发布指定提交；若该版本需要迁移，只在原机运行一次 `pnpm run db:migrate`。原机生产 `.env` 保持其余配置，只添加 `APPSERVER_NODE_ROLE=primary`、`SERVER_LOG_DIR=/var/lib/appserver-relay-logs`、`SERVER_LOG_NODE_ID=primary`。原机使用旧默认值时仍可单机运行，但不显示新节点文件。
2. 在新机部署同一提交及锁文件，使用 Node.js、pnpm、Bun 和 PM2。通过既有密钥管理渠道配置生产 `.env`（文件名必须是 `.env`，只允许服务帐号读取），复用原实例需要的认证和数据加解密材料、根域及运行配置，**不要**用新生成的密钥替换共享数据使用的旧密钥。只复制实际运行所需凭据；原机的部署 SSH 密钥和 OSS 归档凭据无需给新节点。设置或替换以下节点选项，示例中的端口沿用现有约定：

   ```dotenv
   NODE_ENV=production
   APPSERVER_NODE_ROLE=relay
   PORT=10001
   TRUST_PROXY_HOPS=1
   SERVER_LOG_DIR=/var/lib/appserver-relay-logs
   SERVER_LOG_NODE_ID=relay-2
   REDIS_HOST=10.77.0.1
   REDIS_PORT=6379
   # REDIS_DB 使用原机的逻辑库编号；提供 REDIS_PASSWORD。
   # DATABASE_URL 使用同一生产 schema、受限运行账号和 10.77.0.1。
   ```

   `SERVER_LOG_NODE_ID` 必须在节点间唯一。如果启用 Relay 请求/响应落盘（hybrid），继续用每台服务器独立的本地目录，不要用 NFS 日志盘。不要把 MySQL/Redis 的开发或测试配置混入生产，也不要在 PM2 环境中留有覆盖生产 `.env` 的旧值。

3. 从新机源码部署目录运行 `ENV_FILE_PATH=/etc/appserver/.env bash apps/backend/scripts/deploy-bun-pm2.sh --no-logs`。它生成构建，完成预检后才启动或 reload PM2。现有构建可用相同命令加 `--check-only` 验证，不启动 PM2。预检以生产配置检查实际 MySQL 查询、Redis 认证/所选逻辑库的 `PING`、Prisma 迁移状态和 NFS 权限；失败先修复，不要在新机执行迁移、seed 或 `db push`。每次升级仍先发布原机，等主端相同版本就绪，再发布新机。原有 CI 不会自动部署这台新服务器。不要在部署目录保留另一份含冲突值的 `.env`；PM2 进程变量优先于指定文件。确认进程就绪和本机端口绑定后，可按原有运维流程执行 `pm2 save`。
4. 新机 PM2 就绪后，用 [`appserver-relay-node.conf.example`](../../deployment/nginx/appserver-relay-node.conf.example) 配置独立域名、证书和本机后端端口，执行 `nginx -t` 再 reload。该模板假定 Nginx 是唯一代理；如果以后接入 CDN/LB，须另行验证真实 IP 的信任边界和日志脱敏，不能直接对任意客户端转发头设置信任。应直接向用户提供 HTTPS URL，不要通过 HTTP 发送令牌。按实际环境用 DNS-01 或独立 ACME 规则维护证书。原入口的日志同步采用 [原 AI 反代模板](../../deployment/nginx/appserver-ai.conf.example) 的脱敏格式（无需改变域名或路由）；若还有其他代理接收 Relay 请求，也应删除这些请求的原始请求行和请求头日志。

### 主副节点版本门禁

- 使用共享日志配置的生产主端在启动前，用现有 Redis 认证和逻辑库登记每个 PM2 worker 的完整构建 SHA，监听就绪后更新为 `ready`。登记失败会阻止该主端 worker 启动，避免在没有版本记录时进入服务。未启用共享日志的单机主端不受影响。不需要额外端口、密钥或数据库迁移；共享 Redis 账号需允许读取、写入和更新该命名空间的版本租约。
- 副端的部署预检及进程启动均核对 Redis 中尚未过期的主端记录。所有在册主端 worker 必须与副端的完整 SHA 一致，且至少一个主端 worker 已就绪。主端缺席、版本未知、Redis 读取失败或 PM2 新旧 SHA 同时存在均阻止副端启动；运行时以非零状态退出，不开放监听。主端正常停止会在 HTTP 排空后撤销自己的记录，异常退出后租约最长约 45 秒过期。
- 首次启用时先发布支持版本登记的主端，确认没有登记功能的旧主端 worker 已退出，再安装下面的新版副端更新脚本并部署副端。旧版脚本不会为归档构建注入 SHA，新版副端不能使用缺少 SHA 的产物。检查只在部署预检和启动时执行，不会自动下线已经运行的副端。若一次发布会改变不向后兼容的数据库、Redis 或共享文件读写，先停止或排空旧副端，再发布主端和副端；回滚也要回到与主端一致的版本，不能假设脚本能在主端仍为新版本时启动旧副端。

### systemd 托管副节点的一键更新

如果副节点已用 `appserver-relay.service` 托管（工作目录为服务用户家目录下的 `appserver-relay-node-release-*/apps/backend`，配置为 `/etc/appserver/.env`，本地端口为 `10001`），可将 [`update-relay-node-master.sh`](../../deployment/scripts/update-relay-node-master.sh) 安装到服务用户的 `$HOME/appserver-relay-node-ops/bin/` 并设为仅该用户可执行。**先确认主端已部署最新 `master` 并完成该版本所需的迁移**；脚本从 GitHub API 获取 `master` 的 SHA，下载并验证该提交的源码归档后，将完整 SHA 注入构建，并保存在发布目录的 `.relay-master-sha` 中。预检通过共享 Redis 核对主端的运行版本，而不是把 GitHub `master` 视为已上线。

```bash
# 以副节点的服务账号运行；预备模式不重启、不需要 sudo。
~/appserver-relay-node-ops/bin/update-relay-node-master.sh --prepare-only
# 预检后切换；需要交互式 sudo，切换时在途请求可能中断。
~/appserver-relay-node-ops/bin/update-relay-node-master.sh
```

脚本在独立目录构建并记录提交，以 systemd 服务组验证实际生产配置、MySQL、Redis、NFS 和迁移状态。预检失败不切换；副节点不执行迁移或 seed。首次切换会保留旧目录并让 systemd 原工作路径指向新发布目录，不改 unit 文件或 Nginx。启动后验证服务状态和本地模型列表的未认证 `401`；切换失败会尝试恢复旧版本并报告结果。`401` 只验证进程及路由就绪，不替代带测试 Token 的实际转发验收。

## 3. 验收、保留和回滚

- 公布新域名前，用专用测试 Relay Token 分别访问新旧域名。检查模型、用量接口和至少一次 SSE 生成；按已启用的协议验证 Responses、Anthropic、Gemini 或图片请求。核对每次生成只结算一次、原控制台出现对应记录、并发/额度仍共享，管理路径在新域名返回 404。检查应用没有对外监听，负载和上下游超时可接受。
- 在主站 **系统日志 → 服务器日志** 检查两机文件和历史文件。新文件名含节点和写入进程标识，时间按 UTC 轮转；管理权限仍逐文件判断，老的精确文件名授权不会自动覆盖新文件。若原机启用了 `ARCHIVE_OSS`，使用既有 `server_logs` 归档策略（需启用对应策略和定时任务）；校验成功才删热文件。未配置 OSS 时，只在原机进行 14 天清理：文件日期和最后修改时间都必须过期，再由 Redis 锁保护删除。监控 NFS 容量、日志写入失败、预检失败、网关 5xx 和 Relay 限流；检查两机的代理和应用日志都没有认证头或 URL 参数。启用 NFS 之前已有文件不会被重新脱敏，按内部敏感数据管理历史日志。
- 原机及网络仍是共享依赖：新节点不是数据库/Redis/NFS 容灾。启动依赖不可用时新节点不会就绪；运行中硬挂载 NFS 故障可能阻塞 I/O，不能用 `soft` 来掩盖故障。测试断网时先用非生产环境或未公布入口，确认排障和恢复方式。
- 回滚新节点时，先停止在其网关接收新请求并等待在途流结束，再在新机以服务用户执行 `pnpm --filter @quyan/backend pm2:stop`。通知用户在客户端换回原 Base URL，无需换 Token；不回滚数据库，不删除共享日志。原机可以继续读取并管理新节点留下的文件。
