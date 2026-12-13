# ADR 0009: 企业级 Bun 主力架构（Gateway + Worker、精简微批 PG 核心账本、智能路由与插件管道）

> 当前实现索引。部署、数据库角色和故障恢复见 [ADR 0011](0011-production-operations.md)，Console 的独立数据库和 API 同步边界见 [ADR 0013](0013-personal-and-team-billing-accounts.md)。[系统架构](../../architecture.md) 汇总当前代码的模块、数据流和拓扑。下文保留决策时的目标与阶段数据。

- **状态**：已实施并验收通过（单机实测 12,930 RPS / 0 错误 / 全量守恒；唯一 WASM 运行时为原生 Rust `wasmtime` FFI 池化沙箱）
- **日期**：2026-11-21
- **适用范围**：`apps/gateway`、`apps/worker`、`native/plugin-wasmtime`、`packages/{kernel,contracts,ai,plugin-engine,ledger,runtime}`（后续同仓扩展 `apps/business` 业务系统）

---

## 1. 背景、目标与非目标

### 1.1 问题根因

1. **旧 v2 三进程栈性能与维护双瓶颈**：单笔请求跨 20+ 张表写约 45 KB PG WAL，4,600+ 行巨型 PL/pgSQL 消耗约 20 ms PG CPU/笔，加上 Gateway → Core API 4 次同步 mTLS RPC 与每条 SSE 流死占 1 个插件槽位，实测仅稳定通过 175 RPS。
2. **临时 Go 原型造成双轨并存**：`apps/v3-engine` 验证了单机物理极限，但不具备多协议、多批次 lot 账本、插件处理 LLM 内容与易部署控制面，与 v2 形成新旧两套代码并存。

### 1.2 核心目标

1. **高性能与高可用**：以 **Bun 1.4.4 / TypeScript 为唯一主力栈**，依托标准 PostgreSQL + 可选 Redis，通过精简核心账本表、同钱包微批聚合提交、本地配置快照与无状态水平扩展，实现单机万级 RPS 能力与万级并发长 SSE 稳定运行。
2. **扣款准确无差错（绝对底线）**：100% 保留精确 `BigInt` 有理数单次向上取整、多币种/积分 `atoms`、多批次 `CASH`/`GRANT` lot（优先级、有效期、模型/操作限定、过期不复活）、原路退款、有界授信/欠款补扣/争议冻结、客户+供应商双侧双式平衡分录、`UNKNOWN` 挂账闭环与零模型正文持久化。
3. **可扩展的 LLM 内容处理插件体系**：内置主流官方协议原生高速实现；通过 **极薄 Rust `wasmtime`（`bun:ffi` 同进程池化）** 与 **外部 HTTP Webhook 风控插件**，安全隔离地对 LLM 请求与返回（含流式 SSE）进行脱敏、合规审查、改写与拦截止损。
4. **智能路由与故障动态切换**：基于优先级分层、策略选路（`WEIGHTED`/`ROUND_ROBIN`/`LEAST_LATENCY`）、实时 EWMA 延迟、单调时钟熔断器与 429 冷却期，在渠道故障时自动无缝切换至健康备用渠道，且严格保证绝不向客户重复扣款。
5. **双系统解耦与极简部署**：业务系统（用户/积分/Model CRUD，后续同仓 `apps/business` 开发）与本阶段交付的 **Gateway + Worker** 物理分库、通过幂等内网 API 与异步 Outbox 契约解耦；单机 `all-in-one` 模式仅需 `Bun + PostgreSQL` 即可一键运行，集群按需水平扩容。
6. **零双轨并存**：重构收口后彻底移除 `apps/v3-engine`、`apps/core-api`、`apps/core-worker`、`packages/core-client`、旧 Go stdio `packages/plugin-host` 及旧 60+ 表巨型 PL/pgSQL，全仓只保留一套最新实现。

### 1.3 非目标（本阶段排除）

- 不在本阶段开发 `apps/business` 商业用户中心、登录鉴权、支付渠道对接或运营前端（本阶段只冻结其与 Gateway + Worker 之间的内网管理 API 与 Outbox 契约）。
- 不自研多节点分布式共识/Quorum WAL 存储集群；持久化与高可用完全依托标准 PostgreSQL（主备/RDS）与标准 Redis。
- 不持久化任何模型输入/输出文本、工具参数或媒体正文。

---

## 2. 系统架构与模块职责

```mermaid
flowchart LR
    BIZ["系统 A: apps/business (后续同仓)<br/>用户/积分/Model CRUD 与商业前台"] -->|"内网幂等管理 API<br/>(配置同步 + 充值/退款/调账)"| INT["Gateway 内网管理端口<br/>/internal/*"]
    Client["Client (HTTP/1.1 / H2 / SSE)"] --> GW["apps/gateway (无状态 Bun 多进程)<br/>本地配置快照 + 批量配额<br/>智能路由/熔断/动态切换<br/>原生多协议 + 插件管道<br/>2-5ms 微批同钱包聚合账本"]
    GW <-->|"bun:ffi 同进程池化<br/>Fuel 抢占 + 内存页重置"| WASM["native/plugin-wasmtime<br/>极薄 Rust WASM 沙箱"]
    GW <-->|"微批滑窗送审<br/>独立超时/熔断/降级"| HOOK["外部 HTTP Webhook 风控"]
    GW -->|"SSRF/DNS Pinning<br/>故障自动切换"| LLM["多上游 LLM 供应商"]
    GW <-->|"精简 5 表微批原子事务<br/>PG 单一事实源"| PG[("标准 PostgreSQL 17<br/>唯一权威账本 + 配置表")]
    INT --> PG
    INT -.->|"版本号快照增量推送<br/>(内存/Redis PubSub)"| GW
    WK["apps/worker (PG Lease 高可用守护)<br/>UNKNOWN 恢复 / 欠款补扣<br/>过期Lot清算 / Cell重平衡<br/>Outbox 投递 / 月度归档"] <--> PG
    WK -->|"异步 Outbox 账单明细回流"| BIZ
```

### 2.1 目标目录边界（单栈唯一实现）

| 路径                     | 职责                                                                                                                                                                                                                    | 权威状态归属                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `apps/gateway`           | 公网推理网关（`/v1/*`）+ 独立端口内网管理/资金 API（`/internal/*`），支持 `--mode=all-in-one\|gateway`                                                                                                                  | 无持久化权威状态；内存持有配置快照、路由健康/熔断态与微批队列 |
| `apps/worker`            | 后台高可用守护（PG Advisory Lease 选主）：`UNKNOWN` 恢复、欠款自动补扣、过期 lot 清算、供应商 Cell 重平衡、Outbox 事件投递、月度分区与冷归档                                                                            | 后台任务租约与投递游标                                        |
| `apps/mock-providers`    | 独立 Hono 测试上游替身（零内部依赖）                                                                                                                                                                                    | 仅测试态                                                      |
| `native/plugin-wasmtime` | 极薄 Rust `wasmtime` 沙箱共享库（~600 行）：AOT 池化、内存硬上限、Fuel 抢占、实例内存页清零、同步/异步双通道 `bun:ffi` ABI                                                                                              | 编译后模块缓存与实例池                                        |
| `packages/kernel`        | 零外部依赖纯函数：`BigInt` 有理数精确计费（`NUMERIC(38,0)`）、规范 JSON、维度与错误契约                                                                                                                                 | 无状态                                                        |
| `packages/contracts`     | 公开推理、内网配置/资金同步、插件 Manifest/Hook、Outbox 事件的 Zod Schema 与类型契约                                                                                                                                    | 无状态                                                        |
| `packages/ai`            | 最底层模型能力库，不依赖其他 `@gateway/*` 包：模型词汇、四协议转换与零缓冲流式 SSE 解析、Provider 声明式适配、出站请求计划（2026-12-06 起合并原 `packages/protocol`，见 [`@gateway/ai` 重构设计](../migrations/ai.md)） | 无状态                                                        |
| `packages/plugin-engine` | 统一插件管道编排（Rust `wasmtime` FFI 绑定 + 外部 HTTP Webhook 执行器 + 有界滑窗缓冲 + Ed25519 包验签）                                                                                                                 | 插件实例与熔断态                                              |
| `packages/ledger`        | 精简 PG 核心账本 Schema、单一基线迁移、`BigInt` 领域状态机、2–5 ms 同钱包微批提交器、账务守恒校验与归档工具                                                                                                             | **PG 核心财务表唯一写入层**                                   |
| `packages/runtime`       | SSRF/DNS Pinning 传输层、加密/签名（AES-GCM/HMAC/Ed25519/SigV4）、本地+Redis 批量限流、智能路由健康与熔断器                                                                                                             | 本地/Redis 限流与健康态                                       |

