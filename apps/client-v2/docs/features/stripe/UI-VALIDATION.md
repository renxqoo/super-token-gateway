# Stripe UI 验证记录

日期：2026-11-09。执行范围为 [SPEC.md](SPEC.md) 的 T3，初始 `main` / `ca7775bf0b241b5b9e15e3de09c1cdd9c863b32d`，交付核对时 `main` / `12d235a574d93d2d87f634981d71377aaca58071`。执行期间外部 Git 提交已包含部分 Stripe 文件，部分最新改动已进入 index；本执行者未执行 add、commit、分支切换、stash、push 或发布，不调整他人 staged/未提交内容。验证针对当前实际文件。

用户已追加授权在验证完成后将全部代码提交到 main 并 push，交由主协调者统一执行；本阶段仅交付 UI 实现与定向验证，未执行 Git 写入或生产部署。

## 实现与接口

- billing 使用渠道 Tabs 与实际 Panel，fresh 默认 NOWPayments；Stripe 已发起标记会恢复 Stripe 查询视图。两条支付能力独立，Stripe 不展示链网络或两位小数说明，不新增 CMS namespace 或生产本地文案回退。
- Stripe 数量输入使用动态 min/max、step=1 与单位关系；先通过 `StripeActions.quote({quantity})` 展示服务端美元报价和商品积分，再显式确认。修改数量立即使报价失效，晚到旧报价不能启用创建；quote 和 create 都有同步锁。
- 继续使用已核验 T2 的 capabilities/quote/create/list 契约，未修改服务或原生 HTTP 字段。共享 checkout hook 只负责预开、安全导航与清理，NOWPayments 在调用方继续使用原有 `trustedCheckoutUrl`，Stripe 使用独立 `trustedStripeCheckoutUrl`。
- 确认预开标签，弹窗被拦截不创建；opener 清空。创建前按 issuer+用户保存 `stripe-attempt`，值仅为 `{"attempted":true}`，写入和读回失败不创建。付款标签导航前仅同步此指定标记，存储同步失败或标签已关时不导航；未用标签及卸载晚到结果得到清理。
- Stripe create 一旦发出，成功与失败都保留恢复状态，不自动再 pay。页面刷新、重挂载、返回聚焦只读；显式 `newTopup` 才清除 Stripe 标记，NOWPayments 原键和未决意图不受影响。没有按金额、时间、钱包变化或旧成功订单关联本次创建。
- billing 初始装配读取真实钱包与原生列表；原标签返回会刷新，两分钟内的恢复列表结果也刷新真实钱包。pending 显示预计积分，只有原生 success 显示该历史行到账；余额从钱包读取，不本地累加。
- recharges 入口增加 `?provider=stripe` 渠道选择，原生页保留 provider/method、数字 ID 和 ISO 时间，使用原生 total/page/size；数字 ID 没有 UUID 详情链接，不与 NOWPayments 总数合并。
- 列表周期查询五秒开始、失败退避上限三十秒，两分钟停止，隐藏暂停、不重叠、卸载忽略晚到结果。已知列表终态停止周期；无关联 ID 的未知创建不会被旧 success 行解除。周期停止后的有效身份返回事件仍可做一次只读刷新，不重启周期；身份失效后自动聚焦/可见刷新也停止。
- 刷新错误保留获授权的旧订单与钱包，并显示错误；身份错误隐藏旧内容。表单和历史数字使用既有金额格式与 bdi，键盘可操作 Tabs 和确认。

## 测试依据与结果

新交互按附件和 SPEC 的当前行为验收，允许首次通过；没有为了取得红灯制造缺陷。实际运行组件、hook、存储与 monitor，替身仅隔离 Server Actions、钱包读和 popup；不是仅检查 mock 返回。初次运行中发现的测试替身遗漏和 Base UI 手动激活方式已修正，没有 skip、弱化有效行为断言或降低门禁。

