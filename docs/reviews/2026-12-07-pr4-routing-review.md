# PR #4 智能路由与渠道健康复审

审查基线为 `2324e1e5`，PR 提交为 `a10924c0`。两路独立审查分别从实际请求和账本行为、模块边界和管理端契约取证。

## 数据流与职责

| 入口     | 决策与数据归属                                                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 公开推理 | Gateway 读目录快照，Runtime 先执行硬过滤，再参与排序。Gateway 使用实际尝试的报价执行重试和毛利门控。Ledger 在 PostgreSQL 转移供应商预留并保留结果未明确的旧尝试。客户端仅由最终选定的响应发送 HTTP 状态和头。 |
| 后台探测 | 内置 Worker 和独立 Worker 使用 Gateway 的同一个探测计划。Gateway 读目录中的间隔、模式、超时和成功门槛。独立 Worker 保持选主，按内网 API 返回的到期状态触发探测。                                              |
| 集群状态 | Runtime 的每个冷却轨和熔断轨有独立字段及期限。Redis 原子更新回放快照并发布事件，Gateway 按事件时间应用恢复。                                                                                                  |
| 健康查询 | Gateway 异步写入健康库，Worker 清理同一健康库。PostgreSQL 先按渠道或时间桶完整聚合。Console 转发查询，Admin 将模型筛选带入趋势并消费事件游标。                                                                |

## 关键反例与验收

| 级别 | 修复及验证入口                                                                                                                                                                                                                                                                                                                                |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1   | 19 原子限额下原本能跳过未获得资金的 5 原子备路、派发给 20 原子备路。限额现在随未决尝试保留并应用于准备派发的路线，覆盖 19、20、21 的边界以及等值通过。[HTTP 与账本性质](../../tests/integration/intelligent-routing-failover.test.ts)                                                                                                         |
| P1   | 402、429 或带欠费子码的 400 可达但仍处于拒绝态。过去内置 Worker 把这类响应当作恢复。统一计划后只累计成功响应。独立 Worker 复用同一规则，明确的 models 模式只发 GET，chat_minimal 模式最多请求一个输出 Token。[探测性质](../../tests/integration/intelligent-routing-health-properties.test.ts)                                                |
| P1   | 全渠道不可用时，短 429 冷却曾掩盖可提前选为熔断试探的渠道。早试探独占凭据并保留原到期时间，人工排空及活动冷却不可绕过。[Runtime 性质](../../packages/runtime/src/__test__/router-intelligent.test.ts)                                                                                                                                         |
| P1   | 普通资金冷却消息曾覆盖 Redis 中另一条有效的熔断键。调整为按轨更新后，热节点与冷节点都保留对应熔断。较旧的恢复消息不能清除较新的鉴权或配额冷却。[集群集成](../../tests/integration/intelligent-routing-channel-health.test.ts)                                                                                                                 |
| P1   | 旧全局超时曾盖住新的总首字预算。有效期限现在取请求外层期限与当前路由预算的较早者。备路执行原地短 429 重试时仍携带补贴上下文，避免把该备路固定成后续主路。[HTTP 相关性质](../../tests/integration/intelligent-routing-failover.test.ts)                                                                                                        |
| P2   | 早提交的 SSE 旁路丢失最终响应头。移除旁路后快慢响应都从选定路由提交。请求首字前不再发送 Gateway 生成的心跳。首字指标读取首个业务内容，已失败或未完成的备路不计作切流成功。[HTTP 性质](../../tests/integration/intelligent-routing-failover.test.ts)                                                                                           |
| P2   | 补贴第二次写入曾删除 Redis TTL。高密度时序曾先截断旧到新排序的 50,000 行，再聚合。当前实现保持小时桶期限，并保留高密度区间最后一个桶及精确补贴金额。[健康性质](../../tests/integration/intelligent-routing-health-properties.test.ts)                                                                                                         |
| P2   | 成功备路曾继承前一次尝试的失败分类。现在成功记录的终态失败类型为空，尝试历史仍有失败记录。趋势的模型筛选、事件游标和人工覆盖的原有效期均用浏览器操作复核。[请求性质](../../tests/integration/intelligent-routing-failover.test.ts) · [Admin 浏览器性质](../../apps/front-admin/src/features/monitoring/__test__/channel-health-page.test.tsx) |

