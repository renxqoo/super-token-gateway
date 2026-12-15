# 浏览器交互验收

页面公开内容、语言配置和文档由 Payload HTTP 接口提供；身份、密钥、余额、用量、执行与计费由 Core HTTP 接口提供。自动回归的服务替身只存在于 `scripts/*-e2e` 与测试夹具中，不进入产品运行时。服务异常显示可恢复错误，不填充演示账户、价格、模型或生成结果。

本清单按用户流程验收，不以一个基础按钮的多个样式变体重复计数。测试文件存在不等于当前集成代码通过。每轮交付必须更新最后一列的实际结果和证据。

## 当前状态

R3 已恢复模型详情原版宽版容器、页头操作组、三个标签页及概览/在线试用左右栏，厂商 Logo 由 CMS 的独立 `developerLogo` 资产提供。设计、原版对照和先失败证据见 [MODEL-DETAIL-LAYOUT.md](./MODEL-DETAIL-LAYOUT.md)。

最终集成候选重新执行 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test`，全部 exit 0；lint 零错误、零警告，格式检查通过。单测 176 文件 / 2448 用例，development / production smoke 共 6/6。`vitest.config.ts` 配置范围内覆盖率为 statements 92.95%（6768/7281）、branches 91.44%（5470/5982）、functions 91.37%（1747/1912）、lines 95.14%（5997/6303），原门禁全部通过，不代表配置范围外的全仓覆盖率。日志 `/tmp/oneaster-final-native-scroll-{lint,typecheck,build,test}.log`。

最终完整 `bun run test:e2e --workers=1` 为 225/225，通过 41 文件（3.8 分钟），无失败、跳过或自动重试；普通 journeys、全部 7 条 publication-faults 及恢复构建完成，日志 `/tmp/oneaster-final-native-scroll-all-browser.log`。较 R2 新增整页布局 10、厂商 Logo 3、聊天滚动 1，共 14 条。225 包含 7 条原生 IndexedDB 仓储验证与 2 条测试装置诊断，不等于 225 个独立产品功能。

隔离 QA 与集成工作区 968 个运行时、测试、配置、脚本和 public 输入在验证前后逐字节一致，两边均无门禁期间漂移，证明 `/tmp/oneaster-final-native-scroll-post-gates-input-proof.json`。此次最终结果不覆盖首次 225 条失败历史。厂商 Logo 自动用例读取真实 HTTP 测试服务；真实 Payload 的新配置发布、公开 profile/资产和浏览器图像显示仍待联合验收，不能用替身结果宣称真实 CMS 已交付。远程 CI 与独立审查以本轮推送提交的实际终态为准，下方 R2 是历史基线。

### 69cd168 远程失败与浏览器同步修正

`69cd16829be372f80463ef56693a86af2d74c04a` 的 [Actions 39877669668](https://github.com/juyuanzhisuan/oneaster-client/actions/runs/39877669668) 实际失败：lint、typecheck、build、176 文件 / 2448 单测及 6 smoke 通过，浏览器为 216 通过、2 失败、7 条依赖发布用例未运行（7.5 分钟）。配置覆盖率与本轮本地相同。完整日志 `/tmp/oneaster-69cd168-ci.log`，上传成功的原始 trace 保存在 `/tmp/oneaster-69cd168-ci-artifacts/`。本地 225/225 不替代这个远程结果；这与前述本地首轮同计数的两项失败是不同执行、不同症状。

T3：详情左右栏两次异步 `boundingBox` 读取跨越原生平滑滚动，main 采样 279322–279372ms、parameters 采样 279372–279393ms，top 分别 439.59375/338.59375，差 101px；原始同帧截图显示两栏始终同顶。改为同一次同步 DOM 读取两个 rect，原 276px、916px、24px 和 0.5px 对齐精度全部保留。Next 浏览器定向 10/10，日志 `/tmp/oneaster-detail-layout-atomic-after.log`，独立 CI 证据 `/tmp/oneaster-detail-layout-atomic-ci-proof.json`。

T4：文档测试在 Response 的 hash/高亮即时反馈后约 25ms 返回，滚动尚在 Request 的 1819px；浏览器原生历史正确保存了未到达目标的位置。独立真实 Chromium 对照 `/tmp/oneaster-docs-anchor-c/history.log` 证实，立即返回后前进恢复 Request 位置，先实际到达 Response 再返回/前进则恢复 Response 位置和高亮。仅让既有几何 helper 接受目标 id，在 Response 点击后同样等待距原 96px offset 不超过 4px；原 aria-current、前进后退、Request 几何和手动滚动断言全部保留，不改变产品 scrollspy 或浏览器滚动。增加首次 Response 到达等待后的 Next 文档定向为 6/6，日志 `/tmp/oneaster-docs-history-arrival-after.log`；最终候选还在 Forward 后增加同精度的 Response 几何断言，验证前进确实恢复目标位置，完整重跑覆盖这个新增断言。两项均为测试同步修正，不新增产品缺陷计数。修正后的最终完整四门全部 exit 0，176 文件 / 2448 单测、6 smoke、225/225 浏览器（41 文件、3.8 分钟，无跳过或自动重试）；原子坐标及 Forward 几何断言均已执行。968 个运行输入在验收前后与集成工作区逐字节一致，双方零漂移。实际报告 `/tmp/oneaster-final-native-scroll-report.json` 与顶部 native-scroll 日志是当前本地结果；远程终态仍须对应后续推送的新提交验证。

## R2 已通过基线

R2 最终本地完整入口 `bun run test:e2e --workers=1` 为 211/211 通过，38 文件，3.2 分钟，1 worker，无跳过、无自动重试。普通 journeys 完成后执行全部 7 条 publication-faults；生产构建与恢复构建成功，exit 0，日志 `/tmp/oneaster-final-r2-all-browser.log`。实际收集 `/tmp/oneaster-final-r2-browser-list.log` 为 211 条 / 38 文件，`docs.spec.ts` 从 4 增为 6，其余文件数量不变。QA 与集成工作区 945 个运行时、测试和配置文件逐字节一致。本轮删除文档监听器的一次冗余滚动，保留原生导航及既有 4px 断言，新增两个真实浏览器回归；远程验收以对应提交的 Actions 终态为准，既有 CI 失败在历史段保留。
测试 HTTP 发布内容使用 1006 个消息键、五种显式语言及运行时 en-GB，标准模型列表 en5/zh4、首页精选 en3/zh2。测试数据只由 HTTP 测试服务提供，产品没有编译期演示内容或失败兜底。

R2 集成后的完整四门已通过：`bun run lint` 零错误/零警告、oxfmt 通过，`bun run typecheck` 与 `bun run build` 通过，日志 `/tmp/oneaster-final-r2-lint.log`、`/tmp/oneaster-final-r2-typecheck.log`、`/tmp/oneaster-final-r2-build.log`。`bun run test` 为 172 文件 / 2391 单元用例及 development / production 6/6 smoke，日志 `/tmp/oneaster-final-r2-test.log`；`vitest.config.ts` 匹配范围内覆盖率为 statements 92.93%（6673/7180）、branches 91.47%（5379/5880）、functions 91.43%（1718/1879）、lines 95.18%（5907/6206），全部配置门禁通过；不代表配置范围外的全仓覆盖率。完整浏览器 `/tmp/oneaster-final-r2-all-browser.log` 已完成 211/211，与下方 38 文件清单对应。
CI 的 Test 步骤执行 `bun run test` 和完整 `bun run test:e2e`，覆盖默认集合；当前配置在失败时保留 `test-results/` 七天，并排除隐藏文件。每个提交的远程 CI 状态以对应 Actions 结果为准，本地成功记录不代替远程结果。

`67c6c22851246d5c0ce3a6eb7bf13e862ca887c3` 的 [Actions 39869248910](https://github.com/juyuanzhisuan/oneaster-client/actions/runs/39869248910) 已实际完成并通过：lint、typecheck、build、172 文件 / 2391 单测、6 smoke 及 211 浏览器用例（7.6 分钟）。远程完整日志保存在 `/tmp/oneaster-67c6c22-ci.log`。该终态属于 R3 布局恢复前的可信基线，既有失败历史继续保留。

### 上一轮本地与远程结果

`f3a62b962e55008517e2568abead8477896bef0a` 提交前，T2 本地完整 `bun run test:e2e --workers=1` 为 209/209，38 文件，3.1 分钟，1 worker，无跳过、无自动重试；context window 第 199 条与全部 7 条 publication-faults 通过，生产构建与恢复构建成功，日志 `/tmp/oneaster-final-t2-all-browser.log`。T2 四门通过，完整 test 为 172 文件 / 2391 单测、6/6 smoke，配置覆盖率 statements 92.93%（6674/7181）、branches 91.47%（5379/5880）、functions 91.43%（1718/1879）、lines 95.18%（5908/6207）；日志 `/tmp/oneaster-final-t2-{lint,typecheck,build,test}.log`。这些是 R2 修复前的已通过本地结果。

该提交远程 CI `39865177851` 失败：172 文件 / 2391 单测、6 条 smoke 通过；209 条浏览器中 201 通过、1 失败、7 条依赖发布旅程未运行（7.4 分钟），日志 `/tmp/oneaster-f3a62b9-ci.log`。`docs.spec.ts` 既有锚点用例要求偏差小于 4px，实际持续为 23.25px；原阈值没有放宽。失败 trace 已保存 `/tmp/oneaster-f3a-ci-artifacts/docs-documentation-anchor--b7c0f-correct-section-highlighted-journeys/trace.zip`。该轮 Studio 旅程通过，文档滚动失败单列为 R2 产品问题。

`5c3c45e8619e6494e7be4585f73039b037ec172a` 提交前，本地 R1b 完整 `bun run test:e2e --workers=1` 为 209/209，38 文件，3.2 分钟，1 worker，无跳过、无自动重试；生产构建与恢复构建成功，日志 `/tmp/oneaster-final-r1b-all-browser.log`。完整 test 为 172 文件 / 2391 单测、6/6 smoke，配置覆盖率 statements 92.93%、branches 91.47%、functions 91.43%、lines 95.18%，门禁通过；日志 `/tmp/oneaster-final-r1b-test.log`。lint、typecheck、build 分别见 `/tmp/oneaster-final-r1b-lint.log`、`/tmp/oneaster-final-r1b-typecheck.log`、`/tmp/oneaster-final-r1b-build.log`。

该提交远程 CI `39862409174` 失败：172 文件 / 2391 单测、6 条 smoke 通过；209 条浏览器中 201 通过、1 失败、7 条依赖发布旅程未运行（6.9 分钟），日志 `/tmp/oneaster-5c3c45e-ci.log`。`studio.spec.ts` context window 用例的 Restore conversation 定位匹配两个相同 preview 的独立会话而触发 strict mode violation。失败 trace 已成功上传并下载到 `/tmp/oneaster-5c3-ci-artifacts/studio-context-window-send-db13f-al-history-remains-readable-journeys/trace.zip`，不能以本地 R1b 成功代替该轮 CI 失败。

`c6ff13e1c564b07a2ac9ba3a75c449e062261d3b` 提交前，本地标准入口 `bun run test:e2e` 为 207/207，38 文件，1.7 分钟，5 workers，无跳过、无自动重试。普通 journeys 全部完成后才执行串行 publication-faults，生产构建与恢复构建成功；日志 `/tmp/oneaster-final-c2-all-browser.log`。该轮已集成收藏返回和 Key 恢复两条审查回归。同期完整 test 为 171 文件 / 2389 单测、6/6 smoke，配置覆盖率 statements 92.92%、branches 91.47%、functions 91.37%、lines 95.16%；日志 `/tmp/oneaster-final-c2-test.log`。lint、typecheck、build 分别见 `/tmp/oneaster-final-c2-lint.log`、`/tmp/oneaster-final-c2-typecheck.log`、`/tmp/oneaster-final-c2-build.log`。

该提交首次全量远程 CI 未通过：171 文件 / 2389 单测、6 条冒烟通过；浏览器 199 通过、1 失败、7 条依赖发布旅程未运行。`models.spec.ts` 的任务筛选首个选择未生效，期望 1 张图片模型卡片而仍显示 5 张；日志 `/tmp/oneaster-c6ff13e-ci.log`、Actions run `39856173623`。此轮 trace 虽在 runner 生成，但未上传保存。该失败保留为实际验收记录；后续以受控延迟 JavaScript 确认水合重置选择的根因并修复，不能以此前本地成功替代远程失败。

R1 目录水合修复后的首轮完整 `bun run test:e2e --workers=1` 为 201 通过、1 失败、7 条依赖发布旅程未运行（3.3 分钟），日志 `/tmp/oneaster-final-r1-all-browser.log`。新增 models 9 条通过；失败为 `studio.spec.ts` 单页换账户用例未等待退出完成就硬导航，trace 保存于 `/tmp/oneaster-r1-studio-signout-failure/trace.zip`。该轮四门已通过（`/tmp/oneaster-final-r1-{lint,typecheck,build,test}.log`），但整体浏览器验收失败。退出同步修正后定向 1/1 通过，随后执行 R1b 完整四门和 209/209；首轮失败记录保留。

### 已通过的上一轮基线

`4b60e9f8c3d6afd4b340427ae4791066c6b24ed3` 的标准默认回归为 205/205，38 文件，1.4 分钟，日志 `/tmp/oneaster-api-harness-final205-all-browser.log`；当时源码、脚本、E2E 与配置和集成工作区逐文件 SHA 一致。该轮为两个审查回归加入前的历史基线，不代表当前新增用例的执行结果。同期 169 文件 / 2381 单元用例通过，配置覆盖率 statements 92.81%、branches 91.34%、functions 91.20%、lines 95.07%；日志 `/tmp/oneaster-api-harness-unified-unit.log`。严格 TLS 下 smoke 6/6 为 `/tmp/oneaster-api-harness-final-smoke.log`；四门其余日志为 `/tmp/oneaster-api-harness-final205-lint.log`、`/tmp/oneaster-api-harness-final205-typecheck.log`、`/tmp/oneaster-api-harness-final205-build.log`。

| 页面或边界 | 用户交互与异常路径 | 浏览器用例 | 当前集成状态 |
| --- | --- | --- | --- |
| 全站入口 | 旧 URL 定位语言、显式语言覆盖 Cookie、语言切换、刷新、前进后退、Router Cache、语言请求失败后继续导航 | `architecture-seo.spec.ts`、`locales.spec.ts`、`language-refresh.spec.ts` | 通过；SEO/语言 8 + 13 + 2；含 JS 未就绪时首次选择、真实发布语言与 RTL |
| 全站导航 | 桌面导航、移动菜单、Escape 关闭、焦点恢复、跨断点关闭、登录与账户入口、页脚链接、返回顶部 | `header.spec.ts`、`home.spec.ts`、`layout.spec.ts`、`focus-styles.spec.ts` | 通过；真实 Account 路由、Key Dialog 焦点/滚动锁与桌面/窄屏导航 |
| 首页视觉交互 | 能力卡轮播、前后控制、首次 SSR/延迟 hydration、原生滚动、视图切换、FAQ 键盘展开、后台暂停、减少动画、RTL、窄屏 | `home.spec.ts`、`home-entry.spec.ts`、`carousel-expansion.spec.ts`、`carousel-initialization.spec.ts`、`featured-models.spec.ts`、`locales.spec.ts` | 通过；首页 6、entry 2、轮播 2 + 3、精选 21，保留原布局与动画断言 |
| 首页账户展示 | CMS 发布的账户隐私空态、控制台导航；公开页面不显示个人密钥、余额、花费或伪造活动 | `home.spec.ts`、`payload-content.spec.ts` | 通过；只显示发布的隐私空态，没有本地账户或活动兜底 |
| 首页接口操作 | 首页显示并复制固定 API base URL，剪贴板成功与拒绝反馈；Core 报价和无报价不显示假零价 | `home-api-controls.spec.ts` | 覆盖英文和中文首页 |
| 首页模型卡 | CMS 精选模型、详情链接、新窗口隔离、键盘可访问、入场动画、响应式动作对齐 | `featured-models.spec.ts`、`model-detail.spec.ts` | 通过；中文精选 2、英文精选 3；媒体不是精选；Core 金额独立于 CMS 描述 |
| 模型广场 | 搜索与快捷键、开发商/任务/输入输出/能力/排序筛选、URL 同步、分页、返回保留条件、收藏刷新与跨标签同步、空态恢复 | `models.spec.ts`、`ssr.spec.ts`、`focus-styles.spec.ts` | 通过；models 9；快速筛选、AND 筛选、收藏 fact ID 与完整返回保留；详情取消收藏后返回无旧卡片；初始 JS 控件就绪前禁用，详情/分页保持原生链接 |
| 模型详情 | 直接访问、404、缺译、规格/来源/审核日期、复制 model ID、接入示例、返回筛选后的广场、新窗口安全、各断点 | `model-detail.spec.ts`、`payload-content.spec.ts`、`architecture-seo.spec.ts` | 通过；model-detail 15；含双语 8 个断点、剪贴板拒绝、无 JS 与原生 fragment 保留 catalog |
| 详情原版布局 | 1280px 容器、288/276px 侧栏、三个标签、五种桌面/窄屏/RTL 视口、键盘、无 JS、切换不丢草稿 | `model-detail-layout.spec.ts` | 通过；10 条；原版独立几何期望，保留 0 POST 与 fragment/历史断言 |
| CMS 厂商 Logo | 厂商与模型资产独立、相对 URL、真实 HTTP 图像解码、缺省与加载失败、首页/目录/详情/关联模型消费 | `model-developer-logo.spec.ts` | 通过；3 条 HTTP 测试服务旅程；真实 CMS 发布及浏览器联合验收待完成 |
| 聊天滚动 | 距底 80px 内跟随、用户上翻不抢位置、回到底部继续跟随、单一 POST/UUID | `studio-scroll.spec.ts` | 通过；1 条；缺陷距底 8674px 先红，原小于 3px 断言保持 |
| 模型计价 | Core 提供价格/限制/可用性，CMS 提供内容；无报价不显示假零价；超输出限制不提供假估算 | `model-detail.spec.ts`、`home-api-controls.spec.ts`、`payload-content.spec.ts` | 通过；明确 HTTP 合同 input100/output200 credits 每百万；1,000 输入 + 500 输出 = 0.2000 credits |
| 文本在线测试 | 身份恢复、Key 选择、发送、稳定意图 ID、防重复提交、轮询、部分输出、提交确认不确定时查询原 UUID、执行与计费分离 | `studio.spec.ts` | 通过；7 条主流程；不确定确认自动 GET 恢复，刷新不重复 POST；不泛称已验所有权限/预算拒绝 |
| 文本在线控件 | Key 分页/搜索清空/重新加载、刷新恢复时仅允许当前可见且已验证的 Key、参数重置、输出复制成功与拒绝、暂停/恢复观察、完成态 Check、Uncertain/Rejected 新会话取消/确认、运行历史分页/重载/关闭 | `studio-controls.spec.ts` | 通过；9 条；页外持久 Key 不隐式参与计费，重新显式选择后仅发一次 POST；Check 和历史选择仅 GET 原 UUID，显式确认新请求才创建新 UUID |
| 文本本地会话 UI | 刷新恢复、账户/issuer/模型隔离、切换模型、保守滑窗、快速切换保存、删除当前取消/确认并保留另一条、配额失败后清空内存草稿 | `studio.spec.ts`、`studio-controls.spec.ts`、`language-refresh.spec.ts` | 通过；保留原草稿/参数/刷新/零重复 POST 强断言；持久化全清见下一行 |
| 清空全部持久会话 | 当前账户跨两个模型的三条已持久草稿，取消后仍可恢复；确认后两个模型历史与草稿均为空，刷新保持且不创建付费请求 | `studio-clear-history.spec.ts` | 通过；1 条页面 UI 旅程；取消、确认、两模型刷新、0 Studio POST |
| 本地持久层边界 | 原生 IndexedDB UTF-8、原子版本冲突、账户/issuer/模型范围清除、LRU、配额、损坏数据与未来 schema 保护 | `studio-storage.spec.ts` | 通过；7 条原生 Chromium 仓储验证；版本竞争是同页两个 repository 实例，不称双标签 UI 或 TTL E2E |
| 图片与视频 | 既有私有任务历史、分页/前一页/选择、PNG 解码、状态与费用、资源加载错误、Stop 断开连接、503 刷新恢复、401 再登录、跨标签退出与换用户隔离 | `media-studio.spec.ts`、`media-recovery.spec.ts` | 通过；3 + 3；视频请求验证无 Referer/Cookie/Authorization，加载失败走错误反馈；Stop 关闭浏览器至测试 HTTP 资源连接。未声称实际 403/410 或供应商生成 |
| 文档 | CMS 原文 SSR、Landing/正式详情 canonical、章节锚点/滚动/历史、代码 Tab/Home/End、切换语言保留代码语言、精确复制、恶意 query 不插值、不执行 HTML | `docs.spec.ts`、`ssr.spec.ts`、`focus-styles.spec.ts`、`payload-content.spec.ts` | 通过；docs 6、SSR 2 与键盘 focus；原 4px 几何断言保留；深色代码复制文字对比度至少 4.5 |
| 登录与注册 | 字段校验、密码显隐、草稿/迟到响应、错误 Toast、可信入口 IP、密封 Cookie、刷新/过期、首次登录立即创建 Key、注册禁用 | `auth.spec.ts`、`auth-bff.spec.ts`、`auth-fast-login.spec.ts`、`http-ip.spec.ts` | 通过；11 + 7 + 1 + 1；注册按当前范围禁用，没有模拟注册成功 |
| 会话隔离 | 跨标签退出、失败退出重试、弹窗迟到响应、防伪 Origin、匿名 HTML/Flight 无私有数据、换账户清空密钥、401/503 清理门户与恢复 | `auth-isolation.spec.ts`、`console-recovery.spec.ts` | 通过；7 + 3；真实响应交付前捕获正文，保留安全正文/Cookie/私密门户/账户隔离断言 |
| 控制台概览 | 日期范围、快速切换只应用最新结果、汇总、Tooltip、UTC、RTL、侧边栏、移动导航与焦点 | `console-entry.spec.ts`、`console.spec.ts`、`core-usage-locale.spec.ts`、`locales.spec.ts` | 通过；entry 3、console 10、德语用量 1；日期按 UTC、数字按所选语言 |
| 控制台密钥 | 创建校验、模型权限、Credits、一次秘密复制/关闭、过滤/分页/刷新、撤销、失败与账户切换 | `console.spec.ts`、`auth-isolation.spec.ts`、`focus-styles.spec.ts`、`http-ip.spec.ts`、`money.spec.ts` | 通过；保留秘密/预算/撤销断言；批量测试准备走已捕获的真实 Server Action HTTP，不称多次 UI 创建 |
| 密钥列表与到期 | 精确模型过滤重置分页；Refresh 使用已应用条件、保留当前页且不应用草稿条件；非 UTC 浏览器提交精确 UTC 到期时间并刷新保留 | `console-key-controls.spec.ts` | 通过；2 条；POST 和 reload 的真实响应先读取后原样交付，原 ISO/UTC/SSR 断言不变 |
| 控制台用量 | UTC 日期、模型/执行/计费独立筛选、分页、总计独立于当前页、CSV 下载完整匹配、编码安全、窄屏表格访问 | `console.spec.ts`、`console-entry.spec.ts` | 通过；筛选/分页/完整 CSV 下载与精确 UTC 查询范围 |
| 钱包与流水 | 余额/冻结/可用值、刷新、账本分页、Credits 本地化；付款禁用时无虚假成功、订单或收据 | `console.spec.ts`、`focus-styles.spec.ts`、`http-ip.spec.ts`、`money.spec.ts` | 通过；money 5 与 console 钱包/流水；不保留模拟充值或假收据 |
| SEO 与 SSR | 正文与 metadata 同快照、真实 hreflang、正式文档 sitemap、草稿/缺译 404、私有页 noindex、无 JS 正文、并发隔离 | `architecture-seo.spec.ts`、`ssr.spec.ts`、`payload-content.spec.ts` | 通过；8 + 2 + 7；语言集合取实际发布，不输出未发布翻译 |
| Hydration 与注入 | 扩展属性不误报、正文 mismatch 仍可检测、script query 只做数据、无凭据泄露和运行时错误 | `hydration.spec.ts`、`html-hydration.spec.ts`、`docs.spec.ts`、`auth-bff.spec.ts` | 通过；1 + 3；公开和私有路由继续覆盖 |
| 发布故障 | 新语言无需重建、同请求固定快照、退休宽限/到期 409、上游失败不输出空列表或演示兜底、恢复后可导航 | `payload-content.spec.ts` | 通过；7 条串行故障旅程在普通 journeys 完成后执行；故障不污染并行用户旅程 |
| 浏览器资源诊断 | 默认与显式 context 的 stylesheet HTTP/传输失败附 URL/原因；导航取消单独识别；严格证书信任 | `browser-infrastructure.spec.ts`、`support/browser-fixture.ts` | 通过；2 条；Chromium 只许可 fixture SPKI，HTTP 客户端使用同一 fixture CA，ignoreHTTPSErrors 全部 false |
| 测试进程 | 取消构建/测试、TERM→KILL、子进程树清理、端口释放、只终止本装置、恢复构建、筛选不隐式全跑 | `scripts/content-e2e/__test__/process-lifecycle.test.ts` | 通过；8 条单测；筛选 --no-deps 与混合文件顺序隔离已实际进程验证，不计入浏览器总数 |

自动 HTTP 装置验证接口消费和页面行为；真实 Payload + Core + MiniMax 文本主流程及部署边界见 [真实服务验收](REAL-SERVICES.md)。图片/视频生成仍因 [后端 Issue #8](https://github.com/juyuanzhisuan/oneaster-backend/issues/8) 缺少提交能力而不可用；没有演示成功或假结果。原生仓储边界与页面点击分别记录，不将内部所有边界宣称为 UI 旅程。

## 最终用例清单

下列数量来自 R2 实际收集的 211 条 / 38 文件集合，并与完整执行 211/211 的通过结果对应。新增两个文档页面旅程，docs 从 4 增为 6，其余文件数量不变。总数包含 7 条原生 IndexedDB 仓储验证和 2 条浏览器装置诊断，不等于 211 个独立产品交互；各类证据范围见页面矩阵。

| 文件 | 通过数 |
| --- | --- |
| `architecture-seo.spec.ts` | 8 |
| `auth-bff.spec.ts` | 7 |
| `auth-fast-login.spec.ts` | 1 |
| `auth-isolation.spec.ts` | 7 |
| `auth.spec.ts` | 11 |
| `browser-infrastructure.spec.ts` | 2 |
| `carousel-expansion.spec.ts` | 2 |
| `carousel-initialization.spec.ts` | 3 |
| `catalog-cards.spec.ts` | 8 |
| `console-entry.spec.ts` | 3 |
| `console-key-controls.spec.ts` | 2 |
| `console-recovery.spec.ts` | 3 |
| `console.spec.ts` | 10 |
| `core-usage-locale.spec.ts` | 1 |
| `docs.spec.ts` | 6 |
| `featured-models.spec.ts` | 21 |
| `focus-styles.spec.ts` | 7 |
| `header.spec.ts` | 5 |
| `home-api-controls.spec.ts` | 5 |
| `home-entry.spec.ts` | 2 |
| `home.spec.ts` | 6 |
| `html-hydration.spec.ts` | 3 |
| `http-ip.spec.ts` | 1 |
| `hydration.spec.ts` | 1 |
| `language-refresh.spec.ts` | 2 |
| `layout.spec.ts` | 3 |
| `locales.spec.ts` | 13 |
| `media-recovery.spec.ts` | 3 |
| `media-studio.spec.ts` | 3 |
| `model-detail.spec.ts` | 15 |
| `models.spec.ts` | 9 |
| `money.spec.ts` | 5 |
| `payload-content.spec.ts` | 7 |
| `ssr.spec.ts` | 2 |
| `studio-clear-history.spec.ts` | 1 |
| `studio-controls.spec.ts` | 9 |
| `studio-storage.spec.ts` | 7 |
| `studio.spec.ts` | 7 |
| 合计 | 211 |

## 审查缺陷回归与证据边界

- 收藏返回：先在原实现运行新增回归，单测 1 失败 / 1 通过（`/tmp/oneaster-saved-return-unit-before.log`），真实 Next 浏览器弹窗内取消收藏后返回也失败（`/tmp/oneaster-saved-return-browser-before.log`），缺失应有的收藏空态。修复挂载时从本地收藏重新核对 URL，保留其余筛选并避免相同集合的多余导航；定向单测 11 文件 / 190 条通过（`/tmp/oneaster-saved-return-unit-after.log`），`models.spec.ts` 7/7 通过（`/tmp/oneaster-saved-return-browser-after.log`）。旧分页用例仅补齐其 Saved URL 所需的真实本地收藏前置条件，原分页、query、hash 与安全断言保留。
- 隐藏 Key 计费：原实现新增单测 4 失败 / 1 通过（`/tmp/oneaster-visible-key-unit-before.log`）；浏览器实际 UI 创建 21 个 Key，在第二页选择并保存草稿，刷新后下拉为空而 Run 仍启用，`toBeDisabled` 失败（`/tmp/oneaster-visible-key-browser-before.log`，trace `/tmp/oneaster-visible-key-before-trace/trace.zip`）。修复后 UI 与执行共用当前 Key 页面验证结果，pending、错误或页外 Key 都不触发隐藏的模型授权查询或执行。定向单测 18 文件 / 335 条通过（`/tmp/oneaster-visible-key-unit-coverage.log`），控件浏览器 9/9 通过（`/tmp/oneaster-visible-key-browser-after.log`）；新增回归还验证显式回到第二页选中可见 Key 后仅创建一次正确 Key 的请求。
- 上述两条修复已在 c6 本地 207/207 集合通过；R1 水合与退出测试同步修正后，R1b 本地完整 209/209 全部通过；首轮 201/1/7 和后续 5c 远程 201/1/7 的失败记录保留。没有跳过、重试、放宽断言或降低覆盖率门槛。当前单元覆盖率以上方 2391 条完整运行结果为准，定向覆盖率不替代完整结果。
- R1 目录水合：远程 CI 首个 Task 选择失败后，以生产 Next 和同源 `/_next/` JavaScript 响应闸门独立复现：旧 Task 在处理器可用前能选中 `image-generation`，放行脚本后值恢复为空，URL 未变化，列表仍为 5 条（`/tmp/oneaster-catalog-hydration-root-cause.log`）。新增两条 SSR 和两条页面回归都在旧实现失败，见 `/tmp/oneaster-catalog-hydration-unit-before.log`、`/tmp/oneaster-catalog-hydration-browser-before.log`。修复复用现有位置订阅的 `useSyncExternalStore` 服务端快照，派生水合就绪状态；搜索、六个筛选/排序、收藏和重置在处理器就绪前禁用，详情新窗口与分页仍保留完整原生链接。放行脚本后第一个 Task 操作保留 limit、重置 page 并显示单条真实过滤结果，两处空结果重置也恢复可用。定向 12 文件 / 192 单测及 models 9/9 单 worker 浏览器通过，见 `/tmp/oneaster-catalog-hydration-models-unit.log`、`/tmp/oneaster-catalog-hydration-browser-after.log`；没有固定等待、自动重试或扩大超时。

- R1 首轮测试同步：原 auth 审查者只读 trace 确认，失败是单页账号隔离用例点击退出后约 1.1ms 就调用 `page.goto`；当时仅显示 Signing out，尚未观察到 logout Action POST，测试没有等待退出完成。此轮未证明运行时跨账户隔离失败，也不是跨标签退出流程。仅在该用例 `signOutForTest` 后增加登录 URL 与 Core `logoutCount: 1, revoked: true` 完成断言，再继续原导航；全局 helper 保持触发语义，503 与 held-pending 流程不受影响。原 issuer 伪造 409、Sign in、不同账户空草稿和旧私密内容不存在等断言完整保留。定向 `/tmp/oneaster-r1-signout-after.log` 为 1/1 通过（6.4 秒）；首轮 201/1/7 仍作为失败历史保留；随后 R1b 完整四门及 209/209 已重新通过。

- T2 相同会话 preview：原 Studio 审查者独立核对 CI trace 与源码，确认共 3 次 POST，查看第一笔服务器历史只 GET 原 UUID；repository 按 `updatedAt` 降序，服务器副本在前，保存完整多轮对话的原会话在后。两个独立会话都截取首个 prompt 的相同 80 字符作为 preview，属于当前产品行为，未发现数据回归。测试待完成态和 Saved 后先断言两条匹配，再选择较旧完整会话；新增当前运行编号等于第三笔 `final.id` 的断言，原滑窗上下文、完整文本、草稿、刷新与 POST 数量为 3 的断言保留。此修正仅涉及测试定位，没有运行时变更。定向阶段新增 Completed 等待仍因广域定位匹配四个状态而失败（`/tmp/oneaster-t2-studio-context-after.log`）；随后将完成态等待限定为精确 Completed 的 status 元素，第二次定向标准入口 `/tmp/oneaster-t2-studio-context-after2.log` 为 1/1 通过（14.9 秒），恢复构建 exit 0。首次定向失败继续保留；完整 T2 浏览器随后 209/209 通过，context window 全文、草稿、刷新、当前 UUID 和三次 POST 断言均通过。

- R2 文档锚点：CI 在字体点击前已加载、文档坐标固定时，容器 `scrollTop` 仍从 1819 变为 1842；浏览器原生 smooth 与 `hashchange` 处理器的强制 instant 重复操作同一个滚动位置。原 C 审查者独立 DOM/CSS/font clone 只复现 2px 二次推进，该实验没有复现超过 4px 的原失败；真实生产 Next 在受控延迟同源 JavaScript 下，旧正式回归为 49.25px，因原 4px 断言失败，日志 `/tmp/oneaster-docs-anchor-v2-browser-before.log`，trace `/tmp/oneaster-docs-anchor-v2-browser-before/trace.zip`。候选仅删除冗余 `scrollIntoView`，独立 clone 验证 7/7，目标 top 95.75px、offset 96px。新增真实延迟水合、键盘/手动滚动及无 JavaScript 初始 fragment 旅程，原 4 条文档 E2E 与对齐阈值保留，并强化历史导航的几何断言。受控回归先确认原生滚动已开始再放行 JavaScript；新正式回归 docs 6/6（8.9 秒）及两次生产构建通过，日志 `/tmp/oneaster-docs-anchor-v2-browser-after.log`。单测先红 2 失败 / 1 通过、修复后 3 文件 / 20 用例通过，见 `/tmp/oneaster-docs-anchor-unit-before.log`、`/tmp/oneaster-docs-anchor-unit-after.log`。实现行为与回归范围见 [文档章节导航](DOCS-ANCHORS.md)；集成后完整 211/211 和四门已通过，clone 的 2px 仅用于说明重复滚动现象，未扩大为超过 4px 的原失败复现。
- 真实 CMS 文档 GUI 另行执行 Request → Response → Back，hash 与高亮同步，top 95.75px 对应 padding 96px、偏差 0.25px；截图 `/tmp/oneaster-real-browser-docs-anchor-final.png`，见 [真实服务验收](REAL-SERVICES.md)。该次没有新增供应商 POST，真实内容导航与测试 HTTP 夹具各自记录。

交付中的页面交互由上述矩阵逐项映射到浏览器流程。以下边界保持明确：

- 原生仓储测试验证同页 repository 实例的事务竞争、LRU、配额、损坏数据与 schema 保护；没有据此宣称跨标签 UI 冲突或 30 天 TTL 的页面端到端覆盖。页面的刷新、切换模型、账户隔离、保存/恢复、删除与跨模型全清另有真实 UI 旅程。
- HTTP 装置验证页面消费接口与用户操作；实际 Payload + Core + MiniMax 的文本登录、执行、输出、计费和刷新恢复由 [真实服务验收](REAL-SERVICES.md) 单列。发布语言的 ar/de/fr 属测试接口内容，当前真实 CMS 发布语言为 en/zh。
- 图片/视频页面的既有任务、分页、预览、错误、恢复与账户隔离已验证；资源错误不等同于实际供应商 403/410，测试连接关闭不等同于供应商取消生成。图片/视频提交缺失由后端 Issue #8 跟踪，不能报告完整生成流程已通过。
- 注册和在线充值按当前范围禁用，浏览器验证其禁用状态，没有成功注册、付款或虚构订单旅程。生产多副本故障切换与供应商可用性不由前端回归证明，后端高可用缺项见真实服务验收。

## 修复与阶段验证证据

- `/tmp/oneaster-api-harness-unit.log`：HTTP 严格契约 7 条、生命周期 8 条，共 15 条通过（959 消息键）。
- `/tmp/oneaster-api-harness-browser-initial.log`：旧 App 装配下 2 条通过、5 条失败、4 条因串行依赖未运行；错误包括首页未传入发布内容和文档仍是旧页面。该结果用于暴露尚未集成的页面，不能称为浏览器验收通过。
- 测试装置 HTTP 替身验证接口消费和交互；实际 Payload + Core + MiniMax 供应商浏览器旅程由集成负责人另行记录，不能混用两类证据。

- `/tmp/oneaster-api-harness-pages.log`：新 App production docs 4、SSR 2、home 6、architecture/SEO 7，共 19/19 通过（11.4 秒），构建与恢复构建成功。
- `/tmp/oneaster-api-harness-payload.log`：production 发布和故障旅程 7/7 通过（4.1 秒）。
- `/tmp/oneaster-api-harness-money.log`：production Credits 与付款禁用 5/5 通过（6.4 秒）。
- `/tmp/oneaster-api-harness-public-ui.log`：production 50 条中 48 通过；RTL model ID 缺少 `dir=ltr` 与 Core tooltip 未使用所选语言格式化 UTC 日期；产品随后修复，最终结果另记。没有删除这些有效断言。
- `/tmp/oneaster-api-harness-studio.log`：production Studio 6 条中 4 通过；另外 2 条暴露首次登录后创建 Key 弹窗被身份恢复重挂载清空的真实缺陷，由认证负责人修复后重跑。没有用等待或重试隐藏该问题。

- `/tmp/oneaster-api-harness-smoke.log`：959 消息契约下，development 文档 2 + 发布故障 1、production 文档 2 + 发布故障 1，共 6/6 通过；每次故障阶段都在正常旅程完成后独立运行。
- 公开页退出测试辅助代码按实际用户路径进入 Account 链接，再使用控制台 Personal account 菜单退出；没有直接调用退出接口或增加等待、重试来规避产品问题。随后认证修复后的跨账户旅程在统一默认回归中继续验证。

- `/tmp/oneaster-public-quotes-http.log`：9/9，包括匿名公共报价经真实 HTTP 被产品服务读取且无 Authorization/Cookie。
- `/tmp/oneaster-api-harness-studio-with-css-guard.log`：7/8，通过 6 个 Studio 旅程和 1 个资源诊断；剩余历史恢复用例使用了错误的列表预览标题。按实际快照标题定位后，下一轮 Studio 7/7 通过，未改新草稿、参数、刷新与零重复 POST 断言。
- `/tmp/oneaster-api-harness-model-runtime-browser.log`：60 条中 54 通过；包含全部 Studio 7、catalog-cards 8、language-refresh 2、locales 13。其余分别暴露测试契约差异和真实快速筛选竞态。
- `/tmp/oneaster-api-harness-runtime-second.log`：30 条中 28 通过，包含模型详情 15/15、搜索/报价与完整返回、docs focus/可读对比度；快速筛选竞态仍失败。滚动辅助代码随后修正到实际主内容区域。
- `/tmp/oneaster-api-harness-layout-auth.log`：15 条中 14 通过，layout 3/3、浏览器资源诊断 1/1；唯一失败为旧 320px 模型动作完整行布局，未删除或放宽。
- `/tmp/oneaster-api-harness-all-e2e-lint.log`：当前 E2E 全目录类型感知 oxlint 零错误、零警告。上述批次是 959 消息键和三文本模型快照；1006 消息与媒体模型加入后必须另记最终结果。

## 用例迁移依据

| 用例文件 | 已确认的接口或呈现变化与保留的有效断言 |
| --- | --- |
| `docs.spec.ts` | 文档由 Payload 发布完整原文；删除 query 动态插入模型的旧目标，保留精确复制、Tab/Home/End、语言跳转、hash、SSR、XSS。 |
| `payload-content.spec.ts` | 仅运行 CMS HTTP 模式；覆盖实际发布语言、快照固定、退休到期、真实页面和 sitemap 失败，禁止演示兜底。 |
| `architecture-seo.spec.ts`、`ssr.spec.ts` | 使用实际五个发布语言、正式文档路径与模型 slug，保留无 JS、并发隔离、Cookie/URL 优先级、noindex 与 Router Cache。 |
| `locales.spec.ts` | 语言选项来自当前发布集合，额外运行时 enGB 验证不重建；保留 RTL、窄屏、原文、UTC 日期与德语数字分组，不绑定旧 Tooltip 私有样式。 |
| `models.spec.ts` | `search/developer/sort` 为真实 CMS GET 协议；提交搜索使用 Enter，收藏存 CMS fact ID；保留快速筛选、分页、完整上下文返回、跨页签和注入防护。 |
| `model-detail.spec.ts` | 精确 CMS modelId 与真实 Core 报价，API access/试用为真实锚点链接，catalog 传完整 `/models?query#hash`；保留新窗口隔离、复制失败、双语多断点与 no JS。 |
| `catalog-cards.spec.ts` | 卡数量与字段来自 HTTP 发布模型，不再固定旧六个演示模型/美元价格；保留居中、完整文本、触点、键盘顺序、行对齐和 320px 防溢出。 |
| `featured-models.spec.ts`、`home.spec.ts` | 首页只显示 CMS 精选内容及账户隐私空态；保留既有视觉、轮播、原生滚动、动画清理、减少动画、真实导航与安全详情链接。 |
| `header.spec.ts`、`layout.spec.ts`、`focus-styles.spec.ts` | 已删除的 Status/演示 Sandbox 弹窗改为真实 Account 路由及 Core Key Dialog；焦点、Escape/按钮/遮罩关闭、恢复、锁滚、窄屏和代码可读性继续验证。 |
| `language-refresh.spec.ts` | 语言切换保留真实 Studio 草稿、参数、Core 报价估算与收藏，不再验证模拟回答；保留无重复提交和公开 bundle 隔离。 |
| `money.spec.ts` | Core Credits 预算使用点号协议及四位精度，展示按语言格式化；支付未开放时验证禁用和真实流水，删除模拟付款成功/假收据目标。 |
| `auth.spec.ts` | 仅迁移末尾公开模型动作至已发布 slug 和真实 Studio 链接；认证流程保持独立负责人实现，旧 320px 完整行断言仍保留。 |
| `browser-infrastructure.spec.ts` | 独立真实浏览器验证资源失败监测，故障注入仅作用测试专用 stylesheet 请求，不替换任何产品接口或内容。 |
| 其余既有 spec 的装置迁移 | 仅将 Playwright test 入口迁到共享 stylesheet guard，不改变已有交互断言、超时、跳过状态或重试次数。新增 Studio/媒体/密钥控件分别见页面矩阵。 |

