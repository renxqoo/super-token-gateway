# 真实服务浏览器验收

真实验收使用已运行的客户端、new-cms 和 Core，不使用静态 fixture 替换生产响应或内容。预览退出的网络观察器先读取真实响应，再原样转交状态、响应头和正文，确保页面导航不会丢失撤销证据。默认 `bun run test:e2e` 使用隔离上游；只有显式 `--real-service` 才访问真实服务。客户端必须预先配置到同一 CMS/Core，换源后重新构建。

```sh
ONEASTER_REAL_APP_ORIGIN=http://127.0.0.1:4187 \
ONEASTER_REAL_CONTENT_ORIGIN=http://127.0.0.1:4192 \
ONEASTER_REAL_CORE_ORIGIN=https://api.oneaster.ai \
ONEASTER_REAL_ACCOUNT_FILE=/absolute/path/to/private-core-account.json \
bun run test:e2e --real-service
```

默认从英文入口收集 1440×1000 桌面和 390×844 窄屏旅程，语言切换用例会从 CMS 选择另一种已发布语言。专项验收可以通过 `ONEASTER_REAL_LOCALES=en,zh` 显式指定多个起始语言。明确选择未发布语言会失败。`ONEASTER_REAL_MODEL_SLUG` 指定已发布模型，否则选择当前语言第一个支持调用的 chat 模型（保留文本 Studio 登录旅程）。`/v1/public/interface?locale=<code>` 的 `oneaster-public.v1` envelope 提供语言和当前已发布软件文案，模型详情来自 `/v1/public/models/:slug`。每个聚合独立一致，报告分别记录 interface 和 model revision。

首页、目录搜索、模型详情、文档代码复制、真实认证、控制台、Key与用量查询、钱包及账本保留完整旅程。详情先操作模型标题区的“复制模型 ID”，精确核对剪贴板与CMS `modelId`；不要求安全编码后的生成代码包含明文模型ID。模型接入区核验 native `content.quickStart` 和独立 `/integrations` 返回的七种HTTP语言代码，通过当前combobox与option逐项切换语言，核对七种不同语言的完整代码原文与剪贴板。无binding时明确断言无代码与复制按钮。`/docs` 继续验证已发布代码页签、复制和锚点导航。

充值旅程分别核验钱包、支付能力、历史订单和账本。支付能力来自真实鉴权的 `GET /core/v1/billing/nowpayments`，读取所用的独立短期Core会话在成功或失败后均撤销；HTTP失败、无效DTO和钱包失败都不能解释为“支付已禁用”。`/core/v1/status.payment_enabled` 仅作来源元数据，不决定支付表单状态。页面文案来自当前 CMS 发布的 `payments` 命名空间。先检查金额档位与空白自定义输入，确认支付方式区隐藏，再选择 US$20 档位查看支付列表。按真实能力与金额范围判断稳定币入口的可用性，点击后检查弹窗中的网络列表。真实服务浏览器只查看支付方式，夹具拦截充值页面的支付写入和托管收银台导航。订单来自 `/console/recharges`，账本来自 `/console/billing/ledger`，各自核验当前空态或真实表格。

真实装置在React事件处理器前阻断充值form submit，并阻断直接订单写请求及托管checkout导航，触发即记入失败诊断；正常鉴权、只读Server Action、订单查询及预览撤销保持可用。此旅程不会创建订单或访问付款页面。

英文补充资料检查只在 en-desktop 收集。全量模型清单来自 `/v1/public/index?kind=model-guides&locale=en`，验证 NDJSON 合同、序号、数量、摘要与终帧后遍历主体。读取 native `parameterReference.scenarios` 统计发布场景；前端独立补充资料 API 文档区块、场景、补充来源、样例、整页复制和对应导航必须不存在。调用参数与请求示例由独立 API 文档旅程核验。

验收要求至少一个模型有资料，防止空集假通过。独立发布报告的数量可以通过 `ONEASTER_REAL_EXPECTED_DOCUMENTED_MODELS` 和 `ONEASTER_REAL_EXPECTED_OBSERVED_VARIANTS` 提供；期望数量不得从被测页面反算。报告记录模型资料与公开场景的数量，不记录已移除的本地参数校验结果。

