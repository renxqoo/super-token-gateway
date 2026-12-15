# Stripe 支付任务计划

日期：2026-11-09。规格：[SPEC.md](SPEC.md)。本文件统一记录状态、尝试、基准和恢复点。

## 基准和保护范围

- 目标：按已读取的正式 Stripe 交接接入客户端，组件化交互，保留 NOWPayments；不改变首页视觉。用户随后明确授权完成后提交所有代码到 main 并 push，不含生产部署。
- 工作区 `/Users/wr/work/oneaster-client`；分支 `main`；HEAD `ca7775bf0b241b5b9e15e3de09c1cdd9c863b32d`。
- 存在其他人的协议页面、内容渲染、CMS/i18n、架构文档、package.json、Playwright 和内容测试设施改动；以实时 `git status --short` 为准，不回滚、格式化或提交这些改动。
- 附件已取得，原文 `/tmp/oneaster-stripe-contract`，必要契约保存在 SPEC；认证阻塞已解除。辅助原生源码版本与附件部署版本不同，附件优先。
- 当前 T1 只允许新建本目录 SPEC/PLAN，不提交。后续每项执行/修复/独立复查由协调者新建上下文，使用 `fork_turns: "none"`；当前执行者不创建代理。
- 默认串行推进共享 billing/request/i18n 文件；确需并行时使用独立 worktree，明确文件所有权与集成顺序。用户已追加 main 提交及 push 授权；未授权生产部署。

## 任务图与状态

```mermaid
flowchart LR
  T1[T1 规格与架构] --> T2[T2 原生契约与服务]
  T2 --> T3[T3 交互与恢复]
  T2 --> T4A[T4A 隔离原生测试上游]
  T3 --> T4[T4 集成验证与交付]
  T4A --> T4
```

| ID | 交付 | 依赖 | 状态 | 实际执行者/尝试 |
| --- | --- | --- | --- | --- |
| T1 | 已确认契约、现状、架构、验收和恢复计划 | 对话、附件、仓库 | 已核验 | `/root/stripe_spec`，第 1 次 |
| T2 | 原生 Stripe 服务、精确 DTO/错误/请求边界及钱包去耦 | T1 已核验 | 已核验；23 文件/357 用例，typecheck/架构/定向lint通过 | `/root/stripe_service`，第 1 次，`fork_turns: none` |
| T3 | 完整 Stripe 表单、付款、返回、历史和非幂等恢复 | T2 已核验 | 已核验T3-R1；30文件/385用例、typecheck/架构/局部lint通过 | `/root/stripe_ui` 第1次；`/root/stripe_permission_fix` 第2次，均 `fork_turns: none` |
| T4 | 最终版本的隔离浏览器、回归、门禁和交付证据 | T3-R1/T4A已核验 | 已核验：四门禁、13支付E2E、全量单测/覆盖率及两模式冒烟通过 | `/root/stripe_final_verify`，第2次，`fork_turns: none` |

任务返回只表示待核验。协调者读实际 diff、产物及检查证据后才推进；依赖未核验不视为就绪。每任务默认初次执行加最多两次修复/重试，同一阻塞无新证据不盲跑。恢复或修复仍使用全新代理，不续派已结束执行者。

## T1：规格与架构

输入为用户要求、AGENTS、四项工作流技能、真实附件、支付源码/路由/请求、存储清理、消息来源、测试配置与邻近用例。写入仅 `docs/features/stripe/SPEC.md` 和 `PLAN.md`。

验收：区分用户要求/代码事实/建议，记录真正原生路径和非幂等语义，覆盖公共导出、HTTP/DTO、持久化、配置、异步、前端入口、CMS 和测试；任务有限无环，引用存在，不以旧 Core 测试文档代替附件。T1 文档已由协调者核验；不因非阻塞组件细节暂停实施。

## T2：原生契约与服务

输入：已核验 T1、附件原文、最新工作区、辅助 `oneaster-web/backend/new-api` 原生源码。写入：billing 的新增 Stripe 契约/解析/服务及必要 index/server 导出，console 的 endpoint/白名单/原生局部解析，payments actions，wallet 服务/类型与对应测试，本目录规格。原有 NOWPayments 公共类型优先保持，以便交付可编译的增量服务。

