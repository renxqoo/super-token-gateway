# OneAster公开内容消费契约

客户端只消费new-cms的`oneaster-public.v3`，协议类型由CMS纯TypeScript产物同步到 [contracts.generated.ts](../../src/lib/content/contracts.generated.ts)。业务边界见 [实施入口](../features/new-cms/INTEGRATION.md)。

CMS 的「业务模型 ID」字段 `modelId` 应与 Core 模型目录响应的 `data.model` 完全一致，不使用 Core 的 `modelId`。该值通过 Core 接口的 `model` 字段传递；CMS 记录 UUID 和页面 `slug` 分别承担内容身份与路由职责。

JSON envelope为`{contractVersion,locale,revision,data}`；revision为64位小写SHA256，locale必须是请求的规范语言。interface仅接受可选locale，data包含languages、messages、site、initialized、navigationMenus和协议入口数组legalLinks，不协商或返回消息版本。客户端对缺失或非法的navigationMenus、legalLinks、site和messages分别省略对应内容，继续使用其他合法字段；不补本地导航、文案或产品数据。CMS整体不可用时页面继续渲染框架，非页面API保持原错误状态。公开模型用UUID标识CMS事实、slug标识页面，modelId保持Core业务标识原文。筛选查询用q/pageSize，开发商与ids查询用UUID；catalog.data包含models、pagination和facets，detail.data包含model与related。

关于我们由独立的 `/v1/public/about?locale=...` 提供。只在 `/about` 读取当前语言的 `data.about`。使用 `seo.title`、`seo.description` 和 `data.body` 渲染首屏、原生富文本、页面标题、社交卡片及 AboutPage 结构化数据。站点信息仍用于 Organization。未发布的语言返回 404，接口不可用或正文无效时显示不可用状态并禁止索引。仅对站点与关于页面均已发布、可索引的语言生成替代链接。

`/v1/public/home?locale=...` 的 `data` 包含 `home、cards、providers、modelTotal`。配置按 UUID 关联卡片与厂商，未发布时 `home=null` 且引用数组为空。页面规则见[首页内容](../architecture/home-content.md)。

模型详情的 `model.content.benchmarks` 是可选的本地化 CMS 富文本，使用详情的媒体和关系绑定。正文可包含评测条件和资料链接，随当前语言的模型一起发布。详情页在核心特性之前独立呈现评测，空白时省略整个评测区。

模型详情读取 `seo.primaryKeywords` 和 `seo.relatedKeywords`，按主词优先合并去重。参数表展示说明、可选值、默认值、范围与场景限制。模型的 `content.documentationUrl` 优先于通用文档。`content.primaryCta` 和 `secondaryCta` 可配置本地化文案与 HTTPS 目标，供首屏和结尾共用，`closingTitle` 与 `closingText` 管理结尾标题和正文。无试用能力时不生成试用锚点。

`model.presentation.comparisonRows` 可独立于固定维度提供本地化对比行。按 `documentId` 将值映射至实际展示的模型，调序或撤回对手不改变其他列。空值显示破折号，价格入口保留各模型报价来源。手机按维度逐项展示模型名称与对应值。有关联作品的应用场景可直接展开已发布样例，复用 CMS 模型页面的媒体组件。

目录和首页共用轻量卡片。详情额外提供 `model`、带 `reason` 的 `related`、`variants`、`comparisons` 与 `comparisonDimensions`。详情通过 `specificationRows`、`integrationGuide` 和 `requestExamples` 返回规格、接入说明和可选示例。Core 决定可执行性与报价。

公开记录包含id/versionId、真实时间、data/media/relations/seo/translations。正文仅接受CMS原生富文本。上传绑定只能使用media映射的bindingId和URL；原生array/blocks用稳定row.id构sourcePath，关系数组用index。媒体URL为固定`/v1/public/media/{bindingId}`，私有URL转成本应用固定media BFF。未知节点、媒体、语言、错误的自译文关系与不完整响应均拒绝。

`GET /v1/public/agreements/{slug}?locale=...` 以 `data.agreement` 返回已发布协议的 id、versionId、slug、title、lastUpdated、contentLocales、content、seo、translations 与 updatedAt。slug 为最长 120 位的小写字母数字和单连字符；lastUpdated 是无时区的真实 `YYYY-MM-DD` 日期，年份不得为 0000，updatedAt 则是发布修订时间。正式协议仅允许 contentLocales=["en"]；只返回精确来源语言的正式正文，省略 locale 时默认 en，非 en 请求为 404，客户端协议请求固定 en；网络故障、超时与非法响应继续作为不可用处理。

