# 创作中心串行实施任务

规格：[spec.md](spec.md)。初始版本为 `main`，T1 开始时工作区 clean；沿用 main；用户已追加授权提交本任务改动并推送 origin/main，不部署、发布工单或发布可视化。当前授权实现、T1–T3 与 T4 独立审查修复均已核验并集成；最终检查已完成，完整 test 受既有价格覆盖率门禁阻挡。

## 编排规则

按 T1 → T2 → T2a → T3 → T4 串行执行，协调者核验前序产物及实际检查后才派下一项。所有实现、修复和独立复查使用全新上下文代理；不得由已结束代理 follow-up 承担另一任务。每项默认初次执行加至多两次修复，出现同一阻塞且无新证据时停止盲重试并记录未完成项。

本仓库共享目录不能同时有两个写入者。若未来并行必须使用独立 worktree 并定义集成归属；本计划没有必须并行的任务。后续代理开始前必须重新读取 AGENTS、git status、本文以及前序核验记录，保留其他人的工作。

| 编号 | 交付与依赖 | 允许写入范围 | 完成判定 |
| --- | --- | --- | --- |
| T1 | 可实现规格与任务图，无前置 | 仅 `docs/features/creation-center/spec.md`、`tasks.md` | 源码事实、HTTP 边界、消息、生命周期冲突和验收均有依据；协调者核验 |
| T2 | Playground 创作呈现、预览/应用/撤销、冻结提交和任务卡；依赖 T1 核验 | `src/modules/playground/**`；必要的 `src/i18n/message-contract/creation.json`、`message-contract.ts` 与测试消息辅助；本规格/任务事实同步 | AC1–AC3 在公开组件入口可独立演示和测试；原详情模式行为保留；不需先上线新路由 |
| T2a | 用户追加要求：图片统一复用 AI SDK；依赖 T2 核验 | 现有 playground 服务端图片适配及相关测试、规格 | 使用已安装 generateImage，保留 Core HTTP/鉴权/幂等/媒体校验，多结果完整且 maxRetries 为 0 |
| T3 | CMS/Core 装配、独立路由、模型选择、导航、消息和浏览器集成；依赖 T2a 核验 | `src/modules/creation/**`、create 路由及相关 app 装配、共享 SiteFrame/导航、i18n 契约与测试资源、架构入口规则及测试、必要 models 公共类型、e2e fixture/spec、本文档 | AC1–AC5 经实际路由工作；故障不伪造内容；登录返回、窄屏和 RTL 可用；针对性 E2E 通过 |
| T4 | 全新只读独立审查、修复编排与最终集成门禁；依赖 T3 核验 | 审查者只读；修复另开新代理，只能修改已确认范围内文件；协调者可更新任务证据 | 审查发现已处理/明确留待外部；最终版本四项门禁及受影响 E2E 实际结果可核对 |

## T1：规格（已核验）

输入：用户已确认交互、视觉参考、AGENTS、package/test/architecture 配置、真实 playground/models/site/i18n 实现和安装版 Next 文档。

交付：两份本文档，明确当前模型示例和当前模型历史、不猜上游 HTTP、不以模拟状态与假价格补空缺。规格决定首版执行未完成时禁止切换 model/kind，但允许编辑下一稿的 prompt、设置与引用，防止 scope 卸载丢观察；这项实施约束由协调者核验。

验证：`git status --short` 初始 clean；核对真实导出、调用方和脚本。文档任务不运行 lint/typecheck/build/test，未采集用例数或覆盖率。

## T2：复用执行能力形成创作呈现

输入：spec 的模块所有权、AC1–AC3；现有 `image-playground.tsx`、`video-playground.tsx`、`media-workspace.tsx`、`media-request.ts`、`media-draft.tsx`、`media-results.tsx`、`settings-values.ts`、引用与历史实现。

实施结果：

