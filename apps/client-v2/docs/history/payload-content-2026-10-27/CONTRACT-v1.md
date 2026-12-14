# OneAster Payload 内容消费契约

日期：2026-10-23。状态：当前客户端消费契约。设计与分工见 [公开内容设计](../features/payload-content/DESIGN.md) 和 [实施说明](../features/payload-content/IMPLEMENTATION.md)；实际检查见 [交互验收记录](../features/frontend-interactions/ACCEPTANCE.md) 与 [真实服务记录](../features/frontend-interactions/REAL-SERVICES.md)，本文不复制测试结果。

Payload 与客户端独立部署，客户端只经固定可信 Origin 的公开 HTTP 接口消费发布内容，不读取 CMS 数据库、Admin 或写入实现。当前资源包括发布 snapshot、语言与完整消息、模型列表/详情/路径/facets、首页、站点和文档列表/详情/路径。产品内容只能来自 Payload，账号、报价及执行资源来自 Core；未配置、服务故障或空结果不触发本地 mock/demo 数据源。当前本地内容交付地址为 `http://127.0.0.1:4193`，以 `.env.example` 和实际部署配置为准。

## 1. 数据所有权与发布单元

| 内容                              | CMS 拥有的事实                                                             | 客户端职责                             |
| --------------------------------- | -------------------------------------------------------------------------- | -------------------------------------- |
| languages                         | 语言代码、原生名称、短标签、HTML 语言、方向、启用及默认语言                | 路由、语言切换、格式化、校验           |
| 厂商                             | 厂商产品专名、官方来源、已发布品牌图片及各语言替代文本                     | 消费模型投影中的厂商名称和品牌图片      |
| models                            | 单个具体模型版本的稳定身份、产品专名、规格、能力、图片、全局来源及事实发布 | 展示契约映射、筛选装配、页面渲染       |
| model-translations                | 模型与语言的唯一关系、简介、正文、使用示例、FAQ、语言相关来源、SEO         | 受控富文本渲染、metadata、真实翻译关系 |
| ui-message-bundles                | 按语言和 namespace 独立草稿、审核、发布的 UI 译文                          | 代码中的键、ICU 参数与允许标签契约     |
| documents / document-translations | 文档身份、目录、翻译正文、章节、原样代码块、SEO                        | 文档路由、导航、代码复制和锚点         |
| 站点配置及首页内容                | 品牌、图片、导航、Footer、首页编排、默认 SEO                     | 布局与交互，保留现有首页视觉           |

CMS 不管理认证凭据、API 密钥、账户余额、订单、真实用量或推理调用。模型宣传资料中的规格与价格说明不替代业务后台的实际调用和计费协议。模型知识本身不提供计费权威；客户端按精确 modelId 组合独立 Core 公开报价，执行通过真实 Studio 接口。

动态 `languages` 集合支持增加语言记录而无需重新部署 CMS。翻译使用独立集合和独立 Drafts/Versions，不把单文档 `_status` 当作逐语言发布状态。`models` 与目标 `model-translations` 均已发布，且语言已启用时，才可匿名读取该语言内容。保存草稿不能改变当前已发布读结果；未发布翻译不得返回英文或另一语言冒充目标语言。

模型 `id`、调用用 `modelId`、公开 URL 的 `slug` 分别表达不同身份。`name`、`developer` 为全局产品专名。厂商由 CMS 独立集合统一管理，模型关联厂商；公开 `developer` 从厂商关系投影为字符串，客户端不读取内部关系对象。首次发布后的 slug 保持稳定，各语言共用 slug；当前无需复制本地显示名。

## 2. 语言与消息契约

语言 code 使用规范 BCP 47，例如 `en`、`zh`、`zh-TW`；区分大小写且不并存多个规范化后相同的代码。`htmlLang` 同样使用有效 BCP 47，可与 URL code 不同，例如 `zh` 对应 `zh-CN`。方向为 `ltr` 或 `rtl`，不由特定语言代码硬编码。

