# new-cms 客户端验证口径

客户端实施验证记录；跨仓真实服务旅程由根任务分别记录。本次采用用户确认的单轨新合同，无旧内容迁移。

## 合同变化与旧断言调整依据

| 原断言 | 新目标与保留的行为 |
| --- | --- |
| 每次先获取全局 snapshot，子请求携带同一 ID | 页面聚合在一事务内读取，metadata/body共用请求内reader；完整索引和sitemap使用start/item/end序号、数量与SHA256核验。拒绝截断、混入和部分成功，不保留旧快照接口。 |
| 客户端解析HMAC v2 claims，预览已发布父模型下的资料 | CMS验证持久opaque grant，客户端完整预览固定revision；入口先验证再设cookie，退出POST校验Origin、撤销并清cookie，私有媒体与代码通过同源BFF。失败不得回退为公共草稿代码。 |
| 数字CMS ID收藏 | UUID收藏及新storage key；搜索、去重、最多100项、跨标签页同步、分页与返回目录上下文保留，不迁移数字收藏。 |
| 公共Lexical节点 | 唯一输入是CMS native节点：text、paragraph、heading、list、listItem、link、media、relationship；heading渲染h2、list渲染ul。未知节点拒绝，引用只读取公开安全投影；不扩大本批native注册追逐旧数据格式。显式文档代码块、codeTabs、步骤、提示框、参数表、折叠和锚点保持。 |
| 完整指南一次全部生成DOM | 完整NDJSON索引核验后，搜索和每页20项窗口提供全部可访问结果；不截断输入索引、不把第一页当完整总数。 |
| 根 sitemap 无条件列出 16 个编号分片 | 根索引按已验证的全量导出列出有内容的分类文件。需要分桶时先验证第 0 桶，每个编号文件再独立验证完整导出及桶号。CMS 故障时，根索引和无法读取的内容分片返回 503。 |
| 品牌名固定OneAster | 品牌名读取CMS发布的合法非空字符串，首页现有视觉与品牌组件保留。 |
| oneaster-ui.v4消息 | 软件当前仅请求oneaster-ui.v5。冻结v4文件仅保留为历史合同对照，初始化使用v5完整译文。 |
| 以技术任务决定实际执行 | 试用按 Model ID、模型类型和 Core 已开放的操作判断。请求示例允许留空。 |

首页原有组件、布局、动画、响应式和交互继续复用；新源仅映射数据。公开内容未配置、故障、空集合与404保持区分，同语言软件界面容灾不能补造业务内容。

## 已执行局部检查

局部红绿验证使用Vitest；锁文件未变，全部最终命令使用隔离的Bun1.4.3。

- 公开transport首次切换：新路径被旧白名单拒绝且旧路径仍能请求，36项中22项失败；新实现后36项通过。
- 原生富文本入口：新native正文被旧Lexical parser拒绝；新实现后5项通过。
- 聚合envelope、transport、NDJSON完整性、native富文本及当前消息：6文件117项通过。
- 新模型reader、UUID查询和媒体投影：3文件101项通过。
- 预览transport继续保留原字节、UTF8、超时、取消和敏感信息边界断言，并改为opaque grant协议；完整数字在最终验证后汇总。

- 文档Go/Java/PHP与100000字符合同：旧解析器4项失败，更新后8项通过；未知语言和100001字符仍拒绝。
- 原生数组媒体路径：稳定行UUID、body前缀及showcase绑定回归4项先失败，修复后28项通过；数字path不作为兼容输入。
- 私有DTO译文：CMS明确预览translations=[]，原公共自译文校验导致1项失败，明确preview上下文后24项通过；公开仍要求自译文，私有非空译文仍拒绝。
- ISO时间和开发商UUID：5个无效边界先失败，修复后32项通过。
- 私有媒体SVG安全边界：2项先失败，修复后18项通过；媒体URL仍仅来自安全binding。

## 较早候选的四门

2026-10-27合入音乐、ASR、H3与Seedance2.5执行增量后执行：

