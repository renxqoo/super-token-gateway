# 作品瀑布流设计调查记录

调查日期：2026-11-12，Asia/Singapore。结论服务于 [showcase-design.md](showcase-design.md) 的目标设计。此次只读调查与文档编写没有修改产品代码、CMS 内容、数据库或部署，没有调用付费生成、登录管理端或联系第三方。

## 1. 调查范围与基准

| 对象            | 实际基准                                                                                                             | 边界                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Client          | `main`，`1e7df6ddf9e8979809afdee115c52d02d045cef7`                                                                   | 开始时工作区干净；后续只写本设计相关文档                            |
| 本地 CMS        | `/Users/wr/work/cms`，`492bb71fba38027011baea21f9a3ace0bcd000eb`                                                     | 只读源码和现有测试，不代表已部署此提交                              |
| 本地 Core／网关 | `/Users/wr/work/oneaster-gateway`，`e140049fb54e1a1579f0a6e5eb8c7d024414f293`                                        | 只读请求追踪、计费和恢复合同，不代表已部署此提交                    |
| 线上 CMS        | [公开模型目录](https://cms.oneaster.ai/v1/public/models?locale=en&pageSize=100&sort=order)，及其中视觉模型的公开详情 | 2026-11-12 10:55–10:56 分别读取；不是跨模型原子快照，不涉及私有凭据 |

本地开发配置指向 localhost:9091，调查时该端口未监听；生产配置的 CMS origin 为 cms.oneaster.ai。未输出其他环境变量或凭据。公开目录和全部 25 个视觉模型详情均用只读 GET 成功取得，合同为 oneaster-public.v1。

基础网络沙箱最初不能解析域名，获网络执行授权后可读取。Python urllib 的默认请求收到 403，使用已能成功读取公开目录的 curl 对相同公开详情读取均为 200；未绕过登录或访问私有接口。盘点数字只使用成功响应，不把 403 解释成作品为空。

## 2. 线上内容供给

目录英文模型 43 个，其中 video 16、image 9、text 16、audio 2。此次配方盘点仅覆盖全部 25 个 image／video 模型，不把结果外推到其他语言、草稿或私人素材。

| 检查项                             | 实际结果                        | 设计含义                                                    |
| ---------------------------------- | ------------------------------- | ----------------------------------------------------------- |
| 视觉模型详情读取                   | 25／25 成功                     | 视觉目录盘点完整，不是首批样本估计                          |
| 公开示例                           | 共25件，每模型1件               | 改布局后仍每模型只有一件，不能补本地假作品                  |
| 非空 prompt                        | 0／25                           | 不能直接做同款                                              |
| 非空 settings                      | 0／25                           | 不能从旧数据恢复完整参数                                    |
| 显式 operation／recipe／references | 0／25                           | 图生角色和原始参考素材未被旧合同提供                        |
| provenance.kind                    | model-output 19，illustration 6 | 来源类型不等于输入完整性或复用权利                          |
| 图片输出宽高                       | 9／9有正整数                    | 可按实际媒体比例布局                                        |
| 视频输出宽高                       | 16／16为null                    | 瀑布流需加载metadata后的比例更新，不能假称CMS已提供视频尺寸 |
| 视频封面                           | 16／16已绑定                    | 默认封面展示可利用既有内容                                  |

所有下列作品均为一件、prompt 为空、settings 为空、无显式输入配方；无需按模型猜缺失内容。

| 模型 slug                | 媒体  | 来源类型     | 成品宽高   |
| ------------------------ | ----- | ------------ | ---------- |
| nano-banana-2-1          | image | illustration | 1200 × 675 |
| seedance-2-5             | video | model-output | 未提供     |
| seedance-2-0             | video | model-output | 未提供     |
| kling-4-0                | video | model-output | 未提供     |
| grok-imagine-video-1-5   | video | model-output | 未提供     |
| kling-3-0                | video | model-output | 未提供     |
| kling-3-0-turbo          | video | model-output | 未提供     |
| kling-3-0-motion-control | video | model-output | 未提供     |
| wan-3-0                  | video | model-output | 未提供     |
| wan-3-0-prime            | video | model-output | 未提供     |
| gpt-image-2-5            | image | illustration | 900 × 900  |
| gemini-omni-1-1-flash    | video | model-output | 未提供     |
| minimax-h3               | video | model-output | 未提供     |
| happyhorse-1-1           | video | model-output | 未提供     |
| veo-3-1                  | video | model-output | 未提供     |
| omnihuman-2-0            | video | model-output | 未提供     |
| vidu-q4                  | video | model-output | 未提供     |
| pixverse-v6-max          | video | model-output | 未提供     |
| nano-banana-pro          | image | illustration | 1200 × 675 |
| gpt-image-2              | image | illustration | 900 × 900  |
| seedream-5-0-pro         | image | model-output | 675 × 900  |
| seedream-5-0-flash       | image | model-output | 900 × 900  |
| flux-3-klein             | image | illustration | 779 × 833  |
| seedream-4-5             | image | model-output | 600 × 900  |
| nano-banana              | image | illustration | 1200 × 675 |

可复核示例：[Seedance 2.0公开详情](https://cms.oneaster.ai/v1/public/models/seedance-2-0?locale=en)、[Nano Banana 2.1公开详情](https://cms.oneaster.ai/v1/public/models/nano-banana-2-1?locale=en)。公开读取返回的签名媒体地址、完整输出和临时下载内容不写入仓库；这里只保存最小盘点结论。

结论：首批上线内容应从现有作品的 preview 草稿补录，或新增有真实输入与授权证据的作品；不存在可直接批量升级为 remix 的现有公开配方。这个结论不表示业务没有尚未提供的原始素材。

## 3. 授权与运营证据

CMS 现有 provenance validator 只校验 illustration／model-output、来源名称、HTTPS链接和日期；媒体集合有只读 copyright 文本。没有发现明确的原始参考素材公开分发、再使用许可或与素材摘要绑定的审核结构。

源码依据：

- `/Users/wr/work/cms/apps/api/src/config/collections/provenance.ts`
- `/Users/wr/work/cms/apps/api/src/config/collections/editorial.ts`
- `/Users/wr/work/cms/packages/cms/src/site/public-model-schemas.ts`

公开来源包括厂商网站、Third-party demonstration、blog.google 等；这些标签不能证明许可范围。本调查既不能认定其无权展示，也不能认定其允许公开参考素材供所有人复用。没有访问受限合同和私人许可文件，不以网站公开可见推导授权。

目标处理已确定：旧数据只保留 preview；remix 发布必须有覆盖精确媒体和配方的复用确认及内部证据；输出或输入更换使相应确认失效。真实许可资料、首批配方及内容维护人仍是业务交付条件，不能由工程生成fixture代替。

## 4. 登录、充值和草稿

| 路径           | 核实行为                                                                                                          | 目标决定                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| 登录返回       | access.tsx 把 pathname、query和#studio放入next；auth-screen.tsx登录后replace返回；get-auth-return-to.ts允许create | 沿用白名单，增加仅元数据continuation／showcase定位                  |
| 工作区生命周期 | prompt在useMediaWorkspace局部state；Image／Video参数和File在各自Generator；ScopedAccess以身份和revision重建       | 原结构不能承诺跨登录完整保稿；新增共享布局实例内存handoff           |
| 支付           | Stripe和NowPayments使用现有checkout tab；Stripe服务端success/cancel URL固定；返回提示主要指向充值记录             | 不改支付provider返回协议，billing提供受控“返回创作”，并刷新真实钱包 |
| 现有导航暂存   | navigation-state.tsx序列化JSON到sessionStorage，长度16384、16项、有效期30秒                                       | 不用于私人prompt和File的30分钟继续；避免泄漏与文件丢失              |
| 恢复记录       | request-recovery.ts仅保存intent／request／model／path／创建时间，不保存prompt/settings/File                       | 保持原请求恢复边界，另用内存草稿继续；不宣称刷新后完整还原          |

依据为 client 的 `src/modules/playground/access.tsx`、`use-media-workspace.tsx`、`image-playground.tsx`、`video-playground.tsx`、`src/modules/auth/get-auth-return-to.ts`、`screen/auth-screen.tsx`、`src/modules/console/billing/{create-stripe-service.server,topup-form,stripe-topup-form,use-checkout-tab,payment-return-prompt}.tsx/ts`、`src/lib/navigation-state.tsx` 和 `src/app/[locale]/layout.tsx`。

共享语言布局同时包住站点、认证和控制台，提供同标签SPA往返的内存归属位置。但硬刷新和外部支付页的新标签不能共享这些私人File。目标保证仅限定原标签、未刷新、未过期、匹配身份的往返；这是明确的资源和隐私取舍，不是已实测的新功能。

## 5. 能力、媒体与任务恢复

- 现有输入schema严格区分四种operation，resolution必须为非空字符串；视频durationSeconds为整数。图片和视频KIE规格都有显式档位，未发现此执行合同支持空resolution，目标设计不增加空档。
- `use-media-capabilities.ts`的尾帧补充能力查询只对已登录身份执行，`service/capabilities.server.ts`再读取`/pg/capabilities`。本调查没有以登录或实际执行确认线上该补充分支。目标统一在现有公开model-catalog/detail中增加明确的media_capabilities.supports_last_frame字段，去除尾帧的独立登录查询依赖；该新字段必须由Core配套，不能假定当前匿名支持。
- 公开PublicMedia已提供bindingId、媒体身份、digest、bytes、可空尺寸及签名URL到期信息。`site/media.ts`会校验绑定属于当前公开revision及当前引用路径，适合复用到新增输入媒体；不保证任意旧绑定永久可读。
- `reference-images.ts`已有PNG/JPEG/WebP解码、8MiB、8192边长和16777216像素约束以及PNG转换；实际引用上传在显式生成时走现有BFF和Core凭证。
- `video-receipt.server.ts`签发一小时proof，`proof.server.ts`到期返回403；`media-request.ts`同页resume优先使用保留video对象，缺少切回intent获得新proof的逻辑。此前审查的隔离模拟重现旧proof反复失败；本次未再发生成请求。
- Core本地`model/oneaster_playground_intent.go`按owner+intent唯一保存请求；输出证据当前保存24小时、最小去重记录永久保留。controller允许回读任务与可空charge_quota，不应把SUCCESS或初始预扣当结算成功。这是本地源码与合同保证，未以真实付费运行验证线上部署。

## 6. 商业数据与分析归因

client用量服务实际读取`/oneaster/v1/usage`、`/oneaster/v1/logs/stat`和`/oneaster/v1/logs`。映射后的请求可有实际chargeMicro，但state／billingState当前填null；公开UI类型存在这些字段不代表网关返回了完整证据。

Core原意图查询可按request_id关联原生消费、退款和task_id，具备精确消费证据的技术基础；目前OneAsterPlaygroundIntent没有showcase或recipe来源字段。没有证据表明可通过现有请求记录直接获得作品归因。

在creation／playground及相关基础设施的调用路径中，未发现可复用的完整作品漏斗事件接收和持久化平台。不能把console的用量统计当作匿名作品曝光／配方应用统计，也不能按相近时间将充值或扣费归给作品。

因此目标设计给出Core来源元数据扩展和事件形状；实际接收端、全量漏斗及财务报表尚需真实配套。这个缺口不阻止公开预览和配方功能实施，但阻止宣称“完整商业归因已交付”或“转化已提升”。未经授权不安装分析服务、不上传用户输入。

## 7. 迁移装置与消费面

本地CMS当前models.schemaVersion为4，保留旧schema和迁移transform；已有`createContentSchemaMigrator`及prepare／backfill／activate模式。相关真实数据库回归覆盖已发布版本和未发布草稿同时升级、保持发布指针、历史与重复执行。

关键材料：

- `/Users/wr/work/cms/apps/api/src/config/collections/models.ts`
- `/Users/wr/work/cms/apps/api/src/config/collections/__test__/model-schema-migration.test.ts`
- `/Users/wr/work/cms/apps/api/src/config/collections/__test__/site-social-links-migration.test.ts`
- `/Users/wr/work/cms/apps/api/src/config/collections/__test__/pending-schema-migrations.test.ts`
- `/Users/wr/work/cms/apps/api/src/commands/schema-command.ts`

client `content-envelope.ts`严格比较全局oneaster-public.v1，生成合同在`src/lib/content/contracts.generated.ts`。破坏性showcase升级会影响整个公开envelope校验，不能仅上线一个新卡片组件。目标采用配套v2切换和受控窗口，未执行任何真实迁移。

已发现消费面包括：`parse-model-showcase.server.ts`、`parse-model-documentation.server.ts`、playground的model-projection、cms-model-page的model-examples／content-utils／example-media、models的published-model-detail／catalog previews，以及home的read-home-catalog。首页可能消费作品封面，所以需要验证媒体适配，不授权改变首页视觉。

## 8. 调查结论与剩余就绪条件

| 问题                         | 已调查清楚的结论                             | 仍需取得的真实证据                   |
| ---------------------------- | -------------------------------------------- | ------------------------------------ |
| 是否有现成完整配方           | 25件当前视觉公开作品均没有                   | 首批四模式真实输入和试跑             |
| 仅预览以后能否升级           | 原生草稿／整模型发布可承载同ID双向切换       | 新schema和发布验收，在实现阶段验证   |
| 素材可否直接复用             | 来源标记不提供许可判断，旧合同缺参考角色     | 每件首批作品的权利依据和素材         |
| 登录充值是否自动保稿         | 目前不具备完整保稿，导航JSON暂存不适用File   | 新内存handoff的认证／支付E2E         |
| 能否匿名做完整尾帧同款       | 当前补充查询登录后才执行                     | 统一公共能力投影及匿名回归           |
| 是否可直接统计作品收入       | 账单可关联请求，但没有作品来源和事件接收平台 | Core来源扩展、真实接收与报表         |
| 是否可无配套发布直接换schema | 全局v1严校验，不可单边切换                   | 成对发布、迁移／回退演练及消费者清单 |

调查没有留下需要用户重选的产品分歧。内容、授权、运营人员、线上部署版本和分析接收端的实际就绪不能由公开GET及本地源码证明；它们已成为主设计中有责任和验收标准的外部交付条件。

本次未运行产品完整lint／typecheck／build／test或覆盖率，因为只增加设计文档。执行的是源码与公开HTTP核对、文档格式和引用检查；不得将未来验收表或此前审查测试的结果算作本次实现验证。
