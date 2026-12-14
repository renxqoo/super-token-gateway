# OneAster UI 统一迁移方案

日期：2026-11-03。状态：统一迁移基线 `4e2677c` 已推送；用户指出的首屏媒体丢失回归已修复并完成验收，交付分支继续使用 `codex/ui-unification`。

设计依据：[长期架构](./long-term/DESIGN.md)、[公共 UI 当前设计](./public-ui.md)、[home-v3 历史基准](../history/home-v3-preview-before-2026-11-03.md)、[模型详情](./model-detail-ui.md)、[Pricing](../features/pricing/DESIGN.md)、[Footer 模型目录](../features/footer-model-directory.md)。现状与契约版本以本次核对的源码、配置和测试为准。

## 1. 目标与边界

用户再次明确：首页直接采用现成 home-v3 的最新布局和 UI，迁入 `src/modules/home`，替换旧 home 和 home-v2；保留其 Hero、模型发现、API、Control、Closing 的现成编排，不重新设计主体。正式首页保留在 `/{locale}`，在现成布局上补充 FAQ 和完整 SEO。Footer 使用 Models 页现有的品牌、模型分类目录和版权结构。公共 Header 直接保留 home-v3 原来的样式、尺寸和布局，只补齐 Home、Models、Pricing、Docs、语言切换、控制台入口及访客注册入口；增加菜单不授权重设计 Header。

保留 home-v3 视觉包含原有首屏视频、图片与分类切换素材。它们作为首页设计素材呈现，并保留来源说明；不能因为 CMS 未发布模型示例就移除设计背景，也不能把设计素材写回模型契约或声称属于当前推荐模型的输出。CMS 发布的匹配示例优先展示；模型身份、产品说明和执行入口仍只依据实际发布内容。

保留 Models、Pricing、模型详情已经完成的主体设计、价格语义和交互。统一颜色、字体、圆角、间距、控件状态、品牌与布局职责，清理旧实现。沿用现有 Next.js、Base UI、next-intl、Zustand、Recharts 和测试工具，不升级依赖。

用户已要求按本方案开始任务，并明确 home-v3 实现归入正式 `src/modules/home`，不继续保留版本化业务目录。用户后续明确要求完成后 push：最终验证完成后提交本次自有改动并推送 `codex/ui-unification` 分支；不部署站点、不修改外部 CMS 或 Core。实现进度以执行记录与验证证据为准。

| 页面范围 | 迁移目标 |
| --- | --- |
| 首页 | home-v3 布局正式化，补 CMS FAQ、多语言、生产 SEO，接入统一 Header/Footer |
| Models、Pricing、模型详情 | 保留主体，统一外壳、导航、品牌、主题继承和加载反馈 |
| 本仓库 Docs | 接入相同外壳与主题，保留文档目录、锚点、复制和正文语义 |
| 登录、注册 | 纳入视觉整理；保留专用表单布局，复用品牌、语言与基础控件 |
| 控制台全部现有页面 | 纳入后续切片，统一主题与基础组件；保留应用 Header、侧栏和受保护布局 |
| 404、不可用、空状态、loading | 随所属页面统一，保证一个 Header、一个主内容区域和适用的 Footer |

推荐公共 Header/Footer 覆盖全部公开页面；认证页与控制台保留各自任务布局，复用同一组基础组件。控制台不附加大段公开模型目录。这个布局范围是本方案的建议，不表示用户已经单独裁决了认证页和控制台的外观。

Docs 导航目前指向 `https://docs.oneaster.ai/{language}`，中文映射为 `/cn`。本仓库还有 `/{locale}/docs` 和文档详情；保留现有入口，不因 UI 迁移擅自改变外部文档站或删除本地文档。

## 2. 审阅基线与主要发现

审阅时工作区最初有大量相关暂存改动；后续这些改动已进入当前 `codex/home-v2` 分支的 `53b43b9`。本次没有修改、回滚或提交这些改动。实施开始前需要重新固定 HEAD、工作区状态和截图，不能只以这个提交号恢复任务。

| 优先级 | 已核对事实 | 迁移影响与依据 |
| --- | --- | --- |
| 高 | `/{locale}` 仍渲染旧首页；home-v2、home-v3 各有独立根布局 | 必须切换正式入口和模块归属，不能仅替换链接。见 `src/app/[locale]/(site)/page.tsx`、`src/app/home-v3/layout.tsx` |
| 高 | home-v3 固定英文，带 `noindex, nofollow`，数据读取与链接也写死 `en` | 预览页不能直接当生产首页。见 `src/modules/home-v3/home-v3-page.tsx`、`src/modules/home-v2/read-home-v2-*.server.ts` |
| 高 | Pricing 直接引用 `HomeV2Header` 和 `HomeV3Footer`，品牌链接返回 `/home-v3` | 先迁走消费者，才能删除版本目录。见 `src/modules/pricing/pricing-page.tsx:11`、`:44` |
| 高 | 本地开发服务 `/en/pricing` 在文档加载完成后仍显示 `homeV2.navigation.*`、`homeV2.footer.*` | 已复现真实翻译缺失症状；单测中相同组件组合通过，根因还需要在实施时对照真实 Provider 树与构建产物定位，不能仅凭静态推演归因 |
| 高 | showcase、catalog 与 Models 的封面读取存在本地 curated 内容兜底 | 模型产品内容不能由本地内容替代。首页原有视觉素材应保留为独立设计资源并明确来源，不附着到任意 CMS 模型；初次迁移将两者一起移除，导致首屏媒体丢失，现按用户反馈纠正。原入口见 `src/modules/models/catalog/curated-model-*.server.ts` |
| 中 | Models 使用 `SiteFrame`；Pricing 自建外壳；home-v3 又自带 Header/Footer | 主题相似不代表外壳已经统一。`SiteFrame` 还按 pathname 给 Models 单独设置 marketplace 主题 |
| 中 | `Wordmark` 和 `HomeV2Brand` 是两套品牌实现 | 统一到现有 `Wordmark`，以 home-v3 的品牌呈现为基准，并保留语义化首页链接 |
| 中 | home-v3 页面先等待四类 showcase 读取完成，才创建 Catalog/API 的 Suspense 子树 | 四类列表再读详情构成首屏等待链；正文、目录、价格、媒体和 Footer 需要拆开等待 |
| 中 | CMS 与 Core 公开价格传输均使用 `no-store`；长期架构明确要求首页保留该策略 | 不能通过全局缓存或静态化承诺“秒开”。先处理请求编排、流式输出、导航与资源加载 |
| 中 | 旧 `home` 同时承载 `PublicHome`、CMS 解析、FAQ 与 SEO；Pricing 仍消费该契约 | 删除旧首页 UI 时必须保留有效内容消费能力，不能删除整个模块再补一套平行服务 |
| 中 | 详情的 `#studio` 当前挂载 `PlaygroundPlaceholder`；首页却按 API binding 生成试用链接 | API 支持不等于页面已提供执行能力。本次保留详情主体；首页应使用与实际能力一致的 CTA，恢复执行另列明确任务 |
| 中 | 现有 E2E 仍锁定浅色 Header、预览地址和独立 Pricing 外壳 | 需要迁移目标行为与视觉基准，同时保留登录跳转、RTL、焦点、价格精度等有效断言 |

