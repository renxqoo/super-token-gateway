# 账户、计费与四协议不变量复查

基线为 `caf4f05` 和同一工作区此前复现的八项财务修复。代码审查分为协议行为与账户账本两路，使用受控供应商、Gateway 请求入口、隔离 PostgreSQL 及 Chromium。当前实现仍由 Gateway PostgreSQL 持有资金、预扣和账单，Console 持有用户及组织，Worker 推进核账和投递。 [数据归属与部署](../../architecture.md)

## 可观察契约与实现边界

| 不变量                                                   | 反例与当前判据                                                                                                                                                                                                                                                             | 可重复验证                                                                                                                                                                                                                                               |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 仅现金可清偿旧欠款，收债按合格资金和旧账顺序推进         | 32 笔不匹配账单可以一直占满旧扫描窗口。赠额也曾直接偿还现金欠款。先选可以偿还的账单及钱包，再应用批次上限，过期批次按数据库时钟正常清扫。                                                                                                                                  | [收债进度](../../tests/integration/ledger-debt-progress-properties.test.ts) · [赠额及过期](../../tests/integration/ledger-lot-clock-properties.test.ts)                                                                                                  |
| 人工决议只处理待核账请求，客户价卡始终受预扣时记录约束   | 活跃预扣被决议后无法正常结算。没有标准化快照的尝试也曾接受替换价卡。对照分别保留双侧预扣、正常结算、合法价卡和一次持久决议的终态。                                                                                                                                         | [活跃预扣](../../tests/integration/ledger-finance-regressions.test.ts) · [平面价卡](../../tests/integration/ledger-adjustment-source-properties.test.ts) · [并发决议](../../tests/integration/ledger-resolution-retry-properties.test.ts)                |
| 正、负账单调账占用同一引用；余额调账按明确的资金类型扣减 | 用同号反向操作或选择与钱包优先顺序相反的批次，分别核对编号、资金来源、余额和分录。历史退款缺少来源标记，旧记录继续使用保守冲突判定。                                                                                                                                       | [账单调账与退款](../../tests/integration/ledger-finance-regressions.test.ts) · [钱包来源](../../tests/integration/ledger-adjustment-source-properties.test.ts)                                                                                           |
| 企业划拨保留赠额来源条款，确认后相同输入可产生新操作     | 对照到账、划拨、真实消费、撤回和来源期限；浏览器模拟 202 及丢失回执。保证以当前标签页会话和 Gateway 操作幂等为前提。                                                                                                                                                       | [企业资金](../../tests/integration/console-enterprise-finance-regressions.test.ts) · [页面重试](../../apps/front-client/src/features/organization/__test__/enterprise-and-regressions.test.tsx)                                                          |
| 无限额 Key 报告净消费，限额 Key 以占用预算的预扣执行准入 | 将随机窗口切换、重置、调账、偿还和退款与独立消费模型比较。升级前已有的累计值继续保留。                                                                                                                                                                                     | [窗口模型](../../tests/integration/ledger-key-window-properties.test.ts) · [存量升级](../../tests/integration/ledger-key-window-migration.test.ts)                                                                                                       |
| 账单净额等于退款前金额减退款，财务汇总与资金分录一致     | 部分和全额退款用真实成员 HTTP 和 CSV 核对隔离。单独核账成本归入同一请求，已经链接到主账单的凭证只算一次。缺少汇率用空值报告成本和毛利。正、负调账同入净额，已全部冲销欠款的账单脱离 DEBT。报表的各维度使用同一只读快照。真实锁等待复现了自动提交对照的维度分裂。           | [汇总与部分/全额退款](../../tests/integration/ledger-finance-regressions.test.ts) · [回执去重](../../tests/integration/ledger-reconciliation.test.ts) · [成员导出](../../tests/integration/console-enterprise-finance-regressions.test.ts)               |
| 四协议只提交与成功响应相符的用量证据                     | 不同协议的 HTTP 200 失败对象、可见正文或工具调用与显式零用量、OpenAI 不一致总数以及越界 Gemini 缓存均留下 UNKNOWN。Responses 使用明确的应计搜索次数。合成 SSE 终态显示实际用于账本的用量，原生 Chat 补足缺项时保留供应商附带的用量明细，经过审核与两种传输的路径均有测试。 | [成功与计费证据](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts) · [Gemini 缓存](../../apps/gateway/src/__test__/gemini-usage-properties.test.ts) · [SSE 终态](../../apps/gateway/src/__test__/protocol-wire-fidelity.test.ts) |

