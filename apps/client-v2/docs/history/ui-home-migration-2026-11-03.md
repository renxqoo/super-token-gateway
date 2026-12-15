# 首页统一迁移记录

本次将 home-v3 现有 Hero、Catalog、API、Control、Closing 的 JSX、Tailwind 尺寸、响应式与媒体交互直接迁入 `src/modules/home`，由正式语言首页装配。首页使用父语言、认证和 SiteFrame；展示层没有内部 Header、Footer 或固定英文 Provider。

## 内容与读取边界

- 保留 CMS home v1 的 PublicHome、解析器、service、testing 与消息契约。Hero 使用 hero；Catalog 使用 featuredModels；API 使用 workspace.quickstart 与 kind=api 的说明；Control 使用 workspace.heading 与 hero.capabilities；Closing 使用 closing。
- Control 保留 routing、keys、usage 三种能力的已发布语义。FAQ 放在 Control 与 Closing 之间，原生 details/summary 在服务端 HTML 中保留 answer、link、afterLink 顺序。
- 模型、展示样例、集成代码均显式传入 locale，按发布顺序读取；首页不引用 curated 产品素材、固定 Opus 版本或英文产品兜底。Core 报价按 modelId 精确关联，并隔离逐模型故障，保留计价单位、零报价、微积分精度与 bidi 隔离。
- 首页标题使用 CMS 内容先返回，Hero 媒体、Catalog 报价、API 示例有各自 Suspense 边界。Footer 的读取仍归父 SiteFrame。
- 缺失或故障的 home 内容显示真实 empty/unavailable 状态。SEO 沿用 publicPageMetadata('/')，没有引入预览页 noindex 或新的远端契约。
- 有效 UUID order_id 返回充值详情的规则保留；旧 pricing=full 跳到同语言 `/pricing#model-rates`。Pricing 正式路由归入 `(site)`，主体、表格、筛选和 FAQ 保留；PricingProvider 仅叠加 pricingPage 与父消息。
- `/home-v2`、`/home-v3` 的精确旧入口由当前发布语言规则协商重定向；`/assets/home-v2/` 继续放行，实体资源保留。

## 测试迁移

| 原测试范围 | 当前覆盖去向 |
| --- | --- |
| home-v2/v3 readers | home/read-home-{catalog,showcase,api} 测试：语言、发布排序、身份、逐模型报价、空/故障与无 curated 兜底 |
| home-v2 媒体、v3 Hero | home-media、home-page：视频播放/暂停、降级、reduced-motion、可见性、卸载、音频释放、图片错误、键盘分类、来源标记 |
| home-v2/v3 API | home-api、home-page：完整代码/requirements、键盘语言切换、复制成功失败、清除旧状态、迟到结果不能覆盖新复制结果 |
| 原首页报价与 FeaturedModels | home-catalog 与 reader 测试：列表语义、模型目的地、Core ID、来源失败与未匹配分离、执行不可用仍保留已发布费率、零报价、精度、单位、比较价格、搜索与分类 |
| 原首页 SSR、语言 | home-faq、home-locale-hydration、路由 published-pages：服务端问答、链接、main、父格式语言、metadata、流式边界、充值返回与 Pricing 重定向 |
| 原 carousel、workspace 堆叠、旧动画实现 | 随明确替换的展示目标退出；原生分类和媒体可见性覆盖迁至 home-media/home-page；浏览器布局覆盖迁至 home/home-visual/featured-models |
| 原预览 E2E | 合并到正式 home.spec；旧根目录与预览 noindex 断言退出，保留语言、搜索、空态、键盘、窄屏/RTL 与目的地验证 |
| 原首页完整价格表 E2E | 完整目录导航/筛选/FAQ/单位迁至 pricing-page；详情率表仍由 pricing.spec/table-style 覆盖；旧首页专用价格预览及其滚动高度退出 |
| 首屏预算和防止 hydration 隐藏内容 | home-entry 保留压缩 JS 小于 280 KiB 门槛及可见内容采样，选择器迁到当前 Hero/API |
| Pricing 翻译键外露 | pricing-page 增加响应 HTML 与 hydration 后 Header/Footer 无 homeV2/homeV3/pricingPage 原始键，且逐项检查本地化导航名称 |