### 2.2 彻底清理的旧双轨代码（实施完毕后零残留）

- 删除：`apps/v3-engine`、`scripts/v3-engine.ts`、`apps/core-api`、`apps/core-worker`、`packages/core-client`、`packages/plugin-host`（含旧 Go stdio `native/`）、`packages/plugin-sdk`、`packages/adapters`（协议层迁入 `packages/protocol`）、`packages/storage`（财务与目录层重构入 `packages/ledger`）、空目录 `apps/admin` 与 `apps/client`。

---

## 3. 智能路由与渠道故障动态切换

### 3.1 候选过滤与排序（纯内存，< 10 µs）

1. **快照查表**：根据 `(model, operation)` 取出全部已启用 `routes`（关联 `channel`、`upstream_account`、客户价目与供应商成本价目）。
2. **硬过滤**：剔除禁用路由/渠道、协议不支持项、熔断状态 `OPEN`、处于 429 冷却期（`cooldown_until > now`）、或本地已知供应商账户冻结/耗尽的渠道；若模型不支持所请求托管工具且无计量维度，直接返回 `422 unmetered_tool`。
3. **分层选路**：按 `priority DESC` 分组，同优先级内按模型策略无放回排序：
   - `WEIGHTED`：按 `weight * health_factor` 加权随机；
   - `ROUND_ROBIN`：进程内原子计数轮询；
   - `LEAST_LATENCY`：按渠道实时 EWMA 延迟（`0.8 * prev + 0.2 * sample`）升序。

### 3.2 单调时钟熔断状态机与 429 冷却

- 全部时间基于单调时钟（`performance.now()`），免疫系统挂钟回拨：
  - `CLOSED → OPEN`：连续可重试上游失败 `>= failureThreshold`（默认 3）或滑动窗错误率 `> 50%`（样本 `>= 10`）；熔断时长 `openDurationMs`（默认 15s，指数退避上限 120s）。
  - `OPEN → HALF_OPEN`：冷却到期后仅放行 1 路并发探针；探针成功立即重置为 `CLOSED`，失败立即回到 `OPEN`。
  - **429 精准避让**：解析上游 `Retry-After`（默认 5s，上限 60s）写入 `cooldown_until`，立即切走且不将临时限流误判为永久宕机。多个 429 的冷却期重叠时，保留最晚的截止时间。
  - **渠道鉴权故障快速隔离**：上游返回渠道级 `401`/`403`（上游 Key 失效或欠费）立即进入长冷却（60s）并上报渠道故障告警，自动切换备用渠道。
  - **集群同步**：多实例部署时通过 Redis Pub/Sub 异步广播熔断/冷却事件（零同步阻塞）。

### 3.3 动态故障切换与资金安全边界（核心铁律）

| 故障阶段与类型                                                                                                            | 是否允许动态切换                                                | 旧 Attempt 供应商侧资金处理                                                 | 客户侧资金处理                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Pre-First-Byte 确定未消费失败**：TCP/DNS/TLS 失败、连接超时、`429`、`500`/`502`/`503`/`504`/`529`、渠道 Key `401`/`403` | **允许**（上限 `max_attempts` 默认 3，受总请求 deadline 约束）  | 标记 `FAILED`，原子释放旧 attempt 的供应商 Cell 预扣                        | **绝不重复预扣/扣款**；仅保持单一请求 `billing_hold`，若备选渠道更贵则原子补足差额预扣，最终按成功渠道价目精确结算 |
| **Pre-First-Byte 结果未明**：请求已发出后遭遇断连或读头超时                                                               | **按路由策略可选**（仅幂等请求或路由允许 `retry_on_ambiguous`） | 标记 `UNKNOWN`，**保留旧 attempt 供应商风险预扣**交 Worker 对账，不静默释放 | 客户侧始终只按最终成功的唯一 `selected_attempt` 结算一次；若全部尝试均未明则保留客户 `UNKNOWN` 占位                |
| **不可重试客户端错误**：`400`、`404`、`413`、`422`、上游内容政策拒绝                                                      | **禁止切换**，直接返回                                          | 标记 `FAILED`，原子释放供应商预扣                                           | 原子释放客户 `billing_hold`（0 扣费）                                                                              |
| **Post-First-Byte（已向客户端输出首字节 SSE）**                                                                           | **禁止切换**（防止半截拼接另一模型正文）                        | 按已观测 usage 结算或保留 `UNKNOWN` 风险，同时触发故障渠道降权/熔断         | 按已确认证据结算或挂 `UNKNOWN` 待对账，明确返回错误终止帧                                                          |

当前候选有同模型备路、尝试预算充足且路由开启歧义重试时，Gateway 在交付 SSE 响应前等待第一条可处理的帧。上游在空流或仅发心跳后结束，按结果不明的尝试处理，继续由现有切换策略和歧义预算决定是否换路。主路供应商预扣保留对账，客户只结算最终成功的尝试。

### 3.4 网关推理请求的数据流

公开 HTTP 入口先做节点级准入，再进入 `apps/gateway/src/proxy.ts`。请求准入使用一份目录快照验证 API Key、账单账户及模型权限，在读请求体前占用账户本地并发槽，解析后按输入估算申请共享配额。候选路由使用同一份快照，每次尝试各自应用内容策略、上游适配和价目。

推理编排负责预算、尝试顺序和是否切换。无幂等键且支持预建连接时，先取得连接，再发起首次预扣。带幂等键的请求由账本识别重放。真实派发需要 PostgreSQL 预扣成功。切换复用同一笔客户预扣，由账本原子更新供应商尝试及可能的客户补足额。能证明未执行的失败可以释放，派发结果未明时保留对账所需的预扣和供应商请求 ID。

核算组件以当前请求快照生成客户和供应商报价，记录账本确认的客户预扣额，并用同一尝试的价目组装预扣、切换和结算指令。上游准备组件负责序列化及预建连接。

新预扣的幂等指纹使用渠道策略改写前的规范化请求，换渠道或调整脱敏策略仍可识别同一请求。选路前查询和账本预扣事务使用同一种带版本前缀的指纹。历史记录未保存重建指纹所需的正文，原幂等键继续占用，查询到旧摘要时返回 `409 idempotency_conflict`。

收到上游响应后，按缓冲响应、媒体 SSE 或会话 SSE 处理。声明式与 WASM 流适配各自解析上游帧，会话输出共用内容策略和用量结算。响应处理只提交绑定到当前尝试的证据。直接结算及租约结算均在预扣行锁内核验供应商尝试、渠道和币种，再解绑租约或写入资金。同账号切换可保留租约，结算仍须匹配切换后的供应商尝试。已独立结算的供应商尝试仅能由带有已核实结算证据的客户对账路径完成客户结算。`x-gateway-channel` 优先携带可安全写入 HTTP 响应头的渠道展示名。展示名无法直接使用时，响应头携带稳定的渠道 ID。

校验 SSE 响应头后，中继接手请求资源，结算确认后才发送成功终态。响应初始化失败时，请求层取消上游并完成核账状态和资源清理。正常结束、客户端取消、停机和插件撤销沿同一资源清理路径归还配额、探针及缓冲预算。完整终态后的 SSE 注释行不影响结算。上游 EOF 缺少成功终态或带有未闭合的业务帧时，按断流处理。断流和客户端取消会在释放请求资源前取消并等待尚未完成的 Webhook 审核。

对话型流式请求在上游响应头前因客户端取消时，已可能派发的请求按零客户扣款释放客户预扣，供应商预扣保留待对账。严格模式沿用等待可信用量的客户待对账路径。经确认尚未派发的当前尝试仍按原释放规则处理。

缓冲 SSE、实时 SSE 正常结束和中断使用同一个用量选择入口。上游用量、暂报零、截断和计费证据缺失沿用协议回归测试。客户与供应商的价格快照可以包含降价阶梯，因此不能对全区间直接二分。估算保留已确认用量，在 0 到 10,000 的比例网格内只缩放缺失项。输入与输出数量随比例单调不减，两侧阶梯索引也单调不减，因此同一对阶梯索引形成连续区间。同一区间中固定价目、非负费率和非减量化使费用单调不减。算法从最高区间向下搜索，在首个可行区间找最大比例。缺失阶梯所需的输入证据时交给原结算策略处理。

