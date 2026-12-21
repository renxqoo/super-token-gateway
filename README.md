# Super Token Gateway

企业级高性能 LLM Gateway 与微批核心账本系统，基于 **Bun 1.4.5 / TypeScript + Hono + PostgreSQL 17 + 极薄 Rust `wasmtime` 插件沙箱**。控制台业务面使用独立 PostgreSQL 数据库，通过内部 HTTP API 与异步 Outbox 与网关协作。控制台能力、数据流和运行边界见 [Console API](docs/console-api.md)。

模块、数据流和部署拓扑见 [系统架构](architecture.md) 与 [架构图](diagrams.md)。核心账本设计见 [ADR 0009](docs/decisions/0009-enterprise-gateway-worker-architecture.md)，Ledger v5 分级准入、热路径写放大治理与热点钱包隔离见 [ADR 0018](docs/decisions/0018-ledger-v5-tiered-netting-and-hot-wallet-isolation.md)，Ledger v5.1 商业级加固（限额 Key 持久化租约、单 lot 紧凑存储、Outbox v2 与仅 `SHADOW` 风控兼容）见 [ADR 0019](docs/decisions/0019-ledger-v5-1-commercial-hardening.md)。插件定义、显式绑定、发布和迁移见 [ADR 0012](docs/decisions/0012-plugin-revisions-and-provider-verification.md)。

[OpenAPI](docs/openapi.json) 从当前公开和内部监听路由以及内部请求校验生成。推理响应格式由协议和所选渠道决定。接口变更后运行 `bun run openapi` 更新文件。

## 应用与功能

平台管理界面和开发者门户共用 Console 的组织、权限和账户服务。平台管理界面的启动方式见 [应用说明](apps/front-admin/README.md)。可用协议对应 [OpenAPI](docs/openapi.json) 和 [模拟上游测试矩阵](apps/mock-providers/README.md)。

推理路由、结算和插件的适用条件见 [路由与执行](routing-and-execution.md)、[资金与定价](funds-and-billing.md) 和 [插件修订流程](docs/decisions/0012-plugin-revisions-and-provider-verification.md)。

## 兼容路由

