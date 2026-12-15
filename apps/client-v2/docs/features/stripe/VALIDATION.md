# Stripe 最终集成验证记录

日期：2026-11-09。T4 第 2 次执行者 `/root/stripe_final_verify`。工作区 `/Users/wr/work/oneaster-client`，分支 `main`，开始及结束 HEAD 均为 `8344ca8e45ac6180cb8c6e81a29173c2b784c227`。最终权限修复版本的支付浏览器回归与 `lint`、`typecheck`、`build`、`test` 四项完整门禁均已实际通过。

工作区仍包含 mixed staged/unstaged/untracked 的 Stripe 与他人协议、内容及文档修改。本次只更新本记录并保存验证产物，没有修改产品、测试、fixture、配置或他人文件，没有 add、commit、push、切分支、stash、reset 或部署。用户已授权完成后由主协调者统一提交所有代码到 main 并 push；本记录不声称尚未执行的 Git 交付已完成。

## 当前实现与权限修复

Stripe 使用原生 `GET /api/user/topup/info`、`POST /api/user/stripe/amount`、`POST /api/user/stripe/pay`、`GET /api/user/topup/self`。购买数量为整数，服从能力最小值及 10000 上限；报价以服务端结果为准。创建明确发送 `payment_method: stripe` 与固定网关 success/cancel 返回地址；HTTP 200 业务错误不会被当作创建成功。

创建没有幂等保证。同步锁防止连点，创建前写入账号/issuer 隔离的最小 attempted 标记，并在付款标签导航前同步该标记。未知创建、刷新、聚焦、回跳和重新挂载只读订单与钱包，不自动重发 pay，不根据金额或时间推断关联订单。只有显式开始新充值才清除恢复标记。原生数字订单、Unix 秒、真实分页与 provider 保留；NOWPayments 继续独立的幂等、详情和返回流程。钱包只读取 account 与 wallet，余额不在客户端累加。

T3-R1 修复了同一 owner 保留客户端实例时，新 RSC 身份拒绝仍显示旧 Stripe 订单、钱包、报价及 NOWPayments 输入的问题。权限撤销立即隐藏旧私有展示并使旧读取/报价/能力/创建结果失效；同步创建锁及恢复标记保留。显式读取取得真实授权后可以继续；普通成功 RSC 装配仍允许合法创建响应导航。详见 [SPEC.md](SPEC.md) 与 [PERMISSION-VALIDATION.md](PERMISSION-VALIDATION.md)。

修复阶段已取得主仓 1 文件 4 项症状回归的修复前失败证据，新增 4 文件共 22 项恢复与对照测试；修复后定向 30 文件、385 用例通过。主协调者另接收全新只读代理 `/root/stripe_permission_review` 的最终复查：无新有效发现，确认原 P2 已修复；独立无缓存、单 worker 运行 4 文件 22 用例通过（3.08s），12 个受审运行时/测试文件 SHA256 前后一致，HEAD 未变，无写入或遗留进程。该独立复查未采集覆盖率。上述历史红绿与独立复查由对应阶段执行者提供，本次最终全量测试包含这些回归。

## 最终浏览器行为证据

命令运行真实客户端、Server Actions、service、认证、Origin 和隔离原生 HTTP 上游。托管支付替身只拦截固定 `https://checkout.stripe.com/c/pay/cs_test_fixture_*` 路径并返回隔离 HTML；未访问真实 Stripe 或创建 live Checkout。

六个 Stripe 场景全部通过：

1. 最小数量 3、上限 10000，空值、低于最小值、小数及超上限不可提交。hold 报价期间将数量 3 改成 5，旧报价释放后没有旧确认；新报价为 `$5.00`、`500.00 credits`，没有 pay 请求。
2. hold 创建期间双击确认只发一次 pay，body 含数量 5、Stripe method 和两条固定返回地址。预开标签 `opener=null`；释放后进入隔离 Checkout，再由该真实标签导航 billing，验证克隆存储后的标记同步与无参数返回恢复，不能自动重新创建。
3. pending 只显示预计积分及 `Awaiting credit`，测试钱包仍为 `123.4567`、UI 为 `123.45`，`creditedMicro=0`。聚焦增加只读列表查询；显式将测试订单改为 success 后，刷新显示 `Credited`、历史积分 `500.00`、钱包 `623.4567`、UI `623.45`，pay 总数仍为 1。未知创建提示保留，不猜测本次订单。
4. 原生创建订单后断开响应，预开标签关闭；reload 仍为未知查询，pending 未入账，pay 仍为 1。切换独立账号不显示前账号 trade number、恢复提示或付款草稿，新账号 pay 为 0。
5. HTTP 200 `message:error` 不导航并关闭预开标签；reload 不自动重发，也没有订单。只有显式 “Start another top up” 开启新表单，该操作本身不创建。
6. 中文 375px 与阿拉伯语 RTL 320px 可通过键盘激活 Stripe、输入数量、Tab 到报价按钮并 Enter 请求；输入保持 LTR，报价和操作可见，没有消息键泄露。