保留 published-home.server、published-home-model-media、home-locale-hydration 的既有有效服务端契约覆盖。没有新增 skip、下调覆盖率阈值或提交构建产物。

## 本切片检查

- `bun run lint`、`bun run typecheck` 和架构检查通过。
- `bun run test:unit`：356 文件、4380 用例通过；覆盖率 statements 92.25%、branches 88.64%、functions 92.71%、lines 94.33%，配置内门禁通过。
- 定向单测：18 文件、262 用例通过。
- 语言硬编码回归取得旧实现失败证据：非英文请求实际四次读取 en。复制乱序回归取得旧逻辑失败证据：先发请求迟到覆盖最新失败反馈；修复后通过。
- 本轮没有运行 build、test:smoke 或浏览器 E2E；协调者要求先集成共享 Header/Footer，再在完整版本运行浏览器与最终四项门禁。以上 E2E 为已迁移的验证脚本，未声称执行通过。

外部 CMS/Core、公共媒体资源、根主题和共享组件均未修改。待集成核对的独立消费者包括 llms.txt 的旧首页 #pricing URL；Models 的旧 pricing=full URL 已能经本次重定向进入完整 Pricing。


## UI-04/05/06 集成收尾

语言根布局在首份 HTML 选择 marketplace 主题，公开 SiteFrame 不再重设主题。认证、控制台、本地 Docs 与通用反馈组件改用语义表面、文字、边框和状态色；主题补齐深色侧栏、蓝紫图表、成功与错误反馈。保留首页和公共 Header 的现成布局，以及控制台 Header 的 320px 间距修复。

RouteProvider、SiteProvider、SiteStore 与 SiteNotifications 确认没有业务复制调用方后退出，私有机制测试一并删除。首页和 Pricing 的复制仍由各自组件管理，Docs 使用根 Toast。SitePublicationProvider 仍将真实 CMS 站点文案合入 next-intl，是 Footer 品牌说明、版权及 UI 标签的有效来源，因此保留发布读取，只删除无消费者的 Context/hook。

公开路由红测证明：home 为空时直接返回 ContentEmpty 会丢掉独立 CMS 推荐模型。修复后，真实空态与不可用态保留在唯一 main 中，正文缺失仍展示独立可用的推荐与目录，且保持 noindex，不补造本地 Hero、FAQ、Closing。目录支持发布推荐中的 embedding 模型身份。

Models 红测证明：CMS 缺媒体时，minimax-h3 等已知 slug 仍显示本地 curated 素材。现改为先发布 cover、再身份匹配详情的可显示 showcase，缺失或故障诚实为空。删除无消费者的两个 curated 运行时文件及导出，保留 public/assets/home-v2 实体与路由放行。取消和身份边界回归仍保留。

HomeUiProvider 的合法 ICU 字面量曾被二次解析为新参数，公开 Home 组件回归取得 FORMATTING_ERROR 失败证据。现对继续含 model 的模式保留原始 ICU，对预格式化标签保护字面量，覆盖转义大括号、相邻大括号、引号和 prompt 参数。Docs 复制卸载后曾向下一页发迟到 Toast，回归红测后用按代码实例的请求代次收尾。

llms.txt 和 Models 的无脚本价格入口直接指向同语言 /pricing#model-rates。保留旧 pricing=full 桥接和 order_id 返回优先级。sitemap 仍只消费 CMS 真实发布导出；本轮没有向导出中新增 Pricing，也没有写入 CMS/Core。旧预览路径按现有发布语言路由协商，不改成固定英文或未经验证的永久规则。

试加 (site)/loading 的浏览器失败快照显示，无脚本 Docs 永远停留 Loading。撤回该可选边界后，同一个“documentation initial fragments align without JavaScript”用例转绿。保留首页已有区块 Suspense；没有宣称所有无脚本价格路径通过。

控制台浏览器回归中，旧断言按已确认现行契约迁移：无模型创建要求至少一个有效型号，不再声明 50 上限；缺失请求数据为 -- 并保留本地化 title；模型列显示第一项与 +N，完整 ID 在 Popover 中逐项验证。依据为 console-core-api/DESIGN、KEY_MODEL_SELECTION、KEY_MODEL_DISPLAY 与既有独立单测，不改业务规则或削弱权限、秘密、持久化、分页和 CSV 要求。

