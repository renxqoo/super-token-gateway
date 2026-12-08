# 智能路由、故障切换与渠道健康

## 产品目标

保留客户已有的长请求成功率，在渠道限流、鉴权失效、供应商欠费和网关预扣失败时给出正确的隔离与恢复行为。客户成功交付及供应商成本通过 PostgreSQL 账本对账。缓存粘性可以减少长会话在切换后的重复输入成本，收益取决于实际命中率与供应商计费。

## 请求路径

1. 网关按模型、操作、客户渠道偏好、渠道状态和人工隔离筛选路由。默认只为 `WEIGHTED` 的 `chat` 启用同优先级候选的自适应排序。模型可将 `adaptive_routing` 设为 `false`，或明确指定排序模式与操作范围，也支持通过服务端规范预设对象（`{ preset: "balanced" | "profit_first" | "sla_first" | "observe_pilot" | "agent_cache_shield" | "strict_margin" | "vip_availability" }`）一键展开，并与管理后台模型表单共用 `@gateway/kernel` 唯一真相源。同优先级且协议偏好相同的候选按有效权重逐条抽取；同时接入每渠道实时负载水位（在途并发、60 秒 RPM 与可选 `routing_policy.tpm_limit` 软/硬上限，含 Redis 饱和提示）：负载超过 50% 起平滑降权（`capacityHeadroomFactor`），已满载（≥ 100%）渠道在同优先级内自动让位于仍有余量的健康节点（粘性亲和在同级有空闲节点时亦自动避让满载节点），在撞上 `channel_saturated` 或上游 429 前提前分流。权重汇总树在每次抽取后只更新所选路线的祖先节点，生成完整候选顺序的时间复杂度为 O(n log n)。请求禁止切换且无需继续筛选最高价格时，加权排序只抽取首选。备选恢复中（`OPEN` 到期）渠道默认采用按需领取半开探针（`deferBackupProbes`），仅在首选路由失败切入该备选时才占用其唯一探针槽位，避免健康首选请求无谓饿死恢复中备路的探测窗口。
2. 网关为每个渠道维护 64 样本滚动窗口分位数（`latency_p50_ms` / `p75` / `p90` / `p95` / `p99` 与按 OpenRouter 语义“至少 X% 请求达到的吞吐下界”计算的 `tps_p50` / `p75` / `p90` / `p99`）。`LEAST_LATENCY`、`provider.sort: "latency"` 与 `AdaptiveRoutingStats` 均识别 P95 长尾尖刺并自动降权；请求级扩展完整支持 OpenRouter 的 `{ p50, p75, p90, p99 }` 对象形式 `preferred_max_latency` / `preferred_min_throughput` 及 `provider.sort: { by, partition }`。
3. 网关支持语义级跨模型降级（`context_window_fallbacks` 与 `content_policy_fallbacks`，优先级：请求体 > 模型 `adaptive_routing` > 账号 `routing_preferences`，且严格受 API Key 模型白名单约束）。上游返回明确的上下文超长（如 `context_length_exceeded` / `prompt_too_long`）或上游内容政策拒答时，不惩罚健康渠道，确认未执行后经同一账本切换事务切入对应语义备选模型，成功响应附带 `x-gateway-routed-model` 与 `x-gateway-fallback-reason` 响应头；网关自身内容审核插件拦截（`content_blocked`）绝不触发 `content_policy_fallbacks`，确保平台合规策略不可绕过。
4. 网关通过单一候选尝试循环统一完成首选与切流路径的准备、预扣、限流、补贴门控与派发。网关按候选渠道的价格计算客户与供应商预扣，使用该次尝试能获得的最晚派发期限计算预扣过期时间。供应商切换更新同一请求的账本预扣，并记录前一尝试的状态。流式请求的预扣还覆盖允许的输出时长，另外留出结算宽限。发生渠道切流或模型回退时，最终成功响应附带 `x-gateway-failover: true` 响应头（并通过公开 CORS 与 Playground 白名单透出）。
5. 环境默认单次尝试与请求首字预算均为 30 分钟。路由可以配置单次、连接、首字、流空闲与全程首字预算。对未配置单次硬上限且允许放宽的最后一次尝试，网关可以用完剩余请求预算。
6. 网关在首个可交付内容前评估故障切换。SSE 心跳和纯协议元数据不算内容。已经交付内容的流按流中断处理。非流式请求读取完整上游响应后完成交付。
7. 结果未明的供应商尝试保留为 `UNKNOWN`，按协议允许的设置决定是否切换。受保护操作要求供应商的未执行证据。保留已取得的上游对账 ID 用于后续结算。

