# 站点、首页与文档历史实施计划

状态：历史阶段计划与实施过程记录。下文保留各阶段的原始审计、裁决和测试数字，不代表当前仍存在本地演示来源。当前产品只消费 Payload/Core，见 [当前公开内容设计](./DESIGN.md)、[当前实施说明](./IMPLEMENTATION.md) 与 [退役设计](../../architecture/legacy-demo-retirement/DESIGN.md)。

## 基线与所有权

工作区为独立 content-models worktree。已从主仓精确同步 src、scripts、e2e、根工具配置及 CI 配置，记录 `/tmp/oneaster-site-docs-consumers-baseline.json`；已交付文档保留，并由原文档 manifest 单独审计。

本切片拥有 docs、home、拟新增 site 模块的契约、内容 reader、模块 UI 与测试，以及必要的 components/layout 数据接收改造。app 路由、metadata、sitemap、语言目标转换由主代理装配。认证与控制台、Studio、业务后台配置不在本切片。公共传输继续复用 lib/content/server，RichText 复用 components/content，跨模块只使用显式公共入口。

## 当前审计事实

| 区域         | 当前实现与不变量                                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 文档装配     | DocsPage 依次装配 Introduction、Quickstart、Request format、Response format、Troubleshooting，末尾还有 DocsNext CTA                                       |
| 文档导航     | 稳定锚点为 docs-title、quickstart、request-format、response-format、troubleshooting；Next 不在侧栏列表内                                                  |
| 滚动与历史   | hash 立即定位；scrollspy 以 CSS scroll-padding 为基准；scroll/resize/hashchange 与单个 RAF 均在卸载清理，StrictMode 有回归                                |
| 文档代码     | cURL、Python、JavaScript 标签，键盘左右/Home/End、ARIA roving tabindex、复制与活动代码一致；代码保持 LTR                                                  |
| 语言切换     | useNavigationState 只交接所选代码标签；语言路由重挂载后恢复，不保存请求或执行状态                                                                         |
| 文档正文结构 | 三个有序步骤、inline code、endpoint/headers、四行字段表、请求代码标签、response JSON、四个 details 故障项及 Next CTA；无法仅用当前 Lexical 白名单无损表示 |
| 模型 query   | 任意 model 字符串目前作为数据进入说明、响应 JSON 与按语言正确转义的示例；有引号/脚本字符回归，不能改成执行 CMS 文本                                       |
| Header       | 同一 siteNavigationItems 供桌面/移动菜单，四项 platform/models/quickstart/docs；首页 quickstart 链接有 #connect 特例；语言和认证动作独立                  |
| Footer       | Explore/Developers/Workspace 三组，Console 与 Status 为受控回调；品牌图标固定 favicon、品牌名 OneAster，状态预览与价格说明仍属演示能力                    |
| 首页         | 固定顺序为 Hero、Featured、Workspace、Use cases、FAQ、Closing；Carousel、动画、焦点和响应式属于代码；文案已走现有 home 消息键                             |
| 首页数据     | featured 已消费 models reader；Hero 展示/复制 API 地址及 ProviderStrip 图片、FAQ 条目选择和部分链接仍由代码给定                                           |

## 建议模块拆分

### docs

增加独立的发布文档契约与 service/payload reader，经 docs/server.ts 提供服务端读取与展示。保留本地演示来源的明确装配入口；配置 CMS 后不得因错误回退。

发布正文与标题在服务端渲染；章节导航与代码标签仅作为客户端交互叶子接收校验后的窄 props 或 Server children。复用 DocsCodeSurface、DocsCodeBlock、DocsSectionHeading 的现有视觉，避免再造另一套文档 UI。旧导航的滚动计算可复用，但目标章节列表由本次文档投影提供，不再由固定 DOCS_SECTIONS 决定所有 CMS 文档。

每个代码标签组具有稳定内容身份，DOM id/tabpanel/aria-controls 在多实例下唯一；交接 key 随文档及 block 身份隔离。恢复的语言必须仍存在于目标代码组，否则选择该组明确的默认标签。只恢复标签，不保存代码正文、凭据、请求或响应状态。

### site

建议新增 modules/site，拥有公开站点配置契约与 server reader，避免基础布局负责 HTTP 或 CMS 协议。client-safe 入口只导出调用方需要的类型/能力，server.ts 导出读取；components/layout 通过 props 消费安全数据，保留当前菜单、语言、认证和焦点生命周期。

站内链接使用现有 locale navigation，外链采用普通安全 anchor，动作仅映射到客户端封闭命令集合。品牌名称继续遵守 OneAster。配置 CMS 后的空数组按真实空配置渲染，不能触发演示 fallback。