1. 在现有 Image/VideoPlayground 公共入口加 `presentation?: 'detail' | 'creation'` 与 `renderNavigation?: (locked: boolean) => ReactNode`；原详情调用方保持默认 detail。locked 覆盖即时锁、pending、hasVideo/hasRecovery，T3 的客户端容器据此禁用模型/kind 控件。表单、能力、引用和执行协议只保留一个权威实现；拆文件满足 400 行限制，不新增第二条执行链。
2. 右侧以 CMS examples 为主，支持卡片预览、一次完整应用和一次撤销。将 prompt 与 image/video setting draft、operation、引用快照组织成可以原子应用/恢复的状态；受支持字段按当前能力完整应用，非法字段有 skipped 反馈，不自行推断参考输入。
3. 分开草稿准备取消与执行取消。创作模式编辑只取消历史复用、引用解码等草稿任务；请求继续使用冻结 model/prompt/options/files 快照。原详情模式的既有编辑取消行为不被无意改变。
4. Generate 在任何 await 前设置提交锁与 loading；任务卡立即置顶。提交/处理中/完成/失败与恢复来自真实执行；当前 pending 不能伪造为精确 queued。多成果在同一卡展示，禁止自动弹窗或覆盖下一稿。
5. 复用 receipt、intent、sessionStorage 恢复、身份隔离、上传与余额刷新；所有新增异步任务与 blob 有清理，账户切换不得渗透旧结果。活动任务下由公共接口通知容器锁定 model/kind。
6. 优先复用已有消息；缺失的 Undo 等语义定义最小独立 creation 契约和测试资源，不引入线上本地文案 fallback，不提高全站 namespace 必需性。向 T3 明确公开 props、消息键和依赖。

验收用例：

- 多个有效图片/视频设置与 prompt 同次应用，弹窗关闭、Generate 尚未调用；不支持参数显式反馈。
- 撤销恢复被替换的 prompt、模式、设置和引用；连续应用只撤销最近一步；后续编辑使旧撤销失效。
- 同 tick 双击/Enter 只创建一次执行；引用上传等待期间已经 loading；错误可见并解除可重试状态。
- 生成期间编辑 prompt/设置/引用、应用模板和撤销都不 abort 提交；收到结果仍属原快照，下一稿不被替换。
- 两个及以上图片成果全部出现且顺序正确；完成不打开 Dialog；失败、未知和恢复不隐式重发。
- 晚到旧草稿引用被丢弃；卸载清理对象 URL/观察；身份变化隔离私有结果；原详情模式回归通过。

验证：先运行受影响 Vitest 文件，例如 `bunx --bun vitest run src/modules/playground/__test__/media-batch.test.tsx`，再加入实际新增测试文件；必要时运行原 cancellation/history/recovery 用例。T2 交付前至少 lint、typecheck 和相关测试，四项集成门禁在最终集成版本执行；不得声称未运行覆盖率/浏览器验证通过。若触及 Next 代码，先读安装版相应文档。

回报：实际改动路径、公共接口示例、冻结快照及取消行为证据、执行命令与真实结果、剩余限制。代理不得提交/push。

## T3：真实装配并接通公开入口

输入：T2 经核验的公共接口与消息清单；spec 路由/data 契约；`modules/models/server`、`modules/playground/server`、`app/playground-publication.server.ts` 和现有 model-trial 装配事实。

实施结果：

1. 增加 creation 模块公开入口和服务端 reader；经现有 CMS readers 获取候选与当前模型 showcase，经 `readModelCatalog` 获取 Core 能力和 rates。CMS publication 与 catalog 能力取交集，身份 slug/modelId 校验遵循现有 trial；必要共享投影抽取时同步迁移调用方，不依赖 app 私有实现。
2. 增加 `/[locale]/create` route；验证 model/kind、解析异步 searchParams，按 spec 选默认模型、空态与错误。明确当前模型示例/个人历史范围，原执行入口 HTTP 继续工作，不创建假模板或全球 history 请求。
3. 模型/kind 选择更新真实 locale 路由；当前任务未终结时锁定该切换并使用正确 CMS 说明，下一稿其他字段仍可编辑。深链模型不受首批候选限制，列表分页/查询沿用已有能力。
4. 添加桌面与移动导航，SitePage 与 SiteFrame 正确处理 create；按可得 CMS 标签显示导航，缺失的创建 namespace 仅影响创建页。登录 returnTo 包含 model/kind；复用原登录保护、恢复和账户 headers。
5. metadata 使用真实已发布适用消息，首版 noindex；不假定 `publicPageMetadata('/create')` 已支持，不新增未定义 CMS endpoint。独立 server 公共入口同步架构 allowlist 与测试，不放宽边界。
6. 新增 route/service/组件与 `e2e/creation-center.spec.ts`，复用现有 publication/auth/Core fixture。模拟上游仅在测试装置，执行产品真实路由与真实投影；fixture 不能证明生产外部部署已经具备能力。

验收用例：