## 渠道健康和恢复

| 信号                              | 行为                                                  |
| --------------------------------- | ----------------------------------------------------- |
| 临时 429                          | 单独记录限流冷却，读取并限制 `Retry-After`。          |
| HTTP 402 或明确的供应商欠费子码   | 供应商配额隔离，默认 60 秒。                          |
| HTTP 401 或带有密钥无效证据的 403 | 鉴权隔离，默认 60 秒。                                |
| 内容、地区、模型权限等请求级 403  | 通过主线的上游错误契约返回 HTTP 502，保留渠道可用性。 |
| 连接失败                          | 单独记录建连退避。                                    |
| 网关供应商预扣失败                | 短暂资金冷却，默认 30 秒。                            |
| 可重试服务故障                    | 走正常熔断、半开探测和慢启动。                        |
| `DRAINED`                         | 运维隔离独立存储，可设置有效期。                      |

主动后台探活只对配置了 `health_probe.enabled: true` 的渠道运行。模型列表探活可以验证连通性和凭据。欠费和推理熔断的提前恢复需要实际推理成功。健康分钟汇总与路由事件保存在网关数据库，运行态快照使用 epoch 毫秒。监控指标区分响应头与流式首内容。

## 缓存、重试与账务配置

只有显式开启 `cache_429_in_place_retry`、符合缓存计费和请求粘性条件、适配器规则证明 429 时请求尚未执行、且剩余预算足够的请求才可原地重试一次。`mergeAdapterOverrides` 已为 `openai_chat` / `openai_responses`（`error.code == "rate_limit_exceeded"`）、`anthropic_messages`（`error.type == "rate_limit_error"`）与 `gemini`（`error.status == "RESOURCE_EXHAUSTED"`，欠费/配额子码由 `classifyUpstreamErrorSubcode` 独立拦截为 `quota_depleted`）方言提供低优先级的官方 429 `NOT_EXECUTED` 兜底规则：既无需迁移存量内置 Provider 修订版本，也无需手工补写 `adapter_overrides` 即可开箱触发原地缓存重试，同时允许显式配置的 Provider/渠道/路由 `error_rules` 优先覆盖。原地重试在同一请求预扣中登记新的供应商尝试，两次派发各自保留独立的诊断和对账 ID。若未能证明未执行，则保留首次尝试用于对账，是否切换其他渠道仍遵循结果未明的重试策略。

以下路由配置把结果未明的重试成本门槛设为 0.05 USD 的等值 atoms。价格和限额应使用同一配置币种。示例中的错误码需要用供应商契约和实测响应确认。

```json
{
  "retry_policy": {
    "max_attempts": 2,
    "retry_on_ambiguous": true,
    "ambiguous_retry_max_cost_atoms": "50000000000000000",
    "cache_429_in_place_retry": {
      "enabled": true,
      "min_input_tokens": 16000,
      "max_wait_ms": 2000
    }
  },
  "adapter_overrides": {
    "error_rules": [
      {
        "path": "error.code",
        "equals": "rejected_before_generation",
        "when_http_status": [429],
        "execution": "NOT_EXECUTED",
        "retry_kind": "rate_limit"
      }
    ]
  }
}
```

模型级 `supplier_reserve_limit` 用于限定单次供应商预扣。可选的 `margin_guard` 在派发前按估算用量和费率决策，默认关闭；管理后台模型弹窗提供一键场景预设（Agent 缓存护航、严格毛利优先、VIP 高可用优先、灰度观察）降低配置门槛。`no_loss` 表示拒绝估算亏损（客户收入按快照汇率向下取整、供应商成本向上取整）。`budgeted_subsidy` 在派发前按估算亏损原子扣减小时补贴预算；若尝试返回明确未执行（`FAILED` / `NOT_EXECUTED`）或在派发前异常中断，自动全额退回该次预扣的估算补贴；若请求成功结算（含一元与流式），网关按账本真实结算的 `customer_atoms` 与 `supplier_cost_atoms` 计算实际亏损 `max(0, ceil_fx(supplier) - floor_fx(customer))`，回写 `channel_health_minute_rollups.subsidy_loss_atoms`，并以精确差额 `realized - estimated` 修正同一小时桶预算（超支补扣并触发 80%/耗尽告警，盈余退回且保证桶余额非负）；`UNKNOWN` 未明尝试保持保守扣减不退回。

