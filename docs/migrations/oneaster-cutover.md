# OneAster Gateway → Super Token Gateway 迁移流程与注意事项

本文档面向本地预演、增量热同步以及生产服务器正式切换，覆盖环境准备、分步执行流程、验收标准、运行注意事项与秒级回滚方案。

## 1. 迁移范围与入口脚本

统一入口：[sync.ts](../../scripts/oneaster-migration/sync.ts)（已配置 `bun run sync:oneaster`），全部迁移逻辑位于 `scripts/oneaster-migration/`：

| 文件                                                                                                             | 职责                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| [sync.ts](../../scripts/oneaster-migration/sync.ts)、[sync-lib.ts](../../scripts/oneaster-migration/sync-lib.ts) | 远端只读拉取、备份、建库授权、调用迁移、结果校验、实时网关收敛检测与安全防呆                                                            |
| [migrate.ts](../../scripts/oneaster-migration/migrate.ts)、[lib.ts](../../scripts/oneaster-migration/lib.ts)     | 迁移主流程、汇率 `1 USD = 100 POINTS`、价卡解析、用户名/邮箱消歧与账本守恒校验                                                          |
| [accounts.ts](../../scripts/oneaster-migration/accounts.ts)                                                      | 用户（保留原 Argon2/bcrypt 密码与用户名）、企业组织、成员历史与权限、`POINTS` 钱包余额与老 `sk-`/`oatk_` Key 迁移                       |
| [catalog.ts](../../scripts/oneaster-migration/catalog.ts)                                                        | 6 份声明式 Provider 插件（`plugins/kie/*`、`plugins/new-api/*`）、上游账户、渠道（含渠道级 `adapter_config`）、模型、1:1 价卡与路由迁移 |
| [history.ts](../../scripts/oneaster-migration/history.ts)                                                        | 历史推理日志、用量事件与小时/日增量汇总迁移                                                                                             |

### 迁移数据映射规则

- 预检和正式迁移均在写入前解析启用路由的价卡。无法识别的公式、重复项、缺少费率或不兼容的图片渠道会中止迁移。核对 `active_text_models` 和 `active_image_models`。
- 类型 1 的按张计费模型使用 `images` 和 `image_edits`。美元单价乘实际图片数，尺寸分档按最长边，超过 1536 为 2K，超过 3072 为 4K，也识别大小写的 2K、4K。类型 24 的图片输出模型走 `gemini`，从输出总量中扣除 `img_o` 后分别计费。类型 61 的异步任务和原先延期的类型 60 纯图片渠道仍暂停，保留目录。
- OpenAI 公式的 `cc12h` 为独立全额费率。上下文分档只计一次写入总数。分别核对两档的普通和长时写入金额。
- 管理员即使余额为零且仅剩已删除的 Key，只要有个人消费日志（`type = 2`），也保留客户身份并创建独立管理身份。已删除 Key 保持禁用。逐日核对消费数量和金额。

- **资金与币种**：个人与企业账户均使用 `POINTS`（`1 USD = 100 POINTS = 1,000,000 OneAster quota`，`GIFT_FIRST`，授信额度 `0`）；上游供应商账户（`KIE`、`Tianshu`、`MI OneAster`）各初始化 `1,000 USD`，上游采购价卡与客户价卡 `1:1`。
- **登录兼容**：Console `users` 表新增忽略大小写唯一的 `username` 列，客户与管理端登录接口均支持邮箱或用户名登录（邮箱优先匹配），原 Argon2/bcrypt 密码直接可用；旧库中无有效密码的锁定账号会写入高熵随机密钥的合法 Argon2id 哈希（不会触发登录 500）。
- **老 API Key 兼容**：个人老 Key（`sk-<48 位>`）走 `KEY_PEPPER` HMAC-SHA256 校验，团队老 Key（`oatk_<uuid>_<43 位>`）走 `sha256:<hex>` 前缀校验，现有客户端无需换 Key。
- **插件与渠道适配**：渠道协议、采样剥离、错误路由隔离、缓存写分账、内联图片单图 Token 上界均声明在 `plugins/kie/*` 与 `plugins/new-api/*` 中，路由 `adapter_overrides` 保持 `{}`；单渠道特殊兼容（如 `MI GPT-6.3 Astra 2026-12-14` 剥离 `reasoning_effort="none"`）配在渠道级 `adapter_config`。

---

## 2. 上线前准备与环境变量

在执行机创建权限为 `chmod 600` 的环境文件（本地预演为 `.env.prod`，生产环境为 `.env.production`，**绝不提交到 Git 仓库**）。

### 必需环境变量