- `models[]` 按候选模型顺序尝试。首字节前切换会保留请求 ID、客户端幂等身份和同一笔客户预留，按实际执行的模型与价格结算。结果未明的尝试只能按同模型路由的 `retry_on_ambiguous` 和执行证据策略处理。跨模型仅允许在未派发或已按路由归类为确定失败时切换，并按备选模型的预留金额重新选择适用资金批次。
- `provider.order` 配合 `allow_fallbacks: false` 时只在列出的供应商中选择。启用 `provider.zdr` 时仅使用运营方在 `channel.routing_policy` 中明确设置 `zdr: true` 的渠道。
- `:nitro` 与 `provider.sort: "throughput"` 使用当前网关按模型、操作和渠道观测的近期输出速率。缺少样本时沿用既有渠道顺序，`provider.sort: "latency"` 则优先考虑首字节时延。[OpenRouter 供应商排序](https://openrouter.ai/docs/guides/routing/provider-selection)
- 使用独立数据库角色的部署在启用跨模型回退前应用 [Gateway 数据库角色配置](infra/postgres/roles.sql)，为 `stg_data` 授予更新计费预留模型列的权限。

## 本机性能复测

Bun 1.4.5、PostgreSQL 17.11 和 Mock 上游。数据库开启 `fsync`、`synchronous_commit` 与 `full_page_writes`。

- 单 Gateway 短 JSON 在 1,024 并发达到 **13,666 RPS**，P99 **96 ms**，比第二轮基线提升 **32.0%**。在 1,536 并发进入约 **14,300 RPS** 的平台。
- 双 Gateway 配合 Worker 与 Redis，在 2,304 并发两次达到 **17,361–17,896 RPS**，零错误。2,560 并发开始出现连接重置。成功响应均唯一结算，排空后余额守恒。

并发档、尾延迟、基线和故障演练见 [插件修订改造本机验证](docs/performance/plugin-revisions-2026-11-22.md#第二轮发布确认紧急撤销与租约锁优化)。首次 30 分钟混合插件稳态及连接重置复测见 [混合稳态与并发验收](docs/performance/gateway-mixed-soak-2026-11-22.md)。共享供应商租约的锁诊断、同口径吞吐对照及零漏发复跑见 [供应商租约结算与混合发压复测](docs/performance/supplier-lease-settlement-2026-11-22.md)。

## 快速开始与部署

需要 Bun **1.4.5**、PostgreSQL 17 与 Redis 7.4 的本地工具。没有使用仓库的本地工具目录时，先设置 `PG_TOOLS_DIRECTORY`、`DURABILITY_REDIS_SERVER`，再生成配置。

```sh
bun run setup:local
bun run infra:up
bun run db:migrate
bun run dev
```

本地 AOT 模式使用 Bun **1.4.6-canary.1**。首次配置时先用 Bun **1.4.5** 执行 `setup:local`。基础服务启动并完成数据库迁移后，切换到 canary，在仓库根目录运行：

```sh
bun run dev:aot
```

该命令只编译并启动 Gateway 和内置 Worker，使用 `.env.local` 的 `DATABASE_URL` 连接 PostgreSQL，并按数据库中的生效渠道配置选择上游。Wasmtime 使用本机共享库，可用 `bun run build:wasmtime` 构建。退出时会清理临时可执行文件。

单机和多副本运行方式：

```sh
# 构建必需的 Rust wasmtime 沙箱与内置 WASM 插件（需要本地安装 rustc/cargo 与 wasm32-unknown-unknown）
bun run build:wasmtime
bun run build:plugins

# 构建无需 node_modules 的发布产物
bun run build

# 单机模式（Gateway + 内置 Worker）
bun dist/gateway/main.js --mode=all-in-one

# 多副本模式（无状态 Gateway 与 Worker Advisory Lock 选主）
bun dist/gateway/main.js --mode=gateway
bun dist/worker/main.js
```

Docker Compose 提供单主机验证环境，要求显式设置数据库密码及 Gateway 密钥。Systemd 和 Caddy 是主机内运行模板。生产拓扑需要独立故障域的入口与 Gateway、可写 PostgreSQL 主备切换地址、独立数据库角色及容灾演练。配置共享 Redis 时，Redis 不可用会影响准入和就绪检查。

Console 的独立部署方式、数据库角色、Gateway 联动和发布验收见 [Console API 部署与验收](docs/console-api.md#部署与验收)。

Gateway 计费账户的 API Key 采用 `sk_` 加 43 位 Base64URL 字符。从 Console 签发 Key 后配置客户端。部署中若路由依赖 `pii-guard` 脱敏，请在分发新 Key 前安装、发布并确认路由已应用 v1.0.1。发布沿用 [插件修订流程](docs/decisions/0012-plugin-revisions-and-provider-verification.md#已交付的管理操作)。

Gateway 和 Console 从各自的空 PostgreSQL 数据库初始化。运行 `bun run db:migrate`、`bun run console:migrate` 或对应的独立产物。应用启动核对现行基线校验和，运行时就绪探测要求可写连接。

生产身份与角色配置、监控和主备恢复流程见 [ADR 0011](docs/decisions/0011-production-operations.md)。本机生产演练覆盖实际 PostgreSQL 主备提升、Redis Sentinel 选举与 WAL 指定时间点恢复。

## 验证与基准

完整网关门禁运行 `bun run verify`。分项命令由 [package.json](package.json) 定义。验证环境和产物检查见 [交付手册](delivery-and-validation.md)。

`bun run test:litellm` 单独运行 Gateway 的 Python SDK、Agent 多轮工具调用和异常验收。 [Gateway LiteLLM 验收](apps/gateway/test/litellm/README.md)
