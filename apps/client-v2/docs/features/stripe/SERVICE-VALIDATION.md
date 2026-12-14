# Stripe 服务层验证记录

日期：2026-11-09。执行范围为 [SPEC.md](SPEC.md) 的 T2，基于 `main` / `ca7775bf0b241b5b9e15e3de09c1cdd9c863b32d`，改动未提交。保留工作区已有协议、CMS 和测试设施改动，无分支切换、stash、push 或发布。

## 实现范围

原生 info、amount、pay、self 使用精确路径/方法白名单和局部成功封装解析；既有 façade 严格错误规则保留。原生 HTTP200 业务错误不视为成功，原生 401/403 保留身份分类、429 保留 Retry-After 秒数，HTTP5xx 与原生错误内容不泄漏。请求保持 bearer、两条 Stripe POST 的 Origin、no-store、manual redirect、安全部署前缀和超时清理；pay 至少保留 30 秒创建窗口，响应流也受截止时间约束。

Stripe 服务公开能力、报价、非幂等创建和原生分页列表，无伪幂等键、自动重发或单条查询。数量为 1–10000 的安全整数，动态最小值和开关由每次报价/创建前的能力读取确定。创建固定提交正式网关 success/cancel 地址。付款链接经过独立 Stripe 托管 URL 校验，未改 NOWPayments URL 规则。

商品数量 5 的预期积分为 500.0000；报价的美元金额保留服务端结果。原生 Stripe 订单使用 money 的十进制表示精确转分，再按 100 credits/USD 转 micro，避免浮点乘分损失，例如 money=0.29 → 29 分 → 290000 micro。其他原生 provider 保留数据和总数，creditMicro=null。列表校验准确 page/page_size、数字安全整数、完整页数量、唯一 ID 与 Unix 秒。

钱包只读取 account+wallet，删除未被 UI 消费的 WalletBalance.paymentEnabled。`e2e/real/service-publication.ts` 的同名独立字段保持原样。

## T3 可直接使用的入口

- 客户端安全公共入口 `src/modules/console/billing/index.ts` 导出 `StripeActions`、`StripeCapabilities`、`StripePurchase`、`StripeQuote`、`StripeCheckout`、`StripeOrder`、`StripeOrderStatus`、`StripeOrderPage`、`StripeOrderQuery`，以及 `stripeQuantityInput`、`trustedStripeCheckoutUrl`。
- 服务端入口 `src/modules/console/billing/server.ts` 导出 `createStripeService`。
- Server Actions 为 `loadStripeCapabilities(owner)`、`quoteStripePurchase(owner,{quantity})`、`createStripeCheckout(owner,{quantity})`、`listStripeOrders(owner,{page,size})`。缺少或变化的 owner/issuer 拒绝请求，创建使用现有 mutation Origin 校验。
- quote 返回 `{quantity,amountUsdCents,creditMicro}`；create 返回 `{checkoutUrl}`；list 返回 `{page,size,total,items}`。列表 `id/userId` 是字符串，`total/amount` 是安全整数，`createdAt/completedAt` 是 ISO/nullable ISO。
- create 的 network、timeout、invalid-response 和无效 pay_link 不能证明创建未发生。调用方必须保留未知结果，只查询订单和钱包，不自动重发；没有用于恢复的订单 ID。

## 红绿回归与验证结果

钱包故障用例名为 `NOWPayments capability outage cannot block the independently available wallet`。先仅替换目标行为断言，再运行：

```sh
bunx --bun vitest run src/modules/console/billing/__test__/billing-service.server.test.ts -t 'NOWPayments capability outage'
```

修复前退出 1：该用例因收到 `{ok:false,error:{kind:'network'}}` 而失败，期望是独立可用的真实钱包；1 失败、21 因名称筛选未执行。未添加 skip。移除能力请求及字段、同步消费者测试后，完整文件运行退出 0：1 文件、22 用例通过。

新增服务/规则/请求/动作 4 文件首次定向运行退出 0，125 用例通过。覆盖原生封装、整数边界、动态能力、money 精确换算、Unix 秒、其他 provider、完整原生分页、固定返回地址、恶意链接、HTTP200 业务失败、权限、退避、流取消、超时、owner 变化和未知创建不重发。

最终当前版本执行：

| 命令 | 实际结果 |
| --- | --- |
| `bunx --bun vitest run src/modules/console/billing/__test__ src/modules/console/service/__test__ src/app/_actions/__test__/stripe-payments.test.ts` | 退出 0；23 文件、357 用例通过，包含原 NOWPayments 与钱包用例 |
| `bun run typecheck` | 退出 0；Next route typegen、主项目和 deploy TypeScript 均通过 |
| `bun scripts/check-architecture.ts` | 退出 0 |
| `bunx --bun oxlint --type-aware --deny-warnings <本次17个TS/TSX路径>` | 退出 0；无错误、警告；初次指出的复杂度与测试类型问题已在本次文件内修正 |
| `bunx --bun oxfmt --check <本次17个TS/TSX路径>` | 退出 0；17 文件格式正确；write 仅点名本次文件 |

本阶段没有采集覆盖率，statements、branches、functions、lines 均无数字；未执行覆盖率门禁，不能声称全仓覆盖率达标。按任务分工，完整 `bun run lint`、`bun run build`、`bun run test` 与支付 E2E 留给 T4 统一执行，当前记录不把局部 lint 当成全仓 lint。没有长驻测试或服务进程。

## 改动文件

- `src/modules/console/billing/stripe-contract.ts`
- `src/modules/console/billing/stripe-values.ts`
- `src/modules/console/billing/stripe-parser.server.ts`
- `src/modules/console/billing/create-stripe-service.server.ts`
- `src/modules/console/billing/server.ts`
- `src/modules/console/billing/index.ts`
- `src/modules/console/billing/wallet-contract.ts`
- `src/modules/console/billing/__test__/stripe-service.server.test.ts`
- `src/modules/console/billing/__test__/stripe-values.test.ts`
- `src/modules/console/billing/__test__/billing-service.server.test.ts`
- `src/modules/console/billing/__test__/payment-fixtures.ts`
- `src/modules/console/billing/__test__/wallet-pages.test.tsx`
- `src/modules/console/service/console-contract.ts`
- `src/modules/console/service/create-console-request.server.ts`
- `src/modules/console/service/__test__/stripe-request.server.test.ts`
- `src/app/_actions/payments.ts`
- `src/app/_actions/__test__/stripe-payments.test.ts`
- `docs/features/stripe/SPEC.md`
- `docs/features/stripe/SERVICE-VALIDATION.md`

未修改 PLAN、UI、页面路由或 E2E 设施。本阶段通过隔离 fetch 运行真实 service/request/action 逻辑，没有创建 live Checkout 或真实付款。真实付款、正式回调到账、重复事件回放、实际手续费未验收；交互、恢复和浏览器验证仍由 T3/T4 完成。
