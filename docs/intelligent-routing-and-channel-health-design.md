# 智能路由自动切换与渠道健康监控架构设计

> 状态：多渠道隔离与恢复契约已定，按第 10 节实施与验收
> 基准日期：2026-12-06，隔离与恢复契约更新于 2026-12-12

---

## 1. 目标、边界与设计依据

### 1.1 业务目标

构建一套**高性能、高可用、账务安全、支持单机与多节点渐进式部署**的智能路由自动切换与渠道健康监控体系，一步到位交付以下闭环：

1. **热路径智能选路与无感切换**：综合权衡价格（含 KV Cache 缓存折扣与毛利底线）、体验（TTFT、流式/非流式吞吐 TPS、完整交付率）与高可用，覆盖全部对话协议（`chat`、`responses`、`messages`、`gemini`）并兼容其他推理操作。
2. **全量异常捕获与精准分类**：记录并区分建连失败、首字超时、流式异常中断、限流（429）、上游鉴权/欠费、本地供应商余额不足、上游 5xx 与首帧逻辑错误；严格隔离客户端错误，杜绝误伤渠道健康。
3. **渠道级可配超时（默认 60s）与自适应流式保活**：在不增加正常快请求延迟的前提下，把流式切换边界稳定保持到“首个实质内容帧”之前，同时防止长思考模型触发代理/SDK 断连。
4. **KV Cache 亲和、前缀指纹与经济护栏**：支持显式会话键 + 多协议自动前缀指纹 + 加权 HRW 一致性哈希；支持高缓存长上下文短 429 原地重试、`UNKNOWN` 超时双阈值门控，以及确定失败切换备渠道时的毛利护栏（零倒挂 / 预算内贴钱兜底 / 可用优先 + 客户分组差异化）。
5. **双轨恢复与渐进式集群协同**：故障熔断按退避和半开恢复，鉴权及额度硬隔离按实际执行证据恢复，降权未熔断渠道保留 2% 真实探索流量；单机无 Redis 完整可用，集群加 Redis 平滑升级。
6. **观测面异步落库与 Admin 渠道健康监控页**：不阻塞热路径、不污染财务 Outbox，提供实时态势、熔断/冷却倒计时、分钟级历史趋势、10 类错误分布、KV Cache 命中率、状态变更事件流及一键探活/隔离/重置/下钻失败日志。

### 1.2 明确非目标

- **不做跨异构供应商的流中途 prefill 续写**（业界实证在 thinking、tool_call、structured output 下极易引发 400 或破坏状态机；首字已交付客户端后断流仅做结算并重罚渠道完整率）。
- **不默认开启全量 Hedged Request（双发竞速）**（LLM 场景双发会直接触发两家上游完整 Prefill 计费）。
- **不把高频健康指标写入财务 `outbox_events`**，不破坏现有账本资金守恒与对账语义。
- **不把自动熔断状态回写到 `channels.enabled` 静态配置字段**（根治人工禁用与自动恢复并发覆盖竞态）。

### 1.3 仓库既有基线与行业关键避坑锚点

#### 仓库现状（已核实）

