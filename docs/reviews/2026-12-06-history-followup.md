# 历史缺陷追溯与资金、响应数据流复审

本轮基线为 `8f70039` 可达的 193 个提交及开始时的 `@gateway/ai` 工作区。逐条记录以真实父提交差异、历史见证和现行入口为依据。

## 钱包租约资金归属

租约绑定的开放预扣从租约获得批次资金。预扣应属于该租约的钱包，独立批次分配必须为空，授信占用必须为零。钱包与租约的币种必须一致。原有守恒审计会报告其中的归属冲突，但隔离数据库中的四个公开入口仍会接受冲突。租约结算与直接结算产生账单，转待核覆盖原分配，过期清扫关闭租约并重写预扣的归属。

结算、租约拆解和关闭使用同一个数据库谓词检查开放预扣的资金归属。钱包和租约的币种在实际钱包行与租约行稳定后核对。发现冲突时保留开放预扣和租约，修复持久化归属后原操作可以重试。迁移保留已应用版本及其校验和。 [资金回归](../../tests/integration/ledger-shared-wallet-reservations.test.ts)

## Responses 请求的完成契约

当前 Responses 生成支持一元响应与 SSE，异步任务生命周期由视频接口提供。旧后台 Responses 生命周期已经退役。`background: true` 的正常上游响应可能只确认任务排队，Gateway 曾在取得预扣并派发后返回错误或截断。现在在预扣与派发前拒绝开启后台生成，省略字段或显式 `false` 保持同步生成。 [入口回归](../../apps/gateway/src/__test__/proxy-response.test.ts)

## 修复的反例

| 历史提交             | 复现与修复                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `c9e0cc9`、`fdc4ea0` | 两个 `prompt` 曾通过入站校验，末值用于计量，两个值仍会转发。转录与翻译在预扣前拒绝重复的 `prompt`、`input` 和 `stream`。曾被同时接受的 `stream=false` 与 `stream=true` 会让 Gateway 选择流式响应，却仍把两值转发。相同值、不同值和反向顺序都拒绝，单值和可重复文件字段保留。 [入口回归](../../apps/gateway/src/__test__/multipart.test.ts)                                   |
| `99fd7b3`            | 已退役的后台 Responses 参数曾触发出站调用和待核预扣。现在按同步完成契约在入站拒绝。 [入口回归](../../apps/gateway/src/__test__/proxy-response.test.ts)                                                                                                                                                                                                                       |
| `f8ad84a`            | 原生 SSE 遇到空 EOF 或只有心跳的 EOF，曾先交付空响应并失去换路机会。允许歧义重试且还有候选时，先判断首个业务事件，换路保留主路供应商待核记录。已收到正文、未授权或到达尝试上限均不换路。 [真实 HTTP 与账本回归](../../tests/integration/stream-prelude-failover.test.ts)                                                                                                     |
| `8f70039`            | 独立分片与租约资金冲突，或钱包和租约币种不一致时，四条操作路径曾改写状态。8 个真实 PostgreSQL 回归先失败，修复后检查拒绝、副作用和修复数据后的重试。 [资金回归](../../tests/integration/ledger-shared-wallet-reservations.test.ts)                                                                                                                                           |
| `caf4f05`            | 管理端和客户门户的日图只保留最后 90 天的曲线，区间合计仍含更早的数据。两端共享 Kernel 日期分桶，保留真实数据点，最多补 90 个零桶。89、90、91、366、730 天的浏览器回归检查首尾两点及合计。 [管理端](../../apps/front-admin/src/features/overview/__test__/timeseries-chart.test.tsx) [客户门户](../../apps/front-client/src/components/display/__test__/usage-chart.test.tsx) |
| `f87eaf5`            | 向耐久 CLI 的父进程发送 SIGINT 或 SIGTERM 后，退出时曾留下子进程、数据库和临时目录。显式接管信号后取消前台工作，再清理脚本拥有的资源，保留对应退出码。 [进程与数据库回归](../../tests/integration/durability-interruption.test.ts)                                                                                                                                           |
| `f8ad84a` 数据流复审 | 带错误规则的 SSE 中，首个有效帧和后续数据落在同一个大读块时曾返回 502。前置预算现在限制被检查的字节前缀，原始读块完整交给流转发。按整块、首帧内拆分、首帧后拆分和缓冲读取验证。 [入口回归](../../apps/gateway/src/__test__/proxy-response.test.ts)                                                                                                                           |

