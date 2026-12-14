# 新网关客户端对接

客户端分支：`codex/new-gateway-client-integration`。联合验收版本：oneaster-gateway `c40c8b4cc29bef6b7df27f9b7c7e9128096f1530`（PR #34）。本仓保持现有布局、样式、导航和 CMS 内容来源；账号和执行请求使用新网关。前后端独立部署，使用新 PostgreSQL 数据库，不导入旧账号、订单或执行记录。

## 配置与来源

服务端 `ONEASTER_API_ORIGIN` 填新网关 base URL；隔离实例是 `https://api.oneaster.ai/gateway-test`。代码保留前缀并追加下表路径，不填 `/v1` 后缀。`ONEASTER_PUBLIC_API_ORIGIN` 是 Key 页展示的公开 base URL，页面追加 `/v1`；未配置不显示内部地址。CMS、本站及 SEO Origin 仍不带路径。

`ONEASTER_APP_ORIGIN` 必须与浏览器访问地址一致，且加入新网关来源白名单。BFF 将真实 Origin、Referer、User-Agent 转发给新网关。反向代理覆盖 `ONEASTER_CLIENT_IP_HEADER` 为单个真实地址；Next 端口仅供可信代理访问。HTTPS 局域网开发使用现有 TLS 配置。登录代理和 Core 服务令牌不再使用，删除旧环境变量。

`ONEASTER_SESSION_KEYS` 是服务器 Cookie 密钥环，与网关凭据分开保存。JWT、SID 和 `new_api_refresh` 存在绑定本站 Origin 与网关 base URL 的加密 HttpOnly Cookie 内，不进入 JavaScript 存储、URL、日志或源码。切换 base URL 后重新登录。原生账号由 native 数字 ID 投影为字符串；身份 issuer 是配置的网关 base URL。

## 请求矩阵

浏览器保持现有同源 BFF/Server Actions，以下是 BFF 发往网关的路径；测试实例均带 `/gateway-test` 前缀。

浏览器同源接口及 BFF 发往网关的请求使用当前页面语言作为 `Accept-Language`。公开模型目录和定价请求按页面语言分别读取，不跨语言合并待处理的上游请求。

| 功能 | 网关接口 | 客户端边界 |
| --- | --- | --- |
| 状态 | `GET /api/status` | 开关来自实际状态；需要邮箱／安全验证的流程当前显示不可用 |
| 密码能力 | `GET /api/user/login/encryption-key` | 按原生版本加密；不支持的方法显示不可用 |
| 登录／注册 | `POST /api/user/login`、`POST /api/user/register` | native `success:false` 即使 HTTP200 也失败；待 MFA 不冒充已登录 |
| 身份 | `GET /api/user/self` | 验证当前真实身份后授予访问 |
| 刷新／退出 | `POST /api/user/auth/refresh`、`POST /api/user/auth/logout` | SID、刷新 Cookie、真实 Origin；SSR 恢复提示不写 Cookie |
| 账号／钱包 | `GET /oneaster/v1/account`、`GET /oneaster/v1/wallet` | 只展示真实账户余额，不推算预留与可用余额拆分 |
| Key 列表／创建 | `GET/POST /oneaster/v1/keys` | page/size/keyword；预算与模型范围选填 |
| Key 撤销 | `DELETE /oneaster/v1/keys/{id}` | 完整秘密仅创建时显示，不调用揭示接口 |
| 模型目录 | `GET /oneaster/v1/model-catalog` | model_name 为调用 ID；display_name 为可配置展示名称；CMS 正文保持原来源 |
| 模型详情 | `GET /oneaster/v1/model-catalog/detail?model=...` | 斜杠 ID 使用 query 编码，管理员价格精确投影 |
| 请求／统计／用量 | `GET /oneaster/v1/logs`、`/logs/stat`、`/dashboard?view=overview` | 消费日志保留完整范围，个人概览统一查询完整 UTC 小时；原生不可表达的筛选不静默放宽 |
| CSV | `GET /oneaster/v1/logs/export` | 用量页通过同源 BFF 导出完整匹配的本人消费日志；严格校验当前用户 ID 和规范网关 URL issuer |
| 充值能力 | `GET /oneaster/v1/billing/nowpayments/capabilities` | 金额、渠道、开关与付款窗口来自真实服务 |
| 充值订单 | `POST/GET /oneaster/v1/billing/nowpayments/orders`、`GET /orders/{id}` | 创建支付保留幂等键；原订单继续付款，无重复下单 |
| 文字试用 | `POST /pg/chat/completions` | 登录钱包，标准 SSE，实际文本／思考／工具／用量，无自动供应商重试 |
| 图片 | `POST /pg/images/generations`、`/pg/images/edits` | 登录钱包与持久化 intent；刷新后查询原请求恢复已保存结果；PNG 编辑先安全上传引用 |
| 视频 | `POST /pg/videos`、`GET /pg/videos/{id}`、`GET /pg/videos/{id}/content` | 非 UUID 原生 ID，按真实任务状态轮询，登录后受控 MP4 下载 |
| 素材引用 | `GET /oneaster/v1/media/capabilities`、`POST /oneaster/v1/media/references` | 受限 PNG 原始字节及临时引用，不将旧任务 ID 作为 URL |