## 形式化检查与边界

运行 `z3 docs/reviews/2026-12-07-pr4-routing-invariants.smt2`。模型包含 5 个 `sat` 的旧行为见证和 12 个 `unsat` 的反例查询。补贴累计的非负性和限额通过初值与任意一次原子扣减做归纳。早试探唯一性以同一节点串行领取为前提。旧恢复事件的验证假定事件时间能分出先后，Redis 写入验证假定脚本原子执行。聚合模型检查分桶的可加性，SQL 是否在限额前保留完整输入由独立数据库属性验证。SSE 模型覆盖状态及头提交点，协议内容及结算依赖既有流和账本性质。

部署切换、任意多节点时钟偏移、外部 Provider 的真实执行成本，以及 TypeScript、Lua 和 SQL 对整个模型的完整精化关系仍没有形式化证明。现有部署证据来自隔离依赖和上游替身。

## 历史复核

[逐提交台账](2026-12-06-history-commits.md)覆盖 PR head 可达的 195 个提交，已补上 `2324e1e5` 与 `a10924c0` 的验证入口。保留仍适用的固定见证和已有属性，按计费与资金、探测、流终态、部署恢复等路径复跑。混合功能提交中的部分旧 UI 和依赖特定线上 Provider 的症状仍只有固定见证，因此历史清单不能作为全部历史缺陷都已转成属性的证明。

另核对了本地两个不在 PR 历史中的提交。兄弟分支的 `5253ce30` 已记录独立的请求终态、对账和阶梯价性质，`4f90dc93` 只增加排障文档。两个分支各自使用 Gateway 迁移版本 `2026120701`，前者对应 `0040_inference_diagnostics.sql`，PR #4 对应 `0040_intelligent_routing_channel_health.sql`，清单校验和不同。该反例涉及跨分支发布，当前验证只覆盖 PR #4 的迁移链。

## 验证结果

- `bun run verify` 通过类型、Lint、格式和 OpenAPI 检查，2,383 项单元与架构测试及 1,328 项集成测试通过。构建生成 12 个产物，Gateway 和 Console 产物烟测通过。耐久演练从 SIGKILL 恢复 16 项预扣，分别释放和结算 8 项，并通过提交后重放、备份还原及资金守恒。
- 在上述门禁后补入补贴备路粘性和两种 SSE 首字延迟属性。用原 PR 复现，到修复后的 31 项定向集成测试全部通过。额外复核管理端 252 项、客户门户 48 项 Chromium 用例以及两端的格式、Lint、类型和生产构建。
- 使用 Z3 4.15.4 重放 PR 工作树中的 22 个模型，共 161 个 `sat` 和 251 个 `unsat`。另重放兄弟分支的请求终态模型，得到 3 个 `sat` 和 6 个 `unsat`。实际 Gateway 门禁环境为 Bun 1.4.6-canary.1、PostgreSQL 17 和 Redis 7.4，隔离服务已停止。

## 深度二轮复审与重构（架构、计费与隐式不变量）

在上一轮基线上继续对完整数据流、计费保守性、多轨熔断隔离、粘性缓存、健康采集与死代码执行逐层审查与反例搜索，共定位并修复 15 项缺陷并清理冗余代码：

