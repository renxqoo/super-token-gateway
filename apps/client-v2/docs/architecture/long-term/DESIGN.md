# OneAster 长期目标架构

状态：长期目标基线，实施中；当前交付范围见 [IMPLEMENTATION](./IMPLEMENTATION.md)。日期：2026-10-22。

CMS与客户端当前协议见 [公开内容消费契约](../../contracts/oneaster-public-v1.md)。interface、home与models使用事务聚合；完整索引和sitemap使用带摘要的NDJSON。公开来源是new-cms，账号、Key、财务、执行和计费继续由Core拥有。实现与验收见 [new-cms实施入口](../../features/new-cms/INTEGRATION.md)。

本方案面向持续开发、长期维护和需求扩展。实现阶段应以这里确定的业务所有权、消费契约和依赖规则为基础，分批交付完整能力。本文中的新目录、类型和入口属于设计建议，不代表已存在的外部 HTTP 契约；接入前必须与对应项目核对具体接口。

## 1. 已确认的产品与项目边界

- oneaster-client、new-cms CMS、业务后台分别独立维护和部署。
- new-cms 管理公开静态内容，包括首页、图片、模型列表与详情、模型接入示例、导航、Footer、SEO、语言配置和 UI 译文。
- 业务后台管理登录注册、身份权限、密钥、余额、充值订单、用量、实际调用和计费。
- oneaster-client 负责页面、交互、Next BFF、会话适配、DTO 转换、内容消费和缓存。
- 前端保留 Next.js App Router、React、TypeScript、Tailwind、Base UI、next-intl、Zustand 与现有 Bun 工具链。

Inter 可变字体按 Unicode 范围拆为常用拉丁与扩展子集，保留原字体的字符覆盖、字重、光学尺寸、默认排版特性及等宽数字。页面按需加载子集；原始字体和许可证保留用于追溯与再生成。首页数据保持请求内读取和 no-store；依赖 CMS 模型的 Core 别名查询在 CMS 就绪后立即开始，与其他公开数据并行，避免额外的串行等待。

正式首页由 `src/modules/home` 提供 Hero、Catalog、API、Control、FAQ 与 Closing，首屏正文不等待完整价格目录。Hero 媒体、模型目录报价和 API 示例分别通过服务端组件与 Suspense 渐进输出；等待时显示已发布正文与中性加载反馈，不制造模型或费率。首页正文和 CMS 推荐模型独立，正文缺失或故障不隐藏可用模型内容。

首页目录等待完整读取时，初始 HTML 使用 home 聚合中独立发布的 featuredModels 展示真实模型身份、媒体与目的地，报价保持加载状态。完整目录、逐模型报价和其他区块仍独立渐进输出，不阻塞 Hero。

完整费率使用 `/{locale}/pricing?pricing=full#model-rates`。该模式在服务端等待同一目录读取后直接输出，不设置局部 Suspense；普通 Pricing 继续渐进加载，并向无脚本访问者提供原生完整入口。旧首页 `pricing=full` 查询携带同一参数桥接到同语言 Pricing，付款 `order_id` 返回规则优先，canonical 始终去除查询。Pricing 与首页、Models 同属 `(site)` 共享外壳。语言根布局在服务端选择统一 marketplace 主题，认证与控制台保留各自任务布局并继承基础组件状态。

公开布局的 Footer 模型目录也独立渐进输出；读取期间保留原生模型目录入口，不阻塞 Header 与页面主体。目录数据仍由原有 CMS 读取和分组规则提供。

子集由 Fonttools 4.60.2 与 Brotli 1.2.1 生成，保留默认布局特性并加入 `tnum`。两份子集及其 CSS 范围共享原字体的组合附加符，保证组合字符能够在同一字体内排版；浏览器回归通过原始字体对照字宽并检查首访字体下载预算。

Header 的品牌标识优先加载，并通过 ReactDOM 资源提示预加载常用字体子集，避免等待 CSS 字体发现后才开始下载。
- 项目处于开发初期，现在确定长期边界；不以临时演示结构代替目标架构。
- 保留首页视觉、响应式、动画和交互。架构迁移不授权重新设计首页。

