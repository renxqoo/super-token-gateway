# 系统架构与数据归属

当前系统采用 [ADR 0009](docs/decisions/0009-enterprise-gateway-worker-architecture.md) 确立的 Gateway + Worker 架构，并结合 [ADR 0018](docs/decisions/0018-ledger-v5-tiered-netting-and-hot-wallet-isolation.md) 与 [ADR 0019](docs/decisions/0019-ledger-v5-1-commercial-hardening.md) 提供的 Ledger v5 / v5.1 热路径分级准入、限额 API Key 持久化租约（`api_key_leases`）、单 lot 紧凑存储、合并 Outbox v2、分层请求日志与热点钱包隔离能力。Gateway 在进程内调用 `@gateway/ledger`，直接访问 PostgreSQL 完成预扣和结算。Worker 负责恢复、维护、可选热表清理与 Outbox 投递。Console API 使用独立数据库，通过 Gateway 私网 HTTP 接口同步配置、查询账务并消费单笔或合批事件。运行拓扑与请求时序见 [架构图](diagrams.md)。

## 模块边界

Gateway 负责何时执行账务操作，Kernel 决定金额，Ledger 执行事务并保存权威状态。Worker 与 Gateway 共用 Ledger 实现。模块边界和推理阶段依赖由 [架构测试](tests/unit/architecture.test.ts) 核对。供应商协议适配与修订发布见 [ADR 0010](docs/decisions/0010-provider-plugin-architecture.md) 和 [ADR 0012](docs/decisions/0012-plugin-revisions-and-provider-verification.md)。

Worker 和 Console 通过 `@gateway/plugin-engine/operations` 调用内置规则和格式适配。服务负责验证目标、获取凭证、执行网络请求、管理重试和写入权威状态。

## 数据归属

| 位置                  | 数据                                                                                                                                |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Gateway PostgreSQL    | 生效目录、Key 验证材料、加密渠道凭据、价格与汇率版本、钱包和资金批次、预扣及供应商尝试、账单和平衡分录、核账证据、视频任务和 Outbox |
| Console PostgreSQL    | 用户、会话、组织与成员、目录或准入的目标配置和同步进度、已消费事件、用量投影和告警                                                  |
| Redis                 | 已配置共享模式时保存运行配额和并发许可，分发目录纪元与熔断变化                                                                      |
| Gateway 进程内存      | 目录快照、路由统计、在途请求、连接及流缓冲、微批以及租约的本地工作状态                                                              |
| 可选 Trace PostgreSQL | 采样诊断 Span，与账务数据库分开                                                                                                     |

Console 按 revision 同步管理与准入配置。Gateway 持有推理使用的配置和组织准入记录。Console 的用量视图由 Outbox 投影，余额、授信、扣费、退款和核账以 Gateway 账本为准。实际支付、发票和原路现金退款由外部业务系统处理。Gateway 内部的退款操作归还技术钱包额度。见 [Console API](docs/console-api.md) 和 [账本数据模型](database.md)。

常规推理的提示词、回答、工具参数及媒体正文在有界内存中处理。账单和 Outbox 保存计数、金额、标识与受控审计，不作为响应缓存。视频任务另由 `async_tasks.result_json` 保存创建或轮询结果，用于查询任务状态。诊断数据由独立 Trace 配置管理。

## 请求与账务数据流

推理请求横跨授权、上游派发和本地结算三个边界。默认 `strict` 模式下 Gateway 先持久化预扣再派发；启用 `LEDGER_RESERVATION_MODE=leased_fast` 后，满足安全前提的高水位租约请求（包括通过 `api_key_leases` 获得租约的限额 API Key，以及仅配置观测型 `SHADOW` 风控规则的集群）仅在已持久化本地租约内做内存预占，异常或切换路径先物化 `billing_holds` 再推进状态。所有模式均在提交结算后交付成功终态，无法判断是否执行的上游尝试进入核账，并支持按预扣模式默认启用分道并发度（`strict` 默认 `4`、`leased_fast` 默认 `2`，可通过 `LEDGER_SETTLEMENT_LANES=1|2|4` 显式覆盖）。`OUTBOX_COALESCING_MODE=batch` 下结算事件按分片合并为字典压缩的 `billing.settled_batch` v2，Console 同时兼容 v1/v2 解包并提交本地事务投影后确认消费；`REQUEST_LOG_MODE` 支持 `sync`、`async` 与 `errors_only` 分层写入请求日志。

[路由、重试和流式收口](routing-and-execution.md) · [资金与定价](funds-and-billing.md)

## 部署拓扑

| 模式           | 进程和依赖                                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 本地或单机验证 | `--mode=all-in-one` 在 Gateway 进程内运行 Worker，共用账本 PostgreSQL。Redis 可选。仓库的 Gateway Compose 示例采用此模式                                                                 |
| 多副本和生产   | Gateway 用 `--mode=gateway` 独立运行，Worker 单独部署。Gateway 副本与 Worker 指向稳定的 PostgreSQL 写入口。生产 Gateway 使用共享 Redis、独立的数据与管理数据库角色、独立的公开与私网监听 |
| Console        | 客户和管理监听位于同一 Console 进程，分别暴露 `/api/v1` 与 `/admin/v1`。私网管理监听也接收 Outbox 推送。Console 连接独立数据库，并通过私网 HTTP 接入 Gateway                             |

公网 Caddy 只转发 Gateway 公开业务和健康路由，公开推理路由按 `Authorization` 请求头做租户亲和分发（缺失时回退 `least_conn`）以降低多节点行锁竞争；Console 的公网模板只转发客户 API 与健康路由。Gateway 和 Console 的管理监听及生产指标保持私网可达。Redis 通过稳定写入口或 Sentinel 接入，资金恢复以 PostgreSQL 备份和 WAL 为依据。生产角色、连接及恢复步骤见 [运行手册](reliability-and-operations.md) 和 [ADR 0011](docs/decisions/0011-production-operations.md)。

## 容量扩展的验证条件

扩容前以相同混合负载分别观察 Gateway 的请求 CPU、节点与 Redis 配额、上游连接、PostgreSQL 预扣与结算延迟、租约归并和 Outbox 积压。独立记录热点钱包和共享供应商分片上的锁竞争，核对成功响应的唯一结算与账本守恒。当前实现以单账本数据库为权威。如果测试证明共享资金库成为上限，可再评估按计费账户划分持久化，连同迁移、查询和幂等边界验证。现有基准入口见 [README](README.md#验证与基准) 与 [容量及对标契约](docs/performance/capacity-contract.md)。
