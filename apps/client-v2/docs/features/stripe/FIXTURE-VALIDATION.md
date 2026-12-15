# Stripe 隔离测试上游验证记录

日期：2026-11-09。范围为 [SPEC.md](SPEC.md) 的 T4A 测试设施。工作目录 `/tmp/oneaster-stripe-fixture`，基于 detached `ca7775bf0b241b5b9e15e3de09c1cdd9c863b32d`，已携带协调者提供的 T1/T2 与其他在途源码快照；只写下列点名文件。未修改产品、UI、Next/Playwright/CMS 配置、NOWPayments fixture、PLAN 或主工作区，没有提交、push 或发布。

## 原生协议与隔离

测试网关的原生能力和列表返回 `success:true`；报价、创建返回 `message:"success"`，报价的 `data` 为两位小数美元字符串。原生创建只接受 1–10000 的整数 `amount`、`payment_method:"stripe"` 和两条固定地址：

- `https://api.oneaster.ai/billing/return/success`
- `https://api.oneaster.ai/billing/return/cancel`

两个 POST 必须有 Origin；`startAuthTestUpstream` 统一拒绝与测试应用 Origin 不匹配的请求。测试通过真实 TLS 上游验证缺失、外域和匹配 Origin，保留 `/gateway-test` 部署前缀。所有请求只连接 127.0.0.1，证书使用现有本地测试证书。

每次显式 pay 都新建本人的 pending 原生订单，没有幂等键模拟或自动重发。付款链接为 `https://checkout.stripe.com/c/pay/cs_test_fixture_<user-id>_<order-id>`，后续浏览器必须拦截该固定测试路径，不访问 Stripe。创建没有自动 success 或余额增加，返回地址和读请求也不推进订单。列表使用数字 `id/user_id/amount/money`、Unix 秒和完整原生状态，按 `p/page_size` 返回准确 total 与倒序分页。

状态以实际测试认证账号对象隔离，用户名相同但重新创建的账号对象不会读取旧订单或余额。只有显式控制为 success 的订单才计入测试钱包，money 先按两位十进制转整数分，再以 bigint 换算 credits；重复 success 不重复入账。默认数量 5 对应 $5、500 credits，钱包从 `123.4567` 到 `623.4567`。无 Stripe 成功订单时，现有 façade 钱包保持 `123.4567`，NOWPayments fixture 无改动。

## 浏览器可用的控制协议

仅测试 HTTPS proxy 提供 `POST /__stripe-control`，没有生产路由。控制要求 loopback 来源、已存在的 `username` 及该账号 `password`。先通过已有 `/__auth-control` 建立独立测试账号，再使用此入口；未知账号或错误密码返回 403，非法输入整体拒绝为 400，不能部分修改设置。

所有成功控制返回当前账号快照：`username`、`ownerId`、`settings`、`metrics`、`payBodies`、`orders`、`held`、`creditedMicro`。不返回密码、token 或刷新凭据。

```json
{"username":"stripe-e2e","password":"local-browser-password","action":"inspect"}
```

`metrics` 包含 `infoCount/quoteCount/payCount/listCount`，`payBodies` 保留收到的创建 body（含被拒绝的请求），`orders` 是原生订单数组；`held.quote/held.pay` 是当前等待响应数。指标按每个实际抵达对应原生端点的请求增加，外层 Origin 拒绝不会抵达 dispatcher。

```json
{
  "username":"stripe-e2e",
  "password":"local-browser-password",
  "action":"configure",
  "settings":{"enabled":true,"min":1,"quoteMode":"hold","payMode":"normal","quoteCents":475}
}
```

settings 只接受以下字段，允许一次修改其中一部分：

| 字段 | 接受值 | 行为 |
| --- | --- | --- |
| `enabled` | boolean | 控制 Stripe 能力；关闭时原生购买也失败 |
| `min` | 1–10000 整数 | 动态最小数量，能力和原生购买同时应用 |
| `quoteCents` | null 或 1–100000000 整数 | null 为每份 $1；整数为后续报价和订单的实际总美元分数，供价格差异验证 |
| `quoteMode` | `normal`、`hold` | hold 捕获当时价格并延迟报价响应 |
| `payMode` | `normal`、`hold`、`business-failure`、`disconnect` | hold 在创建 pending 后延迟响应；业务失败返回 HTTP200 `message:error` 且不建单；disconnect 在创建 pending 后断开响应 |