协议 `seo.description` 允许明确的空字符串，表示未提供摘要；metadata 省略空描述，索引策略仍由发布的 allowIndex 决定。缺失、非字符串或仅空白描述仍拒绝，首页和模型的必需描述约束保持不变。

协议页面将 lastUpdated 按 en-US 的完整日期格式和 UTC 显示，例如 `November 9, 2026`，并通过 CMS 英文 `cmsModel.updated` 消息生成 `Last updated: November 9, 2026`。CMS 业务日期和 HTML time 的 datetime 属性保持 `YYYY-MM-DD`，不受界面语言或服务器时区影响。

interface 的 `legalLinks` 为按 slug 升序且不重复的 `{slug,title,locale,canonicalPath}` 数组，CMS 路径精确为 `/{locale}/legal/{slug}`。所有界面语言只提供 `locale=en`、`canonicalPath=/en/legal/{slug}`，标题来自 en 发布投影。未发布或下架的协议不出现在入口和 sitemap。客户端用 CMS 路径校验发布数据，生成公开 canonical 和 sitemap 时将英文路径映射为 `/legal/{slug}`。界面入口使用当前语言的公开路径，显示发布标题。

共享富文本支持可选 heading.level（1–6，默认 2）、list.kind（bullet 或 number，默认 bullet）、有序列表 start（1–2147483647），以及不重复的 text.format（bold、italic、underline、strikethrough、subscript、superscript、code；subscript 与 superscript 互斥）。协议正文进一步限制 heading 为 h2/h3、节点深度为 16，禁止媒体和关系节点；未知属性与不安全 URL 拒绝。协议目录从相同正文遍历生成 section-N 锚点，不改写存储 JSON。

完整模型索引和 sitemap 使用 `start`、`item`、`end` 的 NDJSON。`sequence` 从 0 开始，摘要计算每个完整 `item` 帧的原始 UTF-8 行加 LF。客户端验证数量、序号、摘要和终帧。每次导出限 32 MiB、单帧 256 KiB、100,000 项、128 MiB 解析预算和 20 秒总期限。CMS `/v1/public/sitemap` 支持 `bucket=0` 至 `bucket=15`，桶号取 CMS `canonicalPath` 的 SHA-256 首字节模 16。

客户端 `/sitemap.xml` 根据已验证的全量导出列出有内容的 `/sitemap-pages.xml`、`/sitemap-model.xml` 和 `/sitemap-blog.xml`。文件位于站点根目录，每个 URL 文件最多 50,000 个地址和 50 MiB 未压缩 UTF-8 XML。同一客户端进程并发的全量导出共享一次上游读取。全量导出不可用、无法通过流校验、收到 HTTP 409，或任何分类超过文件限制时，客户端验证第 0 桶，成功后在索引中列出 `/sitemap-0.xml` 至 `/sitemap-15.xml`。每个编号文件独立验证对应 CMS 分桶的数据和文件限制。桶请求遇到 HTTP 409 时短暂等待后重试一次。CMS 根据 Site 发布直接导出 Models、Pricing 和 Blog 根地址，About 还须有对应语言的独立发布记录。客户端使用 CMS 路径校验桶号，再映射为对外地址。索引仅输出分片地址，URL 文件中的 `<lastmod>` 使用 CMS 发布时间。

生成示例通过固定`/v1/public/models/{slug}/integrations`按 `exampleId` 与 `recipeKey` 获取，默认选择第一条示例。返回七语言HTTP代码、依赖、agent说明和可空文档链接。模型详情不内嵌所有代码组合。软件示例选择状态与真实Core试用状态分离，切换会取消先前读取并隐藏旧代码。

首页预览接收 locale 和一次性传入的 grant，模型预览另需 slug。CMS私有请求使用Bearer grant，服务端到期头决定最多600秒的HttpOnly cookie；浏览器不能通过query向私有BFF转交grant。私有模型与示例无公共回退，媒体透传受安全MIME和固定binding路径约束。退出POST同源校验，CMS撤销失败仍清本地cookie并明确返回503/撤销未确认；无cookie时只表示本地已退出。