默认语言必须唯一、启用且可消费。语言启用前，必须存在兼容当前 UI 契约的全部必需 namespace 的已发布消息；仅保存消息新草稿不影响当前启用状态。发布删除必要键、增加未知 ICU 参数或未支持的富文本标签时必须拒绝。涉及禁用语言、删除默认语言、切换默认语言的操作需维护上述不变量，不能输出半完成语言注册表。

前端提供的实际迁移资料：

- `ui-message-contract.v4.json`：当时为 `contractVersion = oneaster-ui.v4`，13 个必需 namespace、1210 个叶子键，逐键包含英文参考文本、参数允许用法和富文本标签。
- `ui-message-seeds.v4.json`：当时的 `en`、`zh`、`ar`、`de`、`fr` 消息发布交接与测试资料，不作为产品运行时来源，也不自动启用任何语言。
- 旧资源已删除，来源和发布流程留在历史记录；现行要求见 [当前消息交接](../../contracts/ui-message-handoff.md)。

必需 namespace 为 `site`、`auth`、`catalog`、`demo`、`docs`、`home`、`console`、`analytics`、`billing`、`modelDetail`、`studio`、`mediaStudio`、`cmsModel`。`oneaster-ui.v4` 是当前客户端要求的消息兼容基线，冻结键名不意味着运行时保留同名演示模块；正文、首页和模型内容由独立发布资源提供。`cmsModel` 继承 CMS 已发布 v3 的模型知识与文档消息契约，媒体创建界面使用 `mediaStudio.create`。消息键与 ICU 变更必须同步调用方、校验和发布契约，不能只在 CMS 删除或补造仍有约束的键。

每个 bundle 的持久化事实至少为 locale、namespace、contractVersion、messages、发布修订和发布时间；内部如何存储由 CMS 决定。messages 为嵌套 JSON 对象，所有叶子必须是字符串，不含脚本、React 组件或 HTML。契约中的 key 相对于 namespace，以点分隔；消息对象中的原始属性名不含点。必须完整提供该 namespace 的键，不允许静默跨语言补全。

`parameters` 中的数组表示允许的 ICU 使用方式，不是全部必须同时出现。例如源语言的复数参数允许 `argument`、`number`、`plural`，中文可以直接输出 `{count}`；若使用 plural 或 select，必须有 ICU `other` 分支。参数名称集合保持一致。`sourceSelectors` 仅为英文参考，不是目标语言的必需分支；中文直接输出计数时，无需保留英文的 `=0` 或 `one` 分支。参数的 select 用法只能使用代码提供的业务选项，不能自行改名；今后确有不可省略的业务分支时，需要在新版契约中单独声明 required 规则，不能从英文参考自动推断。ICU 解析必须覆盖嵌套分支与富文本节点，不能以正则查找花括号替代。允许的富文本标签由对应键的 `richTags` 决定，渲染函数由客户端代码提供。

`GET /api/content/ui-messages` 要求 `locale` 和 `contractVersion=oneaster-ui.v4`，返回 `{locale,contractVersion,messages,revision}`。`namespace` 可选；指定时仍保留该 namespace 外层，例如 `messages:{site:{...}}`。客户端不传 namespace，一次读取全部 13 个必需 namespace，并校验精确键、ICU 参数和允许标签。公开语言注册表基于已启用且消息兼容的发布事实计算。CMS 可逐 namespace 编辑与发布，响应 revision 为这些发布修订的组合；不要求模型正文跟随全站原子发布。

公开语言和消息只从配置的 Payload 来源读取，不通过本地 bundle 清单限制语言。同一 Origin 发布兼容消息并启用新语言无需重建客户端。未配置或空来源、缺失、非法或不兼容发布均保持失败，不回退本地消息或另一语言。

## 3. 当前公开端点与请求发布身份

所有请求使用固定可信 Origin，不转发浏览器 Cookie 或 CMS 管理凭据。除 snapshot 入口外，内容请求携带同一发布 snapshot，响应 `X-OneAster-Content-Snapshot` 必须匹配；不允许把多个发布拼成成功页面。

