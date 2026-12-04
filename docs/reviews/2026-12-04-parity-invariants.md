# OpenRouter / LiteLLM 分支审查与不变量

对照 `main` 的 `03f1861` 审查 `67b6afe` 上的 9 个提交。变更覆盖 Gateway、协议与供应商适配、账本与迁移、Console API 和两个前端。此前的逐条历史回归和证明仍可复用。 [历史修复与证明](2026-12-01-historical-invariants.md) · [具名回归索引](2026-12-01-regression-index.md)

## 路由、请求身份和计费

账户供应商允许规则和请求允许规则按候选渠道分别求交。同一个渠道可同时匹配两侧的不同标识，例如账户允许厂商、而请求指定该厂商的一条命名渠道。屏蔽规则取并集，任意一侧要求零数据留存时都必须满足。

跨模型切换由同一个公开请求、幂等身份和时间预算承载。只有尚未获取预扣的请求可以尝试另一模型。一旦拿到预扣，现有账本只支持同模型下的供应商尝试切换。模型级回退不能重新创建一个独立的客户计费身份。

移除进程内完整响应缓存。该路径在创建或查询账本请求前便可返回成功，按账户共享模型输出和费用元数据，也未随路由和审核策略变更失效。供应商自身的提示词缓存、缓存用量计量和渠道会话粘性继续走正常的推理链路。

## 客户分组同步

Console 与 Gateway 使用同一个账户修订号确认客户分组。Console 先同步账户基础配置，再用 finance 权限写入同修订号的分组。分组写入失败或确认丢失时，Console 保留未同步修订，重试可重复写入同一个分组。旧修订的分组更新不能覆盖已存在的较新修订。升级会重新排队旧账户，包含已经清空的分组。

## 协议转换

历史裁剪从用户回合边界切分，保留最新回合及其工具调用与结果。Chat 目标只有推理文本字段时，strict 对无法携带的 Anthropic 签名报错，compat 保留文本并报告签名丢失。MiniMax 的 OpenAI 语音请求在出站前校验格式，Gateway 先验证音频交付，再确认成功与扣费。