额外核对：`public/assets/home-v2` 当前约 23 MiB，最大单文件约 6.5 MiB。这是磁盘资源规模，不是首屏下载量。部分素材还被 Models 使用，不能按目录名称认定全部废弃。

工具事实：`package.json` 与当前运行时为 Bun 1.4.4，AGENTS 文字为 1.4.3；Next.js 安装版本为 16.4.2。本次不调整工具版本，实施时记录这处差异。框架方案已参考当前安装包中的导航、流式输出、metadata 与缓存文档。

## 3. 推荐结构和组件职责

```text
src/app/[locale]/
  layout.tsx                 语言、方向、认证环境与最终统一主题
  (site)/layout.tsx          唯一公开页面外壳
  (site)/page.tsx            正式首页与 metadata 装配
  (site)/pricing/page.tsx    从 (pricing) 迁入，URL 不变
  (site)/models/...          保留已完成主体
  (site)/docs/...            文档功能与主题迁移
  (auth)/...                 认证任务布局
  console/...                受保护应用布局
src/components/layout/      SiteFrame、SiteHeader、SiteFooter、Wordmark、LanguageSelect
src/components/ui/          现有按钮、Tabs、Dialog、表格、FAQ 等基础件
src/modules/home/           唯一首页：新版区块、媒体生命周期、服务端聚合及内容契约
src/modules/models/         模型身份、卡片基础能力、价格与模型内容读取
src/modules/pricing/        价格目录、筛选与内容，不再拥有公共外壳
src/modules/site/           发布导航、链接语义、站点内容与控制台入口上下文
```

不创建新的全能 UI 模块或第三套页面框架。`home-v2`、`home-v3` 的有效代码迁入既有职责后删除版本目录。

- **SiteFrame**：组合公开 Header、页面 children、Footer 与返回顶部；主题在服务端首次输出即确定。认证状态与路由高亮留在需要它们的小型客户端组件中。保留服务端 children 的边界，不因客户端 Provider 存在就把所有页面改成客户端组件。
- **SiteHeader**：用户明确要求直接保留 home-v3 的现成 Header 样式、尺寸和布局，只补齐缺少的菜单；从当前 home-v3 使用的 Header 实现提取到公共组件，不以旧 SiteHeader 重新设计。首页保留覆盖媒体的透明布局，内页只做必要的定位适配；导航、认证分支、语言切换、移动菜单共用实现，Hero 顶部留白一起验收。
- **导航**：顺序固定为 Home → Models → Pricing → Docs。站内目标使用现有本地化 Link；Docs 使用现有地址解析。显示名称走国际化，品牌链接和 Home 都指向当前语言首页。详情页 Models 保持高亮。
- **认证入口**：访客看到 Console 和注册，Console 走现有 `getConsoleEntryHref`；已登录用户保留 Console 并沿用现有规则隐藏注册。恢复中不阻塞公开正文，受保护路由继续执行服务端认证校验。
- **SiteFooter**：通过服务端插槽接入 `getModelFooterGroups(locale)` 和 `PublishedModelFooter`。模型目录与品牌社交区、公司协议区并排，逐页读取并按分类和发布顺序展示全部模型，空类和失败类不补数据。目录独立 Suspense，不阻塞正文。移除预览标签与旧首页专用参数。
- **Wordmark、容器与基础件**：统一品牌与可访问名称；扩展现有 Container 的语义宽度，不再每页重复定义容器。首页和 Pricing 保持 1280px 内容宽度，Models 和详情保持既有 1600px 内容及 1664px 外壳配置，不强行等宽。
- **首页组件**：按 Hero、Catalog、API、Control、FAQ、Closing 组织。媒体、代码复制等已有行为随迁移保留；页面只装配，筛选、金额和状态转换仍可独立测试。
- **主题**：`theme.css` 管语义变量，`globals.css` 只保留映射、字体和 reset。先迁移认证与控制台的白底、固定颜色和图表状态，再把 marketplace 提升为统一根主题；同时核对 Dialog、Select、Popover 和 Toast 的 Portal 继承。