- 指定 image/video 模型深链、缺省模型、非法/重复参数、kind 冲突、未发布模型、无候选。
- CMS 有示例/成功空集/配置缺失/上游失败与 Core unavailable 各自保持真实反馈，未触发本地 demo；Core 价格不可用不显示 0 或虚构估价。
- 缺 creation 消息不破坏首页、模型列表或登录；有发布消息时导航和 Undo 正确显示；新命名空间与冻结契约校验一致。
- 未登录可浏览与编辑，点击生成进入登录，返回精确保留 model/kind；未登录不请求私有历史。
- 通过完整路由：预览 → 做同款 → 撤销 → Generate → 等待期间改下一稿 → 同卡全部成果；失败和恢复各一条。
- 1440 桌面、窄屏、已支持 RTL locale；键盘打开/关闭预览、焦点恢复、可达 Generate 和任务状态；首页既有布局回归不变。
- 历史按当前用户/model/kind 范围读取；过期引用明确要求补选；切换身份/卸载无晚到结果污染。

验证：相关 Vitest、`bun run test:e2e e2e/creation-center.spec.ts`、`bun run test:e2e e2e/playground-media.spec.ts`（按影响可使用 Playwright grep）；使用 next-dev-loop 技能核验运行时。完成后给协调者可复核的路由与截图/观察证据，不把编译替代浏览器行为。

回报：diff 路径、路由行为、实际消息发布依赖、测试数字及任何外部未就绪的证据。CMS 尚未发布真实新消息时，本地验收与真实发布就绪分开报告。

## T4：独立审查与最终核验

全新只读审查代理检查最终 diff 与 spec 验收对应关系，重点看提交锁时序、冻结参数/File、编辑取消语义、Undo 原子性、用户隔离、恢复幂等、多结果、私有媒体与内容来源。检查是否引入新协议猜测、错误消息 fallback、首页视觉变动或未清理资源。

协调者读取实际 diff 和证据；有发现则交全新修复代理，提供精确复现、当前文件、允许范围与原始验收。每次修复后先运行直接相关检查，再判断是否使既有门禁失效。

最终集成版本运行并记录：

- `bun run lint`：架构、类型感知 oxlint、oxfmt 零错误警告。
- `bun run typecheck`：Next typegen 与两个实际 TS 工程。
- `bun run build`：生产构建。
- `bun run test`：Vitest 覆盖率与开发/生产浏览器 smoke。
- `bun run test:e2e e2e/creation-center.spec.ts` 及最终版本受影响的既有媒体用例。

报告真实用例数、statements/branches/functions/lines、实际命中的阈值结果；保留现有 `vitest.config.ts` 口径，不弱化断言、skip 或调低门禁。外部部署未就绪、已有失败和未执行项分别说明证据与影响，不能把 fixture 通过当线上验收。

完成记录应包含 T1–T4 实际代理及尝试、最终分支/工作区状态、已核验/受阻/未执行项、实际变更路径和必要外部发布消息。用户已明确授权本任务提交并推送 main；不执行部署或可视化发布。

## 执行记录

- T1：`/root/creation_spec`，`fork_turns=none`，初次执行；两份文档已核对源码、公开接口和授权范围，已核验。
- T2：`/root/creation_workspace`，`fork_turns=none`，初次执行；基准 `1392c87` 加 T1 文档，已核验；协调者复验 7 文件 85 用例通过，代理 lint/typecheck 通过。
- 初始相关回归：2 文件 54 用例、4 文件 25 用例全部通过；未采集覆盖率。

- 后续要求：用户指定模型对接复用现有 AI SDK。源码确认文本使用 `streamText`、视频观察使用 `experimental_generateVideo`，图片尚为 Core 原生适配；新增串行 T2a，在原边界接入 `generateImage`，不更改 Core HTTP/计费幂等、不自动重试。

- 工作区出现非本任务页脚/社交链接在途修改；T2a/T3 将在隔离 worktree 串行实施，只集成明确本任务文件/补丁。原工作区在途修改保留。

- T2a：`/root/image_sdk`，`fork_turns=none`，初次执行；工作区 `/Users/wrr/work/oneaster-creation-center`（detached `1392c87` 加已核验 T2 补丁），只写 SDK 图片适配与相关测试。

- T2a 已核验：协调者读取 adapter/spec 并复验 5 文件 64 用例通过（新增 11 项）；代理 lint/typecheck/diff 检查通过。
- T3：`/root/creation_route`，`fork_turns=none`，初次执行；同一隔离 worktree，复用 T2 和 T2a，不与原工作区在途页脚修改共享写入。

