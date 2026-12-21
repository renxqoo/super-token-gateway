# ADR 0020: Super Token Gateway v6 商业级轻量化网关重构决策

- **状态**：提议中（待审阅后进入 Phase 1 实施）
- **基线分支**：基于 `main@87867fb7` 新建独立分支 `v6`（原 `refactor/ledger-hotpath-v5` 与 `perf/ledger-v5-1-commercial` 完整保留为金融强一致双侧账本归档分支）
- **关联方案**：[Super Token Gateway v6 架构设计与量化验收方案](../v6-architecture-and-plan.md)

---

## 1. 背景与问题

截至 `main` 与 v5.1 分支，项目已累计约 **245,501 行非测试代码**（含 86 个 Gateway SQL 迁移与 42 个 Console SQL 迁移），虽然底层账本已做到全耐久 20,832 RPS 与子 1 KiB WAL，但面对开源推广与商业 AI Token 聚合平台的真实竞争环境，存在四处结构性过重问题：

1. **供应商资金池进入实时推理热路径**：16 分片 `supplier_cells`、供应商租约与供应商复式分录让锁序、状态机和排障复杂度成倍放大，而绝大多数商业聚合平台的上游是后付费绑卡月结或软预算告警渠道。
2. **银行清算级三层租约与交付复核过重**：`billing_holds`、`wallet_leases`/`supplier_leases`/`api_key_leases`、8 级全局咨询锁序与 `UNKNOWN` 人工交付复核占用了近 5 万行账本代码；商业聚合站实际需要的是**严格防薅羊毛刷穿 + PG 权威单侧客户账本 100% 守恒一致**，而非把所有控制逻辑塞进上千行 PL/pgSQL 存储过程。
3. **Rust `wasmtime` 沙箱插件与多节点修订确认协议**：`native/` 虽仅 1,903 行 Rust，却迫使开发与构建环境引入 `rustc`/`cargo`/`wasm32-unknown-unknown` 及复杂的发布 ACK/紧急撤销状态机。
4. **双独立数据库 + 自研 `ops-cli` + AOT 双风味发布**：Gateway DB 与 Console DB 物理隔离导致 `apps/console-api`（30,272 行）中充斥大量双向 HTTP 代理、Outbox 投影消费与双库围栏代码；`apps/ops-cli`（11,969 行）与 Bun Canary AOT 分裂大幅抬高了 3 分钟开箱门槛。

---

## 2. 核心架构决策

### 决策 1：保留三服务 + 双前端分离，合并为单一 PostgreSQL 17 数据库

- **保留职责清晰的 3 个服务端应用 + 2 个独立前端**：
  - `apps/gateway`：纯推理数据面（`api.<domain>`，仅暴露 `/v1/*`、`/livez`、`/readyz`、`/metrics`），故障、性能与安全边界完全独立，支持无状态水平扩展。
  - `apps/console-api`：商业控制面（`app.<domain>/api/v1/*` 与 `admin.<domain>/admin/v1/*`），负责账号与 OAuth、组织/Key、渠道与定价、支付/套餐/发票/兑换码/返佣及报表。
  - `apps/worker`：后台异步任务与选主维护（PG advisory lock 选主），负责 Redis↔PG 对账、渠道探活、社区模型价格目录同步、套餐周期重置、过期赠金回收、月分区预建与冷月清理。
  - `apps/front-client`（`app.<domain>`）与 `apps/front-admin`（`admin.<domain>`）：保持双前端架构，Cookie 按子域名 Host-only 严格隔离。
- **合并为单一 PostgreSQL 17 数据库**：彻底移除双库投影、内部 HTTP 代理、Outbox 同步与双库围栏，从单一基线迁移 `0001_v6_baseline.sql` 起步；`console-api` 变更配置或资金入账后通过 Redis Pub/Sub 与 `balance_version` 原子校准通知所有 `gateway` 毫秒级生效。

### 决策 2：单侧强一致客户账本 + Redis Lua 实时防刷穿（彻底移除供应商实时资金池）

- **上游渠道去资金池化**：删除 `supplier_cells` 16 分片、`supplier_leases`、供应商预扣与供应商复式分录；改为 **渠道 + 多 Key 号池（`channel_keys`）+ 独立冷却 + 可选软预算上限**。每笔 `usage_charges` 仍使用 `packages/kernel` 精确记录 `supplier_cost_usd_atoms` 以支撑精准毛利报表。
- **资金扣款一致性契约（详见方案 §4）**：
  - **热路径防刷穿**：配置 `REDIS_URL` 时采用 **Fail-Closed Redis Lua 原子预占**（最低余额门槛 + 并发/RPM/TPM + 组织可用额度 + Key 日/月/终身限额 + 带 TTL 的 `hold`）；未配置 `REDIS_URL` 的本地/单测模式回退同接口 `MemoryQuotaGuard`。
  - **PG 权威同步微批结算**：推理结束后在 2–5 ms 同步微批（最多 256 笔/批）的单一 PostgreSQL ACID 事务内，按 `organization_id ASC` 升序加行锁完成：`INSERT usage_charges`（`request_id` 唯一幂等）→ 按 **订阅套餐 → 最早过期赠金 → 现金余额** 顺序扣减 → 写入不可变 `wallet_transactions` → 原子递增 `wallets.balance_version` → 聚合更新 `usage_daily_rollups`。
  - **单调版本防乱序回写**：PG 提交后执行 Redis Lua `sync_wallet_balance`，释放 hold 且**仅当 `new_balance_version > cached_version` 时**更新 Redis 余额快照，杜绝并发充值与结算之间的乱序覆盖。
  - **冷数据 O(1) 卸载**：`usage_charges` 保持 `PARTITION BY RANGE (created_at)` 按月分区，归档核验后支持 O(1) `DETACH PARTITION + DROP TABLE`，历史趋势由 `usage_daily_rollups` 永久承载。