| GET 路径 | 请求与消费结果 |
| --- | --- |
| `/api/content/snapshot` | 返回 id、publishedAt、validatedAt、expiresAt；id 为 64 位小写十六进制，并匹配响应头 |
| `/api/content/languages` | snapshot；启用且消息兼容的 defaultLocale/locales |
| `/api/content/ui-messages` | locale、contractVersion、snapshot；完整 messages 与 revision |
| `/api/content/models` | locale、受控条件、分页、snapshot；模型卡片分页 |
| `/api/content/models/{slug}` | locale、snapshot；已发布语言详情 |
| `/api/content/model-paths` | locale、分页、snapshot；模型路径、索引许可与实际翻译关系 |
| `/api/content/model-facets` | locale、snapshot；发布模型的 developer/task/modality/capability 计数 |
| `/api/content/site` | locale、contractVersion、snapshot；site-content.v1 的品牌、导航、Footer 和公开链接 |
| `/api/content/home` | locale、contractVersion、snapshot；home-content.v1 的首页编排与发布模型投影 |
| `/api/content/docs` | locale、分页、snapshot；文档分页与 landingSlug |
| `/api/content/docs/{slug}` | locale、snapshot；发布文档、docs-body.v1 正文和代码块 |
| `/api/content/doc-paths` | locale、分页、snapshot；文档路径、索引许可与实际翻译关系 |

snapshot 来自上游发布协议，不是本地内容快照。409 保留为 snapshot-expired，其他请求错误保持相应失败；通用 reader 不重新取活动发布补齐结果。sitemap 在发布退役时丢弃整个旧结果并最多整体重启一次，不能保留旧页面与新页面混合的路径清单。

`models` 查询允许 `locale`、`search`、`developer`、`ids`、`page`、`limit`、`sort`、`task`、`input`、`output`、`capability`、`featured`、`snapshot`。`model-paths` 查询允许 `locale`、`page`、`limit`、`snapshot`。分页为正安全整数，默认 page=1、limit=20，limit 最大 100，offset 也必须为安全整数。sort 仅 `order`、`name`、`updated`；`order` 按 sortOrder/name/id，`name` 按 name/id，`updated` 按事实与译文内容时间较晚者降序再按 id，默认 `order`。布尔筛选只接收明确的 true/false。不接收任意数据库 where/sort/depth；重复参数、未知参数、无效值均拒绝。

当前受控词表与 CMS `models/vocabulary.ts` 一致：task 为 chat、reasoning、coding、image-generation、video-generation、speech-recognition、speech-generation、music-generation、embedding、reranking；input/output 为 text、image、audio、video；capability 为 streaming、tool-use、structured-output、local-deployment。扩词时同步消费契约、校验和测试，不由客户端悄悄忽略未知值。

合法但未注册或已禁用的 locale 与格式非法的 locale 一样返回 400。已启用语言中模型不存在、事实未发布或该语言翻译未发布时，详情返回 404。合法筛选无结果返回 200 空列表。数据库或源站故障保留 5xx，不能伪装 404 或空列表。公开错误信息不含 SQL、栈、草稿正文或凭据。

分页字段为 `docs`、`page`、`limit`、`totalDocs`、`totalPages`、`hasNextPage`、`hasPrevPage`。无结果时 totalPages=0；超过末页保留请求 page、docs=[]、hasNextPage=false、hasPrevPage=page>1。先筛出已发布事实与目标译文，再排序分页。错误响应为 `{error:{code,message}}`；例如已启用语言中缺失译文为 `404 MODEL_NOT_FOUND`，非法语言为 `400 INVALID_LOCALE`，源站故障为 `500 CONTENT_UNAVAILABLE`。客户端保留缺失、拒绝、不可用、非法响应与配置的分类，不向用户暴露上游内部错误。

## 4. 模型 DTO

列表卡片字段如下；这是对 CMS 发布事实的投影；数值规格与 UI 展示格式分开，不以展示字符串或固定 provider 映射编码。