- `/tmp/oneaster-api-harness-model-actions-320.log`：原 320px 布局断言先真实失败，产品为 API/Try 恢复窄屏整行后 1/1 通过（4.0 秒）；测试保留触点、完整行、无溢出与真实 Studio 跳转。

- `/tmp/oneaster-api-harness-private-and-storage.log`：46 条中 45 通过，含全部 native Chromium IndexedDB 7 条；`/tmp/oneaster-api-harness-console-recovery-retest.log` 将唯一正文读取时序问题修正后定向 1/1 通过（3.6 秒）。
- `/tmp/oneaster-css-transport-probe.log`：8 个 Chromium context 并发穿过相同 TLS proxy，200/200 无缓存 gzip stylesheet 成功且实际 computedStyle 正确，未复现稀有传输失败。该诊断不构成未经证实的代理修复。
- `/tmp/oneaster-api-harness-media-publication-red.log`：新媒体发布后真实 HTTP 回归 2 红，暴露首页混入非精选媒体、model-paths 硬编码可索引；修复后 `/tmp/oneaster-api-harness-media-publication-green.log` 为 17/17。
- `/tmp/oneaster-api-harness-1006-contract-browser.log`：1006 消息契约 + 全列表 en5/zh4 下，SEO 7、auth-isolation 7、language-refresh 2、catalog-cards 8，共 24/24 通过（27.6 秒）。
- `/tmp/oneaster-api-harness-language-hydration-behavior-red.log`：受控阻塞 Next JS 时原生选择器接受首次 ar 选择，JS 恢复后 URL 仍 en，真实浏览器先红；产品就绪状态修复后在最终竞态回归中通过。原无阻塞同流程另有 5/5 诊断记录，不能将重复执行当自动重试。
- `/tmp/oneaster-api-harness-final-race-regressions.log`：models 6 + SEO 8 共 14/14 通过（12.8 秒），含快速组合筛选、API 锚点后完整返回、首次语言操作与原有历史/SSR 断言。
- `/tmp/oneaster-api-harness-media-browser.log`：媒体完整 production 浏览器 3/3 通过（6.6 秒），包含测试 HTTP 资源请求不携带 Referer/凭据、加载错误反馈和 Stop 关闭连接证据；没有实际到期 HTTP 状态或真实供应商生成验收。
- `/tmp/oneaster-api-harness-959-full-unit.log` 曾因 QA 只同步部分产品源而出现旧配套测试 15 红；同步稳定配套后 `/tmp/oneaster-api-harness-paired-unit-regressions.log` 三文件 135/135 通过。该记录不替代最终全仓覆盖率门禁报告。

