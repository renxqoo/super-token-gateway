# 作品瀑布流实施与最终验收

日期：2026-11-12。**本地实现与核心旅程已交付；完整发布验收暂不通过。** 用户最终明确限定只交付CMS、Client：这两个仓库合并main、push并清理本次开发worktree。Core的本地合并已发生，但HTTPS push因403失败；用户要求停止Core操作后未再修改、推送或清理Core。此前Core验收与隔离产物仅保留为历史记录，不属于本次远端交付。Git交付不代表生产部署或门禁通过；实际提交、远端确认与清理结果记录在 `/private/tmp/oneaster-showcase-run-20261112/integration/git-delivery`。 CMS、Client 与必要 Core 配套完成隔离实施，独立审查发现的范围内功能缺陷均已修复复验。失败门禁、未执行项和真实内容条件仍保留，不以局部通过代替整体通过。

## 当前交付

- CMS 重构模型内 showcase，区分媒体、preview/remix及来源；支持四模式完整配方、原始参考素材、私有复用确认与试跑指纹。preview后续可在同一ID补齐配方改remix，成功发布才改变公开行为；反向切换、复制与恢复按规则重置有效确认。真实PostgreSQL历史迁移保持ID、排序、语言、媒体与发布指针。
- Client 当前模型作品瀑布流、独立预览／做同款、完整原子回填与撤销、素材与版本重查、登录／充值保稿，以及严格的能力变化处理已实现。仅显式生成进入执行；预览和回填不上传执行素材、不扣费。所有content入口按结构校验，不写死CMS版本号门禁。
- Core公开尾帧能力取自真实执行路径；可选作品来源独立于nativeBody、计费和幂等。首次owner+intent来源不可覆盖、只由owner读回；任务恢复不因作品变化新建付费请求。
- 最终修复还包括：切预览／编辑／画廊卸载取消晚到准备；不抢新焦点、不取消已提交任务；unknown可免费重查；能力恢复或档位撤除后保留稿并显示原生配置，允许用户明确重选，不自动降档。

完整业务、CMS content model、接口、迁移与验收标准见 [设计](showcase-design.md)，调查与线上盘点见 [调查](showcase-investigation.md)。隔离Client的当前实现见spec.md及showcase-client-implementation.md；该说明描述本次实现；验收时的隔离位置与后续Git交付分开记录。

## 最终版本与交付位置

| 仓库   | 隔离worktree／分支                                                    | 精确版本                                                                                                              |
| ------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| CMS    | /private/tmp/oneaster-showcase-cms-20261112；codex/showcase-cms       | 66路径，patch SHA cabae27d6441560e365f474f1c3d6d1711592f08cd39442b426777c043846f2c                                    |
| Client | /private/tmp/oneaster-showcase-client-20261112；codex/showcase-client | 150路径，产品及测试冻结patch SHA 4a3abaf68c7bb36d98ef569aa6ee23900b8e8336e7f012855105cea97a210182；随后只同步协调文档 |
| Core   | /private/tmp/oneaster-showcase-core-20261112；codex/showcase-core     | 22路径，patch SHA dbcf82bb22074044d36b7979aebb453ddcdc72df9af7cf3aa50df3cdb0ec8310                                    |

以下冻结信息是Git交付前的验收快照：当时三仓HEAD为各自基线，改动未提交、未push或合并main。后续Git交付按用户明确授权执行；生产部署、生产迁移、生产CMS编辑与真实付费生成仍未执行。最终完整Client补丁（包含本文件等最终文档）、全部路径SHA及三仓交付索引在 `/private/tmp/oneaster-showcase-run-20261112/integration/delivery/manifest.json`；该外部manifest给出最终综合摘要，避免将旧文档快照SHA当作最终交付。

## 最终检查结果

