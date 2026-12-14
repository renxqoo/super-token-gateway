# 模型详情整页布局恢复

## 目标与依据

用户确认模型详情整页的样式、布局与原版不一致。对照 `main@6ef18ea` 的 `src/app/models/[modelId]/model-detail-screen.tsx` 和 `src/modules/model-detail/`，API 迁移后的页面将原有宽版容器、页头操作组、三个标签页及左右栏改成了窄版纵向长页。既有功能断言不能识别这类视觉回归。

恢复原有页面呈现，继续使用已发布的 Payload 内容和 Core 报价、权限、执行及计费。用户随后明确要求厂商 Logo 由 CMS 配置，范围增加厂商媒体建模与公开 `developerLogo` 字段的前端接入；首页视觉、Core HTTP 契约、消息契约和前端持久化保持现有设计。

## 页面与模块边界

- 路由继续装配服务端公开内容、metadata 和 Studio；公开内容保留服务端输出。
- 详情模块负责页头、概览、接入内容和标签导航，客户端标签状态通过内容槽组合服务端区块。
- Studio 继续负责身份、密钥、执行、账单、上下文和本地历史，仅恢复聊天主栏与参数侧栏的呈现。
- 不恢复原版演示回应、静态模型关联、假价格或模拟停止/重试。关联模型仅允许使用真实发布列表；未发布的字段保持缺省。
- 厂商 Logo 由 Payload 厂商/媒体配置提供，列表、详情和相关模型卡消费公开接口返回的媒体，不按厂商名称维护前端图片映射。CMS 已核实原 `logo` 表示模型专属图像，模型原 `developer` 为文本；新增厂商集合与模型关系，由关系投影公开研发方名称，厂商媒体只维护一处。
- 此处厂商是模型研发方的公开品牌身份；实际调用渠道、供应商凭据、路由、价格和结算继续由 Core 管理。
- 模型 card/detail 新增必传、可为 `null` 的 `developerLogo`，资产形状与原 `logo` 一致：`{url,alt,width,height}`。两者独立验证并解析相对媒体地址，原 `logo` 保留模型专属语义。CMS 先发布扩展后的内容，再启用严格消费新字段的前端；UI 消息仍使用冻结的 v2/1006 键。
- 首页精选使用同一模型 card 的厂商资产；hero 的 providers/routingProviders 由所选模型关联厂商资产及当前语言 alt 投影，沿用原首页资产 DTO。厂商换图、改名和 alt 更新应进入相关模型与首页的发布 revision/generation，配置不保留多份独立厂商图片输入。

## 原版视觉约束

| 区域 | 约束 |
| --- | --- |
| 容器 | 最大 1280px；桌面横向 padding 32px，手机 20px；顶部 32/20px、底部 80/48px |
| 页头 | 面包屑、56px 标识、开发商小字及 38/30px 标题；收藏、API 接入与试用操作同组 |
| 标签 | 概览、API 接入、在线试用；底边选中态，面板顶部 32/24px |
| 概览 | 1024px 起左右布局，右侧计价与估算宽 288px、sticky top 96px，间距 32px |
| 规格 | 圆角边框定义列表，640px 起两列；来源和未知值保持真实 |
| 在线试用 | 1024px 起聊天在左、276px 参数栏在右，间距 24px；窄屏参数折叠置顶 |
| 相关模型 | 真实结果非空时显示，顶部留白与分隔线，768px 起三列 |
| 方向与焦点 | RTL 使用逻辑方向；标签支持箭头、Home/End、可见焦点及正确的 tabpanel 关联 |

1440px 视口下容器宽 1280px、起点 80px，内部内容起点 112px、宽 1216px；概览主栏 896px，试用聊天主栏 916px。820px 内容宽 756px；390/320px 内容宽 350/280px。这些期望独立来自原版样式，不从被测组件计算。

`#studio` 的现有入口、登录回跳和原版 `#playground` 链接均须可达。切换标签不卸载正在使用的 Studio，不重复提交请求。标签是原生锚点；服务端与 JavaScript 未就绪时保留全部区块可达，浏览器订阅真实 hash 与历史变化后才隐藏未选面板，并清理监听器。无 JavaScript 的公开内容与原生链接保持可用。第三标签按真实内容能力装配：文本试用或媒体任务历史，无对应能力时不提供入口。

