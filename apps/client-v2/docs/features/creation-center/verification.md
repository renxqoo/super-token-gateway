# 创作中心交付与验证记录

日期：2026-11-11。本记录对应 `main` 上的创作中心变更；用户已明确要求提交全部本任务改动并推送 `origin/main`。集成验证基准为 `5e93135`，包含另一项页脚社交链接提交；该工作得到保留。创作中心的审查基于 `1392c87` 上的隔离增量，集成后重新执行检查，运行时代码与检查快照一致。此次 Git 交付不涉及部署或可视化发布。

## 交付内容

- `/[locale]/create` 独立入口，支持图片、图生图、文字视频和图片视频；模型详情可进入；桌面、移动导航由 CMS 已发布菜单控制。
- 按参考图统一双栏、320px 配置列、独立滚动、固定估价和白色 Generate、分段模式、比例块、Prompt 计数及 Clear、就近 Undo、双列示例卡。
- 模板预览与完整受支持设置复用、任务快照、防重复提交、全部成果、恢复和个人历史；预览、历史、登录及转视频弹窗使用同一视觉体系。
- 复用既有 Playground、Core 鉴权/幂等/恢复和 AI SDK；图片通过 `generateImage`，视频观察通过 `experimental_generateVideo`，付费提交不自动重试。
- 已修复并回归：登录深链查询保留、同 Core ID 不同 slug 的实例隔离、原任务字段错误隔离、弃置未决意图后解锁，以及转视频弹窗的未决模型切换锁。

实现边界和验收见 [spec.md](spec.md)，全新上下文代理与尝试记录见 [tasks.md](tasks.md)。

## 最终集成检查

| 命令 | 实际结果 |
| --- | --- |
| `bun run lint` | 通过；架构、类型感知 oxlint 零错误警告，1485 文件格式检查通过 |
| `bun run typecheck` | 通过；Next 类型生成及两个 TypeScript 工程通过 |
| `bun run build` | 通过；Next.js 16.4.2 Turbopack 生产构建包含 `/[locale]/create` |
| `bun run test` | 339 测试文件、4091 用例全部通过；覆盖率门禁失败，因此命令退出 1，未自动进入 smoke |
| `bun run test:smoke` | 单独执行通过；development 12 例、production 12 例，共 24 例 |
| `bun run test:e2e e2e/creation-center.spec.ts e2e/playground-media.spec.ts` | 16 例通过，覆盖最终主目录创作中心与旧媒体流程 |

浏览器断言覆盖预览/做同款/Undo、冻结输入、单次付费提交、多结果、失败及恢复、首帧转视频模型锁、历史复用、登录返回、1440×900 和 1280×720 的独立滚动与 Generate 可见、390px RTL、Esc 与焦点恢复。

浏览器与服务端测试使用隔离的 CMS/Core 测试上游，没有进行真实付费生成。Next MCP 的编译问题和运行时错误均为空；额外 agent-browser React 树检查只返回 Root，未完成，不计为完整 next-dev-loop 通过。

## 覆盖率与已有门禁问题

| 范围 | Statements | Branches | Functions | Lines |
| --- | --- | --- | --- | --- |
| 最终集成实际覆盖率 | 83.75% | 79.77% | 82.84% | 86.21% |
| 干净起点 `1392c87` 基线 | 82.93% | 78.71% | 82.12% | 85.44% |

干净起点共 331 文件、4022 用例通过，但仍出现以下相同失败；这些价格文件及门槛未被本次修改：

| 文件/指标 | 实际值（基线与最终相同） | 配置要求 |
| --- | --- | --- |
| `src/modules/models/pricing/model-pricing-panel.tsx` branches | 75% | 85% |
| `src/modules/models/pricing/price-cell.tsx` statements | 78.26% | 90% |
| `src/modules/models/pricing/price-cell.tsx` lines | 80.48% | 90% |

`vitest.config.ts` 使用指定模块的 per-file/范围门禁，没有全仓统一最低值。总覆盖率提升不表示门禁通过；本次没有降低阈值、增加 skip 或修改价格模块来换取通过。完整 `bun run test` 仍未通过。

## 独立审查

