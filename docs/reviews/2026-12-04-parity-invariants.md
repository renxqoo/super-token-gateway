# OpenRouter / LiteLLM 分支审查与不变量

审查基线为 `main@03f1861`，受审分支为 `codex/openrouter-litellm-integrated@5eff2b2`，共有 12 个分支提交和 397 个变更文件。本文记录该版本及本地复查修复。范围覆盖 Gateway、协议与供应商适配、账本与迁移、Console API 和两个前端。 [历史修复与证明](2026-12-01-historical-invariants.md) · [具名回归索引](2026-12-01-regression-index.md)

## 路由、请求身份和计费

账户供应商允许规则和请求允许规则按候选渠道分别求交。同一个渠道可同时匹配两侧的不同标识，例如账户允许厂商、而请求指定该厂商的一条命名渠道。屏蔽规则取并集，任意一侧要求零数据留存时都必须满足。

跨模型切换沿用公开请求 ID、幂等身份和时间预算。已有预扣时，账本在同一事务释放旧模型的客户占用，按新模型重新选择可用额度，并切换供应商预扣。当前供应商尝试须仍处于 `HELD`，新尝试 ID 须唯一，且跨模型切换要求失败已明确、所有旧尝试均已知。若旧尝试已换过，继续执行旧切换会在同一请求上留下两笔活跃供应商预扣。隔离 PostgreSQL 用例检查客户资金、供应商资金和预扣明细，覆盖降低与增加两种客户预扣，以及三条切换路径。 [切换事务](../../packages/ledger/src/supplier-switch.ts) · [账本回归](../../tests/integration/ledger-supplier-switch-properties.test.ts) · [公开回退与幂等](../../tests/integration/model-fallback.test.ts)

TPM 使用各有已启用路由的候选模型中最大的输出预算，并保留既有的 4096 token 估算上限。在输入估算相同的情况下，`min(4096, ·)` 的单调性保证一次准入覆盖计划内所有候选。旧行为的反例为输入估算 1、主模型输出上限 1、备选输出上限 80、TPM 40。主模型单独估算为 2，实际备选估算为 81。网关性质同时检查账户与 Key 两层，并确认无路由的备选不会抬高估算。 [网关性质](../../apps/gateway/src/__test__/openrouter-parity-and-resilience.test.ts)

移除进程内完整响应缓存。该路径在创建或查询账本请求前便可返回成功，按账户共享模型输出和费用元数据，也未随路由和审核策略变更失效。供应商自身的提示词缓存、缓存用量计量和渠道会话粘性继续走正常的推理链路。

## 客户分组同步

Console 与 Gateway 使用同一个账户修订号确认客户分组。Console 先同步账户基础配置，再用 finance 权限写入同修订号的分组。分组写入失败或确认丢失时，Console 保留未同步修订，重试可重复写入同一个分组。旧修订的分组更新不能覆盖已存在的较新修订。升级会重新排队旧账户，包含已经清空的分组。

## 协议转换

历史裁剪从用户回合边界切分，保留最新回合及其工具调用与结果。Chat 目标只有推理文本字段时，strict 对无法携带的 Anthropic 签名报错，compat 保留文本并报告签名丢失。MiniMax 的 OpenAI 语音请求在出站前校验格式，Gateway 先验证音频交付，再确认成功与扣费。

