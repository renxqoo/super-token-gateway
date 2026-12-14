# OneAster

OneAster 开发者平台前端，采用 Next.js App Router、React、TypeScript、Tailwind CSS 和 shadcn Base UI 基础组件。页面由 Next.js 服务端渲染，生产使用 `next start`，认证和控制台通过同源 BFF 接入 OneAster 新网关的用户接口。

## 运行

使用 `package.json` 中固定的 Bun 1.4.5。

```sh
bun install --frozen-lockfile
bun run dev
```

默认开发地址：<http://127.0.0.1:9090>；开发端口固定 9090，配置 `ONEASTER_APP_ORIGIN` 时保留该端口。`bun run dev` 通过可信开发代理访问仅绑定回环端口的 Next 服务；局域网认证需配置 HTTPS，见 [本地认证开发](docs/features/auth-bff/LOCAL-DEVELOPMENT.md)。

使用 `.env.prod` 中的后端配置启动本地开发服务：

```sh
bun run dev:prod
```

该命令加载项目根目录的 `.env.prod`，并在进程中将 `ONEASTER_APP_ORIGIN` 固定为 `http://127.0.0.1:9090`；环境文件不变，前端仍使用开发模式。

```sh
bun run build
bun run start
```

生产预览地址：<http://127.0.0.1:9090>。需要完整 Next.js 服务进程，不能只托管静态文件。

## 页面与交互

- `/[locale]`：CMS 首页正文、媒体分类、模型目录、API 接入示例、账户能力、FAQ。
- `/[locale]/pricing`：已发布支持模型的完整费率目录、分类搜索、条件价格入口与 CMS FAQ。
- `/[locale]/models`：new-cms 已发布模型列表、URL 分页与受控筛选、收藏、模型知识详情和 新网关管理员配置的实时报价。
- `/docs` 及带语言的文档地址跳转到独立文档站 `docs.oneaster.ai`；本站不渲染 CMS 文档。
- `/[locale]/login`、`/[locale]/register`：用户名密码登录；注册页面保持现有流程和提示，提交能力由服务状态决定。
- `/[locale]/console`：共享侧栏与 header、完整区间用量统计、Token 趋势和分页请求。
- `/[locale]/console/keys`：密钥搜索、状态筛选、分页、创建、一次展示凭据与确认撤销。
- `/[locale]/console/usage`：时间/模型/状态筛选、图表、请求分页和 CSV 导出。
- `/[locale]/console/billing`：真实钱包、USD 金额选择、NOWPayments 托管付款；金额范围与可用性由 新网关渠道能力决定。
- `/[locale]/console/recharges`、`/[locale]/console/recharges/[orderId]`：本人充值订单、状态筛选与分页、原订单继续付款和付款返回确认。
- `/[locale]/console/billing/ledger`：当前网关没有等价钱包账本接口，沿用现有不可用提示。
- 已有文字与媒体模块的 BFF 使用新网关登录钱包接口；公开模型详情继续显示现有试用占位区，没有新增或挂载试用面板。当前钱包接口不支持音乐、语音转写或现有 Motion Control 输入。

控制台需要登录，使用 `/oneaster/v1` 本人资源接口。Key 的模型范围和额度均可留空，分别表示全部模型和额度无限制；填写额度不得超过钱包余额，仍受钱包余额约束。完整秘密只在创建成功时展示。密码注册由原生状态开关控制，成功后仍需登录；需要邮箱验证或安全验证的注册／登录当前使用不可用提示。NOWPayments 充值按实际净到账积分投影，部分到账继续保留待处理状态。模型接入示例保持来自 new-cms。

当前接口、部署变量、CMS 提示语同步及能力边界见 [新网关客户端对接](docs/new-gateway/client-integration.md)。

## 模块

`src/app/[locale]` 负责语言根布局、路由、metadata 和页面装配，公开站点、认证、控制台使用嵌套布局。`app/_actions` 负责 Server Action 协议适配。公开服务端不读取认证 Cookie 或等待认证上游；共享认证 Provider 在客户端恢复身份，受保护页面在服务端数据入口验证身份。

