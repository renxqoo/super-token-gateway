# 模型详情组合验收记录

日期：2026-10-29。实现口径见 [详情组合](MODEL-DETAIL-COMPOSITION.md)。

## 交付范围

- 删除详情页区块导航、模型介绍、独立规格侧栏、执行上限和费用估算；使用须知和资料来源移至末尾。
- 复用 `ModelPricingTable` 展示真实 Core 报价和 CMS 规格，保留媒体价格条件、缺失与不可用报价、精确金额、许可证和官方链接。
- 接入面板采用入口、场景和语言标签、浅色代码、行号、原文复制、代理指令复制及文档底栏。外框纯白灰边，无渐变或装饰光晕。长代码区最高 480px，支持双向滚动。
- 仅展示 CMS 发布的可用入口与示例。当前可发布入口为 `core.http`，不从参考图补造其他工具入口。
- 修复返回初始场景时内容消失、窄屏语言标签获焦后不可见，以及把 503 服务故障误报为文档未发布的问题。取消、超时和重试保留。

## 真实 CMS 内容恢复

故障复现：真实模型详情返回 200，调用配置存在，但示例接口返回 503。公开 `interface.site` 为 null；CMS 管理 API 的 site 编辑、发布和回收站列表为空，数据库只读检查也确认没有 Site 记录。生成器无法读取发布站点的 `apiBaseUrl`。

当前 CMS 合同已能生成参考布局所需的场景、语言、代码、依赖和代理指令，无须数据库或 HTTP DTO 迁移。使用当前本地网关 `http://127.0.0.1:8081/v1` 创建并发布本地 CMS Site，中英文文案取自真实 CMS 消息；没有在前端硬编码示例或兜底数据。站点 ID 为 `951832a0-b395-49bd-9318-3b3b0756e54a`，最终发布 revision 为 4。其他环境应在其 CMS 配置对应的实际公开 API 地址。

恢复后，文本对话、流式对话和图片生成的中英文六个真实 CMS 示例接口均返回 200，每个提供 cURL、Python、JavaScript、TypeScript、Go、Java 和 PHP。前端图片示例接口也返回 200。真实浏览器已显示七语言代码；图片 TypeScript 示例为 6285 字符、110 行。1440px 和 390px 视口下代码区高 480px，内容可滚动，页面没有横向溢出。检查未发送付费生成请求。

截图：`/tmp/oneaster-live-image-integration-bounded.png`、`/tmp/oneaster-live-image-integration-mobile.png`。实际 CMS 数据修改仅在本地服务，不包含生产部署。

## 验证记录

代码在独立工作树验证，只包含本次模型详情改动。最终基线为远端 main 的 `798062a`，保留该基线的 Studio 和媒体模块实现。最终检查如下：

| 检查 | 实际结果 | 日志 |
| --- | --- | --- |
| `bun run lint` | exit 0，架构、类型感知 lint 和格式检查通过 | `/tmp/oneaster-owned-final-lint.log` |
| `bun run typecheck` | exit 0 | `/tmp/oneaster-owned-final-typecheck.log` |
| `bun run build` | exit 0 | `/tmp/oneaster-owned-final-build.log` |
| `VITEST_MAX_WORKERS=1 bun run test` | exit 0；311 文件、4058 单测；开发与生产各 8 条，共 16 条 smoke | `/tmp/oneaster-owned-final-test.log` |
| 受影响浏览器专项 | development 模式，13/13 通过，1 worker、无重试 | `/tmp/oneaster-owned-final-browser.log` |
| `git diff --check` | exit 0 | 最终工作区核对 |

全仓实际覆盖率：statements 91.36%（10630/11635）、branches 88.02%（9354/10627）、functions 90.71%（2766/3049）、lines 93.68%（9388/10021）。`vitest.config.ts` 的匹配范围及配置门禁通过；配置没有全仓统一阈值。

专项覆盖 1440px、1024px、820px、390px、RTL、无 JavaScript、试用展开焦点恢复、原文复制、文档链接、单分隔线、语言标签键盘操作及目录到详情旅程。

## 回归失败证据

- 旧分隔样式导致相邻区块双线，修复前浏览器日志 `/tmp/oneaster-detail-v2-divider-before.log`。
- 返回初始场景时 hook 返回空数据，修复前日志 `/tmp/oneaster-detail-v2-scenario-before.log`。
- 窄屏键盘切回 cURL 标签未完整滚入可见区域，修复前日志 `/tmp/oneaster-detail-v2-focus-before.log`。
- 503 被误报为未发布，修复前日志 `/tmp/oneaster-integration-service-before.log`。

## 扩大浏览器回归的限制

本次详情专项以外的完整四文件集合在 `96b5b51` 基线上执行了 34 条：21 通过、13 失败，日志 `/tmp/oneaster-owned-browser.log`。其中 12 条涉及 Studio API Key 候选定位为 0，另 1 条目录历史用例期待站内 `/en/docs`，但当前全站 Docs 导航到外部 `https://docs.oneaster.ai/en`。原用例和有效断言保留。

使用未修改的纯 main `96b5b51` 独立工作树复跑 `en live model detail at 320px`，同样在 `Studio browser key` 选项数量 0 处失败，证据为 `/tmp/oneaster-main-baseline-browser.log`。该失败在本次改动前已存在；未将扩大集合报告为全部通过。

## 详情区块 React key 警告修复

2026-10-29，rebase 后的开发模式浏览器验证发现 `PublishedModelSections` 报缺少 React key。服务端传入的异步内容与区块锚点直接作为同组子节点渲染，内容解析后触发列表 key 检查。现在使用 Fragment 将内容作为单个子节点包裹，保留区块身份、原有 DOM、锚点和 Studio 状态，不修改 HTTP、配置或持久化契约。

新增浏览器回归在登录并完成一次 Studio 流式回复后检查控制台。修复前因实际 key 警告失败，日志为 `/tmp/oneaster-react-keys-before.log`；修复后同一回归通过，日志为 `/tmp/oneaster-react-keys-after.log`。详情模块已有 14 项相关单测通过。

最终 `bun run lint`、`bun run typecheck`、`bun run build`、`VITEST_MAX_WORKERS=1 bun run test` 均 exit 0，日志为 `/tmp/oneaster-react-keys-{lint,typecheck,build,test}.log`。完整单测为 312 文件、4065 项，开发与生产各 8 项 smoke 通过。全仓实际覆盖率为 statements 91.66%、branches 88.36%、functions 90.99%、lines 93.92%；配置内门禁通过，未调整阈值。

通过既有 `bun run test:e2e` 入口执行 development 模式的详情布局、Studio 控制、流式、滚动和匿名登录专项，21/21 通过，无 React key 警告，日志为 `/tmp/oneaster-react-keys-e2e.log`。专项使用 `--grep-invert 'header anchors preserve verified Key'` 排除上文记录的旧 API Key 定位旅程，没有删除用例或弱化其断言。