## 验证计划与证据边界

先在缺陷实现上运行真实 Chromium 的容器、标签和栏位断言，保存失败与 trace，再验证修复。补充桌面、手机、RTL、键盘和 fragment 导航；现有 Studio 用例通过真实在线试用入口操作，保留全部对话、Key、执行 UUID、账单、历史恢复与请求数断言。

完成后运行 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 和完整 `bun run test:e2e --workers=1`；通过浏览器对照原版和真实本地服务。已有供应商调用证明保留，不为样式验收重复付费推理。实际结果、用例数、覆盖率和失败记录统一写入 [ACCEPTANCE.md](./ACCEPTANCE.md)。

`67c6c22` 的四门、211 条浏览器用例及 Actions `39869248910` 实际通过，属于本次布局修复前的基线，不能代替本次修复后的验证结果。

## 本轮缺陷与定向证据

- 整页布局：缺陷实现上新增真实 Chromium 回归 3/3 失败，日志 `/tmp/oneaster-detail-layout-before.log`，trace `/tmp/oneaster-detail-layout-before-traces/`。新增布局验收覆盖 1440/1024/820/390px、RTL、原生 fragment、无 JavaScript 和键盘，定向 10/10 通过，日志 `/tmp/oneaster-detail-layout-after.log`。几何期望按独立页面可用宽度扣除原生 scrollbar gutter，原始 padding、断点、栏宽和间距未放宽。
- 聊天滚动：固定高度恢复后的候选缺少原版跟随行为，浏览器新回复距底 8674px，原阈值要求小于 3px，日志 `/tmp/oneaster-studio-scroll-before.log`，trace `/tmp/oneaster-studio-scroll-before-trace/`。修复观察真实内容尺寸，距底 80px 内跟随，用户上翻时保留位置，切换会话恢复跟随并清理观察器。执行、UUID、账单和历史保留；运行详情在聊天区域下方展示。
- 厂商媒体：新增契约用例在旧解析器上 31/31 失败，日志 `/tmp/oneaster-developer-logo-before.log`，修复后通过。独立切片完整单测为 174 文件 / 2430 用例，日志 `/tmp/oneaster-developer-logo-unit-final.log`；它不代替最终集成门禁。
- Logo 与滚动专项最终 4/4，通过厂商/模型图像独立、真实 HTTP 200、图像解码、缺省及加载失败不混用图片、用户上翻后继续收到内容且不抢滚动、回到底部后恢复跟随及单一 POST/UUID，日志 `/tmp/oneaster-detail-scroll-logo-final.log`。这是 HTTP 测试服务证据，真实 CMS 图片另外核验。

## 测试迁移与失败记录

API-only 候选的 80 条定向浏览器用例为 79 通过、1 失败，日志 `/tmp/oneaster-detail-logo-browser.log`。失败定位使用 `article` role，但现有卡片的显式 role 是 `listitem`，尚未到图片或相关模型断言；按真实语义修正定位，产品未改变。相关模型从同厂商读取，Logo 用例改为在 Lyra 详情检查同厂商 Orion，未改变发布厂商、模型数量或筛选逻辑。

最后一轮 54 条定向用例为 53 通过、1 失败，日志 `/tmp/oneaster-detail-final-browser.log`。原历史用例把 Completed 限在聊天正文 region，而恢复原版布局后执行状态属于独立运行详情；页面已实际显示原 UUID、回复、Completed 和 Settled。断言移到 `#studio` 内唯一状态并增加 `historyIds[20]` 精确运行 ID，保留全部历史、21 次 POST 和打开旧记录只 GET 的断言，定向 1/1 通过，日志 `/tmp/oneaster-detail-history-layout-after.log`。没有把两次独立运行合称一次完整全绿；最终全集结果见 [ACCEPTANCE.md](./ACCEPTANCE.md)。

