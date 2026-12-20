# 容量及对标契约

本文档定义 `super-token-gateway` 当前架构（`apps/gateway` + `apps/worker` + PostgreSQL 17 + 可选 Redis 7.4，含 [ADR 0018](../decisions/0018-ledger-v5-tiered-netting-and-hot-wallet-isolation.md) 确立的 Ledger v5 分级准入、热路径写放大治理与热点钱包隔离能力）的容量验收标准、强耐久边界、可复现压测入口与外部对标口径。历史三进程执行 Core、`scripts/bench-system.ts` 与 Redis AOF 证据队列（`QUEUE_REDIS_URL` / `QUEUE_REQUIRED_REPLICAS`）已随 v4 架构演进退役，历史报告见同目录按日期归档的文档，不再作为当前架构的达标依据。

## 架构与强耐久边界

1. **PostgreSQL 17 强耐久账本**：
   - `fsync = on`、`synchronous_commit = on`、`full_page_writes = on` 始终开启；禁止为压测成绩放宽耐久参数。
   - 生产高可用与主备验收启用物理流式同步备库（`synchronous_standby_names` 非空且 `pg_stat_replication.sync_state = 'sync'`），事务提交在主库与同步备库均落盘后返回。
   - 默认 `strict` 模式下，发送上游前必须持久化预扣（`billing_holds`）；Ledger v5 可选 `LEDGER_RESERVATION_MODE=leased_fast` 模式下，高水位租约请求在已持久化本地租约内做内存预占并通过 `commit_leased_fast_batch` 直接结算，异常或风控规则生效时自动物化/降级为 `strict`。所有模式终态均在同一数据库事务内原子提交客户扣款与供应成本（`billing_charges`）、借贷平衡流水（`ledger_entries`）及 16 分片外发事件（`outbox_events`，支持 `per_event` 逐笔 `billing.settled` 与 `batch` 分片合批 `billing.settled_batch`）。报告中必须在 `options` 显式标明所测模式。
   - 压测结束后必须满足：`auditConservation().ok === true`（`unbalanced_journals = 0`、`broken_lots = 0`、`wallet_mismatches = 0`、`reservation_mismatches = 0`、`open_holds = 0`、`unknown_holds = 0`）、`duplicate_request_charges = 0`、`active_leases_after_idle = 0`、`post_drain_in_flight = 0`。
2. **Redis 7.4 职责边界**：
   - 仅承担多网关集群共享限流（RPM / TPM / 并发租约）、熔断状态广播与配置 epoch 推送；不承担资金证据队列职责。
   - `--no-redis` 仅用于单节点或无跨节点共享限流场景的对照测量，报告中必须明确标注 `redis_enabled: false`。
3. **资源保护与在途配比**：
   - 网关在读取请求体前即执行单节点每项目并发保护（`429 rate_limit_concurrency`），并对 JSON 与 multipart 请求体读取强制执行有界超时（`BODY_READ_TIMEOUT_MS`，默认 `15000` ms，超时返回 `408 request_timeout`）。
   - 真实上游时延下的吞吐上限受 `MAX_IN_FLIGHT / 平均上游时延` 约束，详细的内存、FD、端口与 `MAX_IN_FLIGHT` 规划见 [生产运维决策](../decisions/0011-production-operations.md)。

## 标准压测入口与溯源字段

仓库内所有正式基准均从独立构建产物 `dist/` 启动（`bun run build`），并在 JSON 报告中强制输出：

- `provenance`：`git_commit`、`dist_manifest_sha256`、`bun_version`、`host`（CPU 型号/核数、内存、OS/arch）、`pg_version`、`pg_settings`（`fsync`、`synchronous_commit`、`full_page_writes`、`wal_compression`、`shared_buffers`、`max_wal_size`、`checkpoint_completion_target`、`checkpoint_timeout`、`synchronous_standby_names`）。
- `pg_checkpointer_delta`：压测前后 `pg_stat_checkpointer` 差分（`num_timed`、`num_requested`、`write_time_ms`、`sync_time_ms`、`buffers_written`）。

