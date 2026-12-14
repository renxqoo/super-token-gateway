# Playground client / CMS 实施规格

状态：本次前端与 CMS 范围已实现并通过隔离候选验收；生产部署及后端联调仍按下文边界执行。客户端基准 `70f66a16e024a81cf9a3d33bd7281a0acfa9f611`；只读 Gateway 基准 `7df4e8a151d9a2ae82ae141cae4fa5b356aefc2f`。任务与证据见 [TASK-PLAN.md](./TASK-PLAN.md)，验收入口见 [ACCEPTANCE.md](./ACCEPTANCE.md)。

## 授权与完成边界

用户最新授权为“go 代码你就不要改了，只是改 client 代码，cms 代码就好”。只修改 oneaster-client 与 oneaster-cms；oneaster-gateway 的 Go、插件、TS facade、协议、数据库和部署配置全部只读。本团队不实现新 Gateway 接口；媒体前端按 [API-CONTRACT.md](./API-CONTRACT.md) 拟定的 `/pg/generations`、`/pg/capabilities` 及首尾帧参数契约完整实现，由用户另行安排后端对齐。接口未部署不阻塞前端实现，运行时显示真实 unavailable；不新增 `/pg/token-budget` 或 client 预算 BFF。保持既有资金算法和原请求去重。用户已进一步授权：功能完成并通过检查后，将本次 client/CMS 改动合入各自 main 并 push；由协调者执行，不混入其他在途改动。不部署或建 issue。

交付详情页内文本、图片、视频和音频的可实施交互，产品内容来自 new-cms，身份、钱包、模型执行和任务来自现有 Core。发布说明不能创造执行能力；未配置、故障、未知、空结果各有真实反馈，禁止本地产品 mock 或假成功。首页视觉不在范围。

用户已确认“文本前端存储，图片、视频、语言[音频]获取后端的内容；如果后端没有实现，前端先实现，后端等他加上，再联调参数、接口”。文本本机持久化，媒体历史从后端权威读取；不以通用任务扫描或本机媒体历史替代。Playground 专属跨设备完整历史、归档/参考素材和尾帧的前端展示、BFF 与交互在本次实现；后端索引、存储、字段映射及上线由外部提供。最终须明确前端已验证与后端联调尚未完成，不宣称完整线上交付。

## 已核实依据与现有能力

- client：`src/modules/playground/{contract,publication,native-request,request-recovery}.ts`、`service/`、文本/媒体组件及邻近 `__test__/`、`e2e/playground.spec.ts`。
- Gateway：`router/playground-router.go`、`controller/{task,oneaster_playground_intent}.go`、`model/task.go`、`plugins/tasks/kie/plugin.js`、`oneaster/src/{user-activity,admin-management}.ts`。只读核对，不修改。
- `/oneaster/v1/tasks` 只接收 `page/size/platform/task_id/status/action/start_timestamp/end_timestamp`，其公共投影不提供 `properties`，不能传 model/kind/source 或假定可取得 prompt。
- 原生 `/api/task/self` 按认证 owner 筛选，分页 DTO 的 `properties` 包含 `input/origin_model_name/upstream_model_name`；无原生 model/kind/source 过滤。`IsPlayground` 位于私有字段，普通列表不能证明来源。本次不采用 native self 扫描来替代媒体历史契约，也不修改 facade 来补齐。
- 已知本人任务可读 `/pg/tasks/{id}`、`/pg/tasks/{id}/artifacts` 与相应认证 `/content`，已知视频可经现有 `/pg/videos` 协议读取。是否有产物取决于真实任务；`result_discarded` 不能显示为可取回。
- `/pg/requests/{id}`、`/pg/requests/by-intent` 是原请求恢复，保存正文最多 4 MiB、24 小时；去重 guard 独立保留。它们不是完整历史目录或同步媒体归档。
- `/pg/audio/speech`、`/pg/audio/transcriptions`、`/pg/audio/translations` 和 generic `/pg/tasks/kie` 已有钱包入口；具体模型、音频模式及合法字段仍须验证真实目录和 adapter 交集。
- KIE JSON 视频 adapter 现只映射单首帧，无尾帧输入；供应商捕获契约含尾帧不等于当前网关能执行。图片多参考沿真实模型协议与数量上限，不把视频单首帧限制套到图片。
- Next.js 16.4.2 安装文档 `01-app/01-getting-started/{05-server-and-client-components,15-route-handlers}.md` 是实现前的边界依据：IndexedDB 与交互在 client；凭证、认证、上游读取和媒体代理在 server-only；私有读取使用 `private, no-store`。