| 命令 | 实测结果 |
| --- | --- |
| bun run lint | exit 0；架构、类型感知oxlint及oxfmt均零错误、零警告 |
| bun run typecheck | exit 0；Next类型生成及TypeScript通过 |
| bun run build | exit 0；Next生产构建通过，无sitemap路由冲突 |
| bun run test | exit 0；Vitest 266文件、3590项通过；开发与生产浏览器冒烟各7项，共14项通过 |

全仓覆盖率statements 91.26%、branches 89.86%、functions 90.63%、lines 93.58%。vitest.config.ts各范围门禁全部通过，模型路径从payload迁为cms，数值阈值未降低。

## 跨进程验证范围

较早候选的生产模式受影响E2E共63项通过：52项正常旅程、11项发布故障旅程，结束后隔离生产构建成功。单仓隔离上游验证目录、收藏、过滤、文档、原生富文本、安全媒体、首页视觉、代码选择、opaque预览、故障恢复与真实Next SSR。执行层上游装置检查music歌词/纯音乐、ASR上传恢复及不重复付费请求、H3大写规格、Seedance2.5独立目录。新增五项执行旅程另在独立开发模式与生产模式各5项通过；生产五项同时包含于最终63项中，不重复计数。

真实CMS原生发布、Core/供应商真实调用以及HA验收由根任务统一执行；本文件的隔离上游通过不代表那些检查已经通过。独立只读审查报告了原生发布完整性和节点预算接缝，根CMS实施负责处理与真实HTTP垂直验证。

## 2026-10-27 最后候选检查

包含全部独立审查修复、文档正文原始UTF8预算、真实服务断言及精确MiniMax视频对象域名后，在Bun1.4.3执行完整四门：lint、typecheck、build、test全部exit0。Vitest 278文件、3669项通过，statements91.28%、branches89.97%、functions90.63%、lines93.59%；配置中所有范围门禁通过，阈值未降低。开发与生产冒烟各7项，共14项通过。生产构建在真实服务配置下再次成功。

同一最后候选连接真实新CMS双Node、独立PostgreSQL、共享S3协议装置、实际Core0.24候选、真实extensions与业务网关，执行18项真实服务浏览器旅程全部通过（English桌面/手机，包括opaque预览退出撤销与双节点一致性）。这些旅程拦截生成POST，付费生成由下面独立五次UI意图验证，不混淆证据。报告目录live-2026-10-26T23-08-01.515Z。

五类模型各仅提交一次真实客户端生成意图：文本返回OK并结算210微点；图片实际1024像素PNG并结算10微点；ASR上传4.097438秒PCM WAV得到对应英文转写，按5秒结算50微点；视频原任务恢复后成功、结算40微点，Chromium实际播放currentTime0.825696、readyState4、864×480、容器duration4.458333秒。音乐被供应商HTTP410/base_resp2153明确拒绝，释放10微点预留且扣费0，不能记作音乐生成成功。

逐请求账本实际核对5条请求，每条恰一reserve和一settle/release；四项合计310微点，钱包9999690微点、钱包预留0、Key已花费310微点、Key预留0，等于请求charge合计。未手工改账或重交视频。视频只扩展供应商实际返回的精确OSS对象域名及MP4路径，其他bucket、相似域、私网、非HTTPS、凭据、显式端口、fragment仍拒绝。

