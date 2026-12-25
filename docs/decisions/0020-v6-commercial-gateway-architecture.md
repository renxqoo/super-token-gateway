# ADR 0020: Super Token Gateway v6 商业级轻量化网关重构决策

- **状态**：已审定（v6.1 业务全量对齐修订版：保留轻量化单库底座，恢复 `main` 多币种、全模态峰谷定价、生态端点、运维排障与企业协作能力）
- **基线分支**：基于 `main@87867fb7` 新建独立分支 `v6`（原 `refactor/ledger-hotpath-v5` 与 `perf/ledger-v5-1-commercial` 完整保留为金融强一致双侧账本归档分支）
- **关联方案**：[Super Token Gateway v6 架构设计与验收总纲](../v6-architecture-and-plan.md)（含 [01 数据模型与账本](../v6/01-data-model-and-billing.md)、[02 多币种与全模态峰谷定价](../v6/02-pricing-and-multicurrency.md)、[03 推理数据面与兼容](../v6/03-gateway-routing-and-compatibility.md)、[04 控制面与双前端](../v6/04-control-plane-and-frontends.md)、[05 量化验收与路线](../v6/05-acceptance-and-roadmap.md)、[06 确定性数值验证基准集](../v6/06-deterministic-verification-vectors.md)）

---

## 1. 背景与问题

基线 `main@87867fb7` 累计 **242,228 行非测试代码**（`.ts`/`.tsx`/`.sql`/`.rs`，其中 `packages/ledger` 含 84 个迁移共 37,097 行，`apps/console-api` 含 42 个独立迁移共 30,272 行）。虽然底层账本已实现高吞吐与强一致，但面对开源 3 分钟开箱与商业 AI Token 聚合平台竞争，存在四处结构性过重问题：

1. **供应商资金池进入实时推理热路径**：16 分片 `supplier_cells`、供应商租约与供应商复式分录使锁序、状态机和排障复杂度成倍放大，而主流聚合平台的上游多为后付费绑卡月结或软预算告警渠道。
2. **银行清算级三层租约与交付复核过重**：`billing_holds`、三层 PG 租约、8 级全局咨询锁序与 `UNKNOWN` 人工交付复核占用了极高研发与运维成本；商业聚合站真正需要的是**严防薅羊毛刷穿 + 单侧客户权威账本 100% 守恒一致**。
3. **Rust `wasmtime` 沙箱与插件修订确认协议**：`native/` 虽仅 1,903 行 Rust，却强依赖 `rustc`/`cargo`/`wasm32-unknown-unknown` 工具链及复杂多节点发布 ACK/紧急撤销状态机。
4. **双独立数据库 + 自研 `ops-cli` + AOT 双风味发布**：Gateway DB 与 Console DB 物理隔离引发大量内部 HTTP 代理、Outbox 投影与双库围栏代码；`apps/ops-cli`（11,969 行）与 Bun Canary AOT 分裂抬高了安装与维护门槛。

---

## 2. 核心架构决策

### 决策 1：保留三服务 + 双前端分离，合并为单一 PostgreSQL 17 数据库

- **保留职责清晰的 3 个服务端应用 + 2 个独立前端**：
  - `apps/gateway`：纯推理数据面（`api.<domain>`，仅暴露 `/v1/*`、`/livez`、`/readyz`、`/metrics`），支持无状态水平扩展，与控制面保持故障、性能与安全强隔离。
  - `apps/console-api`：商业控制面（`app.<domain>/api/v1/*` 与 `admin.<domain>/admin/v1/*`），负责账号与 OAuth、组织/Key、渠道与定价、支付/套餐/发票/兑换码/返佣、审计日志及报表。
  - `apps/worker`：单主后台任务进程（直连 PG 会话 + PG advisory lock 选主），负责孤儿 hold 清扫与 Redis↔PG 对账、渠道探活、社区价格目录同步、渠道软预算检查、订阅周期重置、过期赠金落账、3 个月分区跑道维护与冷月归档清理。
  - `apps/front-client`（`app.<domain>`）与 `apps/front-admin`（`admin.<domain>`）：保持双前端与 6 层依赖规范，浏览器会话采用子域名隔离 Cookie + CSRF 防护。
- **合并为单一 PostgreSQL 17 数据库**：从单一基线迁移 `0001_v6_baseline.sql` 起步，彻底移除双库投影、内部 HTTP 同步代理与 Outbox 消费；为三服务配置独立连接池上限与语句超时（PG `max_connections = 200`，`gateway <= 12` / `3s`，`console-api <= 12` / `15s`，`worker <= 4`）防止报表导出阻塞推理结算。
- **保留并精简 `packages/runtime`**：保留传输池（`http-pool` / `bun-http1*`）、云厂商鉴权（`cloud-auth.ts` 支持 AWS Bedrock SigV4 与 GCP Vertex OAuth JWT）、版本化加密（`crypto.ts`）、路由与生命周期模块；删除 `supplier-funding-cooldowns`、`supplier-accounting-http`、`subsidy-budget*` 等旧账本耦合文件。

### 决策 2：单侧强一致客户账本 + 零泄漏 Redis Lua 实时防刷穿（移除供应商实时资金池）