两名全新只读代理独立核对需求行为与规范风险。需求行为路未确认问题；结构路证实转视频弹窗可在付费任务未决时切换模型的 P2 问题。修复前 3 个锁定回归因缺陷失败，修复后 4 文件 23 例和 4 个生产浏览器用例通过。

修复后的全新只读定向复核使用真实 ImageToVideo、VideoPlayground 和请求生命周期，3 文件 30 例通过，确认原问题闭合，无新增已证实问题。验证包含未决上传/提交、观察、停止等待、恢复及重新打开；完成或显式弃置才解锁，不新增执行协议或状态镜像。

## CMS/Core 就绪条件

运行时内容与语言仍来自 new-cms。可选 `creation` 消息契约位于 `src/i18n/message-contract/creation.json`，需要 CMS 按语言发布全部 15 个键：

`title`、`navigation`、`templates`、`useTemplate`、`undoTemplate`、`templateApplied`、`modelLocked`、`imageTitle`、`videoTitle`、`myCreations`、`configuration`、`clear`、`estimatedCost`、`textToImage`、`imageToImage`。

本地只提供冻结契约和测试值，没有线上英文兜底。缺消息时创作页显示现有内容不可用反馈，其他页面保持可用。站点桌面和移动导航由独立的 CMS `navigation-menus` 已发布菜单控制；隐藏创作项不影响直接访问创作页与模型页创作入口，重新启用并发布后无需修改客户端。`creation` 消息不控制导航显隐。示例、能力、报价、账户和执行依赖实际 CMS/Core 发布与配置。生产配置回读结果见下方复核记录。当前 CMS 没有标准化的示例输入参考图或分类字段，不把作品输出冒充输入参考，也不生成本地分类标签。

## 2026-11-11 创作可用性复核

浏览器复现了图片和视频各只有一个候选且缺少执行参数。CMS 发布的 `oneaster/nano-banana-pro` 和 `MiniMax-H3` 在当前 Core 目录均返回 404。通过 CMS CLI 修正了八个图片模型和 Seedance 2.0 的执行标识与绑定，九个模型在全部十一种语言中的九十九组配置回读匹配。Nano Banana 2.1、Seedance 2.5、MiniMax H3 存在既有在途草稿，本次保留其原状态。

CMS 已发布十一种语言各十五条创作文案，公开接口回读共一百六十五条完全匹配。模型修正后重新核对了全部文案与既有命名空间，本地中文首页、中文图片与视频创作页、英文图片创作页均返回 200 并渲染创作入口和工作台。

创作界面立即解释明确不可用或状态未确认的模型。明确不可用时禁用生成按钮并在提交入口阻断，状态未确认时允许刷新可用性。两条回归用例在修复前因缺少错误反馈失败，修复后通过。只读独立审查确认版本保护、不可用状态与付费提交边界。

本轮 lint、类型检查和标准 Turbopack 生产构建通过。340 个测试文件、4094 条用例通过，实际 statements、branches、functions、lines 覆盖率分别为 83.77%、79.9%、82.86%、86.21%。价格模块仍存在上表三项相同的基线覆盖率失败，完整 `bun run test` 因该门禁退出 1。单独执行开发与生产冒烟共 24 例、创作中心浏览器回归 8 例通过。

浏览器回归使用隔离的 CMS/Core 测试上游。真实 Core 目录及生产 CMS 内容已只读核对，本轮没有提交真实付费生成任务。客户端正式站的创作路由仍需随客户端版本部署。

## 界面证据

以下截图均使用测试发布内容，紫色图块是测试媒体：

- [桌面初始界面](../../../output/creation-center-1440-initial.png)
- [1280 界面](../../../output/creation-center-1280-initial.png)
- [模板预览](../../../output/creation-center-preview.png)
- [视频](../../../output/creation-center-video.png)
- [历史详情](../../../output/creation-center-history-detail.png)
- [图片转视频](../../../output/creation-center-image-to-video.png)
- [RTL 手机](../../../output/creation-center-rtl-mobile.png)

本任务创建的基线和实施隔离工作区已清理，源码与截图保留在 main；其他任务工作区未处理。运行时代码在最终检查后没有变化，所有本任务测试服务与浏览器均已退出。