验收交付：

1. 明确 info/amount/pay/self 的准确字段、成功与 HTTP200 业务失败，严格校验数字/整数数量、分页和 Unix 秒；以附件优先，不能宽松改变 façade 解析。
2. 保留 owner/issuer、认证刷新、Origin/CSRF、no-store 和有界超时；精确允许原生端点，不新增任意代理或 Stripe 密钥。正式 API 不使用 gateway-test，不擅自全局剥除安全部署前缀。
3. 报价发送整数商品数量；pay 明确发送两条固定网关返回地址。核对可信 pay_link 规则，不为取得样例创建 live Checkout。
4. 删除 WalletBalance.paymentEnabled 及 wallet 的 NOWPayments capabilities 请求，迁移测试；wallet 只依赖 account+wallet。
5. 给 T3 提供最小客户端安全能力和非幂等调用语义，不增加伪幂等字段或不存在的原生订单详情接口；明确 Stripe 独立恢复状态与既有意图的边界。
6. 通过真实 service+request+fetch 边界验证请求、封装、错误、权限和返回字段；运行受影响 billing/service/actions 单测，记录用例数。读取安装版 Next.js 对应 docs 后再改框架代码。

不得交付破坏编译的公共类型中间态。契约或建议有变，先更新 SPEC 再修改代码和消费者。完成后由协调者核验再派发 T3。

## T3：交互与恢复

输入：已核验 T2 的当前服务与规格。写入：billing 表单/组件、存储、checkout/monitor、原生历史及必要路由；对应单测；本次必要的消息契约/冻结测试资源和文档。不得改首页视觉或擅自发布 CMS；优先使用准确的现有 payments/billing 文案，不新增必须发布的 namespace。

验收交付对应 SPEC A1–A10：

1. fresh 访问默认 NOWPayments，Stripe 显示独立开关与整数数量、准确边界和服务端报价；不显示稳定币网络或小数金额说明，复用现有组件。
2. 创建按钮同步锁定，防连点；不确定结果通过 unknownNotice/orderNotice、查看订单、刷新和显式新充值处理，不自动 pay、不显示引导重试的 unavailable。
3. 独立保存最小恢复状态、保持账号/issuer 隔离；NOWPayments 原键和未决意图不迁成 Stripe。刷新/聚焦/回跳/重新挂载只读，禁止按金额/时间推断创建结果。
4. 安全进入托管付款页；处理被拦截或提前关闭标签、无链接、卸载晚到结果。返回 billing 后查询真实列表和钱包，不通过 URL 自述入账。
5. 数字订单与 Unix 秒按原生契约展示，原生分页不与 NOWPayments 拼接冒充统一总数；现有 UUID 详情和旧付款返回保留。
6. 有界查询、失败反馈、权限失效隐藏与监听/计时清理；英语/中文/RTL、窄屏、键盘与焦点可用。
7. 通过规则、组件、存储、路由/动作测试验证真实行为；已证实 bug 先取得对应失败再确认通过，无法取得如实说明；跑受影响单测和支付定向 E2E。

## T4：集成验证与交付

输入：核验后的最终集成版本、附件、T2/T3 证据。写入：必要支付 E2E 与 `scripts/billing-e2e` 等隔离设施、本目录证据；发现产品问题交给全新修复任务，不扩大修复他人的在途代码。

验收交付：

