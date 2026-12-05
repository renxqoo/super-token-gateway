# 现行行为的历史修复追溯

范围为 `9ece12d` 可达的 152 个提交。按历史审查编号、提交差异中新加或改写的回归、现行调用入口核对。相同故障多次被迁移或修复时，以仍须维持的可观察行为归组。Git 提交、测试声明和独立故障数各有不同，无法从其中一项推断其余两项。

远端仓库在审查时没有开放或关闭的 issue，共有两个 PR。两个 PR 的讨论、审查及行内评论均为空。另从历史迁移审查、提交差异和回归名称追溯混合功能提交里的修复。下列分组包含全部 152 个可达提交的短哈希。[PR 1](https://github.com/renxqoo/super-token-gateway/pull/1) · [PR 2](https://github.com/renxqoo/super-token-gateway/pull/2)

## 重写前后的合同

`09fa4e7` 及其祖先共 87 个提交。旧网关退出记录逐例说明原测试的迁移去向，T15 至 T17 记录了 R1 至 R25 的症状和取舍。 [旧实现退出审计](../migrations/enterprise-v2-legacy-removal.md) · [T15 至 T17 审查](../migrations/enterprise-v2-review.md) · [现行架构](../decisions/0009-enterprise-gateway-worker-architecture.md)

| 历史提交                                                                                                                                  | 仍适用的行为及验收入口                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `d8a16fa 800af11 25f089e 2dc0b0e c9e0cc9 45b7673 542ab66 12b6aec ce5b414`                                                                 | 并发预扣与重复操作只消费一次、未知结果分边保留、缓存按 TTL、失败后禁重发和熔断事件乱序。早期 Redis AOF 财务栈就绪等待随旧栈退出。 [账本状态机](../../tests/integration/ledger-state-machine-properties.test.ts) · [TTL 与结算](../../apps/gateway/src/__test__/stream-cache-settlement-properties.test.ts) · [熔断](../../packages/runtime/src/__test__/circuit-event-properties.test.ts)                             |
| `f05f703 30218b0 7f690aa 3f2e1e0 78aa247 27a154a`                                                                                         | 双方资金守恒、冲突证据进入核实、终态重复处理只入账一次。旧签名事实队列的 partial 收费流程已退役。 [对账](../../tests/integration/ledger-reconciliation.test.ts) · [Outbox](../../tests/integration/ledger-outbox.test.ts)                                                                                                                                                                                             |
| `42b9428 c510c15 488cffc cdf19a1 13fd5f8 a161301 f4fcbce 45f5f5f 25945bf 67b7f4a 51a1ef0 7aec5c1`                                         | 资金、组织权限、配额、发布与熔断合同进入现行服务；三进程 Core mTLS 命令与旧包目录退役。 [额度续租](../../tests/integration/redis-renewal-properties.test.ts) · [Console 权限](../../tests/integration/console-api-auth-rbac.test.ts) · [架构边界](../../tests/unit/architecture.test.ts)                                                                                                                              |
| `b5f189d 61866cb 6a2e84d af4cb03 1bf41f4 20459ae e228fb6 fc64292 2629a7d 585227a c02d9e6 30e9f0f cf3eb8b d0cf203 fdc4ea0 eb8a6a4 f1616ce` | 原生与跨协议请求、云认证、Bedrock 分帧、字符和媒体计量。Core 专用的 identity_busy 命令寿命已结束。 [云认证优先级](../../packages/runtime/src/__test__/cloud-auth.test.ts) · [流顺序](../../packages/protocol/src/__test__/stream-order-properties.test.ts) · [工具轮次](../../packages/protocol/src/__test__/request-tool-turn-properties.test.ts)                                                                    |
| `e879867 99fd7b3 b13a661 bccd817 6b21f74 6e26656`                                                                                         | 现行公开推理保留 Responses 生成和视频查询/取消。旧后台 Responses、独立 Files 和 Batch 资源操作已退役。 [现行路由](../../apps/gateway/src/app.ts) · [视频查询、取消、退款交错](../../tests/integration/console-video-task-cases.ts)                                                                                                                                                                                    |
| `a98d637 a33169d 3feeff4 5bdba74 f87eaf5 f6826fc 160fb0d e129619`                                                                         | 事件认领和确认、财务归档、重启和恢复继续验证；旧证据分区和 Core 证书轮换退役。 [归档与分页](../../tests/integration/ledger-archive-properties.test.ts) · [真实恢复](../../scripts/verify-durability.ts)                                                                                                                                                                                                               |
| `3e7b954 4daf228 905b61a 59834f7 6e8b9bd a2e5cf5 5f75804 f8ad84a 5e6f12d bfb13e3 0bdcbae 6f668df 0d9efbc 0724e41`                         | R1 现行渠道允许基础 URL 前缀并必须保留。R4 是临时失败后的续租，R7/R9/R10/R13/R14 涵盖按路由策略派发、请求截止和已发后的结算，R12 是收费工具准入，R17 是按已交付图片计量。R15 的旧 Core 管理入口退役。 [续租](../../tests/integration/redis-renewal-properties.test.ts) · [传输](../../packages/runtime/src/__test__/transport-properties.test.ts) · [流式图像](../../tests/integration/provider-media-stream.test.ts) |
| `0eea73c 0ebc713 07e811b b555b37 9a8db8d 3535f4a`                                                                                         | R5 产物来源、R21 终态、R22 超过 256 帧后的传递继续适用。R2/R18–20/R24/R25 的旧命令、队列、宿主及排序路径已移除。R23 为当时遗留的容量问题，吞吐需要按构建单独测量。 [长流性质](../../apps/gateway/src/__test__/stream-frame-properties.test.ts) · [负载结果来源](../../scripts/bench-http.ts)                                                                                                                          |
| `7868a51 8220082 5ce3f35 5d5309d 68923e8 33c1a88 891f043 7671998 09fa4e7`                                                                 | 配额与派发、提交后才可见的终帧、流分片、配置与资源回收继续验证。Core 的命令 ACK、Go Quorum WAL 与旧 Redis 队列退出运行。 [派发许可](../../tests/integration/redis-acquire-properties.test.ts) · [断开与结算](../../apps/gateway/src/__test__/stream-disconnect-properties.test.ts)                                                                                                                                    |

## 当前架构的回归

从 `09fa4e7` 到 PR 顶端另有 65 个提交，含合并、文档、性能及功能提交。下表索引具有独立行为含义的修复和相应证据。具体的 32 项修复、变异检查以及旧的未覆盖组合可继续按之前的逐项记录追查。 [历史缺陷审计](2026-11-29-gateway-invariants.md) · [32 项修复与变异结果](2026-11-30-gateway-core-review.md) · [流式完成顺序](2026-11-30-conversation-stream-order.md)

| 修复来源                                                  | 现行不变量与证据                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `577f945 5d4044e 5525ae5 0990f82 f7d6170`                 | 活跃和排队调用分别取消时仅相应调用失败，剩余调用可完成，宿主关闭会唤醒等待者。文本分窗、重叠审核、订单顺序分别通过生成输入比较。 [真实 Wasmtime 调用](../../packages/plugin-engine/src/__test__/wasmtime.test.ts) · [审核窗口](../../packages/plugin-engine/src/__test__/stream-review-properties.test.ts)                                                                                                                                                                                |
| `1360133 f0f096c 598d8d9 992fa51 687cc65 d1f0fd1 77271b4` | 资金与配额分边，缓存不跨运行时，派发后的断开不能重复发送请求，单次 OPEN 不得覆盖更新的熔断状态，多地址到达健康上游时正文只投递一次。 [传输](../../packages/runtime/src/__test__/transport-properties.test.ts) · [TLS 实际连接](../../packages/runtime/src/__test__/tls-network.test.ts) · [时序与冷启动](../../apps/gateway/src/__test__/adaptive-routing-stats.test.ts)                                                                                                                  |
| `5b63227 fca0b08 7a57f92 3f218d9 992fa51 31ba9a4`         | 两分片、三种批量和部分 ACK 下，过期令牌不可跳过事件；豁免后的晚到回执不重新向客户收费；SIGKILL 后未决预扣收敛，数据库备份可恢复。 [Outbox](../../tests/integration/ledger-outbox.test.ts) · [豁免与晚到回执](../../tests/integration/ledger-waiver-properties.test.ts) · [批次资金模型](../../tests/integration/ledger-lot-credit-properties.test.ts) · [进程恢复](../../scripts/verify-durability.ts)                                                                                    |
| `e161c91 cac90e4 c6d9fe9 c39fd7f d6c901f`                 | Console 价卡提交前失败或提交后丢回包都可恢复，编辑产生新价格版本；两代告警投递的六种过期成功/重试/永久失败组合中，数据库保留最新一代结果，组织与成员账务按归属投影。监控扫描另有实际窗口回归。 [价卡恢复](../../tests/integration/console-catalog-recovery-cases.ts) · [告警交错](../../tests/integration/console-billing-alert-cases.ts) · [企业账务](../../tests/integration/console-enterprise-properties.test.ts) · [异常窗口](../../tests/integration/console-usage-monitor.test.ts) |
| `24e8809 6cc94be 12c32a8 0ae96be 3ca627e 8acc06a`         | 精确计数、TTL 分区、价格阶梯与预扣边界遵守冻结的双边费率；退款需要可归属的证据。视频可退款失败与取消交换顺序，账单与 Outbox 必须反映先提交的终态。Bun 类型推断修正由类型门禁覆盖。 [价格性质](../../packages/kernel/src/__test__/pricing-properties.test.ts) · [用量快照](../../packages/protocol/src/__test__/usage-snapshot-properties.test.ts) · [任务退款](../../tests/integration/console-video-task-cases.ts)                                                                       |
| `30ec897 97f7ace 7f2c17b f7d6170 9c3db11`                 | 多协议的工具 ID、输入顺序、输出审核、终态结算及缓存拆分与分帧无关。请求信号取消和响应 reader 取消都要释放上游，按已收到的证据只终结一次。 [断开性质](../../apps/gateway/src/__test__/stream-disconnect-properties.test.ts) · [回复内容](../../packages/protocol/src/__test__/response-content-properties.test.ts) · [MiniMax 单项审计](2026-12-01-minimax-gateway.md)                                                                                                                     |
| `725f404 1223703`                                         | 长路径 checkout 可启动 PostgreSQL；夹具正常结束和抛错两条路径均先清理自己拥有的引擎。 [本机服务](../../tests/integration/native-services.test.ts) · [引擎生命周期](../../tests/integration/ledger-fixture-lifecycle.test.ts)                                                                                                                                                                                                                                                              |
| `d232e84 9ece12d`                                         | 运行时按实际绑定、地址、线协议、计量证据及两侧价格处理。迁移后的配置可回写，重复登记幂等。回放要求跨轮思考签名和工具结果与上游一致。 [本次反例、修复及证明](2026-12-01-provider-boundaries.md)                                                                                                                                                                                                                                                                                            |

### 共同引入功能、修复和验证的提交

| 来源                                              | 仍可核对的行为或提交作用                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `147759e 077fdd0 4373e8b 68b0cbd`                 | 响应转换、请求完结、路由退避和故障后资金归属。相同请求不得因重试多收费，路由竞争不得让旧结果覆盖新状态。 [传输性质](../../packages/runtime/src/__test__/transport-properties.test.ts) · [供应商变更](../../tests/integration/ledger-supplier-switch-properties.test.ts) · [故障账务](../../tests/integration/adversarial-billing.test.ts) |
| `5a0e27b b0f8624 99ff7f2 88a74e9`                 | 客户和管理员入口各自限制作用域。余额、成员分配和 Key 限额归属相应账单账户。 [认证与组织角色](../../tests/integration/console-api-auth-rbac.test.ts) · [成员分配](../../tests/integration/ledger-enterprise-properties.test.ts) · [Key 的多种支出窗口](../../tests/integration/ledger-key-window-properties.test.ts)                       |
| `3de0411 b377b6a f651c45`                         | 十八位金额与客户、供应商双边记账；分页、分片租约和批量提交须保持金额与记录身份。 [金额性质](../../packages/kernel/src/__test__/money.test.ts) · [状态机](../../tests/integration/ledger-state-machine-properties.test.ts) · [归档](../../tests/integration/ledger-archive-properties.test.ts)                                             |
| `ffdcbc6 40d1068 0afda2d`                         | 插件发布、操作与媒体用量归属、故障后未决预扣恢复。 [发布](../../tests/integration/ledger-plugin-publication.test.ts) · [媒体计量](../../packages/plugin-engine/src/__test__/media-usage.test.ts) · [真实恢复入口](../../scripts/verify-durability.ts)                                                                                     |
| `0889449 b9d98e9 ea36a09`                         | 压测阶段、并发和入口配置。对性能的保证取决于指定环境的实际负载；本轮执行了压测辅助代码单测，未重新测量各阶段吞吐。 [压测客户端验收](../../scripts/__test__/bench-http.test.ts)                                                                                                                                                            |
| `9613d34 de905aa`                                 | Node 类型依赖由安装及类型检查验证；先前的三个账务命题与一个路由反例本轮用 Z3 复核。 [MiniMax 形式模型](2026-12-01-minimax-invariants.smt2)                                                                                                                                                                                                |
| `7dd5c64 67a9486 a6b8a58 7fa557c 35b118d 62d6b12` | 项目说明、架构约定、迁移及性能记录变更，依相应实现提交追踪运行时性质。                                                                                                                                                                                                                                                                    |
| `2f3da4d a266012 09fc6d1 5d90b83`                 | 合并节点，关联父分支中的实现及测试。                                                                                                                                                                                                                                                                                                      |

### 新增的跨层对照

- 健康地址与握手挂起地址交换 DNS 顺序后，四种实际派发入口仍向健康目标各送达一次正文。[TLS 测试](../../packages/runtime/src/__test__/tls-network.test.ts)
- 用量异常事件按每批 1、3、6 条送达，同一事件重复或调整顺序后，最终异常仍指向相同来源，人工处置在重算后保留。[监控重放](../../tests/integration/console-usage-monitor.test.ts)
- 进程被停止后，对恢复的请求按 UUID 分配不同金额，按原顺序处置再逆序重试。在原数据库与恢复的数据库分别核对每一请求的状态、客户金额和供应商成本。[耐久性验收](../../scripts/verify-durability.ts)
- WASM 对话流分别在插件最终计数前后取消；媒体流分别在收到图片前、图片已暂存但尚无终态时取消。请求信号与响应 reader 两种取消方式均检查一次终结、上游关闭及请求排空。[断开性质](../../apps/gateway/src/__test__/stream-disconnect-properties.test.ts)
- Chat、Responses 分别编码到 Gemini、Messages，输出上限取思考下限、高档预算及相邻值。24 种组合分别检查协议拒绝或剩余一个回答 token 的算例。[请求配置边界](../../packages/plugin-engine/src/__test__/request-profiles.test.ts)

- `0ae96be` 的托管工具和服务等级在真实 Responses 入口取搜索次数 0、1、2、5 与普通、优先两档的笛卡尔积。每次查询该请求实际落地的唯一账单，客户优先价是普通价的两倍，供应商成本只随调用次数变化。[双边定价验收](../../tests/integration/standardized-pricing.test.ts)
- `7f2c17b` 的审核与结算同时失败在 Completions 和透传 Chat、两个审核钩子上分别验证允许和拦截。实际进入审核后，数据库提交失败只能产生一次待对账结果，客户端始终收不到成功终帧。[审核及结算](../../apps/gateway/src/__test__/stream-review-properties.test.ts)

- 企业账单让两个成员使用相同业务幂等键，实际产生两笔不同的账单。轮换同一成员的全部五种角色，逐次核对列表、总数与两条详情；在移出并重新取得财务角色后再次检查可见集合。[角色与成员账单](../../tests/integration/console-enterprise.test.ts)

### 具名回归的盘点口径

为减少只按提交标题查找的漏项，在固定版本执行 `git grep -n 'symptom:' 9ece12d -- '*.ts'`。97 个测试文件有 417 行带这个标记。一行参数化声明可代表多个输入，同一修复也可能跨多个入口。计数不能作为“已性质化”的分母或通过率。文件索引固定到审查基线，逐行列出归属提交、当前见证以及可判定的范围。 [具名回归的来源与入口](2026-12-01-regression-index.md)

| 位置          | 文件数 | 带标记的行数 |
| ------------- | -----: | -----------: |
| Gateway       |     25 |          141 |
| Console API   |      1 |            1 |
| Kernel        |      3 |           13 |
| Ledger        |      1 |            3 |
| Plugin Engine |      7 |           42 |
| Protocol      |     15 |           63 |
| Runtime       |      4 |           18 |
| 工具脚本单测  |      1 |            2 |
| 跨模块集成    |     40 |          134 |

企业权限、资格、账单查询及资金分配的事务和归纳依据另有逐项记录，包括停用期间的已排队操作、成员移除与重新加入、并发申请以及最后一个有效所有者。 [企业不变量与历史修复](enterprise-invariants.md)

## 续审提交的性质入口

对本地集成分支至 `e14a16f` 的后续修复，按实际改动和现行测试核对以下性质。表中列出所查行为的入口与判据。

| 提交      | 核对到的性质                                                                                                                                                                                                                                                                        |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `e930796` | 供应商可扣额由同币种根余额与分片净额共同决定。充值和调账参与相同的串行化，重放保留首次写入结果。 [供应商资金性质](../../tests/integration/ledger-supplier-funding-properties.test.ts)                                                                                               |
| `a307811` | 两侧的实测可见输出等于实测输出减思考量，计费单位可以单独按步长向上量化。平价、累进和阶梯价分别验证。 [计量与舍入](../../packages/kernel/src/__test__/pricing-output-properties.test.ts)                                                                                             |
| `b52216c` | 模型列表返回 404 或 405 时记录可达与原状态，请求仍标记为探测失败。明确模型的推理探测沿原协议路径发出。 [渠道探测](../../apps/gateway/src/__test__/channel-probe.test.ts)                                                                                                            |
| `dff9566` | Chat、Responses、Messages 与 Gemini 的终态计量保留可验证分项。改变分帧、协议或尾随快照不会把矛盾证据变成收费成功。 [终态计量](../../apps/gateway/src/__test__/openai-terminal-usage-properties.test.ts) · [缓存结算](../../tests/integration/stream-mixed-cache-properties.test.ts) |
| `f51aab4` | 提交前后进程被终止，重放、租约接管或凭证恢复最终只产生一张客户账单。按不同切换次数与恢复顺序验证。 [崩溃接管](../../tests/integration/ledger-crash-takeover-properties.test.ts)                                                                                                     |
| `f76cf97` | 候选渠道独立计价与裁剪。较贵候选报价失败后，可负担候选按自己的额度和最小输出上限继续。 [候选预扣](../../apps/gateway/src/__test__/output-reservation-routing-properties.test.ts)                                                                                                    |
| `1011979` | 路由编辑、价格模板发布的响应丢失或冲突后，按写入身份恢复，并在现行版本上收敛。 [模板与路由恢复](../../tests/integration/console-release-template-recovery.test.ts)                                                                                                                  |
| `5ccb84d` | 大金额和 token 的汇总维持精确整数。重复投影不增加累计值，退款和负向调账反映到客户净额。 [真实账单与事件](../../tests/integration/console-api-billing-outbox.test.ts) · [退款与投影模型](2026-12-05-refund-and-projection-invariants.smt2)                                           |
| `aa8a0e9` | 个人授信按币种继承，显式覆写优先。企业额度归零后拒绝迟到旧版本，未确认回执须匹配下一版本及完整策略。 [授信故障恢复](../../tests/integration/console-credit-policy-recovery-properties.test.ts) · [授信策略模型](2026-12-05-credit-policy-invariants.smt2)                           |

本工作区新增的授信准入、同模型裁剪、历史预扣迁移和数值边界反例见 [账务链路复审](2026-12-05-billing-lifecycle.md#授信准入复审)。

## 上游账户余额续审

对基线 `c253dd9` 的候选提交标题搜索补录以下之前没有按短 SHA 索引的入口。

| 提交                 | 现行判据                                                                                                                                                                                                                                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `c253dd9`            | 钱包入账必须给未结实有资金留出返还空间。并发入账争抢同一余额上限只允许满足容量条件的操作。末次租约归并之前可以使用已结算资金释放的空间。 [钱包容量](../../tests/integration/ledger-wallet-balance-limit.test.ts) · [授信准入](../../tests/integration/ledger-credit-buffer-admission.test.ts) · [容量模型](2026-12-05-credit-buffer-invariants.smt2) |
| `e003cee`            | 在不同协议和尾随快照之间保留终态语义，视频任务按可见性过滤后分页。 [协议边界](../../packages/protocol/src/__test__/parity-boundaries-properties.test.ts) · [终态快照](../../packages/protocol/src/__test__/stream-terminal-snapshots-properties.test.ts) · [视频列表](../../tests/integration/video-task-list-properties.test.ts)                    |
| `b7c05c0`            | 协议原生 JSON 的工具参数和对象约束通过 HTTP 入口传递，标准 JSON 与流传输以相同用量结算。 [协议 JSON](../../apps/gateway/src/__test__/official-protocol-json.test.ts) · [真实 HTTP](../../tests/integration/gateway-protocol-json.test.ts)                                                                                                            |
| `e69f867`            | 跨协议保留可映射字段和顺序，对无损转换无法表达的字段执行协议约束。 [跨协议见证](../../apps/gateway/src/__test__/protocol-wire-fidelity.test.ts)                                                                                                                                                                                                      |
| `0f9cdff`、`976bf88` | 前者仅增加文档。后者是合并，第二父提交为上述 `b7c05c0`。                                                                                                                                                                                                                                                                                             |

本轮实际扩展了供应商资金、延迟租约归并、拒绝文本字符计量和响应引用偏移的现行性质，并记录账户状态与余额的快照反例、跨币种排序反例以及孤立租约的数据库约束反例。 [上游余额审查](2026-12-05-supplier-balance-review.md)

后续验证将 `a307811` 的计量数值边界和 `9d30729` 的供应商差额确认扩展为性质测试，并修复孤立与错绑供应商预扣的守恒漏报。 [守恒审计续查](2026-12-05-supplier-balance-review.md#守恒审计续查)

## 证据边界

一个状态机可以覆盖多个历史缺陷，一条故障注入也可以只证明一个交错。表中的真实 HTTP、PostgreSQL、进程停止和重启用例均只对执行过的条件有结论。会话轨迹来自固定的历史选段。没有可重建输入或独立契约的退役实现使用退役记录说明去向。

已知非穷尽范围包括组织授权的全部角色与状态组合、任意 DNS/TLS 故障和节点调度、供应商侧未观测的用量，以及外部系统的任意消息顺序。运行时没有形式规范或实现到 SMT 的精化证明。本索引记录已追溯的提交和现行性质；从这些证据无法得到每项历史缺陷都有独立性质测试或全仓所有隐含不变量已经证明的结论。

未带标记的混合提交、重写时保留的契约以及模型反例另有明细。 [历史见证](2026-12-01-historical-witnesses.md) · [不变量与证明](2026-12-01-historical-invariants.md)