| 变量名                           | 说明                                                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `SOURCE_ONEASTER_DATABASE_URL`   | 旧 `oneaster_gateway` PostgreSQL 17 源库连接串（本地镜像库或生产本机库，**全程只读不写**）                                        |
| `MIGRATION_DATABASE_URL`         | 目标 STG Gateway 账本库管理员连接串（用于建库、应用账本迁移与 `infra/postgres/roles.sql`）                                        |
| `MIGRATION_CONSOLE_DATABASE_URL` | 目标 STG Console 独立业务库管理员连接串（用于建库、应用 Console 迁移与 `infra/postgres/console-roles.sql`）                       |
| `ENCRYPTION_KEY`                 | 渠道上游 Key AES-GCM 64 位十六进制密钥（须与 Gateway 运行时一致）                                                                 |
| `KEY_PEPPER`                     | 推理 API Key HMAC 校验盐（须与 Gateway 运行时一致，**切换后不可修改，否则老 `sk-` 与新 `sk_` Key 全部失效**）                     |
| `PG_TOOLS_DIRECTORY`             | 可选，PostgreSQL 17 工具目录（自动探测 `/opt/homebrew/opt/postgresql@17/bin`、`/opt/pgsql-17/bin`、`/usr/lib/postgresql/17/bin`） |

### 生产前置检查清单

1. 目标服务器已安装 PostgreSQL 17（含 `pg_dump`/`pg_restore`/`psql`）、Redis 7、Bun 与编译好的原生 Wasmtime 插件运行时。
2. 已提前创建 STG 运行时最小权限 PostgreSQL 登录角色（对应 `infra/postgres/roles.sql` 与 `infra/postgres/console-roles.sql`）。
3. 生产 `.env.production` 中：
   - **禁止设置** `PRIVATE_UPSTREAM_CIDRS=198.18.0.0/15`（该项仅用于本机 macOS Fake-IP 代理环境）。
   - `ALLOW_PRIVATE_UPSTREAMS=false`。
   - `SOURCE_ONEASTER_DATABASE_URL`、`MIGRATION_DATABASE_URL`、`MIGRATION_CONSOLE_DATABASE_URL` 必须是三个互不相同的数据库。

---

## 3. 分场景迁移流程

### 场景 A：本地预演镜像全量刷新（拉远端最新快照并重建本地目标库）

1. 先停止正在运行的本地 `bun --env-file=.env.prod scripts/prod-local.ts` 进程，避免删库时占用连接。
2. 通过 SSH 只读拉取最新 `oneaster_gateway` 快照并全量迁移（`<ssh-host>` 为本机 `~/.ssh/config` 别名；默认跳过迁移用不到的 `oneaster_team_text_bodies` 与 `system_tasks` 大表以提速，如需完整拉取加 `--include-bodies`）：

   ```bash
   bun run sync:oneaster -- --pull-ssh <ssh-host> --reset-target
   ```

3. 启动本地全套后端服务（`scripts/prod-local.ts` 内置回环库保护，拒绝连接非回环数据库）：

   ```bash
   bun --env-file=.env.prod scripts/prod-local.ts
   ```

4. 确认 4 个服务就绪：`http://127.0.0.1:8080/readyz`（Gateway）、`8090/readyz`（Worker）、`8092/readyz`（Console Client）、`8093/readyz`（Console Admin）均返回 `200`。

### 场景 B：增量同步与插件热更新（保留实时钱包余额）

- **拉取线上新增用户 / 新 Key / 新历史日志，保留现有 STG 实时余额**：

  ```bash
  bun run sync:oneaster -- \
    --pull-ssh <ssh-host> \
    --allow-balance-drift \
    --check-live
  ```

- **仅更新了 `plugins/kie/*`、`plugins/new-api/*` 或渠道配置，不拉远端库，直接热发布到运行中网关**：

  ```bash
  bun run sync:oneaster -- --allow-balance-drift --check-live
  ```

  脚本会自动以原子 `plugin_releases` 发布新版本插件并轮询等待网关 `/readyz` `epoch` 收敛，无需重启服务。

### 场景 C：生产服务器正式上线切换（5 步走）

1. **停流前干跑核对（0 写入目标库）**：

   ```bash
   bun --env-file=.env.production scripts/oneaster-migration/sync.ts --dry-run
   ```

   核对输出的 `human_users`、`teams`、`team_members`、`personal_tokens`、`team_keys`、`channels_active`、`active_text_models`、`total_opening_points` 与 `clamped_negative_quotas`。

2. **短暂停止旧 `oneaster-gateway` 对外写流量**（停止反向代理写入或置维护态，防止切换窗口内余额继续变化）。