删除了私有流转换器无调用方传入的多候选状态，以及租约快预扣入口排除的快照序列化分支。公开入口仍支持四协议和已有 SDK 线格式。历史幂等指纹和历史待核账状态存在可达读路径，相关兼容继续服务存量。Responses 新增的缓存写入 TTL 没有当前价卡对应维度，本文只记录该差异，账务变更需明确启用费率与旧供应商兼容口径。

## 形式化边界和历史覆盖

`uvx --from z3-solver z3 docs/reviews/2026-12-04-account-pricing-invariants.smt2` 检查本轮模型。模型使用无界数学整数、单钱包事务、串行引用提交、快照提交序号及已声明的协议计量语义。由 PostgreSQL 索引与锁保证的前提、外部供应商数据和实现事实由集成与性质测试检验。本轮模型有 13 个 UNSAT 和 11 个 SAT，六份模型合计 61 个 UNSAT 和 39 个 SAT。SAT 查询给出旧算法允许的见证，UNSAT 查询证明相应模型的反例不可满足。 [本轮 SMT-LIB](2026-12-04-account-pricing-invariants.smt2)

基线可达历史有 179 个提交。计费、协议、Gateway 和集成测试目录在基线共有 510 行 `symptom:`，整个库有 606 行。行数包含示例、固定回归和性质测试，无法直接等同于缺陷数或覆盖率。上一轮八组财务缺陷都有性质或等价类见证，已有历史模型继续复跑。更早索引仍有固定回归、退役路径和外部供应商依赖，尚未逐个完成性质化，也尚未证明未形式化的环境和实现状态。 [既有历史索引](2026-12-01-regression-index.md) · [此前协议模型](2026-12-04-parity-invariants.md)

先前的具名索引截止 `9ece12d`。此后 27 个提交中，`440385a` 的外币供应商成本现有同币种、已有汇率、缺少汇率及并发快照对照。`339ee61`、`f4693ae`、`caf4f05` 的协议和账务修复沿四协议矩阵、帧分割和双边入账检查。已有分支审查另列了客户分组、价格限制、跨模型切换和成员权限的历史见证。 [财务对照](../../tests/integration/ledger-finance-regressions.test.ts) · [四协议矩阵](../../packages/protocol/src/__test__/protocol-4x4-matrix-and-regressions.test.ts) · [分支见证](2026-12-04-parity-invariants.md)

## 执行验证

- 根目录静态检查、格式、OpenAPI 校验和产物构建通过。最终单测 1874 项通过。全量集成 718 项通过，最后补齐原生 Chat 用量尾帧和四协议零输出校验后，重跑了受影响的 61 项集成。
- 两个前端的类型、格式、lint 和构建通过，管理端 217 项、客户端 38 项 Chromium 测试通过。按仓库锁定的 LiteLLM 1.111.0 运行本地 Gateway 和受控供应商，15 项 SDK 验收全部通过。 [SDK 入口](../../apps/gateway/test/litellm)
- 构建后的 Console 和 Gateway 通过产物验收，账务守恒。强制退出后恢复 16 笔预扣，释放与结算各 8 笔，提交后重放和 PostgreSQL 备份恢复通过。 [产物验收](../../scripts/verify-artifact.ts) · [耐久性验收](../../scripts/verify-durability.ts)

## 追加的历史性质测试

这里记录从固定样例扩展的历史症状及其判据。有限枚举只验证表中列出的输入域，具有有效独立见证的旧测试也继续适用。 [此前具名索引](2026-12-01-regression-index.md) · [分支协议记录](2026-12-04-parity-invariants.md)