Responses 跨协议流把增量与终态快照合并，补齐未发送的工具调用和推理内容。供应商给出完整 `output` 时，其中每条已观察到的正文、拒绝文本、推理和工具都必须存在于原位置，正文、推理和工具参数还须保留已发送的前缀。只遍历返回项会遗漏已交付后又从快照消失的项。Anthropic 的加密推理可随对话响应继续处理，明文 tokenizer 采集在遇到加密推理时失去精确计数资格。 [Responses 性质](../../packages/protocol/src/__test__/stream-terminal-snapshots-properties.test.ts) · [Anthropic 思考与计费](https://platform.claude.com/docs/en/build-with-claude/thinking)

Gemini 有签名的匿名工具调用可用签名区分。同一位置的两个无 ID、无签名、同参数帧存在两种来源，一次调用重复发送或两次独立调用。只有帧内容时无法同时保证重放去重和独立调用不丢失。当前行为将这类帧去重。 [Gemini 思考签名](https://ai.google.dev/gemini-api/docs/thought-signatures)

供应商延迟和吞吐阈值改变优先级，仍保留可用备路。价格上限使用账单币种、冻结价卡和精确有理数。阶梯覆盖值优先于累进费率、累进费率优先于基础单价，阶梯推理单价覆盖基础推理单价。基价 9 且全部可用费率为 2 时，上限 2 应允许该渠道，且 1.75 应在派发与预扣前拒绝。此处约束费率，账户的实际金额继续由账本按全部用量维度计算。 [实际请求性质](../../apps/gateway/src/__test__/openrouter-parity-and-resilience.test.ts) · [OpenRouter 供应商路由](https://openrouter.ai/docs/guides/routing/provider-selection)

## 访问权限与前端状态

企业 API Key 的余额来自所属成员的分配账本。生成详情核对账户和成员归属，历史记录未绑定成员时也执行同样的判断。视频列表和详情共用权限查询，分页以及总数计算在权限范围内。Playground 临时 Key 经过正常发放事务并保留可撤销记录，适用成员的数量和消费限制。普通请求和 Playground 流请求都把认证重试绑定到发起时的登录身份。

Playground 的账户、Key、路由偏好和 ZDR 检查由 Gateway 统一执行。客户端转发携带所选账户和最低配置修订，网关快照落后时返回 503。入口还拒绝通过代理使用 CIDR 绑定 Key，直接请求继续校验实际客户端地址。两个前端复用同一个 SSE 读取器。流内错误或缺少协议终态时保留可见部分结果，客户端会话历史只接收完整结果。 [部署与接口说明](../console-api.md) · [真实请求与配置修订](../../tests/integration/console-public-metadata-and-playground.test.ts) · [流终态性质](../../packages/protocol/src/__test__/playground-stream.test.ts)

额度写入在同一标签页内按用户、账户和提交内容保留操作 ID。回执丢失、收到等待确认或重新进入页面后，同意图沿用同一 ID。明确回执会清除该意图，之后可发起金额相同的独立写入。账本按操作 ID 去重，所以恢复流程不能重复扣减相同额度。此保证以浏览器存储保留和数据库去重为前提。 [客户端浏览器回归](../../apps/front-client/src/features/organization/__test__/enterprise-and-regressions.test.tsx) · [账本重复提交性质](../../tests/integration/ledger-replay-properties.test.ts)

信用额度修改沿用管理员提交的期望版本。仅当该操作亲自初始化默认信用配置时，它才可以使用初始化操作返回的版本。同一个本地小时因夏令时回拨而出现两次时，两个前端按 UTC 时刻放入独立的数据桶。 [成员余额与 Playground 属性](../../tests/integration/console-public-metadata-and-playground.test.ts) · [视频分页属性](../../tests/integration/video-task-list-properties.test.ts) · [授信属性](../../tests/integration/console-api-finance-audit.test.ts)

模型市场用 Console 判定可见性，并从 Gateway 快照读取已生效的端点。同步回归对比等待写入、写入失败及恢复后真实派发的模型。渠道探测按四种对话协议准备请求并限制响应摘录，对未结束的响应主动取消。Console 预览复用 Gateway 探测样例。

## 可复现证据

运行 `z3 docs/reviews/2026-12-04-parity-invariants.smt2`。当前模型的 36 项查询有 20 项返回 `unsat`，16 项返回 `sat`。原子持有、权限谓词、修订号、时间戳和协议前缀是模型的显式前提。应用测试、真实 PostgreSQL 用例与浏览器用例核对实现路径。 [本次 SMT 模型](2026-12-04-parity-invariants.smt2)

| 变更与历史修复                                                       | 当前见证                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 分支 339ee61、f4693ae 的四协议适配、用量尾帧、并行工具顺序和缓存计量 | 原有 4×4 矩阵和新增属性覆盖四协议、Chat SSE 的每个字节二分切点、Gemini 计量组合、Messages 缓存分区以及工具的六种到达顺序。四条新增历史属性在 `main@03f1861` 均因原症状失败。 [协议矩阵](../../packages/protocol/src/__test__/protocol-4x4-matrix-and-regressions.test.ts) · [历史属性](../../packages/protocol/src/__test__/parity-boundaries-properties.test.ts)                                  |
| 5f4ea55、f4693ae 的 DeepSeek 会话切换与预设升级                      | 工具轮次缺少推理历史时补齐供应商所需字段，并验证旧目录升级后的插件绑定与重复迁移。 [供应商兼容性](../../packages/plugin-engine/src/__test__/compatibility.test.ts) · [插件升级](../../tests/integration/builtin-provider-upgrade.test.ts)                                                                                                                                                          |
| c73b499 的 Gemini v1/v1beta、探测超时与迁移顺序                      | 两个 Gemini 入口和无效 action 有实际 HTTP 对照。Console Gateway client 超时用例校验延长的调用窗口。隔离数据库运行全新迁移和旧 schema 升级。 [网关属性](../../apps/gateway/src/__test__/openrouter-parity-and-resilience.test.ts) · [Console 回归](../../apps/console-api/src/__test__/parity-and-regressions.test.ts) · [供应商升级测试](../../tests/integration/builtin-provider-upgrade.test.ts) |
| 750c1dc、e0982e2 的 Console 权限、账户目录、价格与账务同期           | 企业成员、Gateway 目录及客户分组用真实数据库验证。分组测试在写前和写后丢失确认，验证自动重试、清空和拒绝旧修订。 [同步故障测试](../../tests/integration/console-catalog-recovery-cases.ts) · [企业 API 测试](../../tests/integration/console-public-metadata-and-playground.test.ts)                                                                                                               |
| 7aa2372、049d269、e0982e2、67b6afe 的门户、管理台和时序图            | 浏览器测试覆盖登录切换、请求重试、日内图在夏令时回拨时的总量与标签。现有浏览器用例保留导览、格式与业务回归。                                                                                                                                                                                                                                                                                       |
| 主分支与分支的可达历史                                               | 可达历史有 178 个提交。按 `git grep -n 'symptom:' <ref> -- '*.ts' '*.tsx'` 得到 `9ece12d` 的 417 条、`main` 的 487 条、`5eff2b2` 的 573 条具名声明。已有索引详列原始基线的 417 条，覆盖等价类约束、固定回归和并发场景。此次重跑四份历史 SMT 模型。 [已有见证与未标记记录](2026-12-01-historical-invariants.md)                                                                                     |

历史见证覆盖确定的原症状，部分仍是固定样例。生产上游、历史数据仅在外部环境可见的缺陷、以及已删除架构的行为超出当前反证和属性生成的范围。真实供应商的既有验收证据另见 12 月 3 日的记录。 [真实渠道验收](2026-12-03-openrouter-litellm-parity-e2e.md)

## 复查结果

- 1,832 项 Bun 单测和架构检查、688 项隔离集成测试、253 项两端 Chromium 测试通过。第一次全量复查的两个既有用例未观测到预期并发状态，定向复跑和串行全量复跑均通过。
- 根目录和两个前端的类型检查、lint、格式检查、OpenAPI 校验和生产构建完成。构建产物通过 12 项 Console 部署探针与账本守恒校验。耐久性验收恢复 16 个预扣，释放和结算各 8 个，提交后重放与备份恢复均通过。
- LiteLLM 1.111.0 的 15 项 SDK 与 tokenizer 影子验收通过。SDK 通过本机 HTTP 网关和受控上游覆盖四协议的 JSON、SSE、工具调用、费用与错误路径。
- Z3 5.4.2 重跑五个模型文件，汇总得到 44 个 `unsat`、24 个 `sat`。可满足项记录了模型允许的反例，未包括未建模的外部状态和历史缺陷。

## 后续复查

- 价格排序比较同一个报价时点的客户预扣，使用账单币种的整数原子单位。原币费率 9 和 10 在第一条费率乘以汇率 2 后，顺序反转。性质覆盖两种币种、仅在将来或过去有效的汇率、累进价、超过 JavaScript 安全整数的原子单位，以及备选模型能否实际派发。排序先检查渠道能否报价，再考虑性能偏好和预扣金额。 [公开推理性质](../../apps/gateway/src/__test__/routing-price-properties.test.ts)
- Gemini 的最终 token 总数等于非缓存输入、缓存输入及输出之和。输出包含候选及推理，输入包括工具提示。旧版在同帧有候选计数时接受总数 10、明细相加为 14 的反例。请求路径、供应商预览和流尾均使用相同的总数关系，SSE 在确认终态时核对累积明细。 [Gemini 计量说明](https://aistudio.google.com/api-reference/generate-content#Resource:GenerateContentResponse) · [计量性质](../../apps/gateway/src/__test__/gemini-usage-properties.test.ts)
- Responses 流以输出项和内容分段定位增量，重复快照只补齐后缀。终态快照按 UTF-16 比对所观察前缀，兼容同一个字符跨两个增量；Chat 引用仍使用 Unicode 码点。快照补齐的正文参与估算与显式零输出校验。Messages 保留在输出上限处截断的工具参数。工具结束帧省略状态且参数尚不完整时，等待终态确认，已确认完整的参数仍需通过 JSON 验证。 [网关性质](../../apps/gateway/src/__test__/protocol-conversion-regressions.test.ts) · [Responses 事件](https://developers.openai.com/api/reference/resources/responses/streaming-events) · [Messages 截断参数](https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming)
- 传输分块不改变坏帧之前已完成帧的交付顺序。SSE 覆盖 UTF-8 损坏、超长帧和分块的组合，Bedrock 覆盖畸形帧头与帧载荷。 [Gateway SSE 性质](../../apps/gateway/src/__test__/stream-frame-properties.test.ts) · [Bedrock 性质](../../apps/gateway/src/__test__/bedrock-stream.test.ts) · [Playground 性质](../../packages/protocol/src/__test__/playground-stream.test.ts)
- 历史修复 `440385a` 扩为五笔真实结算的累计外币性质。按每笔入账时有效的 EUR/CNY 汇率向上取整后累加，币种和渠道分组均检查成本及毛利。汇率 7.831 下，供应商成本 9 和 21 分别为 71 和 165 原子单位；合计后换算只得 235。临时移除历史修复的外币分支，性质在首笔 CNY 成本期望 4699 时实际得到 0。 [报表性质](../../tests/integration/standardized-pricing-fx-roles-cases.ts)

五份模型共得到 48 个 `unsat` 和 28 个 `sat`。新增八个查询覆盖币种反转、Gemini 加总、文本后缀、传输批次和逐笔取整。历史索引仍有固定回归样例，模型证明限于其形式化前提。

后续检查通过 1,851 项 Bun 测试、253 项 Chromium 测试及 15 项 LiteLLM 验收。第一轮隔离集成有 688 项通过。最终代码的全量集成有 687 项通过，一项企业成员删除用例未在两秒内观测到预期锁等待。同文件独立复跑 33 项全部通过。

根目录类型、lint、格式和 OpenAPI 校验通过。Gateway、Console、Worker 与两个前端的生产构建成功，两个前端的生产登录页在 Chromium 完成加载与渲染。管理台构建报告一个压缩后超过 500 kB 的包体提示。产物验收通过 12 项 Console 探针及账本守恒校验。耐久性首跑未等到 Gateway 就绪，独立复跑恢复 16 笔预扣，释放和结算各 8 笔，提交后重复请求和备份恢复均通过。