- T3 初次执行被用户新消息中断，代理 `/root/creation_route` 已停止；隔离 worktree 未发现遗留开发/Playwright进程。已回报的生产创建页4例及创建+媒体12例、相关单测/lint/typecheck与Next MCP核验有通过证据；包含最后task-field修正的13例最终复跑未取得完成回报，仍需重验。
- 用户最新明确以所附 oneaster-template-studio 截图统一所有创作中心 UI；取消可视化发布。T3 第二次执行使用全新上下文，合并原功能验收和本次视觉统一，不执行 Sites/部署/发布。

- T3 第二次执行代理：`/root/creation_visual`，`fork_turns=none`，合并最新截图视觉统一与未完成的T3最终验证；只写隔离worktree。

- T3 第二次已核验并集成到 main 工作区：父协调读取实际组件/接口并查看桌面、预览、历史详情及图转视频截图；代理最终15例生产E2E通过，局部弹窗/历史复验通过，87单测与lint/typecheck通过。独立React树额外核验未完成（agent-browser只返回Root）；Next MCP编译/运行错误为空。
- 集成补丁 SHA256：`274dc9c438b10a7340c2dd4f675b586409496a2261158f73a704b2bf01ecc1c9`。主工作区与隔离源码仅3个既有共享文件含外部页脚工作差异，创作改动逐hunk合入，未覆盖其他修改。
- T4按code-review技能使用两名全新只读代理分别核对需求行为与结构规范；最终四项检查在main实际集成目录执行。

- T4 两路审查：`/root/review_behavior` 与 `/root/review_structure`，均 `fork_turns=none`、全新只读上下文、初次审查；对象为冻结T3隔离改动，对应已集成main创作代码。
- main集成版最终门禁：lint（1484文件格式/架构/oxlint零错误警告）与typecheck通过；build/test/E2E执行中。

- T4 需求行为路无确认发现（6文件52例通过）；结构路证实转视频popup未决时模型选择器未锁（旧组件问题在新create入口暴露，P2），审查者以mock fetch取得新paid POST与原signal abort证据/锁定断言红灯。修复代理`/root/fix_video_lock`，fork_turns=none，第一次修复，隔离worktree执行。
- main首轮完整检查：lint/typecheck/build通过；test单测338文件4087用例通过，但价格组件3项per-file覆盖率门禁失败，test:smoke因此未触发；单独执行smoke中，并在干净HEAD1392c87工作树核对覆盖率基线，不改价格模块或阈值。

- 干净HEAD1392c87基线test:unit同样因价格模块同三项per-file指标失败：model-pricing-panel branches75%<85%；price-cell statements78.26%/lines80.48%<90%。本次未修改这些文件或覆盖门槛。main首轮实际总覆盖S83.54/B79.58/F82.58/L86，基线S82.93/B78.71/F82.12/L85.44；总覆盖提升不代表门禁通过。
- main单独test:smoke通过：development12例、production12例，共24例；覆盖率失败导致bun run test未进入smoke，因此分开记录。

- T4修复1已核验并集成：`/root/fix_video_lock`，4文件，3条现版锁定红灯证据；最终新增4回归，相关23单测和4生产E2E通过。复用内部renderNavigation的锁，不新增HTTP/状态镜像。
- 独立定向复核：`/root/verify_video_lock`，fork_turns=none，只读；3文件30例通过，原P2闭合，无新确认问题，最终63源码SHA一致。
- 最终main集成版lint/typecheck/build再次通过；bun run test：339文件4091用例通过，总覆盖S83.75/B79.77/F82.84/L86.21，仍仅同三项基线价格门禁失败。最终smoke及针对性E2E正在复验。

- 最终main验证：lint（1485文件）/typecheck/build通过；339文件4091单测通过但同三项价格覆盖率门禁失败；手动smoke开发12+生产12通过；主目录creation+media最终16生产E2E通过。实际覆盖S83.75/B79.77/F82.84/L86.21。详见verification.md。
- 当前main HEAD为5e93135（另一项社交页脚提交），本任务没有执行commit/push。最终检查后运行时代码hash未变，仅完善本地规格与验证记录。

- 资源收口：本任务创建的基线与实施隔离worktree已在确认无未集成运行时代码后清理；65个交付文件已归档到本地临时证据目录，源码/截图保留main。未触碰其他任务worktree。最终检查快照至交付运行时代码无变化，服务与浏览器进程已退出。

- Git交付授权：用户明确要求开发完成后合并main、提交未提交代码并必须push。本轮核对65个交付文件与已验证快照完全一致、无额外在途文件；origin/main与本地main起点一致。仅文档更新交付授权说明，既有价格覆盖率门禁失败继续如实记录，按授权提交并推送。