当前设计入口为 architecture/public-ui.md。旧 v2/v3 预览和浅色首页视觉迁至 history，原设计路径保留指向当前说明和历史快照的文档入口。README、AGENTS 和相关现行设计同步模块归属、正式 Pricing、统一主题、CMS-only 媒体与实际工具版本 Bun 1.4.4。

本切片最终验证：lint 零错误零警告、架构和格式检查通过，typecheck 通过；test:unit 为 355 文件、4389 用例，statements 92.33%、branches 88.69%、functions 92.81%、lines 94.42%，配置内门禁通过。7 文件重点生产 E2E 为 36/36，通过根主题、认证、控制台、Docs 无脚本、Portal、焦点、表格与 llms.txt。浏览器日志和红绿证据交接于 /tmp/oneaster-ui-06.md。标准生产配置的独立 build、test:smoke、完整 test、native-content 的无脚本价格 pilot 与真实性能复测由协调者继续执行，未由本轮 36 项覆盖。

## UI-07 无脚本内容边界

慢目录回归证明：Hero 及时返回，但普通 Suspense 的 Catalog fallback 不含推荐模型；完整价格查询仍使用普通流式目录，禁用 JavaScript 时表格不可见。首页 fallback 改用 home 聚合已发布的 featuredModels 保留真实身份、封面与详情目的地，价格仍显示加载，完整目录和报价继续独立读取。Pricing 沿用同一 `pricing=full` 参数提供服务端等待后直接输出的完整模式；旧首页桥接、Models 待报价入口和 llms.txt 同步该目的地。普通 Pricing 保留现有布局和渐进读取，加载区向无脚本访问者提供完整原生链接，canonical 保持同语言 `/pricing`。

本轮定向单测为 9 文件、59 用例通过，未运行覆盖率。三种浏览器语言的中文 hydration 与两项无脚本价格回归为 5/5；固定 2000ms 目录延迟下，Hero 可见时间为 43.4ms。中文回归的旧首链接选择器已限定到真实模型卡片，保留详情 URL 语言断言。Pricing 与 llms 浏览器回归通过；合并的 9 项相关浏览器检查为 8 通过、1 个首页脚本预算失败：修复版 290,484 字节高于 280KiB。临时还原本轮三处 Home 客户端运行时代码的对照仍为 290,155 字节，证明预算超限在本轮修复前已存在，本轮增加 329 字节；取证后按 SHA-256 完整恢复。没有改门槛或跳过用例。独立正常配置 build、完整 test 和覆盖率由协调者最终执行，未以测试装置构建代替。详细命令与边界见 `/tmp/oneaster-ui-07a.md`。

## UI-07c 审查修复与迁移验证

首页 Hero 保持现成按钮布局，模型动作使用已发布详情 URL 和现有查看模型标签，无模型时保留目录入口。删除首页专用 tryHref、playground 支持判断和试用标签映射；详情保留原有静态预留区及外部锚点，未恢复 Studio 执行入口。

Home Hero 与 Catalog 借用详情媒体前同时核对 CMS id 与 Core modelId，不匹配时保留来源列表的身份、封面和独立价格。目录各聚合保留自己的来源卡片，相同 slug 的不同身份或修订不能跨分类覆盖名称、类别或封面。详情沿用原有请求缓存，一次目录读取内只按 Core modelId 共享报价 Promise；所有分类与卡片仍并发读取。

Core 来源失败与成功但无匹配分别显示现有连接错误和缺价消息，逐模型失败不影响其他报价。available:false 保留成功响应中已发布的费率，与既有首页契约及详情价格摘要一致。金额继续使用 BigInt、原单位与方向隔离，合法长金额通过卡片内部换行完整显示，常规字号和间距不变。

搜索可见输入承担原生 search 字段，无脚本输入也能提交。水合后提交继续 trim 并省略空词，保留分类与 callable。Models 页面将原生表单中的单值空或空白搜索视为未筛选；共享 HTTP 查询解析器保持严格拒绝空词、重复值和非法条件。

迁移测试按真实目标与夹具同步：未发布首页正文仍展示独立 CMS 推荐目录；上游不可用显示目录不可用状态并保留 noindex 和 retry；移动语言切换先打开 Dialog；旧预览请求复用设有语言 Cookie 的 context.request；详情继续精确验证现有五列表头、输入输出金额和无标准价时的两个占位列。Lyra 的匿名报价夹具实际落到 401，因此验证连接错误且没有价格；另两张匹配卡片仍分别验证 100/200。成功但无匹配的缺价消息由 reader 与公开组件回归独立覆盖。