| 检查                      | 实际结果                                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client lint／typecheck    | 最终源码通过，架构、类型感知lint零错误警告、格式和两个TS项目通过                                                                                                                                        |
| Client默认生产build       | 通过，实际命令bun run build                                                                                                                                                                             |
| Client完整bun run test    | **退出1**。358文件、4214单测全部通过；仅下列既有pricing覆盖率门槛失败，smoke被&&短路后已单独执行                                                                                                        |
| Client最终实际覆盖率      | statements **83.89% (12192/14533)**；branches **79.86% (11223/14053)**；functions **83.59% (3251/3889)**；lines **86.35% (10870/12588)**                                                                |
| Client覆盖率门槛          | model-pricing-panel.tsx branches75%<85%；price-cell.tsx statements78.26%<90%、lines80.48%<90%。完全未改HEAD已复现同失败，未修改门槛；新CMS解析／Core能力适配所匹配门槛无失败。不宣称全仓覆盖率达标      |
| Client开发／生产smoke     | 24项通过（每模式2路由＋10发布故障用例）                                                                                                                                                                 |
| Client所选浏览器回归      | 10个文件51项通过；含作品、布局、RTL、模式、预览、登录、账户隔离、保稿、Stripe与执行恢复。确切argv在integration/client-delivery-gates/status.json                                                        |
| 最终真实CMS→BFF→UI        | 1项四模式旅程通过；4清单GET、2参考GET、完整回填／Undo，零生成POST。能力为显式合成声明，不代表真实付费成功                                                                                               |
| CMS lint／typecheck       | 通过；最后4个纯测试fixture调整分别有定向验证、格式及独立审查，runtime与生成字节不变                                                                                                                     |
| CMS默认build              | 失败，Turbopack globals.css worker端口bind EPERM；完全未改HEAD复现。完整webpack生产构建通过，不冒充默认门禁通过                                                                                         |
| CMS最终完整unit／coverage | 612文件611通过／1失败；4610例4609通过／1失败。document-order的SQL statement timeout，原样隔离2/2通过；根因未证实。失败前未生成S/B/F/L汇总，覆盖率及阈值结果不可得                                       |
| CMS完整API                | 12文件11通过／1失败；39例37通过／2失败。开发／生产OG image均503预期200，原HEAD真实入口复现                                                                                                              |
| CMS正式browser gate       | 8文件7通过／1失败，23项通过／1失败；未改assets开发模式reload等待访问权限30秒超时。一次有界tail续跑同项仍失败；**40文件80项未执行**。该超时尚未证实为基线或环境原因                                      |
| Core范围内检查            | Node211项中206通过／5既有条件跳过；TS与生产API构建通过；真实进程PostgreSQL来源／恢复旅程1通过；最终真实PG race6顶层14子例、pricing12顶层5子例、独立decoder1例通过。未运行全仓Go套件或覆盖率，不报百分比 |

最终Client原始日志、覆盖率、16张截图和命令退出结果：`/private/tmp/oneaster-showcase-run-20261112/integration/client-delivery-gates`。CMS原始失败、完全未改基线及未执行矩阵见`integration/cms-final-gates`与`cms/gate-followup`。不将初次测试、诊断观察性probe或旧freeze通过数混作末次运行。

## 独立复验与验收范围

最终两路全新只读复验均无新增有效发现：行为路独立2次、8文件68项通过；边界路独立39项及5个外部probe通过。两路均实际核对150路径状态／SHA和完整patch，零漂移；最终私有纯谓词提取与新增6个共享消费者测试另作静态复核，不伪称第三次运行。实现者最终14文件104项、lint／typecheck与协调者完整门禁的证据分开记录。报告在integration/client-recovery-behavior-review及client-recovery-boundary-review。

| 标准范围         | 当前验收证据与界限                                                                                                                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CM1–CM6、CT1–CT7 | 公开资格／严格配方／审核隔离／四模式／全部素材原子应用与撤销／版本重查／取消／能力不降级，已取得合同、真实PG、组件或浏览器证据                                                                                    |
| UX1–UX3          | 实际卡片宽高比、顺序、响应式、RTL、固定操作区、预览／键盘焦点与撤销已检查；协调者直接查看最终截图。测试媒体是色块，不能证明运营作品审美质量                                                                       |
| UX4              | 有效MP4真实播放、最多一个静音预览、离开／弹窗暂停及动态减少动画通过；平台实际后台tab／自有窗口最小化都未使document.hidden变化，**原生页面隐藏暂停未验证**，不能以listener单测代替                                 |
| AU1–AU4、EX1–EX3 | 所选登录、保稿、账户隔离、充值、执行与恢复回归通过；本轮未重复4个已在原HEAD复现的NOWPayments失败，不声称所有支付通道浏览器验收通过                                                                                |
| MG1–MG3          | 本地真实PG迁移及受影响content消费者已检查；生产配套切换、回退演练未授权执行，不标为完成                                                                                                                           |
| AN1–AN2          | 最终真实CMS五envelope解析／摘要／参考字节／私有证据隔离通过；16个Client来源向量、nativeBody不变及5类拒绝通过，进入真实Core parser race1顶层16子例通过。未接入事件接收／财务报表，不声称已测得完整漏斗、消费或利润 |

