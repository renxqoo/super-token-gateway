# Playground 实施与验证任务计划

对应 [SPEC.md](./SPEC.md) 与前端拟定的 [API-CONTRACT.md](./API-CONTRACT.md)。状态以实际产物/证据推进，规划不代表产品已完成。

## 授权、基准与隔离

- 用户确认只改 client/CMS，不改 Gateway Go、TS facade、插件、数据库或部署配置；媒体前端先实现拟定历史/能力/尾帧消费者契约，用户另行安排后端实现及联调。
- 用户明确文本在前端存储，图片/视频/音频历史取后端；不采用 legacy task 扫描或本机媒体历史替代。端点未部署显示 unavailable，不回假空历史。
- 文本本地保守估算，不新增 `/pg/token-budget` 或预算 BFF。用户已授权功能完成后合入 client/CMS main 并 push；由协调者提交本次改动，不部署或建 issue。
- client 基准 `70f66a16e024a81cf9a3d33bd7281a0acfa9f611`；只读 Gateway 基准 `7df4e8a151d9a2ae82ae141cae4fa5b356aefc2f`。T0R 工作区 `/Users/wrr/.codex/worktrees/playground-scope-20261110/oneaster-client`，detached HEAD；初始仅三份 seeded 文档 dirty。只写这四份 docs，不碰主工作区或其他产品文件。
- 并行写入使用独立 worktree，端口/缓存/测试资源隔离。由协调者派发全新上下文代理，实施者不自行派代理；独立审查只读同一确切集成版本。变更前读适用 AGENTS、package、测试/架构约束、安装 Next 文档。

## 任务图与当前状态

```mermaid
flowchart LR
  T0R["T0R client/CMS 规格与联调契约"] --> T2["T2 文本与本地预算"]
  T0R --> TC["TC CMS 消息与发布"]
  T0R --> TB["TB 媒体历史/能力 BFF"]
  T2 --> T3["T3 媒体 UI 与现有执行"]
  TB --> T5["T5 client/CMS 集成"]
  T3 --> T5
  TC --> T5
  T5 --> T6["T6 独立只读审查"]
  T6 --> T7["T7 必要修复复验"]
  T7 --> T8["T8 最终门禁"]
```

后端上线不阻塞 TB/T3 消费者实现与隔离契约测试。T2 的共享 contract/input/copy/publication 先核验后串行交接 T3；TB 与 T3 按 API-CONTRACT 互通，避免并写共享文件。

| 任务 | 当前状态 | 交付与验收 |
| --- | --- | --- |
| T0R | 已核验集成 | SPEC、TASK-PLAN、ACCEPTANCE、API-CONTRACT；纯文档 |
| T2 | 文本与两次修复已集成，待最终组合复查 | 文本布局/Markdown/参数、真实 IDB 20 完整轮+pending、19 旧轮+当前发送、本地诚实估算、401/中断原 intent 恢复；PG-T01–09/S04 |
| TC | schema5/v9及12语言已集成，CMS四门禁与独立审查通过 | CMS oneaster-ui.v11 增量可选 playground namespace；出现时完整严格验证；资源/消费移除本地 copy，不将旧包当完整 Playground。真实参数/context/output 发布，不存用户历史/账号/执行资源 |
| TB | 历史消费者与HTTP语义修复已核验集成 | 完整媒体 history 列表/详情/assets、capabilities BFF/公开资源契约，认证绑定/白名单/错误/取消与契约测试；基于本次 API-CONTRACT，不直接集成未审旧草稿 |
| T3 | 媒体与独立修复已集成，等待最终组合复查 | 图片多参考/PNG/整批、视频首尾帧/交换/等待恢复、钱包音频真实模式、播放下载/复用、后端历史 UI；消费 TB 契约，未就绪真实反馈 |
| T5 | 最终候选整合完成并通过组合门禁 | client/CMS 集成、全语言、公开发布/认证、架构入口、e2e、锁文件唯一写入；核对新预算消费者已撤销、Gateway 无变更 |
| T6 | CMS完整审查与Client修复后独立复查通过 | 同一最终集成版本独立只读审查：身份隔离、参数/URL 验证、资金不重付、上下文、上传/轮询清理、测试和完成声明 |
| T7 | ASR、上传取消、完成轮计数及恢复语义均已修复并复验 | 有证据发现才修复并复验；保留 bug 红绿证据，不弱化断言；无发现记录无需修复 |
| T8 | Client/CMS四门禁及附加开发/生产浏览器全部通过 | 同一 client 版本四门禁、相关 e2e，CMS 按真实脚本/AGENTS；真实用例/覆盖率、分支状态与后端待联调清单 |