`RouteProvider`、SiteStore 与通知桥已在确认没有业务复制调用方后删除，继续使用已有剪贴板与 Toast 能力。`SitePublicationProvider` 保留，因为它将 CMS site.ui、品牌说明和版权投影给 next-intl，Header/Footer 有真实间接消费者；仅清理无消费者的 Context/hook。

取舍：推荐收敛现有 SiteFrame，并提供有限的 Header 外观变体。继续给每个版本打补丁会保留重复；先新建设计系统包再逐页重写会扩大范围，并使已完成页面重新回归。除非实际实现证明现有边界阻碍正确迁移，不选择这两种方案。

## 4. 内容、国际化与服务端契约

### 数据归属

| 数据 | 权威来源与消费方 | 本次处理 |
| --- | --- | --- |
| 语言、UI 译文、站点导航 | new-cms `/v1/public/interface`；i18n 与 site | 复用语言发布与消息校验；整理缺失词条，不新增本地英文兜底 |
| 首页标题、描述、能力说明、FAQ、Closing、SEO | new-cms `/v1/public/home`；home | 保留当前内容解析与发布事实，按新版布局消费 |
| 模型、分类、封面、showcase、接入示例 | new-cms 现有模型与 integrations 接口；models | 首页通过 models 公共入口读取；消除硬编码英语、指定型号与模型产品内容的本地替代 |
| 首页原有展示视频与图片 | 仓库现有设计资产及其原始来源；home | 保留 v3 素材和切换体验，独立于模型数据；使用设计素材标记及来源，CMS 发布示例优先 |
| 公开价格 | Core 现有公开目录及模型查询；models | 保留 Credits、微额精度、单位、可用状态与部分失败规则 |
| 登录、密钥、余额、充值、用量、执行 | Core；原 auth/console/studio 模块 | UI 整理不改权限、持久化、支付和执行 HTTP 契约 |

复用现有 HTTP、响应预算、错误分类和取消机制。CMS JSON 总期限与 Core 公开价格读取目前均为 5 秒，不叠加隐式重试；慢请求在所属区块结束为明确不可用状态。没有数据库迁移、新服务、消息队列或新的生产配置需求。

### 首页内容映射与 FAQ

| 新首页区域 | 当前可用来源 | 约束 |
| --- | --- | --- |
| Hero 主标题、说明与主要动作 | `PublicHome.hero.title`、`subtitle`、`primaryLink` | 保留 v3 字级与分行能力；产品文字由 CMS 编辑，不能继续从预览英文 JSON 读取 |
| 模型发现 | 当前发布推荐结果与分类查询 | 使用当前语言、发布顺序和准确模型身份；不固定某个 Opus 版本 |
| API 示例 | 模型 integrations 发布结果 | 原文复制，保留条件、依赖、步骤和模型绑定；缺失时不生成示例 |
| 控制能力区 | `hero.capabilities` 与真实账号能力 | 现有 kind 是 routing、keys、usage；不能把 routing 数据假装成独立预算卡。文案无法无损映射时先明确内容调整 |
| FAQ | `PublicHome.faq.heading/items/documentationLink` | 新首页正式区块，位于 Control 后、Closing 前；问题、答案、链接与链接后文字完整保留 |
| Closing | `PublicHome.closing` | 使用已发布文案与动作 |
| SEO | `PublicHome.seo/translations` | 与正文的 locale、发布状态和版本一致 |

首页 FAQ 复用现有 `FaqItem` 和 `PublishedLink`，与 Pricing 使用同一基础交互。正文服务端输出，原生 details/summary 保证无脚本可阅读；支持键盘、RTL 与长文本。FAQ 空结果不编造条目；FAQ 与首页内容不可用时给出相应状态。若选择补充结构化数据，只序列化实际可见、已发布的问答并使用安全序列化，不能据此承诺搜索富结果。

当前 v3 产品文案需要映射回 CMS 发布事实，首页设计素材则保留独立展示职责。已有字段直接复用；只有确实没有现有字段承载的新产品内容才需要 CMS 补发。纯 UI 模块消息沿用 Pricing 已有的 next-intl 补充机制，保留父消息并按 formatting locale 选择，不把它当作产品内容兜底。当前导航可直接使用 `cmsModel.home`、`cmsModel.pricing` 与现有 site 词条，无需升级远端契约。已有 v11 消息契约严格校验 namespace 与 keys，不能向该响应随意加字段。

不把“删除旧 UI”扩大为删除当前 CMS v1 的必需字段。只有确认旧字段没有消费者且 CMS 同步支持新契约时，才另做明确的契约切换。默认方案继续消费当前 home 内容契约，不为 UI 改造预建一个 home v2 API。

### 建议的内部读取接口

将现有 v2 readers 改为 home 所有、显式接收 locale 的能力，例如 `readHomeShowcase(locale)`、`readHomeCatalog(locale)` 和 `readHomeApi(locale, showcase)`。这些名称是本方案建议的新内部接口，并非当前导出。对外从 `home/server` 导出，客户端只拿必要投影。

保持 `ready`、`empty`、`unavailable` 的区别；CMS 没有模型时不查其 Core 价格，Core 失败时保留已发布模型与其他成功价格。API 不可用不影响 FAQ；Footer 分类失败不影响首页；可重复的只读刷新使用现有 route refresh，不新增后台任务。

保留 `AppLocaleProvider`、`resolveContentLanguageAction` 和 URL 语言事实。移除固定英文 Provider、`homeV2`/`homeV3` 消息依赖和 `/en/*` 拼接。切换语言保留允许的查询、锚点和已有页面状态恢复机制；失败保持当前页面与可重试反馈。语言列表以 CMS 启用配置为准，不能从磁盘上存在的翻译文件推导已上线语言。

## 5. 路由与 SEO