`src/modules/models` 提供 new-cms 模型契约、公开列表与详情、新网关报价以及共用的目录界面组件。`src/modules/console` 提供 shell 和共享资源 UI，account 提供身份上下文，keys 管密钥，analytics 管用量，billing 管钱包、支付订单、托管付款和账务流水。资源命令通过页面注入，服务端访问经认证公共端口执行；每个新服务端页面实例重新初始化资源并清理旧异步任务。所有产品数据来自 new-cms 或新网关；未配置、服务故障、空结果和缺失翻译均不生成本地数据。

`src/modules/auth` 聚合认证 UI、状态和 BFF；`auth/service` 集中服务端实现与类型，`auth/screen` 拥有登录注册流程并接收注入的命令。服务端入口与 `.server.ts` 声明 `server-only`。跨领域通过显式公共入口，架构检查覆盖动态导入、运行时循环、基础层反向依赖与子域私有路径。

new-cms、oneaster-gateway、oneaster-client 分别独立维护和部署，本仓只拥有消费端。公开内容按 interface、home、catalog、model detail 聚合读取；完整模型索引与 sitemap 通过校验完整性的 NDJSON 导出读取。首页组件集中在 `modules/home`；公开页面经 `(site)` 复用同一 Header、Footer 和语言根 marketplace 主题。认证与控制台保留各自任务布局，基础控件、反馈与 Portal 继承根主题。接入边界见 [new-cms实施入口](docs/features/new-cms/INTEGRATION.md)，运行协议见 [内容消费契约](docs/contracts/oneaster-public-v1.md)。

布局、排版、颜色、响应式与交互状态使用所属组件内的 Tailwind 工具类；基础组件通过 shadcn/cva 组织变体，交互组件使用 Base UI，图表使用 shadcn ChartContainer 与 Recharts。全局入口只包含主题、字体和基础 reset，必要动画样式归所属功能的 animation 目录。

网关金额使用十进制整数和 BigInt：1 USD = 100 Credits = 1000000 quota，1 Credit = 10000 内部单位。钱包展示保留两位小数，内部及预算输入保留四位。用量汇总来自真实聚合，缺失的输入／输出分类统计不填零；筛选、趋势与 CSV 使用显式 UTC 区间。

模型详情的 [Playground](docs/features/playground.md) 提供文本、图片、视频和语音四种试用，通过同源 `/api/playground` 使用 AI SDK。文本、图片和视频使用登录钱包；语音使用用户本次输入的 OneAster 推理 Key。示例来自 CMS，实际模型、参数与报价取自网关契约。生成结果仅保留在当前工作区，未确认的付费请求不会自动重发。

共享业务状态使用 Zustand 工厂，按 Provider 或页面实例创建，避免请求间共享用户状态。表单输入保持局部状态，Effect 只同步浏览器资源和订阅，并清理监听、定时器与动画。

国际化使用 next-intl，显式语言 URL 决定正文、metadata、HTML 语言和方向。语言与当前已发布消息来自 interface 聚合，请求只带可选 locale，不选择消息版本。客户端只保留 `src/i18n/message-contract.json` 和 `message-contract/` 一套无编号规则。契约及初始化种子用于验证与测试；运行时缺少文案时显示消息键并在控制台警告，不从本地消息兜底。消息键、ICU 参数与标签规则见 [消息交接](docs/contracts/ui-message-handoff.md)。

公开页面生成 canonical、实际译文 hreflang、Open Graph 和 Twitter metadata；metadata 与正文共用请求内详情 reader。`/sitemap.xml` 列出固定16个 `/sitemap/{0..15}.xml` 分片；每片核验完整 NDJSON、路径散列归属、索引许可和真实内容时间。所有语言页面采用动态 SSR；临时目录 query、认证和控制台不索引。

`/robots.txt` 对所有遵循该规则的爬虫禁止抓取全站，且不声明 sitemap。