## 金额、名称与可选字段

1 USD = 100 Credits = 1000000 quota，1 Credit = 10000 内部单位。BigInt 保留四位内部精度；钱包展示截取两位，避免浮点计算。CSV 与精确费率保留来源精度。钱包余额与管理员配置的售价是事实来源；报价未能安全投影时保留不可用，不猜测复杂条件价格。

Key 名称最多 50 UTF-8 字节。`budget_credits` 留空或省略表示无限预算，填写须为不超过钱包余额的正数、最多四位小数；原生 quota 不超过安全整数上限。`models` 空列表或省略表示全部模型，最多 50 个不同 ID。`expires_at` 留空表示无到期时间，填写为未来 UTC 时间。无 Key 前缀、预留金额或服务端时间时不补造。

目录的 `display_name` 独立于 `model_name`；API 请求始终使用真实 `model_name`。原生报价没有上下文长度、输出上限或数字价格版本时，这些字段省略／未知，不因此禁用有效模型。仅按显式、可安全解读的管理员报价展示默认分组价格。固定 token 表达式允许独立缓存费率项，现有页面只展示明确的基础输入／输出费率，不把缓存写入价格混入基础价；条件、请求倍率和无法精确表示的报价保持不可用。

NOWPayments 的 `payment_options` 是币种代码数组；客户端仅为服务端明确返回的八种受支持代码映射现有资产／网络标签，不增补渠道或接受旧对象格式。订单面值和实际到账分开。到账积分来自 `credited_quota`／`credited_credits`，包括部分净到账；`credit_pending` 不视为已完成，沿用现有待处理提示，原始状态保留。钱包读取真实余额，不使用页面历史订单总和替代。

## 现有界面的能力边界

公开模型详情按已发布的 CMS 能力和匹配的 Core 目录挂载相应的文本、图片、视频或语音试用。试用通过同源 `/api/playground` 执行。语音合成需要 Core 声明语音 POST 端点，并由用户提供 OneAster 推理密钥。详细约定见 [Playground](../features/playground.md)。

- 新网关没有旧 Core 的钱包账本、预留／可用余额拆分和按执行意图恢复接口。控制台移除无来源的执行、账务、占款指标与筛选，钱包只显示账户余额；恢复接口仍使用不可用／未记录状态，不填零。
- 标准文字调用完成后在当前试用工作区保留对话；未知或取消请求不自动重新生成，不能按旧 UUID 查询推断未扣费。
- 图片试用提交后，网关在有界的独立执行期内保存原请求的同步响应；浏览器刷新或离开只停止当前连接的观察。恢复查询接受图片任务的 `/pg/tasks/{id}` 关联地址，但图片结果仍从原请求保存的图片响应恢复，不进入音频或视频轮询。相同 intent 不重复生成或扣费。保存上限与有效期沿用网关当前策略，结果不可用时不伪造图片或零费用。视频使用原生 ID 查询真实任务。
- `/pg` 目前没有音乐和 ASR，原生 `/v1/audio/*` 要求推理 Key；语音合成仅使用用户主动提供的推理 Key。音乐和语音转写保留已发布案例与接入资料。
- 现有 Motion Control 表单仅提供旧任务引用，不能表达原生 MP4 上传，显示不可用。支持的图片与非 Motion 视频使用网关 KIE 插件的实际参数定义。

媒体详细参数与安全下载边界见 [媒体客户端契约](media-client.md)。

## CMS 提示语同步