| 历史症状                                                   | 本轮性质与运行入口                                                                                                                                                                                                         |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 非 UTC 进程拒绝未过期 Key                                  | 六种时区各生成当前时点前后的真实有效期，确认同一时刻的持久化和鉴权判决。 [API Key 有效期](../../tests/integration/adversarial-cancellation-cases.ts)                                                                       |
| 混合大小写 UUID 可绕过自轮换或破坏更新                     | 四种字符大小写掩码。自轮换拒绝，真实换 Key 保留最初的资源归属。 [账户准入](../../tests/integration/console-auth-admission-cases.ts)                                                                                        |
| Playground 绕过开发者活跃 Key 数量上限                     | 上限 1、2、4 各自填满，拒绝后列出原有 Key 并比较完整 ID 集合。 [Console 回归](../../tests/integration/console-parity-regressions.test.ts)                                                                                  |
| 重新启用过期 Key 会超过数量上限                            | 同三档上限下验证先拒绝、撤销一把后允许、再次满额时拒绝新发。 [Console 回归](../../tests/integration/console-parity-regressions.test.ts)                                                                                    |
| 其他租户较新的日志截断当前账户的查询                       | 使用时间戳相同和交错的请求，比较四种页大小读出的完整有序 ID 序列。 [Console 回归](../../tests/integration/console-parity-regressions.test.ts)                                                                              |
| 企业成员身份使自己的日志不可见                             | 交错同企业两种成员的日志，用相同四种页大小分别读成员及所有者的集合。 [Console 回归](../../tests/integration/console-parity-regressions.test.ts)                                                                            |
| 交易 CSV 在 200 条处截断或漏用类型过滤                     | 199、200、201、401 行及大量同时间戳记录，无论是否过滤，结果与独立记录集合相符，无重复和跨租户行。 [Console 回归](../../tests/integration/console-parity-regressions.test.ts)                                               |
| 公共余额读取了其他成员的钱包                               | 比较无额度、未消费、有消费三个企业成员的资金，验算可用额度与净支出。 [公共元数据](../../tests/integration/console-public-metadata-and-playground.test.ts)                                                                  |
| 企业管理 Key 能读到另一成员的生成记录                      | 普通和管理 Key 均提交真实账单，两种公开 ID 拼写均只允许归属成员读取。 [公共元数据](../../tests/integration/console-public-metadata-and-playground.test.ts)                                                                 |
| 企业赠额划拨丢失原始来源                                   | 用三组可用与受限赠额跨批划拨，检查期限、限制、消费准入和撤回各自回到原来源。 [企业资金](../../tests/integration/console-enterprise-finance-regressions.test.ts)                                                            |
| 零现金可并发获得多笔信用预扣                               | 两个账本引擎，2、4、7、11 个竞争请求。仅一笔取得授信，核账、偿还后才可再次准入。 [真实账本](../../tests/integration/ledger-v4.test.ts)                                                                                     |
| 到期赠额仍掩盖租约钱包的负余额                             | 三组不同欠款和赠额，应有活跃租约，过期前后与同一准入请求对照。 [真实账本](../../tests/integration/ledger-v4.test.ts)                                                                                                       |
| 保留期内的下一波请求新建钱包租约                           | 三组间隔、保留期和请求量，比较租约身份、关闭状态及双边结算总额。 [账本租约](../../tests/integration/ledger-lease-retention-properties.test.ts)                                                                             |
| 同一调账引用允许一正一负双重入账                           | 对应正负方向和额度的八种串行、三种并发对照，回读唯一操作的幂等回执和净额。 [财务账本](../../tests/integration/ledger-finance-regressions.test.ts)                                                                          |
| 汇总漏掉分开处置的供应商成本                               | 单独成本分五档跨越毛利零点，核对渠道、币种、账户、模型和已确认回执的重放。共享快照用真实数据库锁验证。 [财务账本](../../tests/integration/ledger-finance-regressions.test.ts)                                              |
| 手工退款借用自动引用导致视频回执错归                       | 部分与全额、分笔与单笔、同理由与不同理由组合。重复查询后账单、余额、Outbox 只反映已发生的退款。 [视频退款](../../tests/integration/console-video-refund-properties.ts)                                                     |
| 固定预扣上限不准入能支付的短请求                           | ASCII、组合字符和多字节字符的实际请求，在观察到的预扣边界原子值上比较恰好足额、少一原子和真实收费。 [Gateway 计费](../../tests/integration/adversarial-cancellation-cases.ts)                                              |
| 主备切换未延长预扣                                         | 两组长备用和相同、较短备用共四组时间预算。在实际派发时读取预扣，不允许剩余有效期短于本次尝试。 [渠道切换](../../tests/integration/channel-failover-cases.ts)                                                               |
| 模拟报价遗漏固定费或错误计算毛利                           | 交换客户与供应商固定费位置，枚举输入、输出和缺项。比较两侧费用及有符号毛利，核对无上游派发。 [价格模拟](../../tests/integration/pricing-simulation.test.ts)                                                                |
| 按字符收费一侧被按量供应商报价阻断                         | 比较文本报价与实际收费。字符输入覆盖 ASCII、补充平面和组合字符，供应商输入覆盖精确和需要进位的音频时长。 [价格模拟](../../tests/integration/pricing-simulation.test.ts)                                                    |
| 固定费放过分数和矛盾用量                                   | 整数与小数、TTL 总和、思考子集，从零值到超过安全整数，并在等号两侧检查接受与拒绝。 [价格模拟](../../tests/integration/pricing-simulation.test.ts)                                                                          |
| 负的小数基点被截断成更高的毛利                             | 同币种和精确有理数换汇使用不等式独立验算，覆盖零、两侧边界和保留全部精度的大整数。 [Kernel 毛利](../../packages/kernel/src/__test__/pricing-validation-and-margin.test.ts)                                                 |
| 叠乘价卡时派生分子超过 38 位导致失败或舍入错误             | 选用互素幂构造 1、2、3、5 层修正，再交换存储顺序。用整数不等式检查整数费用恰好向上取整一次。 [Kernel 价卡](../../packages/kernel/src/__test__/pricing-properties.test.ts)                                                  |
| 价卡矩阵错误地使用继承属性                                 | 对两个属性穷举缺省、继承、直接提供和覆盖，核对只有两个请求自有属性匹配时才应用矩阵价格。 [Kernel 价卡](../../packages/kernel/src/__test__/pricing-properties.test.ts)                                                      |
| Anthropic 非流式缺少已计价 TTL 仍结算                      | 客户、供应商或双方按 TTL 收费，穷举两项字段的存在与缺失，包括显式零分区。 [真实 Gateway TTL](../../tests/integration/anthropic-stream-cases.ts)                                                                            |
| Anthropic 模型名改写破坏计量别名                           | 两条读取路径对正计数保留原始计量证据，只有临时零时按既定规则进入待核账。 [计量别名](../../apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts)                                                             |
| Gemini 签名和工具 ID 回放丢失                              | 一元、实时、缓冲三条路径，变化同名工具数量、原生 ID、签名及结果次序，验证第二轮实际发给 Gemini 的参数与结果。 [跨轮工具签名](../../apps/gateway/src/__test__/gemini-tool-replay-properties.test.ts)                        |
| Gemini 旧 Schema 不递归转换，或接受冲突别名                | 生成三类叶子、三种嵌套深度，两种别名拼写，分别经工具声明和响应格式验证。 [Gemini Schema](../../packages/protocol/src/__test__/gemini-request-families.test.ts)                                                             |
| 两种字符串化工具参数拒绝空值或接纳非对象                   | Chat 和 Responses 请求转向 Messages、Gemini。空串或空白表示空对象，其它 JSON 类型及畸形 JSON 返回受控错误。现有性质另检查精确数字不舍入。 [工具参数](../../packages/protocol/src/__test__/exact-number-properties.test.ts) |
| Responses 同时报告推理正文与摘要时重复输出                 | 每项变化优先到达来源、有无实时内容与显示模式，在多项响应中验算只交付选中的推理。 [Responses 推理](../../packages/protocol/src/__test__/stream-terminal-snapshots-properties.test.ts)                                       |
| Responses 失败、取消或矛盾状态被当成成功                   | 四客户端协议与两条读取模式交叉，比较已交付正文、成功终帧、结算或待核账。 [协议终态](../../apps/gateway/src/__test__/protocol-conversion-regressions.test.ts)                                                               |
| 四协议接受非法 refusal，或旁白打断 Chat 工具结果           | 穷举选定的非文本值、客户端协议及传输。另枚举并行结果的正逆顺序和旁白位置，检查合法请求保真、非法请求零派发且零预扣。 [协议 JSON](../../apps/gateway/src/__test__/official-protocol-json.test.ts)                           |
| Chat 与 Responses 互转丢失引用，或为已改写正文保留错误引用 | 多段 Unicode 文本、多条 URL、不同可用证据位置和缓冲模式，按码点计算偏移。终态替换已交付前缀时必须待核账。 [引用与终态](../../apps/gateway/src/__test__/protocol-wire-fidelity.test.ts)                                     |
| Chat 终态后的心跳阻止一次正常结算                          | LF 与 CRLF 下变化心跳数量、内容及文件尾是否换行，验证实际请求的唯一终帧和唯一账单。 [Chat 真实入口](../../tests/integration/chat-terminal-and-header-properties.test.ts)                                                   |
| 已接受的非 ASCII 渠道名导致 Chat 输出失败                  | 对 ASCII、汉字、组合字符和表情比较一元与流式响应的渠道头、正文及扣费。 [Chat 真实入口](../../tests/integration/chat-terminal-and-header-properties.test.ts)                                                                |
| 工具后的细粒度 Chat 文本撑满 Messages 转换缓冲             | 以 ASCII、汉字和补充平面字符生成 129 至 20000 帧，比较完整文本、精确计费证据和唯一终帧。 [转换缓冲](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)                                            |
| 输出审核产生的超长后缀仍被交付                             | 三种字符分别生成可交付及超过预算的后缀，比较实际文字、终帧与待核账。 [审核后缀](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)                                                                |
| 审核允许的正文和完成同帧时绕过结算失败                     | Chat 和 Gemini 分别在三种长度及编码下走结算成功、失败对照，验证完整交付、账单用量和终帧。 [结算可见性](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)                                                 |