匿名试用旅程保留输入、参数与登录跳转检查。登录返回旅程核验真实密钥元数据和执行历史可读。真实文本、图片、视频、音乐及ASR执行POST都在浏览器发送前阻断并使测试失败；防护不返回替身响应。此装置不进行供应商付费调用、充值、Key创建/撤销或账户修改。

## Opaque预览

预览只在显式启用时由 en-desktop 收集，必须保留en项目；预览内容本身可指定其他已发布语言。

```sh
ONEASTER_REAL_PREVIEW=true \
ONEASTER_REAL_CMS_ACCESS_FILE=/absolute/path/to/private-cms.env \
ONEASTER_REAL_PREVIEW_SLUG=published-native-model \
ONEASTER_REAL_PREVIEW_LOCALE=zh \
ONEASTER_REAL_PREVIEW_DRAFT_TEXT='Visible unpublished marker' \
bun run test:e2e --real-service e2e/real/preview.real.ts --project=en-desktop
```

CMS访问文件必须是当前用户拥有、权限精确0600的普通UTF8文件，最多8192字节；支持普通值及成对引号，不执行其内容，每个受支持键只出现一次：

```dotenv
ONEASTER_CONTENT_ORIGIN=http://127.0.0.1:4192
CMS_EMAIL=operator@example.test
CMS_PASSWORD='private CMS account password'
CMS_EXPIRED_PREVIEW_GRANT=an-actual-persisted-expired-opaque-grant
```

前三项为CMS管理API访问配置。CMS Origin必须与公开验收来源一致，使用HTTPS或本机HTTP。预览额外强制要求一枚已由该CMS签发、确实过期的opaque grant；操作方可先签发并等原期限结束，再将凭据放入该0600文件。随机字符串、已撤销票据或本地伪造过期声明不能作为真实过期证据，不引入测试专用TTL环境变量。

测试通过 `/v1/auth/login` 建立短期管理会话，读取原生模型的当前revision，调用 `/v1/collections/models/documents/:id/preview-tickets` 签发ticket。校验ticketId、expiresAt及精确客户端入口URL，grant仅在内存中使用。Node HTTP核验无效、真实过期、跨模型及跨语言grant均401且不能设cookie，再验证有效入口303。浏览器仅接收已校验的HttpOnly cookie，访问无grant的规范路径。截图不包含入口URL、grant或cookie。

预览必须显示真实草稿标记、私有响应头和noindex，不输出公开canonical。退出按钮调用同源POST；观察器先获取该真实响应的完整字节并释放网络句柄，再原样转交给页面触发后续导航，必须确认 `{exited:true,revoked:true}`，清cookie后恢复公开内容，并验证原grant不能再次读取CMS。finally撤销ticket、关闭管理会话并清浏览器cookie。真实草稿主体不被此旅程修改；缺配置、草稿或标记均失败。

## 双进程CMS与共享存储

在两个独立CMS进程连接同一PostgreSQL与存储、客户端连接第一个CMS后启用：

```sh
ONEASTER_REAL_CMS_HA=true \
ONEASTER_REAL_CMS_PEER_ORIGIN=http://127.0.0.1:4193 \
ONEASTER_REAL_CMS_ACCESS_FILE=/absolute/path/to/private-cms.env \
bun run test:e2e --real-service e2e/real/cms-ha.real.ts --project=en-desktop
```

访问文件的过期grant只对独立预览旅程必需。源模型必须至少有一个真实安全媒体binding及一个可生成七语言代码的apiBinding，CMS site.apiBaseUrl须已发布。装置不会启动或修改Core，也不把未注册测试模型接入真实执行。

HA旅程使用管理API复制一个随机slug与modelId的临时测试模型，不改原模型。第二节点先验证草稿可读而公共接口404；第一节点发布后，两端核验相同模型版本、ETag和304，以及实际媒体SHA256、HEAD和Range。第二节点编辑草稿后，双方公共JSON和客户端SSR仍显示上一发布内容；第一节点签发grant，第二节点读取私有模型、代码和媒体，客户端展示草稿。客户端撤销后，模型、代码和媒体在两CMS节点均401。第二节点发布草稿，双方公共读取与客户端SSR更新。finally撤销票据，以当前原生revision调用 `DELETE /v1/collections/models/documents/:id?revision=N` 归档临时模型（DELETE body不被管理API读取），确认peer不再公开并关闭两个会话；任何清理失败使旅程失败，不隐藏残留。

