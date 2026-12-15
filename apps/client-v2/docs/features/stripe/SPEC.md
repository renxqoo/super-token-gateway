# Stripe 支付接入规格

日期：2026-11-09。基准：`main`，`ca7775bf0b241b5b9e15e3de09c1cdd9c863b32d`，包含其他工作的在途修改。状态：协调者已核验，按确认契约实施。任务状态以 [PLAN.md](PLAN.md) 为准。

## 目标与依据

用户要求按[飞书附件](https://dcnh2g2v2alq.feishu.cn/file/H9HwboJJpo5DFaxsGt9cbR6YnUe)接入 Stripe，组件化开发并提供合理交互，允许调整现有支付 UI；显式使用 architecture-design、to-spec、task-orchestrator、test 工作流。新增 Stripe 保留 NOWPayments，用户已追加授权验证完成后提交所有代码到 main 并 push，由主协调者统一执行；未授权调整首页视觉、生产部署或扩展订阅/自动续费。

附件已在重新授权 lark-cli 后取得，标题为《OneAster Stripe 正式接口交接（2026-11-09）》，本次原文位于 `/tmp/oneaster-stripe-contract`。附件记载部署代码版本 `7df4e8a151d9a2ae82ae141cae4fa5b356aefc2f`。2026-12-03 的 Gateway main（`e749cda0e`）及其 `ONEASTER-STRIPE-WALLETS.md` 更新了钱包入口、创建回执和按订单号查询的契约。以下只保存客户端需要的契约，不复制商户标识、私有配置位置或密钥资料。

本仓库 [AGENTS.md](../../../AGENTS.md) 是实现约束；当前源码/测试用于核实现状。辅助原生实现位于 `/Users/wr/work/oneaster-web/backend/new-api/controller/topup_stripe.go`、`controller/topup.go`、`model/topup.go`，其 HEAD `81ebc60` 与附件部署版本不同，发生冲突以附件为准。旧 `/Users/wr/work/oneaster-backend/docs/core-stripe-test-api.md` 不是本次契约。

## 已确认外部契约

正式基址为 `https://api.oneaster.ai`，正式路径没有 `/gateway-test`。沿用原生登录、刷新及 CSRF/Origin 流程，使用用户 access token，不使用推理 API Key。Stripe 秘密由后端持有，客户端不创建 Webhook 或记账服务。

| 用途 | 请求 | 成功数据与规则 |
| --- | --- | --- |
| 能力 | `GET /api/user/topup/info` | 检查 `data.enable_stripe_topup`；最低购买数量为 `data.stripe_min_topup` |
| 报价 | `GET /oneaster/v1/billing/preview?provider=stripe&amount_usd_cents=1000` | 返回 `{data: {...}}`，保留美元分、expected_credits 和 checkout_request，以服务端预览为准 |
| USD 下单 | `POST /api/user/stripe/pay` | 提交预览返回的 `checkout_request` 和固定 `success_url`、`cancel_url` |
| 微信预览 | `GET /oneaster/v1/billing/stripe/wechat/preview?amount_usd_cents=1000` | 返回 USD 金额及预计积分、HKD 应付金额及专用 `checkout_request` |
| 微信下单 | `POST /api/user/stripe/wechat/pay` | 提交专用 `checkout_request`（含 `expected_checkout_amount_minor`）和固定回跳地址 |
| 本人充值历史 | `GET /api/user/topup/self?p=1&page_size=20` | `data.items` 与 `data.page,page_size,total`；可传 `keyword` 模糊查询订单号，再精确匹配本人的 Stripe 订单 |
| 钱包 | `GET /oneaster/v1/wallet` | 从 Core 重新读取，不在客户端累加报价或订单金额 |

原生创建的 amount 是整数购买数量，范围由管理员最低数量至 10000；客户端输入是本金美元分。Stripe 的商品单价和购买分组由 Core 预览计算，付款入口显示当前美元报价与预计积分，展示后才能点击。创建请求使用 checkout_request。优惠码启用时在支付页应用，最终支付金额在 Stripe 页面确认。

创建必须明确提交：

- `success_url: "https://api.oneaster.ai/billing/return/success"`
- `cancel_url: "https://api.oneaster.ai/billing/return/cancel"`

两者均由网关 303 到 `https://oneaster.ai/en/console/billing`。不省略字段使用原生默认路径，不伪造 `order_id`、`returned` 或 session 参数。相同前端返回地址本身无法区分成功和取消；返回只触发查询。

**创建接口没有保证请求幂等。** 必须防止在途重复点击。超时、网络失败、关闭收银台或返回后不得自动重发 `/stripe/pay`；用户可在充值记录页查询订单，钱包在返回时读取真实余额。选择有效金额后可点击银行卡及数字钱包，下一次显式点击按当前草稿重新报价并创建新支付，不重放上一笔请求。不把 NOWPayments 幂等键或“重试原请求”语义套给 Stripe。

原生订单字段为 `id,user_id,amount,money,trade_no,payment_method,payment_provider,create_time,complete_time,status`，时间是 Unix 秒。`pending` 等回调，`success` 已到账，`expired` 已过期，`failed` 失败。Stripe 订单金额取 `expected_pay_usd_cents`，表示下单时的美元报价。旧单缺少价格快照时，金额显示为未知。商户折扣后的实付金额由 Stripe 结算页提供。订单到账以 Core 提供的 `credit_status` 与 `credited_credits` 为准。

Stripe 订单积分只读取原生列表的 credited_credits，credit_status=credited 表示有已入账凭据；成功但 credit_status=unknown 或 credited_credits=null 的历史记录显示未知。不根据 money、购买数量或预览值反推实际到账。未完成订单不宣称已入账，钱包仍独立刷新。

辅助源码确认 info/list 使用 `success:true` 原生封装，统一预览使用 `{data}` 封装、原生支付有 `message` 封装，支付业务失败可返回 HTTP 200 的 `{message:"error",data:…}`；订单 id/user_id/amount、money 和 total 为数字。T2 对照附件及源码核对实际最小 DTO，不能把 HTTP 200 当成功、数字 ID 当 UUID，或让原生宽松解析改变 `/oneaster/v1` façade 的严格解析。

## 当前实现与影响面

以下为已实施状态；分阶段执行与历史基线见 PLAN 和各阶段验证记录。

| 影响面 | 当前实现 | 验证范围 |
| --- | --- | --- |
| 公共导出与 HTTP | billing `index.ts`/`server.ts` 显式提供独立 Stripe 契约与原生适配；NOWPayments 继续使用原有 façade | 真实 service、Server Actions 与公开接口测试 |
| 请求边界 | console 精确允许原生四个接口并局部解析封装，保留鉴权、owner/issuer、Origin、创建超时和 no-store | 原生与 façade 解析、Origin 和认证测试 |
| 持久化 | NOWPayments 保持原意图；Stripe 按账号/issuer 保存本次尝试标识，收到有效回执后保存后端订单号及用户确认的美元报价与预计积分 | 存储失败、未知结果、重挂载与账号隔离测试 |
| 钱包 | `server.ts` 的 wallet 只读取 account+wallet，已删除 `paymentEnabled` 和 NOWPayments capabilities 请求 | 钱包服务及返回刷新测试 |
| UI | 基础组件和金额展示复用；左侧填写金额，右侧展示各渠道的直接付款按钮，语言导航恢复金额草稿 | 整数报价、确认锁、渠道语义及语言布局测试 |
| 付款链接 | Stripe 独立验证托管入口；NOWPayments 精确 invoice URL 规则保留；共享 checkout hook 预开、清理和安全导航 | 链接安全、popup 与返回恢复测试 |
| 异步任务 | Stripe monitor 两分钟有界、基础五秒、失败退避上限三十秒，隐藏暂停且无重叠；身份失效停自动读取，卸载清理晚到结果 | monitor、生命周期与钱包刷新测试 |
| 前端入口 | Stripe 返回 billing 时按已知订单号查单，确认到账后刷新钱包；`recharges` 统一显示原生全部渠道的真实分页，数字订单无 UUID 详情链接 | 原生列表、返回与 NOWPayments 旧入口回归 |
| 内容 | 生产 messages 来自 new-cms `/v1/public/interface`，复用已发布 payments/billing 文案；本地资源仅用于类型/测试 | CMS 只读发布探针与国际化浏览器验证 |
| 测试与架构 | 已增加 Stripe 服务、交互、存储、monitor、原生隔离上游和浏览器回归；保持显式出口与 server-only | 分阶段记录及最终 VALIDATION |

## 架构与交互决定

Core 权威持有能力、订单、付款执行和余额；new-cms 权威持有用户文案。Next.js 路由负责认证与装配，Server Actions 绑定 owner/issuer，billing 服务端适配原生协议，业务规则负责整数数量、报价和恢复，UI 负责用户操作和状态说明。仍在同一客户端应用中，不新增部署单元或支付框架。

本次接入 2026-12-03 后端交接文档的指定方式托管 Checkout。Core 创建会话，客户端使用其返回的托管链接。

服务写入公共契约 `StripeActions` 仅保留 create。能力、预览和统一历史由账号Query通过专用只读BFF获取，SSR直接读取服务并携带真实时间与owner；预览每次只请求一个渠道，网络变化只查 NOWPayments。Stripe 创建使用预览返回的 amount/payment_method，并补充固定回跳地址。金额输入为美元分，不在前端推算购买数量；Core 根据商品单价、分组、管理员最低数量及上限校验。完整交互与恢复规则见 [统一充值规格](UNIFIED-TOPUP-SPEC.md)。

Stripe 的可信付款链接由 BFF 与浏览器共享校验，接受 `https://checkout.stripe.com/c/pay/` 和 `https://checkout.stripe.com/g/pay/` 下的非空路径，拒绝 userinfo、非默认端口、空白、控制字符和超过 8192 字符的地址，保留实际 query/hash。缺少或无效链接返回 `invalid-response`，不证明创建没有发生；交互显示未知结果错误并保留查看充值记录入口，不自动重发 pay。NOWPayments 的可信 invoice URL 规则独立保留。原生 HTTP200 业务错误只返回安全错误分类，401/403 和 429 保留权限或退避分类，不向客户端转发原生私密错误内容。

充值入口先选择本金，再点银行卡及数字钱包或某个稳定币网络。两个渠道独立读取当前金额预览，固定档位立即报价，自定义输入在停顿约 300 ms 后报价。Stripe 是否能购买整数份、最低数量和上限由 Core 判断。详细状态与验收见[共享金额规格](UNIFIED-TOPUP-SPEC.md)。

银行卡、支付宝、Google Pay、Apple Pay 和 PayPal 选项通过 `POST /api/user/stripe/pay` 打开默认 USD 收银台，Stripe 根据商户与设备条件提供可用方式。当前美元充值金额就绪后，通过 `GET /oneaster/v1/billing/stripe/wechat/preview?amount_usd_cents=1000` 获取专用报价。微信入口取得有效报价后可点击，在确认弹窗展示 HKD 应付金额，再将返回的 `checkout_request` 提交至 `POST /api/user/stripe/wechat/pay`。微信 Web 配置与 HKD 收款金额由 Gateway 确定，充值与积分按 USD 报价计算。用户确认时同步锁定创建流程并预开隔离标签。回执须通过订单号、报价和支付链接校验。

创建响应包含订单号和创建时的报价。客户端核对购买数量和美元币种，以整数美分和精确到四位小数的积分比较应付金额与预计积分。任一变化时关闭待用标签，同时展示原报价与新报价。用户确认后进入同一订单的收银台，取消则返回充值页。响应不完整、断网、超时或服务端故障时，后台读取本账号充值记录，保留本次尝试供刷新后继续核对。支付结果不会改变当前页签。用户可随时切换到充值记录或在线充值，上一笔创建请求结束后，可再次点击结算发起新订单。

原生列表没有单条查询接口，充值记录入口统一显示 `/api/user/topup/self` 的分页历史与状态，保留所有 provider/method；NOWPayments 的 UUID 详情路径供付款返回与已有订单链接使用。保留有效数据时同时呈现刷新错误；权限或账号变化必须隐藏旧数据。付款链接无效或丢失不代表创建失败，仍可查看订单。若沿用预开标签，拦截不创建、未用标签关闭、卸载后晚到响应不导航，不能泄露 opener。

充值表单按渠道逐行展示付款按钮，点击整行进入对应付款流程。键盘激活与点击执行同一操作。共享 `PaymentTopupPanel` 持有金额草稿，两个渠道的能力与预览由独立 Query 读取。点击美元收银台入口、选择稳定币网络或确认微信付款时同步预开隔离标签，按当前选择核对报价并发起一次付款。网络和能力错误由对应入口反馈，能力在必要时重新读取。充值记录页展示统一订单列表。

Stripe sessionStorage 键为 `accountSessionStorageScope(owner) + "stripe-attempt"`。提交前写入并读回本次尝试标识。收到有效回执时，仅当前尝试可以保存对应的订单号。按原报价成交时同时保存应付美元分和预计积分，重新报价时先记订单号，待用户确认后再写入新报价。相同登录会话内切走页面也能保存晚到的有效回执。付款链接仅存在于内存，跳转前向预开的标签同步对应订单的恢复标记。无法同步时保留原标签的订单信息，并提示查看充值记录。

billing 服务端读取本人钱包与渠道能力。返回充值页时，浏览器用已知订单号读取 `/api/user/topup/self?p=1&page_size=20&keyword=…`，只采用账号、Stripe 渠道与完整订单号相符的结果。待支付或尚未检索到的订单可以再次查询。在线充值页在后台核对订单。充值记录页签显示跟踪卡片、已确认报价和刷新操作，实际到账以订单凭据为准。仅有订单号或报价损坏的历史记录仍按订单号查询。没有订单号的新尝试在历史页核对，列表时间、相近金额和空结果均不能确定这次下单的结果。返回与刷新只触发读取。完整历史沿用 `/console/recharges` 的分页入口。数字订单 ID 在列表中显示为文本。正式回跳目标为 oneaster.ai。本地 dev:prod 的原标签可以在重新聚焦后读取本地保存的订单号。

列表使用官方Query interval从五秒开始、失败指数退避上限三十秒，两分钟停止；隐藏暂停且无重叠，同键错时消费者仍只有一次有效周期读取。跨分页共享原截止与终态停止，全部family缓存GC后新的访问可建立新窗口。充值记录查询不推断未关联的创建结果；空列表和全部终态列表不启动周期查询。有效身份下的返回聚焦/可见事件允许一次只读刷新（包括周期停止后的晚返回），不会重新开启已停止的周期；身份或资源拒绝后此类自动读取停止，人工成功才能恢复授权数据。失败切页保留同账号仍获授权的上一页和重试位置，撤权不复活旧页。卸载、身份切换和旧请求晚到结果不得更新当前视图。钱包刷新错误保留仍获授权的旧数据，身份错误隐藏旧数据并停止自动读取。

同一账号保留客户端实例时，新 RSC 结果中的 unauthenticated、session-changed 或身份类 forbidden 立即隐藏旧钱包、订单和支付确认，并使权限撤销前的报价、能力、钱包、列表和创建结果失效；创建中的同步锁、Stripe attempted 标记和 NOWPayments 未决意图保留。服务器重装配或必要内部读取取得真实授权成功结果后恢复展示，能力由新的授权服务器结果及必要内部读取恢复；失败的恢复读取不会开启自动读取。仍获授权的同账号网络或超时错误保留最近有效数据并呈现错误。新的成功能力结果更新 min/enabled 并使旧报价失效；同账号仍获授权的 RSC 重新装配保留已发出创建的成功付款导航，不因对象引用变化丢弃合法响应。

创建成功后对原账号的统一充值历史精准失效；Core确认到账后再失效余额及相关订单。确认事件先取消写前旧读，再刷新活跃查询，无消费者的缓存只标记过期；已停止周期的活跃订单只补一次读取，不重启周期。命令组件卸载后，原账号/epoch仍有效的已确认成功仍允许数据失效，迟到UI、toast和付款导航保持静默；未知结果或身份变化不更新新作用域。

## 行为验收

| ID | 输入/动作 | 可观察结果与验证入口 |
| --- | --- | --- |
| A1 | 能力开关关闭、失败或 NOWPayments 不可用 | Stripe 准确显示自身状态；钱包不依赖 NOWPayments；服务/组件测试 |
| A2 | 最小值、上限、边界外、小数、空值及快速修改数量 | 只接受有效整数数量；实际报价与当前数量一致；expected_credits 以预览为准，实际到账以 credited_credits 为准；规则/报价组件测试 |
| A3 | 连点、慢请求、HTTP200 业务错误、超时后刷新/回跳 | 一次创建；显式成功才导航；不确定结果不自动重发，不显示已到账；组件+请求测试 |
| A4 | 储存失败、旧 NOWPayments 未决意图、换账号/issuer | 不跨渠道重放或泄露；Stripe 恢复不生成自动 pay；存储+账号边界测试 |
| A5 | 创建 pay 请求 | 发送准确数量、payment_method 和两个固定网关返回地址；原生 token/Origin 流程保留，错误 envelope 不被误判；真实 service/request 测试 |
| A6 | 成功/取消回跳、页面聚焦、pending→success | billing 按已知订单号精确查询本次状态并刷新钱包，完整历史在充值记录页查询；URL 或用户自述不入账；只有 Core 结果展示到账；浏览器+组件测试 |
| A7 | 原生列表分页、Unix 秒、数字 ID、多个支付渠道 | 不进入 UUID 详情、不混淆币种/积分/时间、不客户端合并两套分页总数；列表组件+请求测试 |
| A8 | 查询中隐藏、终态、卸载、晚到响应与权限变化 | 自动查询有界、不重叠、清理资源、忽略旧结果，仍可手动刷新；真实Query/组件测试 |
| A9 | 窄屏、英语/中文/RTL、键盘弹窗操作 | 操作和表格完整内容可访问，焦点恢复、错误反馈、数字双向隔离，现有 CMS 文案准确；浏览器验证 |
| A10 | 原 NOWPayments 付款与未知请求恢复 | 原幂等、稳定币选择、可信 URL、返回和权限行为继续成立；已有回归用例 |

## 验证边界与证据

使用现有 billing `__test__`、console action/route、i18n 和支付 E2E 设施。测试替身在 HTTP/外部依赖边界，运行实际业务与 UI，期望来自附件、人工算例和上述不变量；不能只验证自建 mock。原生 façade 解析隔离、固定返回地址和“不自动二次创建”需要跨真实服务调用链的用例。已证实 bug 取得修复前症状失败与修复后通过证据，无法取得时如实说明。

协调者已运行 `bunx --bun vitest run src/modules/console/billing/__test__`：16 文件、196 用例通过，未采集覆盖率，仅为现有基线。T1 只做静态核对和文档，没有 Stripe 运行验收。纯文档本轮不执行四项全仓门禁。

实施先运行相关单测和 `bun run test:e2e e2e/payments.spec.ts` 或实际新增的 Stripe 用例；集成里程碑执行 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test`。报告文件/用例数、statements/branches/functions/lines 覆盖率和 `vitest.config.ts` 实际匹配门禁，不把局部通过说成全仓覆盖率达标。

附件所有者要求暂不真实付款。自动验收不创建 live Checkout、不真实付款、不伪造生产事件或人工加积分；隔离设施证明客户端行为。真实付款、正式回调到账、完成事件重复回放及实际手续费尚未验收，必须保留该限制。此限制不阻止客户端实现或隔离验证，不增加形式审批。