在临时副本中分别恢复向零截断、允许第二个推理来源、省略 Gemini 数组项转换、对派生费率施加 38 位输入上限，以及用继承属性匹配价卡。五条性质按各自预期失效，工作区实现未作这些改动。固定资产、真实供应商行为及退役实现仍按原证据记录。索引中涉及租约保留期精准时点、第三次主备切换前后的调度等记录仍有更窄的固定见证。

本轮执行 1886 项单测、761 项真实服务集成和 15 项 LiteLLM SDK 验收，全部通过。类型、lint、格式、OpenAPI、`git diff --check` 及产物构建均通过。

## 租约、连续切换与录制回放复查

- 租约保留期用受控节点时钟驱动真实维护回调，在 300 和 1200 毫秒配置下分别验证阈值前一毫秒、恰好达到和后一毫秒。低于阈值时下一笔预扣继续沿用原租约。达到阈值且无在途预扣时，PostgreSQL 确认退租和原额归还。已有在途预扣则保留租约。在隔离副本中把判定从大于等于改成严格大于，两组恰好达到阈值的用例均因租约仍活跃而失败。 [租约边界](../../tests/integration/ledger-lease-retention-properties.test.ts)
- 顺序派发最多四条真实本地上游。每次派发前都会观测同一请求的持久预扣、各尝试状态和本次超时所需期限。三次失败后的第四次正常结算按第四条路由的客户和供应商价卡收费。三次尝试上限的对照零扣费。有一笔旧供应商尝试结果不确定时，只保留该供应商预扣以便单独核账。重复请求不会再派发或扣费。 [连续切换](../../tests/integration/routing-failover-retention-properties.test.ts)
- DeepSeek 与 MiniMax 的完整真实录制分别以三种切分回放，包括 UTF-8 字符、用量 JSON 和终止标记被拆开。实测阻塞上游终态与真实结算入口，在放行前确认客户未观察到成功完成。放行后逐字节比对响应并核对冻结价卡、归一化用量和唯一终态。保留了两家的首包前和中途取消回放。验证范围为仓库已有录制，供应商未返回的用量和当前在线行为不在回放证据中。 [录制回放](../../tests/integration/gateway-recorded-provider-billing.test.ts)
- 在 PostgreSQL 已提交、原操作尚未返回时先执行重复释放或其他终态操作，以前会提前让同一钱包和供应商租约退出复用，并可能把另一笔开放预扣的关联拆掉。现有协调推迟无明确租约 ID 的同步通知，保留真实分离回执的增减。13 种受控交错覆盖释放、转待核账、清扫、人工核账、结算及提交后回执丢失。最后一种保留保守同步，开放请求仍按原费率正常结算。 [租约竞态](../../tests/integration/ledger-lease-transition-replay.test.ts) · [账本实现](../../packages/ledger/src/lease-manager.ts)
- SMT 增加四条查询。三条排除模型中的重复减计数、错误空闲边界和缩短下一次尝试期限。一条给出旧算法的数值见证，其中仍有一笔开放预扣，但重复通知后本地在途数降为零。当前账户模型共 16 个 UNSAT 和 12 个 SAT。模型采用串行化的非负计数、确定的阈值和预先选定的下一条路由。运行时证据来自上述真实调度和 PostgreSQL 用例。 [SMT 模型](2026-12-04-account-pricing-invariants.smt2)

