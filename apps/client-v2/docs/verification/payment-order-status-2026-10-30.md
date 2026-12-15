# 充值订单状态与文案验证

验证日期：2026-10-30。运行时 Bun 1.4.4、Next.js 16.4.2。

## 当前行为

筛选、列表和详情统一使用 CMS 状态文案：处理中、待确认、未到账、已到账、已过期、支付失败。列表与详情复用状态标签，列表不再逐行追加付款窗口说明；详情保留简短说明，归档标记保留。

支付进度的 `payments.statuses.waiting` 按用户最终要求显示“待支付”。供应商进度与 Core 订单状态保持独立，只有 `state=paid` 表示到账。HTTP、DTO、筛选参数、持久化及付款逻辑保持现有规则。

文案增量见 [当前消息交接](../contracts/ui-message-handoff.md)。已保存 CMS 当前启用的 `cn`、`en`、`de`、`fr`、`ar` 五种语言文案，并逐一通过公开接口核对 22 个消息值。客户端继续读取 CMS 消息；本地种子及 12 种语言资源仅用于初始化、类型与测试。

## 检查结果

浏览器检查在物理隔离的当前工作区快照内运行，避免其他验证进程争用 Next.js 和 Playwright 产物。支付相关源码与原工作区一致。

| 命令 | 结果 |
| --- | --- |
| `bun run lint` | 通过，架构检查、类型感知 oxlint 和格式检查零错误、零警告 |
| `bun run typecheck` | 通过 |
| `bun run build` | 生产构建通过 |
| `bun run test` | 338 个文件、4286 项单测通过；开发与生产浏览器冒烟各 9 项通过 |
| `bunx --bun vitest run src/modules/console/billing/__test__ src/i18n/__test__/message-contract-v11.test.ts` | 16 个文件、218 项通过 |
| `bun run test:e2e e2e/payments.spec.ts --workers=1 --output=/tmp/oneaster-order-payments-browser` | 7 项通过，包含中文筛选、桌面、375px 窄屏及 320px RTL |

全仓覆盖率汇总：statements **91.82%**（10977/11954）、branches **87.77%**（9679/11027）、functions **91.69%**（2859/3118）、lines **94.06%**（9692/10303）。`vitest.config.ts` 配置内的局部门禁全部通过；配置没有统一的全仓最低阈值。

## 回归证据

修复前，服务端标记窗口过期与本地期限已过两种情况均在状态单元格中得到“尚未到账付款窗口已结束……”；两个用例按“仅显示状态”断言失败。修复后通过，同时验证详情保留窗口说明、过期窗口不推断订单过期、六种筛选继续发送原始 Core 状态。

浏览器使用隔离的 Core 和托管付款测试装置，未执行真实资金充值。中文桌面、窄屏截图及检查日志保存在本机 `output/verification/payment-order-status-2026-10-30/`。

本地 `dev:prod` 使用已有的 `.env.prod` 进程，入口为 `http://127.0.0.1:9090/cn/console/recharges`，未登录时进入登录页。
