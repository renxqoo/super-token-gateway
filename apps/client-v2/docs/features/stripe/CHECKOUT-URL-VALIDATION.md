# Stripe 收款页 URL 修复验证记录

日期：2026-11-16。分支：`main`。依据：[用户端修复交接附件](https://dcnh2g2v2alq.feishu.cn/file/OSiybMAQMo627mxhLJ5c9lw1npe)。

## 修复与范围

`trustedStripeCheckoutUrl` 的路径白名单同时接受 `/c/pay/` 和 `/g/pay/`，由 BFF 创建结果解析与浏览器导航共享。保留 HTTPS、精确主机名、userinfo、端口、长度和字符限制，以及实际 query/fragment。生产逻辑仅修改这一处路径表达式。

公共导出、HTTP/DTO、持久化、配置、异步任务和页面 UI 均未调整。测试装置使用带 query/fragment 的合成 `/g/pay/` 地址；URL 与 BFF 测试保留 `/c/pay/` 覆盖。未创建正式 Stripe Checkout、执行付款或部署。

## 缺陷复现与定向回归

使用 Bun 1.4.4。修复前，URL、BFF 与组件测试有 4 项因合法 `/g/pay/` 被拒绝而失败；隔离 HTTPS 上游另有 3 项因同一原因失败。初次沙箱运行无法监听测试端口，随后在可监听端口的环境取得 HTTP 失败证据。

修复后以下 4 个文件共 144 项全部通过：

```sh
bunx --bun vitest run \
  src/modules/console/billing/__test__/stripe-values.test.ts \
  src/modules/console/billing/__test__/stripe-service.server.test.ts \
  scripts/billing-e2e/__test__/stripe-upstream.test.ts \
  src/modules/console/billing/__test__/stripe-topup.test.tsx
```

## 项目门禁

| 命令 | 结果 |
| --- | --- |
| `bun run lint` | 通过，架构、类型感知检查和格式检查无错误或警告 |
| `bun run typecheck` | 通过 |
| `bun run build` | 通过 |
| `bun run test` | 通过，381 个单测文件、4505 项单测；开发与生产浏览器冒烟各 12 项通过 |

全仓实际覆盖率：statements **85.29%**、branches **81.26%**、functions **85.23%**、lines **87.67%**。`vitest.config.ts` 中配置的范围与覆盖率门槛全部通过；上述全仓实际数字不代表所有文件均达到 90%。

## 扩展支付浏览器回归

```sh
ONEASTER_E2E_MODE=development bun run test:e2e \
  e2e/stripe-checkout.spec.ts e2e/stripe-payments.spec.ts e2e/topup-input.spec.ts --workers=1
bun run test:e2e \
  e2e/stripe-checkout.spec.ts e2e/stripe-payments.spec.ts e2e/topup-input.spec.ts --workers=1
```

开发与生产模式均为 **11 项通过、2 项失败**。新增中文 US$1 用例在两种模式下均成功打开合成收款页，完整保留 query/fragment；关闭、返回和刷新后仅创建 1 笔待付款订单，钱包不变、无入账。重复点击、报价期间关闭窗口、创建断网、业务失败及窄屏/RTL 跳转相关用例通过。

首次开发模式使用默认 6 个 worker，首批用例在登录页加载时超时，尚未进入支付断言；中止后清理了遗留隔离服务。单 worker 重跑没有该登录超时。

两项稳定失败均发生在点击发起支付之前，独立只读审查确认相关实现与失败断言段均与修复前 HEAD 一致：

| 用例 | 证据与影响 |
| --- | --- |
| `stripe-payments.spec.ts`：整卡选择 | 输入 15.01 后，断言期望 Stripe 卡片显示 `Preview unavailable`。现有 `TopupPreviewCredits` 对预览错误返回 `null`，实际卡片文字为 `StripeStripe`。该用例未执行到创建支付。 |
| `topup-input.spec.ts`：自定义金额错误提示 | 输入 20.05 后，断言期望 `aria-invalid=true`。现有金额解析有效，Stripe 不设置本地金额范围；预览失败会禁用支付，但不生成输入错误，因此实际为 `false`。该用例未执行到创建支付。 |

未修改这两项断言、降低门槛或扩大到预览错误 UI 修复。扩展支付浏览器回归整体仍未通过；不能将四项项目门禁通过等同于这些扩展用例全绿。

独立审查未发现本次改动引入的可操作缺陷。实际付款成功与积分入账未验证。