### home

home/server.ts 拥有首页编排 reader，home 模块保留现有区块与动画实现。home 端点主要管理受控区块、媒体、Provider 资源和 featured 选择，不再复制现有 735 键的标题、说明与 FAQ 文案。

首份迁移配置必须保留当前区块顺序、锚点、响应式与交互。资源、顺序及选择进入 props；样式类、任意组件名称、脚本与动画代码不进入 CMS。CMS 中的 API 地址若仅用于展示/复制，不作为真实 Studio 或业务请求的上游配置。

## CMS 定稿必须明确的契约

1. 文档稳定身份、各语言发布状态、公开 slug/default landing 路径、canonicalPath、SEO、revision、内容时间、实际 translations 与 doc-paths 分页；明确 /docs 与子文档的 URL 关系。
2. 有序 section 的稳定 anchor、侧栏 label、heading 和正文 blocks；既有五个锚点及 Next 必须完整迁移，新增文档不得制造重复、危险或悬空 anchor。
3. 受控 blocks 需覆盖现有 steps、inline code、字段表、response code、details、CTA 与 code-tabs；不能因为 lexical-public.v1 没有 table/code/details 节点而删除现有正文。具体 block 词表与字段以 CMS 方案为准。
4. 代码 source 为纯文本、声明语言、默认标签和稳定 group/block id；明确是否保留 model query 动态代入。若保留，只允许显式批准的占位能力并按目标语言转义，不引入通用表达式引擎、eval 或任意 CMS 脚本执行。
5. site 导航/Footer 项应区分站内 URL、外部 URL 和受控动作。确认 href 是否为 locale-neutral 本站路径；语言前缀只添加一次，query/hash 必须保留。Console/Status 等行为不能退化为任意函数名。
6. site 的媒体投影、alt、宽高、外链协议、品牌和站点 SEO 字段；根相对媒体以 CMS Origin 解析，正文站内链接继续采用本站语义。认证状态与账户链接目标仍由应用控制。
7. home 区块类型、顺序、固定锚点、图片及 featured 选择；与 ui-messages 不存在同一文字的双真源。featured 需明确已发布模型关联、排序及撤回后的行为；最好由 CMS 复用模型卡片公开投影，若只返回 slug 清单则必须定义完整有界解析方式，不能引入不受控逐项查询。
8. 站点、首页、文档缺失或未发布、非法语言、空集合、上游故障的 HTTP 状态与响应形态；响应预算、分页预算和跨请求一致性边界沿公开内容协议明确。只有真实缺失转 404，错误不回退旧文档或英文。

## 已冻结的实施裁决

- site/home 路径为 `/api/content/site` 与 `/api/content/home`，查询包含 locale 与明确 contractVersion；文档列表、详情、路径为 `/api/content/docs`、`/api/content/docs/{slug}`、`/api/content/doc-paths`。参数白名单与分页遵守冻结契约，不透传任意 URL query。
- 新消息使用 oneaster-ui.v2，915 键、11 namespace；site/home 文字从同 snapshot 的指定版本消息投影，接口直接给消费值，不解释任意消息键表达式。旧 v1 协议与种子不改。site/home reader 的 contractVersion 由 app 显式传入，模块不选择后端 active/default。
- root 的 lib/content 自动请求级 pin snapshot。消费者统一调用 readContentJson，不重试、不重新取活动 ID。409 必须使本次请求失败，不混合新旧发布；sitemap 整体重试归 root。getPublishedDocumentPaths(locale, snapshot?) 可接聚合器的显式 ID，否则使用默认请求 pin。
- Site version 为 site-content.v1，Home version 为 home-content.v1。PublicLink 仅允许 internal、external、console action，console 子目标只为 overview/keys/usage；不允许 CMS action 控制 Status、Playground 或任意函数。具体判别字段和深层 shape 必须核对 CMS 导出类型后编码。
- PublicAsset 为 url/width/height/mimeType/alt/decorative。只接受冻结的五种图片 MIME；decorative 为 true 时 alt 为空，否则非空。根相对资源解析到可信内容 Origin，普通正文内部链接保持本站含义。
- Docs body.version 为 docs-body.v1。受控块为 richText/callout/steps/code/codeTabs/endpoint/fieldTable/accordion/cta/image；section 最多 30、各 section 最多 30 blocks、全正文最多 300 blocks，body UTF-8 不超过 1 MiB，代码每项最多 50000 字符。
- 代码 language 只允许 text/bash/python/javascript/typescript/json，原文不 trim、不执行、不任意模板插值。CMS 文档模式下的 model query 不改写发布代码；未配置 CMS 的原演示代入保留，两个来源分别验证。
- 初始 landingSlug 为 getting-started，既有五个锚点保持。`/docs` 渲染同一文档，正式 canonical 为 `/{locale}/docs/getting-started`；doc-paths 不包含 alias 的第二条 canonical。Next 独立于页内导航。
- Home 提供固定六组内容，图表、SVG、演示标记和交互仍归前端。标题/段落不在 home 配置中另建一份可编辑文案真源。
- 多代码组的所选标签由文档实例内一个轻量 Context 管理，只有该选择映射登记临时 UI 交接，避免每个组分别占用公共交接注册预算。恢复值同时校验文档身份、组和可用标签，不保存代码正文、请求或凭据。