- 隔离原生能力、报价、创建、HTTP200 错误、未知结果、返回未到账、success、取消/过期/失败、分页、账号和恶意链接；浏览器按用户操作验证完整 Stripe 路径，保持 NOWPayments 回归。
- 先跑相关单测及 `bun run test:e2e e2e/payments.spec.ts` 或实际新增的 Stripe 文件；集成里程碑运行 lint/typecheck/build/test 四门禁，报告真实文件/用例数和四项覆盖率与配置门禁，不弱化或 skip。
- 明确隔离测试不能证明真实付款与正式回调。附件要求暂不付款，自动验收不创建 live Checkout、不扣款、不伪造生产事件、不人工加积分。
- 真实付款、正式回调到账、重复完成事件回放、实际手续费保留未验收。无需为此额外形式审批或停止可独立完成的客户端工作。
- 他人在途代码导致的检查失败提供证据和归属，不越界代修。需要独立审查时用全新只读代理，核验当前版本；实现者自查不能称独立审查。
- 最终 diff 与文档一致，报告完成/未完成/未运行项及实际分支；main 提交与 push 按用户追加授权由协调者完成，生产部署不在本次范围。

## 已有验证与恢复

T1 已核对 git 状态/分支/HEAD，读取规范、技能、附件和相关实现/配置/测试。本轮只新建两份文档，不创建服务、worktree 或外部写入资源。

两份文档的本地链接已用路径校验脚本核对存在。对这两个新文件尝试 oxfmt write/check，均因仓库忽略规则排除 Markdown 而返回“无目标文件”（exit 2），未改配置或格式化其他文件，不计为格式检查通过。

协调者已执行 `bunx --bun vitest run src/modules/console/billing/__test__`：16 文件、196 用例通过，未采集覆盖率。这是现有基线，不是 Stripe 验收。T1 未运行产品测试；本轮纯文档未运行 lint/typecheck/build/test 四门禁或 E2E。

恢复时先核对实时分支/HEAD/index/status 并保留新改动，再由协调者核验 T1；随后直接向全新上下文派发 T2，附件已可用，无需再次请求已有授权。不要重新扫描全仓或因 UI 私有接口细节搁置实施。后续每项收到回报时记录实际基准、改动、检查、状态和尝试；只重验变化或证据不足的内容。

协调者已读取两份实际文档并与附件及源码核对，T1 已核验；T2 向全新上下文派发。当前尚未完成 Stripe 产品实现。

T2 协调者核验：已读取实际 contract/service/parser/actions、请求diff及 SERVICE-VALIDATION；diff --check 通过，公开接口与附件一致。服务证据见 [SERVICE-VALIDATION.md](SERVICE-VALIDATION.md)。T3 在该未提交集成版本上串行实施。

独立服务审查 R2：`/root/stripe_service_review`，第1次，`fork_turns: none`，只读T2稳定服务文件；与T3产品UI写入范围分离，不运行共享构建。审查进行中，结论未定。

T4A：为缩短等待，将原生Stripe隔离上游作为依赖T2的独立任务提前实施，代理 `/root/stripe_fixture`，第1次，`fork_turns: none`。独立worktree `/tmp/oneaster-stripe-fixture`（detached ca7775bf），从当前工作区快照复制源码与在途改动（排除.env/生成物）；仅测试设施写入，T3不写该范围。T3完成后协调者按点名文件核验补丁集成，不提交，不以分支检查代替最终集成门禁。

R2 审查完成：T2稳定服务范围无有效发现，独立重跑23文件/357用例通过；未改文件、未采集覆盖率、未审T3 UI，范围内tracked diff审查期间未变化。协调者已接收，T3继续。

T4A 已回报并静态核验：3文件/56用例、8TS点名lint/format及architecture通过；服务数据/控制协议和两处最小接入diff已核对。成果保留独立worktree，待T3退出后按FIXTURE-VALIDATION的9个点名路径集成，再运行主工作区验证；不以独立结果充当集成验收。

发布CMS只读探针：主协调者使用既有.env.prod内容源读取 /v1/public/interface，再按返回的11个发布locale核对本次18个复用消息键；全部HTTP200且无缺失，证据 /tmp/oneaster-stripe-cms-message-probe.json。未写CMS。本地默认localhost:9091返回ECONNREFUSED，因此浏览器使用隔离CMS上游，未以本地fallback替代生产文案。

用户追加授权：实现和验证完成后提交所有代码到main并push，由协调者统一核对最终路径、提交和推送。所有执行代理仍不自行暂存/提交。当前工作区外部并发提交将HEAD从ca7775bf推进为12d235a5，且部分最新改动已暂存；协调者与T1/T2/T3代理均未执行该Git操作，保留index不回滚，最终检查针对实时集成工作区。