| 级别 | 根因反例与修复                                                                                                                                                                                                                                                                  | 回归与属性见证                                                                                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1   | 过期 `auth_quarantine` 键未区分于活跃熔断归属，导致 `models`（`credentials`）探测误关闭后续 5xx 推理熔断；乱序先到 `auth_recovered` 未记录 `closedCircuits`；同毫秒连续开关熔断与冷却缺少单调逻辑时钟。新增 `circuitTrack` 与按渠道单调 `lastEventAt`，乱序恢复恒记住已关熔断。 | [熔断与乱序属性](../../packages/runtime/src/__test__/circuit-event-properties.test.ts)                                                                      |
| P1   | `ambiguous_retry_max_cost_atoms` 跨币种直接比较裸原子（如 CNY 限额比对 USD 报价），且只保留单一限额。改为按原尝试币种记录全部未决限额并经快照汇率向上取整换算，缺汇率闭环拒绝。                                                                                                 | [集成不变量属性](../../tests/integration/intelligent-routing-invariants.test.ts)                                                                            |
| P1   | `convertAtomsBySnapshotFx` 对 `customerInBudget` 使用向上取整（高估收入 1 原子使 `no_loss` 放行微亏路由）、未拒绝零汇率且同生效时间受数组顺序影响。支持 `floor`/`ceil` 保守取整（收入向下、成本向上）、拒绝非正汇率并按 `id` 稳定决胜。                                         | [毛利与汇率属性](../../apps/gateway/src/__test__/failover-guards-properties.test.ts)                                                                        |
| P1   | `commitSubsidyBudget` 位于 `acquireRateLimit` 与 `attemptTimeoutMs` 检查之前，`channel_saturated` 或预算耗尽等未派发拒绝仍永久扣减小时补贴。将补贴提交收敛到派发前唯一门禁，未派发零扣减；拆分独立 [margin-guard.ts](../../apps/gateway/src/inference/margin-guard.ts)。        | [集成不变量属性](../../tests/integration/intelligent-routing-invariants.test.ts)                                                                            |
| P1   | `dispatch.ts` 在 `afterHeaders` 收到 200 头即写入粘性渠道，导致 200 ping 假死或 200 逻辑错把坏主渠道钉死。改为仅在流式首内容/完成或一元结算成功后幂等写粘性。                                                                                                                   | [集成不变量属性](../../tests/integration/intelligent-routing-invariants.test.ts)                                                                            |
| P1   | 粘性/HRW 解析早于 `providerPrefs` 硬过滤（`ignore`/`only`/`zdr` 等）且 `stickyChannelUsable` 用 `find` 忽略操作匹配与多路由同渠道场景。拆分 `filterCandidatesByPreferences` 先过滤再解析粘性，并在 HRW 聚合去重同渠道权重。                                                     | [粘性过滤属性](../../apps/gateway/src/__test__/routing-cache-affinity.test.ts)                                                                              |
| P1   | 传输异常（`connect_error`）、`channel_saturated`、流预读逻辑拒（`StreamOpeningRejection`）及一元逻辑错/缺用量/非 JSON 成功路径遗漏 `healthCollector.recordAttemptOutcome`（及 `observeChannel`），导致分桶漏记。补齐全部终态与预派发上报。                                      | [集成不变量属性](../../tests/integration/intelligent-routing-invariants.test.ts)                                                                            |
| P1   | 探测收到 HTTP 200 但主体含逻辑 JSON 错误（`{"error":...}`/`{"type":"error"}`）仍误判 `recoverable=true` 恢复熔断；`chat_minimal` 自动选模型未优先匹配 `chat` 操作路由。已拒绝逻辑 200 错误并按目标操作优先选路由。                                                              | [探测属性](../../apps/gateway/src/__test__/channel-probe.test.ts)                                                                                           |
| P2   | `channel-health-collector.ts` 满队且全为 `critical` 事件时，新到达的 `warn`/`info` 会驱逐队首 `critical`；同时存在零调用的 30 分钟 `rolling`/`getP90TtftMs`/`getEffectiveCacheHitRatio` 死代码。已改为满 `critical` 队列时丢弃低级别事件，并彻底删除死代码。                    | [健康采集属性](../../apps/gateway/src/__test__/channel-health-collector.test.ts)                                                                            |
| P2   | Anthropic/多方言 `cache_hit_rate` 分母漏加 `cache_write_tokens_total`，缓存写入轮会虚高命中率。已统一分母为 `input_tokens_total + cached_input_tokens_total + cache_write_tokens_total`。                                                                                       | [集成不变量属性](../../tests/integration/intelligent-routing-invariants.test.ts)                                                                            |
| P2   | `weightedHrwRank` 比较器不满足严格弱序且未过滤非正/非有限权重；`pickWeighted` 与线段树在 `draw=0` 时误选零权重候选。已修复严格弱序、过滤非法权重并保证有正权重时永不抽中零权重。                                                                                                | [内核路由属性](../../packages/kernel/src/__test__/routing.test.ts) · [候选排序属性](../../packages/runtime/src/__test__/candidate-order-properties.test.ts) |
| P2   | `InferenceAccounting` 在 `switchSupplier` 成功及 `noteRejectedAttempt` 后未重置 `dispatched=false`，导致未发送续尝试在异常退出时被误标 `UNKNOWN`。已同步状态机并验证 150 条随机动作轨迹。                                                                                       | [会计状态机属性](../../apps/gateway/src/__test__/failover-guards-properties.test.ts)                                                                        |
| P2   | `POST /internal/v1/channels/:id/circuit/reset` 未校验渠道存在性，随机 UUID 会在 `router.channels` 泄漏幽灵状态。已返回 404。                                                                                                                                                    | [集成不变量属性](../../tests/integration/intelligent-routing-invariants.test.ts)                                                                            |
| P2   | `prefix-fingerprint.ts` 超文本预算提前跳出后漏扫中间内容块的 `cache_control`/`extendedCacheTtl`，且漏扫首轮后的 `system`/`developer` 块。已补齐扫描并跨 4 方言验证多轮指纹稳定。                                                                                                | [前缀指纹属性](../../packages/ai/src/__test__/prefix-fingerprint-properties.test.ts)                                                                        |