分阶段验证覆盖归一化用量与缓存凭证、UTF-8 流切片、首包前取消、回执重放和资金守恒。价格性质用独立穷举比较，授信和 PostgreSQL 事务竞态以现有集成和容灾用例验证。供应商已经生成但网关没收到的用量仍依赖供应商账单。

文本流中断后复用同一结算入口。供应商已提供最终输出数量且所需计费维度齐全时，使用实际用量，在预扣授权内结算。最终零输出允许只按已确认的输入等计费项结算，释放客户剩余预扣。审核拦截时的估算把未缓存、缓存读取和缓存写入的输入合计为提示总量，不重复计算。普通 Chat 将所有候选结束后的独立用量帧视为最终证据，附在结束分块上的用量在收到 `[DONE]` 后确认。收到正文之前断开、仅有暂报零值或计量冲突时，缺少可结算证据的请求进入 `UNKNOWN`。兼容的部分流可按 `STREAM_ESTIMATED_SETTLEMENT` 继续使用已观察用量和估算，访问日志以 `observed_partial` 或 `estimated` 标记来源。逐笔回执经 Worker 对账，客户账单沿用请求唯一约束。

上游故障按以下规则返回，客户端收不到底层传输错误的原始消息：

- 派发后，响应头到达前或非流式响应体读取中断时返回 `502 upstream_error`，超时返回 `504 upstream_timeout`，协议错误保留自身错误码。预扣转为 `UNKNOWN`。响应体中断、超时或分块格式错误计入渠道健康。
- 非流式响应超过大小上限时返回 `502 invalid_upstream`，预扣转为 `UNKNOWN`，不影响渠道健康和路由失败统计。
- 对话或旧版 Completions 的非流式请求，成功响应不是 JSON 时返回 `502 invalid_upstream`，预扣转为 `UNKNOWN`。
- 上游错误状态不在 400 至 599 之间时，包括重定向，返回 `502 upstream_error`。
- 流中断时，错误帧使用固定消息。网关自身的协议错误保留原消息。
- 异步任务查询遇到传输中断、超时或响应过大时返回 `502 upstream_poll_failed`，任务和资金状态不变，可以再次查询。

账本是预扣、结算、分录和 Outbox 的持久化所有者。Worker 使用相同账本执行失效预扣与租约回收、核账轮询及事件投递。推理路径以原有 HTTP 和 PostgreSQL 集成用例验证预扣顺序、切换唯一结算、流终态、取消、撤销及守恒，部署和数据库升级沿用当前流程。

Console 的准入同步拥有组织状态、账单账户与 API Key 的写入，目录同步拥有上游账户、渠道、模型、路由与价目写入。目录同步通过准入组件确认价格覆盖所需的账单账户。后台重试沿用相同的写入接口，并负责选主、待同步筛选和停止信号。

Redis 连接组件负责主节点发现、连接切换及健康探测。配额组件负责令牌的申请、释放与恢复，并在连接重新开放前确认上一次连接的在途许可。申请超时后立即向请求返回不可用，并恢复同批待释放的许可。原申请仍在途时保留其批次名额，收到迟到的执行结果后再次清理可能已写入的许可。若名额耗尽时有在途申请超时，等待和新到的申请均返回不可用，直到有名额归还。迟到的脚本未命中响应终止本次申请。

---

## 4. 精简微批 PG 核心账本与数据结构设计

### 4.1 财务不变量底线（数据库硬约束 + 领域层双重守卫）

1. **金额类型**：单笔金额与当前资金头寸使用整数原子单位 `NUMERIC(38,0)`，钱包的累计消费和过期额使用非负有限整数 `NUMERIC`。TS 侧用 `BigInt`，支持 3–8 位币种或积分代码（如 `USD`、`CNY`、`PTS`）。
2. **精确计费**：所有计量维度按有理数 `numerator / denominator` 通分求和后**单次向上取整**，无任何浮点运算。
3. **Lot 守恒铁律**：`wallet_lots` 每行强制数据库约束 `issued_atoms = available_atoms + reserved_atoms + spent_atoms + expired_atoms`，且各项 `>= 0`。
4. **过期不可复活铁律**：结算返还多余预扣或退款回流时，若原 lot 已过期（`expires_at <= now()`），必须转入 `expired_atoms`，严禁重新变为 `available_atoms`。到期以 PostgreSQL 时钟为准：锁定批次的查询取得全部行锁后读取一次数据库时间，再换算成进程单调时钟上的截止时间。节点系统时钟的偏差和等锁时间不影响判断，查询结果的返回延迟仍会计入。
5. **双式平衡与不可变铁律**：`ledger_entries` 禁止 `UPDATE` 与 `DELETE`；同一 `journal_id` 至少 2 条分录且 `SUM(atoms) = 0`。
6. **唯一计费幂等铁律**：`billing_charges.request_id` 全局唯一；充值/退款/调账按 `(scope, external_ref)` 唯一且校验载荷 SHA-256 指纹冲突（`409`）。
7. **隐私红线**：任何表、日志、Outbox 事件均不存储 LLM 输入/输出正文或工具参数。
8. **Key 支出窗口**：窗口按 PostgreSQL 时间滚动。Key 有限额时，创建预扣和切换供应商补足的金额都会占用限额，并记入 `billing_holds.key_reserved_atoms`。该值大于零的预扣，费用全额计入已用金额；即使之后取消限额，费用仍照常计入，继续补足的金额也照常占用。该值为零的预扣，费用不计入授权预算。不限额 Key 的消费查询按当前窗口内的账单净额显示实际支出。费用按预扣创建时间归入窗口，精确到毫秒。退款和调账只修改计入过原费用的窗口，没有限额期间也照常修改。取消限额后重新设置时保留已用金额，不补计未占用过限额的费用。
9. **Key 窗口切换**：切换窗口类型不减少已用金额，只有显式重置和周期滚动会归零。
   - **三个计数**：`api_keys` 的 `spend_window_start`、`spent_atoms` 记录当前生效的窗口，`monthly_*` 记录本月，`lifetime_*` 记录上次显式重置（没有重置过则为 Key 创建）以来的累计。三者按第 8 条的同一规则各自计入费用、退款和调账。显式重置同时清零三者。
   - **切换**：先按原类型滚动，再比较起点。`MONTHLY`、`LIFETIME` 的对应计数起点早于当前窗口时，改用该计数。否则保留当前起点和已用金额，到新类型的下一个周期才归零，期间已用金额可能高于新限额。`spend_window_changed_at` 在锁定 Key 行后取数据库时间，早于或等于它的周期边界不触发滚动。
   - **往返切换**：切到较短的窗口并发生滚动后再切回，仍能得到本月或累计金额。切到较长的窗口后再切回较短的窗口，较大的已用金额保留到下一个周期。
   - **没有限额时**：更新已有 Key 时如果没有限额，保留原窗口类型并继续滚动，重新设置限额时才按新类型切换。
   - **升级**：迁移 `0017_key_spend_window_switch.sql` 只新增列，以迁移时的当前窗口初始化本月和累计计数，不从历史账单推算更早的费用。旧版节点只更新当前窗口，因此先迁移并应用角色授权，全部节点更新后再切换窗口类型。

### 4.2 精简核心表结构（热路径仅触碰 5 张核心表，目标 PG WAL ≤ 2–3 KB/笔）

#### A. 配置与路由表（由 `/internal/*` 写入，Gateway 启动加载并内存热更新，热路径 0 DB 读）

