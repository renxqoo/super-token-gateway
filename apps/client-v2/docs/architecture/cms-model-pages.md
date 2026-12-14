# CMS 模型资料接入

模型主体、目录、语言、站点文案和模型接入示例使用现有 CMS 发布内容体系；公开使用文档由 `docs.oneaster.ai` 管理。模型补充资料是同一主体详情 DTO 的 `documentation` 字段，保留在内容契约内，模型详情入口不展示该补充资料区块；它没有独立模型目录、布局、语言 Provider 或 SEO 来源。

## 唯一路由与主体身份

所有模型详情使用 `/{locale}/models/{slug}`，英文也包含 `/en`。目录为 `/{locale}/models`；完整模型索引直接链接对应模型的 `#integration`。`slug` 标识内容地址，`modelId` 标识真实 Core 调用模型，`variants[].modelId` 是资料中的变体映射，三者不能互相替代。

首页共用的模型卡片、价格表和能力数量通过 `lib/i18n` 的 `useFormattingLocale` 使用 CMS 语言定义的 `htmlLang` 格式化数字。URL、语言选择和内容查询继续使用语言 `code`；例如 `cn` 路由使用 `zh-CN` 格式，避免浏览器和服务端采用不同的默认语言。

首页和模型目录通过原生 `ul` / `li` 表达模型列表；能力弹窗按钮的可访问名称包含其可见的剩余数量，弹窗标题保留能力与模型名称。

SEO alternates 与 sitemap 使用启用语言的 `htmlLang` 作为 hreflang，公开地址使用语言 `code`；不会把 `cn` 路由别名写入语言标签。语言选择的 option 与首页轮播同样使用 `htmlLang`。

模型 JSON-LD 的 `inLanguage` 同样使用 `htmlLang`。模型详情在服务器按发布语言格式化日期和规格，模型链接始终保留路由代码。

`models` 模块负责已发布模型及主体详情，`cms-model-page` 提供预览提示及资料组件，模型详情不调用 `ModelDocumentation`，`model-content` 提供资料 DTO 投影、输入规则、变体约束和参数校验。跨模块使用显式公共入口；服务端读取、预览和签名文件声明 `server-only`。

## 发布内容与语言

公开内容源为构建时固定的 `ONEASTER_CONTENT_ORIGIN`。服务端从 `/api/content/snapshot` 取得发布身份，并读取 `/api/content/models/{slug}?locale=...&snapshot=...`；目录、模型资料和相关公开内容保持同一发布快照。`documentation` 必须显式为对象或 `null`，对象须匹配主体 slug、语言及模型绑定；缺字段、跨语言、跨主体或不合法投影均失败。

没有静态生产回退。不存在或未发布的主体、精确语言记录保持 404，读取故障保持错误反馈，不切换到演示模型、不回退英文，也不将部分目录冒充完整结果。`documentation: null` 保留已有主体功能，不生成资料样本。

其他语言资料入库不等于站点语言已经启用；可见语言、路由和 `lang`/`dir` 以 CMS 发布的语言清单为准。`cmsModel` 文案来自 CMS 当前发布消息，客户端不选择消息版本，生产不载入模块内静态语言包。RTL 验收仅针对真实已启用的完整语言。

## 页面组合与媒体

详情保留主体名称、开发者标识、规格、概览、接入及真实 Studio。详情不装配补充资料的独立“API 文档”区块，模型标识、更新时间、整页内容复制、场景卡片、补充样例及其来源和导航均不展示。new-cms 的补充资料字段仍按原契约解析校验。调用参数与代码示例由 API 接入区提供。FAQ 以 `cmsModel.faq` 为标题（中文“常见问答”），位于 API 接入之后，通过 `#faq` 定位；无有效问答时不生成区块和目录项。现有 `#integration`、`#studio` 保持各自的接入与真实执行职责。