## 多节点部署与运行约束

- **时钟同步与偏移防护**：集群节点应启用 NTP/Chrony 保持系统时钟偏差在 100ms 以内。Redis 健康发布脚本（`publishHealthLua`）在服务端读取 `redis.call('TIME')`，当发布节点的 `issued_at_ms` 与 Redis 服务器时间偏差超过 2 秒时自动以 Redis 时钟重算 `issued_at_ms`、`expires_at_epoch_ms` 及 `HPEXPIREAT`，防止单个时钟快/慢节点通过未来时间戳覆盖全集群熔断或恢复事件。
- **负载均衡亲和性**：进程内粘性缓存（`StickyChannelCache`）与同优先级自适应统计（`AdaptiveRoutingStats`）均为本地内存态，无额外 Redis 读开销。跨节点冷启动可通过加权 Rendezvous HRW 哈希把长上下文请求路由到同一主渠道；生产多节点部署建议在 L7 负载均衡器上按 API Key / `x-session-id` / `x-affinity-key` 开启软一致性哈希，使本地粘性命中与自适应探索收敛最快。
- **单调逻辑时钟与多轨隔离**：节点本地状态机对熔断、限流、配额、鉴权、资金冷却共享每渠道单调逻辑时钟，并在 Redis 按轨道字段独立存续期与时间戳，避免旧恢复消息误关新熔断。

## 与主线的接口和存储

推理错误的客户端 HTTP 状态、错误码、提示与 SSE 终态沿用主线的统一契约。运营侧通过 `failure_kind` 区分供应商欠费、凭据失效和请求级拒绝。例如上游 402 返回主线的 `502 upstream_auth_error`，同时记录欠费隔离。限流型 429 返回 `429 upstream_rate_limited`。

Gateway 迁移先应用主线推理诊断与响应 ID 摘要，再应用 `0042_intelligent_routing_channel_health.sql`。已使用未合并 PR 同版本迁移的试运行库需单独核对历史，生产主线的已应用版本和校验值保持不变。

## 可验证的不变量

- 设按单调时钟计算的尝试上界为 `D`。首次派发与原地重试在检查预算时给定的超时都至多为 `floor(D − now)`，预算耗尽则不派发。预扣在派发前和供应商切换时覆盖同一个 `D`，以向上取整的毫秒数加 30 秒结算宽限，并覆盖流式输出的最长时长。该关系以本机时钟正常推进为前提。恢复演练用显式 5 秒首字预算来验证进程崩溃后的回收。
- 原地重试的必要条件是适配器匹配的 `NOT_EXECUTED`。首次拒绝响应的供应商 ID 独立保存。原地重试经过同一供应商切换事务，以新尝试 ID 派发和结算。主渠道结果未明而最后一次尝试明确未执行时，关闭请求的同一事务保留前者待对账并释放后者的供应商预扣。若账本已收到该尝试的供应商回执，则交给现有回执流程处理。
- 通用 403、内容策略 403 与地区 403 不设置鉴权隔离。限流 429 与确定的资金错误使用不同的健康轨道。错误体是否因诊断而被读取不会改变 5xx 的健康分类。

## 验证依据

- [HTTP、渠道与路由配置契约](./openapi.json)
- [请求尝试不变量](../tests/integration/intelligent-routing-attempt-properties.test.ts)
- [故障切换和对账集成测试](../tests/integration/intelligent-routing-failover.test.ts)
- [渠道健康与探活集成测试](../tests/integration/intelligent-routing-channel-health.test.ts)
- [长会话缓存与账本成本模拟](./intelligent-routing-failover-cost-and-ledger.md) 使用真实账本和模拟供应商，结果适用于该模拟的费率和缓存假设。
