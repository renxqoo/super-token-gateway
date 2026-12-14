# 支付权限恢复修复验证

日期：2026-11-09。T3-R1，第 2 次 T3 实施。初始工作区 `main` / `12d235a574d93d2d87f634981d71377aaca58071`；最终检查时外部提交已推进为 `main` / `8344ca8e45ac6180cb8c6e81a29173c2b784c227`。验证针对实际集成工作区。执行者未 add、commit、push、切分支、stash、reset 或部署，保留既有 index、他人未提交变更及协议文档改动；Git 交付由主协调者处理。

## 根因与修复

同一 owner 保留客户端实例时，Stripe 订单、钱包和能力状态只读取首次 initial，新的服务端身份拒绝未更新展示。已有报价请求还可在拒绝后写回确认内容。通过 NOWPayments 的公开表单入口确认其能力状态存在同类问题，一并局部修复。

新 initial 在渲染阶段按来源更新资源状态，立即隐藏身份拒绝下的旧余额、订单、金额输入和报价。没有用 effect setState(initial) 同步派生状态，也没有 remount BillingPage。布局 effect 只同步外部请求控制状态：身份撤销使旧请求失效并在提交阶段清理旧列表 monitor；钱包新读取可以独立恢复，旧读取不能覆盖新来源。

Stripe 与 NOWPayments 的创建锁保留到原请求结束，Stripe attempted 标记和 NOWPayments 未决意图不清除。创建响应使用身份撤销代次判断是否仍可进入付款页；同 owner、仍获授权的成功 RSC 装配不会取消已发出的合法创建，也不会重发请求。报价和能力读取另用普通请求代次，能力 min/enabled 改变使旧报价失效。

身份拒绝提供显式能力刷新。真实授权成功后恢复界面，同一份未变化的旧服务端拒绝对象不会重复覆盖客户端恢复。网络或超时错误保留最近仍获授权的数据并呈现错误；权限拒绝后的失败读取不会恢复旧数据或自动监听读取。未改变全局 useConsoleResource、HTTP/DTO、配置、存储格式、服务端接口或 E2E 设施。

## 红绿证据

先读取 `/tmp/stripe-ui-review-probes/initial-denial.test.tsx` 和 `/tmp/stripe-ui-review-initial.json`，将三个探针迁为 billing 同域公开组件回归，另增加 NOWPayments 同根因用例。

修复前执行：

`bunx --bun vitest run src/modules/console/billing/__test__/payment-initial-denial.test.tsx`

实际 1 文件、4 用例全部失败，分别因为旧 Stripe 表格、旧钱包、晚到报价确认按钮和旧 NOWPayments 输入仍可见。NOWPayments 测试的首次两次草拟运行因未先打开 Custom 输入或按钮名称不准确而失败，不计入缺陷证据；纠正操作后最终红灯四项均为目标隐藏断言失败。最终红灯日志 `/tmp/stripe-permission-red.log`。修复后这四项包含在下面的绿色总结果中。

新增四个测试文件共 22 项：

- `payment-initial-denial.test.tsx`：原三个审查症状和 NOWPayments 同根因隐藏回归，4 项。
- `payment-permission-reads.test.tsx`：三个身份分类、晚到钱包/列表、显式授权恢复、同一拒绝对象重渲染、网络/超时保留数据、失败恢复保持自动读取停止，6 项。
- `payment-permission-capabilities.test.tsx`：三个身份分类下报价隐藏及能力恢复、动态 min/enabled、授权网络错误、晚到 Stripe/NOWPayments 能力读取、NOWPayments 创建拒绝后的显式恢复，8 项。
- `payment-rsc-creation.test.tsx`：Stripe/NOWPayments 各自的有效 RSC 成功创建对照及拒绝后再授权仍丢弃旧 Checkout、创建锁与恢复标记保留，4 项。

测试仅替换 Server Actions、钱包读取和 popup 等外部边界，运行真实公开组件、hook、monitor 和存储逻辑。没有跨模块引用私有测试辅助，未 skip、弱化有效断言或调整门禁。

## 最终定向检查

| 命令 | 真实结果 | 临时日志 |
| --- | --- | --- |
| `bunx --bun vitest run src/modules/console/billing/__test__ 'src/app/[locale]/console/__test__/billing-action-refresh.test.tsx' 'src/app/[locale]/console/__test__/console-page-auth.test.ts'` | 退出 0，30 文件、385 用例通过 | `/tmp/stripe-permission-billing.log` |
| `bun run typecheck` | 退出 0，Next route typegen、项目及 deploy TS 通过 | `/tmp/stripe-permission-typecheck.log` |
| `bun scripts/check-architecture.ts` | 退出 0 | `/tmp/stripe-permission-architecture.log` |
| `bunx --bun oxlint --type-aware --deny-warnings <下列12个TS/TSX文件>` | 退出 0，零错误、零警告 | `/tmp/stripe-permission-lint.log` |
| `bunx --bun oxfmt --check <下列12个TS/TSX文件>` | 退出 0，12 文件格式通过 | `/tmp/stripe-permission-format.log` |
| `git diff --check` | 退出 0 | 无 |

代码与测试 12 个点名文件：

- `src/modules/console/billing/stripe-orders.tsx`
- `src/modules/console/billing/stripe-order-monitor.ts`
- `src/modules/console/billing/use-wallet-refresh.ts`
- `src/modules/console/billing/use-stripe-topup.ts`
- `src/modules/console/billing/stripe-topup-form.tsx`
- `src/modules/console/billing/use-topup-form.ts`
- `src/modules/console/billing/topup-form.tsx`
- `src/modules/console/billing/payment-capability-result.ts`
- `src/modules/console/billing/__test__/payment-initial-denial.test.tsx`
- `src/modules/console/billing/__test__/payment-permission-reads.test.tsx`
- `src/modules/console/billing/__test__/payment-permission-capabilities.test.tsx`
- `src/modules/console/billing/__test__/payment-rsc-creation.test.tsx`

另更新 [SPEC.md](SPEC.md) 当前权限与 RSC 行为，并新增本记录；未修改 PLAN、VALIDATION 或 UI-VALIDATION。

首次局部 lint 拒绝渲染期 ref 修改、函数长度及一处测试参数过多；已改为渲染派生状态与布局 effect 请求控制同步，拆分私有内聚辅助并复跑通过。没有禁用规则或改配置。

本阶段按协调者分工未重跑完整 lint、build、test、浏览器或覆盖率；statements、branches、functions、lines 均未采集，未执行配置内覆盖率门禁，不声称全仓覆盖率达标。上述定向通过不能替代后续最终四门禁或浏览器验收。没有创建 live Checkout、真实付款、生产回调或人工加积分；真实付款、正式回调到账、重复事件与手续费仍未验收。

本执行者启动的 Vitest、typecheck、架构、lint 和格式命令均已退出，没有测试服务、后台命令或会话留存。后续最终验证由主协调者派发的新执行者完成。