跨服务最后证据在integration/final-contract。后续Client只改可用性展示及测试／文档，解析、hash、来源验证、编码、nativeRequest及Core冻结字节未变；不需要借真实付费请求证明合同。所有相关旅程均未发起真实付费调用。

## 保留的上线条件与清理

现有线上25个视觉模型各一件作品均缺完整配方，迁移后仍应只预览；不能自动升为remix。首批四模式真实配方、逐输入素材复用依据、真实成功试跑及维护责任人仍需运营交付。分析接收与真实结算归因尚未接入，不能宣称首次成功率或付费转化提升。

任务创建的CMS producer PID66107已核对完整命令后SIGTERM退出；专属PostgreSQL容器ID53b951932d96a9e2bca38f69b8fa41b90a3fc1dbe01e477cd46b912b64c35d39已停止并删除及清理其匿名卷。Core专属资源此前已清理。隔离代码、完整补丁、基线档案、日志和截图保留；未触碰用户其他服务。清理实证在integration/resource-cleanup.json。验收完成时原Client main只包含本次文档，原CMS／Core main保持干净；后续按授权整合，最终状态见Git交付记录。

## 阶段记录说明

以下按阶段保留派发、红绿、审查发现和曾经的执行中状态；它们用于解释修复与证据来源，不覆盖以上最终结论。

# 阶段执行记录

以下保留2026-11-12各阶段当时的进度；当前结论以本文件开头为准。用户已授权开始实施，并指定两个现有聊天分别承担 CMS 和 Client，当前协调聊天负责跟踪、集成与最终验收。执行依据为 [showcase-design.md](showcase-design.md)，调查基线见 [showcase-investigation.md](showcase-investigation.md)。

## 授权与基线

- 仅本地实施和验证，不包含 push、publish、生产部署／迁移、生产内容编辑或真实付费生成。
- Client 基线 `main`，`1e7df6ddf9e8979809afdee115c52d02d045cef7`；原工作区已有协调者的设计、调查与 spec 入口变更，执行者不得覆盖。
- CMS 调查基线 `492bb71fba38027011baea21f9a3ace0bcd000eb`；Core 调查基线 `e140049fb54e1a1579f0a6e5eb8c7d024414f293`。派发时两个原仓库 main 均无未提交修改，实施者开始前再核对。
- 设计输入 SHA-256：showcase-design.md 为 `c68af3406cf469b82cf70ce32d2e2f80f0d5081e0698d39b079c3f26215d7089`；showcase-investigation.md 为 `99529ba18ee66c7e567d55d8f00357873bb946c304f9d26ebf0469b3c0d1d2ac`。
- CMS／Client 采用用户指定的既有聊天，不另建实施聊天；这是用户对上下文分配的显式选择。Core 使用全新上下文子代理，fork_turns=none，模型未覆写。独立审查另派全新只读代理。

## 任务图与写入所有权

| ID  | 交付                                           | 依赖       | 执行者与尝试                            | 状态                                                           |
| --- | ---------------------------------------------- | ---------- | --------------------------------------- | -------------------------------------------------------------- |
| S1  | CMS 原生schema、公开合同、摘要与生成类型       | 已确认设计 | CMS指定聊天                             | 已核验                                                         |
| S2  | CMS编辑、发布、权限和历史迁移                  | S1         | CMS指定聊天；两项产品修复、测试合同修正 | 功能复验通过，最终66路径冻结；完整门禁存在失败                 |
| S3  | Client作品流、预览、四模式应用／撤销、保稿恢复 | S1、S4     | Client指定聊天；两轮产品修复            | 两路复验完成；S6新发现的可用性回归已独立修复，最终门禁与复查中 |
| S4  | Core公开能力与来源持久化／回读                 | 已确认设计 | /root/showcase_core、全新修复与复验     | 已核验，22路径冻结                                             |
| S5  | 三仓接口核验、独立审查与修复                   | S1–S4      | 协调者与全新只读代理                    | 真实CMS→Client→Core来源链16向量通过；末次可用性复查中          |
| S6  | 最终版本门禁、集成旅程、交付与验收报告         | S5         | 协调者                                  | Client末次门禁运行中；CMS完整门禁未通过                        |