长金额浏览器测试通过真实分类交互确认水合完成后再注入边界文本，验证 390px/1024px、LTR/RTL 每行实际矩形均在卡片内。延迟水合的逐帧检查选择当前实际可见的 Hero，排除 React hidden streamed payload，保留帧数、全帧 opacity=1、标题和按钮可见性。280KiB 预算和资源统计方式保持原样。

本轮有效回归取得 CTA、双身份、来源状态、执行不可用报价、原生搜索、分类来源卡片覆盖和长金额裁切的失败证据。最终相关单测 15 文件、140 用例通过，未运行覆盖率；lint 零错误零警告、typecheck 通过。生产装置 E2E 为 47/47，独占内容故障 pilot 为 11/11，均无 skip 或 flaky；首屏 18 个压缩脚本共 264,532 字节，小于原 286,720 字节门槛。标准独立 build、完整 test、开发与生产 smoke 及覆盖率由协调者收口，本切片不以装置构建代替这些检查。详细命令、历史失败与进程释放记录见 `/tmp/oneaster-ui-07c.md`。

## UI-07e Home 并行读取与遗漏旅程

API reader 接收 Hero 共享的展示模型 Promise，独立 callable 目录总数同时启动；每个模型接入示例仍等身份就绪后读取，并核对 Core modelId。路由完整流回归在修复前证明，2 秒慢目录后仍额外等待总数；并行后在同一等待窗口内返回真实总数与明确的示例空态，没有增加请求、缓存或本地数量。

两份遗漏首页 E2E 按正式 v3 展示迁移。价格验证金额、单位、方向隔离和逐模型连接失败，复制改为当前 CMS 接入示例的完整代码、语言与准备要求。成功路径验证真实剪贴板读写，拒绝路径注入 Web API 的 DOMException 并验证失败反馈及可手动复制的原文；旧固定基础地址和中文本地 fallback 断言随目标替换退出。

Home 与 Models 保留同一 CMS 名称、slug、公开目的地和可观察身份来源，分别遵循各自布局。Home 上部单链接在同 tab 打开详情；Models 保留目录返回上下文和既有新 tab 行为。Models 的封面、模型图片与开发者文字按实际呈现分别核对，不再要求两页完整 textContent、价格加载结果或图片插槽相同。首页关联的详情旅程保留真实标题、无弹窗和返回首页。开发者图片旅程使用当前语义查询，分别核对 CMS 开发者与模型图片的精确来源、加载、未发布、失败和 HTTP 状态，保留详情与 related 的独立身份要求。

Hero 标题将 CMS separator 放到 lead 段末尾，tail 单独展示，保留字段自带空白与完整原文。两个 span 的类名、字号、布局与交互保持；英文、中文和阿拉伯语的真实 innerText 红测证明旧首段缺少标点、第二段以标点开头，修复后的两种宽度均通过。

中文别名水合旅程只读取可见且唯一的 Catalog，首次 SSR 独立核对真实 CMS 模型名称与所有 cn 详情目的地；允许合法的加载到就绪过程。脚本释放后，两张有价模型的 100/200、中文单位与每笔报价的真实可见性均验证，身份、标题和语言目的地保持；完整就绪正文与刷新一致，保留 htmlLang、语言选择和无 pageerror。React 隐藏的流式 payload 不作为用户可读价格。

本轮定向单测 13 文件、110 用例通过，未运行覆盖率；lint 零错误零警告、typecheck 通过。首页目标 E2E 44/44，内容故障与无脚本相关 E2E 8/8，三种浏览器语言的更强水合断言补验 3/3；另保存桌面与窄屏正式截图。原压缩脚本严格小于 280KiB 门槛保持且通过。代表旧用例 5 项与三语标题红测均已留证；迁移装置的目录返回参数、封面可观察内容和隐藏流结果选择问题有独立证据与校准记录。标准独立 build、完整 test、覆盖率、smoke 和最终性能复验由协调者在本轮冻结版本统一执行；本轮没有用测试装置构建替代这些检查。详见 `/tmp/oneaster-ui-07e.md`。
