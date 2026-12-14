# 新网关客户端验证记录（2026-11-04）

本地分支：`codex/new-gateway-client-integration`。客户端起点：`ed0be294424a9d52e19fa7e3ec8ea5e5da8be1a5`；迁移运行时代码基线：`e275592`；本轮补齐固定缓存表达式的公开输入／输出报价，以及 NOWPayments 原生币种代码能力解析。网关联合验收版本：`c40c8b4cc29bef6b7df27f9b7c7e9128096f1530`（已合并 PR #34）。

## 验证结果

最终四项门禁通过 SSH 在 M6 Mac mini 的独立工作目录执行，使用锁定 Bun 1.4.4，依赖及覆盖率阈值保持不变。此前的生产／开发定向浏览器及独立审阅记录继续保留其适用范围。

| 检查 | 最终结果 |
| --- | --- |
| `bun run lint` | 通过；完整架构、类型感知检查及格式检查，1448 个格式检查文件 |
| `bun run typecheck` | 通过；客户端与 deploy 两个 TypeScript 项目 |
| `bun run build` | Next.js 生产构建通过 |
| `bun run test` | 374 文件、4331 测试通过；开发／生产各 13 项浏览器冒烟通过 |
| 生产定向浏览器 | 37/37 通过：28 项认证、9 项账号／Key／钱包／模拟支付／文字与媒体 BFF |
| 开发定向浏览器 | 冷缓存独立运行 9/9 通过 |
| P0 最终定向浏览器（M6） | 58/58 通过，覆盖账号、Key、钱包、日志读取、CMS 模型／报价与模拟支付；CSV 暂停 |
| 独立审阅 | 完整分支审阅及一批修正的独立复核均通过，无剩余问题 |

全量统计的覆盖率：Statements 91.73%、Branches 87.36%、Functions 92.95%、Lines 94.02%。`vitest.config.ts` 配置的指定文件／模块门禁全部通过；以上统计不表示未配置全仓阈值的范围存在额外门禁。

定向生产命令：

```sh
ONEASTER_E2E_MODE=production bun run test:e2e e2e/gateway-client.spec.ts e2e/gateway-media.spec.ts e2e/auth-validation.spec.ts e2e/auth-bff.spec.ts e2e/auth-isolation.spec.ts --workers=2
```

定向开发命令：

```sh
ONEASTER_E2E_MODE=development bun run test:e2e e2e/gateway-client.spec.ts e2e/gateway-media.spec.ts --workers=2
```

动态端口测试期间，复用生成的 Next 开发缓存出现连续热刷新，导致一次定向运行中断；该运行不计为通过。停止本任务测试进程、移开 `.next/e2e/dev` 生成缓存后，无代码变动的冷缓存独立运行通过。相关诊断缓存与失败日志保留在本机 output 目录。

## 修正与证据

独立复核修正了详情 query 路径、刷新成功后身份读取暂时失败时的 Cookie 保存、原生 issuer 身份隔离、消费日志范围及部署配置依赖闭包。最终审阅还发现并修正生成请求误用登录短超时：认证仍最多 10 秒，文字完整流及媒体提交管线最多 600 秒，浏览器媒体提交最多 630 秒。普通查询保持短超时；取消、有限等待和不自动付费重试保持有效。

长响应回归通过实际认证配置取得的 access，用确定性计时验证超过 10 秒的文字、超过 60 秒的图片、PNG 引用多阶段管线、执行截止边界和取消清理。CSV 用真实回环响应经过生产导出 reader 验证 BOM 与记录；HTTP 200 `success:false` 登录被拒绝。最终修正覆盖 22 项直接测试及 935 项相关测试，修正前失败、修正后通过的证据已保存。

桌面 1440px 和手机 390px 截图经查看，公开模型详情继续显示原有 `PlaygroundPlaceholder`；没有挂载新试用面板或改变布局／样式。文字和媒体验收使用登录浏览器向同源 BFF 请求，并结合已有模块测试。

## 对接与发布边界

接口矩阵、可选 Key 额度与模型范围、管理员展示名称、净到账积分、配置和缺失能力见 [客户端对接](client-integration.md)；媒体协议见 [媒体契约](media-client.md)。测试 CMS 曾发布三款 Claude 的真实 `model_name` 绑定及 11 种语言的对应文案；消息资源和同步流程见 [当前消息交接](../contracts/ui-message-handoff.md)。客户端不会自动修改 CMS；其他内容模型没有配置执行绑定时保持不可用。

本任务使用独立合成供应商／商户响应、真实 Next BFF 和浏览器；没有调用真实付费模型或真实支付。已通过 SSH 发布独立测试前端、独立测试 CMS 和 PR #34 TS facade；正式入口未切换。CMS 使用独立 PostgreSQL 库和仓库发布内容快照，没有导入旧账号、钱包或支付数据。真实 SMTP、MFA、正式商户与供应商仍属于其他发布验收项。