## 取消草稿与所有权

以下执行历史均为 `cancelled — retained drafts`，不构成本次交付；保留原工作区，不删除或悄悄集成，不将局部通过当最终证据。

| 原任务 | 当前记录 |
| --- | --- |
| T1 Gateway 历史/归档/能力/预算 | 用户收窄后中止，Go/TS/数据库草稿未集成；后端能力交由外部实现，不新增本团队 Gateway 任务 |
| T4 预算 BFF | 原曾有局部集成/66 用例证据，现范围撤销；协调者核对移除对应集成增量，保留草稿；不再调用 token-budget |
| T3H 早期历史 BFF | 未核验草稿未集成，含未完成 URL scope 校验问题；TB 按最新契约重新核验实现，不能直接当交付 |

T2 列明所有文本/共享 schema、native-request/publication/input/copy 的实际 diff 后移交 T3。TB 只写独立 history/capability route/service/resource 与必要导出/测试，不并改 T2/T3 共享执行 schema。T3 承接媒体/上传/执行/交互；TC 独占 CMS 消息资源与客户端发布资源/access 本地 copy 迁移，具体共享文件在派发时点名。T5 是集成与 package/bun.lock/e2e/架构检查的唯一写入者。

CMS 源 checkout 中他人未跟踪 `docs/design/oneaster-content/ANNOUNCEMENTS.md` 保留不动。旧 T1 隔离 PG/Redis 等只由所有者核对清理；不为交付草稿创建提交。

## 受影响面

| 面向 | 本次必须处理 |
| --- | --- |
| 公共导出 | client index/server 显式入口，server-only，CMS 发布公共入口；同步引用/架构检查 |
| HTTP/DTO | client BFF 实现拟定 history/capability/asset 与尾帧协议；Gateway 接口与存储由外部后端对齐 |
| 持久化 | 文本真实 IDB 身份/模型/会话隔离；媒体历史只读后端，无本机替代库，CMS 无用户执行数据 |
| 配置/内容 | CMS v11 可选 namespace 一旦出现即完整验证，真实 context/output/默认值；无冻结消息生产 fallback |
| 异步任务 | 读取/转换/上传/轮询/定时器可取消清理，原请求身份可恢复；停止等待不声称供应商取消 |
| 前端入口 | 详情页文本/媒体工作区，桌面/窄屏/RTL/键盘；首页视觉不变 |
| 测试 | 邻近 __test__、相关 e2e、CMS 发布/消息；fixture 仅测试消费者，不自证后端上线 |

## 最小充分测试矩阵

bug 先记录缺陷版失败再记录修复通过；新能力按独立契约验证。IDB、clipboard、canvas、拖放、媒体与布局有真实浏览器证据，不只靠 happy-dom。期望来自本规格/HTTP 契约/人工算例，不镜像实现。

| 验收 | 关键行为与证据 |
| --- | --- |
| PG-T01/02/G08/09 | 捕获 native request：system 原文独立、合法 false/0、不支持参数上传/执行前拒绝，4096 不硬夹所有模型 |
| PG-T03 | Markdown/clipboard：消息和代码复制准确，危险 HTML/链接不可执行 |
| PG-T04/05 | 停止保留 partial；编辑/再生成替换分支，只有明确新操作增加 POST/intent |
| PG-T06/07 | 真 IDB 人工 1–21 轮后存 2–21，pending 独立；发送最多 19 旧轮+当前；预算只整轮裁，system/当前不截断；单消息 20,000 字符/JSON 256 KiB 独立校验；无 token-budget 请求 |
| PG-T06/09/S04 | issuer/owner/Core ID/session 隔离，locale/显示名变化不新分区；revision 乱序、坏 schema/拒绝存储、切账号旧读有反馈与清理 |
| PG-T08/S03 | POST 一次后 401/断线/刷新/404/过期，恢复只查原身份，回复不重复、不自动重付 |
| PG-I01/02/U01/02 | 文件/拖放/粘贴、多图保序、替换删除、数量+1、PNG 转换后大小/尺寸、坏图、真实 receipt/期限 |
| PG-I03/A02 | A/B 多产物交错仅保留 B 完整批；多首独立播放下载，旧结果不覆盖 |
| PG-I04/H03/04 | 复用只填草稿/零 POST；跨模型重验，过期/不可读参考要求重选 |
| PG-V01/02 | fixture/capture 验证 capability true 下尾帧/交换/独立操作、字段精确映射；无首帧/无支持/未就绪拒绝，无 metadata 暗传；真实 adapter 联调单列未完成 |
| PG-V03/A04 | 停止只取消本地等待，恢复/刷新同 ID；原生状态真实映射，submit 一次 |
| PG-A01–03/G05 | 标准 speech/ASR/translation 与已证实 KIE 模型协议，session wallet 无 Key；真实 file，文字输出复制下载不伪装音频 |
| PG-V04/H06 | 授权内容 MIME/HEAD/Range/下载，过期/不可用，播放失败不改生成状态 |
| PG-H01–03/S01/02 | generations 列表/详情/asset 绑定 owner/model/kind/source；cursor 不错维度，全部产物/输入角色保序，严格白名单/受限路径，无 upstream/private 泄漏 |
| PG-H01/02 | 列表真空与路由404/501/错 schema/503 分开；能力失败不假成功 false；未就绪保留草稿，无 legacy 扫描或本机历史 fallback |
| PG-H03/05/06 | 隔离契约验证完整快照/多产物/过期；fixture 不计作真实后端归档/跨设备联调证据 |
| PG-H04/S03 | 历史读取/翻页/详情/下载/复用/刷新无生成/预占/结算，当前批次与历史分离 |
| PG-U03/S04 | 延迟上传A/B、scope切换、卸载：abort/timer/listener/object URL 清理，晚到旧结果不覆盖 |
| PG-G04/08/T02 | CMS v11 旧包无完整 Playground 能力；可选 namespace 出现后缺键/类型错误拒绝，全语言/真实 context/output/null，不用本地 copy 补齐 |
| PG-G01–03/06/07 | Desktop/390px/RTL、详情展开状态、滚动/焦点恢复、不可用能力留草稿零 dispatch/零 demo |