## 补齐的历史性质

- 二进制完整性。声明长度与分块传输分别验证完整音频的结算，以及三个不同位置断开的待核和零扣费。 [真实 HTTP 回归](../../tests/integration/upstream-response-format.test.ts)
- 就绪请求合并。同一轮的成功和失败结果在不同读写突发比例和请求次序下共用探针，缓存到期后再探测，停止接收请求时就绪降级。 [集成回归](../../tests/integration/cluster-and-media.test.ts)
- Console 渠道确认。11 类无效回执均保持失败状态及同步版本，后续可重试。 [集成回归](../../tests/integration/console-channel-binding-cases.ts)
- 云凭证。Azure、Bedrock、Vertex 的有效凭证可以新建及换密，无效凭证拒绝并保持管理目录原状态。 [真实管理入口](../../tests/integration/provider-preflight.test.ts)
- Vertex 刷新。两份服务账号凭证相互隔离，在过期前 60 秒的边界缓存或合并不同数量的并发刷新。用各凭证 JWT 签名和返回令牌独立确认。 [运行时回归](../../packages/runtime/src/__test__/cloud-auth.test.ts)
- Bedrock 签名。跨区域、路径编码和会话配置验证，查询参数重排保持签名，修改补签字段会改变签名。 [签名回归](../../packages/runtime/src/__test__/cloud-auth.test.ts)
- 默认拨号限制。以两个真实 TCP 地址阻塞 TLS 握手，比较 17 和 20 个竞争请求。单目标最多 16 个握手，另一目标仍可连接，取消后补入一个等待连接。 [传输回归](../../packages/runtime/src/__test__/transport-properties.test.ts)
- 热钱包资金。不同资金余量、预扣和并发量下，核对实际放行数、双侧余额及 Outbox，保留 100 并发的历史见证。 [账本回归](../../tests/integration/ledger-settlement.test.ts)
- 本地小时。两端在纽约时区中实测普通、跳时和回拨日期的 24、23、25 个物理小时桶，验证午夜补零以及对应时区偏移与数值。 [管理端](../../apps/front-admin/src/features/overview/__test__/timeseries-chart.test.tsx) [客户门户](../../apps/front-client/src/components/display/__test__/usage-chart.test.tsx)
- Console Playground 迁移。历史摘要有效时验证单进程及并发迁移收敛，摘要错误或历史前缀缺失时验证所有迁移都拒绝且历史不变。 [迁移回归](../../tests/integration/console-api-sync-recovery.test.ts)

## 形式化检查的边界

[Z3 模型](2026-12-06-history-invariants.smt2)包含五个旧行为反例和十个反例不存在的断言。单值 multipart 使用状态转移，第一次出现进入已识别状态，任意后续非目标字段维持状态，再次出现进入拒绝态。钱包模型在锁内读到实际币种且使用旧预扣快照的前提下验证归属门禁。SSE 模型覆盖 Gateway 选择交付或换路前的控制条件，它也证明在累积前缀预算内结束的首帧不会因读块划分失效。实际读流分帧、客户预扣和两侧供应商状态由入口及 HTTP 集成验证。日期模型对任意一个补零操作证明真实点数值不变，因此任意次数补零也保持该性质。模型采用整数日序，浏览器测试覆盖日期转换和绘图。

## 尚未扩展的固定样例