- `/tmp/oneaster-api-harness-all-browser.log`：首次统一全量 183 条为 174 过、2 红、7 条因依赖未运行。两条均保留：资源 guard 精确捕获稀有 CSS `ERR_TOO_MANY_RETRIES`；快速历史切换刷新后选回旧会话。不能将此前定向通过代替这一轮失败。
- `/tmp/oneaster-real-static-css-probe.log` 与 `/tmp/oneaster-real-static-css-pinned-probe.log`：实际生产 Next + TLS proxy 各 400 个 fresh context 页面，均成功；后者精确 fixture SPKI 许可、关闭 HTTPS 忽略后，NetLog 的 CERT_AUTHORITY_INVALID(-202) 从 12,831 降为 0。该对照确认消除证书错误循环，不能单凭它证明稀有 CSS 的唯一根因。
- `/tmp/oneaster-fixture-cert-trust-red.log`：未配 fixture 信任时，严格浏览器真实 `ERR_CERT_AUTHORITY_INVALID`；`/tmp/oneaster-fixture-cert-trust-strict-green.log` 增加精确 SPKI 与 API CA 后，基础设施 2 + auth-isolation 7 共 9/9 通过，全局证书忽略保持关闭。
- `/tmp/oneaster-fixture-cert-context-green.log`：基础设施 2、显式无 JS context SSR 2、媒体恢复 3，共 7/7 通过（11.2 秒）。
- `/tmp/oneaster-api-harness-home-quotes-browser.log`：首页/精选报价与所有布局动画 29/29 通过；报价用例随后移到独立 `home-api-controls.spec.ts`，保留原首页 spec。`/tmp/oneaster-api-harness-home-and-studio-final.log`：独立首页 API 5 + 第三轮修复后的 Studio 7，共 12/12 通过（20.6 秒），原刷新/参数/无重复 POST 断言保留。
- Studio 控件、持久全清与控制台密钥细项均已追加独立 spec；4b60 基线默认 205 条 / 38 文件全部通过，183 与两轮 204 仅为历史阶段证据；新增审查与水合回归后的 R1b 本地结果和后续 CI 失败见历史记录，R2 当前状态见顶部。