## 2026-11-12 比例下拉与底栏完整显示

图片与文字视频创作的比例控件复用基础 Base UI Select，移除四列选择块。保留模型与分辨率选项、模板应用/撤销、草稿编辑通知和提交快照。分辨率变化导致比例失效时，下拉保持未选择并禁用生成，重新选择后恢复；比例控件按分辨率重建，避免组件库在选项变化时恢复初始比例。

底栏裁切在真实本地页面复现：1200×856 视口中，公告高 36px，工作台顶部为 116px，但旧高度只减去 80px 页头，Generate 底部位于 872px。修复后工作台底部为 856px，按钮底部为 836px。配置栏按实际顶部位置分配剩余视口，底栏不收缩且保留安全区，上方内容独立滚动。窄屏保持配置、示例纵向排列，配置栏仍限定在首屏剩余高度。ResizeObserver 与窗口监听在卸载时清理。

修复前的两条生产浏览器回归分别记录了 1023×600 操作区可见比例 0，以及公告场景可见比例 0.7293，均因完整可见性断言失败。对应日志为 `/tmp/oneaster-layout-before.log`、`/tmp/oneaster-layout-announcement-before.log`。比例下拉的模板回归在旧选择块实现中因缺少 combobox 失败；分辨率失效回归还证实并消除了组件库恢复初始比例的行为。

最终 `bun run lint`、`bun run typecheck`、`bun run build` 通过。`bun run test` 的 341 个文件、4096 条用例全部通过，实际 statements/branches/functions/lines 为 83.80% / 79.94% / 82.89% / 86.23%；命令仍因上表相同的价格模块三项既有覆盖率失败退出 1，未自动进入 smoke，未改动这些文件或阈值。定向组件验证 4 文件、15 例通过。

最终单独执行 `bun run test:smoke` 通过，development 与 production 各 12 例，共 24 例；`bun run test:e2e e2e/creation-center.spec.ts e2e/creation-layout.spec.ts e2e/public-media.spec.ts e2e/playground-media.spec.ts e2e/announcements.spec.ts` 通过，普通旅程 25 例、公告旅程 3 例，共 28 例。布局覆盖 1440×900、1280×720、1024×600、1023×600、768×600、390×844、844×390，验证底栏完整可见、配置滚动不移动底栏、公告关闭释放等量高度，以及下拉弹层关闭后的滚动稳定性。浏览器检查明确使用完整可见比例 1，不以部分露出视口视为通过。

独立只读审查未确认可行动问题，核对了高度测量、资源清理、草稿通知与分辨率失效处理。浏览器复核使用隔离 CMS/Core 与真实本地页面，没有提交真实付费生成。

界面证据：[真实公告页底栏](../../../output/creation-center-announcement-action-bar.png)、[比例下拉](../../../output/creation-center-aspect-dropdown.png)、[RTL 窄屏下拉](../../../output/creation-center-aspect-dropdown-rtl-mobile.png)。本轮代码保留在当前 main 工作区，未提交、推送或部署。

## 2026-11-12 模型选择面板

模型选择面板按本轮参考图重构为 40px 深色触发器和最多 768px 的多列面板。桌面三列、平板两列、手机单列，按发布顺序逐列展示；选项为 34px 紧凑行高，使用边框、当前项背景和勾选。Model 标签、灰色发布图标、信息图标与紫色/橙色标签分别对应参考图中的展示元素。

界面拆为 `CreationNavigation`、`ModelSelector`、触发器、选项，以及 `ModelMark`、`ModelBadges`、`ModelInformation`。原生模型 select 已移除；比例和其余参数沿用各自现有组件。服务端候选与当前深链模型分别投影发布名称、summary、模型/厂商图标和已发布 new/hot 标签；每类标签最多一条，标签文案来自 CMS，不以发布时间或 featured 推断 New/Hot。没有图标时使用发布名称首字符。候选列表继续分页，不新增 HTTP、缓存、持久化或 CMS 字段。