Responses 跨协议流把增量与终态快照合并，补齐未发送的工具调用和推理内容，并在终态与已发送内容冲突时报错。增量去重使用同一条工具调用的身份与已发送的参数。Messages 和 Gemini 复用已有翻译块上限约束 Responses 内容通道。Gemini 已签名工具调用用签名区分同位置的匿名调用。 [MiniMax 同步语音](https://platform.minimax.io/docs/api-reference/speech-t2a-http) · [Gemini 思考签名](https://ai.google.dev/gemini-api/docs/thought-signatures)

供应商延迟和吞吐阈值改变优先级，仍保留可用备路。价格上限在锁定有效客户价后比较，使用账单币种与精确有理数。提示和完成上限按每百万 token，单次请求和图片上限按单位。此处约束对应的费率，账户的实际金额继续由账本按全部用量维度计算。 [OpenRouter 供应商路由](https://openrouter.ai/docs/guides/routing/provider-selection)

## 访问权限与前端状态

企业 API Key 的余额来自所属成员的分配账本。生成详情核对账户和成员归属，历史记录未绑定成员时也执行同样的判断。视频列表和详情共用权限查询，分页以及总数计算在权限范围内。Playground 临时 Key 经过正常发放事务并保留可撤销记录，适用成员的数量和消费限制。普通请求和 Playground 流请求都把认证重试绑定到发起时的登录身份。

信用额度修改沿用管理员提交的期望版本。仅当该操作亲自初始化默认信用配置时，它才可以使用初始化操作返回的版本。同一个本地小时因夏令时回拨而出现两次时，两个前端按 UTC 时刻放入独立的数据桶。 [成员余额与 Playground 属性](../../tests/integration/console-public-metadata-and-playground.test.ts) · [视频分页属性](../../tests/integration/video-task-list-properties.test.ts) · [授信属性](../../tests/integration/console-api-finance-audit.test.ts)

模型市场用 Console 判定可见性，并从 Gateway 快照读取已生效的端点。同步回归对比等待写入、写入失败及恢复后真实派发的模型。渠道探测按四种对话协议准备请求并限制响应摘录，对未结束的响应主动取消。Console 预览复用 Gateway 探测样例。

## 可复现证据

运行 `z3 docs/reviews/2026-12-04-parity-invariants.smt2`。本次模型的 18 项查询有 10 项返回 `unsat`，8 项返回 `sat`。模型中的原子持有、权限谓词、修订号和时间戳是显式前提。实现是否满足这些前提由独立的应用测试、真实 PostgreSQL 用例和浏览器用例核对。 [本次 SMT 模型](2026-12-04-parity-invariants.smt2)

| 变更与历史修复                                                       | 当前见证                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 分支 339ee61、f4693ae 的四协议适配、用量尾帧、并行工具顺序和缓存计量 | 原有 4×4 矩阵和新增属性覆盖四协议、Chat SSE 的每个字节二分切点、Gemini 计量组合、Messages 缓存分区以及工具的六种到达顺序。四条新增历史属性在 `main@03f1861` 均因原症状失败。 [协议矩阵](../../packages/protocol/src/__test__/protocol-4x4-matrix-and-regressions.test.ts) · [历史属性](../../packages/protocol/src/__test__/parity-boundaries-properties.test.ts)                                  |
| 5f4ea55、f4693ae 的 DeepSeek 会话切换与预设升级                      | 工具轮次缺少推理历史时补齐供应商所需字段，并验证旧目录升级后的插件绑定与重复迁移。 [供应商兼容性](../../packages/plugin-engine/src/__test__/compatibility.test.ts) · [插件升级](../../tests/integration/builtin-provider-upgrade.test.ts)                                                                                                                                                          |
| c73b499 的 Gemini v1/v1beta、探测超时与迁移顺序                      | 两个 Gemini 入口和无效 action 有实际 HTTP 对照。Console Gateway client 超时用例校验延长的调用窗口。隔离数据库运行全新迁移和旧 schema 升级。 [网关属性](../../apps/gateway/src/__test__/openrouter-parity-and-resilience.test.ts) · [Console 回归](../../apps/console-api/src/__test__/parity-and-regressions.test.ts) · [供应商升级测试](../../tests/integration/builtin-provider-upgrade.test.ts) |
| 750c1dc、e0982e2 的 Console 权限、账户目录、价格与账务同期           | 企业成员、Gateway 目录及客户分组用真实数据库验证。分组测试在写前和写后丢失确认，验证自动重试、清空和拒绝旧修订。 [同步故障测试](../../tests/integration/console-catalog-recovery-cases.ts) · [企业 API 测试](../../tests/integration/console-public-metadata-and-playground.test.ts)                                                                                                               |
| 7aa2372、049d269、e0982e2、67b6afe 的门户、管理台和时序图            | 浏览器测试覆盖登录切换、请求重试、日内图在夏令时回拨时的总量与标签。现有浏览器用例保留导览、格式与业务回归。                                                                                                                                                                                                                                                                                       |
| 主分支 9ece12d 及其祖先的历史修复                                    | 复用既有索引中的 417 条具名见证，并重跑四份既有 SMT 文件。Git 可达历史共有 175 个提交，历史索引的原始基线涵盖其中 152 个。 [已有见证与未标记记录](2026-12-01-historical-invariants.md)                                                                                                                                                                                                             |

历史见证覆盖确定的原症状，部分仍是固定样例。生产上游、历史数据仅在外部环境可见的缺陷、以及已删除架构的行为超出当前反证和属性生成的范围。真实供应商的既有验收证据另见 12 月 3 日的记录。 [真实渠道验收](2026-12-03-openrouter-litellm-parity-e2e.md)