- **上游渠道去资金池化**：移除 `supplier_cells` 16 分片、`supplier_leases`、供应商预扣与供应商复式分录；改为 **渠道 + 多 Key 号池（`channel_keys`，版本化 AES-256-GCM 密文）+ 单 Key 独立冷却 + 可选软预算上限**。每笔 `usage_charges` 仍精确记录 `supplier_cost_usd_atoms` 以支撑毛利报表。
- **零泄漏 Redis 预占协议**：严禁依赖 Redis 独立 Key 静默 TTL 过期（会导致 `reserved_atoms` 永久泄漏）。所有活跃 hold 统一存放在 Redis **ZSET (`stg:holds:exp`) + HASH (`stg:holds:meta`)**，使用 **30 秒可续租 hold（流式每 10 秒续期）+ 网关实例心跳**；`RESERVE`、`RELEASE_HOLD`、`SYNC_SETTLE` 与 Worker 清扫均在单条幂等 Lua 中通过 `HDEL == 1` 原子扣减 `reserved_atoms` 与 Key 预占额（严格绑定 `RESERVE` 时记录的 `windowKey`），并同步校验 `stg:config:epoch` / `stg:key:revoked:{keyHash}` 与 `next_expiry_ms`（触发到期同步重水化），彻底消灭墙钟过期穿透、跨零点泄漏与撤销窗口。
- **PG 权威同步微批结算与单调版本回写**：
  - 推理结束后通过 **按组织分片的自适应同步微批（低并发 `0.5–1.5 ms`，高并发 `2–5 ms`，上限 256 笔/批）** 在单一 PG ACID 事务内执行：按 `organization_id ASC` 升序锁定 `wallets FOR UPDATE` → 以裸 `ON CONFLICT DO NOTHING` 的 `inserted_charges` CTE 去重同月重复 `request_id`（遇跨月触发器 `23505` 或毒丸行异常时自动二分/逐条隔离，确保 1 条异常绝不拖垮同批其余 255 笔；跨月唯一由 `enforce_usage_charges_uniqueness` + 咨询锁 `88421008` 保护）→ 按 **订阅套餐 → 最早过期赠金 → 现金余额** 顺序扣减 → 写不可变 `wallet_transactions` 与 `api_key_spend_buckets` → 原子递增 `wallets.balance_version`。
  - **所有**触及 `wallets`、`wallet_grants` 或 `subscriptions` 的写路径（结算、充值、单笔账单退款 `CHARGE_REFUND`、订单退款、拒付回冲、过期、重置、兑换、返佣、人工调账）统一收敛于 `packages/billing`，强制按 `organization_id ASC` 锁定 `wallets FOR UPDATE` 并递增 `balance_version`。
  - PG 提交后按批流水线（pipelined）执行 Redis Lua `SYNC_SETTLE` / `HYDRATE_IF_NEWER`：常规更新仅在 `new_ver > cached.balance_version` 时覆盖余额；针对墙钟过期触发的只读重水化，传入 `as_of_ms = redis_time_ms` 计算 `effective_now = GREATEST(now(), to_timestamp($as_of_ms / 1000.0))` 并允许 `(ver == cached.balance_version AND hydrated_as_of_ms > cached.hydrated_as_of_ms)` 刷新 `avail_atoms` 与 `next_expiry_ms`（绝不重置活跃 `reserved_atoms`），彻底消除 `STALE_EXPIRY` 活锁。
- **冷月 O(1) 卸载与 MVCC 安全日汇总**：`usage_charges` 按月分区（启动预建当月 + 未来 3 个月）并携带 `commit_xid xid8 DEFAULT pg_current_xact_id()`；归档核验后 O(1) `DETACH + DROP` 并按 `(month_start, currency)` 在 `usage_charges_archived_months` 留存聚合校验值以保持 I4 分币种永久守恒；`usage_daily_rollups` 由 1 秒合批刷新器 / Worker 仅消费 `commit_xid < pg_snapshot_xmin(pg_current_snapshot())` 增量更新，彻底消除并发提交跳行与热路径行锁争用。

### 决策 3：可配置多币种（内置 `CNY` / `USD` / `POINTS`）、版本化汇率与完整标准定价引擎

- **架构减重不阉割业务**：废弃 Phase 1–5 对 `USD`/`POINTS` 的硬编码与扁平 3 字段定价表，通过增量迁移 `0002_v6_business_parity.sql` 恢复并升级为可配置 `currencies` 表（内置 `CNY` `9` 位小数、`USD` `9` 位小数、`POINTS` `6` 位小数，后台可增配任意法币或虚拟积分）与 `fx_rate_versions` 精确有理数汇率表。
- 每个 `organization` 创建时自由选择任意已启用结算币种；**零流水组织**允许切换币种并原子同步钱包，产生首笔资金/订单/用量记录后由数据库触发器永久锁定，防止单组织混币种错账。
- 100% 接通仓库既有 `packages/kernel/src/pricing/` 引擎（`price_versions` + `pricing_modifiers` + `org_pricing_overrides` + 试算器），在网关内存编译为 `CompiledPricingPlan`，热路径微秒级纯内存计算，完整支持文本/缓存/思考、图片矩阵、视频/音频按秒与分辨率矩阵及步长量化、按次/托管工具、长上下文阶梯价（`cliff`）与峰谷分时（`time_windows`）；单组织余额与配额上限 `< 2^52` 原子以杜绝 Redis Lua 53 位浮点精度损失。
- 同步在单库架构下完整恢复 `main` 的 OpenRouter 生态查询端点、视频异步任务与自动退款、非阻塞分区请求排障日志、渠道一键测活/健康看板/手工熔断干预/上游余额、模型批量发现上架、客户告警与路由偏好、轻量化企业成员子配额护栏、改密/会话管理与异常用量监控。

