# Billing 测试清理（2026-11-17）

## 范围

本轮按 `workflow:test` 核对 billing 的四个共享查询测试辅助文件、调用方和相关重复场景。四个辅助文件均有有效调用方，保留其真实查询 Provider、HTTP 替身和卸载清理。不把辅助文件当作测试用例删除，也不将本记录视为全仓逐项审计。

修改范围为 billing 的 13 个测试文件（包含删除的一个文件）及本记录。公共导出、HTTP/DTO、持久化、配置、异步任务、产品入口和覆盖率门禁均未修改。金额精度、账号归属、权限撤销、幂等重试、支付副作用、异步取消、国际化及有效交互验收继续保留。

## 裁决与覆盖去向

下表路径均相对于 `src/modules/console/billing/__test__/`。

| 候选 | 处置依据 | 保留保障 |
| --- | --- | --- |
| `billing-service.server.test.ts` 的第二个正常钱包余额用例 | 删除重复的正常余额转换场景；没有增加新的边界或异常条件。 | 同文件仍验证超安全整数身份、四位小数的精确转换及完整 DTO；`wallet-ssr.server.test.ts` 还验证 `12.3456 → 123456` 的真实服务装配。 |
| 同文件的 NOWPayments 能力故障不阻塞钱包 | 删除重复场景。能力故障替身没有被调用，其保障是钱包只请求账号和钱包接口。 | 同文件第一个用例已精确断言仅调用这两个接口，新增能力依赖会使其失败。 |
| `ledger-input-regressions.server.test.ts` | 合并到 `billing-service.server.test.ts`，去掉重复的 `null` 执行实例后删除原文件。 | 保留 `undefined`、数组、字符串、数字及所有原分页边界；全部要求异步返回 validation 且不请求上游。 |
| `payment-pages.test.tsx` 的订单翻页 | 删除同一组件、相同首尾页和请求参数的重复旅程。 | `stripe-history.test.tsx` 的首个用例保留精确分页参数、第二页记录和旧记录移除，还验证原生 ID 与时间。 |
| `payment-order-recovery.test.tsx` 的账号变化隐藏订单列表 | 删除相同初始数据、手动刷新和 session-changed 响应的重复旅程。 | `stripe-history.test.tsx` 保留身份失败后隐藏历史、阻止 focus/visibility 自动读取的完整场景。 |
| `payment-method-selection.test.tsx` 的渠道拒绝金额 | 删除名实不符的用例：没有配置拒绝响应，也没有等待预览，只断言旧格式文案不存在。 | `preview-invalid-amount.test.tsx` 使用实际 invalid_amount 响应验证错误、禁用付款及不创建订单，并检查当前格式的可支付摘要不可见。 |
| `stripe-history.test.tsx` 的账号和 issuer 切换 | 删除不能证明切号的用例：认证替身未切换，只用 React key 强制重挂载，检查默认选中和一个从未写入的存储键。 | `stripe-attempt-storage.test.ts` 验证真实用户与 issuer 存储隔离；`payment-command-query.test.tsx` 验证真实账号作用域变更后迟到响应不能导航、清标记或刷新其他账号资源。 |
| `preview-input-lifecycle.test.tsx` 的预设金额就绪 | 删除与组件入口重复的直接 hook 检查。 | `topup-preview.test.tsx` 在不推进定时器的情况下要求两个渠道立即请求；StrictMode、自定义金额延迟及卸载清理继续保留。 |
| `preview-invalid-amount.test.tsx` 的两个默认拒绝场景 | 两次使用完全相同的输入、响应、操作和等待，将独有断言合为一项。 | 同一次拒绝同时验证渠道卡、输入错误、原始金额、支付禁用和无创建副作用；聚焦输入时的 Core 原因场景单独保留。 |
| `stripe-popup-recovery.test.tsx` 的旧成功历史行 | 删除未接入被测组件的 list 替身场景；所谓旧记录从未到达生产逻辑。 | `stripe-topup.test.tsx` 保留已有尝试标记后的显式付款及未知结果恢复，并通过真实 fetch 调用检查没有历史读取。 |

执行实例净减少 10 个，测试文件减少 1 个。未添加 skip、移除有效断言或调整门禁。

## 其他测试质量调整

- `stripe-topup.test.tsx` 将四处未接入组件的 `api.list` 否定断言改为检查真实 fetch 的历史接口路径；移除未接入的 Stripe capabilities mock 断言，NOWPayments 的真实能力读取断言继续保留。
- `payment-new-tab.test.tsx` 移除未接入的 read 替身及两处否定断言，删除一条完全重复的按钮断言；`payment-pages.test.tsx` 和 `payment-stablecoins.test.tsx` 同步清理无消费者的 read 替身。
- `stripe-history.test.tsx` 移除没有传给历史页的 create mock 断言，用例名称只描述实际验证的状态刷新。
- `payment-order-status.test.tsx` 通过被测组件自身容器的语义 status 检查标签，避免绑定直接子级结构，并排除外部 toast 的同名角色。
- `payment-pages.test.tsx` 的日期回归改为分别核对创建和完成时间，保持原有双日期渲染保障。

## 工作区与验证记录

开始时位于 `main`，已有充值及其他模块的未提交实现、测试和文档修改。改动文件保存了开始清理时的原文，按此基线核对本轮补丁；未回滚、提交、推送或发布已有工作。后续验证覆盖完整共享工作区，包含其他在途改动，不能归称为仅验证本轮补丁。

