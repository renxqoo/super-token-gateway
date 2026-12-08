# PR #4 路由、健康和账本的验证记录

PR 源提交为 `f6fcb8bc`，与 `main` 的共同基准是 `2324e1e5`。合并验证使用 `main` 的 `200c0033`。上游行为使用可控 HTTP 替身，客户预留和供应商扣款使用真实 PostgreSQL，跨节点回放使用 Redis 7.4。

Gateway 迁移保留主干版本 2026120701 和 2026120702，渠道健康使用 2026120801，有费探活的持久化资格使用 2026120802。现有库如果已应用 PR 预览版同编号迁移，需要先核对已登记历史，再确定迁移方式。

## 请求至结算

1. 公开推理入口解析协议、鉴权和模型，按配置、运行时摘流、上游协议和健康状态选候选。
2. 网关按实际候选和输出上限计算客户、供应商报价，取得资金预留和渠道准入。候选因供应商资金不足等原因被跳过时，后续候选重新接受适用的成本护栏。
3. 上游失败后，请求以已知失败或执行结果不明进入切换路径。可能已经执行的尝试保留单独供应商敞口。实质输出后的流由原尝试完成或失败。
4. 账本绑定实际选中的尝试与对应价格和用量证据，资金与供应商回执的状态变化由 PostgreSQL 事务处理。健康统计、熔断通知和探活通过独立路径更新。

## 属性见证

| 行为                                               | 验证入口                                                                                    | 证据                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 未出资备渠不可让后续备渠跳过 UNKNOWN 成本上限      | [公开推理](../../tests/integration/intelligent-routing-retry-budget.test.ts)                | 50 与 51 atoms 的对照让旧代码向 51 atoms 的第三路实际派发                             |
| UNKNOWN 成本按币种比较                             | [公开推理](../../tests/integration/intelligent-routing-retry-budget.test.ts)                | 25 EUR 折算为 50 USD atoms 可派发，26 EUR 或缺少汇率时拦截                            |
| 多个备选共享单请求补贴上限                         | [公开推理](../../tests/integration/intelligent-routing-retry-budget.test.ts)                | 第一备选预留 6 atoms 后，第二备选再预留 4 可派发，再预留 5 则被拦截                   |
| 渠道下钻保留后来成功请求的早期失败                 | [渠道健康 API](../../tests/integration/intelligent-routing-channel-health.test.ts)          | 主渠道失败时可定位最终返回 HTTP 200 的请求，成功备渠不计入失败                        |
| 主渠道熔断后的第二笔请求继续遵守毛利检查           | [公开推理](../../tests/integration/intelligent-routing-retry-budget.test.ts)                | 100 atoms 收入下，旧代码第二笔派发给 101 atoms 的备渠。100 atoms 的有效对照始终可交付 |
| 具备渠道准入的候选才预留补贴                       | [公开推理](../../tests/integration/intelligent-routing-retry-budget.test.ts)                | 占满备渠并发后产生 1 或 3 次拒绝，释放并发后验证同一小时额度允许一次成功              |
| 禁止切换及最后一跳仍执行显式 SSE 首字截止          | [公开推理](../../tests/integration/intelligent-routing-retry-budget.test.ts)                | 渠道、路由和默认配置分别发送持续 ping，断言失败终态并且只派发一次                     |
| 软冷却探测凭证可用、独占，不能穿透硬隔离           | [SmartRouter](../../packages/runtime/src/__test__/router-intelligent.test.ts)               | 分别覆盖 429 和建链冷却，并在持有凭证时追加额度隔离                                   |
| 补贴备渠原地 429 重试后保留备用身份                | [会话粘性](../../tests/integration/intelligent-routing-subsidy-sticky.test.ts)              | 备渠成功后将小时上限设为零，原会话与新会话均被拦截                                    |
| 准入晚于截止时本次派发仍为已知未执行               | [尝试入口](../../apps/gateway/src/__test__/execute.test.ts)                                 | 有流与无流都应返回 504，无实际派发、不计入渠道故障，也不生成 UNKNOWN                  |
| 节点加入后并行异常仍独立存在                       | [真实 Redis](../../tests/integration/intelligent-routing-channel-health.test.ts)            | 先熔断后额度冷却，旧代码的冷启动丢失熔断。验证额度隔离可存活超过一小时                |
| 补贴原子记账准确并保留键过期时间                   | [真实 Redis](../../tests/integration/intelligent-routing-channel-health.test.ts)            | 超过 JavaScript 精确整数范围的 atoms 在两个节点交错申请，验证刚好达到上限及过期时间   |
| 仅可恢复的探活才累计连续成功                       | [Worker 调用的网关 API](../../tests/integration/intelligent-routing-channel-probes.test.ts) | HTTP 402、429、欠费 400、模型 404 和正文超时后都需要两次真正成功，含调用间隔对照      |
| 旧尝试不可抢占最终尝试的客户扣款                   | [账本接管](../../tests/integration/ledger-reconciliation-takeover-properties.test.ts)       | 超时和显式 UNKNOWN 两种接管，核对并发重放、供应商扣款、唯一账本事件和守恒             |
| 最终供应商对账后客户预授权可释放且可重放           | [账本接管](../../tests/integration/ledger-reconciliation-takeover-properties.test.ts)       | 最终费用为正、为零和未执行，含待审核收据阻塞以及两种队列顺序                          |
| 复杂会话切换后的客户账单、供应商成本和账本余额一致 | [六轮流式会话](../../tests/integration/agent-long-context-failover-ledger.test.ts)          | 缓存冷热变化、429 原地重试、断流后的供应商对账，以及实质输出后禁止切换                |

