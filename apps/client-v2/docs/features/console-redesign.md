# 控制台个人与企业空间、Token 明细与对账导出

控制台以**工作空间**统一组织个人账号与已加入的企业团队，提供全局空间切换、分组导航、四位小数 Credits 精确展示、逐笔 Token 使用记录详情、多维汇总与财务对账 CSV 导出。

## 控制台布局与交互

- 顶栏与正文共用侧栏内侧的逻辑起点。手机留白 16px，平板 24px，桌面 32px。折叠侧栏后主区获得全部释放宽度，表单限制行宽，表格和图表使用剩余空间。RTL 镜像布局。
- 订单详情归入账单，搜索支持本地化快捷入口。搜索框处理结果导航，分类和结果按钮按各自焦点响应键盘。
- 充值初始不预选金额，仅显示左侧金额区。选择档位或输入有效金额后，右侧列出可用的独立付款按钮。清空金额时隐藏付款区。手机依次展示金额和付款方式。未决稳定币请求单独显示金额、币种与网络。只允许显式恢复原请求，沿用原幂等键。存储失败给出反馈且不创建订单。每个付款入口支持键盘聚焦与激活，预设和自定义金额沿用当前语言的小数格式。
- 日期查询边界为左闭右开，结束日期输入框显示最后包含日。未编辑的范围保持原始精度。请求诊断按列核对完整性，任一行缺值则该列汇总显示 `-`，保留真实零值。
- 工单列表、提交表单和会话为三个独立视图，桌面和手机使用同一条操作路径。列表只查摘要，点击工单后加载对话，返回时保留筛选、页码和工单位置。新建和回复使用同一编辑器，提交成功后按返回的 ID 打开工单。草稿与已完成上传按账号和工单或新建来源隔离。关闭前确认，关闭后才能显示已关闭的反馈。详见[工单接口与操作流程](support/DESIGN.md)。
- 单个字段未上报时显示 `-`，真实零值按原值展示。整张表、图表或列表为空时用简短文字说明缺少哪类内容。加载和读取失败沿用各模块的反馈与重试操作。
- 以上交互沿用现有公共入口、HTTP 与 DTO、权限、持久化格式和运行配置。测试覆盖控制台入口、支付中断、对账边界、长列表、键盘及窄屏。
- 侧栏包含空间切换、业务导航、开发资源与账号标识。桌面侧栏可折叠，低高度窗口可滚动到所有入口。移动端使用键盘可关闭的抽屉，顶栏提供搜索、主题、语言和账号菜单。
- 个人总览按余额与使用指标、趋势与模型分布、最近请求、API 接入排列。钱包与分析数据独立展示。总览和密钥页共用公开接入配置，OpenAI 使用公开源加 `/v1`，Anthropic 使用公开源。缺少配置时不展示固定地址。
- 个人密钥页按名称搜索，状态仅筛查当前页，可选启用、停用、过期、预算耗尽和已撤销。分页超出最新结果范围时提供返回有效页的操作。空列表提示未找到密钥，保留筛选重置与翻页操作。
- 通过 `/console/keys?create=1` 进入个人密钥页时，页面根据目标路由参数打开创建表单。普通入口默认仅展示密钥列表。只有用户提交表单才创建密钥。
- 窄屏中，请求表的详情表头与操作列一起固定在行尾，横向滚动时遮住下方文字。使用量汇总与明细以网关实际返回的范围为准。缺少的数值用 `-` 显示，保留实际零值。请求表只展示网关提供的字段，不推断执行结果或模型类型。记录时间使用浏览器本地时区，完整小时聚合范围与逐笔查询范围分别标明。
- 界面重排沿用既有路由、查询边界、支付生命周期、权限和国际化资源。验证涵盖聚合与分页口径、键盘详情、筛选及导出、支付切换期间的创建锁、短屏和 RTL。

## 数据与交互边界

- 用量页的请求诊断按当前页记录统计，用筛选后的样本查看耗时、Token 和模型汇总。成功率和首 Token 延迟需要独立数据，不能由扣款或请求时长推断。密钥详情可查看预算、最近使用、调用量和限速。
- 钱包支持 `?tab=orders`、`?tab=ledger`、`?tab=invoices`。未指定标签或标签无效时显示在线充值。账务流水按事件和标识检索。发票资料在浏览器内整理成可复制的摘要。当前标签页通过账号范围的 InvoiceTicketProvider 将摘要一次性带到新工单草稿，用户核对后自行提交。企业资料不写入 URL 或持久化存储。
- 团队负责人在团队用量视图查看项目成本与审计。报表筛选只处理当前展示范围，CSV 只导出匹配项。无记录时保留表头，区分列表为空和筛选无匹配，不生成示例行。
- 钱包标签由 `resolveBillingTab` 解析。新增报表复用控制台公共组件 `ConsoleReport`，这些视图使用前端展示参数，现有 HTTP 请求、响应校验、支付动作和权限边界保持不变。

## 空间架构与菜单