- `projects (id PK, external_ref UNIQUE, name, currency, rpm, tpm, concurrency, enabled, config_version, created_at, updated_at)`
- `api_keys (id PK, project_id FK, verifier UNIQUE, prefix, role, allowed_cidrs text[], models text[], operations text[], enabled, expires_at, created_at)`
- `upstream_accounts (id PK, name, state CHECK('ACTIVE','DISABLED','RECONCILE_REQUIRED'), revision, created_at)`
- `channels (id PK, account_id FK, name, kind, base_url, secret_ciphertext, rpm, concurrency, enabled, routing_policy jsonb, config_revision, updated_at)`
- `models (name PK, operations text[], routing_strategy CHECK('WEIGHTED','ROUND_ROBIN','LEAST_LATENCY'), max_output_tokens, enabled)`
- `routes (id PK, model_name FK, channel_id FK, upstream_model, operations text[], priority, weight, billing_price_id FK, cost_version_id FK, request_policy jsonb, plugin_pipeline jsonb, enabled)`
- `price_versions (id PK, side CHECK('CUSTOMER','SUPPLIER'), currency, basis CHECK('PROVIDER_USAGE','REQUEST_COMPLETION','INPUT_CHARACTERS'), rates jsonb, ceilings jsonb, source_digest, created_at)` — 不可变触发器保护
- `plugins (id PK, name, version, kind CHECK('WASM','WEBHOOK'), digest, wasm_bytes bytea CHECK(octet_length<=16777216), webhook_config jsonb, signature, signing_key_id, manifest jsonb, enabled, created_at)`

#### B. 核心资金账本表（热路径 5 表）

1. **`wallets`**（客户钱包主状态，每 `(billing_account_id, currency)` 一行）：
   - `id PK`, `billing_account_id FK`, `currency`, `policy CHECK('GIFT_FIRST','CASH_FIRST','EARLIEST_EXPIRY')`
   - `available_atoms`, `reserved_atoms`, `debt_atoms`, `credit_limit_atoms`, `credit_reserved_atoms` 使用 `NUMERIC(38,0) CHECK >= 0`。累计的 `spent_atoms` 与 `expired_atoms` 可超过单笔金额上限。
   - `credit_policy_version NUMERIC(38,0)`, `manual_frozen bool`, `evidence_disputed bool`, `freeze_reason text`
   - 唯一索引：`UNIQUE(billing_account_id, currency)`。事务预扣只按钱包 ID 顺序加锁本批实际请求的币种钱包。幂等预扣先按稳定顺序持有 `(billing_account_id, operation, idempotency_key)` 的事务锁，同一意图在不同币种仍只保留一笔预扣。
2. **`wallet_lots`**（客户批次资金源）：
   - `id PK`, `wallet_id FK`, `kind CHECK('CASH','GRANT')`, `priority int`, `models text[]`, `operations text[]`, `expires_at timestamptz`
   - `issued_atoms`, `available_atoms`, `reserved_atoms`, `spent_atoms`, `expired_atoms`（强制行级守恒 `CHECK`）
   - 部分索引：`INDEX ON (wallet_id, priority, expires_at) WHERE available_atoms > 0`
3. **`supplier_cells`**（供应商 16 分片资金单元，消除大渠道单行锁）+ `supplier_root_balances`：
   - `supplier_cells (account_id, currency, cell SMALLINT CHECK(0..15), PRIMARY KEY(account_id, currency, cell), balance_atoms, reserved_atoms, spent_atoms, revision)`
4. **`billing_holds`**（轻量过渡占位，正常请求终态即闭合；异常 `UNKNOWN` 永久留存待对账）：
   - `request_id PK`, `project_id`, `wallet_id`, `operation`, `model`, `idempotency_key`, `fingerprint`
   - `held_atoms`, `credit_atoms`, `lot_allocations jsonb`（`[{lot_id, amount_atoms}]`）, `supplier_holds jsonb`（`[{attempt_id, account_id, cell, held_atoms, state}]`）
   - `wallet_lease_id uuid NULL`, `supplier_lease_id uuid NULL`（绑定到本节点活跃 PG 分片租约；故障切换或异常关闭时原子 `detach` 回落至 `lot_allocations`）
   - `state CHECK('HELD','SETTLED','RELEASED','UNKNOWN','CONFLICT')`, `expires_at`, `created_at`, `closed_at`
   - 唯一部分索引：`UNIQUE(project_id, operation, idempotency_key) WHERE idempotency_key IS NOT NULL`；合并回收与开放租约覆盖部分索引：`billing_holds_open_idx ON (expires_at) INCLUDE (wallet_lease_id, supplier_lease_id, request_id) WHERE state IN ('HELD','UNKNOWN')`（增量迁移 `0002_ledger_write_amp_perf.sql` 移除冗余的 `billing_holds_wallet_lease_idx`、`billing_holds_supplier_lease_idx` 与 `outbox_events_billing_account_idx`，单租约回收改用两步索引只读扫描 + 主键行锁定位开放预扣）
5. **`wallet_leases` + `supplier_leases`**（PG 持久化节点分片租约，打破热点单行锁并保持 `SIGKILL` 零丢账）：
   - `wallet_leases (id PK, node_id, wallet_id FK, currency, lot_allocations jsonb, remaining_atoms NUMERIC(38,0), spent_atoms NUMERIC(38,0), spent_lot_id uuid NULL, earliest_lot_expires_at, state CHECK('ACTIVE','CLOSED'), expires_at, created_at, updated_at)`
   - `supplier_leases (id PK, node_id, account_id FK, currency, cell SMALLINT, remaining_atoms NUMERIC(38,0), spent_atoms NUMERIC(38,0), state CHECK('ACTIVE','CLOSED'), expires_at, created_at, updated_at)`
   - 自适应激活与延迟结转：同批次达到热度阈值（`count >= 4` 或热度窗口内 `>= 16` 命中；客户钱包热度窗口随空闲退租窗口自适应收口至 `min(2000 ms, floor(WALLET_LEASE_IDLE_RELEASE_MS * 0.9))` 且正值不低于 `250 ms`，避免退租与晋升振荡）且钱包无冻结/欠款/受限 lot 时，按需从 `wallets`/`wallet_lots` 与 `supplier_cells` 预留 `<= 50%` 可用余量作为 PG 持久化租约。在 `wallets.debt_atoms = 0` 快路径上，`commit_leased_batch` 将消费额延迟累计至 `wallet_leases`（`spent_atoms`、`spent_lot_id`）与 `supplier_leases`（`spent_atoms`），实时查询与守恒校验聚合活跃租约已花额度，并在租约关闭、闲置批量归还、过期清扫、退款及产生欠款的调账时原子刷写至 `wallets`/`wallet_lots`/`supplier_cells`；若钱包存在欠款（`debt_atoms > 0`），快路径自动回落至同步更新 `wallets.reserved_atoms` 的慢路径。Gateway 客户钱包空闲租约按 `WALLET_LEASE_IDLE_RELEASE_MS` 自动归还，默认 `2500 ms`，供应商空闲租约默认 `2500 ms`。提高钱包退租窗口会延长另一节点请求的可用余额可能不足的时间。租约到期、资金批次临近到期或优雅 `drain()` 时仍按原时间边界回收。节点被 `SIGKILL` 后由 Worker `sweepExpiredLeases` 原子分离未闭 `billing_holds`，刷写延迟消费并将剩余资金退回 `available_atoms`，已过期 lot 严格计入 `expired_atoms`。续约以 PG 返回的有效期为准。回收持有排他租约锁后重新核验到期和开放预扣，遇到已被结算事务锁定的预扣则留到下一轮。
   - 同一 Gateway 批量归还本节点多个钱包的闲置单笔永久资金批次（含 `remaining_atoms = 0` 且 `spent_atoms > 0` 的耗尽租约）。先锁租约，再确认没有开放预扣，按钱包和 lot 顺序取锁，校验并一次提交延迟消费结转、余额归还及退租。单个竞争钱包、到期资金批次和开放预扣沿用原逐笔事务。
   - 同节点以请求 ID 协调在途结算和租约分离的提交回执。并发重放、人工核账等缺少租约 ID 的通知先等待相关操作返回。若本地收到带租约 ID 的分离回执，应用其真实增减。否则仅在现有操作结束后执行一次保守同步。空闲维护以节点记录的最后活动时间为准，在无在途预扣且达到保留期时归还租约。
   - 快速预扣获得租约及钱包锁后，用已锁定的租约主键逐项读取，再核对冻结、到期和可用资金。查询在复用 PostgreSQL 通用计划时按批内主键访问租约。
