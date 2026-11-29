# Provider 与内容插件整合性能对照

基线为 `30ec897`，候选为 Schema `2026112903` 的构建，包含 Provider 模型规则、媒体回包解析及流式插件链整合。两个版本使用同机 Apple M6、Bun 1.4.6-canary.1、PostgreSQL 17.12 和相同的 Wasmtime 动态库。PostgreSQL 开启 `fsync`、`full_page_writes` 和 `synchronous_commit`。两轮按基线、候选、候选、基线顺序串行运行。每档报告两轮中位数。

```sh
BENCH_DIST_DIR="$dist" BENCH_SECONDS=8 BENCH_JSON_CONCURRENCY=256,512 bun run bench:single
BENCH_DIST_DIR="$dist" BENCH_GATEWAY_NODES=1 BENCH_SOAK_SECONDS=10 BENCH_SOAK_RPS=1800 BENCH_SOAK_CONCURRENCY=256 bun run bench:prod --mixed-soak
```

| 工作负载                     |  基线 RPS |  候选 RPS | 吞吐变化 | 基线 P99 | 候选 P99 |
| ---------------------------- | --------: | --------: | -------: | -------: | -------: |
| 短 JSON，256 并发            | 18,178.95 | 19,953.35 |   +9.76% | 18.24 ms | 17.79 ms |
| 短 JSON，512 并发            | 19,632.90 | 20,642.60 |   +5.14% | 33.05 ms | 34.25 ms |
| 混合负载，固定投递 1,800 RPS |  1,795.68 |  1,795.59 |   −0.01% |    28 ms |    28 ms |

短 JSON 的逐轮吞吐变化分别为 +13.85% 和 +5.78%（256 并发），以及 +6.64% 和 +3.68%（512 并发）。混合负载每轮完整完成 18,000 笔，分别包含 50% 普通 JSON、25% 普通 SSE、12.5% WASM 脱敏 JSON、12.5% Webhook 审核 SSE。各轮零错误、零重复结算、排空后零活跃租约。混合负载逐笔核对用量和扣费，所有轮次通过账务守恒。这是本机短时结果，混合负载衡量固定速率下的表现。

## 局部对照

| 场景                                      |          基线 |          候选 |   变化 |
| ----------------------------------------- | ------------: | ------------: | -----: |
| 合并 Provider 模型规则，每次耗时          |      287.7 ns |      181.1 ns | −37.0% |
| 内容流水线，Webhook 替身                  | 106,579 流/秒 | 108,218 流/秒 |  +1.5% |
| 内容流水线，真实 Wasmtime 与 Webhook 替身 |   1,717 流/秒 |   1,723 流/秒 |  +0.3% |

模型规则测试交替使用三个命中型号和一个未知型号，预热后每轮 50 万次，共七轮。该函数参与执行计划构造，稳定流量会复用缓存计划。内容流水线测试在八路并发下每流输入 48 个文本片段，验证正文、完成状态和每流一次终态 Webhook 调用。两种流场景对每个版本各启动两次，每次取三个窗口。流式吞吐的变化落在窗口间波动范围内。

## 验证状态

类型、lint、格式、OpenAPI、构建、产物和耐久性验证通过。471 项单测及最终网关定向集成 14 项通过。当时全量集成 334 项通过，控制台历史用量升级用例 1 项失败。复测确认临时 PostgreSQL 继承了 `SQL_ASCII`，把历史模型名的 3,000 字节计为 3,000 字符。测试改为显式创建 UTF-8 数据库后，验证了历史模型名的完整值和 1,000 字符长度。

## 执行适配迁移复测

基线为本轮迁移前的构建（Gateway Schema `2026112904`），候选为迁移后的构建（`2026112905`）。同一台 Apple M6 以基线、候选、候选、基线顺序运行，每次依次执行 6 秒短 JSON 和 10 秒混合投递。每次使用独立测试库，PostgreSQL 的 `fsync`、`full_page_writes` 和 `synchronous_commit` 均开启。

```sh
BENCH_DIST_DIR="$dist" BENCH_SECONDS=6 BENCH_JSON_CONCURRENCY=256 bun run bench:single
BENCH_DIST_DIR="$dist" BENCH_GATEWAY_NODES=1 BENCH_SOAK_SECONDS=10 BENCH_SOAK_RPS=1800 BENCH_SOAK_CONCURRENCY=256 bun run bench:prod --mixed-soak
```

| 轮次   | 短 JSON RPS | 短 JSON P99 | 混合 RPS | 混合 P99 |
| ------ | ----------: | ----------: | -------: | -------: |
| 基线 1 |   10,922.50 |    42.96 ms | 1,795.68 |    37 ms |
| 候选 1 |   16,259.70 |    21.58 ms | 1,795.85 |    29 ms |
| 候选 2 |   10,358.70 |    35.73 ms | 1,794.97 |    37 ms |
| 基线 2 |    6,385.30 |    65.81 ms | 1,795.39 |    53 ms |

短 JSON 中位吞吐从 8,653.90 升至 13,309.20 RPS。各版本的两次采样波动较大，样本区间重叠，当前结果不足以确认稳定的吞吐提升。混合流量的中位吞吐为 1,795.54 和 1,795.41 RPS，P99 从 45 ms 降至 33 ms，普通 SSE 的 P99 从 50 ms 降至 35.5 ms。混合测试采用固定投递速率，衡量该负载下的吞吐与延迟。

每轮混合测试完成 18,000 笔，包含普通 JSON、普通 SSE、WASM 脱敏和 Webhook 审核。全部轮次零请求错误、零重复结算，排空后零活跃租约，账务守恒通过。最终 `bun run verify` 通过 482 项单测、343 项集成测试，以及构建、产物和持久性验证。 `bun run test:production` 的数据库权限、PostgreSQL 主备与时间点恢复、Redis Sentinel 故障切换演练通过。