本仓库不放 new-cms 或业务后台的实现，也不建立 `integrations/cms`、`integrations/business`。模块内的 `service` 仅包含本应用消费这些系统的代码。

## 2. 现在确定的架构决策

| 决策       | 长期规则                                                  |
| ---------- | --------------------------------------------------------- |
| 应用边界   | 一个 Next 应用，公开站点、认证和控制台采用独立嵌套布局    |
| 模型所有权 | `models` 拥有发布展示；`studio` 拥有真实执行与会话     |
| 控制台边界 | account、keys、analytics、billing 分别拥有对应业务能力    |
| 认证边界   | auth 唯一拥有认证凭据、会话及恢复流程                     |
| 数据访问   | 模块拥有查询、命令、协议映射和领域缓存策略                |
| 客户端状态 | 交互状态与服务端资源数据分别管理，明确唯一事实来源        |
| 国际化     | new-cms 管配置与译文；代码管消息契约、路由和渲染能力      |
| SEO        | 独立语言 URL，正文、metadata 和翻译关系使用一致的发布事实 |
| 内容交付   | 前端消费校验后的已发布资源，草稿读取独立                  |
| 公共接口   | 客户端安全入口和服务端入口分离，跨模块只经显式公共入口    |

文件围绕内聚职责组织。已确定的业务边界现在落实；一个查询无需机械经过 repository、gateway、use-case、controller 等多层转发。

## 3. 目标目录

```text
src/
├── app/
│   ├── [locale]/
│   │   ├── layout.tsx
│   │   ├── (site)/
│   │   │   ├── layout.tsx
│   │   │   ├── page.tsx
│   │   │   ├── pricing/page.tsx
│   │   │   └── models/
│   │   │   │   ├── page.tsx
│   │   │   │   └── [modelId]/page.tsx
│   │   ├── (auth)/
│   │   │   ├── layout.tsx
│   │   │   ├── login/page.tsx
│   │   │   └── register/page.tsx
│   │   └── console/
│   │       ├── layout.tsx
│   │       ├── page.tsx
│   │       ├── keys/
│   │       ├── usage/
│   │       ├── billing/
│   │       └── recharges/
│   ├── _actions/
│   ├── api/
│   ├── sitemap.xml/
│   ├── sitemap/[id]/
│   ├── robots.ts
│   ├── globals.css
│   └── theme.css
├── modules/
│   ├── auth/
│   │   ├── service/
│   │   ├── store/
│   │   ├── auth-contract.ts
│   │   ├── index.ts
│   │   └── server.ts
│   ├── site/
│   ├── home/
│   ├── models/
│   │   ├── published-model-contract.ts
│   │   ├── published/
│   │   ├── service/
│   │   ├── catalog/
│   │   ├── detail/
│   │   ├── index.ts
│   │   └── server.ts
│   ├── docs/messages/            冻结消息契约资源
│   ├── console/
│   │   ├── account/
│   │   ├── keys/
│   │   ├── analytics/
│   │   ├── billing/
│   │   ├── index.ts
│   │   └── routes.ts
│   ├── studio/
│   └── media-studio/
├── components/
│   ├── ui/
│   ├── layout/
│   ├── content/
│   └── data-table/
├── i18n/
│   ├── service/
│   ├── language-contract.ts
│   ├── message-contract.ts
│   ├── request.ts
│   ├── server.ts
│   └── locale-provider.tsx
├── lib/
│   ├── navigation.ts
│   ├── config/
│   ├── content/
│   ├── seo/
│   └── i18n/
└── proxy.ts
```

目录表示职责归属，不要求建立没有实现的空文件。业务单测继续就近放在 `__test__`，跨测试共享的替身放在所属模块明确的 `testing` 公共目录。

`app/[locale]/layout.tsx` 是共同本地化根布局，输出 `html lang`、`dir` 和全局环境。site、auth、console 使用嵌套布局，不分别建立多个根布局。根路径与旧 URL 由明确入口规则处理。