CMS 模型绑定也必须使用新网关实际 `model_name`，不能依赖旧 Core UUID 或旧别名。上线前核对已有绑定，不由本客户端创建或改写 CMS 模型。

站点共用文案来自 CMS 当前已发布消息，客户端不选择消息版本。Playground 的专用控件文案目前提供简体中文和英文。注册校验、Key 选填额度、空模型范围、无到期时间与未知预留金额的提示需与新接口一致。消息键与 ICU 参数见 [当前消息交接](../contracts/ui-message-handoff.md)，已有站点通过 CLI 显式补缺并验证发布结果。不新增必填的 credit_pending 消息键，以现有通用待处理状态显示。

## 验证与发布

使用锁定 Bun 1.4.4 执行 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test`；定向浏览器验收走 `bun run test:e2e`。隔离上游提供 native JWT／refresh、facade 钱包／支付、标准 SSE 与图片／视频响应，真实 Next BFF 和浏览器负责交互验证。

已按所有者授权进行独立测试部署与联合验收；正式入口仍未切换。测试站为 `https://client-test.47.236.107.192.sslip.io`，CMS 为 `https://cms-client-test.47.236.107.192.sslip.io`。CMS 示例采用额外的 `https://gateway-client-test.47.236.107.192.sslip.io/v1` 入口以满足 CMS 现有 base URL 校验，原 `/gateway-test/v1` 继续有效。真实供应商、真实商户支付、浏览器 MFA 不属于本次只读线上验收。

## 执行期限

认证 HTTP 请求仍由 `ONEASTER_AUTH_TIMEOUT_MS` 控制，默认及上限均为 10 秒。认证后 access 中的 timeoutMs 不作为生成期限。文字 SDK 首响应及整个 SSE 流共用 600 秒执行上限，maxRetries 为 0。媒体 submit 的目录、能力查询、引用上传和同步生成共用一个 600 秒预算；普通媒体查询与下载仍使用原有短期限。

浏览器媒体 submit 采用 630 秒上限，为服务端 600 秒执行预留最多两次 10 秒认证请求（refresh 和 self）、5 秒 BFF 请求体读取及 5 秒交付余量。lookup 与普通浏览器读取仍为 60 秒。调用方取消会提前终止读取，完成、取消和超时均清理计时器与读取器；超时不能证明未计费，不自动重试或重发。

600 秒是客户端有限资源预算，沿用文字执行边界并容纳原生同步图片协议，不承诺供应商一定在期限内完成。部署代理／平台需支持上述执行窗口；没有修改生产部署或供应商期限。

个人消费概览使用 `GET /oneaster/v1/dashboard?view=overview`，记录数、金额、Token、趋势和模型基于同一 UTC 整点窗口。逐笔明细、日志统计和 CSV 使用各自的日志读取。企业负责人通过 `GET /oneaster/v1/teams/{team_id}/dashboard` 查看已成功结算的团队用量与成员汇总。具体口径与错误处理见 [控制台消费与 Token 统计](../features/console-analytics.md)。

最终门禁、浏览器验收、独立复核与发布边界见 [验证记录](validation.md)。

用量页 CSV 按当前已加载的查询导出，不受表格分页限制。浏览器调用同源 `/api/console/requests/export`，传递 UTC ISO `from/to`、可选 `model`、当前 `owner` 和规范网关 URL `issuer`；由 BFF 转换为网关 Unix 秒范围、`model_name` 与消费日志 `type=2`。浏览器不得直接发送网关字段或分页字段。BFF 比较真实登录身份与 issuer，不使用查询中的 issuer 选择请求目标；账号或网关变化返回 403。无效来源、未知或重复参数返回 400，不支持的旧执行／资金状态筛选不会被静默忽略。


## 密钥列表展示

`GET /oneaster/v1/keys` 透传原生接口的脱敏密钥为 `masked_key`，格式为 `sk-` 加首尾各四位及中间十个星号；非脱敏值不展示。客户端映射为 `maskedKey`，不为列表读取明文或调用密钥揭示接口。缺失值显示 `--`。

`models: []` 表示不增加 Key 模型范围限制，列表显示全部模型，仍受账号模型权限约束；非空时保留完整型号列表弹层。`expires_at` 有值时按现有本地时间组件显示，没有到期时间时显示 `--`。当前原生预扣直接更新已用与剩余额度，没有独立 Key 占款字段，`reservedMicro` 保持 `null` 并显示 `--`，不推算或填零。