6. **`billing_charges`** + **`ledger_entries`**（按月分区不可变终态凭证与统一双式分录）：
   - `billing_charges (id PK, request_id UNIQUE, project_id, wallet_id, selected_attempt_id, channel_id, model, operation, currency, billing_price_id, cost_version_id, usage jsonb, usage_digest, customer_atoms, funded_atoms, debt_atoms, refunded_atoms, supplier_cost_atoms, supplier_currency, lot_allocations jsonb, plugin_audit jsonb, charge_policy, outcome, customer_journal_id uuid, supplier_journal_id uuid, created_at)`
   - `ledger_entries (journal_id, ordinal, created_at, side CHECK('CUSTOMER','SUPPLIER'), entity_id, request_id, reference, kind, currency, account, atoms)` — **按 `created_at` 月分区**，不可变触发器 + 事务级 `SUM(atoms)=0` 约束；微批聚合结算时按 `(wallet_id, currency)` 与 `(account_id, currency)` 生成平衡批量凭证并把 `customer_journal_id`/`supplier_journal_id` 双向绑定至每笔 `billing_charges`，保持 100% 审计可追溯性。

#### C. 配套幂等运维与事件回流表

- `funding_operations (id PK, side, entity_id, kind CHECK('CREDIT','REFUND','ADJUST','SUPPLIER_RECHARGE','SUPPLIER_ADJUST'), external_ref, fingerprint, amount_atoms, currency, payload jsonb, receipt jsonb, created_at)` — `UNIQUE(side, entity_id, kind, external_ref)`
- `billing_resolutions (id PK, request_id UNIQUE, action CHECK('SETTLE','RELEASE'), billing_price_id, usage jsonb, reason, actor, created_at)`
- `outbox_events` 与 `outbox_consumer_shards` 共同承载事件发布与消费水位：事件按 `public.outbox_shard(project_id)` 划入 `0..15` 十六个分片并保留单调 `seq` 与稳定 `event_id`；`0002_ledger_write_amp_perf.sql` 新增批量发布函数 `public.publish_outbox_batch`（`SECURITY DEFINER`），按升序对批内涉及分片一次性获取事务级咨询锁 `pg_advisory_xact_lock(81442591, 100 + shard)` 并直接分配 `nextval('public.outbox_events_seq_seq')`，同时为 `BEFORE INSERT FOR EACH ROW` 触发器 `order_outbox_publish()` 加上 `WHEN (NEW.seq IS NULL OR NEW.seq <= 0)` 条件，使批量发布绕过逐行触发器开销，非批量写入仍由触发器保序；由此保证单项目与单分片内提交可见顺序与序号严格一致且消除全局单锁串行瓶颈。消费者按 16 分片独立维护 `acked_seq` 与租约状态，`outbox_consumers.acked_seq` 维护跨分片保守最小水位，确认时只能提交本次有效认领范围内的序号，失败后允许重投并按 `event_id` 幂等处理。

### 4.3 自适应分片租约 + 微批聚合与 `commit_leased_batch` 事务协议

1. **双轨自适应快慢路径（同一账本引擎内，无旧代码）**：
   - **冷钱包 / 授信 / 限模型 Lot / 幂等键请求**：走 2 ms 同钱包微批聚合器（`acquireQueues`，2 条 `SETTLEMENT_LANES` 分片队列），按全局升序 `FOR NO KEY UPDATE` 锁序批量完成 lot 预扣与 `billing_holds` 写入；达到热度条件后在同一事务内无缝签发 `wallet_leases` + `supplier_leases`。
   - **供应商预扣与余额拒绝缓存**：单个分片能覆盖报价时直接预扣。找不到可用分片时，预扣和供应商切换在独立事务内依序锁定同账户同币种的根余额和分片。合计可用额足够时汇集所需资金，并在同一事务写入单分片预扣。已有预扣及租约占用继续保留。拒绝缓存可跳过单分片补查，余额拒绝以锁内复核为准。重新预扣成功后撤销本节点观测到的相应缓存。
   - **热钱包租赁快路径（`fastHoldQueues`，按钱包分入 2 条队列）**：先在内存中从活跃租约划拨预扣额度。普通 API Key 批次以一条 SQL 按 Key 主键顺序取得 `FOR SHARE` 并校验归属与支出限额，再调用 `public.acquire_leased_holds`。有支出限额或归属校验不匹配的项使用普通预扣，剩余项各自重新验证后尝试租约预扣。不带 Key 的批次直接调用预扣函数。租约和钱包等待行锁结束后，以锁后的时间重新校验供应商、租约、钱包冻结状态及零欠款（`debt_atoms = 0`）。预扣持久化后才派发，单个 Key 或钱包等待行锁时，另一条队列可继续处理请求。
2. **微批结算（`commitQueue`，`SETTLEMENT_LANES = 2` 条分片队列、每车道 `SUPPLIER_CELLS_PER_LANE = 8` 个供应商 Cell、单批上限 1024）**：
   - 严格遵循全局锁序：`1. billing_holds → 2. wallet_leases → 3. supplier_leases → 4. api_keys → 5. wallets → 6. wallet_lots → 7. upstream_accounts → 8. supplier_root_balances → 9. supplier_cells`，结算行使用 **`FOR NO KEY UPDATE`** 避免与并发 `INSERT INTO billing_holds` 外键 `FOR KEY SHARE` 产生锁冲突或死锁。
   - **供应商超额与资金覆盖**：实际成本超过该次供应商预扣时，正常入账，并在对应尝试记录超额及待复核状态。结算后分片可用资金不足时，在账户、根余额、分片的锁序下重算同币种覆盖，优先用根余额和其他分片的未占用资金补缺。只有同币种合计无法覆盖已有承诺时才把账户置为 `RECONCILE_REQUIRED` 并递增 `config_epoch`。异常记录、结算及账户状态在同一事务提交。正常结算保持原锁范围；发现资金缺口时回滚并按完整锁序重试。人工和回执补结算共用该规则。
   - **单一 DB 往返 PL/pgSQL 快路径（`public.commit_leased_batch`，增量迁移 `0002_ledger_write_amp_perf.sql` / schema `2026112701`）**：当批量全部命中活跃单 Lot 租约且全部钱包 `debt_atoms = 0` 时，通过单次类型化数组参数调用 `SELECT public.commit_leased_batch(...)` 在 PG 服务端单事务内完成行锁与 `ctid` 定位更新、多表 Data-Modifying CTE（仅更新 `wallet_leases` 含延迟 `spent_atoms`/`spent_lot_id`、`supplier_leases` 含延迟 `spent_atoms`、`billing_holds`，写入 `billing_charges` 与受不可变/复式平衡触发器保护的 `ledger_entries`，跳过热路径 `wallets`/`wallet_lots`/`supplier_cells` 写放大），随后调用 `public.publish_outbox_batch` 按升序分片锁批量写入 `outbox_events`；请求/扣款/事件/分录采用 UUIDv7 保持 B-tree 右端顺序追加，遇到 `debt_atoms > 0`、多 Lot、租约不足或失效等复杂项时自动回落至同步更新 `wallets`/`wallet_lots`/`supplier_cells` 的慢路径事务。 Gateway 复用提交给 PostgreSQL 的数组生成成功回执，回落时才为慢路径组装逐笔结算数据。
3. **异常、故障切换与 `SIGKILL` 恢复**：
   - 故障切换（`switchSupplierAttempt`）、释放（`releaseHold`）、标未明（`markUnknown`）及跨租约/过期边界请求自动调用 `detachHoldFromLeaseTx` 从租约分离并安全落回标准事务路径；
   - 批量切换供应商遇到可重试的 PostgreSQL 并发错误时重试一次。切换期间预扣已关闭时返回 `503`；
   - 进程被 `SIGKILL` 强杀后，未闭合 `billing_holds` 与过期 `wallet_leases`/`supplier_leases` 由 `apps/worker` 的 `sweepTimedOutHolds` + `sweepExpiredLeases` + `expireAllLots` 全量回收，经人工或自动决议后 `auditConservation()` 100% 归零守恒。

### 4.4 Drizzle ORM 与原生 `Bun.SQL` 的职责边界

在 `packages/ledger` 内部分层协作，`apps/gateway` 与 `apps/worker` 不直接导入 `drizzle-orm`：

- **使用 Drizzle ORM（`drizzle-orm/bun-sql`）的场景**：
  1. **单一真源 Schema 声明（`packages/ledger/src/schema.ts`）**：完整声明全部业务表（含 `outbox_consumer_shards`）的列、类型、JSONB `$type<...>()` 与 `bytea` 自定义类型，并与迁移后的真实 PG Schema 在集成测试（`G1.6`）中逐表逐列 1:1 校验零漂移。
  2. **配置目录与快照仓储（`packages/ledger/src/catalog.ts`）**：项目、Key、渠道、模型、价目、路由、插件的全部 CRUD Upsert、配置纪元递增与全量快照读取。
  3. **非热路径查询与状态流转**：钱包/供应商余额查询、版本校验（`assertSchemaVersion`）、`markUnknown`、超时预扣扫尾、Outbox `claim`/`ack` 与月度冷归档导出查询。