故障模式保持到显式修改，不自动重试或自动切回成功。hold 没有用于掩盖竞态的固定等待或延迟计时器；E2E 应使用快照中的请求计数和 held 数等待请求已抵达，再执行 UI 动作和释放：

```json
{"username":"stripe-e2e","password":"local-browser-password","action":"release","operation":"quote"}
```

operation 仅接受 quote 或 pay；释放本账号现有响应，并把该操作模式恢复为 normal。不会释放其他账号请求，不改变 pending 订单。修改价格不会改变此前 hold 捕获的旧报价，可用于验证客户端忽略晚到报价。

```json
{"username":"stripe-e2e","password":"local-browser-password","action":"status","orderId":1,"status":"success"}
```

status 仅接受 success、failed、expired。只能改变本账号存在的 pending 订单；重复同一终态允许，终态改为另一终态返回 409，不存在的订单返回 404。客户端取消请求会移除 held 响应，但已创建订单保持 pending。proxy close 显式销毁账号仍持有的响应，服务测试确认只关闭 proxy 时，上游请求也会终止；没有额外计时器、订阅或后台进程。

## 测试与检查证据

测试通过真实 `createStripeService`、`createConsoleRequest`、`createBillingService`、`startAuthTestUpstream` 和 `startAuthTestProxy` 的 HTTP/TLS 链执行，没有替换业务 service 或仅断言手造 mock。独立预期包括数量 1/5/10000、$5→500 credits、$0.29→29 credits、固定回跳地址、Unix 秒和 3 条记录按每页 2 条的 total/page。

覆盖非法整数、错误支付方式/返回地址/额外字段、认证与 Origin、动态开关与最小值、账号隔离与认证重建、分页、pending/success/failed/expired、重复确认、业务失败、已创建但响应断开、hold/release、客户端取消和 proxy close。这里验证的是测试上游及 service 链路，浏览器双击锁定、popup opener、reload/回跳只读恢复、中文/RTL/窄屏交互仍需后续真实 UI E2E。

| 命令 | 实际结果 |
| --- | --- |
| `bunx --bun vitest run scripts/billing-e2e/__test__/stripe-upstream.test.ts scripts/billing-e2e/__test__/stripe-control.test.ts scripts/console-e2e/__test__/gateway-console.test.ts` | 退出 0；3 文件、56 用例通过（新增 50，既有 console 6） |
| `bun scripts/check-architecture.ts` | 退出 0 |
| `bunx --bun oxlint --type-aware --deny-warnings <下列8个TS路径>` | 退出 0；无错误、警告 |
| `bunx --bun oxfmt --check <下列8个TS路径>` | 退出 0；8 文件格式正确 |
| `git diff --check -- <本次点名路径>` | 退出 0 |

最初运行暴露 happy-dom 的 Request 包装会过滤手动 Origin；测试 HTTPS 适配器改为原样转发真实 request 输入 headers，随后 Origin 正反例全部通过。关闭 held 连接在 Bun 下可表现为 network 或空响应的 invalid-response；清理用例验证两者均终止且不成功，不用生产错误分类约束测试关闭过程。本次为新测试设施，不是对已证实产品 bug 的修复；未声称取得产品 bug 的修复前红灯。

本阶段未采集覆盖率：statements、branches、functions、lines 无数字；没有执行覆盖率门禁，不能声称全仓覆盖率达标。按 T4A 分工，没有运行 Next typegen、完整 `bun run lint/typecheck/build/test` 或 UI E2E，集成后由协调者执行。没有访问真实 Core/Stripe、创建真实 Checkout 或付款；正式回调到账、真实支付和手续费仍未验收。

## 集成文件

新增：

- `scripts/billing-e2e/stripe-fixture-state.ts`
- `scripts/billing-e2e/dispatch-stripe-upstream.ts`
- `scripts/billing-e2e/handle-stripe-test-control.ts`
- `scripts/billing-e2e/__test__/stripe-fixture-http.ts`
- `scripts/billing-e2e/__test__/stripe-upstream.test.ts`
- `scripts/billing-e2e/__test__/stripe-control.test.ts`
- `docs/features/stripe/FIXTURE-VALIDATION.md`

既有文件只需应用小补丁：

- `scripts/console-e2e/dispatch-gateway-console.ts`：先分派 Stripe；钱包基数仅加本账号已 success 的 Stripe 精确积分。
- `scripts/auth-e2e/start-auth-test-proxy.ts`：注册仅测试控制入口；close 时释放 Stripe held 响应。

隔离 worktree 保留给协调者核验、点名集成；未清理该目录或其他人的源码快照。
