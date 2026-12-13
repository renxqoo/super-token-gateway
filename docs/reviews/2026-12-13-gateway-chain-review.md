# Gateway 预扣、估算、错误处理与结算复审

审查对象为 `main` 的 `19c1e8816338` 及本轮开始时已有的工作区改动。起始工作区文件摘要清单的 SHA-256 为 `b8b4c8004b6a2c96645b17805faf9801ff987ddbab9bcc040d202cc075d0e316`。两路独立审阅分别检查业务行为和分层。下表只记录经 Gateway 公开请求入口复现、且有正向对照的故障。历史提交覆盖边界沿用[上次复审](2026-12-13-stream-evidence-review.md#历史映射与未证范围)。

## 数据流和职责

1. [请求入口](../../apps/gateway/src/proxy.ts)创建请求资源、账务和诊断对象，选择候选渠道。AI 包按出站协议统计输入、解析上游用量和识别向客户端输出的内容。
2. [候选编排](../../apps/gateway/src/inference/route-attempts.ts)准备请求、计量输入和申请资金。[报价逻辑](../../apps/gateway/src/inference/output-clamping.ts)按账户、模型、操作和渠道解析一次预扣策略。报价、裁剪和资金重试共享该结果。[Kernel](../../packages/kernel/src/request-reservation.ts)负责合并策略。Ledger 以数据库事务执行预扣和供应商切换。
3. [上游执行](../../apps/gateway/src/inference/attempt/execute.ts)区分错误语义和执行证据。[切换策略](../../apps/gateway/src/inference/failover-policy.ts)决定该次尝试可释放或应当待核对。上游实际执行情况不确定时，诊断文案无法替代明确的执行证据。
4. 流式处理分别跟踪解析进度和网关最外层下行流的入队进度。[请求资源](../../apps/gateway/src/inference/resources.ts)只在对应字节块被转发时确认桥接交付。[用量解析](../../apps/gateway/src/inference/attempt/response/stream-settlement.ts)优先采用有效实测用量。只有允许估算的维度才使用估算值，缺少必要证据时保留待核对状态。
5. [请求账务](../../apps/gateway/src/inference/accounting.ts)管理请求内预扣、提交、释放和复核。Ledger 保存实际资金状态。访问日志辅助追溯，不能单独授权扣款。

包依赖方向合理。最难读的地方在 Gateway 内部。候选编排有首次准入和失败切换两个循环，账务对象同时保存资金状态和组装账本命令，缓冲响应与分块转发有不同的结束时机。已经把渠道降档条件收回报价层，去掉错误语义对执行证据的覆盖，并共用下行交付回调。首次申请还需处理幂等重放，切换还需处理上一尝试的资金去向，保留这两个事务入口。未调整外部接口和存量账务数据。

## 核实的故障

| 级别 | 修复前的触发条件与后果                                                                                           | 修复与可执行证据                                                                                                                                                                                                                                                                                                                                                                                           |
| ---- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1   | 主渠道从 16,384 降至 2,000 后返回 503。备用渠道只允许供应商降档，或客户降档上限为 1,000，仍可能收到 2,000。      | [渠道报价](../../apps/gateway/src/inference/output-clamping.ts#L273)仅在目标规则允许时延续客户降档，同时检查最低输出和裁剪上限。供应商资金降档留在原渠道。[边界组合](../../apps/gateway/src/__test__/output-reservation-routing-properties.test.ts)和[真实账本](../../tests/integration/gateway-budget-reserve-policy.test.ts)核对出站限制、授权、余额、扣款和释放。                                       |
| P1   | Messages 和 Gemini 的历史工具参数包含 2,000 个六位整数时，估算与空数组相同，超过输入授权的请求仍能派发。         | [输入统计](../../packages/ai/src/protocol/characters.ts#L186)按结构化 JSON 计算。已有一个元素后，每多 40 个六位整数多出 280 个 ASCII 字符，增加 70 个估算 Token。[性质测试](../../apps/gateway/src/__test__/attempt-evidence-properties.test.ts#L123)同时验证超限时无预扣、无派发。                                                                                                                        |
| P1   | 要求确认未执行的渠道收到上下文或内容策略错误，错误分类曾直接放行备用模型，原尝试可能被过早释放。                 | [HTTP 失败处理](../../apps/gateway/src/inference/attempt/execute.ts#L566)保留适配器结论。相同响应只切换未执行规则是否匹配，未匹配时保留 `UNKNOWN`，不派发备用模型。[业务对照](../../apps/gateway/src/__test__/attempt-evidence-properties.test.ts#L6)和[受保护路由](../../apps/gateway/src/__test__/routing-capacity-percentiles-and-semantic-fallbacks.test.ts)保留有证据切换成功的断言。                 |
| P1   | 只送出 `answer` 后断流，未放行的终帧含 400 个字符，输出估算从 2 涨到 100。保活桥接内部排队的内容也可能进入账单。 | [流式转发](../../apps/gateway/src/inference/attempt/response/conversation-stream.ts#L251)按已交付前缀取快照。若完整 Tokenizer 捕获还含后续片段，改用前缀字符统计。[中断与背压](../../apps/gateway/src/__test__/attempt-evidence-properties.test.ts#L54)按尾帧长度、缓冲模式和内部排队深度交叉验证。                                                                                                        |
| P1   | 相同的正文再接断流、错误帧或缺用量终态，整包缓冲可能丢失部分交付记录，产生错误复核。                             | [缓冲异常响应](../../apps/gateway/src/inference/attempt/response/stream.ts#L104)通过同一转发器交付已有前缀，再决定估算或待核对。[测试](../../apps/gateway/src/__test__/attempt-evidence-properties.test.ts#L76)同时检查实际正文、日志、复核和资金状态。                                                                                                                                                    |
| P1   | HTTP 200 的 HTML、空语音 JSON、空工具占位、无函数名的参数碎片都可能被作为业务结果收费。                          | [普通响应](../../apps/gateway/src/inference/attempt/response/unary.ts#L217)和[流式解析](../../packages/ai/src/protocol/stream.ts#L317)验证业务内容。[媒体](../../apps/gateway/src/__test__/delivery-output-properties.test.ts)和[工具调用](../../apps/gateway/src/__test__/tool-output-properties.test.ts)检查无输出时不提交扣款。保留具名多帧调用，以及 Responses 带有效 `item_id` 的独立自定义文本输入。 |
| P2   | 保活帧先于 HTTP 400 发出，Gemini 把 `upstream_client_error` 改成 `upstream_failed`，访问日志还会漏终端错误码。   | [桥接](../../apps/gateway/src/inference/adaptive-stream-bridge.ts#L116)读取 Gemini 的 `gateway_code`，在错误帧入队时报告终态。[对照](../../apps/gateway/src/__test__/attempt-evidence-properties.test.ts#L176)用已返回响应的信号建立时序，核对 HTTP 200、业务状态 400、客户端错误码和唯一日志。                                                                                                            |

## 约束模型和界限

用 `z3 docs/reviews/2026-12-13-gateway-chain-invariants.smt2` 重放[整数与布尔模型](2026-12-13-gateway-chain-invariants.smt2)。15 次求解中 9 次反例不可满足，6 次有满足解，包含旧逻辑反例和正向可达状态。每次求解均声明预期结果。

| 查询  | 前提与判定                                                                                                                                            |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–5   | 同模型、可限制输出的普通路由。延续客户降档时必须处于新上下限内，已有合法降档不放大，新上下限冲突时回到完整报价。完整报价仍须实际申请资金。            |
| 6–8   | 对要求证明的渠道，单有语义错误不能认定未执行。已有未知尝试时不得由此切换模型。                                                                        |
| 9–12  | 无实测、无专用 Tokenizer、纯 ASCII 且已交付非空前缀时，估算与待发和保留帧长度无关。向下游多交付相同序列的一段不会使估算下降，且不会突破示例计量上限。 |
| 13    | 在非空数组后每批追加 40 个六位正整数，固定 JSON 结构下的字符估算增量与原始长度取模无关。                                                              |
| 14–15 | 对普通函数调用，空名称和孤立参数不能独立证明输出。仅考虑是否存在可交付内容，不证明工具参数本身能成功执行。                                            |

求解只针对上述抽象规则。网络对端是否最终消费、媒体是否可完整解码、第三方实际执行和报价算法的所有可能输入均不在证明范围内。没有回写历史账单，也没有对生产服务发请求。

## 复验记录

本轮使用 Bun 1.4.5、本机隔离 PostgreSQL 和 Redis，以及受控的 HTTP 上游替身。没有连接日常业务库。临时服务和数据库在验证后已清理。

- 首次 `bun run verify` 在单测阶段报告两个回归。取消全部降档继承会把备用渠道的 1,024 扩大为 1,536，另一例中 1,500 也被扩大。修正为按来源和新渠道规则有条件延续，原断言未改动。
- 修正后 `bun run verify` 退出码为 0，单测 3,247 例、集成 1,932 例。构建产物、归档、强制终止恢复、提交后重放和备份还原均通过。故障恢复处理 16 笔，8 笔释放、8 笔结算。未平衡分录、资金差异、开放预扣和待核对预扣计数均为 0。
- 完整门禁启动后补齐了工具参数分片测试。单独执行 `bun run test` 时复现两个回归，涉及具有独立条目标识的自定义工具文本。保留原审核断言并修正识别条件，随后 `bun run test` 通过 214 个文件的 3,251 例。对工具、协议、流式转发和计费相关的 14 个集成文件补跑 111 例，全部通过。该数字与完整集成集有重叠。
- `bun --env-file=.env.local test tests/integration/gateway-budget-reserve-policy.test.ts --timeout 30000` 通过 6 例。新用例检验 20 个请求 Token、10 个主渠道授权 Token、7 个备用渠道授权 Token 和 5 个实际用量 Token，核对了数据库中两次授权、钱包、费用及守恒。拒绝对照确认备用渠道零次派发、钱包零支出、预扣释放。
- Z3 5.5.0 重放仓库 43 个模型文件的 787 次检查。478 次不可满足、309 次有解。对 165 次显式声明预期状态的查询逐项比对一致。未把没有预期声明的旧模型计作独立证明。