- **保留原生 `Bun.SQL` 的场景**：
  1. **微批集合热路径**：`fastHoldQueues`（`acquire_leased_holds`）/ `acquireQueues` / `commit_leased_batch`、`publish_outbox_batch` 与多表单 CTE `commitQueue` 批量 `UPDATE/INSERT ... FROM unnest(...)`、显式升序 `FOR NO KEY UPDATE` 行锁与资金事务。
  2. **DDL 与 PG 专有控制**：基线及增量 SQL 迁移（含 `PARTITION BY RANGE`、`DEFERRABLE` 复式记账触发器、`immutable_record` 触发器、`outbox_shard`/`publish_outbox_batch`/`acquire_leased_holds`/`commit_leased_batch` 与 `pg_advisory_xact_lock`）。

### 4.5 账本实现边界

`createLedgerEngine` 统一装配请求预扣、终态结算、钱包、供应商、核账、事件和守恒检查。预扣和结算各自拥有微批队列。租约管理模块拥有节点内注册表和续租、回收、停机生命周期。按持久化预扣类型选择对应的结算事务，事务模块负责锁序、分录、余额与 Outbox 的原子写入。新租约和结算结果在 PostgreSQL 提交后更新本地注册表。钱包退款、调账和收债使用钱包优先的锁序。后台清扫按资金归属使用同一实现。

人工核账对同一预扣先锁定再读取决议。释放或结算复用同一账本事务实现，将资金终态及核账凭证在同一事务中提交。写入凭证失败时保留原预扣供重试。账本确认提交后更新本地租约状态。

---

## 5. 插件管道设计（极薄 Rust `wasmtime` + 外部 HTTP Webhook）

### 5.1 统一管道语义

路由通过 `plugin_pipeline` 声明有序插件链（按 `priority` 顺序执行）：

- **Hook 点**：`on_request` →（上游调用）→ `on_response`（非流式）或 `on_stream_chunk` + `on_stream_end`（流式）。
- **动作返回值**：
  - `PASS`：放行原文；
  - `TRANSFORM`：替换为改写/脱敏后的文本，流向下游插件或客户端；
  - `BLOCK { rule_code, http_status, safe_message }`：立即短路后续插件并向 LLM 上游发出 `Abort` 止损。
- 流式链中，WASM 与 Webhook 按路由优先级交接正文。`HOLD_UNTIL_APPROVED` 将审核后的文本交给下一个步骤。EOF 时各阶段先审查未送审的正文，再释放尾部。仅订阅分片钩子的阶段通过最终分片完成这次审核。订阅分片钩子的 Webhook 按 UTF-8 字节上限分窗送审，终态专用 Webhook 超出缓冲上限时结束请求。`HOLD_UNTIL_APPROVED` 的 Webhook 可用 `overlap_bytes` 开启窗口重叠，规则见 5.3 节。开启重叠的 Webhook 各自保留批准的尾部，依次暂存和送审。分片旁路审核共享最早的送审阈值，相邻的分片旁路审核按优先级交接改写后的文本，客户端仍可先收到正文。流完成前必须取得所有剩余裁决。
- **输入审核范围**：对话协议审核系统指令和消息中的文字，其他 JSON 请求审核 `prompt`、`suffix` 和 `input`。字段是数组时审核其中每个字符串，一个字段有值不影响其他字段送审。这些 JSON 请求的 `prompt` 含有 Token ID（数字，或嵌套数组中的数字）时无法按文字审核。开启输入审核后返回 `400 invalid_request`，不送审也不派发，已有预扣按请求失败处理。未开启时原样转发。`input` 中的 Token ID 不送审，原样转发。
- **输出审核范围**：Chat、Messages、Gemini、Responses 和旧版 Completions 的流式与非流式响应，在同一协议下审核相同的可见文字。`passthrough` 渠道按客户端协议送审。
  - **送审**：Chat 的字符串正文、数组正文中的文本段、`refusal` 和音频的 `transcript`，Messages 的文本块及其引用的 `cited_text`，Gemini 的非思考文本段，Responses 的输出文本和 `refusal`，Completions 的 `text`。非流式响应的每个候选都送审。开启审核的流只接受索引为 0 的一个候选，否则返回 `invalid_upstream`；
  - **推理**：Responses 的推理正文和摘要在非流式响应中送审，在开启审核的流中置空。Chat 的 `reasoning_content`、Messages 的 `thinking` 和 Gemini 的思考段原样返回，不送审；
  - **写回**：非流式响应把全部文字拼接后审核一次，再按流式 Chat、Messages 和 Gemini 使用的边界映射写回原位置。项目顺序、ID、签名、工具和精确数字保持不变。响应没有文字而插件返回文字时，通知追加在末尾；
  - **工具输入**：Responses 流中的函数参数、自定义工具输入和代码解释器代码增量原样返回，不送审。其他未送审的文字增量置空；
  - **音频**：审核改写任何文字后，原声可能仍含被改写的内容。此时非流式响应把 Chat 的 `audio.data` 置空，流式响应不发送音频数据。流式响应把音频数据留到最终审核通过后，在结束事件前按原顺序发出，占用审核后缀的缓冲上限。没有转写文字的音频无法审核，文字未被改写时照常返回；
  - **引用**：引用不能隔开跨文本块的正文。非流式 Chat 和 Responses 在正文审核后逐个审核各个不同的 URL 引用标题并写回结果。流式引用使用独立审核会话，重复的 Responses 快照共享同一标题结果。标题改写按实际出现次数计入累计输出增长，超过正文或终帧的剩余字节预算时清空对应标题。Responses URL 引用事件在对应正文的增量及审核尾部之后、内容段的结束快照之前发出。正文改写使位置失效时清除引用；
  - **原样转发的流**：开启审核后，Completions 和 `passthrough` 流逐个事件解析并重新编码，不转发没有 `data` 的事件。拦截后的计费与其他对话流相同；
  - **原文副本**：Chat 和 Completions 流事件中的 `choices[].message` 会被删除，正文以增量事件为准。Chat 和 Completions 的 `logprobs`、Gemini 的 `avgLogprobs`、`logprobsResult` 和 `groundingSupports[].segment.text` 会被删除，Responses 的 `logprobs` 置为空数组，`output_text` 用批准后的文字重建。流式响应开启审核后即处理，非流式响应在文字被改写后处理。
- **权限铁律**：内容处理插件**无权写入或篡改 `usage` 计量维度**；仅带显式授权的协议适配器/计量插件可产出 usage。

### 5.2 WASM 沙箱执行器（唯一原生 Rust `wasmtime` FFI 池化沙箱）

- **统一 Guest ABI（零 Host Import）**：导出 `memory`、`stg_alloc(i32) -> i32` 及 `<hook>(ptr, len) -> i64`（高 32 位指针、低 32 位长度）；编译期拒绝任何 Host Import。
- **唯一原生 Rust `wasmtime` 沙箱（`createWasmtimeExecutor` + `native/plugin-wasmtime`）**：
  - 彻底移除旧 Bun `WebAssembly` Worker 回退实现；启动阶段强制执行零导入自检（`selfCheck()`），缺失原生库或自检失败拒绝启动；
  - 所有 Rust `extern "C"` FFI 入口均使用 `catch_unwind` 边界保护，启用紧致 `PoolingAllocationConfig` 复用内存页槽位，按插件硬上限通过 `ResourceLimiter` 拦截 `memory.grow` 越界与指令级精确 Fuel 计量；
  - Gateway 拆分为内容插件池（`CONTENT_WASM_POOL_SIZE`）与渠道插件池（`PROVIDER_WASM_POOL_SIZE`）两套隔离执行池；队列采用租户公平调度与 `egress > ingress` 双优先级（80% 队列水位触发 ingress 主动丢弃，保护已产生上游成本的回程校验）；
  - Guest Trap/Fuel 耗尽不再驱逐已编译模块缓存；所有 WASM 加载前均执行 `sha256(wasm_bytes) === digest` + Ed25519 签名缓存校验，生产模式（`NODE_ENV=production`）强制要求 `PLUGIN_SIGNING_PUBLIC_KEY_PEM`。
