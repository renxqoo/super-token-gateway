# TanStack Query 迁移规格

日期：2026-11-16。状态：目标规格，迁移实施中。方案基准：`1bbd5b86b3be495b3daa67c260ab5a98f299d2af`；实施基准：`main` / `744f976d`。

用户已授权按本规格完成整个C端迁移、补齐测试和完整验收，在独立worktree实施后合并main并push。实施包含客户端、BFF、必要依赖/配置/测试/文档，不包含Core/CMS外部协议修改、数据库变更、生产部署或真实付款。实施任务、测试映射和实际证据分别见 [MIGRATION.md](MIGRATION.md)、[VALIDATION.md](VALIDATION.md)。

## 目标与依据

以性能、健壮性、故障恢复和维护性为目标，统一客户端服务端数据管理。Core 拥有账号、价格和执行资源；new-cms 拥有产品发布内容；Query Cache 是读取副本。迁移成本不作为降低正确性要求的理由。

| 分类 | 本规格采用的依据 |
| --- | --- |
| 用户要求 | 整个C端按任务依赖实施，处理金额预览交互，独立worktree，合理测试与完整验收后merge main/push |
| 当前工程事实 | Next 16.4.2、React 19.3.1、Zustand 5.0.15、Bun 1.4.4、TanStack Query 5.107.1；控制台14项读取经BFF/SSR服务，保留8项业务写Action；预设金额立即预览，自定义金额300ms防抖 |
| 设计选择 | Query 管理读取；可取消的 BFF 读取替代客户端读 Action；账号隔离；渠道独立预览；预设金额立即预览，自定义金额300ms防抖 |
| 初始工程参数 | 本文缓存时间、防抖窗口、读取预算，必须在实施基线与对照中验证，不能声称已有性能提升 |
| 尚未验证 | 真实部署断连到上游的传播、迁移后的包体积和时延、Core 生产兼容性；不以方案审查代替这些验收 |

业务写入口保留在 [console Actions](../../../src/app/_actions/console.ts)、[payments](../../../src/app/_actions/payments.ts)、[support](../../../src/app/_actions/support.ts)。客户端读取经下述BFF，SSR直接复用服务；signal贯穿请求及响应体读取。预览与analytics保留合法局部失败。ledger仍在验证分页后返回forbidden，没有真实账本读取能力，不补造账本。

## 需求与不变量

| ID | 可观察要求 | 验收 |
| --- | --- | --- |
| R01 | 同一作用域、相同查询在途合并；新鲜 SSR 数据不在水合后立即重读 | A01、A02 |
| R02 | 页面保持 SSR/SEO、公开包边界和原视觉；无客户端认证前置瀑布 | A02、A18 |
| R03 | 私有数据按 issuer、用户、会话边界隔离；旧请求与写回调不能污染新会话 | A03、A04 |
| R04 | 每次 BFF 请求验证 Cookie 与预期 owner；来源策略和服务端授权不因迁移放宽 | A05、A06 |
| R05 | 顶层失败进入 error；渠道与趋势局部失败不误伤已成功部分 | A07、A08 |
| R06 | 读取有界、可取消、取消静默；错误分类与重试责任明确 | A09、A10 |
| R07 | 权限拒绝立即隐藏对应旧数据；普通临时失败可保留仍获授权的真实数据 | A11 |
| R08 | 空/非法金额不请求、不 loading；统一 Spinner；新输入立即使旧报价失效 | A12、A13 |
| R09 | 预设金额立即读取，自定义输入停止后只提交最终值；渠道独立；切网络不重查 Stripe；预览不创建订单 | A13、A14 |
| R10 | 支付/生成不自动重放；原幂等意图、未知结果恢复、弹窗/新标签生命周期保留 | A15、A16 |
| R11 | 订单监控不重复、隐藏暂停、终态/拒绝停止、120 秒截止；人工刷新有效 | A17 |
| R12 | 分页保留稳定顺序、去重、游标/页契约校验、失败重试和 scope 隔离 | A19 |
| R13 | secret/密码/token 不进入通用缓存、水合、日志；媒体资源不由 Query 持有 | A20、A21 |
| R14 | 写后精准失效；无全局乱刷、旧状态管理双轨或无来源数据回退 | A22、A23 |
| R15 | 性能有生产对照，迁移与完整门禁有真实证据；未运行项不记通过 | A18、A24 |
| R16 | 公告时间边界、接入示例参数身份、创作manifest/文件守卫与其他客户端读取均有明确归属 | A19、A21、A23、A25 |

## 模块与依赖

| 所有者 | 职责与公共能力 | 不承担的职责 |
| --- | --- | --- |
| `src/lib/query/` | client 工厂、作用域 Context、通用 transport/error/retry；只消费注入的身份值和策略 | 不导入 console/auth/playground 业务、支付码或服务端 token |
| auth 与语言根布局装配 | 既有认证控制器提供身份/revision；装配账号 Query 作用域 | 不把登录、密码、认证恢复搬成 Query mutation |
| console account | 用认证 owner/revision 协调受保护子树，处理身份失效 | 不成为 playground 或公开页面的依赖 |
| 各业务模块 | 纯查询键、DTO 校验、查询配置、hooks、命令与精准失效公共入口 | 不引用另一模块的私有 keys/hooks/testing |
| Route Handlers / Actions | 协议适配、输入校验、认证与调用现有业务服务 | 不复制金额、支付恢复、权限或分页规则 |
| React/Zustand/URL | 草稿、选项、弹窗、表单、路由、会话与执行意图 | 不再复制远端列表、fetching/error/revision 状态机 |
| Next RSC / AI SDK | 服务端首屏与 metadata；AI 流式协议、停止与执行恢复 | 不因“统一”改成客户端首屏或普通 Query 流式请求 |

