# 控制台接入自主 Core

状态：定稿。级别：大。以 feature-dev-v2 实施新能力，借用存量盘点、施工图和验证三件文档；沿用现有组件体系，密钥页面使用面向个人用户的紧凑工具栏与列表布局。

## 1 用户裁决与边界

用户授权从当前 main 及全部未提交文件创建隔离 worktree，完成 C 端认证和控制台接入、补齐必要 UI 与字段，完成后合并回原工作区。不得连接管理后台或 LLM gateway 接口，不 push/publish。基线 HEAD 为 6ef18eabc705186e844e2d72d5bc730476658561；已有 staged、unstaged、untracked 内容单独保存为 Git tree，仅用于差量核对，不提交他人修改。

当前统一入口为 https://api.oneaster.ai，提供 Core /core/*、/v1/* 与插件 /oa/*。Core 已具备公开注册与 NOWPayments 充值。本次集成验收接入现有账户登录和控制台；注册由独立任务实现，当前客户端服务仍映射注册关闭，不调用旧不存在端点或 admin/users 代注册。充值按 NOWPayments 能力接口展示支付方式与金额范围，订单状态决定是否到账；具体边界见 [NOWPayments 用户端充值](../nowpayments/DESIGN.md)。模型广场和在线试用由所属模块负责。

## 2 已核实契约