## 4. 模块职责与数据所有权

| 模块              | 拥有的能力                                             | 数据来源                                   |
| ----------------- | ------------------------------------------------------ | ------------------------------------------ |
| site              | 品牌、导航、Footer、站点默认 SEO                       | new-cms                                    |
| home              | 首页区块、推荐编排、FAQ 与动画            | new-cms 内容与 Core 公开报价                     |
| models            | 模型身份、公开模型契约、列表、详情与实时报价 | new-cms 内容与 Core 公开报价 |
| studio            | 文本执行、运行状态、私有会话与本地持久化               | Core                                       |
| media-studio      | 图片与视频任务历史及受权内容读取                       | Core                                       |
| auth              | 登录注册、凭据、会话、安全身份和恢复                   | 业务后台                                   |
| console/account   | 账户资料、偏好及账户上下文                             | 业务后台                                   |
| console/keys      | 密钥列表、创建、撤销与预算操作                         | 业务后台                                   |
| console/analytics | 用量统计、趋势、明细、分页与导出                       | 业务后台                                   |
| console/billing   | 余额、充值订单、付款状态和交易记录                     | 业务后台                                   |

余额与财务规则归 billing；account 或控制台概览可以使用只读投影，不能成为第二份余额权威。控制台首页负责组合账户、计费和用量结果，不扩大成新的全能领域。

公开展示价格与实际计费分开建模。若 new-cms 展示后台价格投影，应明确同步和版本规则。金额与计量契约必须确定币种、计价单位、精度和舍入方式；不把充值的整数分规则直接用于所有 Token 微额计费。

模型领域分别表达稳定身份、公开 URL 标识和实际调用标识。概要、详情、价格说明与运行参数约束采用适合调用者的窄契约，不形成一个包含所有内容、凭据与交互状态的大对象。上下文大小等事实使用数值，展示时再格式化。

首页通过 models 的公共能力获取模型信息。列表、详情、首页推荐不分别维护模型映射、价格表或模型 ID 到译文键的闭集。

模型正文与接入示例按 new-cms 发布内容展示，客户端不生成示例、替换模型或执行 CMS 中的代码文本。通用受控富文本归 `components/content`；模型接入示例的展示、语言选择和复制由 models 负责。公开使用文档位于 `docs.oneaster.ai`，站内文档入口按语言跳转。

产品运行时不包含本地 mock/demo 数据服务。测试装置和冻结消息资源仅支持验证与类型契约；配置缺失、上游失败、空结果或缺少翻译均不回退虚构身份、余额、订单、正文或模型响应。

## 5. 代码层与公共入口

- `app`：路由参数、metadata、布局、loading/error、Actions、Route Handlers 与页面装配。
- `service`：上游请求、响应校验、DTO 映射、授权、服务端业务编排和领域缓存策略。
- `domain`：独立业务计算、解析、筛选和状态转换，不依赖 React、Next 或 HTTP。
- `store`：确有共享需求的客户端交互和流程状态，按页面或 Provider 实例创建。
- 模块组件：业务展示、交互和领域组件组合。
- `components/ui`：通用基础原语；`components/layout`：通用布局；`components/content`：受控内容展示。
- `lib/content`：公开内容固定源站、超时、取消、响应预算和错误分类，保留 Next 框架控制流；认证传输仍归 auth 服务。

跨模块公开 `index.ts` 和 `server.ts`，必要的功能子域也有自己的入口。父 console 入口仅暴露 shell，不重新汇总全部子域。公开契约由所属模块维护，经显式入口导出。

`index.ts` 仅暴露客户端安全能力；`server.ts` 和服务端运行时声明 `server-only`。协议 DTO、解析器、Cookie 和凭据保持私有。模块内部直接引用所属实现，不经自己的公共入口绕回 UI。

## 6. 依赖规则

```text
app → 模块公共入口
模块组件 → 本模块契约、domain、components、lib
模块 service → domain、契约、lib/content、lib/config
控制台 service → auth/server
home → models 公共入口
i18n 装配 → 功能公开消息契约
```