## 稳定验收条件

ID 保留原目标映射。“可实施”表示本次必须实施并验证，尚非已通过；“前端实施 / 后端待联调”表示消费者、BFF、交互及契约测试本次交付，真实后端能力尚待提供。条件能力只在真实发布和后端能力交集成立时开放；未知则关闭相关执行并说明原因。

| ID | 目标行为及本次范围 | 状态 |
| --- | --- | --- |
| PG-G01 | 四类工作区在详情页内展开；展开/收起保留草稿、结果和运行中的原意图。 | 可实施 |
| PG-G02 | 媒体桌面双区域，文本专用对话布局；窄屏堆叠，长代码/列表自身滚动，无页面横向溢出。 | 可实施 |
| PG-G03 | RTL、键盘、焦点、标签、错误关联、状态播报及原生播放可用；弹层支持 Escape、焦点约束和恢复。 | 可实施 |
| PG-G04 | 文案经现有 next-intl/CMS 消息发布；全部受支持语言具备契约键，金额/日期/数字沿统一规则。 | 可实施 |
| PG-G05 | 未登录可编辑，提交要求登录；取消登录保留草稿和焦点；恢复身份期间不执行；四类均用账号钱包，无手填 Key。 | 可实施 |
| PG-G06 | 能力、配置、上游错误、未知结果分别反馈并保留输入；无 mock，不自动把未知请求当新生成。 | 可实施 |
| PG-G07 | 已发布不可调用模型可填参考工作区，实际提交才行内拒绝；临时能力失败保留参考设置，恢复后等待用户提交；预览不开放执行。 | 可实施 |
| PG-G08 | CMS 默认值与预设重验；合法 false/0 保留，预设不自动生成；参数组合、时长秒数取真实协议与发布交集。 | 可实施 |
| PG-G09 | 服务端重验发布、精确模型和操作；绑定改变要求刷新；非法、越权、停用参数在上传/执行前拒绝。 | 可实施 |
| PG-G10 | Core 匹配费率仅作估算，缺费率明确未知；失效、权限、余额分别反馈；登录/充值不自动提交。 | 可实施 |
| PG-T01 | 系统提示词、温度、最大输出及支持的推理强度；移除 Top P、stop、频率/存在惩罚和 Seed，不发送不支持字段。 | 可实施 |
| PG-T02 | system 独立发送且保留原文；常用提示词仅填草稿；4096 为平台缺省，可靠 CMS 输出上限与原生限制共同约束，不能硬夹所有模型。 | 可实施 |
| PG-T03 | 常用 Markdown、列表、链接、代码块可读；整消息和代码块分别复制原文；危险 HTML/链接不可执行。 | 可实施 |
| PG-T04 | 可停止等待并保留已收到的内容；已提交的生成继续执行并可按原请求恢复。编辑重发、再生成、新会话明确触发，未收到完整结果的轮次保持待恢复。 | 可实施 |
| PG-T05 | 编辑后上下文截到该消息之前并替换其后分支；再生成替换目标最新回复；明确新生成才创建新 intent。 | 可实施 |
| PG-T06 | 真实 IndexedDB 按 issuer/账号/Core 调用模型 ID/会话隔离；保留最近 20 完整轮及独立 pending、草稿、system、设置；21 轮后滑动。 | 可实施 |
| PG-T07 | 本地保守估算结合真实 CMS context/output 与原生传输限制，预留输出和封装开销，整轮裁剪最早历史；system+当前仍超限则保留原文拒绝；不发收费总结。估算不保证精确 token 上限。 | 可实施；精确计数不在本次 |
| PG-T08 | 刷新/401/中断后按原 intent/request 恢复；只读查询不重复追加、不自动购买新回复；过期/未知明确显示。 | 可实施 |
| PG-T09 | 新会话有新 ID 和空对话；账号/模型/issuer 隔离，切换取消旧读，迟到结果不能覆盖。 | 可实施 |
| PG-I01 | 真能力下文生图/单多参考；选择/拖放/粘贴添加，预览/替换/删除；格式、数量、尺寸、大小先校验。 | 可实施 |
| PG-I02 | 引用顺序与出站一致；删除/替换无旧文件；不裁掉受支持多图，不向单图模型发送多图。 | 可实施 |
| PG-I03 | 当前结果仅显示最新意图的完整产物批次；旧任务迟到不覆盖，不把错误当图片。 | 可实施 |
| PG-I04 | 预览、下载、复用提示词和合法设置。复用生成图作为图片参考时只填草稿，失效素材显示提示。 | 可实施，限现有可取回资源 |
| PG-V01 | 真能力下文生/图生视频，图生首帧必填；按拟定 capability/参数实现尾帧、交换/替换/删除。未就绪则保留草稿，拒绝执行该能力，不暗传。 | 前端实施；尾帧后端待联调 |
| PG-V02 | 分辨率/比例/时长/音频等合法联动；切模式留草稿，失效值提示；由首帧决定比例时不发送比例。 | 可实施 |
| PG-V03 | 状态来自原任务；停止等待仅停本地观察，恢复/刷新查询原 ID，不宣称取消供应商、不重付。 | 可实施 |
| PG-V04 | 成功视频播放/下载；失败留输入，未知可恢复；播放错误与生成错误分开。 | 可实施，限真实可用产物 |
| PG-A01 | 按真实目录与 adapter 开放同步 TTS、异步音乐/语音、ASR/翻译；字段只用可验证契约，无能力关闭。 | 可实施，逐模式验证 |
| PG-A02 | 钱包和原 intent；无手填 Key；一次多首完整显示，各自播放/下载。 | 可实施 |
| PG-A03 | 合法音频按真实转写/翻译端点提交；文本可复制/下载，不伪装音频；失败留输入和原身份。历史按后端快照恢复，未就绪/过期明确反馈。 | 前端实施；历史输入后端待联调 |
| PG-A04 | 同步/异步音频历史统一从后端获取；停止/刷新/恢复不新建任务，错误分层。 | 前端实施；统一历史后端待联调 |
| PG-H01 | 媒体“示例”改“历史生成”，后端按本人+精确模型+类型+Playground 来源过滤后分页；消费拟定 generations，不退为通用任务或本机历史。 | 前端实施；后端待联调 |
| PG-H02 | 显示真实状态、时间、提示词摘要/可用预览；未登录/加载/真空/端点未就绪/读取失败/任务失败/过期/不可用分开，故障不变空成功。 | 前端实施；真实数据待联调 |
| PG-H03 | 详情恢复完整 prompt、合法设置和有效参考；过期素材保留角色/顺序与原因，重选后才执行；不可读明确反馈，不伪造快照。 | 前端实施；输入/素材后端待联调 |
| PG-H04 | 历史读取/翻页/下载/复用/刷新不生成、不预占、不结算；当前结果与历史分开，完成后刷新。 | 可实施 |
| PG-H05 | 同步图片/音频和异步统一持久索引/完整输入，重启后读取整批产物；前端消费统一契约，不把 replay 当完整历史。 | 前端实施；后端持久化/归档外部依赖 |
| PG-H06 | 按契约经认证 asset/artifact 内容端点读取输出/参考，处理期限/过期；原 guard 不重执行。 | 前端实施；归档/内容后端待联调 |
| PG-U01 | KIE PNG 上传；合法 JPEG/WebP 浏览器解码转换后校验尺寸/大小；伪造、损坏、转换失败先拒绝。 | 可实施 |
| PG-U02 | 消费真实 url/mime_type/尺寸/receipt/expires_in_seconds；服务端拒绝已过期凭证，并按 Gateway 给出的绝对到期时间和 BFF 按有效期计算的到期时间取较早值；不存可复用 receipt 到历史。 | 可实施 |
| PG-U03 | 取消/替换/删除/切模型账号/卸载取消读取、转换、上传、轮询和定时器，清理 URL；迟到任务不覆盖。 | 可实施 |
| PG-S01 | 所有读取按活跃认证 owner；不信浏览器 owner header；scope 绑 issuer；不越权读取。 | 可实施，复用真实认证入口 |
| PG-S02 | BFF 严格白名单投影；浏览器不见 upstream_model_name/private_data/凭证/receipt/上游 URL/原始响应；不记录隐私输入。 | 可实施 |
| PG-S03 | 复用既有 owner+intent 去重；并发/掉线/重启/本机保存失败不自动换 intent 重试，不篡改原生资金事实。 | 可实施的 client 保证；Gateway 不改动 |
| PG-S04 | SSR 不访问 IDB，无跨请求用户单例；存储失败提示并可内存继续，不跨账号降级；旧/坏 schema 隔离。 | 可实施 |