- 正式首页只在 `/{locale}` 渲染新版，沿用 `publicPageMetadata('/')`、`contentPageMetadata`、`createPageMetadata` 的责任划分。保留 title、description、canonical、hreflang、Open Graph、Twitter 与发布收录条件；不继承预览 `noindex`、预览标题或预览页脚。
- 新首页 FAQ 和主要正文在服务端 HTML 中可读。页面内容、metadata、FAQ 使用同一语言和发布事实；正文不可用时继续使用现有不索引规则，不以本地静态文字伪装发布成功。
- 当前 sitemap 从 CMS 发布导出生成 `/sitemap.xml`，全量导出可用时按页面、模型和博客分片，超出导出或 URL 数量限制时可读取 CMS 的 16 个编号分桶。每份导出验证摘要、时间和翻译。定价页的规范 URL 要进入 sitemap，仍需 CMS 在发布导出中提供该页面。
- Pricing 移入 `(site)`，URL 仍为 `/{locale}/pricing`。把读取 locale/home 的适配从对 `(site)` 路由私有文件的跨组依赖收敛到合理入口，避免路由互相拥有业务查询。
- 删除 `/home-v2`、`/home-v3` 页面实现、独立根布局与专用重定向。展示媒体仍通过 `/assets/home-v2/` 提供，不改动正式首页视觉。
- 保留首页支付返回：有效 `order_id` 继续进入 `/console/recharges/{orderId}?returned=1`。旧 `?pricing=full#pricing` 的无脚本入口迁移到新 Pricing 的完整服务端价格展示，并同步导航和回归；canonical 不包含这些状态参数。
- model slug、筛选查询、详情返回目录信息、`#pricing`、`#integration`、`#studio` 等已有外部入口按实际目标处理。当前 Playground 只有占位，首页默认使用“查看模型”等真实动作；本次不把恢复执行隐含在组件化任务里。
- 登录、注册、控制台保持 noindex；草稿模型的鉴权、禁缓存与 noindex 规则保留，公共内容不能混入预览授权数据。

## 6. 性能目标与实现顺序

“秒开”作为生产环境验收目标。本次已完成生产构建协议夹具与原首页真实设计媒体的受控性能测量；海外真实用户、其他 CMS 发布媒体及物理手机尚未测量，不能把本地结果外推为全球性能保证。

1. 同一语言根布局与公开外壳提供站内客户端导航，外链及锚点保留原生语义。使用所属区块的 Suspense 提供渐进反馈；不添加已证实会让无脚本 Docs 卡在加载态的整页 `(site)/loading`。
2. 让标题、主要动作、FAQ 等正文不等待完整价格目录和媒体下载。首页内容与目录等可独立读取尽早并行；Catalog、API 和 Footer 各自渐进输出。保留请求内去重，避免 metadata 与正文重复读取同一发布资源。
3. Models 目前会在列表后读取价格与缺封面模型的详情；Pricing 目前会遍历目录分页并补别名价格。迁移时记录真实请求量，先消除重复、无用详情与串行等待，不凭假设重写已有计价服务。
4. 对首页初始选中的媒体优先提供轻量 poster/图片，非选中媒体按需加载；保留暂停、切换卸载、离屏暂停、后台暂停和 reduced-motion。模型示例 URL 来自 CMS；原有首页设计素材由 home 的私有展示层保留，不能为了测量结果移除背景，也不能据此补造模型产品内容。两张本地设计海报使用现有 Next `getImageProps` 优化，Loading 图片与最终视频 poster 共用相同 URL；CMS 与 Suno 外部地址不经过该优化。原媒体文件保留。
5. 本地 Inter 子集、尺寸占位与语义主题在服务端生效。只传当前页面必要数据与当前语言消息；公开首页不得因 barrel 引用加载控制台图表、执行 SDK 或全部语言资源。
6. 保持现有 CMS/Core `no-store`。跨请求缓存需要另有明确新鲜度、发布失效和预览隔离契约，不能作为本次默认前提；绝不缓存用户身份、余额、密钥或订单到公共响应。

建议验收预算如下，均为待实测的目标：

| 测量项 | 建议目标 | 条件 |
| --- | --- | --- |
| 桌面首访 FCP / LCP | p75 ≤ 1.0s / ≤ 1.5s | 生产构建、上游健康、1440×900、约 50ms RTT / 10Mbps |
| 窄屏首访 LCP | p75 ≤ 2.5s | 390×844、约 150ms RTT / 1.6Mbps、4 倍 CPU 降速 |
| 布局稳定性 | CLS ≤ 0.1 | 包含流式目录、字体和媒体替换 |
| 已预取站内跳转 | 100ms 内有视觉反馈，主要内容目标 ≤ 1s | 记录是否命中预取、网络和上游条件 |

每类至少记录 20 次、区分冷浏览器缓存与重复导航；保存请求瀑布、JS/图片/字体/媒体传输量及慢上游场景。测量失败时定位具体瓶颈，不以骨架已出现冒充真实内容达标。实验室数据与海外真实用户 p75 分开报告。

## 7. 迁移任务图

方案阶段只拆分；用户已授权进入 task-orchestrator 的“拆分并执行”模式。每项使用全新上下文，实施后先核验再推进依赖，同一工作区只允许一名实现者写入产品代码。