- **已有基础**：[route-attempts.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/inference/route-attempts.ts#L569-L626)、[execute.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/inference/attempt/execute.ts#L148-L236)、[stream-prelude.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/inference/attempt/response/stream-prelude.ts#L60-L217) 与 [supplier-switch.ts](file:///Users/wrr/work/super-token-gateway/packages/ledger/src/supplier-switch.ts#L55-L70) 已实现首字节前故障切换与 `FAILED`/`UNKNOWN` 账务预扣切换；[app.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/app.ts#L76-L77) 已有独立异步 1 连接池写 `inference_request_logs` 的范式；[errors.ts](file:///Users/wrr/work/super-token-gateway/packages/ai/src/protocol/errors.ts#L82-L110) 已有按协议格式化 SSE 错误的 `formatProtocolSseError`。
- **待补短板**：
  - 默认超时 `DEFAULT_INFERENCE_TIMEOUT_MS` 为 30 分钟（[config.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/config.ts#L7)），且渠道上无超时配置；
  - `adaptiveRoutingSchema` 仅限 `chat`（[public.ts](file:///Users/wrr/work/super-token-gateway/packages/contracts/src/public.ts#L14)、[routing-policy.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/inference/routing-policy.ts#L32)）；
  - `supplier_insufficient_balance` 切换时未进入冷却（[route-attempts.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/inference/route-attempts.ts#L370-L389)），后续请求会反复先撞无余额渠道；
  - `SmartRouter.snapshot()` 的 `open_until_ms`/`cooldown_until_ms` 是进程单调时钟 `performance.now()`（[router.ts](file:///Users/wrr/work/super-token-gateway/packages/runtime/src/router.ts#L114)），前端无法换算倒计时；`ewma_tokens_per_sec` 仅非流式更新（[unary.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/inference/unary.ts#L579)）；
  - `stickyRoutes` 为单机 5 分钟内存 `Map`（[proxy-state.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/proxy-state.ts#L308-L316)），多节点丢粘性且命中时直接跳过自适应评分；
  - 渠道健康无持久化表，Admin 无专门渠道健康监控页；`inference_request_logs` 仅存 `channel.name` 而无 `channel_id`（[schema.ts](file:///Users/wrr/work/super-token-gateway/packages/ledger/src/schema.ts#L296-L330)）。

#### 行业 2026.09–12 实践吸收的 7 条硬纪律

| 来源（2026）                                         | 真实问题 / 共识                                                              | 本方案对应落地设计                                                      |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| OpenRouter (Oct/Nov 2026)                            | 实际成交有效价 + TTFT/TPS/错误率统一折算；同伴相对熔断 + 探索流量            | 多目标 Routing Cost + 同伴相对异常检测 + 2% 探索流量                    |
| Vercel (Nov/Dec 2026) & Harvard 61 亿请求 (Oct 2026) | 99% 复用在 15m 内；按供应商 TTL−15s 适配；短请求不 pin；BYOK 警示超时双扣    | 自适应 TTL + `min_cache_tokens` 门槛 + `UNKNOWN` 双阈值门控             |
| Cloudflare (Nov 2026)                                | 首块超时 + 最后一跳不强杀 + 无复用不乱加缓存写                               | 三段超时 + 最后一跳放宽不强杀 + 不篡改原请求缓存标记                    |
| SMG v1.15 & Agent Router v1.3 (Nov 2026)             | 429 容量反压与故障熔断严格分离；双阈值滞回破粘性；Envoy 慢启动               | 独立冷却轨 + 双阈值滞回 + 60s Slow-Start 爬坡                           |
| LiteLLM `#49711` & Anthropic SDK `#2051` (Nov 2026)  | SSE ping 掩盖上游卡死导致客户端永久挂死；200 后错发协议错误帧被 SDK 静默吞掉 | 上游首字计时器忽略 ping；客户端保活受总预算硬封顶；严格发原生协议错误帧 |
| LiteLLM `#37592` & `#48644` & `#32308`               | 只看状态码漏判 402/400/429 欠费；全熔断黑洞自锁；粘性先于健康排除导致死锁    | 解析错误体子码隔离欠费；All-Open Fail-Open 兜底；硬过滤永远先于粘性     |
| Datadog (Nov 2026) & New API (2026)                  | 中间件重排 tools 打碎缓存（费用差 6×–37×）；自动熔断覆写人工禁用             | 只读指纹绝不改原包体；人工覆盖独立存表绝不碰 `channels.enabled`         |

---

## 2. 总体架构与职责归属（三平面解耦）

```mermaid
flowchart LR
    Client["客户端请求"] --> DataPlane["数据面（Gateway 进程内，纯内存）\n硬过滤 -> 前缀指纹/HRW亲和与滞回 -> Routing Cost -> 分段超时快切"]
    DataPlane --> Ledger["Ledger 账务引擎\n预扣 / switchSupplierAttempt / 0-token 保护"]
    DataPlane -->|"实时状态跃迁与异常信号"| RouterMem["内存状态机\n故障熔断 + 独立冷却轨 + 60s滑窗 + 补贴窗口"]
    RouterMem -.->|"单机跳过 / 集群同步"| Redis["控制面（Redis，可选）\nPub/Sub 事件 + 活跃异常 Hash + 节点快照 + 小时补贴计数"]
    Worker["后台探活器（单机内置 / 集群选主）"] -.->|"低频探活 OPEN 渠道"| Upstreams["上游供应商"]
    Worker -.->|"探通恢复事件"| Redis
    DataPlane -.->|"异步内存聚合（15-30s批写）"| HealthDB["观测面（Gateway 库 / 可选 HEALTH_DATABASE_URL）\n分钟汇总表 + 状态事件表 + 人工覆盖表 + 请求日志"]
    Worker -.->|"探活事件落库"| HealthDB
    HealthDB --> ConsoleAPI["Console Admin API"]
    RouterMem -->|"实时快照（集群经Redis聚合）"| ConsoleAPI
    ConsoleAPI --> FrontAdmin["Admin 渠道健康监控页"]
```

### 2.1 模块职责与权威状态归属

| 模块 / 进程                                              | 负责的规则与权威状态                                                                                                            | 对外能力                                                                            | 依赖与失败责任                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `packages/contracts` & `packages/kernel`                 | `channel.routing_policy`、`route.retry_policy`、`model.adaptive_routing` 扩展契约；异常分类枚举；毛利/缓存成本纯函数与 HRW 算法 | Zod 校验、精确整数 atoms 运算                                                       | 纯库，无外部 IO                                                          |
| `packages/runtime` (`SmartRouter`, `ClusterCoordinator`) | 故障熔断、独立冷却轨、慢启动、同伴相对异常检测、All-Open Fail-Open；Redis 事件广播、活跃异常 Hash 与节点心跳快照                | 选路排序、实时快照（含剩余倒计时与滑窗率）、集群状态同步                            | Redis 不可用时健康与亲和 **fail-open 退回本地内存**，不阻塞推理          |
| `packages/ledger`                                        | 3 张新表迁移与仓储 + `inference_request_logs` 增量列；独立异步批量写入器（`statement_timeout=1s`）                              | 聚合/趋势/事件查询、人工覆盖读写、异步批写                                          | 队列满或 DB 抖动时丢弃观测批次并记告警指标，**绝不阻塞热路径或影响账本** |
| `apps/gateway`                                           | 4 层选路、多协议前缀指纹、分段超时与自适应首字保活、高缓存 429 原地重试、`UNKNOWN` 双阈值、毛利护栏与补贴预算、错误体子码解析   | 公开推理接口；升级/新增 `/internal/v1/health/channels/*` 与 `runtime-override` 接口 | 读 `SnapshotManager` + 本地/Redis 控制态；0-token/错误终态免收客户费     |
| `apps/worker`                                            | 选主定时探活 `OPEN` 渠道（单机 `all-in-one` 复用同一 runner）+ 过期分钟汇总表清理                                               | 探活广播恢复并写 `channel_health_events`                                            | 严格单主探活，防止多节点 N 倍探活费用                                    |
| `apps/console-api`                                       | 管理员鉴权、审计日志、透传/组装 Gateway 健康数据与渠道元数据                                                                    | `/admin/v1/channels/health/*`、`/admin/v1/channels/:id/runtime-override`            | 代理 Gateway Internal API，不经 Outbox                                   |
| `apps/front-admin`                                       | Admin「渠道健康」监控页（态势卡、矩阵表、趋势抽屉、事件流、运维操作）与策略表单                                                 | 实时监控、探活、临时隔离/降权、重置熔断、下钻失败日志                               | 轮询实时态 + 按需拉取趋势与事件                                          |

### 2.2 单机 → 多节点渐进式部署矩阵

| 能力            | 单机模式（`--mode=all-in-one`，无 Redis）                   | 多节点集群（多 Gateway + Redis + Worker）                                          |
| --------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| KV Cache 亲和   | 前缀指纹 + HRW 一致性哈希 + 本地故障覆盖 Map                | **同一套 HRW 零跳跨节点一致（不查 Redis）**；故障迁移锚点走本地+轻广播             |
| 熔断 / 冷却同步 | 单进程内存直接生效                                          | Redis Pub/Sub 秒级广播 + **活跃异常 Hash（带 TTL）供新节点启动回放**               |
| 后台主动探活    | 内置 Worker 定时探活 `OPEN` 渠道                            | `apps/worker` Leader Election 单主探活，探通后经 Redis 广播唤醒全集群              |
| 小时级补贴预算  | 进程内小时桶原子累加                                        | Redis `INCRBY` + 2h TTL（Redis 失联降级按 `预算 / 活跃节点数` 本地限额）           |
| Admin 实时视角  | 直接读本机 `SmartRouter` 快照                               | 各节点每 5s 心跳上报精简快照至 Redis Hash，Admin 聚合展示**集群总览 + 单节点明细** |
| 历史趋势与事件  | Gateway 异步批写 Gateway PG（或可选 `HEALTH_DATABASE_URL`） | 所有节点带 `node_id` 异步批写同一观测库，SQL 天然按集群或节点聚合                  |

---

## 3. 统一异常分类与三态解耦状态机

### 3.1 全量异常分类表（同时驱动路由动作与监控落库）

| 分类代码（`failure_kind`） | 典型来源与判定规则（含上游错误体子码解析）                                                    | 计入渠道故障率                     | 热路径即时动作                                                                        | 切换安全级别           |
| -------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- | ---------------------- |
| `connect_error`            | DNS / TCP / TLS 建连失败、`UpstreamPreDispatchError`                                          | 是                                 | 立刻切；连续建连失败进入短冷却（`dial_backoff` 2s–10s）                               | 确定未执行（`FAILED`） |
| `supplier_funding_failed`  | 本地账本 `supplier_insufficient_balance` / `supplier_unavailable`                             | 是（资金轨）                       | 立刻切。已核实的余额不足按供应商账户、报价币种和实际拒绝金额冷却（默认 30s）          | 确定未执行（`FAILED`） |
| `upstream_quota_depleted`  | HTTP `402`，或错误体命中 `insufficient_quota` / Anthropic credit limit（**含 HTTP 429/400**） | 是（隔离轨）                       | 立刻切；进入**欠费长隔离（默认 5m，可配）** + 写高优告警事件                          | 确定未执行（`FAILED`） |
| `auth_error`               | HTTP `401` / `403`（排除地区/内容策略 403）                                                   | 是（隔离轨）                       | 立刻切；进入**鉴权长隔离（默认 5m）** + 写高优告警事件                                | 确定未执行（`FAILED`） |
| `rate_limited_429`         | 非欠费 HTTP `429` 或流首帧逻辑 `rate_limit`                                                   | 单独计 429 率（**不触发故障 CB**） | 进入**独立 429 冷却**（尊重 `Retry-After` 上限 60s）；满足高缓存条件先原地等 1 次再切 | 确定未执行（`FAILED`） |
| `channel_saturated`        | 本地/集群渠道 RPM 或并发上限已满                                                              | 单独计饱和率（不触发 CB）          | 立刻切下一个候选                                                                      | 确定未执行（`FAILED`） |
| `upstream_5xx`             | HTTP `408/500/502/503/504/520-524/529`                                                        | 是（故障 CB）                      | 按证据规则判定 `FAILED`/`UNKNOWN` 切换；计入连续失败与滑窗                            | 视证据规则             |
| `logical_stream_error`     | HTTP 200 但 SSE 首帧匹配 `error_rules` / Anthropic `overloaded_error`                         | 是（故障 CB）                      | 首帧未下发客户，立刻切；计入故障滑窗                                                  | 视证据规则             |
| `first_content_timeout`    | 超过 `first_content_timeout_ms` 仍未收到首个实质内容（**忽略上游 ping**）                     | 是（故障 CB）                      | 立刻 `abort` 旧连接；按 `UNKNOWN` 双阈值决定是否切；计入故障滑窗                      | 结果未明（`UNKNOWN`）  |
| `stream_interrupted`       | 首字吐出后上游断流、流内错误或触发 `stream_idle_timeout_ms`                                   | 是（重罚完整率）                   | **不重跑当前请求**；按已观测用量结算/收口，重罚完整率权重，连续断流可触发熔断         | 已交付部分内容         |
| `client_error`             | `400/413/422`（非欠费）、`404`（未配置模型）、内容策略拒绝                                    | **否**                             | **不切、不惩罚渠道**                                                                  | —                      |
| `client_aborted`           | 客户端断开 `499`                                                                              | **否**                             | **立即 `abort` 上游止损**，不惩罚渠道                                                 | —                      |
| `customer_budget_rejected` | 客户钱包余额不足/冻结/API Key 限额                                                            | **否**                             | 不惩罚渠道                                                                            | —                      |
| `moderation_blocked`       | 平台内容审核插件拦截                                                                          | **否**                             | 不惩罚渠道                                                                            | —                      |

余额不足的提示按供应商账户、币种和实际拒绝金额匹配。账本先处理幂等回放、可复用预留和客户准入，再按实际报价核对资金版本与可用资金单元。同范围、同版本且确实仍缺资时，可跳过争用锁重试。较低报价和可复用预留仍可获批。充值只清除同范围的旧版本拒绝，重复充值使用原版本。Redis 漏掉充值通知时，账本核对仍可恢复请求。账户不可用仍记录资金失败。

### 3.2 三类权威状态严格分离

1. **静态配置态**（`channels.enabled`）：仅人工配置修改，运行期自动逻辑**只读不写**。
2. **人工运维覆盖态**（`channel_runtime_overrides.mode`）：`NORMAL` / `DRAINED`（人工临时隔离，停止新流量但不改配置、不被后台探活误恢复） / `DEWEIGHTED`（人工降权，如乘数 `0.1`），支持可选过期时间 `expires_at`，随目录 `config_epoch` 同步全集群。
3. **自动运行态**由 `SmartRouter` 和 Redis 同步软熔断、限流和建连退避，由 PostgreSQL 持久化上游凭证、额度和模型配置的硬隔离。账本单独按账户和币种判断供应商资金。下图展示软熔断；硬隔离见第 6 节。

```mermaid
stateDiagram-v2
    [*] --> CLOSED
    CLOSED --> OPEN: 连续故障超阈值 OR 滑窗失败率超限 OR 同伴相对异常
    OPEN --> HALF_OPEN: 退避到期，领取试探资格
    HALF_OPEN --> SLOW_START: 试探请求或探活连续成功
    HALF_OPEN --> OPEN: 试探失败（指数退避升级）
    SLOW_START --> CLOSED: 慢启动窗口结束（默认60s）
    SLOW_START --> OPEN: 爬坡期间再次触发故障阈值
    OPEN --> CLOSED: 管理员手动重置熔断
```

### 3.3 防抖与防自锁机制

- **慢启动爬坡（Slow Start）**：进入 `SLOW_START`（默认窗口 `60s`，`min_weight = 0.1`，`aggression = 1.0`），权重乘以 $\max(0.1,\ (t / 60\text{s})^{1/\text{aggression}})$ 平滑恢复，防止刚恢复的上游被瞬时流量再次打挂。
- **同伴相对异常检测（Peer-Relative Breaker）**：同模型多候选竞争时，某渠道近 60s 失败率或 429 率高于同伴中位数 `> 15%` 且样本 `≥ 12`，提前降级或触发熔断。
- **All-Open Fail-Open 兜底**：模型下全部启用且未人工 `DRAINED` 的渠道均处于 `OPEN`/冷却态时，可从软故障候选中挑选 1 个试探。硬隔离、人工摘流及不满足资金和能力约束的候选继续排除。

---

## 4. 四层智能选路与前缀指纹深度设计

选路严格按 **4 层漏斗** 执行，**硬过滤与已试排除永远先于粘性**，杜绝死锁在故障渠道。

### 4.1 第 1 层：硬过滤

剔除：配置禁用、上游账户非 `ACTIVE`、人工 `DRAINED`、能力/协议/ZDR 不兼容、处于 `OPEN`/有效冷却期、本次请求已尝试过的渠道、以及不满足客户显式 `provider.only`/`ignore`/`max_price` 的渠道。同时剔除当前操作命中的鉴权、额度或配置隔离。只有软故障可触发 All-Open Fail-Open。

### 4.2 第 2 层：KV Cache 亲和与前缀指纹（Prefix Fingerprint）

#### 1) 6 级亲和键优先级与长度门槛

按顺序匹配，命中显式 Key 时**零内容扫描开销**：

1. `body.session_id` / `headers["x-session-id"]`
2. `headers["x-session-affinity"]`
3. `body.prompt_cache_key` / `headers["x-prompt-cache-key"]`
4. `headers["x-claude-code-session-id"]`
5. `body.user` / `body.metadata.user_id`
6. **自动前缀指纹**：仅在前 5 项全缺失、属于对话操作（`chat` / `responses` / `messages` / `gemini`）时评估：
   - 复用入口已算出的 `initialChars`（[request.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/inference/request.ts#L394)）：若总字符数 `< 3,000`（约 `< 1,000` tokens，低于主流上游最低缓存门槛）且无显式 `cache_control` 标记，**直接跳过指纹计算且不绑定粘性**。

#### 2) 为什么只哈希“会话稳定头部”而非全包体？

- 哈希整个 `messages` 会导致每多一轮对话哈希就变化，完全打不到同一渠道；
- 只哈希 `system` 会导致共用同一套系统提示词的大量用户全部砸向同一个渠道造成单点热点；
- 因此锚定**整场多轮对话中保持不变的头部要素**：
  $$\text{Fingerprint} = \text{xxHash64}\big(\text{billingAccountId} \parallel \text{model} \parallel \text{systemPart} \parallel \text{firstTurnPart} \parallel \text{toolsSig}\big)$$
  同一会话从第 1 轮到第 50 轮头部恒定（指纹不变），不同用户的首条消息天然不同（均匀打散）。

#### 3) 四种协议的精确归一化抽取规则

| 协议                        | `systemPart`（上限 4,096 字符）                            | `firstTurnPart`（上限 4,096 字符）                   | `toolsSig`（上限 2,048 字符）               | 特殊处理                                                  |
| --------------------------- | ---------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------- |
| **`chat`**（OpenAI）        | 开头连续的 `role = system / developer` 文本                | 第一条非 `system/developer` 消息文本                 | `body.tools` 名称+参数键摘要                | 跳过空消息                                                |
| **`responses`**（OpenAI）   | `body.instructions` + `input` 开头 `system/developer` 项   | `input` 为字符串取其本身；为数组取第一条非 system 项 | `body.tools` 名称+参数键摘要                | 若带 `previous_response_id`，优先用于续接同会话亲和       |
| **`messages`**（Anthropic） | `body.system`（兼容 string 与 content block 数组）         | `body.messages[0]` 文本                              | `body.tools` 名称+`input_schema` 顶层键摘要 | 同步扫描是否带 `cache_control` 及 `ttl: "1h"` 供 TTL 适配 |
| **`gemini`**（Google）      | `systemInstruction` / `system_instruction` 的 `parts` 文本 | `contents[0]` 的 `parts` 文本                        | `body.tools` 中 `functionDeclarations` 摘要 | 兼容驼峰与下划线字段                                      |

> **前缀确定性红线**：上述抽取与工具名排序**仅用于只读计算指纹，绝不修改发给上游的原始 `clientBody`**；转发层严格保持 `system`/`messages`/`tools` 原始顺序并透传 `cache_control`/`prompt_cache_key`/`prompt_cache_options`，不给无复用信号的一次性请求私自注入 Anthropic 1.25× 缓存写标记。

#### 4) 性能、多模态、热点与动态噪声防坑

- **热路径耗时 < 0.05ms**：总输入严格封顶在 ~10 KB，使用 Bun 原生 `Bun.hash.xxHash64`；内存中仅保存 16 字节 hex（如 `fp:9f8a1b2c3d4e5f60`），**不留存任何 Prompt 原文**，零隐私风险。
- **多模态大包防护**：遇到 Base64 图片/音频/文件块，绝不扫整段几 MB 数据，仅取 `mimeType + byteLength + 前 256 字节 + 后 256 字节` 占位摘要。
- **长模板开场防撞哈希**：当 `firstTurnPart` 超过 4,096 字符时，改为拼接 **「前 3,072 字符 + 后 1,024 字符」**，避免开头相同但业务数据在尾部的批量任务撞成同一指纹。
- **热点自动溢出（软亲和）**：自动前缀指纹与共享 `prompt_cache_key` 采用软亲和——当首选渠道并发利用率超过阈值（如 > 80%）或触发 SGLang 双阈值负载倾斜（`max - min > T_abs && max > min * T_rel`）时，自动按 HRW 次优溢出到第 2 渠道，形成 2 个热缓存副本平滑分担。
- **动态时间戳不清洗原则**：若客户端把每秒变化的时间戳放在 `system` 开头，上游自身的 KV Cache 已 100% miss，指纹随之变化恰好自然退化为负载均衡；若动态内容在尾部或最新 `user` 轮次，锚定头部不受影响，精准命中原渠道。

#### 5) 加权 HRW 一致性哈希、TTL 适配与滞回破粘性

- **加权 HRW（零跳跨节点一致）**：对健康候选集合逐个计算 $S(k, c) = -\ln(u_{k,c}) / W_c$（$u_{k,c} \in (0,1]$ 由 `xxHash64(affinityKey + ":" + channelId)` 映射），选最高分渠道。单机与多节点算出的主渠道 100% 相同，**无需查 Redis**。
- **TTL 适配**：按渠道配置的供应商缓存窗口减 15s（默认 `15m` 滑动窗口；命中 `1h` 缓存写入时自动扩至 `59m45s`）。
- **偶发失败 vs 持续故障**：主渠道单次偶发失败时本次切备渠道，**暂不覆写粘性锚点**；仅当主渠道进入熔断/冷却、连续 2 次失败、或新渠道完成新缓存写入时，才写入短期覆盖 `override[affinityKey] = { channelId: B, expiresAt }` 防止乒乓抖动。
- **双阈值滞回破粘性**：
  - 短上下文（低于 `cache_affinity_min_tokens`，如 4,096 tokens 且无显式缓存标记）：不强绑，直接进入第 3 层综合最优；
  - 高缓存长上下文：留在粘性渠道，除非满足严重退化双阈值（近 60s 完整率 < `85%` 且低于最优备选 ≥ `10%`；或 P90 TTFT 超过备选绝对差 `> 3,000ms` 且相对倍差 `> 2.5×` 持续 2 周期；或 `cost_first` 下冷备选单价仍低于粘性渠道缓存折算价）。

### 4.3 第 3 层：多目标 Routing Cost 评分与探索流量

将现有 [adaptive-routing.ts](file:///Users/wrr/work/super-token-gateway/apps/gateway/src/inference/adaptive-routing.ts#L80-L255) 扩展至全对话协议（`chat` / `responses` / `messages` / `gemini`）：

$$\text{Score}(r) = W_{\text{op}} \times W_{\text{override}} \times W_{\text{slow\_start}} \times F_{\text{cost}}^{\alpha} \times F_{\text{exp}}^{\beta} \times F_{\text{health}}^{\gamma}$$

- **$F\_{\text{cost}}$**：按近 30 分钟观测到的实际缓存命中率折算有效输入单价（样本不足回退未缓存单价），取 `clamp(组内最低成本 / 本候选成本, 0.25, 1.0)`。
- **$F\_{\text{exp}}$**：融合 TTFT 达标率（对比 `first_content_target_ms`）与端到端流式/非流式吞吐 TPS（补齐流式 `recordThroughput`）。
- **$F\_{\text{health}}$**：融合近 60s **完整交付率**（含断流惩罚）与 429 率惩罚。
- **4 档运营预设（模型级 `profile`）**：
  - `balanced`（默认）：$(\alpha, \beta, \gamma) = (1.0,\ 1.0,\ 1.0)$
  - `cost_first`：$(2.0,\ 0.6,\ 1.2)$
  - `experience_first`：$(0.5,\ 2.0,\ 1.5)$
  - `availability_first`：$(0.4,\ 0.8,\ 2.5)$
- **探索流量（默认 `2%`，可配 `0%–5%`）**：组内未熔断/未冷却但得分落后的渠道保留 2% 探索下限，自然发现恢复。

### 4.4 第 4 层：优先级分档

主力高性价比渠道同优先级（如 `priority = 100`）组内竞争；高价应急渠道放低优先级（如 `priority = 50`），仅在主组不可用或饱和时介入兜底。

---

恢复资格绑定故障代次和实际验证的路由配置。连通性观测、故障熔断和硬隔离的恢复条件见第 6 节。

## 5. 分段超时、流式无感切换与双轨经济护栏

### 5.1 三层超时继承与最后一跳保护

继承顺序：**路由 `retry_policy` > 渠道 `routing_policy.timeouts` > Gateway 全局默认**：

| 参数                            | 全局默认           | 作用阶段                    | 说明                                                                                           |
| ------------------------------- | ------------------ | --------------------------- | ---------------------------------------------------------------------------------------------- |
| `connect_timeout_ms`            | `5,000 ms`         | DNS + TCP + TLS 建连        | 失败 100% 未执行，极速无感切                                                                   |
| `first_content_timeout_ms`      | `60,000 ms`        | 请求发出 → 首条实质内容事件 | **只认 text / thinking / tool_call / 非流式完整体，绝不被上游 ping 重置**                      |
| `stream_idle_timeout_ms`        | `60,000 ms`        | 首字之后任意相邻内容帧间隔  | 防止中途静默卡死，超限断流并重罚完整率                                                         |
| `total_first_content_budget_ms` | `120,000 ms`       | 多跳切换累计首字预算        | 防止 3 跳各等 60s 拖成 3 分钟                                                                  |
| **最后一跳不强杀**              | 默认开启（可关闭） | 切到最后一个可用候选时      | 已无退路时放宽首字超时至路由允许上限（如 300s 或直至客户端断开），避免慢思考请求在最后一跳白死 |

备选渠道和模型只能收紧已生效的累计首字截止时间。

### 5.2 自适应流式首字保活与 Commit Point 时序

```mermaid
sequenceDiagram
    participant C as 客户端 / SDK
    participant G as Gateway
    participant A as 主渠道 A
    participant B as 备渠道 B

    C->>G: POST /v1/messages (stream=true)
    Note over G: 自适应头缓冲 grace = clamp(主渠道P90_TTFT*1.5, 5s, 15s)，无样本默认10s
    G->>A: 发起请求（建连5s / 首字60s）
    A-->>G: 200ms 返回 HTTP 200 头 + message_start（暂存不下发）
    Note over G: 正常快请求在 grace 内吐首字 -> 零额外延迟、不发任何 keep-alive
    Note over G: 经过 grace（如10s）仍无实质内容
    G-->>C: 写出 HTTP 200 + text/event-stream + ": keep-alive\n\n"（每10s一次，受总预算硬封顶）
    Note over A,G: 60s 到期，A 仍未吐实质内容（忽略期间 A 的 ping）
    G->>A: 立即 AbortController 取消上游连接
    Note over G: UNKNOWN 双阈值通过 -> ledger.switchSupplierAttempt 切 B
    G->>B: 发起请求（复用同一条客户端 SSE 连接）
    B-->>G: 返回 HTTP 200 + 首条实质内容帧（Commit Point）
    G-->>C: 立即下发 B 的完整协议事件流（客户端全程无感）
    Note over G: 若全部候选失败且已写 200，立即停发保活并发原生协议错误帧（Anthropic event:error / Responses response.failed）
```

### 5.3 高缓存长上下文的 429 短退避原地重试

主渠道返回**非欠费 `429`** 且同时满足以下 5 个条件时，先原地等 1 次再决定是否切走：

1. 命中热粘性锚点且渠道未熔断/未隔离；
2. 估算输入 ≥ `16,000` tokens（可配）或带显式 `cache_control` / `prompt_cache_key`；
3. 上游 `Retry-After`（缺省 250 ms，受配置上限约束）≤ `2,000 ms`（可配），且剩余总首字预算充裕；
4. 渠道具备缓存折扣（`cached_input_tokens` 费率 < `input_tokens` 费率）；
5. 本请求尚未执行过原地重试。

原地重试使用新的账本尝试 ID，继承同一供应商预留。原 429 及其请求标识保留在已释放的尝试上。若原地重试仍失败或 `Retry-After > 2s`，立刻跨渠道切换。

### 5.4 `UNKNOWN` 超时/断连的双阈值门控（防长上下文双扣）

1. 触发 `first_content_timeout_ms` 或发送后断连时，**先立即 `abort` 旧连接**止损；
2. 同时通过以下门控才允许切备渠道（未配某项则该项不限制）：
   - `ambiguous_retry_max_input_tokens`（例如 `32,000`），以协议输入估算计量，包含工具定义；
   - `ambiguous_retry_max_cost_atoms`（按备渠道**未缓存输入价**估算潜在双扣敞口，折算至触发 UNKNOWN 的路由供应商报价币种。缺少有效汇率时跳过该备渠道。示例为等值 \$0.05）；
   - `max_ambiguous_retries_per_minute`（每分钟总频次预算，防大面积卡死放大敞口）。
3. 门控未通过时，旧尝试挂 `UNKNOWN` 待对账，直接返回超时错误并扣减该渠道健康分。

### 5.5 确定失败切备渠道的毛利护栏（一步到位全功能）

备选渠道按实际获批的输出上限，以统一币种计算预期亏损和补贴。钱包或 Key 限额压低输出上限后，网关按新报价复核再派发：
$$\text{expected\_loss} = \max(0,\ \text{estimated\_supplier\_atoms} - \text{estimated\_customer\_atoms})$$

支持 3 种模式（模型级默认 + 按 `customer_group_id` 差异化覆写）：

- **`no_loss`（零倒挂底线）**：要求 `expected_loss === 0`（或不超过允许微亏 `max_loss_bps`），否则跳过该高价应急渠道。适合赠金/试用/低毛利分组及未显式配补贴的模型。
- **`budgeted_subsidy`（预算内贴钱兜底）**：盈利渠道直接切；会亏损的高价渠道同时受**同一请求累计亏损上限** `max_loss_per_request_atoms` 与**小时亏损总预算** `max_loss_per_hour_atoms` 封顶（单机内存小时桶，集群 Redis `INCRBY` + 2h TTL；消耗达 80% / 100% 写 `channel_health_events` 告警）。
- **`availability_first`（可用优先）**：在 `supplier_reserve_limit` 与上游账户余额内直接放行。适合企业 VIP 大客户分组。
- **0-token 客户免扣费保护**：上游返回错误终态或 0 output token 且非正常 `finish_reason` 时，客户侧零扣费，实际敞口归平台吸收/对账。

---

## 6. 故障隔离与恢复

把客户端请求经目录快照、路由准入、Provider 适配、派发和响应解码得到的结果，分别交给路由健康与结算。健康分类影响后续选路。此次调用的重试、释放预留和对账仍使用执行证据、响应提交点及资金策略。

Kie 的实际事故提供了一个可复现的验收输入。模型列表一直返回 200，目标模型的推理返回 402。这个序列适用于任何有独立目录、鉴权或计费接口的 Provider。修订后的设计应持续排除该推理路由。

### 6.1 分类与隔离范围

| 故障                                     | 隔离与恢复                                                                             |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| 明确额度耗尽                             | 硬隔离。能够确认共享额度时按供应商账户或凭证范围标记。缺少范围证据时按路由和操作隔离。 |
| 明确凭证失效                             | 硬隔离当前渠道凭证。模型或操作的权限问题只影响对应路由和操作。                         |
| 明确模型、操作或路由配置失效             | 隔离对应路由和操作，更新配置后按该操作验证。                                           |
| 短时限流                                 | 独立冷却，遵守有效的 `Retry-After` 和现有配置上限。额度耗尽按额度类别处理。            |
| 建连失败、超时、5xx、协议流中断          | 沿用对应阈值、熔断、退避和半开。单节点连接故障只影响该节点。                           |
| 本地供应商资金不足                       | 按账本中的账户、币种、实际报价和资金版本重新准入。上游自己的额度限制另行处理。         |
| 客户输入、客户资金、内容策略或派发前取消 | 按各自业务契约结束请求，渠道健康保持其已有状态。                                       |

HTTP 状态、响应体和 SSE 错误共同决定分类。显式的 Provider 规则优先。SSE 按事件名或正文类型识别错误，读取普通错误对象、扁平错误和 Responses 失败事件中的 `response.error`。HTTP 400、404、422 中明确的模型不可用错误遵循同一隔离规则。声明式与 WASM Provider 均可报告适配后的业务错误。凭证或账户级分类需要明确的供应商证据或配置授权。即使多个路由属于同一账户，一条路由的执行成功只验证这条路由及其操作。

### 6.2 调度、证据与状态转换

仅故障原路由的原操作继承故障时的流式模式。同一路由的其他操作使用各自的探测样本和显式流式配置。JSON 探测与推理共用严格 UTF-8 解码，非法字节不能作为恢复证据。

- **目录和连通性观测。** `models` 查询可以用于诊断或验证连接配置，结果只表示对应接口可读。确认上游充值或重置额度后，管理员可以请求一次执行验证。渠道接入由其实际支持的操作决定。
- **硬隔离。** 鉴权和额度默认等待 5 分钟。到期表示可以申请验证，普通选路仍排除受影响的路由。明确的永久配置故障等待配置更新。凭证修订变化允许尽早验证新配置。
- **受控验证。** 独立 Worker 通过 `POST /internal/v1/health/channels/probe-due` 执行到期验证，内置 Worker 调用同一逻辑。健康摘要的 `can_verify` 按当前快照检查手动验证资格。原模型配置未修正、缺少样本、租约仍有效或同一目标尚在重试间隔内时，不提供执行按钮。首次手动验证或切换目标可以提前申请，最终以数据库原子获取租约的结果为准。租约与故障代次、路由和操作绑定，失败或中断打断连续成功计数。失去 Worker 选主资格后取消在途探测，已经发出的上游请求可能继续执行和计费。
- **执行证据。** 复用真实路由的模型、操作、Provider 修订、覆盖配置、宿主凭证和传输。成功要求获得适用操作的有效业务结果，单独的 2xx、目录列表、任务状态查询或另一条路由的成功均不能解除隔离。异步提交成功和任务完成分别观察。
- **配额与慢启动。** 渠道明确启用 `chat_minimal` 后，后台才会用固定样本自动验证对话操作。样本在适配后最多发送 4 KiB，并验证可观察的输出上限不超过 16 Token。每次验证受超时和持久化频率限制，供应商产生的费用由平台承担。非对话操作走手动验证，部分媒体操作须先配置 `health_probe.samples`。验证成功后按范围进入慢启动，恢复中的请求使用并发 1 的渠道许可。
- **软故障和探索。** 普通熔断按退避和半开处理。可通过选主后台实际执行验证，或者用按正常业务规则准入的单个客户请求试探。降权未熔断渠道保留 `exploration_rate`，硬隔离优先于所有探索与兜底策略。

特殊操作的验证样本写在渠道 `health_probe.samples` 中，键为实际操作。普通样本是该操作的 JSON 请求体。文件、图片编辑和音频转录使用 `multipart` 对象，文本参数保留字符串，文件项提供 `name`、`type` 和 `base64`。适配后的整个请求同样受 4 KiB 边界约束。异步提交探测只确认任务被接受，费用及执行仍可能发生。普通响应复用推理的用量解析、输出校验和图像产物计数。验证不要求提供完整的计费信息，但明确矛盾的用量不能证明服务可用。流式验证按绑定的帧格式读取原始字节并复用实际协议的终态判定。截断帧、错误帧及只有结束标记而无有效输出的流不能解除隔离。来自普通请求的流式失败保留原流式方式，渠道也可以通过 `health_probe.stream` 指定验证用流式请求。

### 6.3 单渠道和无备选

当次上游已经拒绝时，若现有切换规则允许且还有可用备选，则切换。没有可用备选时保留本次真实错误，例如 `502 upstream_quota_depleted`。后续请求所需路由仍硬隔离时返回 `503 no_route`。管理端显示作用范围、原因、验证时间与验证结果。模型配置故障须先更新配置才开放验证入口。检查连通性只请求模型列表，重置软故障不解除硬隔离，定时器到点不视作恢复。

普通熔断或短时限流可在允许的时点放行单个半开请求。此前已受理的异步任务继续使用原渠道连接与 Provider 修订查询，且查询成功只记录查询能力。新任务提交按当前路由状态准入。

### 6.4 集群协同与发布

PostgreSQL 保存硬隔离、验证资格及已有异步观测记录。隔离记录须跨退避到期和网关重启存续。Redis 用于增量传播与活跃状态回放，路由器使用本地最新投影完成准入。新节点在接流量前加载仍有效的隔离。恢复按故障代次和配置版本提交，旧验证、旧清除事件、人工摘流及其他独立限制不能被晚到的结果覆盖。已经派发的业务调用沿用现有完成和结算路径。

既有 `{ns}:circuit` 同步软熔断、冷却、恢复事件和持久化隔离的更新通知，`{ns}:channel_health:active` 供回放，`{ns}:channel_health:nodes` 供聚合展示。供应商资金事件仍使用现有账户、币种与版本契约。硬隔离传播与读取均按作用范围处理。现有 Gateway 以严格数据库版本启动。先排空旧版本，再执行迁移并启动新版本。Redis 回放中仍有效的旧硬隔离以渠道范围导入。投影暂时不可用时，节点在 5 秒新鲜度窗口后拒绝新派发。旧的通用恢复事件只对软故障生效。

---

## 7. 数据模型、配置契约与 API 契约

### 7.1 复用现有 JSONB 配置列（零破坏向后兼容）

1. **渠道 `channels.routing_policy`**：

```json
{
  "timeouts": {
    "connect_timeout_ms": 5000,
    "first_content_timeout_ms": 60000,
    "stream_idle_timeout_ms": 60000
  },
  "cache_affinity": {
    "cache_ttl_ms": 900000,
    "extended_cache_ttl_ms": 3585000,
    "min_cache_tokens": 1024
  },
  "health_probe": {
    "enabled": true,
    "interval_ms": 30000,
    "mode": "models",
    "success_threshold": 1
  },
  "quarantine": {
    "auth_error_ms": 300000,
    "quota_depleted_ms": 300000,
    "funding_cooldown_ms": 30000
  }
}
```

2. **路由 `routes.retry_policy`**：

```json
{
  "max_attempts": 3,
  "connect_timeout_ms": 5000,
  "first_content_timeout_ms": 90000,
  "stream_idle_timeout_ms": 60000,
  "total_first_content_budget_ms": 150000,
  "allow_final_attempt_no_abort": true,
  "retry_on_ambiguous": true,
  "ambiguous_retry_max_input_tokens": 32000,
  "ambiguous_retry_max_cost_atoms": "50000000",
  "cache_429_in_place_retry": {
    "enabled": true,
    "min_input_tokens": 16000,
    "max_wait_ms": 2000
  }
}
```

3. **模型 `models.adaptive_routing`**：

```json
{
  "operations": ["chat", "responses", "messages", "gemini"],
  "mode": "active",
  "execution_policy": "route",
  "profile": "balanced",
  "first_content_target_ms": 2000,
  "exploration_rate": 0.02,
  "slow_start_window_ms": 60000,
  "fallback_margin_policy": {
    "default_mode": "no_loss",
    "currency": "USD",
    "max_loss_per_request_atoms": "50000000",
    "max_loss_per_hour_atoms": "20000000000",
    "customer_group_overrides": {
      "enterprise_vip": { "mode": "availability_first" },
      "paid_standard": { "mode": "budgeted_subsidy" },
      "free_tier": { "mode": "no_loss" }
    }
  }
}
```

指定 `fallback_margin_policy.currency` 时，收入和成本各自优先直接折算到该预算币种。供应商成本缺少直达预算币种的汇率时，可以经客户计费单位折算。积分客户使用法币预算时，供应商已有直达该法币的汇率即可参与毛利比较。

### 7.2 Gateway 库持久化表（独立异步连接池，支持可选 `HEALTH_DATABASE_URL` 分库）

1. **`public.channel_health_minute_rollups`**（Gateway 内存聚合每 15–30s 批量 `UPSERT`，主键 `(bucket_minute, node_id, channel_id, model, subsidy_currency)`）：
   - 计数：`attempts_total`, `success_total`, `complete_deliveries`
   - 10 类渠道失败：`connect_failures`, `funding_failures`, `quota_depleted_failures`, `auth_failures`, `rate_limit_failures`, `saturated_failures`, `upstream_5xx_failures`, `logical_stream_failures`, `first_content_timeouts`, `stream_interruptions`
   - 非渠道参考：`client_errors`, `client_aborts`
   - 切换与护栏：`failover_out_total`, `failover_in_success_total`, `in_place_cache_retries`, `ambiguous_retry_blocked`, `margin_guard_blocked`, `subsidy_loss_atoms numeric(38,0)`。汇总 API 按预算币种返回 `subsidy_loss_by_currency`
   - 延迟与吞吐：`ttft_buckets jsonb`（固定 14 桶 `[200, 500, 1000, 2000, 3000, 5000, 10000, 20000, 30000, 45000, 60000, 90000, 120000, +Inf]`，任意窗口可合并算 P50/P95/P99）、`ttft_sum_ms`, `ttft_count`, `output_tokens_total`, `generation_ms_total`
   - KV Cache：`input_tokens_total`, `cached_input_tokens_total`, `cache_write_tokens_total`
   - 索引：`(channel_id, bucket_minute DESC)`、`(bucket_minute DESC)`；Worker 定时清理过期记录（默认 30 天）。
2. **`public.channel_health_events`**（低频状态变更与探活流水）：
   - `id uuid PK`, `occurred_at timestamptz`, `node_id text`, `channel_id uuid`, `account_id uuid`, `model text`, `event_type text`, `severity text`, `reason text`, `detail jsonb`
   - 索引：`(channel_id, occurred_at DESC, id DESC)`、`(occurred_at DESC, id DESC)`。
3. **`public.channel_runtime_overrides`**（人工隔离/降权权威表）：
   - `channel_id uuid PK REFERENCES channels(id)`, `mode text CHECK (mode IN ('NORMAL', 'DRAINED', 'DEWEIGHTED'))`, `weight_factor numeric(5,4)`, `reason text`, `expires_at timestamptz`, `updated_by text`, `updated_at timestamptz`。
4. **`public.inference_request_logs` 增量列**：
   - 新增可空列 `channel_id uuid`、`failure_kind text` 与索引 `(channel_id, started_at DESC)`，支持监控页精准下钻且渠道改名不断联。

### 7.3 API 契约清单（Admin API ↔ Gateway Internal API）

| Admin API（`/admin/v1/...`）                 | Gateway Internal API                             | 能力说明                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /channels/health`（增强）               | `GET /internal/v1/health/channels`               | 合并全部配置渠道实时态：含 `state`（含 `SLOW_START`）、`open_remaining_ms`、`cooldown_remaining_ms`、`cooldown_reason`、`active_tracks[]`、`window_success_rate`、`complete_rate_60s`、`ewma_latency_ms`、`ewma_tokens_per_sec`、`slow_start_ratio`、`runtime_override`、`nodes[]` |
| `GET /channels/health/summary`（新增）       | `GET /internal/v1/health/channels/summary`       | 按 `window=15m\|1h\|6h\|24h\|7d`、`channel_id`、`model`、`node_id` 返回聚合完整率、P50/P95 TTFT、平均吞吐、10 类失败分布、Failover 统计、KV Cache 命中率、小时补贴消耗                                                                                                             |
| `GET /channels/health/timeseries`（新增）    | `GET /internal/v1/health/channels/timeseries`    | 按 `from/to` 与 `granularity=minute\|hour` 返回趋势点（完整率、错误率、P50/P95 TTFT、失败堆叠、Cache 命中率、Failover）                                                                                                                                                            |
| `GET /channels/health/events`（新增）        | `GET /internal/v1/health/channels/events`        | 游标分页查询状态变更/探活/补贴告警事件流                                                                                                                                                                                                                                           |
| `PUT /channels/:id/runtime-override`（新增） | `PUT /internal/v1/channels/:id/runtime-override` | 设置 `NORMAL` / `DRAINED` / `DEWEIGHTED`、`weight_factor`、`expires_at`、`reason`，同步记录审计与事件                                                                                                                                                                              |
| `POST /channels/:id/test`（增强）            | `POST /internal/v1/channels/:id/probe`           | 记录连接观测或受控执行验证。只有匹配隔离范围的有效证据才能触发硬隔离恢复                                                                                                                                                                                                           |
| `POST /channels/:id/circuit/reset`（增强）   | `POST /internal/v1/channels/:id/circuit/reset`   | 重置软故障熔断和冷却。硬隔离由对应执行验证恢复，广播集群并落 `MANUAL_RESET` 事件                                                                                                                                                                                                   |
| `GET /request-logs`（增强）                  | `GET /internal/v1/request-logs`                  | 新增 `channel_id` 与 `failure_kind` 查询过滤                                                                                                                                                                                                                                       |

---

## 8. Admin「渠道健康监控」前端页面设计（`apps/front-admin`）

在侧边栏「运维」分组新增 **`渠道健康`**（路由 `/channel-health`），并在经营概览与渠道管理页增加直达跳转：

1. **顶部态势总览（5 张卡片 + 自动刷新 10s/30s/手动）**：
   - 健康 / 慢启动 / 冷却 / 熔断或隔离 渠道数
   - 近 15 分钟全局完整交付率 & 无感切换成功次数
   - 近 15 分钟全局 KV Cache 命中率（较基线骤降标红提示）
   - 当前小时兜底补贴消耗 / 预算额度
   - 在线 Gateway 节点数与 Redis 协同状态
2. **渠道健康矩阵表（左连全部配置渠道，零流量显示「空闲正常」）**：
   - 展示：渠道名/类型、上游账户、运行状态徽标 + **剩余熔断/冷却倒计时**、近窗口完整率 & 429 率、P50/P95 TTFT & 吞吐 tok/s、KV Cache 命中率、Failover 切出/切入；
   - 操作：查看趋势抽屉 / 立即探活 / 临时隔离或降权 / 重置熔断与冷却 / 下钻该渠道失败日志。
3. **单渠道详情抽屉（3 Tab）**：
   - **趋势分析**：15m / 1h / 6h / 24h / 7d 完整率、TTFT P50/P95、10 类失败堆叠柱状图、KV Cache 命中率曲线；
   - **状态与探活事件**：完整回溯自动熔断、余额冷却、鉴权隔离、后台探活与人工操作；
   - **多节点实时态**：集群下按 `node_id` 展示各节点本地观测态。
4. **策略表单增强**：渠道编辑弹窗补充「超时、缓存 TTL、后台探活与隔离配置」；模型/路由弹窗补充「智能路由档位、`UNKNOWN` 双阈值、毛利护栏与客户分组覆写」。

---

## 9. 端到端运行场景推演与流程图（全景 + 6 大典型场景）

### 9.0 单请求全景决策主流程（选路 → 执行 → 切换 → 观测）

```mermaid
flowchart TD
    Start["客户端发起推理请求"] --> Filter["1. 硬过滤\n排除禁用 / 人工DRAINED / 熔断OPEN / 冷却中 / 不兼容 / 已试渠道"]
    Filter --> Empty{"健康候选为空?"}
    Empty -- "是" --> FailOpen{"是否仅因自动熔断或冷却?"}
    FailOpen -- "是" --> PickProbe["All-Open Fail-Open\n挑选最早到期候选试探"]
    FailOpen -- "否" --> Err503["返回 503 无可用路由"]
    Empty -- "否" --> KeyCheck["2. 提取亲和键\n显式session/cache_key > 前缀指纹\n短请求(<3000字符且无缓存标记)跳过"]
    KeyCheck --> HasPin{"命中粘性 / HRW主渠道\n且非短请求?"}
    HasPin -- "是" --> Hysteresis{"原渠道严重退化双阈值\n或并发热点溢出(>80%)?"}
    Hysteresis -- "否" --> UseSticky["锁定主渠道（保 KV Cache）"]
    Hysteresis -- "是" --> Score["3. 多目标 Routing Cost 评分\n有效价 x TTFT/TPS x 完整率 x 慢启动\n(落后健康渠道留 2% 探索流量)"]
    HasPin -- "否" --> Score
    PickProbe --> Exec
    UseSticky --> Exec["4. 分段超时执行\n建连5s / 首字60s / 自适应grace保活"]
    Score --> Exec

    Exec --> Result{"执行结果"}
    Result -- "吐出实质内容并完成" --> Done["结算 + 异步写分钟汇总\n更新EWMA/吞吐/缓存命中率"]
    Result -- "首字后中途断流" --> MidDrop["不重跑，按已观测用量收口\n重罚完整率权重 + 异步记断流"]
    Result -- "客户端错 400/422/499" --> ClientErr["立即 abort 上游\n不切渠道、不惩罚渠道健康"]
    Result -- "上游失败（首字前）" --> Classify{"故障分类"}

    Classify -- "上游额度 / 凭证 / 模型配置拒绝" --> Quarantine["持久化受影响范围的硬隔离，通知集群"]
    Classify -- "本地供应商资金不足" --> Funding["记录账户、币种和资金版本"]
    Classify -- "非欠费 429" --> CacheRetry{"满足高缓存短429\n原地重试5条件?"}
    CacheRetry -- "是" --> WaitRetry["原地等 <=2s 重试1次（保缓存）"]
    WaitRetry --> Exec
    CacheRetry -- "否" --> Cooldown429["进入独立429冷却（不触发CB）\n准备切备渠道"]
    Classify -- "建连错 / 5xx / 首帧错误" --> MarkFail["记入故障滑窗/CB\n确认未执行(FAILED)"]
    Classify -- "60s首字超时 / 发送后断连" --> AbortOld["立刻 abort 旧连接\n判定 UNKNOWN 双阈值"]

    AbortOld --> AmbPass{"输入<=32K 且 敞口<=$0.05\n且 未超每分钟预算?"}
    AmbPass -- "否" --> StopAmb["停止保活，回原生协议错误帧\n旧尝试挂UNKNOWN异步对账"]
    AmbPass -- "是" --> MarginGuard

    Quarantine --> MarginGuard["5. 切换前毛利护栏\n计算 expected_loss = max(0, 备渠成本 - 客户价)"]
    Funding --> MarginGuard
    Cooldown429 --> MarginGuard
    MarkFail --> MarginGuard

    MarginGuard --> MarginPass{"通过 no_loss / budgeted_subsidy\n/ availability_first 校验?"}
    MarginPass -- "否" --> NextOrFail["跳过该高价应急渠道\n试下一备选或报错"]
    MarginPass -- "是" --> Switch["ledger.switchSupplierAttempt\n无感切新渠道（最后一跳不强杀）"]
    Switch --> Exec
```

---

### 9.1 场景 1：Agent 长对话（100K 上下文，90% KV Cache）遇瞬时 429 vs 持续 503

- 背景：客户售价 \$3/M，主渠道 A（进货 \$1.5/M，缓存读 \$0.15/M），同档备渠道 B（进货 \$1.6/M）。
- 遇瞬时 `429`（`Retry-After: 1s`）：原地等 1s 重试 A，命中 90% 缓存总耗时 1.6s、成本仅 \$0.03（避免冷切 B 花 5s + \$0.16）。
- 遇 `503` 或原地重试仍失败：零双扣立刻切 B；A 偶发抖动暂不覆写粘性，A 进熔断/冷却后才将粘性锚点迁到 B 吃满新缓存、不乒乓跳回。

```mermaid
flowchart TD
    R1["第8轮 100K Agent对话请求"] --> FP["提取前缀指纹\nsystem + 首条user(头3072+尾1024) + tools签名"]
    FP --> HRW["加权 HRW 命中热粘性渠道 A"]
    HRW --> CallA["发往渠道 A"]
    CallA --> ErrA{"渠道 A 返回"}

    ErrA -- "瞬时 429 (Retry-After=1s)" --> Check5{"高缓存5条件校验\n输入100K>=16K & 等待1s<=2s\n& 热粘性 & A未熔断 & 未重试过"}
    Check5 -- "全部满足" --> Sleep1["本地等待 1s 原地重试 A"]
    Sleep1 --> RetryA{"重试结果"}
    RetryA -- "成功" --> HitOK["命中 90% KV Cache\nPrefill 0.6s / 总耗时 1.6s\n输入成本 $0.03"]
    RetryA -- "仍失败" --> SwitchB

    ErrA -- "持续 503 (确认未执行)" --> SwitchB["switchSupplierAttempt\n释放A预扣 -> 预扣B -> 无感切B"]
    SwitchB --> CallB["渠道 B 成功返回\n(本次无缓存 $0.16，客户无感)"]
    CallB --> PinRule{"渠道 A 是否已进入\n熔断OPEN / 冷却 / 连续失败?"}
    PinRule -- "否（仅偶发1次）" --> KeepA["暂不覆写粘性\n第9轮仍可回A吃旧缓存"]
    PinRule -- "是（持续故障）" --> MoveB["迁移粘性锚点到 B（锁15m/60m）\n第9~20轮留在B吃满新缓存，不乒乓"]
```

---

### 9.2 场景 2：深度思考模型上游先回 HTTP 200 但 60s 不吐首字

- `10s` 超过自适应 `grace` 后发 `HTTP 200` + `: keep-alive\n\n` 保活（不发业务 `data:`），且上游 `ping` 绝不重置 60s 计时器；
- 5K 短请求（\$0.015 < \$0.05）：60s 到期 `abort` A，通过 `UNKNOWN` 双阈值在同一条 SSE 连接无感切去 B；
- 120K 超长请求（\$0.36 > \$0.05）：60s 到期 `abort` A，双阈值拦截防双扣，停发保活并回原生协议错误帧；
- 若 B 为最后一跳：放宽超时不强杀，等它思考完交付。

```mermaid
flowchart TD
    S2["流式深度思考请求进入\nA首字超时=60s / 自适应grace=10s"] --> SendA["发往主渠道 A"]
    SendA --> H200["0.2s 收到 A 的 HTTP 200 头 + message_start\n(暂存不下发 data:)"]
    H200 --> Wait{"等待实质内容帧\n(上游 :ping 不重置计时器)"}
    Wait -- "< 10s 吐出实质内容" --> FastPath["零额外延迟，直接回 HTTP 200 + 数据流\n(不发任何 keep-alive)"]
    Wait -- "到达 10s 仍无实质内容" --> KeepAlive["向客户端发 HTTP 200 + 每10s ': keep-alive'\n仍保持未Commit、随时可切状态"]
    KeepAlive --> Wait60{"60s 内 A 是否吐实质内容?"}
    Wait60 -- "是" --> CommitA["立即下发 A 的数据流"]
    Wait60 -- "否（60s 超时）" --> AbortA["立刻 AbortController 掐断 A\n记 A 一次 first_content_timeout"]

    AbortA --> DualGate{"UNKNOWN 双阈值检查\n输入<=32K 且 敞口<=$0.05 且 预算足?"}
    DualGate -- "否（如120K / $0.36）" --> Block120["防双扣拦截：停发 keep-alive\n回协议原生错误帧 (event:error)\nA挂UNKNOWN异步对账"]
    DualGate -- "是（如5K / $0.015）" --> SwitchSameSSE["在同一条 SSE 流无感切去备渠道 B"]
    SwitchSameSSE --> LastHop{"B 是否为最后一跳?"}
    LastHop -- "是" --> NoAbort["放宽首字超时不强杀\n哪怕思考75s也等B吐字完成交付"]
    LastHop -- "否" --> NormalB["按剩余总预算等待 B 吐首字并转发"]
```

---

### 9.3 场景 3：主力折扣渠道挂掉、仅剩高价应急渠道（毛利护栏三模式）

- 背景：主力渠道 A 进货 \$1.0/M，客户售价 \$2.0/M，高价应急渠道 C（`priority = 50`）进货 \$2.5/M（每 1M 净亏 \$0.5）。

```mermaid
flowchart TD
    M0["主力渠道 A 503 故障\n尝试兜底切到低优先级高价渠道 C ($2.5/M)"] --> Calc["报价对比（统一币种，按无缓存估算）\nexpected_loss = max(0, C成本 - 客户价)"]
    Calc --> Profit{"expected_loss == 0?\n(同档盈利备渠道)"}
    Profit -- "是" --> DirectGo["直接放行切换"]
    Profit -- "否（会倒挂亏损）" --> Group{"读取模型策略 +\ncustomer_group_id 覆写"}

    Group -- "free_tier / 未配补贴\n(no_loss)" --> RejectNoLoss["跳过高价渠道 C\n尝试更便宜备选或返回 503\n(零亏损)"]
    Group -- "enterprise_vip\n(availability_first)" --> VipCheck{"在 supplier_reserve_limit\n和余额内?"}
    VipCheck -- "是" --> VipGo["放行切 C（保 VIP SLA）"]
    VipCheck -- "否" --> RejectNoLoss

    Group -- "paid_standard\n(budgeted_subsidy\n单次<=$0.05, 小时<=$20)" --> SingleCap{"单次预期亏损 <= $0.05?"}
    SingleCap -- "否（如200K上下文亏$0.10）" --> RejectBig["精准拦截大额亏损单\n记 margin_guard_blocked"]
    SingleCap -- "是（如4K短对话亏$0.002）" --> HourCap{"扣减小时补贴桶(内存/Redis)\n累计 <= $20?"}
    HourCap -- "是" --> AllowSub["放行切 C 保无感！\n累计达80%写 WARN 告警事件"]
    HourCap -- "否（主渠道挂太久预算耗尽）" --> StopSub["写 EXHAUSTED 告警事件\n自动止损，不再贴钱切 C"]
```

---

### 9.4 鉴权、额度隔离与恢复

```mermaid
flowchart LR
    E["真实派发返回配额不足或凭证失效"] --> Q["按证据范围持久化隔离"]
    Q --> R["普通请求走备选或返回 503"]
    Q --> P["到期或授权操作请求验证"]
    P --> V["领取资格，执行真实路由探测"]
    V -->|有效执行结果| S["按路由和故障版本恢复，限制并发"]
    V -->|失败或结果不全| Q
    D["目录查询或余额观测"] --> O["记录观测，供管理员诊断"]
    A["人工摘流"] --> R
```

---

## 10. 一步到位实施切片、默认配置项与验收矩阵

### 10.1 实施切片（按依赖顺序单次完整交付）

1. **契约与纯计算层**（`packages/contracts`、`packages/kernel`）：扩展 Zod Schema、异常分类枚举、毛利/缓存成本纯函数、前缀指纹归一化与加权 HRW 哈希。
2. **数据层**（`packages/ledger`）：新增迁移脚本（渠道健康、人工覆盖、持久化硬隔离及 `inference_request_logs` 增量列）、异步聚合写入器与聚合/事件/覆盖仓储。
3. **运行时路由与集群层**（`packages/runtime`）：升级 `SmartRouter`（独立冷却轨 + 慢启动 + 同伴相对异常 + All-Open Fail-Open + 剩余毫秒快照）与 `ClusterCoordinator`（扩展 Pub/Sub + 活跃异常 Hash + 节点心跳快照 + 小时补贴计数 + fail-open 降级）。
4. **网关推理热路径与内网接口**（`apps/gateway`）：4 层选路、多协议前缀指纹与滞回、分段超时 + 最后一跳不强杀 + 自适应流式首字保活、高缓存 429 原地重试、`UNKNOWN` 双阈值、毛利护栏、错误体子码解析、流式吞吐采集、0-token 保护、异步分钟聚合写入、Internal API 全套接口。
5. **后台探活与清理**（`apps/worker`）：Leader 选主定时探活 `OPEN` 渠道 + 过期数据清理。
6. **Console API 与 Admin 前端**（`apps/console-api`、`apps/front-admin`）：完整 `/admin/v1/channels/health/*` 接口、审计日志、`渠道健康`监控页与策略配置表单。

### 10.2 已确认的默认配置

1. **未显式配置毛利护栏的模型默认模式**：**`no_loss`**（不配预算绝不自动贴钱，配置高价应急渠道时再按模型开启 `budgeted_subsidy`）。
2. **`OPEN` 渠道后台探活默认模式**：模型列表作为连接观测。硬隔离恢复默认要求人工验证，渠道可以显式启用有界的真实执行验证。
3. **分钟汇总表与事件表自动保留期**：**30 天**。
4. **端到端长上下文 Agent 切流与账本成本实测**：详见 [`docs/intelligent-routing-failover-cost-and-ledger.md`](./intelligent-routing-failover-cost-and-ledger.md) 与 [`tests/integration/agent-long-context-failover-ledger.test.ts`](../tests/integration/agent-long-context-failover-ledger.test.ts)。

### 10.3 核心验收矩阵

- **单机与多节点渐进验证**：无 Redis 单机模式全功能通过；多节点 Redis 模式验证冷启动回放活跃异常、充值秒级清零资金冷却、Redis 断开 fail-open 降级本地内存、Leader 单主探活防重复扣费。
- **前缀指纹与 KV Cache 亲和**：覆盖 4 种协议（`chat` / `responses` / `messages` / `gemini`）、多模态 Base64 截断、长开场前 3,072 + 后 1,024 打散、工具乱序签名稳定、原 `clientBody` 零篡改、高缓存 429 原地重试 1 次保缓存、热点并发溢出。
- **超时、流式保活与协议合规**：验证快流零保活零延迟；超过 `grace` 发 `: keep-alive` 保活、上游 ping 不重置 60s 首字计时器、60s 到期无感切备渠道、全失败发协议原生错误帧（Anthropic `event: error` / Responses `response.failed`）、最后一跳不强杀。
- **经济护栏与账本守恒**：验证 `UNKNOWN` 双阈值拦截 + 立即 `abort` 上游；`no_loss` / `budgeted_subsidy`（单次 + 小时预算 + 80%/100% 告警）/ `availability_first` 按客户分组生效；0-token 错误终态客户免扣费；现有账本资金守恒属性测试全通过。
- **异常隔离、观测与前端**：验证欠费子码（402/429/400）长隔离、429 不误触 CB、All-Open Fail-Open、人工 `DRAINED` 不被自动覆盖、观测库故障不影响推理延迟；Admin Vitest 组件测试 + 仓库完整 `bun run verify` 门禁通过。

### 10.4 多渠道恢复验收

1. 目录一直返回 200，推理一直返回 402。后台、手动探测、冷却到期和节点重连后，普通请求仍避开该路由。
2. 同一渠道只有一个模型或操作报额度错误，范围不明时其他路由继续正常工作。明确账户级拒绝时验证一条路由只恢复该路由。
3. 单渠道硬隔离返回 `503 no_route`，单渠道软故障在退避后可半开试探。唯一渠道慢启动时验证实际并发上限。
4. 两个 Gateway 同时请求验证时只发送一次上游调用。新故障、配置更新、租约失效或人工摘流先于旧验证完成时，旧结果无法恢复流量。
5. 覆盖声明式和 WASM、HTTP 和业务错误体、流式成功终态，以及渠道暂停后的既有视频任务查询。

### 10.5 DeepSeek 实模与故障注入验收

[手动验收](../tests/integration/deepseek-live-routing.manual.ts) 从本地目录读取一个启用的官方 DeepSeek Chat 路由。在临时 PostgreSQL 数据库、Redis 实例和回环 HTTP 端口上启动 Gateway 与多个独立的 Mock 渠道。Mock 可在收到请求后返回指定故障，也可用临时 Gateway Key 回调本地直连路由，取得真实模型的 JSON 或 SSE 响应。供应商密钥由临时 Gateway 按实际配置使用，目录库只读。

```bash
LIVE_DEEPSEEK_MODEL=deepseek-flash bun --env-file=.env.local test ./tests/integration/deepseek-live-routing.manual.ts --timeout 120000
```

运行需要 `.env.local` 指向本机 PostgreSQL 并提供匹配的 `ENCRYPTION_KEY`，目录中须有同名模型的唯一启用官方 Chat 路由。真模型调用计入供应商用量，每轮最多 18 次，请求体上限 2 KiB，输出上限 24 Token。验收通过或失败后释放临时资源。标准集成门禁使用原有模拟上游。

| 场景                                   | 验收证据                                                                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 直连、备路和恢复成功                   | 实际获取 JSON 或完整 SSE。直连侧结算真实用量，路由侧只结算有效的业务尝试，并检查双重账本分录平衡。                                                                                                    |
| 401、402、模型 404、HTTP 200 配额错误  | 按凭证或路由持久化隔离，备路返回真实 DeepSeek 结果。唯一渠道先返回 `502 upstream_quota_depleted`，随后返回 `503 no_route`。冷启动、目录查询和失败的推理验证均维持隔离。手动与后台真实推理成功后恢复。 |
| 429、503、HTML 529、响应超时           | 命中软故障或超时规则后，尝试一次备路。该测试开启受限的 `UNKNOWN` 切换。                                                                                                                               |
| 未识别的 HTTP 200 JSON 结构与截断 JSON | 实测分别返回 `invalid_upstream` 与 `invalid_upstream_json`。保留 `UNKNOWN` 待对账，当次没有派发备路或向客户收费。                                                                                     |
| 流式额度错误与中途断流                 | 配置可识别的流首帧错误规则时，首字前可以切备。无规则时实测仍形成硬隔离，当次以 SSE 错误帧结束。可见内容送出后中途断流时不向备路重放。                                                                 |

上述实模证据限于配置中的 DeepSeek Chat 路由。跨协议转换、WASM、媒体、缓存亲和、资金与补贴护栏的覆盖以相关集成测试为准。