音乐受当前账户与供应商服务限制；官方[音乐接口说明](https://platform.minimax.cn/docs/api-reference/music-generation)记录自2026-08-20起的新用户使用限制。没有购买套餐、替换凭据或以假产物补成功。以上本地跨进程和短时验证不证明生产SLA、远程云存储或地域灾备；未部署。

最后另主动停止CMS primary：稳定TLS入口的5模型目录/完整索引、绑定PNG GET/HEAD/Range及摘要、client生产SSR目录/文本详情/文档均正确；确认primary不可连接、peer ready200。primary重启后重复全部读取通过，代理记录23次安全读fallback。故障期间未补交生成意图或重放管理写入。

GitHub PR13的Actions run40418458494在进入任何step前失败，平台annotation明确为账户最近付款失败或消费额度不足；没有远端测试日志，不记为CI通过。未修改或跳过工作流来掩盖该外部阻塞，也未操作账户账单。上述完整四门数字来自本地实测。

## 2026-12-08 Client #26 与 CMS #6 审查

Client 从 `bf70acd3` 审至 `f5136087`。CMS 从 `fe9b0d7` 审至 `dcb484f`，同时核对目标分支 `7fc6b9e3`。读取路径为 CMS 发布事务 → HTTP 发布、导出及媒体 → Client 数据校验和请求缓存 → 本地化路由、目录、页面 metadata 与索引。Core 目录仍是调用资源和价格的权威来源。Site 发布决定集合根的索引许可和翻译，独立文档各自决定索引许可。

### 不变量与反例

| 不变量 | 证明、反例或可执行检查 |
| --- | --- |
| 强制再验证后，过期读必须等待来源 | 设保存时刻为 `t`，上游剩余有效期为 `max(0, max-age − Age)`，本地新鲜期取它与策略期限的较小值。强制再验证时 `staleUntil = freshUntil`。因此 `now >= freshUntil` 时两个直接返回条件均为假。头部缺失的 304 继承已有策略。原实现的反例是 `max-age=0, must-revalidate` 仍直接返回旧发布，以及 `Age: 29` 的 30 秒响应再被复用 30 秒。[缓存属性测试](../../../src/lib/cache/__test__/public-read-cache.server.test.ts) |
| 已放弃的操作无法回写或阻塞替代请求 | 同键只接入尚未取消的加载，取消信号在写缓存前检查。结束处理只有在 pending 条目仍属于自己时才能删除它。于是旧加载的迟到结果既无法覆盖值，也无法删除新加载的占位。测试主动安排取消、重试、旧请求迟到和新值再读。[缓存属性测试](../../../src/lib/cache/__test__/public-read-cache.server.test.ts) |
| Core 目录详情最多 20 个活跃读取 | 从空队列归纳。唯一增加活跃计数的分支先检查计数小于 20。每条任务从 active 转为 settled 最多减一次。缓存启用和关闭都经过同一个准入。原实现打开缓存后，40 个不同模型触发了 40 个同时进行的读取。两种模式均验证队列取消、独立的 5 秒调用期限和 10 秒共享上限。[并发测试](../../../src/modules/models/service/core/__test__/public-pricing-concurrency.test.ts) |
| 成功返回的 NDJSON 属于一个完整导出 | 读取合法 start 后，循环不变量为第 `i` 个 item 的序号等于已读项数 `i`，摘要正好包含前 `i` 个 item 的原始行及换行。对合法 item 处理一次，计数和摘要同步推进。end 的计数或摘要不相等、终帧缺失、错误帧和额外数据均拒绝。生成 0、1、3、7 项合法导出，逐一验证正常输出并拒绝其每个严格帧前缀。[NDJSON 属性测试](../../../src/lib/content/__test__/content-export.test.ts) |
| 每条发布路径属于且只属于一个编号 sitemap | SHA-256 首字节在 `[0,255]`，取模 16 唯一。CMS 过滤和 Client 验证均以该条记录本身的 CMS 规范路径为输入。旧反例是 `/about` 被挂进 `/models` 的桶。CMS 导出测试在默认、true、false 三种索引状态下验证两个语言的 About、Models、Pricing 与各自桶。[CMS 导出测试](https://github.com/juyuanzhisuan/oneaster-cms/pull/6) |
| Sitemap XML 的大小判断与实际输出一致 | 计算与输出调用同一个条目编码器。UTF-8 总量等于开闭标签与所有条目字节数之和，超过上限时无法返回完整成功文件。原实现的反例是 49,999 个有效链接的 NDJSON 低于 32 MiB，添加自链和 hreflang 后 XML 达到约 65.8 MB。编号索引验证第 0 桶可用，其他桶的容量和可用性由各自请求决定。[Sitemap 回归](../../../src/app/__test__/sitemap.test.ts) [Sitemap 协议](https://www.sitemaps.org/protocol.html#index) |
| 发布摘要与对象插入顺序无关 | 对受支持的 JSON 值结构归纳。标量由 JSON 编码唯一确定。数组按输入顺序编码其子值，对象按键排序后编码其子值。因此交换任一对象的插入顺序保留完全相同的字节和 SHA-256。三种语言各枚举 100 组嵌套标量组合，用独立构造的规范字节核对两种键顺序。哈希不主张对任意不同字节无碰撞。[CMS 摘要测试所在 PR](https://github.com/juyuanzhisuan/oneaster-cms/pull/6) |
| 旧文章绑定按存储版本解释 | `main` 的媒体读取先定位已发布或授权的 revision，再按它的 schema 映射路径和语言。按当前语言原样预筛存在 `zh` 对旧 `zh-CN` 绑定的反例。合并结果中的博客交付测试使用真实数据库验证迁移前后的翻译、绑定和发布读取。[CMS PR #5](https://github.com/juyuanzhisuan/oneaster-cms/pull/5) |

### 历史缺陷追溯

以下是当前发布交付路径上已定位的历史证据。属性测试覆盖有明确输入域的规则。依赖真实发布、浏览器或数据库生命周期的规则保留相应集成测试。

| 相关历史 | 当前可执行保护 |
| --- | --- |
| Client `e987dcc7`、`af73f251` | 全站抓取禁止、无 sitemap 声明。[SEO 浏览器回归](../../../e2e/architecture-seo.spec.ts) |
| Client `23e3e993`、`07fee3f5`、`9771cac5` | 路由语言、默认语言消息、缺失翻译时的页面和菜单行为。[语言发布测试](../../../src/i18n/__test__/content-i18n.server.test.ts) [集合 metadata 属性测试](<../../../src/app/[locale]/(site)/__test__/collection-metadata.test.ts>) |
| Client `f6c7dd03` | 传输故障在总期限内重试一次，明确 HTTP 拒绝、无效内容和 POST 不重试。[传输测试](../../../src/lib/content/__test__/content-transport.test.ts) |
| Client `ae913f4c`、`80604e74`、`68c27b55` | 公共 Core 读取合并和有界生命周期、SSR 查询清理、认证续期交错。[Core 读取测试](../../../src/modules/models/service/core/__test__/shared-catalog-read.test.ts) [续期属性测试](../../../src/modules/auth/store/__test__/auth-renewal-properties.test.ts) |
| Client `2cf29002`、`310475b4` | 官方参考价与可实际报价的权限隔离、上下文分档匹配。[官方参考价测试](../../../src/modules/models/service/core/__test__/official-reference-pricing.test.ts) [上下文定价测试](../../../src/modules/models/service/core/__test__/context-token-pricing.test.ts) |
| Client `8e568d98`、`53238539` | 首页模型读取来自当前 CMS 契约，公告只随公共页面展示。[目录运行时读取测试](../../../src/modules/models/service/cms/__test__/published-model-runtime-query.test.ts) [公告浏览器测试](../../../e2e/announcements.spec.ts) |
| CMS `cd8f597`、`46fcb96` | 可配置文章语言、历史媒体兼容、绝对媒体地址与签名有效期。`blog-delivery.test.ts`、`cdn-media.test.ts` |
| CMS `9cf9f79`、`7633655`、`21f7653`、`ea1dc1b` | 编码间 JSON 一致、独立校验器、容量有界、期限和取消隔离、发布 generation 推进。`public-content-http.test.ts`、`publication-cache-capacity.test.ts`、`publication-replicas.test.ts`、`publication-authority.test.ts` |

按可达非合并提交的标题检索，Client 有 77 个、CMS 有 49 个 `fix`、`bug` 或 `hotfix` 候选。标题计数不等于缺陷数，功能、重构和性能提交也可能含修复。本次属性验证集中在两个 PR 的发布、索引和缓存调用链。全史逐条语义核验尚未完成，以上证明限定于表中明确的状态和输入域。