既有 NOWPayments 七项全部通过，覆盖精确报价、刷新和返回、账号权限、阿拉伯语、关闭确认、保留草稿、创建中付款标签及新订单。原生 total/page/size、跨 provider 与独立分页等行为由 service、组件及 fixture 请求测试保护，本次未新增重复浏览器场景，也不声称浏览器覆盖分页全部路径。monitor 有界查询、失败退避、隐藏暂停、无重叠和生命周期证据见 [UI-VALIDATION.md](UI-VALIDATION.md)。

## 最终实际命令与结果

以下命令按表中顺序串行执行，均退出 0；没有并发写入共享 Next 构建产物。

| 命令 | 最终结果 | 稳定日志 |
| --- | --- | --- |
| `bun run test:e2e e2e/stripe-payments.spec.ts e2e/payments.spec.ts --workers=1` | 13/13，Stripe 6、NOWPayments 7 | [final-e2e.log](../../../output/verification/stripe-2026-11-09/final-e2e.log) |
| `bun run lint` | Next typegen、架构检查、type-aware oxlint 通过；零错误、零警告；oxfmt 1371 文件通过 | [final-lint.log](../../../output/verification/stripe-2026-11-09/final-lint.log) |
| `bun run typecheck` | Next route typegen、项目与 deploy TypeScript 检查通过 | [final-typecheck.log](../../../output/verification/stripe-2026-11-09/final-typecheck.log) |
| `bun run build` | Next.js 16.4.2 独立生产构建、TypeScript 与 16 个静态页面生成通过 | [final-build.log](../../../output/verification/stripe-2026-11-09/final-build.log) |
| `bun run test` | Vitest 331 文件、3857 用例；development smoke 14/14；production smoke 14/14 | [final-test.log](../../../output/verification/stripe-2026-11-09/final-test.log) |
| `git diff --check` | 通过 | 无独立日志 |

每种 smoke 模式均由仓库 `scripts/smoke.ts` 按 development、production 顺序运行，各包含 `e2e/docs.spec.ts` 的 2 项和 `e2e/native-content.spec.ts` 的 12 项，共 28 次通过。该 smoke 使用隔离上游，不把 E2E 内部构建代替上表独立 build。浏览器日志保留现有 NO_COLOR/FORCE_COLOR 及 standalone 启动方式提示，命令及资源清理均成功；未因此修改测试配置。

## 覆盖率与配置门禁

本次 `bun run test` 的全量 Vitest 使用 V8 采集。原始 `coverage/coverage-summary.json` 已复制到稳定产物 [final-coverage-summary.json](../../../output/verification/stripe-2026-11-09/final-coverage-summary.json)。

| 指标 | 实际覆盖率 | covered / total | skipped |
| --- | --- | --- | --- |
| statements | 86.06% | 9405 / 10928 | 0 |
| branches | 81.02% | 8669 / 10699 | 0 |
| functions | 85.55% | 2582 / 3018 | 0 |
| lines | 88.48% | 8354 / 9441 | 0 |

`vitest.config.ts` 的所有已配置匹配范围门禁通过：models/pricing 为逐文件 statements/functions/lines 90%、branches 85%；validation、credits 及两个 auth 匹配范围为 statements/functions/lines 90%、branches 85%；console 指定文件、home/service 为 lines/functions 90%、branches 85%；models/service 的 cms/core server 文件按逐文件 lines/functions 90%、branches 85%。配置没有统一全仓最低阈值；上表是实际全仓采集结果，不把局部门禁通过表述为所有源文件达到统一覆盖标准。未 skip、削弱断言、缩小覆盖范围或降低门禁。

## 截图与内容来源

以下五张 PNG 在本次最终 E2E 重新生成并逐张实际查看：桌面报价、pending 恢复与 success 历史可读，中文 375px 和 RTL 320px 的数量、报价、确认及刷新操作可访问。success 历史截图保留双击场景产生的文本选中高亮，属于截图状态，不改变订单内容。