新增用例覆盖：整数边界与动态最小值、小数/指数/空值、旧报价失效、quote/confirm 连点、存储异常及静默写入失败、未知创建重挂载、账号/issuer 隔离、原 NOWPayments 意图保留、弹窗拦截/关闭/同步失败、卸载晚到响应、原生分页与 provider、pending→success、真实钱包返回刷新、周期截止/退避/隐藏/不重叠、身份失效、中文键盘和 RTL 数字隔离。RSC 重新装配同时保留 NOWPayments 与 Stripe 创建中的锁和错误。

| 命令 | 实际结果 |
| --- | --- |
| `bunx --bun vitest run src/modules/console/billing/__test__ 'src/app/[locale]/console/__test__/billing-action-refresh.test.tsx' 'src/app/[locale]/console/__test__/console-page-auth.test.ts'` | 退出 0；26 文件、363 用例通过，包含现有 NOWPayments/钱包与 Stripe 服务/UI 回归 |
| `bun run typecheck` | 退出 0；Next route typegen、项目与 deploy TypeScript 通过 |
| `bun scripts/check-architecture.ts` | 退出 0 |
| `bunx --bun oxlint --type-aware --deny-warnings <本次27个TS/TSX路径>` | 退出 0；零错误、零警告 |
| `bunx --bun oxfmt --check <本次27个TS/TSX路径>` | 退出 0；27 文件格式正确，write 只点名本次文件 |
| `git diff --check` | 退出 0 |

本阶段没有采集覆盖率，statements、branches、functions、lines 均未采集，未运行覆盖率门禁。按已确认分工，未运行完整 lint/build/test 四门禁或 native E2E；T4 负责隔离浏览器与最终全门禁。本阶段 typecheck 和局部 lint 不能代表全仓 lint/build/test。没有创建 live Checkout、真实付款、外部写入、常驻服务或留存测试进程。真实付款、正式回调到账、重复完成事件和手续费仍未验收。

## 本阶段文件

运行时与装配（18 文件）：

- `src/modules/console/billing/billing-page.tsx`
- `src/modules/console/billing/payment-channel-tabs.tsx`
- `src/modules/console/billing/payment-topup-panel.tsx`
- `src/modules/console/billing/stripe-topup-form.tsx`
- `src/modules/console/billing/use-stripe-topup.ts`
- `src/modules/console/billing/stripe-attempt-storage.ts`
- `src/modules/console/billing/stripe-orders.tsx`
- `src/modules/console/billing/stripe-order-monitor.ts`
- `src/modules/console/billing/stripe-ui-error.tsx`
- `src/modules/console/billing/recharge-orders-page.tsx`
- `src/modules/console/billing/use-checkout-tab.ts`
- `src/modules/console/billing/topup-form.tsx`
- `src/modules/console/billing/payment-error.tsx`
- `src/modules/console/billing/wallet-page.tsx`
- `src/modules/console/billing/use-wallet-refresh.ts`
- `src/modules/console/billing/index.ts`（只添加本阶段 RechargeOrdersPage 显式导出，保留 T2 导出）
- `src/app/[locale]/console/billing/page.tsx`
- `src/app/[locale]/console/recharges/page.tsx`

测试与私有辅助（9 文件）：

- `src/modules/console/billing/__test__/stripe-ui-fixtures.ts`
- `src/modules/console/billing/__test__/stripe-topup.test.tsx`
- `src/modules/console/billing/__test__/stripe-popup-recovery.test.tsx`
- `src/modules/console/billing/__test__/stripe-order-monitor.test.ts`
- `src/modules/console/billing/__test__/stripe-attempt-storage.test.ts`
- `src/modules/console/billing/__test__/stripe-history.test.tsx`
- `src/modules/console/billing/__test__/wallet-return-refresh.test.tsx`
- `src/app/[locale]/console/__test__/billing-action-refresh.test.tsx`
- `src/app/[locale]/console/__test__/console-page-auth.test.ts`

另同步本目录 SPEC，新增本记录；未修改 PLAN、服务契约、全局 i18n、E2E 设施、首页视觉或他人的协议/CMS 文件。