| 字段                                                      | 类型与语义                                                                             |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| id                                                        | CMS 稳定主键，当前模型设计为 number                                                    |
| modelId                                                   | 调用标识，非 URL slug，可包含 `/`                                                      |
| slug                                                      | 稳定安全 URL 段，CMS 已定义小写字母、数字、连字符                                      |
| name / developer                                          | 全局产品专名字符串                                                                     |
| summary                                                   | 当前 locale 已发布的简介                                                               |
| tasks / inputModalities / outputModalities / capabilities | 已验证的字符串枚举数组                                                                 |
| specifications.contextWindowTokens / maxOutputTokens      | 正安全整数或 null；null 代表未公开，不用展示字符串编码                                 |
| specifications.parameterCountBillions                     | 正有限数或 null                                                                        |
| specifications.licenseName / licenseUrl                   | 字符串或 null，URL 必须为公开安全协议                                                  |
| logo                                                      | 模型专属图片，显式 null 或 `{url,alt,width,height}`；宽高为正安全整数或 null             |
| developerLogo                                             | 厂商品牌图片，必需字段，显式 null 或 `{url,alt,width,height}`；与模型专属 logo 独立      |
| featured / sortOrder                                      | boolean / 非负安全整数                                                                 |
| contentUpdatedAt                                          | 该语言发布读模型的实际内容更新时间，ISO 8601                                           |
| revision                                                  | 公开不透明字符串，由模型、译文及关联厂商的相关发布修订共同确定；不因保存草稿而改变                     |

模型 DTO 的独立协议 profile 为 `model-developer-logo.v1`；消息契约为 `oneaster-ui.v4` 的 1210 个键。部署时先发布包含必需 `developerLogo` 字段的 CMS 投影与模型数据迁移，以及兼容 v4 的消息、站点和首页发布，再部署消费这些契约的客户端；协议 fingerprint 由 CMS 的规范化完整 profile 计算，不在客户端补造。

`logo` 与 `developerLogo` 不互相回退。厂商图片由已发布厂商媒体及当前语言的替代文本投影；未发布或未配置时明确为 null。模型列表、详情与首页精选模型使用相同字段语义，不返回上传路径或内部关系对象；缺失字段或非法媒体不能伪装为 null。

详情包含同一卡片投影，并提供已发布的 family、version、versionKind、releaseDate、officialUrl、正文 `overview`、`strengths`、`limitations`、`useCases`、`selectionAdvice`、`usage`、`faq`、公开来源及作者/审核署名、firstPublishedAt、translationFirstPublishedAt、seo 和 translations。versionKind 为 snapshot 或 rolling；未知的可空事实使用 null，不能补造参数、许可、时间或审核身份。

`usage` 包含 quickStart、examples、links。examples 为 `{title,input,output}`，input/output 为保留空白的纯文本；links 为 `{kind,label,url}`。示例不包含真实凭据，也不由 CMS 或客户端执行。FAQ 为 `{question,answer,sourceUrl}`。证据区分为 `sources:{facts,translation}`、`author:{facts,translation}`、`review:{facts,translation}`。Source 包含 title/url/kind/accessedAt/supports；Review 包含 status/reviewer/reviewedAt，status 为 verified 或 pending。署名是公开编辑文本，不关联 CMS 管理员账号；客户端不遍历 Admin 关系图或 Versions 结构。

详情标识 `richTextVersion: lexical-public.v1`，正文可为 null 或 `{root:Node}`。公开节点 version=1，仅允许 root、paragraph、heading、quote、list、listitem、text、linebreak、tab、link、autolink、horizontalrule；根深度为 0，最多深度 32、5000 个节点。容器包含 children/direction/format/indent；text 仅纯文本及 0–255 格式位，heading.tag 为 h1–h6，list/listitem 为显式列表属性，link/autolink 仅 `{fields:{linkType:"custom",url,newTab}}`。CMS 将编辑器源节点归一化后投影；客户端拒绝未知节点或属性，React 转义文本，并将正文 h1 降为 h2。没有任意 HTML、脚本、上传或关系节点执行能力。

公开链接仅允许 HTTP(S) 或以 `/` 开头且非 `//` 的安全站内路径，不含凭据、空白、控制字符或反斜杠。模型专属图片与厂商品牌图片的根相对 URL 均属于 CMS：reader 基于可信 `ONEASTER_CONTENT_ORIGIN` 转为绝对媒体 URL，避免图片请求发往前端 API。正文、FAQ、来源和使用资料中的站内相对链接保留本站含义；绝对公开媒体链接保持原目标。