禁止模块依赖 app、基础组件和通用工具依赖业务模块、HTTP 工具依赖 auth、auth 依赖 console，以及跨子域深路径导入。i18n 装配层可以读取功能消息契约，模块不反向调用其消息加载实现；共用 Hook 和 Context 继续经 `lib/i18n` 使用。

模块之间用显式查询、命令结果和刷新范围协作，不建立全局业务事件总线，不让一个 store 修改另一个 store 的私有状态。

## 7. 认证与业务访问

保留当前 auth 的客户端入口、service、store 和服务端入口。auth 唯一拥有会话凭据、Cookie 格式、验证和恢复规则；UI 只接收安全身份和状态。

auth/server 为业务服务提供请求级身份和受限后台访问能力。业务模块拥有自己的端点与 DTO，不解密 Cookie、不取得 refresh token。受限能力固定可信后台 Origin，不接受用户提供的任意 URL、方法或鉴权头。

RSC 查询只读 Cookie。需要恢复时返回明确状态，由受控认证入口完成；Cookie 变更收口在 auth 的 Next 适配层。当前继续复用浏览器锁与认证 Actions。未来确需 Route Handler 认证入口时，复用同一认证核心与约束。

每个受保护查询和命令在数据访问点执行认证；业务后台执行最终资源授权。layout 的认证只负责页面体验。

写操作确认当前身份与发起页面的预期身份一致。账号切换立即清理旧身份的交互状态；新服务端数据的归属与当前身份一致后才展示。后续引入组织或工作区时，在这一上下文集中扩展，不在每个页面散落作用域判断。

刷新竞争继续遵循已核对上游协议。不新增跨请求用户状态单例、无界用户 Map 或进程内全局刷新 Promise。业务命令不因超时或恢复盲目重放；幂等、结果未知后的查询和重试由真实接口契约定义。

## 8. 服务端资源与客户端状态

| 状态                         | 唯一事实来源                 |
| ---------------------------- | ---------------------------- |
| 登录身份和恢复状态           | auth 与业务后台              |
| 密钥、余额、订单、用量       | 业务后台返回的资源结果       |
| 公开内容和翻译               | new-cms 的已发布资源         |
| 可分享筛选和分页             | URL                          |
| 跨组件交互、草稿、弹窗、选择 | 页面或 Provider 内的 Zustand |
| 单个输入和局部显隐           | React 局部状态               |

RSC props 已提供的资源不再复制进一个长期全局 store。操作成功后刷新对应资源，保证新 props 直接反映到界面；不使用认证 revision 充当资源更新版本，也不通过 Effect 维持可以直接从 props 推导的副本。

密钥列表只持有遮罩信息，完整 secret 限于创建结果的短暂展示。用量采用服务端聚合和分页；导出明确覆盖范围。取消页面提交不代表已发送的写操作一定未执行，结果未知时按契约查询。

## 9. 多语言契约与路由

new-cms 管理语言配置、内容翻译与所有 UI 译文。next-intl 继续承担翻译、ICU 与格式化。代码维护消息键、参数和允许的富文本标签契约；消息契约按功能归属，i18n 负责装配与校验。

目标采用所有语言带前缀的独立 URL。显式 URL 语言优先于 Cookie、浏览器语言和地区；Cookie 仅记录偏好。语言切换通过同一内容的翻译关系查找目标 URL。

语言切换校验与页面装配共同使用 `getInterfaceLanguages`：CMS 语言配置不可用时，内置界面语言仍可在首页、模型目录、认证和控制台等入口间切换；CMS 正常时遵守其启用语言配置。模型详情仍核对目标语言内容，真实缺失进入对应目录，内容故障保留当前页面并反馈错误。

语言注册表在运行时校验，不能继续由固定本地对象的 keyof 或固定动态 import 列表决定全部可用语言。校验至少包括语言标识、稳定 URL 段、方向、默认语言、回退关系和消息契约兼容性。RTL 使用方向属性，不枚举 ar 等特定代码。