`/llms.txt` 是无需登录或语言前缀即可独立访问的纯文本 Markdown 索引，支持 GET 和 HEAD。内容按文档入口、模型分类、各分类模型及其他公开导航组织，包含文档站及其独立 `llms.txt`、正式 Pricing 费率目录、模型详情和摘要。站点介绍、模型清单、分类及导航文案来自 new-cms 已发布的默认语言；完整模型清单复用经过摘要核验的 NDJSON 导出，不截断为首屏或第一页。站内地址使用可信站点 Origin，文档站语言路径沿用统一映射。响应不缓存，内容来源、索引导出、站点发布或公开 Origin 不可用时返回 503；真实空索引不补造模型或分类。

`ONEASTER_SITE_ORIGIN` 是公开 SEO Origin，在构建时固定，缺省回退构建环境的 `ONEASTER_APP_ORIGIN`。构建未配置时公开页面 noindex、sitemap 为空，不生成假域名。生产启动若显式设置不同的 `ONEASTER_SITE_ORIGIN` 会被拒绝；修改域名须重新构建。认证 `ONEASTER_APP_ORIGIN` 继续用于真实请求的 Origin 校验。

用量和模型日期统一 UTC。RTL 由方向上下文控制，代码与密钥保持 LTR。语言 URL 导航的交互保留和存储限制见迁移记录。

## 公开内容部署

`ONEASTER_CONTENT_ORIGIN` 是服务端内容来源配置，不使用 `NEXT_PUBLIC_` 前缀。语言、消息、模型、首页和站点内容读取 new-cms 发布读模型。语言路由只校验发布语言配置；界面聚合未配置、读取失败或结构无效时，页面不可用。消息键缺失或文案格式错误时，组件显示键名并在控制台警告，模型与其他业务数据继续加载。运行时不使用本地语言或消息回退；业务内容缺失时，在对应区域显示空状态或重试提示。恢复来源后刷新重新读取，不补造模型、账号、报价或使用数据。

内容 Origin 只允许 HTTPS 或 localhost、127.0.0.1、[::1] 的回环 HTTP，不含路径、查询、片段或凭据。在 `bun run build` 时固定来源；生产启动若显式提供不同 Origin 会拒绝启动。更换 CMS Origin 需重新构建。同一 Origin 上发布兼容消息、新语言或模型内容时无需重建客户端。未指定运行时变量时使用构建内固定来源。

本地出现 `Published content is unavailable` 时，先确认本次启动使用的内容来源：`bun run dev` 读取 `.env.local`，`bun run dev:prod` 通过 `.env.prod` 指定来源。检查 `ONEASTER_CONTENT_ORIGIN` 对应真实运行的配套 new-cms 交付服务，且 `/v1/public/interface` 能返回当前发布语言和消息。接口只接受可选 locale；仍要求消息版本的 CMS 需要同步部署配套改动。连接被拒绝表示目标端口没有可连接的服务；缺少单条文案不会阻断页面，仍应在 CMS 补齐。开发环境修改来源后重启对应开发命令，生产环境修改来源后重新构建。

全站 OneAster 品牌标识使用 `public/oneaster-logo.svg`，独立图标使用 `public/favicon.svg`，深色背景以反白显示。品牌图片由客户端统一提供，CMS 的品牌描述和导航文案继续用于对应内容。`src/app/favicon.ico` 通过 Next.js 文件元数据入口直接提供 `/favicon.ico`；SVG 图标保留 `/favicon.svg` 地址，SVG 和 ICO 图标访问均不依赖内容服务。

已消费的匿名 GET 端点如下，完整查询与 DTO 见 [消费契约](docs/contracts/oneaster-public-v1.md)。

| 路径                                    | 用途                                               |
| --------------------------------------- | -------------------------------------------------- |
| `/v1/public/interface`                  | 启用语言、v11消息、站点与初始化状态                |
| `/v1/public/home`                       | 首页编排与按目录排序的已发布推荐模型               |
| `/v1/public/models`                     | 模型分页、筛选和同事务facets                       |
| `/v1/public/models/{slug}`              | 模型、参数资料、保存样例、相关模型及SEO            |
| `/v1/public/models/{slug}/integrations` | 所选binding/场景/recipe的七语言HTTP代码与agent说明 |
| `/v1/public/index`                      | model-guides完整模型NDJSON索引                     |
| `/v1/public/sitemap`                    | 指定分片的完整NDJSON路径                           |
| `/v1/public/media/{bindingId}`          | 公开安全媒体绑定                                   |