## 实施前测试计划

| 测试面          | 必须验证的可观察行为                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| DTO 与来源      | 真实样例可消费；非法 shape/version、未知 block、重复 id、超预算、危险 URL、伪 canonical/translations 均拒绝；配置 CMS 故障不返回演示 |
| 文档完整迁移    | 五个章节和 Next 的正文、字段表、步骤、请求标签、响应代码、四个故障项都能在 SSR HTML 中定位，内容来自独立 CMS fixture                 |
| 导航            | 按实际章节生成侧栏；初始 hash、点击、手动滚动、历史后退高亮一致；卸载与 StrictMode 清理 RAF/监听；窄屏可访问全部章节                 |
| Typed code tabs | 多组代码 ARIA id 不冲突；鼠标与键盘切换、焦点、复制文本一致；原始空白保留；RTL 页面代码 LTR                                          |
| model query     | 保留代入时验证引号、换行、斜杠、脚本片段仅为数据；若契约有意改变，先记录业务裁决再迁移有效断言                                       |
| 标签交接        | 同文档/同 block 语言切换保留可用标签；目标无此语言时按默认选择；换文档不串组、不保存请求或凭据                                       |
| site            | 桌面/移动导航与 footer 使用同份发布内容；站内链接加正确 locale、外链不被改写；受控动作仍调用正确能力，菜单焦点恢复与 Escape 行为保留 |
| home            | 迁移配置保留原有布局和视觉；已发布选择不混入演示模型；未知/撤回关联和空配置遵循冻结契约，图片请求指向正确源站                        |
| SEO 接缝        | 向 app 提供同一发布读取的 SEO/翻译/路径窄结果；主代理验证真实 HTTP 404、canonical、hreflang、sitemap 与禁用语言                      |
| 存量与门禁      | 保留现有文档、首页、布局有效断言；局部检查后执行四门，受影响真实 Next E2E 复用现有装置；不降覆盖率、不新增 skip                      |

新增验证：CMS 模式的 model query 不插值发布代码；原始代码及空白完整保留；显式演示模式的原代入转义回归保留。reader 不自行换 snapshot 或重试，所有调用交给同一固定快照传输；409/503 不变成部分页面、英文或演示。

完整 DTO 核对后先实现最小完整垂直切片并独立审查；其后按相同边界完成站点、首页和文档，不预建未使用的 HTTP 接口或泛用 CMS 框架。

## 首批实施与下一切片

已完成 Site/Home/Docs 的严格 DTO 读取、Site 导航与 Footer props 消费、Home 同快照 presentation 映射、文档服务端正文与客户端导航/多组代码标签。读取层 46 个用例通过；原有相关测试加读取层合计 136 个用例通过，新增 SSR/交互 8 个用例通过。构建与整体验证由主代理集成后执行，不能据此声称四门完成。

用户进一步要求正式页面数据全部来自 Payload/Core，不保留本地 mock 或未配置来源回退。这优先于旧首页视觉约束。下一切片清理正式首页读取 lib/samples、home/data/requests 与 demo catalog 的项目、密钥、用量和费用；禁止把模拟平台指标移到 CMS 充当接真。保留布局、容器、动画和纯 SVG 几何；匿名或无公开统计 API 时显示诚实的空/未连接状态。若以后接当前用户数据，必须通过真实 Core 契约、身份边界和独立测试，不推测接口。CMS 仅管理产品说明与静态媒体。现有演示单测在对应显式演示来源中保留，其存在不代表正式页面继续使用演示。

## 首页正式来源清理

CMS 已冻结 workspace.emptyState 为本语言编辑字段 title/description，消息包没有同职责键。正式首页的密钥插画、用量插画与三个工作区窗口仅展示该说明，不读取本地项目、密钥、请求、预算、费用或示例曲线数据。窗口的页面标题与真实控制台链接仍来自发布 Home；账户数据没有在公开首页请求或渲染。未公开的数据不显示为零，不把账户身份或执行能力从 CMS 内容推导出来。