| ID | 交付结果与写入范围 | 依赖 | 验收 |
| --- | --- | --- | --- |
| UI-00 | 固定目标版本、桌面/窄屏/RTL 截图、路由与功能清单、生产性能基线、CMS 文案/媒体/词条映射；维护本方案与相关设计 | 无 | 每个内容项能指向当前契约或明确的 CMS 待发布项；不把未知能力写成现有事实 |
| UI-01 | 在 `components/layout`、现有 UI 和主题中完成统一品牌、Header、Footer 与容器；补公共入口及架构规则所需同步 | UI-00 | 四个主导航顺序、访客/登录态、语言切换、移动菜单焦点、Models Footer 目录及 Portal 主题行为通过 |
| UI-02 | 将 home-v3 及 v2 中仍需保留的媒体/目录/API 能力迁入 `modules/home`；保留有效 CMS 契约，补新版 FAQ 和显式 locale 的 readers | UI-01 | 当前语言的首页完整渲染；FAQ、分类、复制、价格精度、空/故障、媒体取消有行为证据；不再依赖版本模块 |
| UI-03 | 切换正式首页；Pricing 移入 `(site)`；Models、详情、本地 Docs 接入唯一外壳；迁移 `order_id` 与旧价格完整入口 | UI-02 | 每页只有一套 Header/Footer；已完成主体无非目标视觉变化；支付返回、目录筛选、锚点与无脚本入口有效 |
| UI-04 | 整理 `auth`、`console` 的主题、表单、侧栏、表格、图表和反馈；保留会话/权限/异步生命周期 | UI-03 | 登录注册、返回目标、退出/账号切换隔离、密钥和财务操作原有规则不变；窄屏和 RTL 可操作 |
| UI-05 | 完成首页 FAQ/SEO、多语言发布对照、Pricing sitemap 核对与精确旧 URL 重定向；同步 `_seo`、proxy、消息契约及相关测试 | UI-03 | HTML 正文、标题、canonical、hreflang、结构化数据（若有）和 sitemap 无发布事实冲突；无预览文案或翻译键外露 |
| UI-06 | 删除旧 home UI、版本目录、旧布局/主题分支、空 Provider 链；迁移测试与设计说明并清理确认无引用的资源 | UI-04、UI-05 | 生产代码无旧模块导入；无遗失有效契约/资源；保留等价行为覆盖；架构检查通过 |
| UI-07 | 集成版本执行四项门禁、定向 E2E、视觉与生产性能验收，记录结果 | UI-06 | 完整范围逐项有证据，报告测试数与覆盖率，不能用局部通过代替整体完成 |

```mermaid
flowchart LR
  A[UI-00 基线与内容映射] --> B[UI-01 共享外壳]
  B --> C[UI-02 新首页与 FAQ]
  C --> D[UI-03 公开路由切换]
  D --> E[UI-04 认证与控制台]
  D --> F[UI-05 国际化与 SEO]
  E --> G[UI-06 删除旧实现]
  F --> G
  G --> H[UI-07 集成验收]
```

默认串行实施；UI-04、UI-05 只有在共享契约稳定、具备独立 worktree 和明确集成边界时才并行。当前 Header、首页、FAQ 与 SEO 均有现行内容或消息可以承载，CMS 补发不是默认前置条件；只有坚持采用无法映射的新产品内容时才记录该外部依赖，不能拿本地素材或英文产品内容掩盖未发布状态。

实施切片调整：UI-04a 只将 auth/console 中的固定浅色替换为已经存在的语义变量，保留布局和业务接口，不改共享主题、Wordmark 或语言根布局，因此可在独立 worktree 提前并行；UI-04b 的根主题切换和全站 Portal 集成仍等 UI-03 完成。UI-04a 的补丁只由协调者核验后集成，不能把隔离工作区通过当作集成通过。

## 8. 删除与切换条件

| 对象 | 删除前必须满足 |
| --- | --- |
| `src/modules/home-v2`、`home-v3` | Home、Pricing 及测试的全部有效消费者已迁走；服务端入口与架构白名单同步 |
| 旧 `home` 展示、动画、PricingSection | 新首页不再引用；Pricing 和 SEO 所需内容契约继续有效；复制、媒体和动画资源清理行为已经迁移 |
| `(pricing)` 路由组 | 正式 Pricing 已在 `(site)` 提供同一 URL，metadata 和 Provider 生效 |
| 浅色/旧主题、`homepage-preview` 与按页主题分支 | 认证、控制台、404 和 Portal 已完成主题验证；不存在浅底配浅字等问题 |
| 旧测试 | 旧需求确实被替代；仍有效的行为断言已经迁移，不以删除测试或降低覆盖率通过门禁 |
| `/assets/home-v2` 的单个资源 | 生产代码、测试所需引用和 CMS 发布引用已核对；不能只做仓库全文搜索就删除 |
| proxy 的 `/assets/home-v2/` 例外 | 视频等素材已有正确静态路由，或确实没有消费者；当前 matcher 并未排除所有媒体扩展名 |

旧预览/设计文件的历史差异移入历史记录；当前长期设计、Pricing、模型目录/详情说明与 AGENTS 目录示意一起更新。不能让现行文档继续声称“正式首页保留旧视觉”或“Pricing 独立使用预览外壳”。

切换以可核验的代码切片进行，不引入长期双首页开关。发布与回滚不在本轮执行；未来若只是前端切换，可以按完整构建版本回滚。若同时升级 CMS 消息契约，必须先验证旧客户端仍能协商其版本，再发布依赖新版本的客户端；不能假设跨仓发布原子完成。

## 9. 验证矩阵与本轮已执行项