JSON读取使用可信固定Origin、no-store、5秒总预算和2MiB上限。完整导出使用20秒、32MiB总量、256KiB帧、100000项和128MiB解析预算，并校验序号、数量、SHA256与终帧。ETag由上游提供，客户端不维护跨请求正文缓存；没有可用正文的304会失败。每个聚合自行保持事务一致性，独立请求可观察新发布。原生数组/区块媒体路径使用稳定行UUID，关系数组保留索引；URL只来自安全binding，不从上传ID猜测。

预览入口为 `/api/content-preview?slug&locale&grant`，不透明grant只写入短期HttpOnly cookie。私有模型、示例和媒体由同源BFF读取固定grant修订；退出POST校验Origin、请求CMS撤销并清cookie。撤销未确认时返回503并保留准确提示。私有结果均no-store/noindex/no-referrer。
CMS 项目独立运行。`.env.example` 的内容联调地址为 `http://127.0.0.1:9091`，实际地址通过服务端配置提供。独立 HTTP 测试装置中的虚构资料只用于验证，不属于产品运行时数据源。模型厂商 Logo 通过 CMS 的厂商关联统一配置，模型自身 Logo 独立保存；列表、详情和首页只使用接口投影的图片资源。CMS 不管理会话、凭据、余额或订单；业务后台资源接口继续独立接入。

## 验证

```sh
bunx --bun playwright install chromium
bun run lint
bun run typecheck
bun run build
bun run test
```

`lint` 和 `typecheck` 先运行 Next 类型生成。`lint` 执行架构边界、文件行数、无注释检查，以及类型感知 oxlint 和 oxfmt。`test` 执行 Vitest 覆盖率和开发/生产双形态真实进程冒烟；先关闭 `dev` 预览以释放 Next.js 开发目录锁，再运行 `build`；测试装置分配独立端口并检查退出与释放，不复用已有预览进程。

Vitest 是唯一单元测试运行器，初始化入口 `vitest.setup.ts`；Testing Library 负责 React 交互，`jest-dom/vitest` 提供 Vitest DOM 断言，happy-dom 是唯一 DOM 环境。new-cms/新网关模型读模型、查询以及 Studio 领域、会话与生命周期业务覆盖率门禁为行/函数 90%、分支 85%；路由薄壳与测试辅助模块不参与业务覆盖率统计。

```sh
bun run test:unit
bun run test:smoke
bun run test:e2e -- e2e/models.spec.ts
bun run test:e2e -- e2e/home.spec.ts e2e/ssr.spec.ts
bun run test:e2e -- e2e/console.spec.ts e2e/auth.spec.ts
bun run test:e2e -- e2e/architecture-seo.spec.ts e2e/language-refresh.spec.ts
```

Playwright 使用独立浏览器上下文，按修改页面选择旅程，验证真实 Next 服务、SSR、导航、收藏、弹窗及移动布局。浏览器测试使用本地 HTTP/HTTPS 上游装置提供受控发布内容和新网关响应；这些装置仅用于测试。

查询性能采样通过 `bun run test:e2e e2e/query-performance.spec.ts` 单独运行。它为首页、模型广场和钱包各采集 20 份样本，供性能对照分析。默认浏览器回归执行功能旅程。

架构与迁移验收记录位于 `docs/architecture`；历史设计位于 `docs/CHANGELOG.md`。字体及品牌素材许可随 `public/assets` 保留。

## 认证部署

复制 `.env.example` 为本地环境配置，设置以下服务端变量。不要使用 `NEXT_PUBLIC_` 前缀。