语言启用需要必要消息和基础页面准备完成。当前 oneaster-ui.v1 必需消息不跨语言补全，缺失主体翻译不能伪装成该语言已发布页面。语言停用、别名与旧 URL 必须有明确迁移规则。

new-cms 原生 localization.locales 与独立的可编辑语言注册表具有不同部署边界。若要求任意新增语言无需部署 CMS，需由 CMS 项目提供相应持久化注册和翻译模型；不能仅依据前端动态能力承诺整条链路免部署。

## 10. 内容与语言发布

前端消费经过验证的已发布读模型，由 new-cms 项目通过约定接口或版本化发布产物提供。上游数据库和内部存储属于 new-cms 私有实现，oneaster-client 不直接连接，不绕过接口读取；不强制引入第四个独立项目或独立消息平台。

语言配置与兼容 UI 消息作为一致的发布单元，具有契约版本和资源修订。启用语言前验证消息键、ICU 和方向。普通内容按稳定内容 ID、locale 和修订独立发布，正文与 metadata 共用同一内容修订。无需对全站所有文档强制原子发布。

发布流程由 new-cms 项目实现：读取确定修订、校验、准备可读取资源、确认完整性、切换已发布指针、可靠通知消费方。失败保留上一有效版本，发布状态区分待同步、生效与失败。

webhook 是变更通知，已提交发布资源才是事实。通知应可验证、可重试、可幂等处理；过期事件不能回退当前版本。缓存有效期或周期核对提供漏通知补偿。具体签名、事件结构和传播时限由跨项目接口设计明确。

当前未配置内容 Origin 时业务内容不可用；固定界面、导航和表单仍可展示，内置语言使用同语言所属模块文案，不提供本地业务 snapshot。ONEASTER_CONTENT_ORIGIN 在构建时固定，更换来源需重建，同一 Origin 上的兼容消息、语言、模型、首页和站点在运行时读取。内容读取先固定上游 snapshot 的发布身份，再验证后续响应属于同一发布；这不是本地内容或旧数据回退。当前没有 webhook 失效实现，也不建立人工维护的第二套内容来源。

当前公开接口和客户端读取均为 no-store，冷启动、新路径和源站断连没有陈旧内容回退，严格 reader 对不兼容资源返回错误，页面装配保留固定界面并在受影响的数据区域显示空态，不伪造删除、业务成功或演示数据。后续陈旧预算、缓存和发布通知需另行确定跨项目协议。滚动发布期间保留仍在使用的契约兼容版本。

## 11. 渲染与缓存

公开正文、模型链接和导航采用服务端渲染。收藏、复制、轮播、图表与试用等交互进入客户端叶子。Client Provider 接收 Server children 的组合可以保留，实际边界按模块导入图判断。

公共页面以匿名壳承载正文，账号入口在共享根 Provider 内通过客户端恢复身份，保持跨路由认证生命周期；公开布局不读取认证 Cookie 或等待认证上游。认证页面服务端读取站点登录注册配置，console 在资源入口读取身份。在当前缓存模型下，不能通过读取 Cookie 的动态 RSC 叶子加 Suspense 就声称保持整页静态缓存。确需公开页面服务端个性化时，应单独声明该路由采用动态 SSR，并验证缓存边界。

模型正文读取不依赖返回目录的 query；详情采用发布知识契约，返回目录链接只携带受控的站内目录查询。当前所有 app/[locale] 路由均动态 SSR，包含首页、目录、认证和控制台，不导出语言或模型静态参数枚举。CMS 内容来源与静态资源性质不等同于 Next 静态渲染；后续预渲染必须另行验证发布读取与缓存边界。

缓存模型首先沿用当前未启用 Cache Components 的配置，明确 fetch 缓存、有效期和失效标签。若后续切换缓存模型，作为独立架构变更验证，不在功能接入中隐式切换。

当前内容读取没有跨请求发布缓存、ETag 或 webhook 失效实现；React 请求内 cache 只共享单次请求的发布读取。下表是后续缓存协议需满足的目标约束，不代表已实现：