查询文件留在所属模块，按内聚职责拆分，不预建通用 repository/事件总线。纯 keys/DTO 与 `*.server.ts` 分离；client 安全入口不导出服务端运行时。跨模块余额读取经 billing/query；余额及用量失效分别经 billing/cache、analytics/cache 轻量公共入口，只依赖通用 lib/query，不牵入读取 hook、DTO parser、console UI 或 Recharts。读取装配与校验留在各域 query.ts，完成事件只引用 cache 入口，不保留旧导出兼容层。架构检查和覆盖率匹配随真实消费者迁移。

语言根布局通过 playground/creation-continuation 显式公共入口引用同一个 CreationContinuationProvider；playground/index 不再转导出该 Provider。Provider 层级、实例、续作逻辑与 SSR 行为不变，避免 RSC 统一入口引入完整文本、图片、视频和音频试用界面。CreationReturnLink 仍由既有客户端公共入口提供。

### 其他客户端通道的逐项归属

除14个Action读取，现有客户端fetch入口已按实际源码核查如下。Query统一远端JSON副本；一次性下载、上传、认证与执行协议保留明确例外。

| 当前入口 | 决策与必须保留的业务知识 | 任务 |
| --- | --- | --- |
| `models/catalog/load-catalog-page.ts` | Query无限分页；保留page/price/schema、15s总期限、observer及懒加载 | T09 |
| `models/integration/use-integration-examples.ts` | 公共Query；key含locale/model及binding/scenario/recipe选择；返回模型和选择必须逐项匹配，404/失败/切换不显示其他代码 | T09 |
| `announcements/announcement-feed-lifecycle.ts` | 公共Query读取，保留nextChangeAt/endsAt领域时钟、边界补读、可见恢复与跨语言迟到隔离；失败不延长发布有效期 | T09 |
| `playground/history-client.ts`、`history-resource.ts` | 私有Query列表/详情；保留请求身份与分页校验；asset二进制不入缓存 | T08 |
| `playground/showcase-manifest.ts` | 仅JSON manifest走Query；key含已有locale/model/version/showcase/recipeHash，保留schema、身份/hash校验；准备Files仍属可取消工作流 | T08 |
| `playground/request-recovery.ts` 的wallet读取 | 确认完成后经billing公共入口使共享余额失效；有消费者时刷新，无消费者时不再发读完即丢的请求 | T08 |
| `playground/use-chat-request.tsx`、`request-recovery.ts`、`media-protocol.ts` | 保留AI SDK、提交/恢复/状态流协议，幂等、proof、原intent和付费状态机；不另建相同状态的Query轮询 | T08 |
| `playground/showcase-manifest.ts`参考文件、`media-results.tsx`、history asset | 二进制下载/解码/引用释放保留；不把File、Blob或带凭据资源放入Query | T08 |
| `console/analytics/use-usage-export.ts`、support上传/截图 | 导出/上传/内容下载保留命令与资源生命周期；只连接相关元数据查询的失效 | T03、T07 |
| `cms-model-page/preview-notice.tsx` | 退出内容预览是显式POST命令，保留来源/导航/失败处理，不缓存为查询、不离线排队 | T09 |
| auth `use-auth-site-status.ts` | 登录/注册公开站点配置走公共Query和新GET `/api/auth/site-status`，SSR真实时间种入；删除旧readAuthStatusAction/运行Promise副本；认证提交与恢复状态机保留 | T10前置 |
| `resolveContentLanguageAction` | 点击切语言时校验目标发布状态并导航的一次性命令，保留现有Action；不存远端DTO，不把含路由参数的跳转结果长期缓存 | T10核对 |
| auth会话Actions、home/pricing/metadata服务端装配 | 认证控制器/服务端读取保留；首页浮层懒加载不等于新增远端副本，不为没有客户端读取的内容造Query | T01、T09 |

公告的时钟只维护发布可见性与触发失效，不复制fetch状态；到endsAt立即隐藏，即使请求挂起/失败。nextChangeAt到期读取，响应已跨边界时按既有有界补读规则处理，不能无限循环。接入示例保留初始匹配数据免首发读取、选项变化即隐藏旧代码、回到初始场景可恢复匹配代码。showcase保留30s准备期限、受限字节、recipeHash/digest验证、至多两个参考文件并发、失败不提交部分草稿、取消后关闭迟到bitmap。

支付倒计时按实际剩余时间的秒边界调度，只更新倒计时组件；订单详情仅在付款期限到达时更新并请求一次权威状态，不以每秒更新驱动整个订单页重渲染。后台暂停付款时钟，返回可见或获得焦点时重新核对真实期限；同一剩余秒数不重复发布状态。创作续作草稿由 Provider 实例持有，仅在保留草稿时按其 30 分钟期限安排一次清理，替换、消费、身份清理和卸载均取消旧任务，读取时继续校验期限。

公告发布时钟在页面隐藏时取消边界任务，由可见事件恢复并读取当前发布；计时器最大延时截断和系统时钟回拨只重新安排检查，到达真实发布边界才触发边界读取。取消订阅后不发布状态、不重排任务、不读取数据。脚本加载和进程退出由实际完成事件结算并清理超时保护；弹层模块由真实 import Promise 结算，不设置应用层加载超时。请求总预算、认证有效期、验证码事件与使用前校验、导航快照读取期限与草稿主动过期、公告轮播、金额防抖以及上游任务轮询保留各自的时间语义；音频轮询使用运行时可取消 Promise 延时，并保留原取消原因。