FeaturedModels 已移除未传数据时的 demo 模型回落；Hero 的固定 API 地址已移除，只有真实发布地址才可复制。home 公共入口移除样例项目/请求/费用函数出口，无生产消费者的数值图表组件已删除。既有显式样例计算的独立单测仍保留，正式页面不再依赖这些数据。

原首页测试中的示例模型价格、Production 账户和固定数值已根据用户授权改为发布模型身份、未公开价格及私有数据边界的精确断言；轮播、语言 URL、复制、StrictMode、暂停与卸载清理断言保留。已将六个数字组件暂时恢复到修改前原实现，确认“不得发明价格/账户指标”用例因旧模拟金额失败，再恢复修复通过；证据在 /tmp/oneaster-home-no-mock-red.log 与 /tmp/oneaster-home-no-mock-green.log。

## App 与 SEO 装配计划

checkpoint 09563a61 后接手公开 App 路由、public-page metadata、sitemap 与内容语言目标 action；主代理继续拥有 Studio HTTP、全站演示弹窗清理与测试 harness。本切片以 /tmp/oneaster-content-app-baseline.json 记录同步基线，只交自己拥有路径的增量。

公开布局读取 Site 并挂发布 Provider，首页仅接 PublicHome，文档入口根据发布目录的 landingSlug 读取与正式 slug 路由相同的正文和 SEO；正式 canonical 只有资源路径，不额外列入口 alias。模型路由删除演示分支；仅 text 输出且任务属于 chat/reasoning/coding 时挂 StudioPanel，模型身份来自发布 modelId，不把图像或视频套入文本协议。

Home 与 Docs metadata 使用同一缓存读取的 SEO、allowIndex 与实际启用翻译，目录 metadata 使用同快照 UI 消息。sitemap 的每轮语言、Home、模型路径与文档路径固定一个 snapshot ID；完整失败后只对快照过期整体重来一次，不能混合旧条目，也不生成 /docs alias。Home reader 增加真实聚合调用需要的第三可选 snapshot，校验 64 位小写十六进制后原样传输，不在 child reader 重试。

测试先核对公开布局和页面确实消费发布 DTO、正文和 metadata 读同一资源、只有真实 not-found 转 404；验证文档缺译回 /docs、其他故障保留当前页面，query/hash 正确保留且危险路径拒绝。sitemap 验证真实 home/doc/model 翻译、noindex/禁用语言过滤、条目去重与预算、过期全量丢弃及有界重试。Studio 验证文本任务准入与图像/视频排除。保留原有效断言，并按已批准的去 mock 目标迁移旧演示预期。

App 装配已完成：Site 发布 Provider 放到全 locale 根布局，认证与控制台共享同一品牌来源；根布局继续固定 restoring 初值，不为品牌读取账户或 cookie。HomeScreen 直接接 PublicHome，去除全局演示弹窗依赖。Docs 入口与 slug 页面共用发布 reader，旧 model query 不改变发布代码。文本 Studio 作为 PublishedModelDetail children 保持在 main 内，图片、视频与非文本任务不会进入文本协议。非法路由 slug 在请求资源前按路由语法拒绝；合法资源查询只有 not-found 转 404，其他原因继续失败。

本切片 7 个测试文件、84 个用例通过；新 App/helper 与 Home reader 的限定覆盖范围为 statements 90.30%、branches 90.00%、functions 93.18%、lines 94.24%，不是全仓覆盖率声明，也未调整门禁。类型检查、所属代码 oxlint 0/0 与格式检查通过。独立 worktree 的生产构建已执行，但 Turbopack 无法解析工作区根之外共享 node_modules 中的 Next；证据为 /tmp/oneaster-app-content-build.log，需主工作区集成构建及 harness 验证。未执行全量 E2E，避免与主代理拥有的 harness 迁移交叉。

新增编码路径回归已把 content action 暂时恢复到本切片前原实现，确认 /docs/%2e%2e/private 被 URL 归一后错误接受；修复前失败证据为 /tmp/oneaster-language-target-encoded-path-red.log。修复在归一前校验解码路径中的点段、反斜线与控制符；正常 query/hash 原样保留。正式目录搜索、provider facet、收藏与详情交互的后续迁移由主代理另派切片，本次 App 不假称已恢复这些功能，也未并行修改发布列表或详情 UI。


Sitemap 在收到请求后读取同一 CMS 快照，使用 Next.js `connection()` 排除构建时内容读取。构建过程无需连接内容服务；服务运行后 CMS 故障仍返回失败，不缓存空 sitemap 或演示 URL。该边界由请求门控单测、配置真实站点 Origin 的无 CMS 构建和浏览器故障旅程共同验证。