## 形式模型

运行 `z3 docs/reviews/2026-12-08-routing-ledger-invariants.smt2`。三个旧逻辑查询得到可满足反例，另外 15 个反例查询得到 UNSAT。新逻辑的反例查询覆盖候选成本上限、已知同币种价格的毛利约束、串行固定小时上限、探测凭证的硬隔离条件、足额钱包结算守恒、预留后的重试时间、已确认未派发的原子退款、乱序冷却和跨网关探活资格。模型假定报价可比较、状态转换按提交顺序生效。分布式传播、SQL 事务接管、协议行为和边界时序由上表的实际路径验证。

[历史回归索引](2026-12-01-regression-index.md) 和 [推理结果不变量](2026-12-07-inference-outcomes-review.md) 提供此前审查的见证。PR 独有三个非合并提交。显式修复提交 `2ff3cb24` 用账本接管性质覆盖供应商最终对账后释放客户预授权及重放。PR 与主干可达历史有 64 个主题命中 fix 的非合并提交。历史索引有 417 条带链接的条目，其中 410 个现行见证链接都指向当前检出中存在的文件。提交主题无法证明某次提交所包含的每项缺陷都有等价属性。

## 派发和健康状态的修正

UNKNOWN 配额只为具备派发资格的候选预留。已确认未发送的尝试退回重试次数和补贴原子金额。小时补贴的 Redis 取消记录与扣减使用同一脚本，可处理重复取消或顺序颠倒。网关仍运行时会在重连后补做未确认的取消。结果仍可能向供应商收费时保留预算。

健康状态快照保留有期限的清除记录。重放时按事件范围及时间应用，较晚建立的冷却和熔断继续有效。Worker 探活绑定选主任期的取消信号，有费探活在上游请求前原子取得同渠道的 PostgreSQL 资格。等待窗口、连续成功次数与当前资格都按渠道共享。

### 修正前的反例

- UNKNOWN 次数在确认存在合格备渠之前扣减。使用每分钟一次限额时，一个无备渠请求可以耗尽额度，导致下一笔具备备渠的请求失败。证据来自公开入口，使用可控传输与账本。
- 小时补贴在最终准入后分配。如果 Redis 扣减耗时跨过派发截止，供应商没有收到请求，客户预授权释放，额度仍会减少。受控对照以 150ms 截止、20ms 或 400ms 扣减验证两条分支。
- Redis 重连只回放当前活跃字段。节点离线期间发生的人工重置或充值清除可能无法送达，旧节点会留存过时的冷却或熔断直到原到期时间。空快照与本地 OPEN 的对照使用实际 SmartRouter。
- 独立 Worker 在持有选主锁时开始探活。PostgreSQL 会话中断而 HTTP 连接仍存活时，新 Worker 可能从另一网关重复发起有费探活。调用路径已核对，尚未实测 PostgreSQL 主从切换。

## 本轮回归

- [公开推理准入](../../tests/integration/intelligent-routing-admission.test.ts) 用每分钟 1 和 2 次限额验证无可派发备渠时不扣次数，覆盖 Redis 同意和拒绝两种延迟结果。
- [小时补贴](../../tests/integration/hourly-subsidy-reservation.test.ts) 在本地和两个 Redis 节点验证超过 JavaScript 安全整数范围的退款、重复退回、下一 UTC 小时和真实断线重连。
- [Redis 回放](../../tests/integration/channel-health-replay.test.ts) 覆盖离线期间清除、连续关闭不同熔断和迟到清除与长短窗口乱序。另有 [同毫秒和时钟偏差测试](../../packages/runtime/src/__test__/router-intelligent.test.ts)。
- [Worker](../../tests/integration/worker-probe-leadership.test.ts) 实际终止定时与单次入口的 PostgreSQL 选主会话。[后台探活](../../tests/integration/intelligent-routing-channel-probes.test.ts) 验证跨网关派发间隔、失败打断成功次数和长欠费响应。已发送的请求仍由供应商决定是否执行。未模拟 PostgreSQL 主从切换。
- 小时补贴提示按当时的额度占用触发，占用包括尚在等待派发的预留。网关进程和 Redis 同时失去未确认退款时，余额保守保留至当前预算窗口结束。

## 本轮门禁结果

- Gateway 静态门禁和 2,465 项单元及架构测试通过。定向集成 43 项通过。
- 全量集成首次记录 1,398 项通过、4 项失败。修复 Drizzle schema 导出后，其所在的 13 项结算集成全部通过。其余三项因本机没有可用的 PostgreSQL SysV 共享内存槽而无法启动数据库，停止此次验证专用主库后单独复跑，三项全部通过。
- Gateway 与 Console 构建产物验收通过。故障恢复验证重新处理了 16 笔预授权，覆盖提交后重放、PostgreSQL 备份恢复与账本守恒。

## 首轮门禁结果

- Gateway 静态门禁通过。Gateway 单元测试 2,462 项，管理端测试 268 项，管理端类型、格式、Lint 和构建均通过。
- 全量集成 1,382 项通过，1 项旧用例因未配置 USD/PTS 汇率被默认无亏损策略拒绝。为该用例补齐有效汇率后，其所在的 16 项 Gateway v4 集成全部通过。
- 产物、Console 部署和账本守恒验证通过。原产物检查端口被其他本机进程占用，验收使用临时副本切换至动态空闲端口。故障恢复验证了 16 笔预授权、提交后重放及 PostgreSQL 备份恢复。