- `/tmp/oneaster-media-recovery-browser-final.log`：新增媒体 previous/503 恢复、401 再登录、跨标签退出与换账户 3/3 通过（5.5 秒）。第一次运行有 2 通过、1 因测试误将实际 `Log in` 按钮写成 `Sign in` 超时；按冻结 CMS 文案修正定位后，隐私移除、Cookie 清理和原账户恢复断言全部保留。

- `/tmp/oneaster-final-test-countdown-before.log` 暴露原认证测试使用真实时间断言精确 `60s`：慢于一秒时实际显示 `59s`。三个精确倒计时测试现固定 `Date.now`，原按钮、禁用、字段和业务断言全部保留；定向 `/tmp/oneaster-auth-countdown-clock-green.log` 为 7/7。该修正不改变产品倒计时、注册功能范围、等待上限或覆盖率门槛。

- `/tmp/oneaster-api-harness-final-all-browser.log`：统一 204 首轮为 196 通过、1 失败、7 条因依赖未运行；唯一失败是新增 Key expiry 用例在 Next 导航后读取已释放的 CDP 响应正文。原 trace 归档 `/tmp/oneaster-204-browser-failures/`，全部精确 UTC/ISO/SSR reload 断言保留，同源真实 `route.fetch` 先读正文再原样交付后定向 `/tmp/oneaster-key-expiry-body-capture-green.log` 为 2/2（4.6 秒）。
- `/tmp/oneaster-api-harness-final-all-browser-green.log`：第二轮 204 为 199 通过、1 失败、4 条串行依赖未运行；197 条普通 journeys 全部通过。失败为首页已接 Core 报价后遗留“未公布”4次旧目标。改为两张精选卡各精确 input100/output200 credits 每百万及 LTR 金额，模型链接/缺译/无演示断言保留；`/tmp/oneaster-published-core-home-price-green.log` 定向 7/7（7.1 秒）。原 trace 归档 `/tmp/oneaster-204-publication-failures/`。文件名中的 green 不代表该轮通过，结果以此处实际计数为准。
- `/tmp/oneaster-api-harness-final-smoke.log`：1006 消息合同及严格 TLS 信任下，development 文档 2 + 故障 1、production 文档 2 + 故障 1，共 6/6；生产构建和恢复构建成功。
- `/tmp/oneaster-studio-clear-history-browser.log`：新增持久化全清页面旅程 1/1；当前账户两模型三条草稿，取消后恢复、确认后两模型历史清空及刷新保留，Studio POST 为 0。
- `/tmp/oneaster-api-harness-final205-all-browser.log`：4b60 历史基线标准默认 205/205（1.4 分钟），38 文件，所有普通旅程和 7 条发布故障完成，exit 0，恢复生产构建成功；没有跳过、自动重试或资源 guard 异常。
- 4b60 基线完整 `bun run lint` / `bun run typecheck` / 独立 `bun run build` 全部 exit 0，含新增持久全清 spec；未更改门禁、跳过或重试设置。审查、水合与退出测试同步修正后的 R1b 四门和 209/209 保留为历史，R2 当前验收状态见顶部统一结果。