实施过程优先跑相关用例，每个代码里程碑按 AGENTS 执行 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test`。`test` 包含单测覆盖率与开发/生产冒烟；覆盖率阈值是 `vitest.config.ts` 的指定匹配范围，不是全仓统一门禁。

定向浏览器用例通过 `bun run test:e2e` 入口选择，使用 `header.spec.ts`、`footer-models.spec.ts`、`home.spec.ts`、`pricing-page.spec.ts`、`model-detail-layout.spec.ts`、`architecture-seo.spec.ts` 和相关 Docs/认证/控制台用例。浏览器回归验证导航、数据展示、错误恢复与键盘交互，不以固定屏宽、列数或几何位置作为成功条件。旧预览地址没有专用重定向。故障修复保留失败证据，再修复与复跑。

重点覆盖：

- Home → Models → 详情 → Pricing → Docs → Console 的入口与语言保持；访客/已登录/恢复中/过期状态。
- 新首页 FAQ 的发布内容、链接后文字、原生展开、键盘、RTL、空与失败；无脚本可阅读及 SEO 一致性。
- 320/390/768/1024/1440px，英文、中文、德文长词、阿拉伯语；同时验证自定义 locale code 与 htmlLang 映射。
- 首次 SSR、客户端切换、刷新、前进后退、语言切换中的查询和锚点；不只人工修改 `dir`。
- CMS 部分失败、Core 部分失败、真实零价、缺价、无发布内容与慢媒体；无本地产品兜底、无翻译键外露。
- 手机菜单 Escape、焦点约束/恢复、桌面断点关闭；媒体、observer、监听、timer 和请求的清理。
- canonical/hreflang、首页和 Pricing 的收录入口、草稿与私有页 noindex；`order_id` 返回与旧完整价格入口。

`4e2677c` 集成基线验收；下列数字不代替首屏媒体恢复后的验证：

| 检查 | 实际结果与限制 |
| --- | --- |
| 独立审查 | 整体迁移、UI-07e 与 UI-07g 运行时增量分别由两名全新只读代理审查，当前无剩余实现发现。最后仅两份 E2E 的低风险增量由一名全新只读代理覆盖两维；没有运行时/HTTP/配置变更，单路依据与原始验证写入 `/tmp/oneaster-ui-07h-test-review.md` |
| `bun run lint` | 最终集成版通过：Next typegen、架构检查、类型感知 oxlint 零错误零警告、1439 文件格式检查。日志 `/tmp/oneaster-ui-07h-gate-lint.log` |
| `bun run typecheck` | 最终集成版通过，包含应用与部署 TypeScript 项目。日志 `/tmp/oneaster-ui-07h-gate-typecheck.log` |
| `bun run build` | 普通生产构建独立执行并通过，不以 E2E 装置构建代替。日志 `/tmp/oneaster-ui-07h-gate-build.log` |
| `bun run test` | 357 文件、4415 单测通过；开发与生产浏览器冒烟各 13 项通过（Docs 2、native-content 11），合计 26。日志 `/tmp/oneaster-ui-07h-gate-test.log` |
| 覆盖率 | Vitest 实际统计范围：statements 92.38%、branches 88.76%、functions 92.92%、lines 94.49%；配置内匹配范围/逐文件门禁通过，不代表所有源文件统一达到同一门槛。原始数字 `/tmp/oneaster-ui-07h-coverage-summary.json` |
| 定向浏览器 | 各冻结切片分别通过：UI-07c 58 项；UI-07d 70 项集成回归；UI-07e 44 项 Home 与 8 项内容回归；UI-07g 21 项受影响交互；UI-07h 最终 9 项（8 Home visual、1 对比度）。重复用例不相加充作独立覆盖量；没有运行全量剩余 E2E 的通过声明。最终各批次均 0 skipped、0 flaky |
| 首屏脚本预算 | 已测最终运行时 18 个同源应用 script 压缩正文共 264641 bytes，小于原 286720-byte 门槛；统计和压缩条件未改。全部 JS 含预载为 19 个、273131 bytes；字体 96488 bytes |
| 视觉与受控性能 | 已测运行时冻结摘要 `c1b307099e71068982ee2be9f7354550e57ecec18541a4024bab8ba455f3a29d`。每种 profile 20 冷访与 20 回跳，共 80 健康样本：桌面 FCP/LCP p75 300ms，窄屏 1036ms，CLS 均 0。桌面 50ms/10Mbps；窄屏 150ms/1.6Mbps、4 倍 CPU。3 个 2000ms 慢目录诊断的完整核心为 2322.5/2320.8/2328.3ms；初始串行基线均值约 4.04s，API 并行后约 2.32s。无 Home 预取命中，不声称已验证预取后 100ms。此前截图覆盖布局、标点与 RTL，未覆盖原 v3 背景媒体保留；夹具也未加载这些媒体。因此该结果不能证明原首屏视觉完整，亦不能外推至媒体恢复后的性能 |
| 文档核对 | 人工核对当前路径、任务依赖和事实来源；项目 oxfmt 排除了 `docs/**`，不把上述格式门禁当作此文档的格式验证 |

正式首页、FAQ/SEO、公共外壳、主题与旧实现退出的既有验证保留。原有首屏媒体缺失是本次用户反馈确认的回归，需要真实媒体的新增验证；生产环境海外真实用户分位尚未采集，不能以本地发布装置或实验室性能代替。

首屏媒体恢复版验收（UI-08）：

| 检查 | 实际结果与限制 |
| --- | --- |
| 视觉与数据边界 | 恢复 Video、Text、Image、Audio 的原视频、图片、海报和来源；五份本地素材与 `53b43b9` 逐字节一致。初始选择 Video；CMS 匹配示例优先。设计素材不写入模型 example，未发布 Home 仍无 Hero/noindex。协调者实际查看最终桌面、窄屏、RTL、静态海报及音频场景截图 |
| 红绿与独立审查 | 修复前新增回归 5 失败、1 空态通过；最终 Home 13 文件/101 单测通过。最终运行时由两名全新只读代理审查，两维无有效发现；13 路径 SHA 均匹配最终 manifest。另有早期源码版本审查记录，不用其结论代替最终版 |
| 最终四门 | lint、typecheck、普通 build、test 全部 exit 0；358 文件/4423 单测通过，开发和生产各 13 冒烟。Vitest 实际统计 S92.36/B88.72/F92.88/L94.47%，配置内门禁通过；没有更改阈值。实际选择策略仍在 Home/data 门禁范围 |
| 定向浏览器 | 85/85 通过：journeys 63、native publication 22，包含真实 MP4 播放/暂停/离屏恢复、Range206、原图片、reduced-motion、无脚本海报、Header/Footer、品牌、SEO、多语言、窄屏、RTL 与发布故障。与冒烟重复的用例不累计为独立覆盖量 |
| 完整性能 | 最终 desktop20+narrow20 cold 样本，桌面 FCP/LCP p75=320/396ms，窄屏=1060/2104ms，CLS 均 0；网络/CPU条件与原门槛不变。同源应用 script 压缩正文268600B，低于286720B。海报实传68998B，解码尺寸仍1920×1080；每次冷访只有一份相同URL海报和一份1737821B原视频，没有额外原海报或视频重复下载 |
| 视频与音频 | 桌面视频首帧/首次播放 p75=830.6/880.3ms，窄屏=4176.3/4226.7ms；海报LCP不代表视频已播放。原Suno海报解码768×768、原音频实际播放成功。跨域字节受TAO限制，不能按ResourceTiming的0声称零传输 |
| 保留失败与证据 | 原海报恢复和只提高优先级两轮均完整保留40个cold样本，窄屏LCP p75=3468ms，原2500ms目标失败；随后同图Next优化，先3个诊断样本、再最终40样本通过。原始记录分别在 `output/ui-unification/hero-media-restore{,-priority,-optimized-probe,-final}`；四门和85浏览器原日志在 `hero-media-restore-verification`。最终1427个运行时/脚本/测试/配置文件SHA无漂移。所有自启进程和端口已释放 |

本轮为本地生产协议装置、真实设计媒体及公开原CDN验证，不是海外RUM；默认场景性能不外推到每个CMS自定义示例或所有切换素材。完整交付报告为 `/tmp/oneaster-hero-media-restore.md`，最终双路审查为 `/tmp/oneaster-hero-final-review-{behavior,structure}.md`。

## 10. 执行记录

实施基准：`53b43b9`，`codex/home-v2`，已有未跟踪方案文档保留；复用当前工作区，默认串行，不创建平行实现者。所有派发均使用 `fork_turns: none`，不继承父会话。

当前工作区随 managed worktree 创建切换至 `/Users/wr/.codex/worktrees/ui-console-style/oneaster-client`。最终集成与构建以此工作区为目标；共享外壳仍在原 checkout 完成，协调者核验后转入当前工作区。原 checkout 的本次自有修改只在完整转移验证后清理，保留用户原提交与其他变更。

| 任务 | 代理与尝试 | 状态 | 证据 |
| --- | --- | --- | --- |
| UI-00 | `/root/ui00_baseline`，第 1 次 | 静态映射已核验 | 协调者已读取 `/tmp/oneaster-ui-00.md`；现有导航、首页内容与消息可复用，不默认引入 CMS 协议变更；生产性能测量留至集成验收，未称已完成 |
| UI-01 | `/root/ui01_shared_shell`，第 1 次 | 用户中断后停止 | 留下 17 个共享组件/测试文件的未提交改动，没有完整验收报告；已确认无遗留检查进程 |
| UI-01 | `/root/ui01_header_v3_finish`，第 2 次 | 已集成并核对接口 | 协调者已读实际 diff 与报告并应用补丁 `2413b9fd7e2f0d8528ec87531581d064db84bbe193c30ad2aceb275676d1c104`；切片 lint/typecheck、11 文件 74 单测、12 定向 E2E 通过，含 320px 控制台菜单遮挡红绿证据；完整页面浏览器验收待后续 |
| UI-02/03 | `/root/ui02_home_v3_direct`，第 1 次 | 主切换已核验 | 已读报告、实际首页和路由代码；直接迁移 v3 主体与 FAQ、Pricing 入公开组，移除旧目录；切片全量单测 356 文件/4380 用例，S92.25/B88.64/F92.71/L94.33%，门禁通过；主切换记录 `docs/history/ui-home-migration-2026-11-03.md`；尚需补齐独立 CMS 推荐在首页正文未发布时的展示回归 |
| UI-01 + UI-02/03 合并 | 协调者 | 类型与目标单测通过 | 目标 25 文件/196 用例，`bun run typecheck` 通过；最终工作分支 `codex/ui-unification`，当前 worktree 已安装锁定依赖，无 node_modules 符号链接；没有提交或发布 |
| UI-04a | `/root/ui04a_auth_console_styles`，第 1 次 | 用户中断后停止 | 没有产品代码变更；其 worktree 已交给主首页迁移，认证/控制台整理在主切换后继续 |
| UI-04/05/06 | `/root/ui06_finish_integration`，第 1 次 | 收尾代码与定向检查完成 | 全量 355 文件/4389 用例，S92.33/B88.69/F92.81/L94.42%，配置门禁通过；lint/typecheck 通过；7 文件 36 E2E 与焦点 7 项复跑通过；ICU、CMS 空首页/媒体、Docs 迟到复制均有红绿证据。报告 `/tmp/oneaster-ui-06.md`；无脚本价格 pilot 未执行，不据此宣称通过 |
| UI-07a | `/root/ui07_noscript_boundary`，第 1 次 | 原生路径已核验，预算仍失败 | 已复用真实发布推荐作为同布局 pending 内容；完整价格统一沿用 `/pricing?pricing=full#model-rates`，默认路径仍渐进。59 相关单测、lint/typecheck 与 native/CN 5 项通过；延迟目录 2000ms 时 Hero 43.4ms 可见。首屏压缩 JS 290484 bytes 超过 286720 门槛，保留失败；对照显示此前已超，未下调门槛。报告 `/tmp/oneaster-ui-07a.md` |
| UI-07b | `/root/ui07b_script_budget`，第 1 次 | 首屏预算与边界改动已核验 | 模型数据入口不再重导出列表/详情呈现组件，相关路由迁移到显式服务端呈现入口；首屏 18 个脚本共 263659 bytes，保留原 280KiB 门槛，Home chunk 10413 bytes 未变。17 文件 270 单测、lint/typecheck、预算 3 项通过；扩展导航 35 通过/7 失败，完整保留失败交 UI-07c 同步，未称整批通过。报告 `/tmp/oneaster-ui-07b.md` |
| UI-07c | `/root/ui07c_home_review_fixes`，第 1 次 | 修复及集成核验完成 | 首页真实详情 CTA、媒体双身份、分类源卡片投影、报价故障/缺价、执行不可用但保留报价、长金额与原生搜索均有红绿证据；15 文件 140 相关单测、lint/typecheck 和最终 58 E2E 通过。两次失败批次、夹具 401 与水合探针竞态完整保留，未改生产数据或预算；报告 `/tmp/oneaster-ui-07c.md` |
| 独立审查 | `/root/ui_review_behavior`、`/root/ui_review_structure`，全新只读上下文 | 两路最终复核完成 | 均逐一核对最终 280 路径 SHA；行为路 8 独立探针与 172 定向用例通过，结构路架构检查、23 文件 303 用例与 4 独立探针通过。各自未运行覆盖率/四门，不与协调者结果混计 |
| UI-07d | `/root/ui07d_performance_visual`，第 1 次 | 当前快照性能与剩余集成验收完成 | 73/73（70 既有回归、3 性能/截图），80 健康样本与 3 慢源诊断完整保留；冻结源 280 路径无变化，所有自启进程释放。报告 `/tmp/oneaster-ui-07d.md` 明确仅证明 `20956b84…`，不代替后续版本验证 |
| UI-07e | `/root/ui07e_home_cleanup`，第 1 次 | 完成并经双路增量审查 | 迁移旧 Home 价格/复制/卡片、弹出页、图像角色与 cn 水合断言；API 独立计数并行、CMS 标题 separator 归 lead。13 文件精确增量、110 单测、44 Home E2E 与 8 内容回归通过；报告 `/tmp/oneaster-ui-07e.md`。两路独立报告 `/tmp/oneaster-ui-07e-review-{behavior,structure}.md` |
| UI-07f | `/root/ui07f_final_performance`，第 1 次 | 完成 | `f91bf878…` 运行时的 80 健康样本与 3 慢源诊断、3/3 项生产验证通过，保留先前全部原始样本。API 慢目录完整核心均值约 2.32s；报告 `/tmp/oneaster-ui-07f.md` |
| UI-07g | `/root/ui07g_rtl_pointer`，第 1 次 | 修复及双路审查完成 | 真实 AR 初始 Text 中心被旧悬浮按钮挡住有生产 red。BackToTop 仅滚离一屏后出现，用显式 ref 将键盘焦点归还现有 skip link，Header/Hero 样式零修改；资源/SSR/恢复/resize 与 21 项交互通过。四门 4415 单测、26 冒烟；80+3 性能 3/3 通过。运行时冻结 `c1b307…`，所有进程释放；报告 `/tmp/oneaster-ui-07g.md` |
| UI-07h | `/root/ui07h_final_test_migration`，第 1 次 | 两处测试补强及最终门禁完成 | 在任何切媒体前核对 4 个初始 tab 中心；将已删除 Workspace 的正常文本对比度目标迁到 3 条真实 CMS Control 描述，真实祖先背景下对比度 7.8796，保留 4.5 门槛。旧测试 0 对 3 red，最终 9 E2E 与四门通过。仅两份 E2E 变化，1378 个运行时/资源/配置依赖路径无变化，独立单路审查另记；不重复 80 样本 |
| 最终四门 | UI-07h 在最终集成工作区执行，协调者读取实际日志核验 | 全部通过 | lint、typecheck、普通 build、完整 test 分别 exit 0；357 文件 4415 单测，S92.38/B88.76/F92.92/L94.49%，配置内门禁通过；开发/生产各 13 冒烟。没有在无新变更时重复构建；结构化结果 `output/ui-unification/final-verification.json` |
| Git 交付确认 | 协调者按用户最后指示核对 | 已具备提交推送条件 | 本地及远端 `codex/home-v2` 均为 `53b43b9`；原工作区仅本次方案文档副本，无额外未提交代码。当前分支包含该最新基础和全部重构，故直接提交/push `codex/ui-unification`，无需合并或改默认分支；不部署站点 |
| UI-08 首屏媒体恢复 | `/root/home_hero_media_restore`，第 1 次；两轮性能优化 | 修复与最终集成验收完成 | 用户反馈 `4e2677c` 首屏媒体丢失，恢复 home 私有设计素材、默认 video、原海报与切换体验。两个失败性能基线保留，同图Next海报优化后40个cold样本通过；最终四门4423单测、26冒烟与85定向浏览器通过。协调者读取实际日志、截图与SHA，最终双路全新只读审查无有效发现；不部署站点 |
| 实施前 lint | 协调者 | 通过 | `bun run lint`，类型生成、架构、类型感知 oxlint 和 1548 文件格式检查通过 |
| 实施前单测覆盖率 | 协调者 | 通过 | 366 文件、4457 用例；statements 91.98%、branches 88.02%、functions 91.80%、lines 94.23%；配置内覆盖率门禁通过；原始日志 `/tmp/oneaster-ui-baseline-unit.log` |
| 实施前 typecheck | 协调者 | 通过 | `bun run typecheck`，应用与部署两个 TypeScript 项目通过 |