本轮 1886 项单测、784 项真实服务集成及 15 项 LiteLLM SDK 验收全部通过。类型、lint、格式、OpenAPI 和构建检查通过。产物验收确认账务守恒，耐久性验收恢复 16 个预扣并通过提交后重放和 PostgreSQL 备份恢复。

## 并发核账与四协议用量复查

- 同一请求的第一次供应商尝试有已应用的未执行回执时，第二次尝试原先无法人工结算。三组金额用真实 PostgreSQL 验证待处理回执阻止人工结算，应用后由两笔已确认等待行锁的财务请求竞争，最终按第二次尝试的价卡生成一张客户账单、一条人工决议、一个结算事件。两个供应商的预扣精确归零，只有第二个可能产生费用。 [人工核账](../../tests/integration/ledger-resolution-retry-properties.test.ts)
- 供应商隔离写入故障用三个资金与实付组合验证，包括余额只差一个原子的边界。断言指定 PostgreSQL 异常、两侧资金和预扣回滚、零账单及零事件。恢复后并发重试只写一次账单并推进一次配置纪元。 [隔离回滚](../../tests/integration/ledger-supplier-overrun.test.ts)
- OpenAI 累计用量在总数同帧、输入较早和仅总数尾帧三种布局下使用同一加总校验。缓冲和实时流转为四种公开协议时均保留正确结算，矛盾总数进入待核账。原生 Chat 将分开上报的缓存和思考明细补入已请求的最终尾帧。 [总数验证](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts) · [原生尾帧](../../apps/gateway/src/__test__/protocol-wire-fidelity.test.ts)
- Anthropic 单个缓存写入分档及 Gemini 仅报告思考量的原始数字继续保留在账本。对外转换的用量计数包含已知分项，单独报告的合计优先，展示下界不参与定价。四种客户端与四种供应商协议的 32 组 JSON 和 SSE 请求逐笔核对路径、用量、实际客户收费、供应商成本和资金守恒。 [部分用量](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts) · [真实账本矩阵](../../tests/integration/gateway-protocol-json.test.ts)
- 更新后的 SMT 模型有 19 个 UNSAT 和 14 个 SAT。本轮新增查询覆盖跨帧报告矛盾总量、缓存合计和人工决议。该模型假定累计输入输出已可用，且同一预扣的人工决议由 PostgreSQL 串行执行。 [SMT 模型](2026-12-04-account-pricing-invariants.smt2)