### 脚本与参数

| 脚本 / 命令                                             | 适用场景                                                                                                       | 关键环境变量 / 标志                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bun run bench:single`（`scripts/bench-single.ts`）     | 单网关节点极限吞吐、真实上游时延、HTTPS TLS + DNS、访问日志开销                                                | `BENCH_BILLING_ACCOUNTS`、`BENCH_JSON_CONCURRENCY`、`BENCH_SECONDS`、`BENCH_MAX_IN_FLIGHT`、`BENCH_UPSTREAM_DELAY_MS`、`BENCH_UPSTREAM_TLS`、`BENCH_ACCESS_LOG`、`BENCH_GW_LOG`、`BENCH_FAST_CLIENT`                                                                                                                                                                                                                     |
| `bun run bench:prod --limit`（`scripts/bench-prod.ts`） | 多网关 + Worker + Redis 7.4 + PG 17 极限吞吐、v5 档位对照、热点幂等与同步备库压测                              | `BENCH_GATEWAY_NODES`（1–8）、`BENCH_MOCK_NODES`（1–8）、`BENCH_BILLING_ACCOUNTS`（1–5000）、`BENCH_JSON_CONCURRENCY`、`BENCH_LIMIT_SECONDS`、`BENCH_TENANT_AFFINITY`、`BENCH_SYNC_STANDBY`、`BENCH_WAL_COMPRESSION`、`BENCH_RESERVATION_MODE`、`BENCH_HEADROOM_MULTIPLIER`、`BENCH_OUTBOX_COALESCING`、`BENCH_REQUEST_LOG_MODE`、`BENCH_IDEMPOTENCY`、`BENCH_HOT_WALLET_SHARE`、`BENCH_VERIFY_OUTBOX_ACK`、`--no-redis` |
| `bun run bench:prod --mixed-soak`                       | 固定到达率混合负载（JSON 50% + SSE 25% + Wasm 插件 12.5% + Webhook 插件 12.5%）与逐笔账务/余额/Outbox ACK 验收 | `BENCH_BILLING_ACCOUNTS=1000`、`BENCH_SOAK_SECONDS`、`BENCH_SOAK_RPS=3000`、`BENCH_SOAK_CONCURRENCY`、`BENCH_VERIFY_OUTBOX_ACK=1`（兼容 `per_event` 与 `batch` 展开计数）、`BENCH_SYNC_STANDBY`、`BENCH_OUTBOX_COALESCING`、`BENCH_RESERVATION_MODE`、`BENCH_REQUEST_LOG_MODE`、`BENCH_WEBHOOK_OVERLAP_BYTES`（0–256，见“Webhook 分窗与重叠实测”）                                                                       |
| `bun run bench:prod --sse-burst` / `--sse-burst-fresh`  | 高并发 SSE 突发、客户端取消、Redis 并发租约回收与活跃租约归零                                                  | 需要 Redis，自动校验 `stg_bench:rl:conc:*` 归零                                                                                                                                                                                                                                                                                                                                                                          |

## 验收门槛

### 1. 均匀 1000 钱包混合固定到达验收（3000 RPS）

- 负载：均匀 1000 钱包（`BENCH_BILLING_ACCOUNTS=1000`）、正费率混合工作负载（JSON + SSE + Wasm + Webhook）、外部消费者在线调用 `/internal/v1/events/claim` 与 `/internal/v1/events/ack`（`BENCH_VERIFY_OUTBOX_ACK=1`）。
- 门槛：
  - 目标到达率 `≥ 3000 RPS`，`errors = 0`，`unsent = 0`。
  - 无延迟上游下端到端 `P99 ≤ 1500 ms`（含调度滞后与服务耗时）。
  - `exact_ledger` 全部模型 `wrong_atoms_or_usage = 0`、`wrong_plugin = 0`；`exact_balances` 三项偏差均为 `0`；`conservation.ok = true`。
  - `outbox_ack.acked_events` 覆盖全部结算事件且 `backlog_after_drain = 0`。
  - 停发后活跃租约在 `5000 ms` 预算内归零，整轮排空在 `120 s` 内完成。
- 60 分钟持续验收：在独立压测环境先连续两轮通过 60 s 同口径验收，再执行 `BENCH_SOAK_SECONDS=3600`；运行前按实测 WAL 速率（2026-11-30 契约口径约 6.2 KiB/req，见下方同步备库两轮实测）预检磁盘余量，并全量记录每分钟窗口与 `pg_checkpointer_delta`。禁止用缩短时长替代 60 分钟长测结论。

### 2. 真实上游时延与长流验收

- 真实 LLM 上游（平均时延 1–30 s，长流 5 / 30 / 120 s）容量按 `节点数 × MAX_IN_FLIGHT / 平均上游时延` 规划；零时延上游 RPS 仅反映网关与账本控制面极限，不得直接外推为长流在途容量。
- 单机发生器受 `ulimit -n`、`kern.ipc.somaxconn` 与临时端口数限制；6000 以上并发在途验收必须在多机分离部署发生器、网关与数据库后执行。

### 3. 外部项目对标规则

- 外部对标必须如实记录测试硬件、版本、产物哈希与契约差异；若对标对象不具备强耐久预扣、复式账本、Outbox 或跨节点 Redis 限流，必须在表中显式单列契约差异，禁止隐瞒功能差距直接对比。

## 2026-11-23 实测基线与对标结果

### 环境溯源

- 硬件与 OS：Apple M6（12 核，24 GiB RAM），macOS `darwin arm64`（27.0.0）
- 运行时与数据层：Bun `1.4.5`、PostgreSQL `17.11`（`fsync=on`、`synchronous_commit=on`、`full_page_writes=on`、`shared_buffers=2GB`、`max_wal_size=4GB`、`checkpoint_completion_target=0.9`）、Redis `7.4`
- 资金核验：下表所有本轮实测均满足 `total_errors = 0`、`duplicate_request_charges = 0`、`conservation.ok = true`、`active_leases_after_idle = 0`、`post_drain_in_flight = 0`

### 优化前后吞吐与延迟对比（零时延短 JSON，32 钱包，全量 PG 17 强耐久账本）

| 场景                                            | `1360133` 历史基线 | `fca0b08` 优化前 |              当前版本实测 | 延迟（P50 / P99）                 | WAL / req | 备注                                                 |
| ----------------------------------------------- | -----------------: | ---------------: | ------------------------: | --------------------------------- | --------: | ---------------------------------------------------- |
| 1 节点 @ 32c                                    |                  — |      4,365.0 RPS | **12,679.1–13,866.1 RPS** | 2.25–2.44 ms / 3.93–4.33 ms       |   5,421 B | 低并发延迟降幅 3×                                    |
| 1 节点 @ 128c                                   |                  — |                — | **19,363.0–22,654.5 RPS** | 5.53–5.93 ms / 9.68–15.63 ms      |   4,641 B | 单节点 RSS ~215 MB                                   |
| 1 节点 @ 512c                                   |                  — |     23,001.7 RPS | **25,366.1–26,924.0 RPS** | 18.55–19.49 ms / 27.75–29.73 ms   |   3,836 B |                                                      |
| 1 节点 @ 1024c                                  |       14,214.7 RPS |     22,793.1 RPS | **26,601.8–29,111.2 RPS** | 34.26–37.41 ms / 48.35–54.60 ms   |   4,087 B | 较 `1360133` 提升 **2.0×**                           |
| 2 节点 + Redis 7.4 @ 1024c                      |  12,180–16,302 RPS |     30,001.7 RPS |          **32,931.8 RPS** | 30.56 ms / 43.26 ms               |   3,905 B | 较 `1360133` 提升 **2.0–2.7×**                       |
| 2 节点 + Redis 7.4 @ 2048c                      |                  — |                — |          **34,065.6 RPS** | 58.82 ms / 77.31 ms               |   3,745 B | 504.5 MB 双节点总 RSS                                |
| 3 节点 + Redis 7.4 @ 2048c                      |                  — |                — |          **37,514.4 RPS** | 53.05 ms / 72.61 ms               |   3,856 B | 轮询分发，0 错误，全量守恒                           |
| 3 节点 + Redis 7.4 @ 3072c                      |                  — |                — | **37,526.2–37,927.6 RPS** | 78.39–79.15 ms / 105.53–105.88 ms |   3,762 B | 轮询分发，0 错误，全量守恒                           |
| 3 节点 `--no-redis` @ 2048c–3072c               |                  — |                — | **40,257.1–41,715.3 RPS** | 49.48–70.87 ms / 71.05–98.86 ms   |   3,758 B | PG 17 强耐久账本全开                                 |
| 2 节点 + Redis + **PG 17 物理同步备库** @ 1024c |                  — |                — |          **27,969.4 RPS** | 35.81 ms / 51.73 ms               |   3,918 B | `synchronous_standby_names='*'`, `sync_state='sync'` |

### 与 `agentgateway` 公开性能数据对标（契约透明对比）

| 项目 / 形态                                          |     吞吐（RPS / QPS） | 持久预扣 & 复式账本    | Outbox 事件       | 跨节点 Redis 限流   | 说明                                                                |
| ---------------------------------------------------- | --------------------: | ---------------------- | ----------------- | ------------------- | ------------------------------------------------------------------- |
| `agentgateway`（公开基线 @ 32c，1 KiB mock JSON）    |            36,933 QPS | 否                     | 否                | 否                  | 多核 Rust 纯代理，无数据库与账务持久化                              |
| `agentgateway`（公开基线 @ 512c）                    |            30,000 QPS | 否                     | 否                | 否                  | 多核 Rust 纯代理，无数据库与账务持久化                              |
| `super-token-gateway`（3 节点 + Redis 7.4 + PG 17）  | **37,514–37,928 RPS** | **是（PG 17 强耐久）** | **是（16 分片）** | **是（Redis 7.4）** | 全量金融账本与集群限流下仍超越 `agentgateway` 峰值                  |
| `super-token-gateway`（3 节点 `--no-redis` + PG 17） | **40,257–41,715 RPS** | **是（PG 17 强耐久）** | **是（16 分片）** | 否（本地限流）      | 较 `agentgateway` 32c 峰值高 **+9%–+13%**，较 512c 高 **+34%–+39%** |

### 热路径专项与契约功能验证实测（2026-11-23）

| 专项验证                                        | 命令参数摘要                                                                                                                 | 实测结果                                                                                                                                           | 核验状态                                       |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 1000 钱包 3000 RPS 混合 + 在线 Outbox ACK（F4） | `BENCH_PROJECTS=1000 BENCH_GATEWAY_NODES=2 BENCH_SOAK_SECONDS=15 BENCH_SOAK_RPS=3000 BENCH_VERIFY_OUTBOX_ACK=1 --mixed-soak` | `45,000/45,000` 完成，0 错误，0 漏发，**P99 56 ms**（JSON 47 ms / SSE 66 ms / Wasm 48 ms / Webhook 66 ms），`outbox_ack = 45,200`（`backlog = 0`） | 全部通过（短窗诊断；60 min 长测需独立环境）    |
| 真实上游 1000 ms 时延（F2）                     | `BENCH_UPSTREAM_DELAY_MS=1000 BENCH_MAX_IN_FLIGHT=4000 BENCH_JSON_CONCURRENCY=1000,2000`                                     | 1000c：**949.2 RPS**（P50 1003.6 ms，P99 1042.6 ms）；2000c：**1,807.2 RPS**（P50 1002.45 ms，P99 1023.1 ms，RSS 237.3 MB）                        | 全部通过，控制面增量开销 `< 4 ms`              |
| HTTPS TLS 复用池 + `localhost` DNS 缓存（F7）   | `BENCH_UPSTREAM_TLS=1 BENCH_JSON_CONCURRENCY=128,512`                                                                        | 128c：**20,307.4 RPS**（P99 14.34 ms）；512c：**25,123.7 RPS**（P50 19.96 ms，P99 28.31 ms，RSS 248.9 MB）                                         | 全部通过，达到明文 HTTP 同档吞吐的 **~95–99%** |
| 访问日志落盘（F7）                              | `BENCH_ACCESS_LOG=1 BENCH_GW_LOG=... BENCH_JSON_CONCURRENCY=512`                                                             | 512c：**23,996.4 RPS**（P50 20.70 ms，P99 34.08 ms）                                                                                               | 全部通过，开销约 5–8%                          |
| 租户亲和路由对照（3 节点）                      | `BENCH_TENANT_AFFINITY=1 BENCH_GATEWAY_NODES=3` @ 1024c                                                                      | +Redis：**30,000.7 RPS**（P99 **59.96 ms**，较轮询 97.95 ms 降低 39%）；`--no-redis`：**35,469.5 RPS**（P99 **49.66 ms**）                         | 全部通过，显著降低跨节点行锁尾延迟             |

### 同步备库两轮 60 s 实测（2026-11-30）

构建 `7dd5c64`，`dist/manifest.json` SHA-256 前缀 `e9c34f807ebb`，Bun 1.4.6，Apple M6 12 核 24 GiB 单机。PostgreSQL 17.12 由压测脚本新建主库与同步备库，`sync_state = sync`，`fsync`、`synchronous_commit`、`full_page_writes` 均开启，Redis 7.4 开启。

```bash
BENCH_SYNC_STANDBY=1 BENCH_BILLING_ACCOUNTS=1000 BENCH_GATEWAY_NODES=2 \
BENCH_SOAK_SECONDS=60 BENCH_SOAK_RPS=3000 BENCH_VERIFY_OUTBOX_ACK=1 \
bun run bench:prod --mixed-soak
```

| 轮次 | 计划 / 完成       | 错误 | 未发出 |     RPS | P99 ms（服务） | 调度滞后 P99 | 最大欠账 | 排空 ms | 结算 / ACK        | 租约归零 ms | WAL / 请求 |
| ---- | ----------------- | ---: | -----: | ------: | -------------- | -----------: | -------: | ------: | ----------------- | ----------: | ---------: |
| R1   | 180,000 / 180,000 |    0 |      0 | 2,997.8 | 35（34）       |         2 ms |       39 |    41.5 | 180,200 / 180,200 |     2,687.5 |   6.19 KiB |
| R2   | 180,000 / 180,000 |    0 |      0 | 2,998.8 | 32（31）       |         2 ms |       15 |    21.8 | 180,200 / 180,200 |     2,686.7 |   6.19 KiB |

两轮逐笔用量、金额与插件审计误差均为 0，钱包与供应资金单元无差异，守恒通过，重复扣款、排空后在途和空闲活跃租约均为 0，Outbox 积压为 0。两个窗口内均未发生检查点（`pg_checkpointer_delta` 全零），本组不覆盖检查点与窗口重叠的情形。原始报告位于本机 `.local/capacity/mixed-soak-sync-20261130/`。

本组满足 §1 “连续两轮 60 s 同口径”的前置条件，60 分钟长测仍未执行。按本组每请求 6.19 KiB WAL、库大小约 4.4 KB（790 MB / 180,200 笔，含夹具，作上限估计）推算，3000 RPS 一小时约 1,080 万笔，主备各约 47 GB，加 WAL 后本机 114 GiB 可用空间仅余约 15 GB，且契约要求独立压测环境。

### Webhook 分窗与重叠实测（2026-11-30）

默认混合负载的 Webhook 只订阅 `on_stream_end`，不经过分窗送审。设置 `BENCH_WEBHOOK_OVERLAP_BYTES` 后，Webhook 链路改为同时订阅 `on_stream_chunk` 和 `on_stream_end`，并使用 `window_chars = 128`、`max_buffer_bytes = 512` 和指定的 `overlap_bytes`；设为 0 时分窗但不重叠。不设置时，负载与原来相同。

每条流有 8 段正文，每段 128 个 ASCII 字符，各含一个邮箱，Webhook 将其替换为等长的 `*`。网关对每个 SSE 事件只推送一次，所以每条流应送审 8 次。验收逐笔要求 `plugin_audit` 中有 `hook = on_stream_chunk`、`action = TRANSFORM`、`executions = 8` 的记录，否则计入 `wrong_plugin`，整轮失败。反向验证把该链路改回只做终审：5 秒共 15,000 个请求全部成功，输出也正确，但 1,875 笔 Webhook 结算全部计入 `wrong_plugin`，压测以非零状态退出。

当前压测解析 JSON 或 SSE 后，比对重组的完整正文。Webhook 分窗场景逐字符核对 8 段脱敏结果，SSE 分帧位置可以随重叠长度变化。

下表除构建和新变量外，参数与上一节相同。基于 `7dd5c64` 加未提交改动构建，`dist/manifest.json` SHA-256 前缀为 `21d85584fde3`，按 0、64、64、0、0、64 的顺序各跑 60 秒：

| 重叠字节 | 总体 P99 ms | Webhook P99 ms | SSE P99 ms | JSON P99 ms |
| -------: | ----------- | -------------- | ---------- | ----------- |
|        0 | 31、31、30  | 35、34、33     | 35、34、33 | 14、14、13  |
|       64 | 29、33、31  | 32、37、34     | 32、37、34 | 12、17、14  |

六轮各完成 180,000 个请求，错误和未发出均为 0，各有 180,200 笔结算并获 ACK，期间没有检查点。逐笔账务、插件审计和余额误差均为 0，守恒通过。共 135,000 笔 Webhook 结算，每笔都送审 8 次。两组结果范围重叠，没有观察到明显的重叠开销，但每组只有三轮，无法分辨很小的差异。

适用范围：两组的送审次数相同，只比较每次多送 64 字节和延后发出末尾文字的影响。本组没有覆盖单次推送超过窗口上限的情况，此时重叠会减少每窗的新文字并增加请求次数；也没有覆盖其他重叠长度、多字节文字、真实 Webhook 的网络时延和 60 分钟长测。测试使用本机模拟 Webhook，不能据此推算线上时延。

**后续修改：** 上述测试完成后，重叠实现和压测客户端都有修改。开启重叠的插件改为各自独立成阶段；流结束时若有新文字，先经过分片钩子，再交给终态钩子；越界的重叠配置会直接结束流；压测客户端改为比对完整正文。因此，上表、反向验证和下一节的对照只代表修改前的版本，**修改后没有重测 60 秒性能，也没有重跑反向验证**。修改后的构建（`dist/manifest.json` SHA-256 前缀 `e6796b4d4b1d`）只做了两轮 5 秒、3000 RPS 检查，默认负载和 64 字节重叠各一轮。两轮各完成 15,000 个请求，错误和未发出均为 0，Webhook 逐笔账务和插件审计误差均为 0，守恒通过。

### 重叠改动前后对照（2026-11-30）

默认负载曾有一轮总体 P99 为 39 ms，高于此前的 30 至 35 ms。为检查是否由重叠改动引起，从同一份源码构建两个版本，除 `manifest.json` 外只有 `gateway/main.js` 不同。用同一套脚本，按前、后、后、前、前、后的顺序各跑 60 秒。改动前的总体 P99 为 31、29、29 ms，改动后三轮均为 29 ms，其他验收项全部通过。39 ms 没有复现，没有证据表明重叠改动增加了默认负载的延迟，那一轮升高的原因未知。第二、三轮使用同一改动后构建，连续通过 60 秒验收；测试在开发机上进行，不代替独立压测环境的验收和 60 分钟长测。

## 未执行项与局限

- 本机单机 12 核同时运行全部网关、Worker、Mock 上游、Redis 7.4、PostgreSQL 17 及发生器，尚未执行 60 分钟持续长测、多机分机压测、真实外部 LLM 供应商 30 s / 120 s 满载长流以及跨故障域 Redis Sentinel / PG 备库晋升切换压测；相关结论不由此推导。