## 文本会话与上下文

IndexedDB 用结构化 `[issuer, owner_id, core_model_id, session_id]`，另存 scope 当前会话 ID；locale、CMS slug 和显示名不参与模型分区。记录 schema/revision、草稿、system、设置、最近完整 turns、独立 pending、原 intent/request 和原提交摘要。等待认证确认后才读对应 scope；读完重核 scope/revision。同 scope 多标签页用事务/revision 防止旧写覆盖，不存 access token、API Key 或可用 receipt。

完整轮次是一次用户输入加正常终止的助手回复；中断/失败/未知不补空助手、不算完整。停止后的 partial 在用户继续之前保持可见并可按原意图恢复；用户明确提交新问题时移除旧未完成轮，让最新 pending 占唯一未完成槽位，保全最近 20 个完整轮。旧未完成轮不作为历史上下文发送。最多保留 20 完整轮及 pending；第 21 完成时原子保存并删最早完整轮。新请求最多发送 19 旧完整轮加当前用户输入，system 独立；编辑/再生成裁掉旧分支，明确新操作才用新 intent，旧未决请求保留恢复标识。

本地估算必须明确是启发式估算，提供可测的保守余量，不能称为 Core 精确 token 计数或把 UTF-8 字节等同实际 token。使用已发布的真实 `contextWindowTokens`、`maxOutputTokens` 及已核实原生限制；unknown 不造模型上下文值。保留输出和协议封装估算后，从最早完整轮裁剪；system 和当前输入不可静默截断。单消息 20,000 字符、JSON 256 KiB 是独立传输防护，使用真实序列化大小验证。system+当前超已知预算或传输限制时阻断且留原文；未知模型上下文提示估算边界，上游仍作最终校验。不调用新预算 API，不收费总结。