| 保留的时间任务 | 当前机制与约束 |
| --- | --- |
| 查询、认证、CMS、模型目录、导出、附件、案例准备和生成输入读取的总预算 | 实际请求或读取 Promise 完成即清理兜底；完成事件不能替代无响应时的截止保护。调用方取消继续传播到读取和响应体。 |
| 认证恢复与认证锁排队 | 根据会话期限调度恢复，隐藏时暂停；已过期状态的恢复等待保留有界重入间隔，避免在恢复结果发布过程中再次同步恢复。获锁即清除排队超时。 |
| 验证码脚本、验证码有效期和弹层代码加载 | 脚本按资源共享加载超时；模块由真实 import Promise 结算，不另设超时。验证码由 SDK 事件驱动，提交取值与页面恢复时再次核对五分钟绝对期限，不创建重复刷新任务。 |
| 公告轮播与发布边界 | 轮播间隔是可暂停的展示规则；鼠标、焦点、可见性和减少动画偏好的事件直接控制任务，暂停信息不进入 React 状态，只有内容切换更新索引。发布边界按实际时间计算，后台由可见事件恢复。 |
| 付款窗口、导航快照与创作续作草稿 | 付款页仅倒计时持有本地时钟，同时通知到期刷新并撤销入口；详情不另设到期任务。导航小快照读取时检查 TTL，不创建清理任务；可能持有 File 的续作草稿主动到期释放。 |
| 金额防抖、临时失败重试和生成恢复轮询 | 预设金额立即读取，自定义金额采用 300ms 尾随防抖；重试遵守 Retry-After 和总预算；生成恢复与音频任务的现有状态读取协议没有服务器推送事件，采用可取消的串行等待。 |
| 开发、发布、健康探测和测试装置 | 进程退出使用退出 Promise，宽限时间仅用于强杀兜底；健康探测检查实际 HTTP 就绪；故障装置保留有意模拟的慢响应和输入节奏，测试等待实际可观察条件，避免无关的固定睡眠。 |

### QueryClient 生命周期

账号作用域Context放在语言根布局内、现有AuthProvider下，由通用基础设施承载。每个Provider生命周期维持一个稳定私有QueryClient，缓存逻辑作用域由已确认owner、身份revision和epoch共同限定。console与playground共享该作用域；公共查询使用独立client。业务hooks显式取得所属client，不依赖嵌套Provider的默认选择。

这是逻辑缓存边界，不增加部署服务。根装配只可引入通用 Query 基础设施和既有轻量认证接口；不得拉入任一业务查询定义。是否延迟加载通用 Query 运行时以生产包体积对照决定，不能以懒加载破坏共享账号 client 或改变 SSR。纯服务端页面继续直接调用业务服务。

私有client不是进程级或跨Provider单例。同账号静默续期保持cache；短暂restoring/unavailable只停用读取和隐藏数据，不替换client或制造“已退出”。明确退出/切号/身份失效时先停用旧作用域，取消读取并清空私有Query/Mutation缓存，递增epoch，再允许新身份读取；实际key统一增加epoch前缀，业务key仍含owner。卸载Provider才释放client。已发送写入不假定被取消；回调捕获owner/revision/epoch，失效后只能处理原意图，不能更新当前作用域、导航或弹成功反馈。

资源收到unauthenticated/session-changed时经`scope.rejectIdentity()`立即停用、cancel/clear、递增epoch并禁SSR种入；它返回恢复确认closure。ConsoleRecovery完成后只有source已明确authenticated且closure仍属于同一epoch才可解除暂停；另一次切号/退出使旧closure失效。领域不复制身份暂停状态机，普通403只在资源作用域处理。公共Provider在实际卸载时取消/clear；通过挂载lease和microtask避免StrictMode清理/重挂误清预取缓存，不留业务层重复dispose。

恢复证明须连接到Provider生命周期，而非只依赖可能卸载的查询组件持有closure。自动恢复临时失败后，后续明确手动restore成功且同owner/revision也须能解除当前拒绝；在auth装配层于restore开始时捕获scope epoch的确认closure，仅在该次restore明确成功且source为authenticated时调用。失败、过期epoch、其他账号或已卸载Provider不能确认，普通同账号silent成功且没有拒绝时不得清cache或改变epoch。不要依据任意authenticated快照自动解锁，也不把登录/认证状态机迁成Query；T08补齐该轻量proof桥并验证失败→同账号手动成功链。

轻量接缝为可选`AccountQuerySource.recovery={subscribe,restore}`、scope的`captureRecoveryConfirmation()`与`recoverIdentity(restoreOverride?)`；Auth controller提供Provider级`subscribeRestoration(factory)`。订阅在真正`actions.restore`开始前捕获，只在非null成功、generation/lifetime仍有效且身份状态已apply后确认。Console恢复入口优先，但其Promise<void>完成不能绕过已有proof；没有proof装配的裸Provider保留原显式确认契约。公开私有查询可使用auth fallback；若join了拒绝前的旧成功operation而仍无当前证明，最多再启动一次既有restore，不对失败或匿名结果循环恢复。auth不导入console，foundation不依赖auth业务类型。

这是T01实际测试后修正的实现决定：官方useQuery的QueryObserver在同一组件生命周期固定初始client，直接替换Context中的client会保留旧Observer。采用稳定client加逻辑作用域隔离，继续使用官方useQuery，不自行复制QueryObserver订阅层。隔离验收验证旧数据/请求不复活，不把“实例必须不同”当成业务要求。

SSR每请求创建client，只水合允许公开给当前浏览器的成功DTO，带真实dataUpdatedAt和owner。受保护页继续使用服务端认证快照装配首屏；根AuthProvider的restoring不阻塞公开SSR。私有初始数据使用显式`AccountInitialData<T>={owner,data,dataUpdatedAt}`。仅Provider的首次身份bootstrap确认匹配owner且未经过明确身份边界时允许种入；短暂restoring或同账号静默续期不丢失该资格。确认匿名、退出、切号或身份revision改变后，此Provider生命周期不再接受任何SSR初始payload，包括新组件首次见到的旧同账号payload；新会话经BFF重新验证。这样不依赖无法由服务端得知的客户端revision或服务器/浏览器时钟比较，代价是身份边界后的首屏可能增加一次BFF读取，须在性能报告单列。服务器禁止进程级私有client；不持久化私有Query/Mutation，不广播私有数据，生产不启用含敏感数据的Devtools。