模型切换保留已提交的 kind/search/page，深链模型不在当前候选页时仍保留完整选中信息。任务锁定或查询范围变化时重建面板实例，关闭旧弹层并保留禁用约束；打开和切换面板不执行生成请求。简介通过图标悬停提示和选项可访问描述提供；Esc 恢复触发器焦点，键盘选择沿用 Base UI。

定向组件验证 5 文件、26 例通过，覆盖元数据来源、候选页外选中、当前选中标识、标签/简介、键盘选择、URL 保留、空结果和面板锁定。独立只读审查未确认可行动问题。最终 lint、类型检查和生产构建通过；全量 343 文件、4102 用例全部通过，实际 statements/branches/functions/lines 为 83.95% / 80.16% / 83.07% / 86.37%。完整 `bun run test` 仍因价格模块相同的三项既有覆盖率不足退出 1；本轮未修改价格实现或覆盖率门槛。

最终单独执行开发与生产冒烟各 12 例，共 24 例通过；`bun run test:e2e e2e/creation-model-selector.spec.ts e2e/creation-center.spec.ts e2e/creation-layout.spec.ts e2e/announcements.spec.ts` 普通旅程 17 例、公告旅程 3 例，共 20 例通过。覆盖三列真实几何位置、模型切换与 URL、无自动生成、任务锁定、RTL 单列无横向溢出、焦点恢复，以及原有底栏、模板、任务和历史流程。

真实本地发布内容已完成桌面与手机视觉核对：[桌面模型面板](../../../output/creation-model-selector-desktop.png)、[手机模型面板](../../../output/creation-model-selector-mobile.png)。模型名称、图标和标签按实际 CMS 内容展示，未复制参考图中的模型清单。本轮改动位于 main，未提交、推送或部署。

## 2026-11-12 统一媒体生成按钮

创作中心、模型详情媒体试用与转视频弹窗使用同一分段生成按钮。参考图采样的主色为 #d4ff02，清除区为 #819822，圆角 8px，至少 40px 高；逻辑起始侧是 40px 清除图标区，主区居中排列星光图标、Generate 和真实估价。独立估价行、原有白色生成按钮和箭头已移除。金额继续来自现有 Core 规格估价与 credits 格式化，未硬编码参考图的美元金额或改变计费换算。未知估价的发布提示也在按钮内完整显示。

保留检查、提交中、生成中、禁用、错误和恢复行为。清除始终是 type=button，生成始终通过原表单提交；创作生成中仍可清理下一稿，不能借此取消已提交任务。详情工作区的 Stop waiting 仍停止等待，不产生新的生成提交。费用以 bdi 隔离方向，按钮允许长文案换行，清除区随主区伸展，继续占用底栏独立空间。

旧实现下，创作费用、未知估价与提交中费用的三个目标行为用例因按钮内没有费用而失败，见 `/tmp/oneaster-generate-button-before.log`。最终定向组件验证 5 文件、35 例通过；新增按钮用例 6 例通过，包含费用可访问名称、清除不提交、真实估价、未知费用、检查/提交状态和停止等待。

最终 lint、类型检查与生产构建通过。全量 344 文件、4108 用例全部通过，实际 statements/branches/functions/lines 为 83.94% / 80.16% / 83.07% / 86.36%。完整 `bun run test` 仍因价格模块相同的三项既有覆盖率不足退出 1，未自动执行 smoke；价格实现、金额格式化和覆盖率门槛未被本轮修改。单独执行 `bun run test:smoke` 通过，development 与 production 各 12 例，共 24 例。

`bun run test:e2e e2e/creation-layout.spec.ts e2e/creation-center.spec.ts e2e/public-media.spec.ts e2e/playground-media.spec.ts e2e/announcements.spec.ts` 共 28 例通过，覆盖完整可见费用/清除区、七个窗口尺寸、RTL、各媒体入口、生成快照、锁定、历史和公告。

真实本地页面已核对 [桌面按钮](../../../output/creation-generate-button-desktop.png) 与 [手机按钮](../../../output/creation-generate-button-mobile.png)。390×844 下两段按钮均为 40px 高，费用和清除区完整可见且无横向溢出；清除仅清理草稿，未发起真实生成。代码保留在当前 main，未提交、推送或部署。