- **全局空间切换器**：位于侧栏顶部及移动端抽屉，读取 `/oneaster/v1/teams/capabilities`、`/oneaster/v1/workspaces` 与 `/oneaster/v1/teams/received-invitations`，在「个人空间」与各个已加入团队间切换，并在底部展示待接受的团队邀请数量。
- 控制台入口 `/console` 按当前账号的团队列表打开企业空间总览。优先选择状态正常且由当前账号负责的团队，其次选择列表中的第一个团队。没有团队或无法读取团队列表时展示个人总览。手动选择「个人空间」或点击其总览入口时使用 `/console?workspace=personal`，刷新时继续展示个人总览。
- 顶栏展示当前工作空间名称与角色或状态，账号菜单提供个人资料与退出登录入口。
- 右上角账号菜单中的「个人资料」打开 `/console/profile`。页面从原生 `GET /api/user/self` 读取账号数据，逐行展示用户名、显示名称、邮箱和用户 ID。「修改密码」按钮打开验证弹窗。已有密码的用户按网关为 `account.password.change` 返回的可用方式完成验证，随后通过原生 `PUT /api/user/self` 提交当前密码和新密码。安全证明留在服务端，改密成功后将网关轮换的访问令牌写入当前加密会话。网关会撤销其他登录会话。Passkey 使用当前 Client 的实际 Origin 与网关选择的已登记 RP ID。
- **路由与菜单分工**：
  - 个人空间（`/console?workspace=personal`、`/console/usage`、`/console/keys`、`/console/billing`、`/console/teams`、`/console/support`）：按「工作空间」「财务与对账」「组织管理」「支持」「探索更多」分组；侧栏顺序保持团队管理位于工单之前；资金与账单页（`/console/billing`）提供在线充值、充值记录、账务流水和发票标签，订单回调详情页保留 `/console/recharges/[orderId]`。
  - 企业空间（`/console/teams/[teamId]` 及其子路由 `/usage`、`/keys`、`/billing`、`/members`）：按当前成员角色与团队能力动态显示总览、用量与对账、API 密钥、额度与资金流水、成员与邀请；无效 UUID 返回 404。
  - `/console/teams` 保留团队列表概览与收到的邀请处理入口，并提供「进入团队空间」直达对应团队路由。未加入团队时优先展示收到的邀请。邀请功能已开启且邀请列表确认为空时，用户可复制当前用户名，交给团队负责人发送邀请。未启用邀请时仅说明尚未加入团队。
- 个人空间的页面标题和加载状态直接展示页面名称与可用操作。「最近请求」展示标题、时间范围和「查看全部」入口。新建工单的填写提示随对应表单字段展示。

## 使用展示、Token 明细与对账口径

- **四位小数无损精度**：`CreditAmount` 默认精确到 4 位小数（`1 micro = 0.0001 Credits`），避免个人明细与钱包展示截断造成加总误差；汇总区与详情抽屉同时展示按 `100 Credits = $1` 换算的 USD 等值。
- **统一对账日期控件**：支持 `今天 / 昨天 / 近 7 天 / 近 30 天 / 本月 / 上月 / 自定义日期`（受网关 31 天上限约束），默认按用户本地时区计算日期边界与展示时间。
- **趋势中的零值**：个人趋势有聚合记录时，按 Core 返回的 UTC 日统计范围绘制，无匹配记录的日期以零值连线，悬浮提示显示 `-`。团队消费金额和结算请求数也经过没有结算记录的零值时段。成员活动对查询覆盖的无请求日期显示零值，对未覆盖的日期和未上报的指标保留缺口。
- **个人总览 vs 用量与 Token 记录**：
  - 总览（`/console?workspace=personal`）：展示个人钱包、近 7 天和近 30 天切换与「查看全部」跳转、核心统计、趋势图（支持 Token 与消费金额双视角，源自 `/oneaster/v1/dashboard?view=overview` 真实桶数据）、Top 模型排行（源自 `/oneaster/v1/dashboard?view=overview` 返回的 `models[]`，点击下钻至 `/console/usage?model=...`）以及最近 8 条 Token 记录预览。
  - 用量与 Token 记录（`/console/usage`）：提供日期预设与自定义区间、模型联想筛选、逐笔明细内的当前页请求 ID 筛查、每页条数切换（`20 / 50 / 100`）、核对汇总条，以及三个标签页。
    - **逐笔 Token 明细**：展示时间、可点击模型、输入 Token、输出 Token、总 Token（`BigInt` 精确加总，缺失与真实零值区分）、4 位小数消费、耗时、可一键复制的请求 ID 和详情按钮。表内只列出逐笔记录，汇总金额在顶部统计区展示。点击行或详情打开右侧 `@base-ui/react/dialog` 详情抽屉，展示完整标识、浏览器本地时间、Token 拆分、微积分原值、复制对账摘要与发起工单入口。摘要中的时间按当前语言格式化，并附当时的时区偏移。
    - **趋势与汇总**：展示趋势图与按模型汇总表（含请求数、Token、消费、占比、查看明细与导出按模型汇总 CSV）。
    - **请求诊断** 提供请求记录和模型两个视图。按当前页检索请求、错误码和模型，从模型汇总可返回对应的请求记录。