本轮全量验证通过 1897 项单测、788 项集成测试和 15 项 LiteLLM SDK 测试。定向复跑的 35 项覆盖核账、四协议矩阵、原生 SSE 和录制回放。类型、lint、格式、OpenAPI、生产构建、产物和耐久性验收通过。公开协议矩阵使用本地 HTTP 上游和隔离 PostgreSQL，录制回放验证仓库保存的历史响应。

## 历史索引续查

| 历史条目                           | 本轮验证                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 旧供应商尝试被重放结算             | 替换 1、3、6 次且保持原租约，两引擎提交早期尝试全部拒绝。竞争结算最终尝试仅落账一次，逐次回读供应商状态、实际用量、费用和事件。 [跨引擎重放](../../tests/integration/ledger-lease-recovery.test.ts)                                                                                                                              |
| 同批结算把无额度预扣计入 Key 预算  | 两笔计入与两笔未计入按四种顺序提交。账单事务号和命令号验证同一条写入语句。Key 支出 41，实际钱包支出 101，重复提交返回原账单。 [同批 Key 核对](../../tests/integration/ledger-key-spend-properties.test.ts)                                                                                                                       |
| 重复或冲突回执错误结算             | 复现追加用量会重新激活已驳回的 FINAL，修复用例覆盖零金额和正金额。回执保持 DISMISSED，原样重放返回原状态，追加冲突。恢复对照由两个引擎并发提交和处理，只结算一次。 [回执复核](../../tests/integration/ledger-receipt-review-properties.test.ts)                                                                                  |
| 跨帧矛盾总量和原生 Chat 尾帧不一致 | 最终用量的总数分五种位置，分别设为正确、少一、多一，跨四种客户端与两种读取模式对照。原生 Chat 完整快照后单独增加输入或输出时，唯一的末尾用量与账本一致。 [累计总量](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts) · [原生更新](../../apps/gateway/src/__test__/native-chat-usage-properties.test.ts) |
| 缓存聚合快照缺少已计价 TTL         | 配置别名的流报告新聚合值时清除旧 TTL。24 次真实 PostgreSQL 请求比较聚合价与客户或供应商单侧 TTL 价，回读精确双边金额，缺证据阻止成功终态。 [缓存用量](../../tests/integration/anthropic-stream-cases.ts)                                                                                                                         |
| 中断流按错误价格基准结算或超过预扣 | 四协议各比较三组用量与两侧预算差一原子的组合，同时覆盖两侧计费依据的九种搭配。 [价格和预扣边界](../../apps/gateway/src/__test__/stream-usage-estimate.test.ts)                                                                                                                                                                   |
| 取消风暴造成重复入账或资金失衡     | 100 路真实请求在收到第 1、2、3 个正文事件后取消。逐笔回读预扣上界、双边收费、债务和事件，钱包净支出等于全部账单之和。 [取消风暴](../../tests/integration/adversarial-cancellation-cases.ts)                                                                                                                                      |