所有 JSON 请求使用 5 秒总期限和 2 MiB 上限，禁止跟随重定向和转发浏览器 Cookie 或管理凭据。私有预览与带 grant 的请求使用 `no-store`。公开匿名读取复用同键在途请求。JSON 响应可在受控进程内 LRU 中保留 `ETag`，通过 `If-None-Match` / `304 Not Modified` 再验证。`max-age=0` 和 `no-cache` 要求每次再验证，`must-revalidate` 禁止在过期后直接返回旧响应，`no-store` 和 `private` 清除同键旧响应。上游 NDJSON 当前要求立即再验证且没有 `ETag`，顺序请求重新读取完整导出。`ONEASTER_PUBLIC_CACHE_MS` 可调整缓存上限或设为 `0` 关闭。生产启动时异步预热默认语言首页与目录读取。JSON GET 遇到短暂传输异常时在同一总期限内重试一次。明确的 HTTP 状态、无效内容和撤销 POST 均只请求一次。默认语言文案复用未指定 locale 的 interface 发布响应，其他语言读取对应 locale。metadata 和页面正文共享 React 请求内入口。Pricing 和页脚的组合输出以当次请求的来源结果为准。

模型广场的 `categoryFacetScope=without-category` 是客户端读取层选项，不传给 CMS。选择分类时，读取层额外查询 `/v1/public/models`，保留语言、搜索及其他筛选条件，仅删除分类，并设 `page=1&pageSize=1`；只取该响应的分类聚合计数。右侧列表、其他 facets 和 `pagination.total` 仍使用完整筛选。没有分类时只查询一次；分类聚合失败时拒绝整个读取，不伪造计数。

客户端目录通过同源 `GET /api/content-models` 追加分页，接收 `locale` 及现有目录查询参数，返回已验证的发布卡片分页。响应不缓存，请求取消传递至 CMS。无效查询返回 400，上游不可用返回 503。卡片通过 `preview` 提供预览媒体，另有独立的 `cover` 和 `logo`。

模型列表的 `facets.categories` 来自 CMS 模型分类集合，依发布排序，返回 `value`、`label`、`count` 和 `showInFilters`。模型广场和定价页使用同一份分类。模型 `category` 含 `id、key、name`，依次对应分类记录、筛选标识和本语言名称，`modelKind` 控制技术呈现。分类筛选接受 CMS 发布的标识。

英文界面的协议页面使用 `/legal/{slug}`，其他界面语言使用 `/{界面语言}/legal/{slug}`。页面与 metadata 均校验 slug。正文、日期标签和目录读取英文已发布内容，文章标记 `lang=en`、`dir=ltr`，canonical 和 sitemap 使用 `/legal/{slug}`。Footer 与正文中形如 `/en/legal/{slug}` 的协议互链通过站内 Link 使用当前界面语言的公开路径，并保留查询与章节片段。其他正文链接维持原目标。界面语言由服务端路由确定，沿用共享语言布局。同语言导航等待内容期间保留页面与导航。

`navigationMenus` 必须为 `{ "site-header": PublicNavigationMenu | null }`。菜单包含 UUID `id`、`versionId`、`key="site-header"`、合法 `updatedAt` 和最多 20 个 `{id,link,target}` 行；行 UUID 不重复，`target` 只允许 `_self` 和 `_blank`，`link` 使用 CMS 导出的 internal/external/action 联合。标签已解析为请求语言；外链只接受无凭据的 HTTPS URL。缺失成员、非法变体、无效 UUID/时间/链接/target 或重复行使该导航菜单不可用，客户端省略菜单并继续渲染页面。`null` 表示没有发布菜单，有效 `items=[]` 表示明确的空菜单；两者均不恢复本地固定导航。

菜单独立于 `site`，`site=null` 时仍传入 `SitePublicationProvider`。`site.header` 只保留 `consoleLink`；桌面与移动共用已发布数组，标签、顺序、显示状态和打开方式来自 CMS，创作消息不决定显隐。内部路径通过 locale-aware Link，`/docs` 沿用文档语言映射（zh→cn），明确外链原样保留；`_blank` 添加 `rel="noopener noreferrer"`。当前页按无 locale pathname 的完整分段最长前缀匹配，忽略 query/hash，根路径只匹配根页，同路径只高亮首项；外链、action 和文档外跳不高亮。右侧控制台和注册保持独立。

契约同步来源为 CMS `bun run client:generate` 生成的 `packages/api-client/src/public-content.generated.ts`，由 `tooling/public-content-types.ts` 从 `packages/cms/src/site/contracts.ts` 提取。客户端同步到 `src/lib/content/contracts.generated.ts`，不复制第二套语义不同的 PublicLink。菜单严格解析的公开入口为 `modules/site/navigation.server.ts`，避免 interface 解析反向进入站点读取而产生运行时循环。运行时沿用 interface 的请求内读取，不新增菜单请求、持久缓存或 TTL。

菜单切换与回滚按 CMS `docs/design/navigation-menus.md` 的维护窗口执行；两端协议同时切换，不保留 `site.header.navigation` 双读或旧固定列表。隐藏 `/create` 顶部项只改变入口，路由、模型页入口和创作能力仍可使用。
