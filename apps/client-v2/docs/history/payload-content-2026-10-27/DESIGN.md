# Payload 公开内容接入

状态：当前消费设计，2026-10-23 核对。实现分工见 [IMPLEMENTATION](./IMPLEMENTATION.md)，模型边界见 [MODELS](./MODELS.md)，协议见 [消费契约](../../contracts/payload-content-v1.md)。实际检查结果见 [交互验收记录](../frontend-interactions/ACCEPTANCE.md) 与 [真实服务记录](../frontend-interactions/REAL-SERVICES.md)，本文不复制滚动变化的测试数字。

## 来源与职责

Payload、Core 与 oneaster-client 独立维护和部署。Payload 拥有公开语言、完整 UI 消息、模型知识、首页编排、站点导航及文档；Core 拥有认证、账号、密钥、用量、账务、报价及执行资源。客户端只消费已发布 HTTP 读模型，不复制上游数据库或管理端实现。当前本地内容交付 Origin 为 `http://127.0.0.1:4193`，以 `.env.example` 和实际部署配置为准。

公开内容和账号资源不使用本地 mock/demo 回退。严格 reader 保留配置、故障、非法协议与缺失翻译的错误分类；页面装配将不可用资源表示为 null，保留导航、登录、控制台及可用内容，只在缺失数据区域显示可重试空态。首页现有固定标题、按钮、动画和区块始终可显示，不以整页空态替代；推荐模型及 API 地址仅在取得真实发布数据后展示。文档保留固定导航和框架，正文依赖发布内容。控制台认证失败仍保留侧栏和导航，未验证身份时不挂载私有内容。不存在的模型和文档详情仍返回 404。首页轮播的品牌连线、密钥列表与用量曲线为固定装饰图，其数值与遮蔽密钥仅属于配图，正常发布页面的视觉保持不变。

界面启动与内容发布分离：优先使用 Payload 的语言和完整消息；读取失败时，已内置的十二种语言使用所属模块的界面文案，维持同语言页面壳和表单，不生成产品、模型、文档、账号或报价数据。Payload 正常时仍以实际启用语言为准，不启用已关闭语言，不跨语言补全消息。冻结消息契约和测试装置仍不作为运行时来源。未配置来源时同样可打开内置语言的界面，恢复来源后刷新重新读取，不使用跨请求旧内容缓存。

内容 Origin 在构建时固定，生产启动拒绝显式不同的运行时 Origin；更换 Origin 需重新构建，同一 Origin 上的兼容发布内容在请求时读取。Origin 只允许 HTTPS 或 localhost、127.0.0.1、[::1] 的回环 HTTP，不含路径、凭据、query 或 hash。浏览器不持有 CMS 凭据。

## 传输与发布一致性

`lib/content` 提供固定路径的匿名 GET、no-store、不跟随重定向、5 秒总期限及 2 MiB 响应预算，校验 UTF-8、JSON、状态和具体 DTO；结束及失败时清理计时器与流读取，保留 Next.js 动态渲染控制流。

每次请求先读取 `/api/content/snapshot` 的发布身份与期限，后续资源携带同一 snapshot，并校验响应的 `X-OneAster-Content-Snapshot`。这是上游发布身份，不是本地内容快照。409 保留为 snapshot-expired；普通页面 reader 不切换发布或补造部分成功，sitemap 只对发布退役整体有界重启一次。当前没有跨请求内容缓存、陈旧回退、webhook 或 ETag 失效实现；React cache 仅共享请求内读取。

## 当前公开资源

| 资源 | 消费端点 |
| --- | --- |
| 发布身份 | `/api/content/snapshot` |
| 语言与消息 | `/api/content/languages`、`/api/content/ui-messages` |
| 模型 | `/api/content/models`、`/api/content/models/{slug}`、`/api/content/model-paths`、`/api/content/model-facets` |
| 首页与站点 | `/api/content/home`、`/api/content/site` |
| 文档 | `/api/content/docs`、`/api/content/docs/{slug}`、`/api/content/doc-paths` |

公开语言注册表传入服务端与客户端 Provider，动态语言不由本地 import 清单限制。完整消息必须匹配 `oneaster-ui.v3`、请求 locale、13 个 namespace 和 1166 个叶子键，并校验 ICU 参数及允许标签；不静默补全语言。

模型知识使用 PublishedModel 契约表达 CMS 主键、Core 调用 modelId 与公开 slug，补充资料通过同一主体的 `documentation` 提供。模型内容不提供真实计费权威；目录、详情与首页按精确 modelId 使用 Core 公开报价，未知或失败时显示未公开/不可用，不套用固定价格。文本执行由真实 Studio 完成，图片和视频历史使用独立媒体 Studio。补充资料的参数预览须显式开启，仅校验输入并返回保存的示例，不调用模型或计费。

首页内容来自发布 Home，保留所属组件的布局、响应式、动画与交互。三张轮播装饰图使用固定演示数据，标签继续读取发布消息，图内节点不进入无障碍树；其品牌图案不随 CMS 模型清单变化。推荐模型仍取发布投影，空数组不补演示卡片；下方工作区保持发布的连接空态，公开首页不读取私有账号、余额、密钥及用量。站点导航和 Footer 消费发布 Site，只映射受控链接及 console 动作。

文档正文和代码块来自发布 Docs。代码保留原始空白，不执行、不按 model query 插值；章节导航按实际 sections 生成。代码标签、键盘、ARIA、LTR、复制、语言交接与卸载清理由客户端交互叶子负责，旧本地 DocsPage 和示例生成器不参与装配。

## 安全、错误与 SEO

模型和文档只将真实上游 404 转为路由缺失；配置、5xx、409 和非法响应保持失败。语言切换核对实际目标译文，真实缺失时进入对应安全入口，故障则保留当前页面并反馈错误。

Lexical 仅接受 lexical-public.v1 白名单，限深 32、节点 5000；受控文档 blocks 由 docs-body.v1 单独校验。链接、媒体、canonical、翻译关系和内容预算都经所属 reader 验证，不接受任意 HTML、脚本或未投影的 Admin 关系。

SEO 与正文来自同一发布读取，采用真实 allowIndex、canonicalPath 和 translations。`ONEASTER_SITE_ORIGIN` 由部署配置控制；缺失时页面 noindex、sitemap 不生成公开 URL。模型与文档路径每页 100 条、最多 100 页，校验页次、总量、重复与 snapshot；组合 sitemap 最多 10000 条，失败不截断为貌似完整的清单。

所有 `app/[locale]` 路由使用动态 SSR，不输出语言或模型静态参数枚举。验收覆盖正常发布、真实缺失、服务失败、消息不兼容、发布退役、账号隐私、富文本安全，以及真实 Next 服务中的导航和交互；历史阶段证据与最终结果分别保留在相应记录中。