- [桌面报价](../../../output/verification/stripe-2026-11-09/desktop-quote.png)
- [真实 popup 返回恢复](../../../output/verification/stripe-2026-11-09/desktop-recovery.png)
- [success 历史](../../../output/verification/stripe-2026-11-09/desktop-history.png)
- [中文 375px](../../../output/verification/stripe-2026-11-09/chinese-375-quote.png)
- [阿拉伯语 RTL 320px](../../../output/verification/stripe-2026-11-09/arabic-320-quote.png)

主协调者已有发布 CMS 的只读探针：11 个发布语言、18 个本次复用消息键均 HTTP 200 且无缺失，稳定证据 [cms-message-probe.json](../../../output/verification/stripe-2026-11-09/cms-message-probe.json)。本次浏览器使用隔离 CMS；没有 CMS 写入，也没有以本地消息作为生产回退。

## 输入稳定性、进程与交付边界

验证前后均保存逐文件 SHA256 清单：[final-source-before.json](../../../output/verification/stripe-2026-11-09/final-source-before.json)、[final-source-after.json](../../../output/verification/stripe-2026-11-09/final-source-after.json)。范围为 Git tracked 及未忽略的 untracked `src/scripts/e2e/deploy/public` 文件，以及根目录 json/ts/mjs、bun.lock；排除 docs、env、生成物与输出。1434 个输入文件前后完全一致，汇总 SHA256 均为 `0f21283349f92ed892acedbc92d2379268e1f06c0706a5c3f17d147df5606db0`。原始 index SHA256 前后均为 `78da945eba54bc1b1f6ddd2fc6bbd60d0ab93626bfb7e9e7dbb58b928fe4a222`，HEAD 未变。

历史外部提交曾将主工作区 HEAD 从 T1 的 `ca7775bf` 推进至 T4 第一次的 `12d235a5`，再于 T3-R1 检查期间推进至 `8344ca8e`；这些不是本执行者或主协调者的 Git 写入。本次检查针对后者的实际混合集成工作区，不将历史基准冒充当前版本。

启动前发现另一任务在同一主工作区运行 smoke（PID 34769/34770 等，使用 `.next/e2e/dev`）；确认其自然退出后才运行本次 E2E，没有终止、接管或盲目重跑。最终所有本任务 E2E、lint、typecheck、build、Vitest、dev/prod smoke 命令及测试服务均已退出。只保留用户已有长期 `dev:prod` 链中的 Next PID 73196/73197，监听开发端口 9090，未触碰该服务。进程证据见 [final-preexisting-processes.log](../../../output/verification/stripe-2026-11-09/final-preexisting-processes.log) 和 [final-processes-after.log](../../../output/verification/stripe-2026-11-09/final-processes-after.log)。

真实付款、正式回调到账、重复完成事件回放及实际手续费仍未验收；未创建 live Checkout、扣款、伪造生产回调或人工加积分。隔离 success 只证明客户端读取权威测试上游结果的行为，不证明生产账务。生产部署不在本次范围；main 提交与 push 交由主协调者按已有授权完成。

## T4 第一次执行历史

`/root/stripe_verify` 在 `main/12d235a5` 新增 Stripe E2E 与 control helper，完成支付 13/13、补充钱包与移动截图重采 3/3（其中移动 2 项重复，不计为新增独立场景），以及完整 lint（当时 1366 文件）。历史日志为 [e2e-final.log](../../../output/verification/stripe-2026-11-09/e2e-final.log)、[e2e-wallet-mobile.log](../../../output/verification/stripe-2026-11-09/e2e-wallet-mobile.log)、[lint.log](../../../output/verification/stripe-2026-11-09/lint.log)。

首轮新增测试将 pending 文案误写为 `Unpaid`，12 过 1 失败；核对已发布契约后纠正为 `Awaiting credit`，随后 13 项全过。首轮 lint 指出两处不必要的非空断言，移除后通过。没有通过改产品、skip 或弱化有效断言换绿。

当时独立 UI 审查发现同 owner RSC 身份拒绝漏洞，T4 依协调者指示暂停后续 typecheck/build/test，未采集覆盖率；该阶段暂停是历史事实。随后 T3-R1 已修复并独立复查，本记录上文的第 2 次执行已重新完成最终浏览器、四项门禁与覆盖率收口，不再将这些已完成项列为当前未执行。