SMT 模型得到 22 个 UNSAT 和 16 个 SAT。新增查询检查回执状态、最终总量先到时的加总，以及新缓存聚合值的分档有效性。模型的算术与状态条件由真实 PostgreSQL 和协议测试补足。 [SMT 模型](2026-12-04-account-pricing-invariants.smt2)

复跑通过 1907 项单测、798 项全量集成和 15 项 LiteLLM SDK 测试。首次全量集成复现报价模板更新后路由仍引用旧价目的现象。工作区的并行修改落地后，Console 同步专项 47 项通过，第二轮全量集成通过。类型、lint、格式、OpenAPI、构建、产物和耐久性验收均通过。

## 跨请求回执与混合缓存快照

- 当另一笔可核验的供应商尝试复用请求标识或证据引用时，拒绝提交的请求也需要留下争议记录。修复前并发 Worker 为冲突请求消耗了豁免预算并释放了客户预扣。修复后只有独立对照可以豁免，冲突请求须先经人工驳回争议证据。真实 PostgreSQL 复现覆盖单字段冲突、分别占用两个标识的双字段冲突，以及 Worker 先锁住原回执并完成合法入账的顺序。旧回执升级后保留标识和金额。 [回执与迁移](../../tests/integration/ledger-receipt-identity-properties.test.ts) · [迁移](../../packages/ledger/src/migrations/0028_reconciliation_identity_disputes.sql)
- 原生 Anthropic 字段与配置别名交换报告来源后，同值新合计曾沿用旧 TTL，变化的新合计又会被旧来源当成冲突。当前按帧校验同源与跨源分区，并用一份缓存快照结算。30 笔真实 Gateway 和 PostgreSQL 请求核对双向来源顺序、合计重报、分帧补齐、双方各自按 TTL 收费、聚合价及同帧冲突。另外检查显式零、跨来源零输入，以及后续一致帧不能掩盖早先矛盾。 [真实账本矩阵](../../tests/integration/stream-mixed-cache-properties.test.ts) · [计量边界](../../apps/gateway/src/__test__/mixed-usage-settlement-properties.test.ts)
- SMT 模型有 24 个 UNSAT 和 17 个 SAT。新增条件覆盖争议收到后禁止自动豁免和未经审核的人工决议，以及新合计清除旧 TTL。事务交错及真实账单另由 PostgreSQL 用例验证。 [SMT 模型](2026-12-04-account-pricing-invariants.smt2)