详情采用白底连续区块、分组数据表格和桌面右侧固定目录，窄屏目录横向滚动。介绍区展示摘要、任务标签与模态；真实价格和上下文合并为一张“模型明细”分组表格，表格不包含能力区块，保留补充参数资料，不提供平台执行上限或费用估算。详情表格复用价格解析、金额格式与媒体条件展示组件，广场复用 `ModelPricingTable`。所有模型任务、模态和能力展示统一使用 `ModelCapabilities`，共享规则见[模型能力展示](../features/model-capabilities.md)。在线试用位于模型明细之前；模型明细、API 接入和相关模型之后，页面内容末尾依次展示使用须知和模型资料来源。目录、页头试用与 API 接入按钮使用原生锚点，滚动更新目录当前项且保留 Studio 草稿。文本接入区固定使用 OpenAI API / Anthropic API 与 Completions API / Messages API / Responses API 英文标签，未发布的接口不可选；媒体接入沿用 CMS 场景，代码和语言均来自 CMS。代码使用深灰色圆角面板；代码复制保留在面板内，仅复制调用代码；SDK 依赖、安装命令与环境准备说明在代码区外展示，不展示操作底栏。文本默认选择已发布的非流式场景，流式初始数据不替代该选择；没有已发布非流式场景的文本绑定不展示。布局和数据边界见 [详情组合](../features/frontend-interactions/MODEL-DETAIL-COMPOSITION.md)。

CMS 参数与场景约束继续由内容解析层验证，供场景和样例资料消费；页面不提供参数编辑、场景选择或样例载入操作。

价格区分待确认、参考与自有确认，保留单位、分母和来源。资料价格不会成为真实余额、报价或账单。示例媒体保留来源及 `illustration`/`model-output` 归属；设计素材不冒充目标模型生成结果。生产媒体来自公开投影，不根据分类自动补造模型图片或 Open Graph 配图。

## 补充资料与真实执行

补充资料不提供请求映射编辑器、输入参数表或请求 JSON 复制。内容导出不包含参数字段定义和场景约束，导航不链接已移除的区块。

真实文本与媒体执行使用既有 Core Studio 链路，分别通过 `/api/studio/runs` 和 `/api/media-studio/tasks`；认证、可用模型、Key 权限、报价、余额、任务状态和最终计费由 Core 决定。资料变体映射不取代真实服务能力检查。真实浏览器资料验收核对补充资料区块不出现，不称为付费推理验收。

## 主体 SEO 与发现

标题、描述、canonical、语言替代链接与 JSON-LD 来自主体已发布投影，规范地址始终包含语言与 `/models/`。补充资料自己的 SEO 字段不覆盖主体元数据。结构化数据描述公开主体、面包屑与实际显示的有效 FAQ，并转义 `<`、U+2028、U+2029；不会从任何资料定价推断 Offer、评分或评论。

主 sitemap 使用发布模型路径清单与当前启用语言，只输出允许索引的主页、目录与模型地址。不同模型不能因 URL 存在就互认为翻译；不合法语言关系、日期或路径在公开投影读取阶段拒绝。上游故障不能成为空成功目录，快照过期按现有完整发布重试规则处理。

## 仅补充草稿的预览

预览控制源为 `CMS_URL`，与冻结公开内容源 `ONEASTER_CONTENT_ORIGIN` 分开配置。严格预览配置需要 `CMS_URL`、`ONEASTER_APP_ORIGIN`、`CMS_PREVIEW_SECRET`；秘密仅在服务端保存。

入口为 `/api/model-preview?slug&locale&token`。v2 token 与短期 HttpOnly cookie 绑定具体主体及语言；只有已发布父模型存在、补充资料身份与父模型匹配时才附加补充草稿。它不预览主模型草稿，不创建另一个主体或替换公开主体的名称、身份、规格、语言和 SEO 来源。

入口验证通过后使用 303 跳转到不带 token 的 `/{locale}/models/{slug}`。预览入口、退出、API 与预览页面使用 `no-store`、禁止索引及 `no-referrer`，预览不输出公开 canonical、语言替代链接或 JSON-LD。退出清除授权 cookie 并返回同一公开主体；跨主体、跨语言、过期或篡改凭据不能读取草稿。

token、Cookie、服务端秘密不传入客户端 props、不进入日志或截图；真实预览截图只能在 303 跳转后的无 token canonical 页面保存。

## 验证入口

仓库门禁使用 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test`。真实服务浏览器验收使用 `bun run test:e2e --real-service`，连接已经运行的前端、CMS 和 Core；参数及截图规则见 [真实服务验收](../verification/real-service-e2e.md)。隔离测试数据不能作为真实发布内容验收证据。

架构替换与旧断言去向见 [迁移记录](cms-model-pages/MIGRATION.md)。