### 二轮形式化与验证状态

- 已将上述新增反例见证（`sat`）与修复后不变量（`unsat`）增补至 [2026-12-07-pr4-routing-invariants.smt2](2026-12-07-pr4-routing-invariants.smt2)（纯 `QF_LIA`）。注：当前执行环境未安装 `z3` 二进制，增补后的 `.smt2` 文件未在当前 shell 中由 `z3` 实际求解，对应的全部反例与不变量均通过可执行 Bun 属性测试与穷举/随机状态机模型检查验证。
- 实际执行并通过的检查：
  - `bun run check`（817 文件 0 错误）、`bun run lint`（821 文件 0 警告 0 错误）、`bun run fmt:check`（1,257 文件全部合规）、`bun run openapi:check`
  - `bun run test`：2,499 pass / 0 fail（182 文件，495,202 assertions，含全部架构检查）
  - 路由/健康/切流/账本集成测试（10 个文件，真实 PostgreSQL + Redis）：100 pass / 0 fail（2,661 assertions）
- 未执行的检查：`bun run build`、非路由类全量集成测试、前端 Playwright/Vitest 套件（本次二轮未改动 `apps/front-*`）以及 `z3` 二进制重放。

## 三轮缺口补足（商业化、产品体验、可维护性与集群鲁棒性）

在二轮复审基础上，进一步补齐了路由执行器结构、补贴闭环对账、开箱 429 缓存保护、切流可观测性、集群时钟偏移与半开探针防饿死、管理端配置体验及多节点运维文档 6 项缺口：