T3协调者核验：已读取UI代码、Tabs/Panel关系、恢复marker同步、monitor和UI-VALIDATION；T3无进程并已退出。T4A按7个新路径复制、两文件最小git apply补丁集成；主工作区实际重跑3文件/56用例通过，T4A已核验。未调整index。开始当前main/12d235a5工作区的浏览器与四门禁；独立R3只读审查同步进行。

R3 `/root/stripe_ui_review`（fork_turns:none，第1次）发现P2同owner RSC身份拒绝被StripeOrders、useWalletRefresh、useStripeTopup首次initial状态忽略；隔离探针3/3按目标隐藏/旧报价失效断言失败，其余12文件/93用例通过。T3重新打开验收，T3-R1向全新代理 `/root/stripe_permission_fix` 派发；保留创建锁/未知marker，不靠整页remount。

T4第1次 `/root/stripe_verify` 已安全退出：主工作区定向13支付E2E通过（Stripe6+NOW7），补充3项钱包/移动重采通过（含2次重复）；完整lint通过。typecheck/build/test因R3缺陷暂未执行，无覆盖率。新e2e/support和VALIDATION已核验存在，截图由协调者复看桌面/320RTL可读。T4最终验收待T3-R1后由全新代理第2次完成；不把目前证据计为最终四门禁通过。

T3-R1补充进展：在主仓新增公开组件回归，原3症状加NOWPayments同根因共4用例修复前全部失败；原始红灯 /tmp/stripe-permission-red.log。修复需同时保留等效成功RSC装配期间的合法创建成功导航，防止把所有新initial引用都视为权限拒绝。

T3-R1协调者核验：已读取PERMISSION-VALIDATION及实际变更；4项主仓红灯、22项新增对照/恢复行为、30文件/385绿色及类型/架构/12文件局部lint证据闭合，diff --check通过。创建身份撤销代次与普通报价代次已分开，等效成功RSC不丢Checkout。最新HEAD因外部纯文档提交前进为8344ca8e，主协调者未提交。安排 `/root/stripe_permission_review`（新上下文只读复查）与 `/root/stripe_final_verify`（T4第2次最终门禁）并行，产品文件无写入者。


## 最终核验

本次共使用10个全新上下文子代理（所有派发均为 `fork_turns: none`）：stripe_spec、stripe_service、stripe_service_review、stripe_ui、stripe_fixture、stripe_verify、stripe_ui_review、stripe_permission_fix、stripe_final_verify、stripe_permission_review。T3初次实施加1次有证据修复；T4初次交接后第2次在修复版本完成最终验证。没有复用已返回代理承担修复。

权限修复独立复查确认原P2已修复，无新有效发现；4文件/22用例通过，12个受审文件SHA256前后一致。最终T4所有命令退出0：lint、typecheck、build、test；331文件/3857单测，Stripe6+NOWPayments7共13支付E2E，开发和生产冒烟各14（docs2+native12）。最终覆盖率语句86.06%、分支81.02%、函数85.55%、行88.48%；vitest配置内局部门禁通过，未配置统一全仓最低阈值。

协调者已直接读取覆盖率JSON及前后源码清单，1434个运行输入完全一致，SHA256为 `0f21283349f92ed892acedbc92d2379268e1f06c0706a5c3f17d147df5606db0`，验证HEAD为 `8344ca8e45ac6180cb8c6e81a29173c2b784c227`。证据与截图见VALIDATION及output/verification/stripe-2026-11-09。子代理均未暂存、提交或push；由根协调者在上述核验后按用户授权点名暂存最终所有变更、提交main并push，实际提交和远端结果以最终交付消息及Git引用为准。未进行生产部署或真实付款验收。

T4A的9个交付文件与主仓逐字节一致后，协调者已移除本次独立fixture worktree；已集成代码、记录及主仓复验保留。测试进程均已退出，用户原有长期dev服务保留。临时红绿与CMS探针已复制到稳定output证据目录。