- SSE 等待吐字期间占用零个插件实例。每个独立 WASM 阶段的滑窗尾部最多保留 4 KiB（按 UTF-8 计），每条路由最多 20 个插件步骤。

### 5.3 外部 HTTP Webhook 风控插件

- **流式微批聚合**：按字符阈值（默认 256 chars）、时间窗（默认 300 ms）或句界聚合送审，并在 `[DONE]` 释放前必做一次终审，避免逐 token 轰炸外部风控。
- **两种可配置流式模式**：
  - `HOLD_UNTIL_APPROVED`（缓冲审核）：暂存当前有界小窗（默认上限 4 KiB），Webhook 放行后再吐给客户端，未获放行的窗口不会发出。各窗口默认互不重叠，**跨窗口的违禁词会漏出**。需要防止跨窗口漏出时，按插件设置 `webhook_config.overlap_bytes`：
    - **行为**：每次放行后，留下已处理文字末尾不超过该长度的完整字符，与后续新文字一起再次送审。只有新文字才触发送审。流结束时，剩余新文字先经过分片钩子，再将获批文本的最后一窗交给已订阅的终态钩子。若没有新文字，直接发出已审核的留存部分。每次送审连同重叠不超过 `max_buffer_bytes`；
    - **保证**：在插件收到的文字中，UTF-8 长度不超过 `overlap_bytes` 的固定词不会因跨窗口而漏出。前提是插件订阅 `on_stream_chunk`，拦截每个含有完整违禁词的窗口，且审核没有因 `FAIL_OPEN` 被跳过。更长的词和依赖更长上下文的规则不在保证范围内；
    - **改写要求**：插件会再次处理自己留存的部分。留存可能从改写结果的中间开始，与新文字一起再次处理时，已处理的部分必须保持不变；
    - **限制**：只支持 `HOLD_UNTIL_APPROVED`，且不超过 `max_buffer_bytes`（默认 4096）的一半。不设置或设为 0 时采用独立窗口。运行时发现保存的重叠值越界会结束该流，省去送审调用；
    - **代价**：末尾文字会延后到下次送审或流结束时发出。重叠部分会重复送审，每窗能容纳的新文字相应减少，长文字的请求次数会增加；
  - `STREAM_AND_CUTOFF`（旁路审核）：首字直出保 TTFT，异步送审，命中 `BLOCK` 立刻截断后续流并中止上游。
- **弹性保护**：独立超时（默认 200 ms）、有界响应体上限（默认 1 MiB）、按插件并发上限（默认 256）、`HALF_OPEN` 单探针熔断恢复与可配降级策略（`FAIL_CLOSED` 严格阻断 / `FAIL_OPEN` 放行并记 `fail_open: true` 审计与指标）。

### 5.4 三分故障分类与拦截账务策略

- 所有插件结果显式区分 `content_decision`（内容策略判决）、`plugin_fault`（插件故障/Trap/非法响应）与 `host_capacity`（沙箱队列满/熔断/超载）；
- **客户侧与通道健康隔离铁律**：
  - 仅 `content_decision` 按配置执行 `CHARGE_CUSTOMER`（默认）或 `PLATFORM_ABSORB` 并返回 `content_blocked`；
  - `plugin_fault` / `host_capacity` 在 `FAIL_CLOSED` 下上游调用前返回 `500 plugin_execution_failed` / `503 plugin_capacity_unavailable`（附 `Retry-After`）且 0 扣费；上游调用后强制 `PLATFORM_ABSORB`（不向客户扣费、记入 `system:moderation_loss` 并受每租户吸收上限保护），且绝不计入上游渠道熔断器；
  - `FAIL_OPEN` 放行正文时正常向客户扣费，并在 `billing_charges.plugin_audit` 写入 `fail_open: true` 供事后对账；
  - `adapt_response` 本地故障保留 `UNKNOWN` 挂账且不误伤渠道熔断器。
- 账单 `billing_charges.plugin_audit` 记录 `{plugin_id, version, hook, action, rule_code, outcome_kind, fail_open, latency_us}`，不留存任何文本正文。

---

## 6. 业务系统对接契约（`apps/business` ↔ `Gateway + Worker`）

1. **内网管理与同步 API（独立监听端口 `/internal/v1/*`，Bearer/mTLS 鉴权）**：
   - 配置 CRUD 同步（幂等 upsert + `config_version` 递增并触发 Gateway 本地快照热更新）：`projects`、`api_keys`、`upstream_accounts`、`channels`、`models`、`routes`、`price_versions`、`plugins`。
   - 资金操作（单一权威写入 Gateway PG，强幂等 `external_ref`）：
     - `POST /internal/v1/wallets/:projectId/credits`（现金/赠送积分 Lot 入账）
     - `POST /internal/v1/charges/:chargeId/refunds`（精确原路退款）
     - `POST /internal/v1/charges/:chargeId/adjustments`（账单调账）
     - `POST /internal/v1/wallets/:projectId/credit-policy`（有界授信配置）
     - `POST /internal/v1/requests/:requestId/resolve`（`UNKNOWN` / 争议决议）
     - `GET /internal/v1/wallets/:projectId`、`GET /internal/v1/charges`（实时余额与账单明细查询）
2. **异步消费明细回流（Outbox）**：
   - `POST /internal/v1/events/claim` + `POST /internal/v1/events/ack`（以及可选 Worker 主动 Webhook 推送至业务系统），至少一次投递、按 `event_id` 幂等去重，回流 `request_id`、`usage`、精确扣款、`lot_allocations`、插件审计与最新余额快照。

---

## 7. 验收规则（客观门禁，全部必须通过）

### G1：财务准确与守恒底线（零容忍）

- **G1.1 精确计费**：覆盖 `1/3` 原子多维求和单次向上取整、18 位小数秒、超过 `Number.MAX_SAFE_INTEGER`（`9007199254740993`）直至 `NUMERIC(38,0)` 边界、缓存写入分区一致性检验。
- **G1.2 Lot 生命周期与原路退款**：跨带过期时间的 `GRANT` + `CASH` 多 lot 预扣→实结→多退（过期转 `expired_atoms` 不复活）→部分/全额原路退款→欠款自动补扣；每次操作后断言全库 `SUM(atoms)=0` 及每行 `issued = available + reserved + spent + expired`。
- **G1.3 热点并发与防双扣**：100 并发争抢同一钱包最后一笔余额，零负余额、零 `55P03` 假失败；相同 `idempotency_key` 并发重放只扣一次；进程异常后遗留 `UNKNOWN` 占位经 Worker 恢复与决议后全库守恒。
- **G1.4 插件拦截记账与隐私**：`CHARGE_CUSTOMER`（默认）与 `PLATFORM_ABSORB` 在非流式/流式拦截下分录严格平衡；全库与日志中零模型正文泄露。

### G2：智能路由与动态故障切换

- **G2.1 Pre-First-Byte 自动切换**：注入连接拒绝、超时、`500`/`502`/`503`、`429`（含 `Retry-After`）、渠道 Key `401` 故障，断言自动无缝切换至备用健康渠道并返回 200；旧渠道供应商预扣精确释放（确定失败）或留存 `UNKNOWN`（发后超时），客户侧仅扣 1 次且按实际成功渠道价目计费。
- **G2.2 熔断与恢复**：连续失败达阈值进入 `OPEN` 后，后续请求 0 ms 跳过故障渠道；冷却到期进入 `HALF_OPEN` 单探针成功后自动恢复 `CLOSED`。
- **G2.3 策略与流式边界**：验证 `WEIGHTED`/`ROUND_ROBIN`/`LEAST_LATENCY` 选路分布；验证 Post-First-Byte SSE 断流时不拼接另一模型文本、正确结算并触发渠道降权熔断。

### G3：插件内容处理与安全隔离

- **G3.1 Rust `wasmtime` 能力与隔离**：验证非流式与流式（含跨 chunk 拆分敏感词有界滑窗）脱敏/改写/拦截；恶意插件（死循环、内存爆分配、文件/网络越权、跨租户内存探测）100% 被 Fuel/上限/页重置拦截，宿主存活且其他并发请求 0 报错。
- **G3.2 外部 Webhook 风控**：验证 `HOLD_UNTIL_APPROVED`（未获放行的窗口 0 字节漏出；开启 `overlap_bytes` 后，不超过重叠长度的违禁词跨窗口时也 0 字节漏出，条件见 5.3 节）、`STREAM_AND_CUTOFF`（命中即断并中止上游）、超时/5xx 触发 `FAIL_CLOSED`/`FAIL_OPEN` 及独立熔断。