| 变量                         | 含义                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| `ONEASTER_API_ORIGIN`        | 新网关 base URL，可含安全部署前缀，例如 `https://api.oneaster.ai/gateway-test`；不含 `/v1`、凭据或查询 |
| `ONEASTER_PUBLIC_API_ORIGIN` | Key 页公开 base URL，可含同样的部署前缀；页面追加 `/v1`，未配置不回退内部入口                          |
| `ONEASTER_CONTENT_ORIGIN`    | new-cms 公开内容 Origin；构建时固定，运行时显式配置必须匹配                                            |
| `ONEASTER_SITE_ORIGIN`       | 公开 SEO Origin，构建与运行一致；不包含路径、查询或凭据                                                |
| `ONEASTER_APP_ORIGIN`        | 浏览器访问的本站固定 Origin，必须与 Action 请求 Origin 完全一致                                        |
| `ONEASTER_SESSION_KEYS`      | 最多三个 `kid:base64url` 项，以逗号分隔；每个密钥解码32字节，首项用于写入                              |
| `ONEASTER_AUTH_TIMEOUT_MS`   | 单个上游请求超时1–10000毫秒，默认10000                                                                 |
| `ONEASTER_CLIENT_IP_HEADER`  | 可信入口覆盖的单IP头名称，必填；推荐`x-oneaster-client-ip`                                             |
| `ONEASTER_DEV_TLS_KEY`       | HTTPS 开发代理的本地私钥文件路径；HTTP 回环开发留空                                                    |
| `ONEASTER_DEV_TLS_CERT`      | HTTPS 开发代理的本地证书文件路径；访问设备需信任证书                                                   |

使用 `bun -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` 生成密钥，将结果与自己的密钥标识组合；不使用示例密钥。所有实例必须配置相同的 Origin 和密钥环。新增首项写密钥并保留旧项，等旧会话过期后移除旧项；移除旧项会使相应会话退出。

生产本站必须使用 HTTPS，上游允许 HTTPS 或受信本机回环 HTTP。开发允许 localhost/127.0.0.1 回环 HTTP；局域网认证需要 HTTPS。生产 Cookie 为 `__Host-oneaster-session`，使用 HttpOnly、Secure、SameSite=Lax 和 Path=/；密文包含原生 JWT、SID、刷新凭据、身份及期限，并绑定本站 Origin 和网关 base URL，仅服务器可以解密。客户端状态只含安全用户和期限。缺失配置时保留表单输入并提示不可用，不回退演示认证。

浏览器只调用本站。BFF 使用 `/api` 原生身份、`/oneaster/v1` 用户资源和 `/pg` 钱包调用，不连接管理 API 补造能力。每个写动作验证 Origin 和当前账号；没有跨请求用户单例。JWT、SID 和 `new_api_refresh` 仅在服务器加密的 HttpOnly Cookie 中保存，刷新与退出将真实 Origin、Referer、User-Agent 转发至网关。网关的来源白名单必须包含前端正式或开发 Origin。

认证入口必须经过可信代理；Next 服务端口仅允许该代理连接。代理覆盖 `ONEASTER_CLIENT_IP_HEADER`，设置单个真实 IPv4/IPv6。BFF 拒绝缺失、地址列表、端口和 IPv6 zone，不伪造请求来源。新接口不使用登录代理令牌或 Core 服务令牌。

跨标签页认证操作通过 Web Locks 互斥。到期访问凭据由可写恢复操作刷新；SSR 仅提示恢复中。临时错误保留凭据，确认撤销或身份变化时清理。Cookie 加密绑定网关地址；切换部署前缀后需要重新登录。Action 请求体上限16KiB，日志不得记录凭据。

认证设计、实施和验收记录见 `docs/features/auth-bff`。

多实例部署应复用同一份 `next build` 产物。按已安装 Next.js 自托管规范，在构建时设置一致的 `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`（base64 编码的32字节密钥，与本站 Cookie 密钥分开管理），并在滚动发布时配置稳定的部署标识和相应流量路由，避免不同构建的 Server Action/静态资源混用。认证请求始终 no-store；此 BFF 不依赖共享用户缓存。
