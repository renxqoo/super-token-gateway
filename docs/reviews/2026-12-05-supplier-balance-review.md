# 上游账户余额审查

基线为 `c253dd9`，审查对象是当前工作区的上游账户多币种改动。Gateway 持有账户实际状态和账本，Console 决定本地账户页，前端消费两者合并后的管理视图。正常列表路径由 Console 提交当前页 ID，Gateway 在一个 PostgreSQL 语句中读取账户状态和资金。余额查询失败时，Console 通过目录接口单独读取状态，并省略余额。详情与列表复用同一批量接口，单币种查询复用同一账本投影。 [Gateway 契约](../../api-contracts.md#管理面) · [Console 契约](../console-api.md) · [账本查询](../../packages/ledger/src/supplier-funds.ts) · [列表合并](../../apps/console-api/src/routes/admin-upstream.ts)

## 复现与修复

| 触发条件                                   | 观察到的结果                                                                                | 现行判据                                                                                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Console 按一条一页浏览两个供应商账户       | 初始实现仅调用全量目录接口并聚合所有余额。此调用也用于财务回放和目录冲突恢复。              | 实际管理 HTTP 请求交替只发送当前页 ID，空页不读余额。 [HTTP 属性测试](../../tests/integration/console-supplier-balance-properties.test.ts)                                                  |
| Gateway 的目录有账户，但未返回余额         | 实际 Console 路由把缺失字段转换为 `[]`，前端将其显示为「暂无余额」。                        | 余额查询失败后仍能看到目录状态。已登记但无币种的账户返回空集合，未知账户详情返回 404。 [HTTP 属性测试](../../tests/integration/console-supplier-balance-properties.test.ts)                 |
| 强制负向调账在目录与余额两次读取之间提交   | 隔离 PostgreSQL 调度复现调账回执已进入 `RECONCILE_REQUIRED`，列表仍显示 `ACTIVE` 与负余额。 | 成功的批量读取将状态行和余额放入同一语句快照。 [账本查询](../../packages/ledger/src/supplier-funds.ts)                                                                                      |
| 多币种有同优先级活动，或余额尚未读到       | 四个浏览器回归均观测到充值和调账默认填为 USD。名义消费比较也会随币种计价单位改变默认值。    | 多个最高优先级相同的币种或余额未知时需要填写币种。唯一优先币种可预填，已确认空账户默认 USD。 [浏览器属性测试](../../apps/front-admin/src/features/upstream/__test__/accounts-page.test.tsx) |
| 将批量读取注册为内部 POST                  | 三次真实余额读取写入六条不可变审计记录，审计写入成为查询前置条件。                          | 只读 GET 通过真实 HTTP 接收 200 个 ID，拒绝 201 个，读取不产生写操作审计。 [HTTP 属性测试](../../tests/integration/console-supplier-balance-properties.test.ts)                             |
| Gateway 返回结构合法但账户 ID 不匹配的详情 | Console 直接取首条结果并返回 HTTP 200。                                                     | GatewayClient 拒绝未请求的 ID 或重复结果，详情返回 502。 [HTTP 属性测试](../../tests/integration/console-supplier-balance-properties.test.ts)                                               |

## 不变量与反例

每个账本贡献带有 `(account_id, currency)`。投影先按账户和可选币种筛选，再按同一键分组。对任意目标键，先筛选再按键聚合与聚合后取该键等价。证明从空输入开始，逐行加入时，目标键相同就给两边加相同的向量，键不同就不影响两边。根余额贡献为 `(余额, 0, 已用)`，分片贡献为 `(余额, 预占, 已用)`，活动租约的未归并消费贡献为 `(-已用, -已用, +已用)`。同键加法在 PostgreSQL 的精确 `numeric` 上完成，返回整数字符串。账户主键和账户分组保证查询结果每账户最多一条，资金分组保证每个已入账币种最多一条。批量请求重复同一 UUID 或使用不同大小写也只匹配同一主键。 [账本查询](../../packages/ledger/src/supplier-funds.ts) · [HTTP 测试](../../tests/integration/console-supplier-balance-properties.test.ts)

模型使用无界整数和布尔值。Z3 5.5.0 对 6 个反证式返回 `unsat`，分别覆盖可用净额、余额加已用、关闭租约时的归并及释放、预占非负的必要前提、原子调账的快照一致性、只有成功读取才确认空集合。4 个 `sat` 见证覆盖孤立活动租约、合法负余额、跨语句混合快照、跨币种名义金额排序。运行 `uvx --offline --from z3-solver z3 docs/reviews/2026-12-05-supplier-balance-view.smt2`。 [SMT-LIB 模型](2026-12-05-supplier-balance-view.smt2)

**数据库约束反例。** 活动租约只对账户建立外键。独立审查在隔离数据库给一个新账户插入只有 1 原子已用的 JPY 活动租约，未写对应根余额、分片和账簿分录。读取返回余额 −1、预占 −1、已用 1，修复前的守恒审计仍返回 `ok: true`。审计侧修复见[守恒审计续查](#守恒审计续查)。正常写入路径先锁定并预占对应分片，在同一事务中插入租约。证据表明仅凭表约束和现有守恒检查无法证明所有活动租约都有资金来源。该模型依赖正常写入路径和事务提交的原子性。 [迁移外键](../../packages/ledger/src/migrations/0000_billing_accounts.sql) · [租约分配](../../packages/ledger/src/transactional-holds.ts) · [守恒检查](../../packages/ledger/src/conservation.ts)

强制调账的快照性质只约束同一原子状态转换的观察。账户可能因其他币种、旧操作或显式状态变更处于待核账，不能从一个币种的余额单独推断账户状态。租约关闭可释放尚未使用的容量，余额和已用保持不变，预占相应减少。并非所有预占都会在一次关闭中释放，未终结请求所需的预占仍有独立归属。 [租约关闭](../../packages/ledger/src/leases.ts) · [延迟结算测试](../../tests/integration/ledger-deferred-settlement.test.ts)

## 历史修复性质

供应商资金修复 `e930796` 的既有回归现在额外覆盖批量查询。在充值和调账两条补资路径上，部分补资后拒绝扣减的事实会反映为本币种的负余额，补足后允许扣到零。另一账户的同币种和本账户另一币种均保持各自金额，且超过 JavaScript 安全整数的原子值精确返回。延迟结算的用例另外核对租约仍活动与关闭归并后的余额视图。 [供应商资金测试](../../tests/integration/ledger-supplier-funding-properties.test.ts) · [延迟结算测试](../../tests/integration/ledger-deferred-settlement.test.ts)

协议历史回归覆盖两个原先只有单一输入的症状。对于 `b7c05c0`，核对多条 Chat 助手历史在正文可空时仍可累加拒绝文本的 Unicode 码点。对于 `e69f867`，从 Chat 转换和 Responses 原生两条路径检查正文重写后的引用，跨等长替换、不同长度和非 BMP 字符。正文不变时保留原引用。 [拒绝文本计量](../../apps/gateway/src/__test__/official-protocol-json.test.ts) · [引用偏移](../../apps/gateway/src/__test__/protocol-wire-fidelity.test.ts)

隔离副本加载 `b7c05c0` 父提交的计量函数时，四个非空拒绝用例因漏计失败，空字符串用例通过。移除现行代码中重写后清除引用的一行，六个正文变化用例因旧引用仍存在而失败，两个正文不变的对照用例通过。

按 `git log HEAD --regexp-ignore-case --grep='fix\|regression'` 扫描得到 81 个候选提交。检查基线审查文档时，有 75 个候选的短 SHA 已在现有报告出现，余下的证据入口补录在[历史追溯](2026-12-01-gateway-history.md)。这一计数还包含合并和纯文档提交，且可能漏掉未在标题标出修复的提交。基线中 191 个测试文件内的 773 行 `symptom:` 是可复核入口。原有逐项索引固定于较早版本，共 417 条。提交、症状、测试性质和测试样例之间存在多对多关系。 [历史索引](2026-12-01-regression-index.md)

## 守恒审计续查

在隔离 PostgreSQL 中，将活动供应商租约写入没有分片的币种，旧审计返回 HTTP 200。把真实预扣的分片键改为未知币种，并移走原键的预占后，旧审计同样漏报，包括零额请求。若把请求绑到有效的 USD 活动租约，再只改该请求供应商明细的账户、币种或分片之一，旧审计也返回成功。其租约状态检查没有核对分片键。 [真实 HTTP 与账本回归](../../tests/integration/ledger-conservation-properties.test.ts)

现在分片、未绑定租约的有效预扣、活动租约三路都贡献分片键。对任何合法键，分片主键保证分片侧最多一行，两个预扣来源分别先按键分组。两个全外连接因此得到三个键集合的并集，每键一行。同键两类来源的金额相加，缺失分片即使金额为零也记为异常。租约绑定检查仅作用于开放客户请求下仍未决的供应商明细。客户已结算或只释放了客户侧时，未绑定租约的 `UNKNOWN` 供应商明细仍参与分片核算。按此口径验证了正常的同分片换路及客户终态下保留的上游预扣。 [审计实现](../../packages/ledger/src/conservation.ts) · [同分片换路](../../tests/integration/ledger-lease-recovery.test.ts) · [终态下的上游预扣](../../tests/integration/routing-failover-retention-properties.test.ts)

模型的前 12 项判定以单个分片键和单个租约绑定作为抽象，使用任意非负金额和布尔条件。Z3 5.5.0 返回 9 项 `unsat` 和 3 个 `sat` 见证。其中原有表约束允许无资金分片或跨分片的存量记录，现行审计会报告这两类记录。模型还核对了供应商确认金额与差额精确相抵，以及相差一个原子仍无法确认。运行 `uvx --offline --from z3-solver z3 docs/reviews/2026-12-05-supplier-reservation-audit.smt2`。 [审计和差额模型](2026-12-05-supplier-reservation-audit.smt2)

两条历史回归继续扩展。计价修复 `a307811` 覆盖双侧价卡、三种计费步长、整倍数两侧及 `2^53`、`2^63` 和 `10^37` 量级。校验实测可见量、计量舍入和最终费用分别精确，父提交的计价器使三个新增参数化用例全部失败。供应商差额处理 `9d30729` 覆盖零成本、上下调、分次修正、重复提交和确认后的新增调整，分别核对对账项状态及实际余额。隔离副本去除差额校验后，五个场景会在差额未补齐时错误通过确认。 [高精度计价](../../packages/kernel/src/__test__/pricing-output-properties.test.ts) · [供应商差额确认](../../tests/integration/ledger-supplier-overrun.test.ts)

## 租约额度与到期清扫

隔离库用正常准入建立两笔仍开放的请求，并在同一租约提交第三笔真实结算，让 `spent_atoms` 保留未归并支出。只改一笔开放预扣后，两个金额各自不超限，合计比活动租约 `remaining_atoms` 多 1 原子，旧审计在钱包和供应商两侧均报告通过。活动钱包租约错绑其他钱包，以及指向不存在的资金批次，也能避开原有部分检查。 [金额、归属与超时回归](../../tests/integration/ledger-conservation-properties.test.ts)

审计在同一快照内按租约 ID 汇总正确绑定的开放预扣，并将延迟支出与剩余额度分开。绑定异常仍按请求计数，额度异常按租约计数。合法结算若实际支出不大于本次释放的预扣，剩余租约额度与其他请求预扣的差额不会变小。租约额度与清扫的七项判定给出四项 `unsat` 和三个 `sat` 见证。三个反例分别是独立请求可合计超额、延迟支出掩盖超额、将负剩余额截成零仍留下未覆盖预扣。 [守恒实现](../../packages/ledger/src/conservation.ts) · [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)

将同一钱包内 15 原子的预占从原批次挪到另一批次，钱包账面金额、预占总额和两批次各自的发行等式都成立。旧审计对 `HELD`、`UNKNOWN` 两种请求仍报告通过。现在按钱包及批次汇总直接预扣、活动租约剩余分配和延迟支出，与物理预占逐批次核对，无资金来源的批次和缺失批次都计入异常。同一批次内，两笔直接预扣也能以相反的分配误差抵消。因此再按请求核对批次分配之和等于预扣减去授信。Z3 证明任何正金额的错移都会在两个批次或两笔请求上显现，并给出合计仍相等的见证。完整审计模型给出 15 项 `unsat` 和 8 个 `sat` 见证。 [批次及请求回归](../../tests/integration/ledger-conservation-properties.test.ts) · [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)

独立复审通过真实 HTTP 确认，追加一个缺失金额的批次分配时，旧审计仍返回成功。无效批次 UUID 会让 SQL 类型转换中断并丢弃审计计数。将金额 `9007199254740993` 改为 JSON 数字后，JavaScript 读取时少了 1 原子，释放预扣后该原子仍留在预占中。现在审计先验证活动分配使用规范 UUID 和整数字符串，再汇总有效金额。回归逐条引入字段缺失、无效或非规范 UUID、非整数字符串和 JSON 数字，核对每条异常都独立计数。带无效分配的活动钱包租约也可使到期清扫抛错，修复后保留原预扣和租约，后续健康租约仍可关闭。 [批次分配输入和清扫回归](../../tests/integration/ledger-conservation-properties.test.ts)

Worker 先清扫过期预扣，再关闭过期租约。关闭时锁定并校验全部关联预扣；早期超时清扫仅校验当笔预扣及其真实资金来源，现已统一升级为整租约与共享预占全量校验（见[共享租约全量核验、缺明细审计与核账防卡死](#共享租约全量核验缺明细审计与核账防卡死)）。拆解有资金承接的一笔预扣时，租约剩余额度与其余预扣之差保持不变。预扣清扫使用 NOWAIT 锁定租约和资金分片或批次，钱包与供应商任一侧失败会撤回同一事务的改动。关闭路径先核对仍关联的预扣及真实批次或分片，超额、错绑或缺失时保留原记录。每侧过期租约按实际时间戳和 UUID 排序，满批碰到跳过的旧租约时从后续键继续。有限到期集合内，扫描经过末尾后回头检查早先跳过的租约。过期预扣也跨批保留扫描位置。200 条较早的异常请求曾使正常请求始终无法转换，现行回归验证有资金的后续请求仍可转为待核。回归以批大小 1 核对跨批前进，并包含两个租约到期时间相同的情形。 [租约与资金锁](../../packages/ledger/src/leases.ts) · [租约关闭](../../packages/ledger/src/lease-closure.ts) · [Worker 预扣清扫](../../packages/ledger/src/hold-transitions.ts) · [到期批次](../../packages/ledger/src/lease-manager.ts)

## 直接预扣释放、结算和批次到期时间

隔离库复现了直接释放成功后仍残留预占，以及批次归属不符时结算改变无关资金或中断同批请求。释放与结算共用分配解析及资金检查。先核对分配金额等于预扣减去授信，再读取锁内钱包及批次，核对授信、归属和每个批次的合计。结算在验证该条请求后才拆解租约，同批正常请求仍能结算。用例还检查修正持久化分配后可以正常重试与重放。 [释放、结算和重放回归](../../tests/integration/ledger-wallet-claim-funding-properties.test.ts)

直接结算会读取开放预扣和待拆租约实际引用的零额批次，保留有效的历史零额分配。批量关闭闲置租约与逐笔关闭使用相同的金额字符串和批次 UUID 约束。测试在同批放入两笔已预热的现金租约，确认合法租约关闭、金额被误存为 JSON 数字的租约保持活动。 [历史分配和闲置租约回归](../../tests/integration/ledger-wallet-claim-funding-properties.test.ts)

超时拆解后的租约到期信息取自同一事务中已经锁定的资金批次。批次缺失缓存到期字段曾导致 Worker 抛出 `Invalid Date`。现金与赠额回归分别核对永久批次和有限有效期批次的重建结果。 [租约拆解](../../packages/ledger/src/leases.ts)

SMT 增加了三个判定。分别校验同一批次的两条分配可能放过合计超额。按该批次合计校验时，每次扣减后的预占都非负。已分别核对实有金额和授信的情况下，两类余额扣减均保持非负且扣减总额等于原预扣。完整模型给出 17 项 `unsat` 和 9 个 `sat` 见证。模型的金额约束只覆盖单条请求及锁定时余额，钱包批次所有在途请求的完整归属仍由守恒审计检查。 [审计及资金模型](2026-12-05-supplier-reservation-audit.smt2)

## 换路资金与租约通知

真实预扣的批次分配少 1 原子时，旧换模型与同模型追加预扣都返回成功。现行换路在持有钱包和批次锁时校验已有资金，失败后保留原模型、预扣与供应商尝试。修正后用同一个候补尝试 ID 可重试。 [换路预扣回归](../../tests/integration/ledger-switch-reservation-properties.test.ts)

供应商租约拆解复用账户、币种、分片和额度检查。单笔和批量结果不明换路均验证原分片的物理预占，涵盖首次换路已解绑租约后的再次换路。隔离库对比了额度不足、分片账面资金不足和分片归属错误，同批健康请求仍会完成。已确认失败的单笔换路只有在旧分片承接原预扣时才释放这笔金额。 [供应商资金检查](../../packages/ledger/src/supplier-reservations.ts) · [批量换路](../../packages/ledger/src/supplier-switch-queues.ts)

连续两次跨供应商换路时，数据库钱包租约持续有效。旧代码在第二次换路完成后退休了本地钱包租约，账面可用资金为零时，新的 200 原子请求因而被拒绝。现行成功通知与实际绑定一致。回归对比第一次和第二次换路后的相同准入条件。新增四个 SMT 判定给出三项 `unsat` 和一个 `sat` 见证，分别覆盖追加预扣、确认失败与结果不明时的释放规则、单笔租约脱离的资金承接及额度正常而分片预占不足的案例。 [换路回归](../../tests/integration/ledger-switch-reservation-properties.test.ts) · [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)

## 租约结算、到期和定价证据

单批次 SQL 和拆分批次租约结算均曾在钱包批次或供应商分片少 1 原子、或供应商尝试指向其他分片时入账。新增数据库谓词在锁定请求与双方租约后检查持久化预扣、资金归属和预占，覆盖已入账待归并支出。结算所需的原预扣必须由租约剩余额度承担。已入账支出留在物理预占之内。回归让实际结算落在剩余额度以内，同时使原预扣超出剩余 1 原子，确认不会借用待归并支出。修正资金后同一请求可结算并重放。 [数据库迁移](../../packages/ledger/src/migrations/0032_leased_settlement_funding.sql) · [租约结算回归](../../tests/integration/ledger-lease-expiry-settlement-properties.test.ts)

受控交错让待结算请求在钱包租约有效时阻塞于供应商租约，恢复前钱包租约到期。资金校验使用锁定双方租约后的数据库时间，过期请求使用直接结算，允许 Worker 关闭旧租约。在已有活动预扣和待归并支出的数据库上验证了迁移与后续重放。终态折扣显式为 `null` 时，两条租约结算路径都保存该值，省略时继承预扣值。 [到期、迁移和折扣回归](../../tests/integration/ledger-lease-expiry-settlement-properties.test.ts)

新增的一项 `unsat` 判定证明合法扣款从剩余额度转入待归并支出时，租约对物理预占的需求保持不变。三个 `sat` 见证分别覆盖实际金额能扣但原预扣超额、锁等待跨过到期时间、两份各自足额的租约合计超过共享分片预占。迁移 `2026120505` 把单份租约的资金来源纳入结算校验。第三个见证当时由全局守恒审计检出，后续已纳入共享分片结算校验。 [SMT 模型](2026-12-05-supplier-reservation-audit.smt2) · [守恒审计](../../packages/ledger/src/conservation.ts)

## 共享供应商分片

两份活动租约各需 80 原子，分片预占 159 原子时，旧清扫关闭其中一份后留下 79 原子承接另一份。租约快速结算、拆分结算和转直接结算也曾在同类不足时入账。现在按账户、币种和分片汇总活动租约的剩余额度与待归并支出，已过期且待关闭的租约继续占用分片额度。汇总使用既有部分索引。快速结算在一个数据库快照中读取分片和租约合计。归并、释放、直接结算、换路、标记结果不明及人工核销在锁定分片后读取合计。 [聚合迁移](../../packages/ledger/src/migrations/0033_shared_supplier_lease_reserves.sql) · [分片回归](../../tests/integration/ledger-shared-supplier-reservations.test.ts)

直接释放或扣款使用扣除活动租约合计后的预占。Z3 的三项 `unsat` 结果证明，按该上限扣减会保留租约预占，归并时以相同金额减少物理预占和租约义务会保持两者差额，脱离租约时租约义务减少的金额等于直接预扣增加的金额。独立复审的隔离数据库计划中，4 万条其他范围或已关闭的租约未进入目标分片的汇总，目标查询通过索引取出两个活动租约。 [资金核验](../../packages/ledger/src/supplier-reservations.ts) · [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)

一个 `sat` 见证给出同分片两笔直接预扣各 40 原子但非租约预占只有 79 原子的情况。旧逐笔检查都能通过。迁移 `2026120602` 将同分片全部直接预扣纳入运行时校验，包含客户侧已经结束的未决供应商尝试。部分 GIN 索引用于筛选相关账户、币种及分片，确认原始条目属于同一键后才汇总。 [直接预扣迁移](../../packages/ledger/src/migrations/0034_shared_supplier_direct_reserves.sql) · [分片回归](../../tests/integration/ledger-shared-supplier-reservations.test.ts)

在 PostgreSQL 17 的隔离查询计划中，4 万条其他范围或已退出直接预扣的记录未进入目标分片汇总。位图索引扫描选出三条候选，逐尝试核对后有两条参与汇总，合计 80 原子。相邻分片的同批查询返回 0。 [资金核验查询](../../packages/ledger/src/supplier-reservations.ts)

设分片预占为 `R`，活动租约义务为 `L`，直接预扣为 `D`。新增两项 `unsat` 判定。在 `R ≥ L + D` 下，直接扣减同时减少 `R` 和 `D`，归并则将仍开放的预扣从 `L` 等额转入 `D`，并等额扣减 `R` 和已关闭的租约义务。两个转换均保留覆盖关系。另有一项 `sat` 见证表明，忽略客户已关闭但供应商仍未决的尝试会掩盖缺口。 [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)

## 供应商审计字段边界

同一个分片以整数 JSON 数字、带小数尾零的整数值或规范整数字符串存储时，直接预扣和租约预扣统一按整数键审计。未决尝试中的无效字段会计入审计结果。无效状态或缺失归属按请求计，已知分片上的直接预扣金额异常按分片计。租约归属异常与超额分开判定，归属正确的有效预扣始终纳入租约合计。租约结算保存的历史 `HELD` 明细随客户 `SETTLED` 记录退出预扣核对。其他客户终态下仍绑定租约的未决或状态不明尝试会触发绑定异常。 [守恒审计](../../packages/ledger/src/conservation.ts) · [集成回归](../../tests/integration/ledger-conservation-properties.test.ts)

在含 21 万条合成记录的隔离 PostgreSQL 表中，终态过滤变更使供应商尝试子查询耗时从约 70 毫秒增至 123 毫秒，并使两条终态绑定异常进入汇总。 [审计查询](../../packages/ledger/src/conservation.ts)

新增两项 `unsat` 判定，覆盖同值分片表示的键一致性和有效预扣合计的单调性。两项 `sat` 见证分别给出同请求的无效尝试掩盖租约超额，以及分片金额平衡却仍有客户终态的未决尝试绑在租约上的情形。具体 JSON 解析及计数由 PostgreSQL 集成回归验证。 [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)

## 资金执行的分片精度

数据库保存的高精度非整数分片在 JavaScript 中可能读成整数。释放、结算、换路、核销和租约关闭现在从持久化 JSON 文本读取分片，按原始数字校验整数值，再用已校验的分片和金额执行扣减。仅更新状态或客户资金时，仍会保留供应商分片的异常原值。集成回归覆盖直接路径、租约结算回退、租约拆解和整数值小数修复后的成功重试。 [资金解码和校验](../../packages/ledger/src/supplier-reservations.ts) · [分片回归](../../tests/integration/ledger-shared-supplier-reservations.test.ts) · [租约回归](../../tests/integration/ledger-lease-expiry-settlement-properties.test.ts)

迁移 `2026120603` 让两条租约结算路径按 JSONB 数值匹配合法分片。单批次和拆分批次用例用 `3.0` 这类已保存的整数值确认结算后租约保持绑定，剩余额度准确扣减。另在隔离 PostgreSQL 上核对了 16 个分片各 6 种表示，共 96 种。 [租约分片迁移](../../packages/ledger/src/migrations/0035_exact_leased_supplier_cell.sql)

SMT 的 `sat` 见证展示了 JavaScript 解码后的分片整数与存储值不等时，单看分片范围仍能通过的情况。对应的 `unsat` 判定验证精确相等条件可以排除该差异。实际 JSON 舍入和数据库的原值保留由集成测试验证。 [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)

## 幂等重放与同额重绑

账本重放沿用原请求标识和状态，从首笔供应商尝试的 JSONB 分片原值取得整数。分片缺失或异常时，成功重放的 `supplier_cell` 为 `null`。集成测试核对规范整数字符串、整数值小数、精确非整数、缺失字段及同键不同指纹。 [重放读取](../../packages/ledger/src/transactional-hold-state.ts) · [重放回归](../../tests/integration/ledger-shared-supplier-reservations.test.ts)

同账户同额重绑的单笔和批量入口共用原资金校验。在请求锁内核对已绑定租约的账户、币种、分片和当笔所需额度，锁定原分片后再查全部活动租约及直接预扣的合计。测试在分片锁释放前分别提交缺口和修复，验证换路读取锁定后的结果。异常请求保持原尝试，批次中其他健康请求继续。新 SMT 的 `sat` 见证给出单笔金额能够承接而同分片合计不足的情形，`unsat` 判定验证足额分片上的等额重绑保持合计覆盖关系。 [重绑校验](../../packages/ledger/src/supplier-switch.ts) · [换路回归](../../tests/integration/ledger-switch-reservation-properties.test.ts) · [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)

## 共享租约额度和异常清扫

同额重绑在供应商租约行锁内核对关联的全部开放预扣，阻止租约在各笔预扣单独足额、合计超额时继续派发。该行锁与准入使用的 `KEY SHARE` 互斥，回归验证重绑等待后能观察刚提交的同租约预扣。迁移 `2026120604` 为租约归属查询建立部分索引。异常供应商明细使当笔校验失败，过期清扫随后可关闭健康租约。 [租约归属查询](../../packages/ledger/src/supplier-reservations.ts) · [迁移](../../packages/ledger/src/migrations/0036_open_supplier_lease_claims.sql) · [重绑回归](../../tests/integration/ledger-switch-reservation-properties.test.ts) · [清扫回归](../../tests/integration/ledger-shared-supplier-reservations.test.ts)

PostgreSQL 对含 12 万条无关记录的合成表使用部分索引查找目标租约，只返回两条开放预扣。单批次租约结算、拆分租约结算和直接结算都验证了含空供应商明细的请求保留预扣、同批健康请求正常入账。 [结算回归](../../tests/integration/ledger-lease-expiry-settlement-properties.test.ts)

SMT 给出物理分片仍足额而共享租约本身超额的反例，并证明已通过合计额度校验的等额重绑保留该额度约束。Gateway 滚动重启和 Worker 领导权接管通过实际服务入口验证。 [SMT 模型](2026-12-05-supplier-reservation-audit.smt2) · [Gateway 重放](../../tests/integration/gateway-billing-restart-replay-properties.test.ts) · [Worker 接管](../../tests/integration/ledger-receipt-identity-properties.test.ts)

## 共享租约全量核验、缺明细审计与核账防卡死

在隔离 PostgreSQL 中通过公开账本和 Worker 入口复现了四类账务缺陷，并在架构数据流与双独立只读审查中进一步检出 SQL 三值 `NULL` 绕过、两处锁序反转死锁、共享钱包/批次与授信全量校验缺口、延迟消费归并缺失归属校验、直接换路放过畸形兄弟尝试态及核账元数据边界漏洞，全部以先红后绿的属性测试锁定。

1. **异常回执与畸形豁免卡死 Worker 队列。** 当较早的 `UNKNOWN` 预扣含 `null` 供应商明细、缺失 `account_id`、批次分配不足、`supplier_pricing_snapshot: null` 或畸形 `customer_price_adjustment` 时，旧实现在保存点外或未被捕获处抛错，Worker 每轮重复选中同一条回执并失败，排在其后的健康回执始终滞留 `PENDING`；`releaseHold(..., "CUSTOMER")` 在 `supplier_holds` 含 `null` 时也会抛出 `TypeError`。同时，豁免查询在 `WHERE` 子句中直接执行 `::uuid` / `::numeric` 转换，畸形 `attempt_id` 会触发 `22P02` 崩溃，且锁后预算/策略未命中曾返回 `empty` 提前中止其他币种豁免。现行实现在 `settleAuthorizedCustomer` 中校验快照对象与价卡调整字段，让尝试识别与解码对 `null` 及非字符串字段安全，并在 `processReceipt` 保存点内将 `HoldFundingError` 与约束/转换异常（`22003`、`23514`、`23503`、`22P02`、`23505`）统一转为 `REVIEW`（记录精确原因码），健康回执继续推进；修复持久化记录并执行人工 `RESUME` 后原回执可正常 `APPLIED`。`applyWaiver` 改用 `LATERAL CASE` 安全转换字段、校验 `attempt_id` UUID、在锁后未命中或异常时返回 `skip` 并推进持久化扫描游标，不再阻塞后续健康豁免。 [核账处理](../../packages/ledger/src/reconciliation-evidence.ts) · [Worker 核账回归](../../tests/integration/ledger-receipt-identity-properties.test.ts)
2. **共享租约超额与 SQL 三值 `NULL` 绕过。** 旧 `funded_leased_settlements`、直接结算回退、`detachHoldFromLeaseTx` 及批量结果不明换路仅核对当笔预扣不大于租约剩余额度，同租约两笔开放预扣合计超过 `remaining_atoms` 时，单笔扣款会剥夺同租约另一笔开放预扣的资金覆盖；`commit_leased_batch` 原使用 `FOR NO KEY UPDATE` 锁租约，未与 `acquire_leased_holds` 的 `FOR KEY SHARE` 互斥；此外双独立审查发现在 `supplier_lease_hold_claims.valid_pending` 中未对 `THEN` 分支做 `coalesce(..., false)` 时，同租约兄弟预扣若缺 `account_id`/`currency`/`cell`/`held_atoms` 会产生 SQL `NULL` 并被 `bool_and` 忽略，从而绕过校验。迁移 `2026120605` 增加部分索引 `billing_holds_open_wallet_lease_idx` 与 `billing_holds_open_direct_wallet_idx`，重建 `funded_leased_settlements` 统一以 `coalesce(..., false)` 封堵三值 `NULL`、在双侧租约 `FOR UPDATE` 锁内汇总校验全部关联开放预扣及共享钱包/批次/分片义务，并将 `commit_leased_batch` 租约锁升级为 `FOR UPDATE`。直接换路同步要求 `allSupplierAttemptsKnown`，拦截含非法 `state` 兄弟尝试的预扣。在含 5 万条记录的隔离 PostgreSQL 表中，`EXPLAIN (ANALYZE, BUFFERS)` 确认开放钱包租约查询使用 `billing_holds_open_wallet_lease_idx` 索引扫描（`shared hit=2`，耗时 0.005 ms）。 [共享租约迁移](../../packages/ledger/src/migrations/0037_shared_lease_budget_funding.sql) · [共享租约结算回归](../../tests/integration/ledger-shared-lease-settlement-properties.test.ts) · [换路回归](../../tests/integration/ledger-switch-reservation-properties.test.ts)
3. **开放请求缺失有效供应商明细绕过审计并触发租约误释放。** 当 `HELD` 或绑定供应商租约的开放请求不含任何 `HELD`/`UNKNOWN` 供应商尝试（空数组、全 `RELEASED`、全 `SETTLED` 或 `HELD` 请求仅剩 `UNKNOWN` 尝试）时，旧 `auditConservation` 返回 `ok: true`，旧 `readSupplierLeaseClaim` 返回 `0n` 导致 `closeSupplierLease` 释放全部供应商预扣而请求仍留 `HELD`。现行 `readSupplierLeaseClaim` 要求每条绑定供应商租约的开放请求至少存在一条未决尝试且 `HELD` 请求至少存在一条 `HELD` 尝试；`auditConservation` 同步标记无 `HELD` 尝试的开放 `HELD` 请求、空明细的开放 `UNKNOWN` 请求、绑定供应商租约却缺少有效未决尝试的开放请求，以及绑定钱包租约却携带非零授信、非空 `lot_allocations` 或币种不符的开放请求（同时保留未绑定租约 `UNKNOWN` 请求在人工核销完供应商尝试后的合法对照）。 [守恒审计](../../packages/ledger/src/conservation.ts) · [供应商校验](../../packages/ledger/src/supplier-reservations.ts) · [开放预扣审计回归](../../tests/integration/ledger-conservation-open-hold-properties.test.ts)
4. **主动转待核、共享钱包/批次预占、延迟消费归并与全局无环锁序重构。** 根因包括：`detachHoldFromLeaseTx` 曾以可选开关控制物理资金核验导致 `markUnknown` 跳过校验且未从锁内批次刷新缺失缓存的 `expires_at_ms`；钱包侧各路径仅检查单条租约或单笔预扣，未汇总同钱包全部活动租约与直接开放预扣对 `wallets.reserved_atoms`、`wallets.credit_reserved_atoms` 和共享 `wallet_lots.reserved_atoms` 的总需求；`flushActiveWalletLeaseSpendTx` 未核对 `wallet_id` 归属与受影响行数；且存在两条锁序反转环（`api_keys` 与 `wallet_leases`/`supplier_leases`，以及 `releaseHoldInTx` 中的 `supplier_cells` 与 `api_keys`/`wallets`/`wallet_lots`）。现行重构彻底删除可选开关 `lockSupplierReserve`，拆出独立的 [租约关闭模块](../../packages/ledger/src/lease-closure.ts)，新增 `readWalletReserves` 与 `walletBacksSharedReservation` 对称补齐钱包/批次/授信共享预占校验，加固 `flushActiveWalletLeaseSpendTx` 的归属与行级预占核验，并将这些账本资金事务的九类行锁收敛至单一严格全序（`billing_holds → api_keys → wallet_leases → supplier_leases → wallets → wallet_lots → upstream_accounts → supplier_root_balances → supplier_cells`）。 [租约拆解与资金核验](../../packages/ledger/src/leases.ts) · [租约关闭](../../packages/ledger/src/lease-closure.ts) · [释放与清扫](../../packages/ledger/src/hold-transitions.ts) · [单笔换路](../../packages/ledger/src/supplier-switch.ts) · [钱包资金回归](../../tests/integration/ledger-wallet-claim-funding-properties.test.ts) · [共享钱包预占回归](../../tests/integration/ledger-shared-wallet-reservations.test.ts)

SMT-LIB 模型共新增 16 项判定（9 项 `unsat` 定理与 7 项 `sat` 反例），覆盖共享租约单笔校验剥夺同租约预扣、整租约结算与拆解保覆盖、缺有效供应商尝试在旧审计下漏报与新审计/关闭拦截、拆解跳过批次校验与正授信破坏平衡、共享钱包批次与授信预占保护、SQL 三值 `bool_and(NULL)` 绕过与 `coalesce(..., false)` 封堵、失败旧回执阻塞队列与转入复核后的按键序选择活性，以及所列九种资金行锁在给定排序下的无环性。核账回执与豁免预算等未列出的锁不在该判定内。Z3 5.5.0 对完整模型共返回 40 项 `unsat` 与 27 项 `sat` 见证。运行 `uvx --offline --from z3-solver z3 docs/reviews/2026-12-05-supplier-reservation-audit.smt2`。 [SMT 模型](2026-12-05-supplier-reservation-audit.smt2)