| 资源           | 策略                           |
| -------------- | ------------------------------ |
| 已发布内容     | 按资源身份、locale、修订缓存   |
| 语言配置和消息 | 按兼容契约、语言、发布修订缓存 |
| 当前发布指针   | 明确刷新周期与故障回退         |
| 不变版本资源   | 可使用较长缓存                 |
| 私人资源和会话 | no-store                       |
| 草稿预览       | 独立授权与上下文，绕过公开缓存 |

模块定义资源关系与失效范围。模型变化可影响列表、详情、首页推荐；翻译变化可影响语言关联与 sitemap；站点公共内容变更按其实际消费者失效。

多实例部署必须协调服务器缓存与标签；CDN 另外处理 HTML/RSC 变体、TTL 和失效。继续遵守同一构建、Server Actions 密钥和滚动发布约束。不承诺所有实例、边缘节点和已打开页面瞬时切换。

## 12. SEO 与 URL 生命周期

- 当前语言页面通常自 canonical；只将实际存在、可索引的翻译加入互相对应的 hreflang。
- CMS 管理部分语言和 slug 时，关闭或修正 next-intl 自动 alternateLinks，避免响应头与页面关联冲突。
- URL 使用统一可信站点 Origin 和路由规则生成，metadata、内链与 sitemap 共用规则。公开 Origin 固定于构建配置，启动时拒绝显式不一致的环境；未配置的构建不发布可索引 URL。
- sitemap 只含可索引、已发布、正常可访问的规范 URL；lastmod 使用真实重要内容更新时间。
- 模型目录区分有独立价值的分类页、临时筛选和正常分页。分页有独立 URL、自 canonical 和真实链接；控制无穷筛选组合的抓取空间。
- 公开文档的语言、版本与索引由独立文档站负责，本站 sitemap 不包含文档站地址。
- slug 迁移、语言别名和下架使用明确一对一规则；不把未知路径全部重定向首页。
- auth、console、草稿与预览不索引；noindex 和 robots 抓取规则不互相抵消，权限由认证保障。
- 真实缺失返回正确状态；源站错误不伪装成 404。对 streaming 后 notFound 的状态和全局未知路由单独验收。
- 标题层级、面包屑、图片 alt、可抓取链接和适合内容的结构化数据由受控渲染保证。

SEO 契约保留模型能力、限制、价格计量说明、接入示例、来源和更新时间等内容能力。语言数量、目录层级和 metadata 完整度不代替内容价值。

## 13. 安全、故障和观测

公共内容与草稿采用不同访问权限。预览入口验证权限或短期签名，限制站内目标，避免公开缓存和 CDN 存储草稿。CMS 只能提供受支持内容结构，不能配置任意脚本、上游地址或鉴权头。

认证和业务请求保持可信 Origin、输入验证、超时、响应预算和敏感信息屏蔽。错误区分认证、授权、业务拒绝、限流、超时、网络、非法响应、配置与真实缺失；公开结果不暴露凭据和内部异常。

记录请求关联、内容修订、发布任务、发布延迟、缓存命中、回退与失效失败。认证 token、密码、验证码、Cookie、预览凭据和一次性完整密钥不进入日志。

## 14. 扩展规则

| 新需求           | 进入位置                         | 必须同步明确                             |
| ---------------- | -------------------------------- | ---------------------------------------- |
| 新模型或模型能力 | models 与 new-cms 内容契约       | 身份、展示、调用约束、未知能力处理       |
| 新公开页面       | 所属内容模块或有独立职责的新模块 | 内容 schema、渲染、SEO、发布和缓存关系   |
| 新语言           | new-cms 语言发布与 i18n          | 消息契约、RTL、翻译覆盖、URL、索引和退役 |
| 新控制台能力     | 对应 console 子域                | 权限、输入结果、错误、状态归属和刷新范围 |
| 新支付方式       | billing                          | 后台能力、幂等、未知结果查询和订单确认   |
| 新认证入口       | auth 与 app 协议适配             | 会话一致性、凭据安全、取消和恢复         |
| 新部署副本或地区 | 缓存与部署实现                   | 标签传播、CDN 变体、发布延迟和故障行为   |