本机原始日志、截图与审阅记录保存在 `/Users/jax/Documents/q4/output/oneaster-client-gateway-acceptance-2026-11-04` 及同级 `client-gateway-*-final-2026-11-04.log`；这些本机产物不属于仓库发布内容。

## CMS 联合验收

测试入口：<https://client-test.47.236.107.192.sslip.io/en/login>。旧 CMS 缺少 `tags` 的问题通过独立部署 CMS main `394f5851eaf313b8cd2ea4ec4cdc185e4d3bfc7b` 解决；使用既有标签 schema／projection，没有修改前端数组校验或伪造标签。首页、42 个公开内容模型及三款 Claude 详情已恢复。标签定义存在但尚未分配时，CMS 正确发布空数组。

CMS 三组 PostgreSQL 契约测试 7/7 通过。三款 Claude 的绑定名称逐一匹配新网关实际目录；CMS SDK 示例使用独立 `/v1` 地址 `https://gateway-client-test.47.236.107.192.sslip.io/v1`。Key 页原测试地址 `https://api.oneaster.ai/gateway-test/v1` 继续有效。

现场详情发现固定缓存表达式使报价为空。新增回归在修复前有 4 项失败；修复后 140 项公开目录相关测试通过，最终完整门禁见上表。只读取 `p`／`c` 固定价格并严格校验可选 `cr`／`cc`／`cc1h`／`cc12h` 项及默认分组倍率；不求值、不采样复杂表达式、不改变管理员售价。现有 UI 只展示基础输入／输出费率，不新增缓存价布局。

真实浏览器登录、Key 查询和选填提示、用量及支付历史只读查询完成；现场没有创建 Key、付款或推理请求。PR #34 上线后本人趋势 200、普通用户管理员趋势 403、匿名趋势 401，响应禁止缓存且明确不是钱包账本。WorkBuddy 新网关实测由所有者确认通过，不是本次自动化复测结果。

媒体 CMS profiles 的旧 `/v1/tasks` 示例不适用于新网关标准协议；本次没有为它们启用虚构执行绑定。现有详情试用占位保持不变。原 SDK 文本仍包含旧 Core 的意图 ID 提示；新原生推理不承诺按该头去重，超时或未知结果不得自动重发。正式开放其他模型前按 [媒体契约](media-client.md) 核对绑定与示例。

## 本轮处理决定及误判代价

按作出顺序保留全部协调记录：

- Ruling: native worktree tool rejected child repo sourceRoot because workspace root is q4 — manual external git worktrees used for mandatory physical isolation, no shared source edits. Cost if wrong: manual checkout paths need separate attachment/cleanup rather than automatic app management.
- Ruling（早期记录，已被本轮授权更新）: 当时没有推送指令，分支仅留本地。本轮所有者要求联合验收并合并代码，已授权推送和合并；独立测试发布不等于正式切换。
- Ruling: published model detail intentionally uses PlaygroundPlaceholder on main; user authorized interface changes only — preserve page assembly and validate existing Studio/media BFF in authenticated browser fetch. Cost if wrong: users wanting an active trial panel still need a separately authorized UI integration.


## 扩展浏览器回归与 P1 暂停

补充全量浏览器运行初始结果为 274 通过、156 失败、19 未运行；不是全量通过。为区分迁移与已有问题，在 M6 独立目录使用客户端起点 main 做对照，结果为 315 通过、105 失败、19 未运行。该对照仅将测试 harness 已失效的 `/docs` 就绪探针替换为现有 `/health/live`，应用代码保持 main 原样；不据此宣称 main 原始测试入口通过。

迁移造成的旧契约断言已按原生 Key、未知账本／执行字段、两位展示、实际净到账、模型与币种能力修正。公开价格 fixture 明确配置原生固定报价，未采样条件价格或补造分辨率／标准价。本轮最终 P0 定向 58/58 通过，完整四项门禁通过；未再次执行所有旧浏览器用例，也没有添加 skip、降低覆盖率或修改 CI 门禁。旧浏览器仍有等待当前 main 试用占位不存在的控件及其他 UI 断言失败，属于后续回归维护范围。

所有者已将 CSV 导出移到 P1 并暂停。两项导出浏览器用例仍返回 400，已发现旧 UUID issuer 与原生 URL issuer 的校验差异；修复草稿已独立保存，不计作完成、不随 P0 合并。后端 CSV 已实现，客户端导出未验收通过。

客户端 GitHub CI 尚未执行：Actions 明确提示账号付款／spending limit 阻止 job 启动，step 列表为空。M6 原门禁通过可作为本轮本地证据，不能声称云端 CI 通过。

现场充值能力接口 HTTP 200 返回八个币种代码；旧对象 parser 曾使充值表单不可用。回归修复前 3 项失败，修复后付款／钱包相关 61 项定向通过；保留未知币种、重复选项及旧对象的拒绝。未发起真实付款或推理。

## 合并后 CMS 公共接口验收