HA部署由调用方管理。可复用new-cms已有跨进程PG/存储装置，不能用两个相同Origin冒充两个进程。原生初始化内容须通过实际管理API发布；不从历史CMS迁移业务数据。

## 证据与诊断

每个浏览器步骤保存截图，检查窄屏溢出、资源错误和JavaScript错误。trace、video及自动错误截图关闭；受控截图遮盖用户名、密码及秘密展示。凭据只从指定本机私有文件读入内存，不通过命令行或日志传递。诊断移除账户值、已注册会话/opaque grant、cookie、URL查询和片段。

产物位于忽略的 `output/real-service/<运行时间>/`，可由 `ONEASTER_REAL_OUTPUT_DIR` 指定绝对路径。summary记录测试状态、步骤、截图、公开场景数量、CMS聚合revision与Core版本；不持久化CMS管理会话、grant或私有响应正文。精确收集数量以 `bun run test:e2e --real-service --list` 为准；该命令只列用例，不连接服务。真实浏览器及HA成功须单独执行，协议单测通过不代表真实服务已验收。

## 本次装置验证

2026-10-27：凭据迁移回归先在17项中复现9项失败，切换到管理API及opaque凭据后17项通过。最终真实装置目标单测9文件63项通过；包括新聚合、native资料读取、NDJSON完整性、admin ticket、私有cookie及清理请求协议。默认真实用例收集30项，启用preview与HA后32项；收集不访问服务。

本仓lint（架构、typed oxlint、format零错误警告）、typecheck、production build均通过。完整 `bun run test` 为268文件3610项加开发/生产各7项冒烟通过；随后补两项原生publication reader回归，最终全仓覆盖率单测269文件3612项通过，statements91.26%、branches89.85%、functions90.63%、lines93.58%，配置门禁通过。没有降低阈值或新增skip。

真实CMS浏览器、双进程HA和真实过期grant检查尚未在此工作区执行，需调用方完成隔离CMS原生初始化并提供上述运行配置；不以协议单测或静态收集声称那些旅程通过。根任务另行记录跨仓实际运行证据。

## 真实来源断言收口

2026-10-27：根候选运行16项中12项通过；两类失败各覆盖桌面与窄屏，分别源自生成代码明文ID假设和已撤下的旧充值heading/无form假设。保留真实ID复制、七语言原文与剪贴板断言，改为读取当前provider能力并验证当前界面。继续执行时确认当前语言控件为Base UI combobox；金额区检查原生fieldset的disabled属性与实际按钮状态，未修改运行时UI。

HA原失败位于finally归档：装置把revision放在DELETE body。新增query/无body回归先在旧装置失败，改为管理API实际query契约后通过。预览原失败为页面导航后读取浏览器响应正文；新增导航使资源失效、实际503不假成功、网络失败清理三项回归，真实原样透传观察器通过后仍核验revoked:true与原grant401。

隔离工作区的真实合并运行 `/tmp/oneaster-real-assertions-combined-2026-10-26T22-53-02.628Z/summary.json` 为18项全部通过：en桌面/窄屏全部只读旅程、实际过期grant预览和双CMS共享PG/存储HA均包含。没有发送模型执行、支付订单、充值或Key变更。上次失败遗留主体 `cms-ha-d0cef4af-b103-4e93-8ad7-d82eca12d1a3` 已精确核对原生UUID与modelId并归档，两节点公共404，完整公开索引中剩余HA主体为0；清理证据 `/tmp/oneaster-real-ha-leftovers-cleanup.log`。

本轮目标协议/装置单测12文件87项通过，覆盖率未单独执行；不以目标测试数字代称全仓覆盖率。全仓typecheck与lint（架构、typed lint、格式检查零错误警告）均exit0；完整build、全仓覆盖率和开发/生产冒烟由根集成任务统一执行，本轮不声称重跑全部四门。