## 实际脚本与门禁

client 使用 Bun 1.4.4；package 当前 Next 16.4.2、React 19.3.1、AI SDK 7.0.162。局部先跑实际相关 `bunx --bun vitest run src/modules/playground` 和发布/模型内容测试。浏览器入口 `bun run test:e2e e2e/playground.spec.ts`，按改动选择现有 `e2e/model-detail-layout.spec.ts`、`e2e/auth-isolation.spec.ts`，执行前核实文件存在。

| 最终 client 命令 | 必须如实报告 |
| --- | --- |
| `bun run lint` | Next typegen/架构/oxlint/oxfmt，零 warning |
| `bun run typecheck` | 主 TS 与 deploy TS 项目结果 |
| `bun run build` | Next 生产构建与真实环境阻塞 |
| `bun run test` | Vitest 文件/用例数，开发/生产 smoke，coverage statements/branches/functions/lines 数字及配置门禁结果 |

四项在同一最终集成产物执行，不复用 worktree 局部结果。vitest coverage include 为 src 全部 ts/tsx，thresholds 是指定文件集合，Playground 无独立 per-file threshold；实际全仓数字与配置内门禁分别报告，不宣称不存在的全仓90%门槛，不减断言/阈值。

CMS 按其真实 package/AGENTS 记录并执行对应检查；发布/消息消费者与 producer 共同核验。本次不改 Gateway，不新增 Go/TS/PG 构建门禁；后端真实联调由用户安排。fixture/capture 不触发生产付费钱包，不作为生产 fallback。

T0R 纯文档只核对引用/稳定 ID/授权/协议一致性和 git diff --check，不执行 lint/typecheck/build/test/coverage。最终产品检查由 T8 执行。

## 执行记录与外部联调清单

| 项目 | 当前状态 |
| --- | --- |
| T0R | 已读取 AGENTS/package/vitest/架构检查；只读核对现有 wallet/task/facade/KIE；四份 docs 落盘，diff-check 交付时回报 |
| T2 | 进行中；协调者曾报告基线 Playground 8 文件76用例及 lint/typecheck 通过，非当前最终结果；本任务未采 coverage |
| 历史与归档 | generations owner/model/kind/source、持久索引/完整快照/产物/跨设备读取由外部后端实现并待联调；前端消费者本次必须完成 |
| 尾帧 | 当前 adapter 无映射；前端按能力/字段完整实现，后端 capability 与供应商映射待联调，不暗传旧协议 |
| 音频模型 | 模式逐一验证，端点存在不代表任意模型可用；真实上游联调证据分开报告 |
| 取消草稿 | T1/T4/T3H retained drafts；所有者/协调者核对撤销增量与资源清理，不删除他人工作 |

集成时补实际 agent/尝试/工作区/HEAD、路径、diff、原始检查位置、真实用例/覆盖率、未完成联调项与资源状态。最终说明在哪个分支/worktree 修改、当前状态、已验证/未验证及外部依赖，以及 main 推送结果；不部署。

## 最新执行与交付授权