### G4：性能与并发目标及实测验收（Bun 1.4.4 + 真实 PG 17 `fsync=on, synchronous_commit=on, full_page_writes=on`）

- **单独立 Gateway 进程（`BENCH_SECONDS=8 bun run bench:single`，593,882 笔实结，0 错误，守恒 `ok=true`，空闲退租 `active_leases=0`）**：
  - 短 Chat JSON：512c **11,334.4 RPS**（P99 55.83 ms）、768c **12,456.9 RPS**（P99 99.71 ms）、1024c **12,930.1 RPS**（P99 100.53 ms，GW CPU 81.7%，RSS 308.7 MB，WAL 3,559 B/笔）— **超越 10,000+ RPS 单机冲刺目标**。
  - 短 SSE（512c，`[DONE]` 后置原子落库）：**9,165.4 RPS**（P99 103.04 ms，0 错误）— **超越 8,000+ RPS 冲刺目标**。
  - 单热点钱包压测（512 并发打同一钱包）：**11,484.7 RPS**（P99 67.92 ms，0 错误，WAL 3,458 B/笔，余额守恒 100% 精确）。
- **双独立 Gateway + Worker + Redis 7.4 生产拓扑（`bun run bench:prod --stress`，385,752 笔实结，0 错误，守恒 `ok=true`）**：
  - 15s 持续 JSON（256c）：**9,034.0 RPS**（P99 50.03 ms）；1,000 并发 5s 长 SSE 活流：**1,000/1,000 完成**（0 错误，RSS 仅增 1.7 MB）；实时 503 故障切换：**1,000/1,000 完成**（64 次自动切换，0 错误）。
- **安全与耐久回归验收**：
  - `G1.7` / `G1.8` 验证分片租约 200 并发快路径、批凭证追溯、过期 lot 租约内永不复活与 Worker `sweepExpiredLeases` 宕机回收；
  - `G2.4` 验证 Webhook 注册/运行期 SSRF 拦截、`/v1/models` CIDR 白名单、并发 `Idempotency-Key` `HELD` 阶段 `409 idempotency_in_progress` 防双派发、`retry_on_ambiguous` `UNKNOWN` 供应商风险保留与客户端中途断流不误伤熔断器；
  - `bun run test:durability` 验证 `SIGKILL` 强杀 16 笔在途预扣 + 活跃租约由 Worker 全部恢复且 `pg_dump`/`psql` 还原后账务 100% 守恒。

### G5 & G6：单栈无双轨、易部署与工程门禁

- 全仓零残留旧双轨代码（`apps/v3-engine`、`apps/core-api`、`apps/core-worker`、`packages/core-client`、旧 Go stdio `plugin-host` 等彻底删除）。
- `all-in-one` 模式仅需 `Bun + PostgreSQL` 单条命令启动并完成全链路闭环；独立 `dist/` 产物无 `node_modules` 启动验收通过。
- `bun run check`、`bun run lint`（0 warning/0 error）、`bun run fmt:check`、`bun run test`、`bun run test:integration`、`bun run build`、`bun run test:artifact` 全绿，且严格遵守 `AGENTS.md`（零代码注释）。

---

## 8. 分阶段高效实施路线（垂直切片，每阶段独立可验收）

1. **阶段 1 — 精简微批 PG 核心账本（`packages/ledger`）**：落地精简 14 表单一基线迁移、强类型 Bun/TS 双式财务引擎、2–5 ms 同钱包微批聚合器，跑通全部 **G1** 财务守恒与热点并发测试。
2. **阶段 2 — 全新 `apps/gateway` + 智能路由 + 原生多协议 + 外部 Webhook 插件**：收口 `packages/protocol`、构建本地配置快照、批量限流、智能路由/熔断/Pre-First-Byte 故障切换、内网同步 API 与外部 HTTP Webhook 审核管道，跑通 **G2** 与 **G3.2**。
3. **阶段 3 — 全新 `apps/worker`**：落地 PG Lease 选主、`UNKNOWN` 挂账恢复、欠款自动补扣、过期 lot 清算、供应商 Cell 重平衡、Outbox 投递与月度冷归档，打通 `all-in-one` 与拆分模式端到端验收。
4. **阶段 4 — 极薄 Rust `wasmtime` 插件引擎（`native/plugin-wasmtime` + `packages/plugin-engine`）**：实现 AOT 池化、Fuel 抢占、页重置与同步/异步 `bun:ffi` ABI，接入流式滑窗管道并跑通 **G3.1** 安全隔离与内容处理验收。
5. **阶段 5 — 彻底清理旧双轨 + 性能压测 + 全门禁收口**：删除全部旧双轨应用与包，同步更新 OpenAPI、部署模板、`README.md` 与架构门禁测试，完成 **G4/G5/G6** 全量验收。

---

## 9. 实施前唯一环境前置项

- **本机 Rust 工具链**：已核查当前环境 `PATH` 与 `.local/toolchain/` 中尚未安装 `rustc` / `cargo`。**阶段 1–3（纯 Bun + PG）可立即启动不受任何阻塞**；阶段 4 编译 `native/plugin-wasmtime` 前需安装固定版本 Rust 工具链（如 `rustup`）或指定本机已有 Rust 路径。

### 已终结客户请求的供应商核账

客户结算可以保留先前派发结果未明的供应商预扣。运营在拿到供应商账单或明确的未消费证据后，使用 `POST /internal/v1/requests/:requestId/attempts/:attemptId/resolve` 处理该次尝试。请求必须提供 `action`、`evidence_ref`、`reason` 和 `actor`。`SETTLE` 还要求实际 `supplier_cost_atoms`。`RELEASE` 使用明确的未消费证据。供应商余额、分录、尝试状态与证据记录在同一事务内落账。相同结论重试返回重放标志，已记录的结论发生冲突时返回 409。

已结算的超预扣尝试在同一个对账列表中展示，保留原费用和分录。财务凭供应商账单确认结算金额并关闭复核。如账单有差额，先登记对应的供应商调账，外部参考号使用 `supplier-overrun:<request_id>:<attempt_id>`，随后提交确认。复核前可追加冲正，参考号附加不同的正整数序号。调账与确认按同一请求串行，确认核验币种、账户和净调整差额。确认后只接受相同操作重放。充值、正向调账和分片重平衡优先恢复资金覆盖。历史隔离状态由财务确认后恢复，恢复时校验账户各币种的资金覆盖。网关数据角色通过受限的数据库函数隔离确有覆盖缺口的账户并推进配置版本。

客户人工结算要求明确的供应商金额。新预扣记录该次尝试的供应商价目版本。历史预扣缺少该字段时，操作员提供 `supplier_cost_version_id`，并按实际账单确认价格。Worker 将未取得证据的超时请求置为 `UNKNOWN`。资金清扫和业务 Webhook 使用独立的执行队列，任务运行或排队时合并重复定时触发。逻辑恢复中以已有证据进行人工处置，供应商外部账单接入由各供应商契约决定。

同一请求有多次供应商尝试时，已应用的未执行回执只关闭对应尝试，其他待核账尝试仍可人工结算。待处理、待复核或已确认执行的回执继续优先于请求级人工结算。

### 跨节点准入与流式排空

配置 Redis 时，所有节点使用 Redis 的时间维护共享配额。活跃请求周期续期，取消或完成时主动提交释放，节点退出后由原租期回收。Redis 暂不可用时，已配置共享配额的 Gateway 退出就绪并拒绝新增调用，启动连接失败后台重试。仅在未配置 Redis 的独立节点使用本地配额。

长流持有 Gateway 并发许可直至结算和资源释放。流交接后适用应用层背压、上游读取空闲超时和流时长上限。`STREAM_IDLE_TIMEOUT_MS` 默认沿用当前路由的单次尝试超时，`STREAM_MAX_DURATION_MS` 从流交接起计算，默认 30 分钟。公开推理和视频任务状态请求处理期间由应用层管理期限，处理完成后连接恢复公开监听器的 120 秒空闲回收。资金预留期限覆盖上游尝试、流式转发和结算缓冲。停机停止新准入，等待在途流结束，达到排空截止时间后取消并尝试持久化未明状态。