401、刷新、断线、停止后的恢复只读原请求。成功恢复覆盖同一 pending，不重复追加；404/未知/过期保留原身份，不自动创建新 intent。明确“再生成/编辑后重发”才购买新结果；取消登录或恢复失败不触发生成。

## 媒体输入、输出与数据归属

复用 `src/modules/playground` 与现有 BFF；`index.ts` 仅客户端安全接口，`server.ts`/`.server.ts` 声明 server-only。页面只装配；业务校验、状态转换、文件处理独立可测。公共导出/目录拆分同步架构检查和引用；源文件不超过 400 行，不写代码注释。复用 shadcn/@base-ui，不新增平行架构。

图片参考使用真实有序文件/上传凭证协议，每图状态独立，生成前核对当前文件版本。KIE 上传 PNG，URL 和凭证配对验证并遵守返回期限。普通单首帧生成向 Core 发送 `input_reference`。Motion Control 和首尾帧模式还发送 `image_receipt`。尾帧使用 `last_frame_reference` 和 `last_frame_receipt`，只有 Core 明确支持且 CMS 发布允许时开放。

音频只使用现有钱包接口；标准 speech 与 transcriptions/translations 的文件、返回格式分别验证，generic KIE 按真实 adapter 接入。未证实的音乐/语音模型不从名字推断。图片/音乐等多产物完整保留当前批次；历史从后端读取完整产物，前端不负责后端归档；object URL 仅属当前浏览器生命周期。下载走授权内容代理，不能提供任意 URL 抓取器。