| 缺口项                                           | 实现方案                                                                                                                                                                                                                                                                                                                                                                         | 验证入口                                                                                                                                                                                                                                                           |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `route-attempts.ts` 双循环重复                   | 合并 Loop 1 与 Loop 2 为单一候选尝试循环（789 行收敛至 480 行），统一探针、期限、策略、报价、裁剪、并发限流、补贴门控与切流切换。                                                                                                                                                                                                                                                | [路由与切流全套集成](../../tests/integration/intelligent-routing-failover.test.ts) · [架构无环检查](../../tests/unit/architecture.test.ts)                                                                                                                         |
| 补贴按实结算修正与 `NOT_EXECUTED` 退回           | 新增 Redis Lua `SUBSIDY_BUDGET_ADJUST_LUA`（大整数十进制加减、零下界钳制、保持原小时桶 TTL）与本地追踪器 `adjust`；明确未执行（`FAILED` / 派发前异常）自动全额退回估算补贴；结算后按账本实收 `customer_atoms` 与实付 `supplier_cost_atoms` 计算实际亏损回写 `channel_health_minute_rollups.subsidy_loss_atoms` 并以差额 `realized - estimated` 修正小时预算及补发 80%/耗尽事件。 | [补贴与 429 集成](../../tests/integration/intelligent-routing-subsidy-and-429.test.ts) · [Runtime 补贴属性](../../packages/runtime/src/__test__/router-intelligent.test.ts) · [Redis 补贴集成](../../tests/integration/intelligent-routing-channel-health.test.ts) |
| 主流方言开箱 429 `NOT_EXECUTED` 规则             | 在 `@gateway/ai` 的 `mergeAdapterOverrides` 末尾内置 `openai_chat`/`openai_responses`（`rate_limit_exceeded`）、`anthropic_messages`（`rate_limit_error`）与 `gemini`（`RESOURCE_EXHAUSTED`）官方 429 `NOT_EXECUTED` 兜底规则：既无需迁移数据库内置 Provider 修订版本，又支持显式配置的 `error_rules` 优先覆盖，欠费子码仍独立走 `quota_depleted`。                              | [方言规则单测](../../packages/ai/src/__test__/declarative-error-rules.test.ts) · [补贴与 429 集成](../../tests/integration/intelligent-routing-subsidy-and-429.test.ts) · [内置 Provider 升级集成](../../tests/integration/builtin-provider-upgrade.test.ts)       |
| 切流可追溯响应头                                 | 渠道切流或模型回退成功响应附带 `x-gateway-failover: true`（主路直达与同渠道原地缓存重试不输出），同步加入公开 CORS 与 Console Playground 暴露白名单。                                                                                                                                                                                                                            | [补贴与 429 集成](../../tests/integration/intelligent-routing-subsidy-and-429.test.ts) · [Playground 集成](../../tests/integration/console-public-metadata-and-playground.test.ts)                                                                                 |
| 备路半开探针按需领取 + Redis `TIME` 时钟偏移防护 | `selectCandidates` 支持 `deferBackupProbes: true`，仅在首选本身处于恢复期时预领探针，备路仅在切流触发 `ensureProbeFor` 时按需独占领取；`publishHealthLua` 读取 Redis 服务端 `TIME`，节点时钟偏移超过 2 秒时自动以 Redis 时钟重算 `issued_at_ms`、`expires_at_epoch_ms` 与 `HPEXPIREAT`。                                                                                         | [Runtime 探针属性](../../packages/runtime/src/__test__/router-intelligent.test.ts) · [Redis 时钟偏移集成](../../tests/integration/intelligent-routing-channel-health.test.ts)                                                                                      |
| 管理端一键场景预设 + 多节点部署规范              | 管理后台模型弹窗新增「Agent 缓存护航 / 严格毛利优先 / VIP 高可用优先 / 灰度观察」一键预设；[设计文档](../intelligent-routing-and-channel-health-design.md) 补齐 NTP 同步、Redis 时钟防护与 L7 粘性哈希部署规范，并在 [SMT2 模型](2026-12-07-pr4-routing-invariants.smt2) 补充三轮不变量。                                                                                        | [Admin 模型表单与弹窗测试](../../apps/front-admin/src/features/models/__test__/model-dialog.test.tsx)                                                                                                                                                              |

### 三轮验证结果

- 根目录静态与单测门禁：
  - `bun run check`（819 文件 0 错误）、`bun run lint`（823 文件 0 警告 0 错误）、`bun run fmt:check`（1,259 文件全部合规）、`bun run openapi:check`
  - `bun run test`：**2,502 pass / 0 fail**（183 文件，495,714 assertions，含全部无环架构约束检查）
- 真实 PostgreSQL + Redis 集成测试（20 个路由/健康/补贴/切流/内置升级/Playground 套件）：**230 pass / 0 fail**（`intelligent-routing-*`、 `adaptive-routing`、`model-fallback`、`builtin-provider-upgrade`、`smart-routing-failover`、`agent-long-context-failover-ledger`、`routing-*`、`supplier-isolation-routing-properties`、`console-*-playground`）
- 管理后台（`apps/front-admin`）：
  - `bun run typecheck`、`bun run lint`、`bun run format:check`、`bun run build` 全部通过
  - `bun run test`（Chromium Vitest 全量）：**49 文件 275 pass / 0 fail**
- 未执行的检查：根目录 `bun run build`、`bun run test:artifact`、`bun run test:durability`、非路由类其余集成测试、`apps/front-client` 测试以及 `z3` 二进制重放（当前环境未安装 `z3`）。