[逐提交台账](2026-12-06-history-commits.md)标记了固定样例、有限枚举、生成式证据和退役行为。续查结果见下方。半小时和四分之一小时时区已覆盖分桶与本地起点，浏览器端到端场景仍以纽约时区为限。仍适用的固定样例保留其原验证入口。外部 Provider 的线上行为、进程被 SIGKILL 时的 CLI 主动清理和任意部署调度超出上述模型前提。

## 实际验证

- Gateway 的类型、Lint、格式和 OpenAPI 门禁通过。单元与架构测试 2,311 项通过。
- 完整 PostgreSQL、Redis 和 HTTP 集成测试 1,290 项通过。最后新增重复 `stream` 校验后，重跑受影响的 45 项集成及完整单元门禁。Console 兼容迁移的四个定向用例通过。
- 隔离构建生成 12 个产物，Gateway 和 Console 产物烟测通过。耐久演练恢复 16 项未完成预扣，其中 8 项释放、8 项结算，确认重放、备份还原和两侧账本守恒均通过。
- 两个前端的格式、Lint、类型和生产构建通过。管理端 240 项、客户门户 48 项浏览器测试通过。管理端有现有 coverage 脚本警告和 Vite 资源体积提示。
- LiteLLM SDK 的 15 项真实 HTTP 用例通过。测试使用本地上游替身及独立 PostgreSQL 和 Redis。

## 12 月 7 日继续核对

- 钱包预扣。只锁定同账户的另一币种钱包时，资金充足的请求和原应拒绝的请求都会返回 `ledger_busy`。现行事务只锁批次中请求的账户、币种组合，按账户、操作和幂等键另外串行化同一业务意图。双向币种锁争用、余额不足、币种钱包缺失和 2、8、20 个独立工作者竞争均通过真实数据库验证。 [账本回归](../../tests/integration/ledger-hold-currency-properties.test.ts)
- 钱包累计额。单笔充值和调账均在合法范围内，累计已消费或过期额达到 `10^38` 时仍曾导致 SQL `22003`。过期预扣路径会连带回滚同批的正常预扣。增量迁移让钱包累计额保持有限非负整数，同时保留单笔金额上限和已应用迁移校验和。覆盖预扣时到期、Worker 使用的到期清扫、已积累最大旧值的钱包升级、继续调账及回执重放。 [迁移](../../packages/ledger/src/migrations/0039_wallet_lifetime_totals.sql) [账本回归](../../tests/integration/ledger-hold-currency-properties.test.ts)
- 旧 Playground 凭证。恢复合并前租约迁移后，通过真实 Console 和 Gateway HTTP 接口验证，默认和主动收窄的活动 Key 保留操作范围、账户、ID、额度和到期时间。已有活动 Key 占用原名额并可停用，已到期 Key 保留记录，后续调用只签发一把符合现行策略的 Key。未获授权的新增操作在旧 Key 到期前仍被拒绝。 [升级回归](../../tests/integration/console-playground-upgrade.test.ts)
- 非整小时时区。实际时区环境下覆盖 Kolkata、Lord Howe 和 Chatham，检查 UTC 小时数据守恒、半小时和四分之一小时偏移、夏令时缩短日及午夜零桶。 [分桶回归](../../packages/kernel/src/__test__/usage-time-buckets.test.ts)

[补充 Z3 模型](2026-12-07-wallet-invariants.smt2)得到三个反例，并证明五项条件断言。幂等预扣模型以取得同一事务锁后读取已提交状态为前提。钱包资金模型把一次支出或过期表示为从批次可用量到对应累计量的转移，证明其保持总量和非负性。SQL 行锁、JSON 编解码、备份还原和事务回滚通过真实环境检查。

本轮类型、Lint、格式和 OpenAPI 检查通过。完整单元与架构测试 2,314 项、完整集成测试 1,302 项通过。补强旧库的两个累计列保留断言后，账本和 Playground 的 12 项定向集成复验通过。构建生成 12 个产物。Gateway 和 Console 产物烟测、16 项恢复预扣的耐久演练、重放及备份还原通过。