SSR中的Query回收策略统一为Infinity，不用浏览器的有限gcTime为每个请求留下计时器；请求结束后无定时器继续引用其client/cache。浏览器仍使用本规格各域的有限gcTime，零GC预览/manifest语义不变。实际Query选项统一调用lib/query公共`queryGcTime(browserMs)`，依据当前SDK的environmentManager.isServer选择；不只改会被领域选项覆盖的client default，也不在全局接管原生计时器/Query实现。真实Node SSR与实际领域hook验证多个独立请求无残余GC timer、无跨请求client共享；DOM环境验证有限TTL/最后观察者取消，实际浏览器首屏由最终smoke验证，不冒称Chromium堆回收实测。[TanStack SSR指南](https://tanstack.com/query/latest/docs/framework/react/guides/ssr)明确有限服务端gcTime需自行清理，零gcTime还可能破坏水合；不在未结束的流式渲染中提前clear客户端。

## BFF 契约

以下为客户端BFF。SSR直接复用服务，避免本地HTTP回环。原控制台只读Action及全部消费者已迁移，8个业务写Action继续沿用既有契约。

| 读取操作 | 方法与路径 | 输入与结果来源 |
| --- | --- | --- |
| listKeys | GET `/api/console/keys` | 既有 KeysQuery → KeysPageData |
| listKeyModels | GET `/api/console/key-models` | 既有 keys service models 结果 |
| loadAnalytics | GET `/api/console/analytics` | AnalyticsQuery → CoreAnalyticsData，保留 trend 局部结果 |
| loadWallet | GET `/api/console/billing/wallet` | WalletBalance，含当前真实账号核对 |
| loadLedger | GET `/api/console/billing/ledger` | WalletLedgerInput；保留当前校验/forbidden，无轮询、不造数据 |
| loadPaymentCapabilities | GET `/api/console/billing/nowpayments/capabilities` | 既有 NOW 能力 DTO |
| readPaymentOrder | GET `/api/console/billing/nowpayments/orders/[id]` | 既有订单 ID 校验与 PaymentOrder |
| loadStripeCapabilities | GET `/api/console/billing/stripe/capabilities` | 既有 Stripe 能力 DTO |
| loadTopupPreview | POST `/api/console/billing/preview` | 只读；TopupPreviewInput，providers 必须恰好一个；返回现有 TopupPreview |
| listTopupOrders | GET `/api/console/billing/orders` | StripeOrderQuery → 现有统一充值历史，保留非 Stripe 渠道 |
| loadSupportBootstrap | GET `/api/console/support/bootstrap` | SupportBootstrap |
| listSupportTickets | GET `/api/console/support/tickets` | mode + SupportQuery；Core 最终判断 admin 权限 |
| readSupportTicket | GET `/api/console/support/tickets/[id]` | mode + page → SupportConversation |
| listSupportReferences | GET `/api/console/support/references` | 既有 type、page、search → SupportPage |

所有读取复用现有 ConsoleOwner/业务 DTO。预期身份沿用现有附件 BFF 的 `X-OneAster-Owner`、`X-OneAster-Issuer`；缺 owner 或格式非法先拒绝，不允许继承 `runConsoleQuery(owner=undefined)` 跳过核对。issuer 在 AuthUser 中可选：认证身份有 issuer 时请求必须精确提供；认证身份没有 issuer 时才允许省略，不把缺 issuer 当通配符。playground 已有 `X-OneAster-Owner-ID` 协议不在本迁移中顺手改名。

T02具体接缝：`runConsoleReadRoute(request,operation,{requireOrigin?})`统一只读协议、owner/Origin/auth、signal与错误响应；`ConsoleAccess`和`ConsoleRequestInput`均可携带signal。SSR使用`ConsoleQueryInitial<T>={owner,result:AuthResult<T>,dataUpdatedAt}`，由`useConsoleQuery`将成功或拒绝装配进官方Query，沿既有ConsoleRecovery处理权限，不另存fetch/loading/data。钱包server公开`readWallet(owner)`，`billing/query`入口公开`useWalletQuery`，`billing/cache`入口公开`walletQueryKey`、`invalidateWallet`；用量对应`analytics/query`与`analytics/cache`。缓存键和先取消再失效的职责保持原语义，避免完成回调经读取装配或UI barrel牵入ConsoleShell/Recharts。

Support引用沿用既有Core的`/api/task/self`与`/api/log/self`读取及原响应解析，不新增Core协议。它们经ConsoleRequest显式GET白名单接入同一取消/超时/响应读取链，原样透传真正存在的Origin、不合成缺失来源；不为此给通用BFF暴露raw ConsoleAccess或放开任意`/api/*`。领域bootstrap或admin门禁可通过标准业务enabled配置阻止查询，但enabled本身不等于已缓存数据已撤销；领域须在权限撤回时隐藏并清理对应旧数据/附件，保留其他获授权资源。

`useConsoleQuery`提供资源级`reject(error)`供领域处理命令返回的已确认权限拒绝，复用同一denied标记和恢复策略。它只处理对应资源的unauthenticated/session-changed、非origin_denied的forbidden与404；普通命令网络/业务失败不篡改读取状态。普通资源拒绝立即取消该读取、撤销DTO并停止自动读，真实人工成功才能恢复；身份拒绝立即停用/清空整个私有scope并经既有恢复closure确认，即使该资源已不在cache也不吞掉身份失效。函数捕获原资源key与owner/epoch，迟到命令不能改新参数或新账号；不把secret/命令返回值放进Query，也不复制第二套权限状态机。

安全`refresh()`在请求前和完成后验证当前业务enabled、原资源key、scope与已提交生命周期；旧回调不能借live QueryObserver读取新参数，失效后不交付结果。它可返回`Promise<{data:T|undefined,error:AuthError|null}|undefined>`或立即undefined，对外解包DTO、不泄露私有denied封套。调用方仅在结果存在且error为空时将data视为本次读取结果；仍授权旧数据可伴随临时error保留。忽略返回值的UI显式void，读取结果的业务必须await并保留自己的scope/active检查；权限automatic停读不等于业务enabled=false，正确的人工恢复仍可读取。

Support观察到明确bootstrap禁用或admin权利撤回后，当前private client/epoch相应子资源不再接受SSR种子；重新授权由BFF或已有真实Query读取恢复。此资格是有限弱生命周期元数据，不存DTO、不以时间/对象引用冒充权限版本；admin撤回仅影响admin，未知/loading不作为已确认撤权。资格跨子Query移除、GC和重挂保持，旧epoch回调不能覆盖新epoch。代价是同epoch重新授权的新参数可能多一次BFF，避免未曾见过的旧SSR迟到复活。并行复合读取须让已知身份/权限/404拒绝优先于普通故障；其他失败和合法局部失败保留既有领域语义。

useConsoleQuery内部缓存采用有效DTO封套或不含旧DTO的denied权限标记，对外仍返回T和Query错误。拒绝后人工读取期间不能因Query暂时清error而恢复自动读；人工成功才由真实DTO替换标记。身份拒绝即使同步clear使Query.error消失，也必须实际触发ConsoleRecovery并确认恢复closure。T02已观察到Query.setOptions可在data为空时重新应用initialData；因此已存在成功/失败时间的query不再接收旧SSR种子，多observer不允许复活已清余额。普通网络失败保留仍获授权DTO，领域不复制第二份fetch/loading/data状态。

同一Query/epoch只消费同一个SSR结果对象一次，避免新消费者或重挂载重放旧拒绝而覆盖人工恢复成功。外层initial重新包装仍复用结果对象时也受此规则约束；通过弱引用的消费记录随Query及payload释放，不积累时间版本集合或保留DTO副本。dataUpdatedAt是读取时间，不是唯一、单调的协议版本；不能用其大小忽略新的SSR授权拒绝。新的结果对象仍按新的授权结果处理，包括服务端时间较小的拒绝；完整深克隆在缺少协议版本时也按新结果保守处理。身份边界后的所有SSR结果则继续由bootstrap门禁拒绝，与对象是否曾见过无关。

GET 使用 URLSearchParams 编码既有平面参数；mode 必须为 user/admin，数字按现有解析和范围校验，未知/重复参数拒绝而非静默改变语义。POST preview 使用 JSON，字段和值按现有契约校验，只允许一个渠道；体积限制复用现有受限读取能力并在实施中固定最小合理上限。请求只允许本站使用，不新增 CORS 放行；Cookie 完成认证，预期 owner 只用于阻止会话竞争，不能授予访问权。响应统一 `private, no-store`、`Vary: Cookie`、`nosniff`；浏览器 fetch 同源 credentials、`cache:no-store`。

### Origin 的明确例外

预览采用无副作用 POST，以保留浏览器真实 Origin 和现有本站校验，避免普通同源 GET 常不携带 Origin 的缺口。BFF 必须验证 Origin 等于现有配置 appOrigin 后原样传给 Core；缺失或非法时拒绝，不合成、不剥离、不改写来源。POST 不创建订单、不保存 intent，可被 Query 安全取消/重读。其他 GET 不为上游凭空合成 Origin；显式非法 Origin 拒绝，缺失 Origin 时按既有只读授权及 owner 规则处理。

这项选择不修改 Core 外部协议，也不假定 Core 接受 BFF 合成来源。写 Action 保留其现有 Origin/CSRF 校验。若未来确需 preview GET，必须另行核实可信来源契约并更新规格与回归。

### 响应、错误与部分成功

成功为 HTTP 200 的现有 `AuthResult<T>` 成功封套；服务端使用现有 parser，客户端验证封套及业务 DTO 后返回 data。顶层 false 或不一致响应进入结构化错误，保留 `kind/httpStatus/upstreamCode/retryAfterSeconds/field`，不得把上游原始响应、认证头或 secret 塞进 error。

新 console BFF 的状态策略：优先保留经过验证的既有错误 HTTP 状态；无状态时 validation→400、unauthenticated→401、forbidden/session-changed→403、rate-limited→429、timeout→504、network/configuration→503、invalid-response/business/unsupported/verification-required→502。这是新 facade 默认映射，UI 和重试仍以错误 kind/已知 code 判断，不凭某个 HTTP 数字推测业务。`aborted` 不重试，不承诺返回自定义 499；连接已关闭就停止写响应。

通用 transport 不递归抛出嵌套 AuthResult。provider 查询适配器只提取自己请求的渠道：该渠道失败成为该查询错误，另一个渠道独立显示。analytics trend 的临时失败仍为局部状态，totals/items 可显示；嵌套 unauthenticated/session-changed 必须上送认证恢复。权限范围沿现有service判断：analytics会将trend forbidden提升为整个analytics顶层拒绝，必须隐藏整个analytics结果，不能降级为只藏图表；其他资源拒绝同样尊重各域边界。普通 403 不清全账号；native Stripe/部分 support 403 当前可能无 upstreamCode，不能假定都能识别 origin_denied。

并行读取先选择身份拒绝，再选择已确认资源拒绝，最后沿原顺序处理普通错误；不能让account/stat/logs的普通故障掩盖另一支路的401、session-changed或资源403/404。analytics保留原trend局部边界：趋势接口404仍为局部读取失败，stat/logs成功时保留真实totals/items；它不单独撤销整个analytics，也不因另一路network就升级。stat/logs的404仍撤销对应analytics资源。origin_denied不作为资源撤权依据，原错误反馈与其他普通错误顺序保留。

## 查询键、缓存和失效

业务私有键形如`['account',issuer ?? null,id,'billing','wallet']`，通过通用accountQueryKey增加当前epoch前缀；查询和精准失效必须使用同一公共工厂。公共键形如`['public','models',normalizedFilters]`。键不含token、secret、函数或UI对象地址。普通分页含page/size；无限列表只在基键放筛选、cursor在pageParam；响应依赖语言则含locale，history另含model/kind。只使用真实契约存在的DTO/发布版本。

以下为设计初值；`staleTime` 不限制服务端最终校验，`gcTime` 仅作用于无人使用的内存数据。预览、密钥明文和执行意图不进入持久化/水合。

| 资源 | staleTime / gcTime | 自动刷新与旧数据 |
| --- | --- | --- |
| 公开模型目录（含报价） | 30s / 5m | 新挂载和重连时仅过期刷新；无焦点轮询；SSR快照与完整筛选入键 |
| 公开价格 | 30s / 5m | 过期重连；旧数据标记状态，Core 决定实际费用 |
| 能力 | 5m / 15m | 过期挂载/焦点/重连；已知渠道配置错误精准失效 |
| 余额 | 15s / 5m | 过期焦点/重连、结算/生成确认后刷新；暂时失败可留真实旧值 |
| 密钥及模型选项 | 30s / 5m | 过期挂载/重连、创建/撤销后失效；无 secret |
| analytics | 30s / 5m | 条件变化、显式刷新、关联事件；无周期轮询 |
| 工单列表/详情 | 15s / 5s；gc 5m | 过期挂载/焦点/重连、写后失效；不新增周期轮询 |
| 工单bootstrap | 5m / 5m | 过期挂载/焦点/重连；撤权资格跨子Query GC保留至epoch边界 |
| 接入示例 | 5m / 5m | 初始匹配免重读；选择完整入键；404/身份不符不能复用旧代码 |
| 公告 | 0 / 0 | 边界/可见恢复读取；领域时钟立即过滤到期项，失败隐藏feed，不能复用过期公告 |
| showcase manifest | 0 / 0 | 每次显式准备取最新匹配JSON；无自动焦点/重连；参考文件不缓存 |
| 公开auth站点配置 | 5m / 5m | SSR成功不重复请求；保留失败后人工/提交重试，无自动挂载/焦点/重连读取，不自动触发认证提交 |
| 生成历史/详情 | 15s / 5m | 写后/恢复确认、过期挂载/重连；不改变执行监控规则 |
| 支付预览 | 0 / 0 | 无焦点/重连/挂载自动重读；由当前有效输入与显式重试触发 |
| 订单/充值历史 | 0 / 5m | 周期读取受截止约束；历史保留focus/可见时单次读取，不重启周期；无额外通用重连轮询 |
| ledger 拒绝态 | 不缓存成功数据 | 错误不自动重试或焦点刷新；明确人工恢复入口 |

支付预览不使用 keepPreviousData；其他分页仅在同 owner/权限范围内保留旧页并标明正在切页，不把旧页冒充新页。active 数据不能单靠 gcTime 控制内存；无限页策略在实际数据量基线后决定，若设置上限须保留回滚/回看体验，不能任意截掉用户历史。

公开catalog的实际查询键另含本地SSR快照dataUpdatedAt，保持Provider稳定，使同筛选的新服务端发布创建新Query并消费其真实initialData，不由旧浏览器cache压住；不新增上游HTTP字段。该边界保留同ID卡片DOM/焦点和外层视图状态，避免key整个Provider导致交互子树重挂；无需effect复制SSR数据状态。

| 已确认事件 | 精准更新/失效 |
| --- | --- |
| 创建/撤销密钥成功 | 对应账号密钥列表 |
| 创建支付成功 | 原账号订单详情/列表，不预增余额 |
| Core 确认结算 | 原账号余额、订单、充值历史；ledger 保留未开放语义 |
| 生成完成/恢复确认 | 历史/详情、余额、相关用量 |
| 创建/回复工单、改状态 | 对应详情/页及相关列表，保留 version 冲突反馈 |
| 认证边界改变 | 停用/取消/清空旧私有cache并递增epoch，保留公共作用域 |

精准失效通过模块公共函数完成，不全局 invalidate。mutation 业务成功与刷新失败分别反馈，刷新失败不把已成功写入变成“请重新提交”。

生成确认影响原owner/issuer/epoch下同Core expectedModelId/kind的所有历史读取，包括不同locale/slug别名的活跃消费者；这些参数仍在各自query key中保留发布门禁与asset URL差异，不跨key直接复用DTO。精准选择该Core资源的查询，先取消旧读并重验scope，再刷新active、仅标记inactive过期，其他模型/媒体种类/账号不受影响。

文本确认仅关联余额与用量，不失效同ID媒体历史。完成receipt在每个intent或新授权恢复观察开始时捕获scope，旧完成不能live改绑；拒绝的receipt不消耗intent去重资格，后续同owner新授权恢复同一原intent仍可精准刷新。

### 公开认证站点配置边界

全消费者核对确认登录/注册的站点配置是远端JSON副本，须纳入公共Query；不属于认证会话状态机例外。新增GET `/api/auth/site-status`无查询参数、无owner要求，复用现有AuthService.getStatus投影，仅返回现有AuthSiteStatus（registerEnabled、passwordRegisterEnabled、passwordLoginEnabled及配置存在时的turnstile.siteKey），不缓存Core原始status、凭据、secretKey或会话。响应no-store/nosniff、不放宽CORS，显式错误Origin拒绝、缺失Origin不合成。SSR仍直调service并在实际读取完成时记录dataUpdatedAt，已确认的新SSR配置不能被旧浏览器缓存压住。

读取沿BFF→AuthService→AuthApi→AuthRequest传播signal，取消静默并清理监听/定时器；保留现有配置、客户端IP、实际Origin和错误分类。客户端通过公共Query合并同键人工重试，单调时间计算15s总预算、至多一次额外读取，不重试业务/权限/配置/无效响应，也不与上游重试相乘。初始失败不制造成功数据；取消/卸载/模式或导航变化后，迟到站点配置不能触发login/register、toast或跳转。站点配置Query和会话Query恢复proof无相互授权关系。迁移所有App/Screen/测试调用方后删除旧readAuthStatusAction，不保留raw Action回退或独立running Promise。

同mode/导航目标不变时，新的SSR站点配置时间或Query key不构成取消已发login/register的理由；读取取消与提交生命周期独立。既有服务端登录/注册会重新校验status，写cookie的Server Action可能返回当前页面新SSR，不能把这些权威服务端读取当作客户端重复BFF。验收分别断言初始成功免客户端读取、人工单次BFF、认证提交一次与合法成功导航，整体Core计数按实际SSR/提交预检阶段核实。

站点配置人工读取不允许被原生offline pause无限保留在queryFn预算之外。点击时即启动有界读取，离线失败结束当前提交；恢复网络不能自动继续提交原凭据，必须重新明确操作。仅为该无自动调度的公开人工查询设置适合此边界的networkMode，不改通用读取默认或认证状态机。

## 金额预览时序

选中态与原始金额立即更新。预设金额立即读取；自定义金额在最后一次输入约 300ms 后读取，每次输入重新开始等待，持续输入只提交停下后的最终有效金额。相同规范金额重复选择不请求。清空、非法金额、暂停、开始支付、卸载或切号丢弃待发值。初始金额和导航恢复也执行相同的有效性检查。

例如自定义输入在 t=0、t=80、t=160ms 依次变更为10、20、50，仅在 t=460ms 提交50。预设档位的选择立即提交当前金额。金额或边界变化立即撤销旧报价，不能根据旧的相同金额值复用此前的就绪状态。

Stripe 的业务参数包含 owner/provider/amountUsdCents；NOW 另含 payCurrency。实际 Query key 还包含账号 epoch 与本轮报价 generation，以隔离失效前后的结果。两者各请求单渠道，正常一轮最多两次 BFF、两次 Core 渠道读取；当前合并 BFF 内部也已发两次 Core 请求。不能把 BFF 数量增加藏成性能改善。自动重试额外尝试单独计数。

新输入立即使旧金额预览不可支付；防抖未就绪期间也不能沿用旧报价。取消失去订阅的旧读取；不保留中间参数队列、不等待旧慢响应后逐个执行。BFF/Core 可能已经收到取消前请求，不能承诺 Core 瞬时零重叠。相同 query key 共享在途请求，不取消仍有其他有效订阅者使用的请求。

Stripe 只缓存对应 StripePreview，不把封套中无关 payCurrency 当依赖。能力重新读取或变化、显式刷新、支付准备结束返回预览时，须先取消并移除旧预览，再按当前输入重新取；不能仅依赖相同金额的 gcTime 或把能力对象引用放进 key。能力禁用/暂停/清空金额/卸载/切号均取消待提交窗口和已失效读取。

能力领域Query可用内部封套记录DTO与成功读取标识，对外仍仅暴露业务DTO/Query状态；不新增HTTP/Core字段或持久化。读取标识在真实读取成功或新的SSR成功结果装配时产生，同一SSR结果经弱映射保持稳定，避免首次SSR手动种入误判成刷新。它用于识别同内容、同时间的真实重读，不加入preview键；能力重读开始即由Query原生fetch状态使旧报价失效，完成后以新标识保证同金额重新报价，不另存fetch/loading状态。

空值、中间输入、非法金额保持 idle；实际首次读取用现有 Spinner 与翻译 aria-label；离线暂停显示离线状态而非无限转圈。渠道最低额错误局部展示，未选渠道的 invalid_amount 不污染已选 Stripe；支付页的能力与预览共同网络失败均聚合一次全局反馈，不因两条 query 重复 toast。各渠道局部错误、禁用状态和重试能力仍保留；不同归一化错误或不同重试轮次不能被误吞。

发起支付的同步锁、新标签预开与清理、NOW 确认窗、Stripe 单次发起继续由支付模块负责。按钮事件使用当前规范金额、当前渠道及最新有效执行预览，Core 再校验最终金额；preview_changed 显示现有错误并允许用户明确重试。移除查询层不能消除输入/预览/执行一致性判断。

## 超时、重试、权限与写操作

普通 Query 默认在线模式，离线查询暂停并可在仍有效的作用域恢复。首次离线无数据不显示无限 spinner。读取的用户可观察总预算初值 15s，含重试等待；每次上游请求不超过现有配置与剩余预算。保留目录现有“动态模块下载+读取共15s”规则。认证续期由原控制器合并，不能因某个组件取消而撤销其他消费者共享的会话恢复。

重试只有一个所有者：普通读取至多额外一次，允许 network/timeout/明确临时502、503、504，以及rate-limited/429。429有有效Retry-After时仅在剩余预算足够时等待后重试一次；无有效Retry-After或超预算则直接反馈和保留人工重试入口，不用默认退避绕过限流。协议错误、validation、business、forbidden、configuration、unsupported、aborted 不自动重试。BFF 不再叠加重试；已有 CMS/SDK 内层重试的资源，Query 设为不额外重试。订单周期读取禁用单次 Query 重试，以原监控退避负责，避免两层放大。

取消接入 Query signal→fetch→Request.signal→业务请求→上游 fetch/响应读取，并区分调用方取消与超时、清理监听/计时器；鉴权结束后再检查取消，避免已离开的请求继续发业务读取。认证内部 I/O 与实际反向代理断连传播另行验证，不能把 Node adapter 的本地行为当生产保证。已发写入结果未知时只走原恢复规则。

unauthenticated/session-changed：立即隐藏并停用私有查询、清空旧cache并使epoch失效，调用现有认证恢复，恢复后重新读取。普通资源403/404：隐藏并清除该资源、设置禁止自动读取，允许既有显式重试恢复；不是logout。origin_denied：保留认证和原支付intent，只反馈来源错误并使该报价无效，不清其他获授权资源。临时失败保留真实旧数据与失效标识，不返回空成功或本地mock。

| 命令 | 执行和恢复规则 |
| --- | --- |
| Stripe create | 非幂等；retry=false、networkMode=always、无离线队列；发送前保留 attempted；未知后只读历史，不自动重新 pay |
| NOW create | 发送前持久化原 intent；仅显式恢复可按原 key/金额/网络/feeMode 请求；历史 intent 缺 feeMode 时继续省略 |
| AI 执行 | 保留原请求 intent/幂等及查询恢复；不把 SDK 流式调用包成通用 mutation 自动重放 |
| 密钥 create | 保留一次性 imperative 命令，secret 只交当前页面局部状态；仅 masked 列表进入 Query；关闭/切号清空 |
| 密钥 revoke、工单命令 | mutation 默认不重试、无离线恢复；工单保留现有 intent、version 和冲突协议 |

写操作使用同步的业务提交锁，不用 mutation scope 队列防连点。无网络时在入口反馈；即使浏览器网络判断不准，networkMode=always 的一次尝试也不能进入暂停后自动恢复的队列。支付确认以 Core 状态为准，前端不承担跨实例全局幂等保证；不新增数据库、消息系统、支付补偿或 Core 外部契约。

命令宿主组件卸载不等于账号Provider销毁。已收到Core明确成功且原scope仍有效时，仅执行相关Query的精准失效，让同账号其他活跃消费者更新；未订阅资源只标记过期。卸载后的组件状态、提示和导航仍保持静默，切号/issuer/epoch变化或Provider销毁后的旧结果不得影响新scope。未知或失败不能按成功处理。

订单只由一套Query调度：页面可见且有待处理项时工作，单次不重叠，失败间隔5s退避至30s，周期监控最多120s，终态停止周期；权限拒绝停止所有自动读取。必须区分两类既有行为：NOW订单详情在截止后保留人工刷新，不因焦点或重连重启周期；既有付款窗口expiresAt到期仍隐藏入口并做一次权威刷新，该业务事件不重置截止或恢复轮询。统一充值历史在focus或恢复可见时仍可做一次读取，包含120s后和终态后，但不重新开启周期、不重置截止。历史焦点/可见事件合并在途，不能与Query默认刷新形成两套请求；不新增重连触发。显式刷新有效但不自行延长原周期截止。媒体Blob/object URL/下载与引用计数继续由既有资源模块释放。

订单hook优先组合官方refetchInterval/refetchIntervalInBackground，通用console查询仅透传官方配置类型，不另造请求状态。分页可透传官方placeholderData，复用账号epoch隔离，只在同资源且仍授权的范围保留上一页；失败切页保留原成功页和可重试位置，资源撤权不得展示旧页。必要的120秒截止、退避和分页导航参数元数据有限地随生命周期保存，DTO/error/loading仍归Query。交错消费者必须以真实HTTP周期验证；只有实证官方机制不能满足唯一有效周期时，才增加最小领域协调，不能仅因Observer各有计时器便重建旧monitor。

统一历史的截止与终态周期停止跨分页共享，切页、人工刷新和焦点不能开启新窗口；退避和单次到期时机按对应Query保存。窗口按当前client、owner/issuer/epoch和历史资源隔离，随该family缓存生命周期释放，不积累账号/epoch映射；全family已经GC后新的访问可以建立新窗口，不能使稳定Provider在第一次120秒后永久失去周期读取。相关GET仍保留原Core不转发Origin的行为，BFF严格检查显式非法Origin且不合成缺失来源。

周期截止在真正queryFn执行前再次守卫，避免隐藏恢复或迟到的原生interval越界；取消沿官方Query revert，不制造成功时间或新错误。人工、付款窗口到期、历史焦点以及已确认写后的相关活跃资源失效读取属于受控的一次读取许可，仍服从原owner/epoch与业务门禁，不重置周期。许可弱随Query，执行或官方promise结算/取消后释放，不复制请求Promise或远端状态。

## 性能与实施前条件

同一生产构建方式、固定 CMS/Core fixture、网络/视口/浏览器，保留迁移前后原始资源数据；分别测冷进入、同账号返回、切号、慢网、连续选择和长列表。记录 LCP、交互响应、TTFB、请求完成p50/p95、BFF/Core次数、传输字节、JS加载和内存释放，不用 Query 隔离探针冒充应用性能。

硬标准是去重、无水合重复、无新增客户端依赖瀑布、无持续资源增长、符合已有公开页面预算。现有性能文档声明首页首批脚本280KiB，但当前测试需重新核实实际消费；未执行生产测量前不声称达标。时延相对基线的噪声范围由实施 T01 先测定并固定，之后不得为通过改阈值。上游不可用时保持其他独立功能可用，不承诺本次迁移提升后端基础设施 SLA。

T01已从npm官方latest元数据核实稳定版`@tanstack/react-query@5.107.1`，React/@types/react peer为`^18 || ^19`，实施精确锁定此版并实测Next16/React19装配；不顺手升级其他依赖。本文没有依赖真实生产付款、CMS写入或新外部服务才能确定的决策；生产断连/真实性能保留为后续明确未验收项。

E2E临时内容fixture使用既有`ONEASTER_E2E_CONTENT=1`及`.next/e2e`目录。在此环境关闭Next开发持久文件缓存，保留普通开发和生产构建的既有缓存配置；不更换bundler或升级Next。原因是同路径保留缓存的A/B/A已复现：默认true时登录前framework HMR版本查找失败并连续reload，唯一改为false时原单例通过，恢复true再失败。该装置修复不改变产品读取/权限/支付语义，不以清缓存、增加重试、延长超时或放宽断言通过验收；仍须以修后的两模式业务用例和四门禁验证。具体native缓存恢复缺陷不在本仓库修补，保留内部trace和官方同版本源码依据。

## 官方依据

- [Query 默认行为](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults)：需要显式资源策略。
- [Query 函数与错误](https://tanstack.com/query/latest/docs/framework/react/guides/query-functions)、[取消](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation)：适配 AuthResult 与 signal。
- [SSR](https://tanstack.com/query/latest/docs/framework/react/guides/advanced-ssr)：请求隔离、水合和数据所有权。
- [网络模式](https://tanstack.com/query/latest/docs/framework/react/guides/network-mode)、[mutations](https://tanstack.com/query/latest/docs/framework/react/guides/mutations)：离线暂停、重放与串行队列不是业务幂等。
- [禁用查询](https://tanstack.com/query/latest/docs/framework/react/guides/disabling-queries)、[无限列表](https://tanstack.com/query/latest/docs/framework/react/guides/infinite-queries)：idle/loading 与分页边界。
- [当前安装 Next 文档](../../../node_modules/next/dist/docs/01-app/02-guides/server-actions.md)：客户端 Action 逐个调度，读取通道需要迁移。