- **企业团队对账视图**：
  - 团队总览（`/console/teams/[teamId]`）：在顶栏深色余额卡中展示团队资金池/成员额度分布进度条，团队负责人可按本地时区切换日期预设（今天/昨天/近 7 天/近 30 天/本月/上月/自定义），直观查看 5 项核心用量 KPI（含输入/输出 Token 占比条）、团队使用趋势图（按 UTC 小时或日分桶，支持 Token 输入输出堆叠柱状图、消费金额面积图与结算请求数面积图切换）、按模型消费分布环形图与排行，以及按成员输入与输出 Token 横向堆叠柱状图，支持总 Token 和消耗积分切换排行及保留期间下钻。
  - 团队用量（`/console/teams/[teamId]/usage`）：基于 `enterprise_settlement_receipts` 账本数据，提供日期预设与自定义区间、模型筛选、5 项汇总（结算请求数、输入 Token、输出 Token、总 Token、消耗积分与 USD 折算）、按成员汇总表与按模型汇总表（含总 Token、占比与表尾合计行），并支持导出按成员汇总 CSV 与按模型汇总 CSV；普通成员访问时清晰提示权限边界。
  - 团队资金流水（`/console/teams/[teamId]/billing`）：展示资金池概览及支持类型筛选（授额/扣减/分配/回收）、成员 ID 搜索、筛选小计与导出资金流水 CSV。
  - 团队密钥（`/console/teams/[teamId]/keys`）：始终展示 API 接入地址卡片，列表显示允许模型并支持按名称与状态筛选。创建表单仅要求名称非空，模型范围和有效期由网关核验。
- **个人钱包与充值记录**：
  - 资金与账单页（`/console/billing`）统一呈现余额卡片（4 位小数 + USD 折算）及钱包标签页。
  - 切换标签保留输入金额与进行中的结算状态。各付款入口独立展示报价，未提供报价时显示 `-`，有明确手续费时显示费用。按实际净结算入账的稳定币订单单独标识扣费前额度，最终金额以支付页为准。
  - 充值记录标签页（`/console/billing?tab=orders`）提供当前页订单号搜索与状态筛选、当前页汇总（订单数、美元总额、已入账 Credits）与导出充值记录 CSV。

## 导出规范

- 服务端全量 Token 明细导出（`/api/console/requests/export`）通过「导出对账数据」弹窗触发，导出前预览时间范围、模型筛选、预计条数与金额合计，超过 10,000 条上限时主动提示缩小范围；下载使用含空间、报表类型、日期区间与时区的规范文件名。
- 汇总对账单、团队资金流水与个人充值记录 CSV 均使用 UTF-8 BOM、CRLF 换行、纯无千分位数值（4 位小数 Credits + micro 原始整数），并对 `= + - @ \t \r` 开头单元格执行公式注入转义。

## CMS 界面消息同步清单

本次在以下命名空间新增了界面消息键，已同步更新 `src/i18n/message-contract/*.json`、`docs/contracts/ui-message-contract.json`、`docs/contracts/ui-message-seeds.json` 及本地 12 套测试资源；上线前须通过 CMS CLI 在已启用语言补齐并发布：

- `console`（11 键）：`financeGroup`、`orgGroup`、`supportGroup`、`switchWorkspace`、`personalSpace`、`teamSpaces`、`teamOverviewNav`、`teamUsageNav`、`teamBillingNav`、`teamMembersNav`、`copyUserId`
- `analytics`（41 键）：`core.totalTokens`、`core.usdEquivalent`、`core.presetToday`、`core.presetYesterday`、`core.preset7d`、`core.preset30d`、`core.presetThisMonth`、`core.presetLastMonth`、`core.presetCustom`、`core.customStart`、`core.customEnd`、`core.maxRangeHint`、`core.tabLogs`、`core.tabBreakdown`、`core.chartTokens`、`core.chartSpend`、`core.pageSubtotal`、`core.queryTotal`、`core.modelBreakdown`、`core.share`、`core.viewLogs`、`core.details`、`core.recordDetailTitle`、`core.recordId`、`core.utcTime`、`core.localTime`、`core.rawMicro`、`core.copySummary`、`core.copiedSummary`、`core.openTicket`、`core.exportDialogTitle`、`core.exportLogsOption`、`core.exportModelsOption`、`core.exportPreviewRows`、`core.exportPreviewCharge`、`core.exportLimitWarning`、`core.exportConfirm`、`core.exportSuccess`、`core.resetFilters`、`core.pageSize`、`core.requestIdFilter`
- `teams`（13 键）：`openWorkspace`、`exportByMember`、`exportByModel`、`exportFunding`、`totalTokens`、`summaryTotal`、`filterKind`、`allKinds`、`searchMember`、`memberUsageNotice`、`frozenReadOnly`、`viewUsage`、`share`
- `billing`（2 键）：`live.exportOrders`、`live.ordersSummary`