来源：后端 backend/core/internal/core/{server,auth,ledger,usage,usage_query}.go 与 deploy/local/nginx-local.conf.template。业务、登录和注册统一使用服务端 ONEASTER_API_ORIGIN；入口必须支持受信代理令牌和已验证单一客户端 IP，避免将所有 BFF 用户合并到同一登录限流桶。/core/internal、/core/v1/admin、/v1 不进入客户端服务路径集合。旧 /api/user/* 返回 404。

| 功能 | C 端契约 | 语义 |
| --- | --- | --- |
| 站点能力 | GET /core/v1/status | registration 为 invitation/password/email_verification；password_login_enabled 是必填布尔值，独立控制现有账户登录；payment_enabled 为公开支付状态，具体渠道另查能力接口，currency=CREDITS，100 credits/USD，10000 micro/credit |
| 登录 | POST /core/v1/auth/login | username/password；data.access_token、expires_at RFC3339、user.id 十进制字符串、username；无 refresh/cookie |
| 本人 | GET /core/v1/me | Bearer；字符串 id、username、balance_micro、reserved_micro；安全投影不向浏览器返回 token/管理标志 |
| 退出 | POST /core/v1/auth/logout | Bearer；data=null；确认成功或401后清本站 cookie |
| 密钥 | GET /core/v1/keys/search；POST /core/v1/keys；DELETE /core/v1/keys/{id} | search/model/status 与 page/size；items/total/page/size；models 选填，留空允许全部模型，填写时最多 50 个，由模型选择面板提供公开型号；budget_micro 选填，留空无限制，填写时须为不超过钱包余额的正数且最多四位小数；expires_at 选填，留空永不过期，填写时须为将来 UTC 时间；Core 校验错误按原样反馈；五态按后端展示；秘密只显示一次 |
| 密钥模型选项 | GET /core/v1/models；GET /core/v1/task-models/public | 文本模型按当前会话路由组返回可用性；图片和视频使用公开任务目录，受 Core 公开目录的 default 组规则约束；文本取 id，任务取 model，均不使用任务数据库 id |
| 用量 | GET /core/v1/usage；GET /core/v1/requests | 聚合与请求列表必须使用相同过滤、UTC区间；服务端分页，不把首屏当全量 |
| 流水 | GET /core/v1/ledger | 当前会话钱包流水，不伪装为支付订单 |

成功信封为 {success:true,data:T}，错误信封为 {success:false,data:null,error:{code,message,type}}。HTTP与success同时验证。401、403、429、5xx、超时、非法响应分别归一化为现有 AuthResult 错误；后端文本只作为有界纯文本。ID、计数、Token和微额保持十进制字符串/BigInt直到格式化，账务delta允许负号，合法大整数不能被截断、归零或因Number范围被拒绝。1micro=0.0001credit；可用余额=余额-占款。

## 3 模块与生命周期

认证继续使用既有 Provider/store、Server Actions 和服务端密封 cookie；迁移远程协议为 Core 单轨，删除旧密码加密/refresh依赖与相应旧契约测试。会话只有一小时 expires_at，到期返回登录，不虚构可刷新的会话。auth/server 提供已认证服务端执行端口，console 通过公共入口调用，不 deep import cookie或将token传给客户端。每个动作独立验证会话和来源；页面验证并不能替代动作授权。跨账号渲染/晚返回不得更新新账号资源。真实身份按已验证的 Core issuer 和用户 ID 绑定，动作与 CSV 导出同时比较两项；初次登录响应没有 issuer，恢复或服务器快照经 /me 核实后注入公开用户投影，缺失或非法 issuer 为非法响应。

console 公共服务负责封闭 C 端路径、错误映射、响应预算和分页校验；keys、analytics、billing 各自负责DTO投影、业务规则和UI。页面只装配服务和动作。复用现有 Dialog/Button/Input/Table/Pagination/Chart；共享的加载/错误/重试UI保持无业务权限职责。产品运行时不保留本地演示资源或 DemoProvider，受保护 console 只消费真实 Core 本人资源；来源缺失、请求失败与空结果均不补造账号、密钥、余额或记录。退役裁决见 [本地演示架构退役](../../architecture/legacy-demo-retirement/DESIGN.md)。页面鉴权失败返回可恢复边界，account Context 提供统一的认证终态恢复端口；资源、密钥列表/创建/撤销和导出遇到 unauthenticated 或 session-changed 时由外层边界恢复。外层按错误引用与 SSR recoveryKey 防重，恢复中卸载私有子树和弹窗，旧 RSC 重新挂载不会循环恢复；503 保留重试反馈。

密钥页只在页面顶部展示标题与说明；列表卡片内由搜索、精确模型 ID、状态选择及应用/刷新操作组成全宽工具栏，窄屏分行排列。提交表单应用筛选并回到第一页，刷新保留已应用条件，不应用输入草稿。表格继续支持横向滚动，保留完整字段和可访问操作。

概览钱包、概览统计、用量、密钥、充值钱包、流水、充值记录和订单详情的刷新入口复用基础 `RefreshButton`。请求期间按钮显示旋转图标、声明 `aria-busy` 并禁用重复点击；减少动态效果偏好下保留静态图标。刷新沿用各页现有 Core 查询、筛选与分页，错误继续进入原有反馈和重试入口。该组件只表达请求状态，不改变 HTTP/DTO、持久化、配置、身份边界或异步任务生命周期。

创建密钥在同一 Dialog 内切换表单和模型选择面板。表单保留名称、预算、已确认型号和到期时间；模型面板提供按完整型号内容搜索、多选、全选、清空与已选数量，最多选择 50 个模型，留空允许全部模型。全选只影响当前搜索结果中的可用模型，保留搜索范围外的选择；再次取消全选仅移除当前搜索结果，部分选择显示半选状态。加载中、读取失败、无匹配结果或仅有不可用模型时，全选不可用。只有确认操作保存选择，取消、返回和 Escape 保留原选择并恢复选择按钮焦点。不可用文本模型保留状态但禁选；再次读取目录时已不可用或已移除型号不进入确认结果。目录请求失败显示真实错误与重试，空目录保留空状态，任一目录失败不拼接部分结果；不提供手输或本地模型兜底。服务只向浏览器投影型号字符串与可用性；每次读取均校验账号与 issuer，离开面板后忽略晚返回，请求由既有超时边界收尾。文案维护与 CLI 发布顺序见 [当前消息交接](../../contracts/ui-message-handoff.md)。

预算使用字符串编辑，只接受数字和一个小数点，保留最多四位小数及删除重输状态；非法键入或粘贴保留原值并展示字段错误，修正前不提交。额度留空表示无限制，填写时由 BigInt 精确转换为 micro，并校验为不超过钱包余额的正数。选择交互文案由 new-cms 当前发布消息通过共享 next-intl Provider 装配，客户端不选择消息版本，本地翻译仅用于测试与契约约束；模型资源始终来自 Core。

密钥页在列表上方展示 OpenAI 和 Anthropic（Claude）兼容协议的可复制 Base URL，地址来自独立运行时公开配置，路径及未配置行为见 [API 接入地址](API_CONNECTION.md)。

控制台会话恢复、身份快照等待和路由加载使用同一 `ConsolePageSkeleton`。保留当前页面的公开标题、说明、指标标签和表头，用基础 `Skeleton` 组件表示尚未读取的数据与操作区域；密钥、概览、用量、钱包和流水采用各自的页面结构。加载状态通过仅供辅助技术读取的状态文本与 `aria-busy` 表达，动画遵循减少动态效果偏好。鉴权完成前不挂载私有数据或操作；恢复失败继续展示真实错误与重试入口。路由 `loading.tsx` 复用该结构，不改变认证、错误恢复或请求契约。

密钥、请求明细和钱包流水直接复用 `components/data-table/table-pagination.tsx` 的 `TablePagination`，不经 console 公共入口转发。分页接受字符串总数与数值页码、页大小，计数与总页数以 BigInt 精确计算；调用方传入 Core 页码上限 1,000,000。总记录少于 10 条时隐藏整个分页区域，10 条起显示范围、上一页/下一页和可点击页码；较多页时保留首页、末页和当前页附近页码，并用省略号收拢。当前页具有可访问标记，加载时禁用导航，数字沿用当前语言。公共导出和三个页面调用方同步迁移；HTTP/DTO、持久化、配置与异步请求生命周期保持现有契约。

## 4 一致性与资源预算

单次上游请求沿用配置1至10000毫秒，必须中止并清理timer；JSON体最大2MiB，CSV独立文件边界最大8MiB，校验text/csv和附件头，保留导出范围、行数与精度头，413/429明确反馈。列表单页最多100，使用page/size/total分页，无cursor或has_more，禁止无限循环抓全量；筛选改变重置页码，导出与页面复用同一显式UTC [from,to) 范围和筛选。读取不跨请求缓存个人数据。写操作等待确认后更新UI，不乐观宣告成功，不自动重试创建Key等非幂等写。NOWPayments 待确认订单使用所属页面内的有界轮询，无新增全局用户单例。

真实概览组合钱包余额、逐笔调用记录和 Core 概览聚合。图表坐标使用 Number 近似值以满足 Recharts 绘图；汇总、表格、工具提示和金额展示保持原始十进制字符串与 BigInt 精度，不能从图形坐标反推账务。有聚合记录时，趋势图沿 Core 统计范围绘制，折线经过无匹配记录日期的零值圆点，悬浮提示说明暂无匹配记录。请求state五态与billing_state三态独立展示；unknown+settled不是completed，forwarding不是失败。请求列表的 null Token、消费和耗时以 `--` 显示，悬浮提示沿用当前语言的缺失数据说明；实际零值继续显示数值。缓存Token已包含于prompt，不重复相加。Key状态包括active/disabled/expired/revoked/exhausted；后端无lastUsedAt，不能显示“从未使用”。CSV经专用BFF调用/requests/export，使用相同过滤，不从首屏导出所谓全量。

控制台的日期范围、密钥创建/到期日期、请求与流水时间、趋势横轴和工具提示使用当前语言及浏览器本地时区。日期采用该语言的数字日期顺序，包含完整年份；时间采用补零的 24 小时制，午夜为 00:00。日期与时间始终保持单行，窄屏表格通过既有横向滚动访问完整内容。请求、流水、密钥和充值订单精确到秒，范围和趋势工具提示精确到分钟。完整时间与 UTC 偏移通过悬浮提示及辅助技术标签提供，夏令时回拨时仍可区分同一钟点的两次记录。语言格式使用 CMS 语言定义的 `htmlLang`，路由 `code` 用于页面与消息寻址。

数字时间在隔离的 LTR 元素中显示，移除格式化结果中的双向排版控制字符，保证 RTL 页面内日期与钟点的数字顺序清晰。服务端与首次水合阶段以 Skeleton 占位，浏览器就绪后通过统一日期格式化能力显示本地时间，避免时区差异造成水合错误；语义化 `time.dateTime` 保留原始时间戳。趋势横轴展示短日期，非法日期标签省略日期，Token 数量继续按原始大整数精确显示。查询、导出和每日聚合边界继续使用 Core 的 UTC 契约，展示转换不改变筛选范围或重新划分统计桶。

## 5 测试口径

存量不变量：首页视觉、语言URL/RTL、认证隔离/跨标签协调、HttpOnly密封、来源与客户端/服务端边界、公开页面bundle不包含认证运行时。新规格：Core响应、字符串大ID、会话到期/撤销、邀请状态、Key异步创建/撤销/失败/重复提交、同账号分页、聚合与明细过滤、空/畸形/超大响应、超时清理、微额与符号、支付渠道能力与订单状态。

先增加旧协议404/新Core响应导致当前实现失败的回归证据，再迁移。使用既有TLS浏览器装置改为Core协议，新增普通用户A/B的资源隔离与状态化Key旅程；覆盖列表、写操作与导出过滤。真实本地8081另验收登录/me/keys/usage/requests/ledger/logout，凭证只在进程内读取，不入库，不打印；未配置模型时不虚构付费调用。

独立审查文档与最终差量，假设实现错误，逐项处置。四门为bun run lint/typecheck/build/test，另运行受影响认证与console E2E。覆盖率只补不降，记录statements/branches/functions/lines及现有局部门禁实际结果。

## 6 文案与上线依赖

控制台消息键、参数和译文统一维护在 [当前消息交接](../../contracts/ui-message-handoff.md) 的完整契约及种子中。时间展示、时间提示与统计说明沿用现有消息键；CMS 通过原生修订管理文案，不改变 ICU 参数契约。

当前 Core 的单实例互斥和启动恢复语义不能支持直接横向扩容。后端高可用实施由 [#1](https://github.com/juyuanzhisuan/oneaster-backend/issues/1) 总纲及 #2 至 #5 跟进；本次前端接通和接口错误隔离不代表整个部署已高可用。生产仍需配置站点 HTTPS、可信入口、独立会话密钥、受信登录代理凭据和正确 Core 路由。