`seo` 至少提供 title、description、allowIndex、canonicalPath。canonicalPath 由系统从 locale+slug 派生，例如 `/zh/models/example-model-v1`；编辑者不能填写任意域名。`translations` 只列同一模型实际已发布、语言已启用的翻译，每项包含 locale、slug、canonicalPath、contentUpdatedAt、allowIndex。客户端仅用可索引的实际翻译生成 hreflang，不生成不存在的语言路径。

详情、metadata 和翻译关系在一次请求中来自一致的发布事实，不分别猜测修订。列表、详情、路径投影对同一语言内容使用相同 revision 规则。新草稿与内部版本 ID 不对匿名访问者暴露。

## 5. SEO、缓存与错误恢复

网站可信 Origin 归客户端部署配置 `ONEASTER_SITE_ORIGIN`，不取请求 Host、不由 CMS 自由填写。客户端拼接绝对 canonical、hreflang 和 sitemap URL。CMS 提供相对路径和发布内容，正文与 SEO 使用同一发布修订。

路径接口返回所有已发布路径，包括 noindex 条目，形态为 `{locale,slug,canonicalPath,contentUpdatedAt,revision,allowIndex,translations}`。客户端 sitemap 过滤 allowIndex=false 与未启用语言，仅用真实翻译关系生成 alternates，模型 lastmod 使用 contentUpdatedAt。草稿、未发布翻译、私有控制台和认证页不进入 sitemap；基本首页、模型目录、文档页使用当前发布语言。未配置站点 Origin 时不生成 sitemap URL，页面 noindex，robots 禁止抓取。

客户端将模型、文档路径及其他公开读取固定到上游发布 snapshot，并校验响应归属；这里不承诺 CMS 内部数据库事务实现。路径 reader 每页 100 条、最多 100 页，核对页次、条目数量、总量、总页数与重复路径，发现不一致或超限明确失败；组合 sitemap 也限制最多 10000 条。发布退役按有界整体重启处理，不截断或混合清单。

公开内容采用 no-store 语义，客户端固定匿名 GET、no-store、不跟随重定向，总超时 5 秒、响应上限 2 MiB，并校验 UTF-8、JSON 与具体 DTO。计时器和流读取在结束或失败后清理；传输保留 Next.js 动态渲染控制流。React 请求内 cache 用于共享详情与 metadata，不是跨请求发布缓存。当前未实现陈旧内容回退、ETag、增量失效或签名 webhook；严格 reader 不把上游 5xx 替换为演示 DTO、成功空列表或 404。页面装配允许将不可用资源表示为 null，保留固定界面、可用内容和局部重试状态。

`ONEASTER_CONTENT_ORIGIN` 是服务端公开内容来源配置，只允许 HTTPS 或回环 HTTP 的纯 Origin；未配置不能提供内容，空字符串为配置错误。没有本地业务内容或演示数据来源；界面文案读取失败时，内置语言可使用同语言所属模块文案保留页面布局，不补造业务资源。来源在构建时固定，生产启动拒绝显式不同的运行时 Origin；更换 Origin 需重建，同一 Origin 的兼容发布内容与语言在请求时读取。所有本地化路由动态 SSR，不导出语言或模型静态参数枚举。

## 6. 实现与验收边界

服务端消费代码位于 `src/lib/content`、`src/i18n` 与对应模块的 service；公开接口经模块 server.ts 暴露。模型、首页、站点和文档采用各自发布契约，不从消息键猜测模型内容，不把账号数据移入 CMS。

验收覆盖发布语言与完整消息、逐语言内容、草稿不可见、受控查询和分页、真实 404、409/5xx、snapshot 一致性、敏感字段边界、富文本与链接安全，以及页面 SEO 和真实交互。测试专用 HTTP 资料不属于产品数据源；真实服务记录与受控装置测试分开保留，不以测试替身通过声称实际接口联调完成。

当前设计和实际检查以本文开头链接为准；冻结的旧消息资料及阶段迁移记录只保留原阶段事实，不作为当前运行时回退协议。