Studio 和媒体用例通过真实 `#studio` 入口进入标签；参数折叠时先执行展开操作。登录辅助函数同时严格核对 pathname、query 和 fragment，保留完整回跳。原 route children 的 `id` 断言迁到实际拥有锚点的详情 Tabs SSR 输出与无 JavaScript 浏览器用例；业务能力、Core modelId、404、metadata 断言保留。

首次集成完整 `bun run test:e2e --workers=1` 实际收集 225 条，终态为 216 通过、2 失败、7 条依赖发布用例未运行（4.2 分钟），日志 `/tmp/oneaster-final-r3-all-browser.log`，原始失败、trace 与 968 个运行输入 SHA 归档 `/tmp/oneaster-final-r3-first225-failures/`。此前四门通过，176 文件 / 2448 单测及 6 smoke 通过；这些不能替代后续最终候选的完整浏览器结果。

失败的语言切换旅程在 Studio 标签内直接操作隐藏概览的估算输入。仅增加真实的概览/试用标签导航，原参数、草稿、metadata、费用输入和 0 POST/私有 bundle 断言保留，额外复核回到试用后草稿仍在；独立旧代码 1 失败/1 通过，修后 2/2 通过，日志 `/tmp/oneaster-detail-language-before.log`、`/tmp/oneaster-detail-language-after.log`。

另一个样式用例仍要求 API 迁移后大按钮的 12px 圆角。用户要求恢复的原版复制按钮是 `size-8 rounded-md`；项目主题定义 `--radius:1rem`、`--radius-md:calc(var(--radius)*0.8)`。精确原版 `main@6ef18ea` 原生浏览器实测为 12.8px、32×32，收藏按钮为 10px、44×44，与候选一致；不按 Tailwind 默认 token 猜测值，也不为旧断言改变产品。最终样式断言按此原版独立基准迁移，保留并增强共享组件尺寸、圆角覆盖。

## 最终集成验证

两处测试迁移完成后，在运行输入与集成工作区逐字节一致的隔离 QA 重新执行全部四门和完整浏览器入口，全部通过：176 文件 / 2448 单测、6 smoke、225/225 浏览器（41 文件、3.6 分钟，无跳过或自动重试）。配置覆盖率 statements 92.95%、branches 91.44%、functions 91.37%、lines 95.14%，原门禁通过。968 个运行输入在门禁前后均未变化；日志 `/tmp/oneaster-final-r3b-{lint,typecheck,build,test,all-browser}.log` 和证明 `/tmp/oneaster-final-r3b-post-gates-input-proof.json`。真实 CMS 新厂商配置发布及浏览器联合验收尚待完成，与已通过的 HTTP 自动回归分别记录。

## 69cd168 远程记录

实际 CI 39877669668 在通过 2448 单测、6 smoke 后得到 216 浏览器通过、2 失败、7 条依赖未运行。详情对齐失败来自原生平滑滚动中两次异步坐标取样跨帧（101px 差），同帧截图的左右栏仍同顶；测试改成同一同步 DOM 读取，保留 276/916/24px 与 0.5px 精度，定向 10/10。文档历史失败来自尚未实际滚到 Response 时就返回，原生历史保留了 Request 位置；只增加既有 4px 精度的目标到达等待，定向文档 6/6。产品代码没有改变。两次独立诊断、原 trace、红绿日志与新完整验收的实际终态统一见 [ACCEPTANCE.md](./ACCEPTANCE.md)。

两项测试同步修正后，再次运行完整四门及完整浏览器集合，结果为 176 文件 / 2448 单测、6 smoke、225/225 浏览器（41 文件、3.8 分钟，无跳过或自动重试），全部 exit 0。Forward 后的实际 Response 几何与同帧左右栏坐标均在本次全集验到；配置覆盖率与 R3b 相同，原门禁通过。968 个运行输入在验证前后 root/QA 均无漂移，报告 `/tmp/oneaster-final-native-scroll-report.json`、证明 `/tmp/oneaster-final-native-scroll-post-gates-input-proof.json`、日志 `/tmp/oneaster-final-native-scroll-{lint,typecheck,build,test,all-browser}.log`。原本地 R3b 成功及 69cd168 远程失败均保留，不以本地结果替代新提交的远程验收。