### 决策 3：企业/组织创建时锁定单一结算币种（`USD` 或 `POINTS`）

- 每个 `organization` 在创建时锁定不可变的 `settlement_currency`（`USD` 纳美元 `10^-9` 或 `POINTS` 微积分 `10^-6`），同一组织下的钱包、赠金、套餐、Key 限额、资金流水、账单扣费与返佣全部统一使用该币种原子单位，彻底消除跨币种混账。
- 模型参考价与上游成本统一锚定 `USD` 纳美元，积分组织按 `points_per_usd` 整数倍率（或单模型显式积分覆盖价）计费，并在 `usage_charges` 记录 `fx_rate_snapshot` 与 `supplier_cost_usd_atoms`，保证跨币种企业全站毛利可按统一法币精确汇总。

### 决策 4：技术栈升级、去 Rust 沙箱与容器化开箱

- 统一升级并锁定 **Bun 1.5.0 + TypeScript + Hono v5（`@hono/bun`，ESM-only）+ React + PostgreSQL 17 + Redis 7/8**。
- 移除 `native/` Rust Wasmtime 沙箱、插件修订状态机、`apps/ops-cli` 与 AOT 双风味构建；内容脱敏与风控改为内置纯 TS 模块 + 可选外部 HTTP Moderation Webhook；Provider 适配统一为纯 TS 声明式注册表。
- 原生内置 **GitHub / Google OAuth 2.0 登录（PKCE + state + 防邮箱劫持绑定）**、**统一 Payment SPI（Stripe + 支付宝 / 微信支付 / 易支付）**、订阅套餐、电子发票、兑换码与邀请返佣。
- 交付标准根 `Dockerfile` + `docker-compose.yml` + 内置三子域名 Caddy 模板，确保全新环境 1 条命令 3 分钟内拉起并完成首条请求。

---

## 3. 备选方案与取舍

| 决策项     | 采纳方案                                                       | 备选方案                               | 舍弃备选原因                                                                                  | 重评触发条件                                                   |
| ---------- | -------------------------------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 服务形态   | 保留 `gateway` + `console-api` + `worker` 三应用，共享单 PG 库 | 合并为单一后端进程                     | 推理数据面与控制面/大报表导出/支付回调需保持故障、性能与安全隔离，且需支持 `gateway` 独立横扩 | 极少数单机嵌入式场景可直接同镜像跑三进程                       |
| 消费落盘   | Redis Lua 实时预占 + PG 同步微批结算（2–5 ms）                 | 纯异步内存缓冲 / Redis Stream 后台落盘 | 同步微批仅增加 2–4 ms，却保证响应成功即 100% 落盘 PG、零明细丢失且免维护额外消息队列          | 单集群持续写超 30,000 RPS 触及单主 PG 上限时引入分片或流式消费 |
| Redis 故障 | 生产配置 `REDIS_URL` 时 Fail-Closed（返回 `503`）              | 降级直查 PG 扣费或 Fail-Open 放行      | Fail-Open 会被瞬间刷穿上游账单；直查 PG 会把高并发直接打垮主库连接池                          | 引入多可用区 Redis Sentinel / Cluster 解决高可用本身           |
| 币种模型   | 组织级不可变 `settlement_currency`（`USD` / `POINTS`）         | 平台全局二选一或单组织多币种钱包       | 组织级锁定同时支持出海美元企业与国内积分企业，热路径却只需处理单一 `bigint` 原子值            | 同一法人组织明确要求单账户混用多种结算币种                     |

---

## 4. 不可妥协的工程红线

1. 遵循 `AGENTS.md`：全仓库所有代码与 SQL 文件**严禁任何代码注释**；严禁 `any`、严禁跳过断言或调低覆盖/性能阈值。
2. 资金扣款一致性（不变量 I1–I6）必须通过全自动 `auditBillingConservation(db, redis)` 校验，在并发结算、并发充值、退款、兑换、返佣、强杀恢复与冷月分区卸载后严格保持 **`0` 原子偏差**。
3. 保留 `packages/ai` 协议转换与 `packages/kernel` 精确整数计价能力，以自动化 Agent 兼容矩阵守护 Claude Code、Cursor、Codex 与主流 SDK 零报错体验。