媒体浏览器只保留当前草稿、运行中 intent/request/task 标识与交互所需临时素材；不实现本机媒体历史库，不以本机输入补齐后端缺失历史。历史/参考按后端契约读取；不存可用 receipt/凭证，不把临时 provider URL 当永久素材。不能从本人内容端点恢复的文件须重选，不制造成功槽位。

CMS 只负责真实 UI 消息、系统提示词内容、发布参数/默认值/模式说明和现有上下文/输出数值。沿用 oneaster-ui.v11，增量可选 playground namespace；该 namespace 出现时完整严格验证，旧消息包不当作完整 Playground 契约。资源与 access 移除本地 copy，不以冻结消息作为生产 fallback。不得存用户历史、账号、钱包、执行状态或临时素材；不新增虚假能力开关。client 装配公开发布且在 BFF 重验真实执行交集。

## 媒体后端契约与前端交付

[API-CONTRACT.md](./API-CONTRACT.md) 是本次前端拟定、供用户安排后端联调的协议，明确请求/响应/错误、模型绑定、状态、产物和首尾帧。它不代表线上接口已存在，也不规定后端语言、表结构或资金实现。

client 完整实现 history 列表、详情、asset 内容 BFF，capabilities BFF/读取，首尾帧校验/上传/交互，以及对应契约 fixture、组件与浏览器验证。BFF 使用既有认证/模型发布绑定，把 modelSlug/locale/expectedModelId 转为精确 Core model；身份只来自认证，不由浏览器 owner 参数决定。上游凭证留 server，响应严格白名单；所有私有读取成功/错误均 private, no-store。不得透传 native properties/private_data/upstream_model_name 或任意 URL。

generation 后端先 owner/model/kind/source 过滤后分页；client 只消费后端游标，不扫描 legacy task 页补过滤。详情/内容每次重验身份和绑定；artifact URL 仅允许 API-CONTRACT 定义的同源受限路径，不做任意 URL 代理。当前结果与历史独立；完成后只读刷新历史，历史点击/复用仅填草稿。

未部署、501、路由 404、非预期响应、上游故障、401/403、单条资源 404、未就绪 409、过期 410 分别按契约反馈；列表端点故障绝不能返回空数组成功。能力读取失败是 unknown/unavailable，不伪装 capability=false；尾帧执行禁用并留草稿。后端返回有效 supports_last_frame=true 后才能正常联通；fixture 只证明消费者行为，不能自证生产 adapter 支持。

媒体前端实现不等待后端部署；端点真实可用性、完整归档、原生映射/来源过滤和跨设备结果由用户安排后端提供后联调。最终报告将 fixture/隔离契约验证与真实后端联调证据分开，不将未联调项说成线上完成。

## 外部依赖与完成声明

| 原目标 | 本次前端必须交付 | 由外部后端提供并待联调 |
| --- | --- | --- |
| PG-H01 Playground 专属分页 | 列表 BFF/资源/状态/翻页/严格模型绑定 | generations owner/model/kind/source 过滤、真实游标 |
| PG-H03/05、PG-A04 完整同步历史 | 统一列表/详情、整批产物、输入恢复、音频文本展示 | 同步/异步统一索引、完整输入/参考/输出存储与认证内容 |
| PG-H06 生命周期 | expiry/unavailable 反馈、授权代理/下载、过期重选 | 真实期限、内容存储/清理、原去重 guard 保留 |
| PG-V01 尾帧 | capabilities 消费、参考角色、交换/上传、请求校验、未就绪反馈 | capability、标准/KIE 尾帧字段映射及精确模型能力 |
| PG-A01 真实音频模式 | 逐模式验证钱包 UI/返回解析 | 当前目录/adapter 中可调用的确切模型与字段 |

文本本地估算不依赖新预算 API；媒体不引入 legacy 扫描或本机历史替代。验收分别报告已验证的 client/CMS 行为、真实后端联调和未满足外部条件。四门禁通过不等于外部依赖完成；具体数字由 TASK-PLAN 记录。