3. **备份老库 + 自动建表授权 + 全量迁移 + 账本守恒验收**：

   ```bash
   bun --env-file=.env.production scripts/oneaster-migration/sync.ts \
     --backup-dir /var/backups/oneaster-cutover
   ```

   - 若此前在同一目标库演练过需要清空重来，追加 `--reset-target --confirm-reset=<账本库名>,<Console库名>`。
   - 备份文件将以 `0600` 权限原子创建并保存至 `/var/backups/oneaster-cutover/oneaster_gateway-<timestamp>.dump`。

4. **启动生产 STG（Gateway、Worker、Console、前端）并做健康复核**：

   ```bash
   bun --env-file=.env.production scripts/oneaster-migration/sync.ts \
     --skip-schema \
     --allow-balance-drift \
     --check-live
   ```

   随后用真实老 `sk-` / `oatk_` Key 实测 `GET /v1/models`、一条纯文本对话、一条带内联 Base64 图片对话，并验证客户端与管理端邮箱/用户名登录及企业按成员用量报表。

5. **切换反向代理（Caddy / Nginx）流量到 STG**，持续观察 `/readyz`、请求日志与账本守恒接口 `/internal/v1/audit/conservation`。

---

## 4. 验收标准清单

执行完成后核对脚本 JSON 输出满足以下全部条件：

- `migration.status`: `"ok"`
- `migration.conservation.ok`: `true`（6 项对账不变量全为 `0`）
- `migration.opening_points_drift_atoms`: `"0"`（全量首次迁移必须为 `0`）
- `verification.conservation_ok`: `true`
- `verification.console_pending_sync`: `0`
- `verification.non_empty_route_overrides`: `0`
- `verification.active_custom_plugins`: `6`
- `live_check.gateway_ready`: `true` 且 `gateway_epoch >= db_epoch`、`gateway_conservation_http: 200`

---

## 5. 注意事项与常见问题

### 安全与凭证注意事项

- **严禁提交敏感信息**：`.env.prod`、`.env.production`、`.local/*.dump`、服务器 IP、真实 API Key 与数据库密码严禁写入 Git 跟踪文件。
- **子进程凭证安全**：`sync.ts` 会将连接串中的密码拆入子进程 `PGPASSWORD` 环境变量（不出现在 `-d` 命令行参数），并对错误输出脱敏；备份/拉取文件预先以 `0600` 权限创建并在失败时自动删除临时文件。
- **`KEY_PEPPER` 不可变更**：旧个人 `sk-` Key 与新签发 `sk_` Key 均以 `KEY_PEPPER` 计算 HMAC 校验值，切流后修改将导致所有 `sk-`/`sk_` Key 返回 `401`。

### 业务与运行注意事项

- **内联图片 vs 外部图片 URL 预扣**：6 份插件已通过 `model_profiles["*"].input_image_tokens` 收紧内联 Base64 图片（`data:image/...`、`source.type="base64"`、`inlineData`）的预扣上限；若客户端传外部 `https://` 图片链接，STG 按设计无法提前确定图片大小，仍会按满窗 `ceiling` 预扣。
- **增量重跑行为说明**：
  - 使用 `--allow-balance-drift` 时，已做过期初入账/分配的账户与成员会跳过重复入账，保留 STG 实时余额，仅补录新增账户与成员。
  - 已存在 API Key 的 STG 实时消费计数（`spent_atoms`/`lifetime_spent_atoms`）不会被覆盖；后台手动调整过的渠道 `adapter_config`（对无迁移默认值的渠道）与各实体 `source_revision` 均会被保留。
  - `usage_hourly_rollups`/`usage_daily_rollups` 按本次新插入的 `usage_events` 增量累加，不会清表，也不丢失 STG 实时产生的 `billing.refunded`/`billing.adjusted`。
- **老库无密码/锁定账号**：迁移后会写入随机高熵 Argon2id 哈希以禁止口令登录；如需为用户重设密码，可通过管理后台用户详情页或 CLI 按邮箱/用户名重置：

  ```bash
  bun run console:reset-password --email <邮箱或用户名> --password <8-128位新密码>
  ```

- **单渠道特殊参数适配**：不建议在插件里按模型名硬编码特例，可直接在管理后台「渠道管理 → 编辑渠道 → `adapter_config`」按渠道配置 `request_transforms` 或 `model_profile`（例如 `MI GPT-6.3 Astra 2026-12-14` 已通过 `delete_if_equals` 自动剥离 `reasoning_effort="none"`）。

---

## 6. 回滚方案

- 整个迁移与验收过程对旧 `oneaster_gateway` 数据库**完全只读不写**，且步骤 3 已留存完整 `0600` 权限备份。
- 切流后若发现阻断问题，直接将反向代理（Caddy / Nginx）切回旧 `oneaster-gateway` 即可秒级回滚。
- 查看全部脚本参数：`bun run sync:oneaster -- --help`。