| 执行者 | 指定聊天／代理                                                       | 隔离工作区与分支                                                          | 回报目录                                             |
| ------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------- |
| CMS    | [等待后续任务](codex://threads/01a1cdc4-3c9e-72b3-861e-4a54d07f10fc) | `/private/tmp/oneaster-showcase-cms-20261112`，`codex/showcase-cms`       | `/private/tmp/oneaster-showcase-run-20261112/cms`    |
| Client | [等待后续任务](codex://threads/01a1cdc5-10f8-77a2-b7bf-01548a6fdb5a) | `/private/tmp/oneaster-showcase-client-20261112`，`codex/showcase-client` | `/private/tmp/oneaster-showcase-run-20261112/client` |
| Core   | `/root/showcase_core`                                                | `/private/tmp/oneaster-showcase-core-20261112`，`codex/showcase-core`     | `/private/tmp/oneaster-showcase-run-20261112/core`   |

工作区是否成功建立、实际 base HEAD 和端口由执行报告核实，上表是派发目标，不提前声明创建成功。各执行者不跨仓写入，不提交他人文件；协调者在执行者交还写入所有权后核对产物并集成。默认不创建提交，交接补丁必须包含未跟踪文件和生成产物。

三个隔离 worktree 已由执行者建立并经协调者只读确认；原仓库产品文件未被执行者修改。CMS 生成产物的公开版本为 oneaster-public.v2。协调者使用独立 Python 规范化向量核对 CMS 实际 input／output／rights 三类摘要，全部一致；另核对合法首帧、错误角色和图生视频错误比例三条公开 recipe 边界，均符合合同。这些是合同级验证，不替代 CMS 发布、迁移和完整门禁。

Core 已查明现有 facade 位于 oneaster/src/management-server.ts 与 catalog-management.ts；基线并无 /pg/capabilities，当前 KIE videoInput 不接受尾帧。公开能力只能报告真实 false／unknown，不新增伪造的尾帧执行支持；含尾帧作品是否可用按实际能力判定。

## 合同和证据交接

S1 尽早产出 cms/contract-lock.md 及生成类型，协调者核验后通知 S3。Client 尽早报告新增消息键，协调者交给 CMS 同步运行时消息合同及测试初始化。Core 尽早产出 core/contract-lock.md，核对公开尾帧来源与非计费来源 metadata；不能只改文档或模拟接口就标记完成。

用户在指定 Client 聊天追加明确指令：不要在 Client 写死 CMS 版本号，所有 content 入口存在相同问题一并重构。协调者已读取实际 userMessage 并通知 CMS／Client。该要求覆盖原设计的运行时版本等值门禁；CMS 仍生成 v2 元数据，Client 保留实际版本并严格校验结构、语言、媒体和摘要，作品 versionId 仍动态重查。普通 JSON、聚合和导出流均需回归，不能通过接受任意数据来实现兼容。主设计已同步更新，派发基线 hash 保留用于记录最初输入。

Core 首次实现已提交待核验产物（未创建 Git commit），独立两路审查核实：能力投影的映射规则可能偏离真实 decoder 选型；pricing 缓存未按 routing generation 变化失效。协调者已复核源码，派给全新 `/root/core_review_fixes` 执行首次修复；原实现者已结束并清理独占 PostgreSQL 资源，写入所有权明确转交。同一原 intent 的来源持久化与 owner 读取暂未发现审查缺陷，仍需最终复验。

回报必须包含精确工作区／版本／文件清单、实际命令、退出结果、用例数、适用覆盖率和门禁、截图／日志、受阻和未运行项、未清理资源。执行者说完成只转为待核验，不能直接标记已验收。

协调者以 wait_threads 游标获取两个指定聊天的紧凑进展，不反复读完整历史；仅在合同就绪、完成、失败或需要材料时同步有意义的进展。用户授权的消息范围用于任务派发与必要在途澄清；不对外发送消息。

## 最终验收边界

代码验收逐项对应设计 CM1–CM6、CT1–CT7、UX1–UX4、AU1–AU4、EX1–EX3、MG1–MG3、AN1–AN2。必须读取真实 diff 和原始证据，在同一最终版本确认 CMS v2 与 Client 解码、引用、模式、hash、私有资料隔离、Core 来源及原 intent 恢复一致；必要时复跑有疑点的检查，不机械重复可信且未变化的整个门禁。

所有仓库完成自身规定门禁；CMS 迁移必须使用真实 PostgreSQL。跨服务隔离旅程不能被分别通过的 mock 测试替代。缺少 Core 功能、失败门禁或未完成旅程时保持对应任务未完成。

真实首批四模式配方、逐素材许可、运营维护人、分析事件接收及财务报表、部署／回退演练仍属于外部上线条件。可以完成本地代码和隔离验收，不能据此声称真实内容已补齐、已上线或商业转化已提升。

## Core 冻结核验记录

Core 首次实现经两路独立审查后，由全新修复代理修正 canonical decoder 能力投影和 routing generation 缓存失效。全新 `/root/core_fix_verification` 再核对真实执行选型、渠道绑定、锁序和最终文件摘要，无新增有效发现；独立复跑实际 decoder overlay 的 race 用例 1 项通过。最终 22 文件 manifest SHA-256 为 `597f9f3a750c2620ec95e036fa16109d2e2e0800b8c6238f3c1051a30a904597`，完整补丁 SHA-256 为 `dbcf82bb22074044d36b7979aebb453ddcdc72df9af7cf3aa50df3cdb0ec8310`。

首次修复的原始源码 overlay 证明 2 顶层／8 子用例因原缺陷失败；最终真实 PostgreSQL race 检查 6 顶层／14 子用例、既有 pricing 回归 12 顶层／5 子用例通过，生产 API 构建通过。未变化的初次 Node 合同检查为 206 通过／5 既有条件跳过，真实进程意图 E2E 1 通过。覆盖率未采集，不声明百分比或全仓 Go 套件通过。专属 PostgreSQL 容器及卷已清理，原 Core main 未修改，完整证据位于回报目录的 fix1-result.md 和 fix1-*.log。以上不替代尚未完成的 CMS／Client 集成验收。

## Producer / consumer 首次隔离核验

协调者使用 CMS 真实 PostgreSQL 发布并由公开 HTTP handler 输出的 preview、image.generate、image.edit、video.text-to-video、video.image-to-video 五份 envelope，直接调用 Client 实际 parseContentEnvelope、parsePublishedModel 和 hashRecipe：五项均通过。全部配方摘要一致；图生参考素材从专属 CMS 本地公开媒体 HTTP 接口读取，MIME、字节数及 SHA-256 一致。公开响应未包含 reuseReview、verification 或审核证据字段。原始日志和可复现脚本位于 integration/producer-consumer.log、producer-consumer.ts。独立运行时将 server-only 解析到与仓库 Vitest 相同的 Next 空标记，没有替换产品解码或 hash 逻辑。

以上使用合成审核和试跑声明及测试图片，视频为非播放 MP4 头；不代表真实生成、商业内容就绪或媒体播放验收。尚未替代最终版本 BFF、浏览器、登录和余额接续旅程及完整门禁。实现继续变化，最终冻结后需再次确认受影响内容。

## 独立来源链核验

全新只读代理 `/root/cross_service_source_verification` 实际读取专属 CMS HTTP，调用 Client 的 schema、latest verifier 与编码器，再用 Go overlay 调用真实 Core parser。16 来源向量六字段逐项无损，Go race 1 顶层／16 子例通过；16 次 nativeRequest 对比证明来源不改变原生 body，5 类过期／错误／preview 来源被拒绝。owner、首次 intent 来源不可变和供应商 header 剥离复用哈希一致的真实进程和 PostgreSQL 原始证据。详细边界、实际命令及 before／after 文件摘要在 integration/source-contract-result.md。

该路结束时 12 个 Client 范围文件未变、22 个 Core 冻结文件匹配；Client 尚在实施，最终冻结若改变其中任何文件，需重新评估受影响结论。该路未运行全门禁、浏览器、覆盖率或付费请求，不能替代完整 UI 和生成旅程验收。

## CMS 首次独立审查与修复交接

全新 `/root/cms_final_behavior_review` 和 `/root/cms_final_boundary_review` 分别审查需求行为和规范边界，最终核对 61 文件快照 afd3f7409a5348b3fb209f7f77baadf3bb3ab35497ef9cee6a62ae0fc0233db3。协调者沿真实源码和隔离 probe 核实两项发现：原生参考素材控件因误继承输出 mediaType 条件而永久隐藏；复制入口实际为 documents.copy，hook 判断不存在的 documents.duplicate，使复制旧审核记录被误盖为当前人工确认。CMS 该版本需求验收未通过。

初次实现者安全停止长门禁，明确交还写入所有权，原始失败／中断日志和不可变冻结目录保留。全新 `/root/cms_review_fixes` 获得原隔离 worktree 的唯一写入权，负责两项修复、真实编辑器和 PostgreSQL copy 红绿回归、必要生成产物及最终检查。只读 producer fixture PID 54592、端口 55446 和专属 PG 容器保留给联调，清理权由协调者持有，不触碰其他服务。默认 CMS Turbopack 构建出现 EPERM，即便授权环境重跑仍未通过；备用 webpack 构建通过，不能冒充默认门禁通过。完整覆盖率及浏览器门禁尚未完成，不预先标为通过。

## CMS 修复冻结与独立复验

首次修复冻结为 62 文件，完整 patch SHA-256 为 8ef87ec472bdbcb0ad39c40af50c7cd9673813b85888c26718b80be1fd3e3e09。相对首次审查仅 6 修改和 1 新增；真实 PostgreSQL／editor 红证据 2 失败，修后 3 文件 7 用例通过。全新 `/root/cms_fix_behavior_verification` 独立 10 项行为检查、`/root/cms_fix_boundary_verification` 独立 16 组边界检查及 0025 生成检查通过，两路均无新增有效发现，62 文件及完整补丁末次摘要一致。审核重置、明确重新确认后发布、原生参考上传、schema4 身份和 schema5 映射均已核实。

修复版本 lint／typecheck 通过，默认构建仍 EPERM，完整 webpack 生产构建通过。612 文件库存的完整覆盖率检查仍在运行，不能提前报告覆盖率或门禁通过。后台布局和媒体 drawer 双模式 4／4 通过；既有封面／logo 旅程开发模式两次总时限超时，生产模式通过，原始 trace 保留，不未经证据归为基线问题。资源空闲后的原配置复验尚待完成。源码继续冻结，修复代理仅持有检查和日志任务。

## 最终 CMS 测试合同与调度

CMS 首次完整检查 612 文件为 608 通过／4 失败，4610 用例为 4604 通过／6 失败；失败后未产生覆盖率汇总，API／完整 browser 链未到达。全新 `/root/cms_final_gate_fixes` 修复三处初始化计数及历史 release fixture 误用 models5 的测试装置。当前 65 文件补丁 SHA-256 为 12697cfc2e690e093e2ffcf785a2ae14592bf7079e771c3ff72ff82babe6349f；原已验收 62 文件及所有 runtime／生成字节不变。原样权限测试定向通过，先前 SQL statement timeout 根因未证实。5 文件 11 用例、lint 和 typecheck 通过；全新只读单路 `/root/cms_fix2_test_review` 以纯测试、产品行为不变为单路依据，核对实际新旧 registry／SQL、业务计数与全部摘要，无有效发现。

协调者已验证并停止旧自有 producer 54592，用最终 CMS 源码重新创建自有 fixture。当前 PID 66107、端口 55446，schema cms_test_9ad6d426f60740f9a0b9f0de736b2a7e；原始最终输出在 integration/cms-final-producer/http-fixtures，不覆盖初次证据。全量 IS_WEBPACK_TEST=1 bun run test 已由协调者在65文件上启动（integration/cms-final-gates，测试进程组66156），此期间 Client 修复仅代码／定向轻检查，避开 Next build／全浏览器并发。默认 bundler 的单独 EPERM 失败仍保留，不用测试环境开关冒充默认构建通过。

## Client 首次冻结审查

Client 初次140路径冻结 SHA-256 为6458e9c4e461dd9904cb37811c44fa657a127e93a9ee777386adb866ca0b30fe。354文件4180单测通过，实际覆盖率 S83.31／B79.2／F82.5／L85.78%，仅既有 pricing两文件门禁失败；未改HEAD基线4108单测重现同项失败。默认生产构建、lint、typecheck和开发／生产24项冒烟通过；定向E2E52通过／4NOWPayments失败，完全未改基线重现同4失败。真实CMS四模式应用／撤销无生成POST通过，有效MP4实际播放与动态减少动画偏好通过。实际后台tab和自有窗口最小化都未使document.hidden变化，因此实际隐藏暂停旅程保持未验证，监听器单测不能冒充原生事件证据。

协调者已直接查看桌面、预览、窄屏RTL和真实CMS图生回填截图；测试媒体为有意的色块，不代表真实运营作品质量。全新 `/root/client_final_behavior_review` 与 `/root/client_final_boundary_review` 独立审查并末次核对140摘要，确认两项需修：能力刷新会静默换operation／删布尔字段并允许不同输入的付费提交；预览B未取消准备A，A晚到覆盖左稿并关闭B。第一项部分表达式虽来自基线，但违反本次CT6完整配方目标，属于本次范围内缺口。唯一写入权已交全新 `/root/client_review_fixes`，实际回归先红，准备以保留显式mode、字段存在性和取消过期UI回调修复。产品尚未最终验收。

## Client 两轮修复与独立复验

第一轮以显式模式、布尔字段存在性及最新能力判定，保留输入而不静默替换。预览切换／关闭使用取消和交互 epoch，避免旧准备覆盖新预览。10 文件 61 用例、lint、typecheck 通过；原缺陷 overlay 的真实失败证据保留。全新 `/root/client_fix_behavior_verification` 复跑33项及旧版本7项红证据，无有效发现；全新 `/root/client_fix_boundary_verification` 的47项检查通过，但额外真实 Workspace probe 发现切到“我的创作”仍可能晚到覆盖，以及手动编辑后旧回调抢焦点。

第二轮全新 `/root/client_lifecycle_final_fix` 仅修正画廊卸载取消和失败回调焦点处理，新增实际 Workspace、历史切换、常规重渲染和取消 IO 回归；6 项旧源码为2失败／4通过，修后8文件55项、lint、typecheck通过。最终144路径补丁SHA-256为 `1f3d56df4e245732691815b4dea7e2b1adb6bdc529ad401504041e49e8b667c4`。全新 `/root/client_lifecycle_behavior_verification` 的17项和真实ImagePlayground已提交任务隔离probe通过，旧overlay为6失败／11通过；`/root/client_lifecycle_boundary_verification` 的6项、StrictMode6项通过，旧overlay2失败／4通过。两路均无有效发现；真实已提交执行继续完成，不因画廊取消准备而被取消。

## CMS 最终门禁与未通过项

CMS 最终66路径补丁为 `cabae27d6441560e365f474f1c3d6d1711592f08cd39442b426777c043846f2c`；62路径后只改测试装置，产品与生成字节未再变化。最后新增的测试修正将自定义消息 namespace 从已被本功能占用的 creation 改为 campaign，不改变任何成功断言或运行时限制。原生红2/2失败、绿2/2通过，单路只读 `/root/cms_browser_fixture_review` 以纯测试改动为依据复核无有效发现。

| 检查                     | 实际结果与边界                                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| lint／typecheck          | 通过；最后4处纯测试调整各有定向验证和格式核对                                                                                                                                         |
| 默认 `bun run build`     | 未通过：Turbopack globals.css worker bind EPERM，授权环境仍失败；完全未改HEAD基线复现。webpack生产构建通过，不能代替默认门禁                                                          |
| 最终完整unit／coverage   | 612文件611通过／1失败；4610例4609通过／1失败。未改 document-order 权限测试SQL statement timeout；原样隔离重跑2/2通过不能覆盖完整失败。失败前未生成S/B/F/L报告，覆盖率及门禁结果不可得 |
| 完整API                  | 12文件11通过／1失败；39例37通过／2失败。admin-metadata的开发／生产OG image为503预期200，完全未改HEAD两模式原生入口复现                                                                |
| 最终正式browser gate     | 8文件7通过／1失败，23例通过／1失败；未改 admin-assets 开发模式reload后停留“正在核对访问权限…”，原30000ms超时。生产模式通过                                                            |
| 一次有界browser tail续跑 | assets仍1通过／1失败；40文件80例未执行。前一次65路径中assets两模式通过，不能由此证明本次为环境或基线问题；不修改timeout／权限／断言                                                   |

原始证据在 integration/cms-final-gates、cms/gate-followup、cms/gate-followup/browser-matrix-result.json。故不宣称CMS全门禁通过，未继续无限重试、修改无关OG／权限实现或弱化门禁。

## 最终版本 Client 与跨服务检查（收口中）

协调者已在最终144路径源码上取得默认生产构建、开发／生产24项冒烟、10个所选文件51项浏览器回归及真实CMS producer旅程1项通过。后者使用真实公开HTTP→BFF→四模式配置与Undo，4个清单GET、2个参考GET、零生成POST；Core能力依旧是显式合成声明，不伪称真实生成成功。

最终完整单测357文件356通过／1失败，4202例4200通过／2失败，均来自未改 creation-availability 的“单alert”断言。实际DOM额外出现recipeUnavailable警告，协调者正在核对能力缺失与已有草稿不支持的语义及未知模型重查是否被阻断；失败尚未归为无效测试。该次失败前没有覆盖率汇总，不沿用初次83.31%作为最终数字。初次pricing覆盖率门禁和4个NOWPayments基线失败仍保留原始对照，不声称最终重跑过NOWPayments。

最后真实CMS五份envelope由当前Client重新解析并核对全部hash、参考MIME／长度／SHA256及私有证据隔离通过；16来源向量、16个nativeBody隔离、5类无效来源拒绝通过，实际CMS读取26次。当前Client编码进入真实Core Go parser，race 1顶层／16子例通过。原始新证据在 integration/final-contract；没有生成POST或付费操作。

协调者将设计、调查、验收记录和当前实现spec复制进Client隔离工作区；原main仅保留文档，不写入产品代码。最终综合manifest须在剩余检查结束后冻结，不提前用旧144路径hash代表新增文档的完整交付。

## S6 可用性分支回归修复

全新只读 `/root/client_final_gate_diagnosis` 沿真实readCreation→Core投影证实：能力未知时是可达状态；无capabilities被误判recipe不支持，除了双alert还会挡住非计费重查。4文件22项诊断包含4个观察旧缺陷的probe，不是正确行为绿证据。该问题作为最终门禁新发现的独立可用性回归处理，没有重启S3生命周期两轮修复循环。

全新 `/root/client_availability_gate_fix` 仅改两个媒体入口的presence guard、既有availability测试和实现文档。保留完整配方支持判定、能力变化后的原稿及模式／字段存在性；无capabilities不能证明recipe不兼容。已有真实capabilities但unsupported时继续禁生成。unknown点击只到availability.check→router.refresh，先返回而不进入上传或计费。

真实红证据：原2项失败；扩充image/video对称与有效options的6项为4失败／2通过。修后4文件24项、lint、typecheck、diff／patch检查通过。原144路径中只变两个入口与实现文档，其余141字节不变；另改既有availability测试，四协调文档未变。完整149路径补丁SHA为 `3178ee196cc6e70fedb0fed90a9b08e62cb6de957e32c04faf16191eb3aac5a0`。两路全新只读复验和协调者末次完整门禁进行中，日志在 client/availability-fix、integration/client-availability-*-review、integration/client-accepted-gates。首次完整测试的2失败已保留，不抹除或降为无效query。

## S6 能力恢复后的显式配置修复

第一路全新 `/root/client_availability_behavior_review` 实际调用链核对和5文件42项通过，无有效发现。第二路 `/root/client_availability_boundary_review` 末次5文件30项为28通过／2失败；两例实际证明首次无能力后恢复时分辨率控件缺失，属于真实P2，不是折叠Settings或无效query。review早期口头猜测已由DOM与源码纠正，未篡改原日志。

原因是原有MediaConfiguration按options是否可构造决定是否显示controls；而保留空／失效resolution时spec与options必为空。Core恢复后控件反而不显示，无CMS自定义参考字段的合法模型不能直接补全参数。已选档位被移除也同样无法手动修正。完整配方策略要求保留用户稿、提供明确重选，不以Reset清稿或自动默认档位绕过。

该项交全新 `/root/client_availability_recovery_fix` 作为S6首次修复后的有界后续处理，控件展示与执行资格分开，保持options、capabilities校验和计费流程。仅修真实恢复路径，不扩张执行协议或重新进入S3生命周期循环。最终红绿、完整版本及门禁以收口摘要为准。

## 创作浏览切换（2026-11-13）

保留左侧配置、右侧内容布局。右侧标题与标签分离，广场复用 CMS 的 `creation.templates`（当前中文为“作品”），与“我的作品”相邻展示。标签切换保留左侧草稿、参数、素材和配置区位置，分别恢复两个视图的浏览位置与已加载历史分页。隐藏期间取消广场配方准备与历史列表请求，暂停历史音视频；账户和模型仍按原 scope 隔离。

修复前取得广场返回入口、共用滚动位置和编辑草稿自动切走的失败证据；分页保留用例修正控件名称后，也在原实现中因返回后丢失第二页而失败。修复后相关 5 文件 26 单元用例通过。独立只读审查发现的隐藏视频持续播放与取消刷新后错误跳过重试均已修正，并经复查与回归覆盖。

`bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 通过。完整 Vitest 为 368 文件、4361 用例通过；全仓实际覆盖率为 statements 84.35%、branches 80.27%、functions 84.20%、lines 86.73%，配置中指定范围的门禁全部通过，不表示全仓达到 90%。开发与生产各 12 项浏览器冒烟通过。

`bun run test:e2e e2e/creation-view-switch.spec.ts e2e/creation-layout.spec.ts e2e/creation-video-preview.spec.ts` 最终 11 项通过，包括桌面、手机的精确位置恢复、分页与草稿保留、隐藏历史视频暂停及 7 种尺寸布局。手机位置验证采用可见标签上的原生坐标点击，避免 Locator 自动滚动改变被测起点；精确相等断言保留。

另执行 `e2e/creation-center.spec.ts`，8 项通过、1 项失败。失败位于旧历史详情用例：等待名称为 `output-a` 的图片，而本次开始前已有媒体预览实现使用 `prompt_excerpt` 作为图片名称，并已移除图片历史的旧“Generation details”入口。该既有在途改动与旧用例不一致；本次未迁移该用例，也未将其报告为通过。没有部署、提交或推送。