PR #15 合并后的 main `355e4cbf3567ec1fede58a6c3fb696163f61420d` 包含首页和目录的其他已提交更新。该完整 main 在 M6 的四项门禁与 58 项 P0 浏览器用例通过，但真实 CMS 核对发现它新增消费了尚未提供的 `/v1/public/hero-slides`、`includeHeroSlides` 和 `categoryFacetScope`，因此不能只凭夹具验收直接发布。

本次只调整读取层及对应测试。首页正文和展示项消费现有 `/v1/public/home`；分类计数通过已支持的目录查询取得，保留其他筛选，只删除分类，并用一条记录的分页减少传输。结果列表、分页和其他聚合保持完整筛选。没有分类时不追加读取；聚合失败时拒绝读取，不补造分类。浏览器夹具拒绝上述不受支持参数，不再掩盖真实 CMS 差异。页面 UI 未修改，CMS 不需要新增接口。

直接回归修复前 5 项失败、42 项通过，修复后 47/47 通过；相关用例 443/443 通过。局部测试未作为全仓覆盖率门禁，最终完整门禁在 M6 独立目录执行：lint 零警告零错误（1450 个格式文件）、typecheck、生产 build 与 `bun run test` 均通过。完整 Node 套件 374 文件、4339 项通过，开发及生产各 14 项冒烟通过。覆盖率为 Statements 91.70%、Branches 87.32%、Functions 92.84%、Lines 93.99%，原配置门禁通过。

最终 P0 定向浏览器 58/58 通过；新增分类窄屏与返回导航 4/4 通过。没有重复全量旧浏览器回归，也没有继续 CSV 浏览器验收。CSV 仍按所有者要求暂停并移至 P1。GitHub Actions 的账户付款／额度阻塞仍按前节单独记录，本地与 M6 验证不等同于云端 CI 成功。

## C 端 CSV 下载修复验收（2026-11-05）

本轮所有者重新授权修复 CSV 并创建开放 PR，要求不合并。分支为 `codex/fix-client-csv-export`，基于客户端 main `a907fefd7ff7fda0e8ffdd1d1afc7a3b561196cb`；以上历史暂停记录不代表本轮状态。

两个根因均取得修复前失败证据：浏览器按钮把原生 `start_timestamp`、`end_timestamp`、`type` 等字段传给只接受 ISO `from`、`to` 的同源 BFF，下载返回 400；修正浏览器参数后，BFF 仍按旧 UUID 校验 issuer，拒绝真实登录使用的规范化网关 URL。直接路由回归在修复前 7 项失败、7 项通过，修复后 14/14 通过。实现沿用现有网关 URL 校验，并继续精确匹配已认证的 issuer 和用户 ID；请求目标只来自服务端认证配置。

页面布局、样式和控件保持不变。已有错误筛选用例曾要求按钮消失，但实际 UI 会保留并禁用按钮；断言改为禁用，继续验证错误提示可见、结果表格消失。没有删减有效业务断言、添加 skip 或修改覆盖率门禁。

最终验收在 M6 Mac mini 独立目录使用 Bun 1.4.4、Node 24.22.0 执行：

| 检查 | 结果 |
| --- | --- |
| `bun run lint` | 通过；架构、类型感知检查零错误零警告，1267 个格式文件 |
| `bun run typecheck` | 通过；客户端与 deploy 两个 TypeScript 项目 |
| `bun run build` | Next.js 生产构建通过 |
| `bun run test` | 300 文件、3431 项单测通过；开发及生产各 14 项浏览器冒烟通过 |
| 导出路由定向回归 | 14/14 通过；含 URL issuer、不同账号／网关／路径隔离、非法参数和错误状态透传 |
| 完整控制台浏览器回归 | 开发及生产各 10/10 通过；跨页导出 121 条记录，模型筛选导出 60 条记录，时间范围与当前已加载查询一致 |

本轮覆盖率为 Statements 84.88%、Branches 80.22%、Functions 83.89%、Lines 86.75%；当前 `vitest.config.ts` 配置内门禁全部通过，不将该结果表述为全仓 90% 覆盖率。当前 main 的文件和用例数量以本轮实际输出为准，前节数量属于当时分支。

控制台开发回归首次运行遇到本任务的 Next 热缓存／残留进程，失败和中断结果不计为通过；保留日志并只移开本任务生成缓存、停止本任务进程后，上述最终串行冷缓存运行通过。最终生产运行也通过。没有调整超时或影响其他测试目录与生产服务。

本轮使用真实 Next BFF、浏览器和合成网关响应，未调用付费模型、付款或改动线上配置；没有执行全量旧浏览器集合。四项门禁后只追加文档验收记录，无运行时代码变化。PR 提交前没有执行新 GitHub Actions，不宣称云端 CI 通过；此前账户计费阻塞保留其历史范围。

原始日志保存在本机 `/Users/jax/Documents/q4/output/client-csv-export-acceptance` 和 M6 `/Users/bell/Library/Caches/oneaster-tests/client-csv-export-a907fef-20261105`，不随仓库发布。