未来拆应用的接缝保留在公开站点与认证控制台的模块、导航和数据契约上。出现独立发布权限、运行区域、安全或故障隔离要求时，可沿边界拆分；一个 Next 应用本身可以作为长期部署结构。

## 15. 实施与验收

按架构里程碑交付，每个里程碑都遵守完整目标边界：

1. 固定业务所有权与公共入口，建立跨项目内容、语言、发布、错误与身份访问契约，并确定架构检查矩阵。
2. 落实目标目录、模型域、console 子域和公共基础能力，迁移引用、测试及覆盖率路径，删除迁空的旧实现，打通契约校验与消费链路。
3. 落实 locale 路由、公开渲染、统一 SEO 输出、发布缓存和预览隔离。
4. 逐项接入公开内容与真实业务能力，每项包含正常、边界、异常、取消和恢复行为。
5. 完成发布失败、CMS 断连、冷启动、账号切换、多实例缓存与回滚验证。

纯业务与 DTO 使用 Vitest；组件验证公开行为；协议测试使用本地上游替身；真实 Next 与异步页面使用 Playwright。关键认证、控制台、语言、SEO 和内容发布旅程进入 CI。

架构检查覆盖依赖方向、显式入口、服务端隔离、动态导入、运行时循环和子域私有路径。目录迁移不得使原覆盖率门禁失配或阈值下降。

代码里程碑按仓库要求通过 lint、typecheck、build、test，并选择受影响 E2E。SEO 验证实际 HTML、响应状态、canonical、hreflang、sitemap、重定向及真实发布结果；上线后结合 Search Console、真实用户体验和业务转化观察。

本文描述长期目标；具体已实施能力与验证结果以迁移文档的验收记录为准。

## 16. 参考资料

参考项目用于核对边界和取舍，不存在由目录名称保证的行业唯一最优结构。Next.js 官方允许按功能或路由组织文件；OneAster 结合公开内容和私有账户能力选择领域模块，框架层保持页面装配。见 [Next.js 项目组织](https://nextjs.org/docs/app/getting-started/project-structure)。

[Vercel Shop](https://github.com/vercel/shop) 将商业资源的权威放在上游，把路由、Server Components、缓存、metadata 和 sitemap 交给 Next；本方案采用相同的所有权原则，并按 OneAster 的认证、财务和多语言约束设计独立契约。它不提供可直接照搬的多语言 CMS 发布模型。旧 [Next.js Commerce](https://github.com/vercel/commerce) 已归档，仅作为历史实现参考。

语言 URL 与根布局依据 [Next.js 国际化指南](https://nextjs.org/docs/app/guides/internationalization)；资源入口认证和最小 DTO 依据 [Next.js 认证指南](https://nextjs.org/docs/app/guides/authentication)；实际翻译互链、自包含及绝对 hreflang URL 依据 [Google 本地化版本指南](https://developers.google.com/search/docs/specialty/international/localized-versions)。

- [Next.js BFF](https://nextjs.org/docs/app/guides/backend-for-frontend)
- [Next.js Data Security](https://nextjs.org/docs/app/guides/data-security)
- [Next.js Self-Hosting](https://nextjs.org/docs/app/guides/self-hosting)
- [next-intl Routing Setup](https://next-intl.dev/docs/routing/setup)
- [next-intl Routing Configuration](https://next-intl.dev/docs/routing/configuration)
- [new-cms Localization](https://payloadcms.com/docs/configuration/localization)
- [Google 多语言网站](https://developers.google.com/search/docs/specialty/international/managing-multi-regional-sites)
- [Google 分页指南](https://developers.google.com/search/docs/specialty/ecommerce/pagination-and-incremental-page-loading)
- [Google 筛选导航](https://developers.google.com/crawling/docs/faceted-navigation)