清理前 `bun run test:unit` 退出码 0：467 个文件、5267 个执行实例全部通过，配置内覆盖率门禁通过。该次使用 shell 默认的 Bun 1.4.5；发现与项目版本不符后，最终检查使用本机缓存的 Bun 1.4.4，并为本轮子进程单独设置 PATH，没有切换全局运行时。初次日志包含一次 socket hang up 输出，但没有失败用例或非零退出码。

| 指标 | 清理前 |
| --- | --- |
| Statements | 86.56%（14532/16787） |
| Branches | 82.54%（13663/16552） |
| Functions | 87.57%（3913/4468） |
| Lines | 88.97%（12916/14517） |

首轮相关测试中，本轮改写的订单状态定位器因 unknown 状态同时产生页面状态和 toast 而失败；已限定到被测组件容器，没有删除或放宽状态断言。修正后的 12 个实际改动文件、127 个执行实例全部通过。

包含所有 billing 及两个跨模块消费者的一次复测为 61 个文件、609 个执行实例，其中 607 通过、2 失败：`wallet-composite-read.test.tsx` 的 503 反馈和 `wallet-return-refresh.test.tsx` 的网络错误反馈。期间工作区出现本轮未修改的 `src/lib/async.ts`、`src/lib/query/query-read.ts` 及对应测试变更；失败用例均原样保留，不作为清理依据。后续 Bun 1.4.4 的相同相关范围复测全部通过。

## 最终检查

以下结果使用 Bun 1.4.4；源码在其他会话中持续变化，结果对应各命令的实际输入，不能将初始和最终统计视为同一源码与同一运行时下的严格对照。

| 命令 | 实际结果 |
| --- | --- |
| `bunx --bun vitest run src/modules/console/billing 'src/app/[locale]/console/__test__/billing-action-refresh.test.tsx' src/modules/console/__test__/console-toast.test.tsx` | 61 个文件、609 个执行实例全部通过。 |
| 改动文件的 `bunx --bun oxlint --type-aware --deny-warnings` 与 `bunx --bun oxfmt --check` | 12 个保留文件全部通过。 |
| `bun run lint` | 未通过。认证 API 新增的 `../../../lib/async` 依赖被架构检查拒绝；本轮没有修改认证或架构规则。 |
| `bun run typecheck` | 最终重查未通过：`src/modules/announcements/use-announcement-rotation.ts:48` 的 target 可能为 null。此前诊断性 webpack 构建生成的旧页面类型检查曾报错，标准构建重新生成类型后该错误未再出现。 |
| `bun run build` | 未通过。Turbopack 在处理首页 CSS 时因子进程监听端口被拒绝而失败：`Operation not permitted (os error 1)`。 |
| `bun run test` | 单测为 469 个文件、5276 个实例：5240 通过、36 失败。单测失败使该命令没有进入冒烟。新增在途测试使全量实例数与初始基线不可直接相减。 |
| `bun run test:smoke` | 单独运行退出码 0，开发、生产模式各 12 个实例，共 24 个通过。 |
| `git diff --check -- src/modules/console/billing/__test__ docs/history/billing-test-cleanup-2026-11-17.md` | 通过。 |

全量失败保留在以下五个文件：

- `scripts/__test__/auth-module-boundary.test.ts`：新异步工具依赖越过现有认证 API 边界。
- `src/modules/auth/service/__test__/auth-status-cancellation.server.test.ts`：完成读取后的取消信号仍改变了请求 signal。
- `src/modules/model-content/__test__/preview-media.test.ts`：新异步工具的 AbortSignal.any 在当前测试环境拒绝传入的 signal。
- `src/modules/models/service/cms/__test__/model-preview-response-body.test.ts` 和 `model-preview-response.test.ts`：响应读取失败或取消行为不符预期。

这些文件及相关产品改动均不属于本轮补丁，未通过删除、跳过或弱化断言处理。

为取得失败情况下的真实覆盖率，另执行 `bunx --bun vitest run --coverage --coverage.reportOnFailure=true --coverage.reportsDirectory=/tmp/oneaster-billing-final-coverage`。结果仍是 5276 个实例中 36 项失败，统计如下：

| 指标 | 最终采样 |
| --- | --- |
| Statements | 86.12%（14446/16773） |
| Branches | 82.42%（13676/16592） |
| Functions | 87.29%（3904/4472） |
| Lines | 88.48%（12841/14512） |

配置内覆盖率门禁未通过：`src/modules/models/service/cms/read-model-preview-response.server.ts` 的 lines 为 64.28%（要求 90%），branches 为 41.66%（要求 85%）。覆盖率变化伴随其他生产改动和上述真实失败，不归因于本轮删除；未修改门禁。billing 中除同时发生生产变更的 `preview-query.ts` 和 `use-preview-input.ts` 外，其余文件的覆盖计数与初次采样一致，但这不能代替严格隔离对照。

早期额外尝试过 `bun run build --webpack`，在其他会话编辑中的 `src/modules/playground/request-recovery.ts` 上遇到 use client 指令顺序编译错误；该诊断结果不替代标准构建结果。没有执行额外的全量非冒烟 E2E 或真实付费服务测试。本轮未提交、推送或发布。