### 决策 4：技术栈升级、模块分层与安全闭环

- 统一锁定 **Bun 1.5.0 + `@types/bun@1.5.0` + Hono `5.x` + TypeScript + React + PostgreSQL 17 + Redis 7/8**，并统一各工作区 `zod` 版本；移除 `native/` Rust 与 `apps/ops-cli`，清理 `packages/ai` 中 14 个 WASM 专用导出并同步更新 `tests/unit/architecture.test.ts` 与 `scripts/openapi.ts`。
- 将支付适配器拆分为独立 `packages/payments`（内置 Stripe、支付宝 RSA2、微信支付 v3 验签+AEAD 解密、易支付主动查单核验 `act=order`），严格区分自愿退款与强制拒付回冲规则，并补齐 `payment_refunds`、`platform_settings`、`admin_audit_logs`、`api_key_spend_buckets`、`redeem_code_claims`。
- 原生内置 **GitHub / Google OAuth 2.0 登录**：Redis `GETDEL` 单次 `state` + PKCE（S256）+ HttpOnly Cookie Nonce + 相对路径 `return_to`（`/^\/(?![\/\\])/`）校验 + **防预注册账号劫持**（本地未验证邮箱自动关联时原子清空旧密码、吊销全部旧会话/旧 API Key/未决邀请与非自身成员关系，且拒绝已禁用账号）；浏览器 Cookie 会话启用 `SameSite=Lax` + `__Host-`（HTTPS）+ 对全部非安全方法（含 `application/json`，仅豁免支付 Webhook）生效的自定义 `Origin`/`Sec-Fetch-Site` CSRF 防护。

---

## 3. 备选方案与取舍

| 决策项          | 采纳方案                                                       | 备选方案                                  | 舍弃备选原因                                                                                                             | 重评触发条件                               |
| --------------- | -------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| 服务形态        | 保留 `gateway` + `console-api` + `worker` 三应用，共享单 PG 库 | 合并为单一后端进程                        | 推理面与大报表/支付回调需保持故障、性能与安全隔离，且需支持 `gateway` 独立横扩                                           | 仅极端嵌入式单机需求                       |
| Redis Hold 回收 | ZSET + HASH + 30s 可续租 hold + 幂等 Lua `HDEL == 1`           | 独立 Key `EXPIRE 600s`                    | 独立 Key 静默过期会永久泄漏 `reserved_atoms`，且 600s 内无法区分强杀孤儿与长推理                                         | 无（ZSET+HASH 是唯一零泄漏模型）           |
| 消费落盘        | Redis Lua 预占 + 自适应 PG 同步微批结算（低载 `0.5–1.5 ms`）   | 纯内存异步队列落盘                        | 同步微批保证返回 `200` 即 100% 落盘 PG、零明细丢失，且无需维护额外消息队列                                               | 单集群持续写超 30,000 RPS 触及单主 PG 上限 |
| 日汇总写入      | 1 秒合批刷新 / Worker 水位线增量更新 `usage_daily_rollups`     | 在每笔微批事务内同步 `ON CONFLICT UPDATE` | 同步更新热点 `(day, org, key, model, channel)` 会导致跨节点行锁排队与 WAL 放大，冲击 `<= 900 B/req` 与 `>= 22k RPS` 门槛 | 单日调用极低且要求零毫秒报表实时性         |
| Redis 故障      | 生产配置 `REDIS_URL` 时 Fail-Closed（`503`）                   | Fail-Open 或直查 PG 扣费                  | Fail-Open 会被瞬间刷穿上游账单；直查 PG 会打垮主库连接池                                                                 | 引入多可用区 Redis Sentinel / Cluster      |

---

## 4. 不可妥协的工程红线

1. **零代码注释**：遵循 `AGENTS.md`，所有 `.ts` / `.tsx` / `.sql` 文件严禁任何代码注释；严禁 `any`、严禁 `skip` 或弱化断言与验收阈值。
2. **合理模块拆分（严禁机械按 800 行截断）**：所有文件必须按领域职责与逻辑边界自然内聚组织，单文件 `<= 800` 行，禁止创建 `*-part1.ts` / `*-part2.ts` 或无意义的纯转发壳文件。
3. **资金守恒零偏差**：不变量 I1–I6 经 `auditBillingConservation(db, redis)` 机械校验严格为 **`0` atoms 偏差**，并须通过独立只读对抗审查至 `VERDICT: CLEAN`。