用户明确：只交付 client 和 CMS，不修改或合入 Gateway；文本前端存储，媒体通过后端，未实现的媒体接口先完成前端，由用户后续对齐参数联调。用户已授权功能完成、审查和门禁通过后将本次代码合入各仓库 main 并 push。协调者执行提交/push，不混入其他在途工作，不部署。

T2 已集成并由协调者复跑 14 文件 103 用例通过；原执行者取得 lint/typecheck、6 项新浏览器与4项既有文本回归证据。后续 T2R 正修复历史 original payload 隐含保留已滑出轮次的缺陷，已取得真实 IndexedDB 红证据，尚待最终复验。TB 由全新上下文代理 `/root/playground_history_frontend` 实施拟定媒体历史 BFF/资源及契约测试，后端联调明确未完成；TC 由 `/root/playground_cms_messages` 实施 v11 可选 Playground 消息命名空间与客户端去本地文案覆盖。

TC 核心增量已交付并核验客户端消息消费集成；CMS 原工作区出现其他公告任务的共享 schema/消息改动，因此本任务 CMS 在独立 integration worktree 核验自己的版本，避免覆盖或提交他人代码。T3 已由全新上下文 `/root/playground_media` 在独立 worktree 实施媒体输入、执行及历史交互。

TB 已集成并由协调者复跑 5 文件139用例通过；原执行者 lint/typecheck 通过，限定history/route范围覆盖率 S91.04/B85.96/F88.65/L94.56，非全仓门禁。T2R 的9文件增量已核验后集成；原执行者15文件111用例、lint/typecheck通过，窗口及schema迁移5项真实浏览器已验证，最终pending刷新/生产模式仍待组合树验收。T3S `/root/playground_media_server` 专责媒体上传proof、原生协议、钱包音频与批次；TC2 `/root/playground_media_messages` 专责媒体实际新增文案12语言。

TC2 已交付并集成：最终162键、12语言，删除手填推理Key相关文案；具体命名空间拒绝未知键，客户端86条/CMS26条局部消息测试通过。TB后续预审发现普通路由404误作单条不存在及Retry-After丢失，已派全新上下文 `/root/playground_history_status_fix` 修复，未作为完成状态交付。client main 已由其他任务推进至94a5a51（公告/Turnstile），最终候选须包含这些已提交改动；CMS公告任务38个路径尚在stage，本任务不修改其index。

最终 Client 候选位于独立 playground-final-20261110 worktree，基于94a5a51；已核验加入T3S的33文件媒体上传/钱包/批次协议及TBR的12文件HTTP语义修复，等待T3UI最终浏览器回归。TC-R正在修复合法无关空site.demoLabel使完整Playground被错误关闭的问题，保留162键严格校验。CMS最终候选采用公告seed后的schema5/v9与0020，lint/typecheck/build通过且完整test运行中；独立只读审查同一16文件摘要未发现P1/P2。最终门禁与push尚未完成。

Client v3独立审查确认3项P2：ASR/translation prompt与严格schema冲突；上传中修改参考未取消旧提交；停止轮被计完整而挤掉正常轮。已由全新上下文T3R/T2R2分别在独立worktree修复并集成。文本修复生产浏览器7/7、单测43、lint/typecheck通过；媒体修复新增组合/时序用例红绿通过，原UUID/owner/model/unmount/URL清理保持，最终组合验证及新独立复查进行中。CMS完整验证为604文件4547单测、39 API、102浏览器，覆盖率S93.07/B87.16/F95.79/L95.64且配置门禁通过；CMS独立审查同一16文件摘要未发现P1/P2。公告38项已由所属任务独立提交为bd7f3aa，与已验证seed逐字节一致；CMS候选已快进至该基准，本次只交付Playground增量，无需额外合入他人未提交代码。

恢复语义窄复查又确认捕获complete=true不能替代正常finishReason；新上下文修复仅一行产品判定，并补实际replayChat到hook的异常/正常回放与真实刷新回归。恢复异常仍保留20完整轮与原pending，两个GET恢复未增加POST。最终候选已集成该5文件增量并重新冻结，完整门禁及独立窄复查按此版本执行。

最终验收通过：Client370文件4409单测、28冒烟、附加开发30/生产30，覆盖率S87.02/B82.46/F86.81/L89.68且配置门禁通过；CMS604文件4547单测、39 API、102浏览器，覆盖率S93.07/B87.16/F95.79/L95.64及各配置门禁通过。v5独立窄复查无P1/P2，原其他源码摘要一致；Next MCP配置/会话/编译问题为空。完整结果与开发缓存处置见VERIFICATION。原公告已独立提交，无需合入他人未提交代码；协调者只提交显式自有路径，按授权快进main并push，不部署。
