# 详情价格视觉验证

日期：2026-11-13。主工作区分支为 `main`，未提交、未推送。

## 实现范围

`model-details-table.tsx` 将删除线直接应用于基准价数字，保留现有的高于成交价才划线规则。成交价数字、价格列标题和正向节省比例使用主题 `success` 色；正向节省以 `↓` 为前缀，零节省不显示下降箭头。计费单位继续使用弱化文字颜色。

未修改全局主题、共享金额组件、金额计算、分档条件、接口、持久化或异步行为。浏览器装置为已有文本模型提供比较价，仅用于验证。

## 缺陷证据与回归

本地 Gemini 3.8 Flash 详情复现：外层 `del` 的计算样式为 `line-through`，但数字位于 `inline-flex` 的金额组件中，实际数字的 `text-decoration-line` 为 `none`。修复后数字为 `line-through`，成交价与“↓ 65%”的颜色均为主题绿色 `rgb(110, 231, 183)`。

新增英文、阿拉伯语浏览器回归在修复前均因实际数字没有删除线而失败。修复后通过，并验证桌面、窄屏、主题颜色、下降箭头和本地化百分比；RTL 百分比保留原生方向控制符。

## 检查结果

共享工作区检查期间，另一个任务新增了聊天复制改动。首次 lint 包含该任务新测试的格式错误，typecheck 报告 `chat-content.test.tsx` 的 4 个 `ByRoleOptions.exact` 类型错误，阻塞构建和 E2E 启动。首次全量单测为 4,322 通过、5 失败：聊天复制 3 个失败，充值与目录分页各 1 个失败；充值与目录分页随后在相关检查中通过。未修改、回滚或格式化这些其他任务的文件。

将本聊天的价格改动复制到从相同 HEAD 创建的独立 worktree，排除其他任务的在途文件。验证前逐文件校验与主工作区价格改动一致。以下为隔离结果：

| 检查 | 结果 |
| --- | --- |
| `bun run lint` | 通过；架构、类型感知 lint、格式检查无错误或警告 |
| `bun run typecheck` | 通过 |
| `bun run build` | 通过 |
| `bun run test` | 通过；361 个文件、4,323 个单元测试，开发和生产模式各 12 个冒烟，共 24 个 |
| `bun run test:e2e e2e/model-detail-price-presentation.spec.ts e2e/model-detail-video-pricing.spec.ts e2e/catalog-prices.spec.ts` | 9 个通过 |
| 主工作区相关单测 | 9 个文件、69 个测试通过 |
| `git diff --check` | 通过 |

全仓采集覆盖率：statements **84.06%**、branches **80.12%**、functions **83.64%**、lines **86.43%**。`vitest.config.ts` 配置的匹配范围门禁均通过，不代表全仓存在统一 90% 门禁。

本次运行时文件 `model-details-table.tsx` 的 statements / branches / functions / lines 分别为 **100% / 95.83% / 100% / 100%**。

隔离环境的通过不代表包含其他在途改动的主工作区全量门禁已通过。验证结束后清理临时 worktree，主工作区保持原分支和所有在途修改。