复跑通过 1909 项单测、804 项集成测试和 15 项 LiteLLM SDK 测试。类型、lint、格式、OpenAPI、生产构建、产物和耐久性验收通过。产物和宕机恢复使用账本版本 `2026120501`。

### 仍缺性质验证的具体边界

下列是本轮对照索引确认仍缺少独立见证的组合。各条已有的固定回归或较窄性质仍适用。基线的 417 行具名记录是回归索引规模，不能用作独立缺陷或完成率的分母。 [具名回归索引](2026-12-01-regression-index.md)

| 范围               | 仍缺的组合                                                                                                                                                                                                                                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 并发重放与节点故障 | 同一公开幂等输入在 Gateway 重启、租约接管及多次供应商切换交叠时的端到端重放。现有证据分别覆盖公开重复派发、DB 提交后重放、节点恢复或多次切换。 [公开重放](../../tests/integration/adversarial-recovery-cases.ts) · [租约重放](../../tests/integration/ledger-lease-transition-replay.test.ts)                                       |
| 人工核账           | 多个冲突回执同时影响重叠的标识持有者、其中一个 Worker 重启后再次领取的组合仍待验证。现有证据覆盖跨请求双标识冲突、人工驳回前后，以及 Worker 已锁定原回执和即将豁免的顺序。 [跨请求争议](../../tests/integration/ledger-receipt-identity-properties.test.ts)                                                                         |
| 钱包、授信和准入   | 多笔债务、多个到期赠额及消费优先级与跨节点信用争抢的组合。供应商停用与不同准入锁先后交换、Redis 恢复和首个请求同时到达也各只有部分受控顺序。 [信用和赠额](../../tests/integration/ledger-v4.test.ts) · [行锁](../../tests/integration/ledger-concurrency.test.ts) · [Redis 恢复](../../tests/integration/cluster-and-media.test.ts) |
| 价格与金额精度     | 逐路由组合比较带修饰器、外币及字符或小数时长计费的模拟报价、预扣和最终账单。供应商资金 revision 目前验证 int64 越界，尚缺 NUMERIC 上限附近的增长与拒绝。 [模拟报价](../../tests/integration/pricing-simulation.test.ts) · [供应商 revision](../../tests/integration/ledger-state-machine-properties.test.ts)                        |
| 流式使用量         | Responses 终态前的部分 usage 总量与新的正文快照交叠，Gemini 多个互相矛盾的总量尾帧，以及混合缓存报告在客户端中途断开后的真实账单仍待验证。 [计量与终态](../../apps/gateway/src/__test__/protocol-conversion-regressions.test.ts) · [混合缓存](../../tests/integration/stream-mixed-cache-properties.test.ts)                        |
| 四协议请求与转换   | Gemini 其余可接受的 camelCase/snake_case 别名组合，以及三路以上交错工具调用加入多种媒体、多个名称分片时的跨协议等价。 [Gemini 字段](../../packages/protocol/src/__test__/gemini-request-families.test.ts) · [工具片段](../../packages/protocol/src/__test__/stream-conversion.test.ts)                                              |
| 四协议取消和审核   | 真实 PostgreSQL 端到端矩阵仍缺四种入口与多种取消时点、审核故障和第二 Gateway 半开探测的交叉。现有逐笔对账覆盖 Chat 的三个正文取消位置。 [取消与审核](../../tests/integration/adversarial-billing.test.ts)                                                                                                                           |
