# 共享金额充值验证

日期：2026-11-09。分支 `main`，基准 HEAD `8d7d6debcf85075d20b7366b65ba405c0bb49a7c`。本记录对应共享金额与 Stripe 单次发起目标，保留 T2 恢复、T3 审查与 T4 修复/最终验收的各阶段真实结果，不替代旧 Stripe 接入阶段的历史记录。

## T4 最终独立复查与验收

最终验收代理 `/root/final_verify_topup` 使用全新上下文，只读核对 T3 唯一 P2、F1 实际修复和回归质量，再执行最终门禁；没有改产品、测试、配置或门禁。`TopupForm` 在不可见、不可提交或身份拒绝时取消旧 `selecting`，恢复有效值后不自动重开。核对 F1 的五例真实红灯均由自动重开造成，独立重跑当前共享装配测试 15/15 通过，原发现已消除，无新增充值范围 finding。显式重新发起、关闭后的焦点恢复和 USD30 的单次 NOW 创建也有正式回归保护。

本节对应 F1 后同一 27 文件源码版本，清单 SHA-256 为 `89161ca9337eebe5a8020b644f3a5a8af0c6f84d8cf68fa13dfa2b6e430f5a85`。验收前后逐文件核验均通过；文档更新未改变该版本。Git 外最终快照为 `topup-recovery/final-verification-T4-V1/`，前序快照保留。分支始终为 `main`，HEAD 始终为 `8d7d6debcf85075d20b7366b65ba405c0bb49a7c`，未 add/commit/push/publish/部署。

### 最终命令与结果

以下日志均位于 `output/verification/unified-topup/`，命令串行执行以避免 Next 构建产物竞争。

| 实际命令 | 结果 | 日志 |
| --- | --- | --- |
| `bunx --bun vitest run src/modules/console/billing/__test__/unified-topup.test.tsx` | 1 文件、15 用例通过；无覆盖率 | `T4-independent-dialog.log` |
| `bun run lint` | 退出0；Next typegen、架构检查、类型感知 oxlint 零错误/警告；oxfmt 1379 文件通过 | `T4-lint.log` |
| `bun run typecheck` | 退出0；Next typegen、主项目和 deploy TypeScript 通过 | `T4-typecheck.log` |
| `bun run build` | 退出0；独立 Next.js 生产构建通过，并非引用 E2E 内部构建 | `T4-build.log` |
| `bun run test` | 退出0；334 文件、3885 单测通过（29.59秒）；覆盖率门禁及开发/生产通用浏览器冒烟通过 | `T4-test.log` |
| `bun run test:e2e e2e/payments.spec.ts e2e/stripe-payments.spec.ts --workers=1` | 修复后生产模式15/15通过（18.0秒） | `T4-payments-production.log` |
| `ONEASTER_E2E_MODE=development bun run test:e2e e2e/stripe-payments.spec.ts --grep 'whole-card selection\|closing the reserved Stripe tab\|Stripe chinese-375\|Stripe arabic-320' --workers=1` | 额外开发支付检查未完成：前两例登录前置超时；第三例中断，第四例未执行；没有支付场景通过记录 | `T4-payments-development.log` |
| `git diff --check`、最终27文件 checksum | 通过；最终 HEAD/状态与资源记录随验收产物保存 | `T4-final-resources.log`、`T4-final-hash.log` |
| 两份验收文档 oxfmt 检查尝试 | 配置 `ignorePatterns: docs/**` 导致无匹配文件、退出2；未作为格式通过证据，已人工核对 Markdown、引用与数值 | `T4-doc-format.log` |

`bun run test` 内部通用冒烟实际为：development 文档2例（5.7秒）+发布内容12例（24.5秒）=14例；production 文档2例（12.5秒）+发布内容12例（12.8秒）=14例。两种模式均通过；这些通用冒烟不等同于额外开发支付场景。

### 覆盖率与门禁范围

从本轮实际 `coverage/coverage-summary.json` 读取，副本为 `T4-coverage-summary.json`：

| 指标 | 实际总覆盖率 | covered / total |
| --- | --- | --- |
| statements | 86.74% | 9532 / 10989 |
| branches | 81.66% | 8872 / 10864 |
| functions | 86.27% | 2608 / 3023 |
| lines | 89.10% | 8458 / 9492 |

当前 `vitest.config.ts` 的阈值只匹配指定 pricing、validation、auth、console service、credits 和 models/home service 文件；相应范围按实际配置通过（常见阈值为 statements/functions/lines 90%、branches 85%，部分匹配不配置 statements，部分为 perFile）。没有全仓统一90%门禁；本轮全量采集总值如上，不能称所有源码达到90%。

### 浏览器与截图

生产15例在最终修复版验证共享 `20.00` 保留、Stripe `15.01` 禁用、NOW `14.99/15.00` 边界、整卡选择、无卡内能力刷新、一次 quote/create、真实 USD4.79、关闭 quote 标签取消、未知创建恢复/账号隔离、付款返回和焦点。没有跳过、force 点击或弱化断言。

已实际查看本轮桌面、中文375px和阿拉伯语RTL320px完整截图：桌面双卡并排、窄屏堆叠；共享金额可读、输入LTR；低额 NOW 灰卡且范围提示仅在卡内；没有卡内 Refresh 或 Stripe 额外确认按钮。桌面订单摘要显示真实4.79。钱包和订单刷新仍存在。原始输出为 `output/verification/stripe-2026-11-09/`，本轮独立副本为 `T4-production-screenshots/{desktop-quote,chinese-375-quote,arabic-320-quote}.png`；历史/恢复截图亦已保存。窄屏订单表通过现有横向容器展示，本次截图核对侧重充值入口；不据截图声称已验证所有订单列的滚动操作。

### 开发支付前置阻塞与资源

额外开发命令首两例均在 `e2e/support/login-auth-test-user.ts:25` 等待用户名输入时超时60000ms，未进入充值页。错误快照只有 `Restoring your session…`；首例 trace 记录60秒内134次 `GET /en/login`（200）、133次 HMR websocket 重连、133次 Fast Refresh rebuilding；未记录 console error 或 HTTP 4xx/5xx。开发服务日志持续0/1ms编译。当前证据定位到充值前的开发运行时/认证恢复或测试环境，尚不足以确定具体根因，不能归因于已修 Dialog 或声称是已证实的认证产品缺陷。共享 `next-env.d.ts` 指向 `.next/e2e/dev/types`，其 mtime 固定在开发服务启动时的21:47:04，循环持续至21:49:35；用户开发日志最后写入21:40:45，`tsconfig.json` mtime未变。没有足够证据证明两进程反复互写生成入口。未发现可由本任务安全修复的端口/资源配置原因，未盲目重跑，未修改任务外认证、harness 或 Next 配置。

协调者同意停止后续共有前置检查：第三例中文流程中断，第四例阿语流程未运行。已对本任务 runner PID34197 发 SIGTERM；其退出时端口检查暴露尚未退出的自有 harness（`EADDRINUSE 127.0.0.1:62127`），随后对已确认的自有 orphan PID34200 发 SIGTERM，服务及62127/62130监听全部清理。没有停止用户9090开发服务 PID46260，也没有手工移动/删除 `.next`；最终9090 `/health/live` 实际返回 `{"live":true}`。失败 trace、错误上下文、网络计数与开发服务日志保存为 `T4-development-failure/`，不覆盖生产截图。

因此完整四门禁、两模式通用冒烟、生产支付15例、独立复查和三种生产布局截图均已完成；额外开发支付四例仍未验收通过。真实支付、生产事件、正式回调入账与部署未执行，仍不在本轮隔离验收范围。其他 support、attachment 和 console-support E2E 在途修改全部保留，未格式化、修复或提交。

## T2 交付版本与范围

本轮 27 个源码/测试文件，加 5 份当前规格、计划、设计与验证文档，共 32 文件。源码清单 SHA-256 为 `5f384430bd02be23322e479635dc48f9ce6bfc49840b124b51e5dd892b01cb41`，计算方式为对排序的每文件 `SHA256  相对路径\n` 清单再次 SHA-256。精确清单保存在 git 外 `topup-recovery/code-manifest.sha256`，最终文件、统一补丁和所有文件 manifest 另存该目录。

- billing：共享金额/卡片、两条执行 hook、NOW/Stripe 表单、精确数量转换、checkout 即时可用性、网络确认与必要公共入口；同目录回归及测试专用 harness。
- 实际调用方：`src/app/[locale]/console/__test__/billing-action-refresh.test.tsx`。
- 浏览器：`e2e/payments.spec.ts`、`e2e/stripe-payments.spec.ts`、现有 Stripe control 的 `quoteCents` 类型入口。
- 文档：本轮规格/计划/验证、Stripe SPEC、NOWPayments DESIGN。

卡内手动能力刷新 UI 与专用 reload 已删除；Stripe 不再提供 review/confirm 双阶段内部入口。外部 `StripeActions.quote/create`、HTTP/DTO、持久化键与格式、配置和依赖未变化。NOW 必要内部自动能力读取、网络确认、订单/钱包刷新继续保留。首页和其他业务模块未修改。

## 恢复与症状证据

用户意外回退全部 tracked 在途修改后，依据获授权的上一实现者会话工具写入记录，在 git 外 HEAD 隔离目录选择性重建并恢复 19 个 billing tracked 文件；3 个幸存 billing 未跟踪文件先单独备份并保留。没有整体执行旧会话、Git reset/stash/add/commit/push、部署或改写 support 工作。来源为指定 `rollout-2026-11-09T20-53-48-01a1c05f-3aae-73b1-9997-c7e456e86c43.jsonl`；原始写入段、选择性重建脚本和恢复清单留存于 git 外恢复目录。恢复后真实重跑 29 文件 374 用例通过，没有用旧代理绿灯代替恢复版检查。

变更前最初4个共享行为回归的失败记录来自上一实现者；本恢复者没有重新宣称它是本轮新运行。当前恢复阶段又实际复现并修复：整卡 label 覆盖阻挡 radio 指针操作；NOW成功清空金额后关闭返回弹窗无法将焦点恢复到 disabled 主按钮；Stripe服务器能力失败保留旧范围却没有禁用卡片/呈现卡内错误。分别保存浏览器失败 trace/上下文与组件 `T2-capability-error-red.log`。修复后由有效行为断言验证，不使用 force 点击或弱化安全断言。

用户随后明确改变目标，取消两张卡的能力刷新和 Stripe 二次确认。先更新规格并备份 `before-single-payment/`，再迁移产品与旧双阶段用例；手动能力刷新用例迁移为服务器重装配或必要内部自动读取的权限与迟到结果断言，保留身份、幂等意图、存储、popup、锁、未知创建和返回只读行为。

## T2 已执行检查

| 检查 | 实际结果 | 日志 |
| --- | --- | --- |
| `bunx --bun vitest run src/modules/console/billing/__test__ src/app/'[locale]'/console/__test__/billing-action-refresh.test.tsx` | 30 文件、384 用例通过 | `output/verification/unified-topup/T2-single-payment-unit-final.log` |
| 定向类型感知 `bunx --bun oxlint --type-aware --deny-warnings` | 充值、调用方与两份 E2E/fixture 零错误、零警告 | `T2-single-payment-lint-final.log` |
| `bunx --bun tsc --noEmit -p tsconfig.json` | 退出 0 | `T2-single-payment-types-final.log` |
| `bun scripts/check-architecture.ts` | 退出 0 | `T2-single-payment-architecture-final.log` |
| 定向 `bunx --bun oxfmt --check` | 通过 | `T2-single-payment-format-final.log` |
| `bun run test:e2e e2e/payments.spec.ts e2e/stripe-payments.spec.ts --workers=1` | 最终版本生产模式 15 用例通过，19.8秒 | `T2-single-payment-e2e.log`、`T2-single-payment-e2e-final.log` |
| `git diff --check` | 退出0 | 本轮最终资源记录 |

单测未使用 `--coverage`：statements、branches、functions、lines 均未采集，不能推断配置内或全仓覆盖率结果。局部 tsc 不等同于完整 `bun run typecheck`（含 Next typegen 与 deploy）；定向 E2E 内部生产构建不替代独立 `bun run build` 门禁。

共享真实装配验证原始 `20.00`、Stripe `15.01` 禁用、NOW `14.99/15.00` 与动态范围、单渠道及双渠道失败、原 NOW 意图不被新草稿覆盖。Stripe 单次点击恰好 quote/create 一次，保留真实 Core 4.79 报价；quote失败无 attempted/create、关闭空标签且同草稿可显式重试；quote期间改金额/provider/重复点击被锁住；RSC权限撤销/重授权、能力更新、卸载及关付款标签的晚到quote不能创建。create已发出后的未知结果不自动重发。

浏览器新流程包含真实测试 popup、单击、双击保护、4.79实价、整卡选中、无卡内刷新、低额保留选中、关闭报价窗口取消、未知create重载与账号隔离、中文375px/阿拉伯语320px键盘和LTR金额、NOW网络确认及返回焦点。截图生成于既有 `output/verification/stripe-2026-11-09/`；本轮截图不作为生产真实付款证明。

## T2 后续与资源

T3独立只读审查未由本实现者执行；T4完整 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test`、覆盖率与开发/生产两模式冒烟尚未执行。不得把本表局部检查称为四项门禁完成。真实付款、生产事件和回调入账不在隔离验证范围。

首轮 E2E 因真实产品症状优雅取消，确认是本任务遗留的 orphan harness PID45265 已发送 SIGTERM，随后进程检查不存在；每轮完成后检查本任务 E2E/Playwright/harness 资源。用户9090开发服务 PID46260保留，不删除其 `.next`。最终资源记录保存于 git 外恢复目录。本任务之外 support、attachment、support E2E 的现有修改与新增文件保持原样，不纳入本任务快照/补丁。

交付补充：最终源码版本的定向 E2E 已完成15/15（19.8秒，`T2-single-payment-e2e-final.log`），未运行开发模式。最终 `git diff --check` 通过；本任务 E2E、Playwright 和测试 harness 无遗留进程，用户开发服务 PID46260仍存在。代码清单 hash 与上文一致。

## T4 第1次修复：网络选择失效

T1/T2已由协调者核验；T3 `/root/review_topup` 独立审查已核验，发现唯一P2：NOW网络弹窗关闭时未取消旧打开请求，恢复有效金额或能力会自动重开。`/root/fix_dialog_invalidation` 在 `topup-form.tsx` 中按当前可见性、可提交性和身份状态取消失效请求；恢复后必须重新点击发起支付。HTTP/DTO、存储、配置及其他支付流程不变。

正式 `unified-topup.test.tsx` 新增5个症状场景：最低额提高后编辑、enabled关闭后恢复、普通能力失败后恢复、身份拒绝后恢复、隐藏渠道后返回。修复前5例均因旧弹窗自动重开失败，原10例通过（`dialog-fix/red-final.log`）；修复后15例通过（`green.log`）。同时验证显式重开、关闭后焦点返回主按钮，以及新一轮显式确认仅创建一次USD30的NOW请求。

本轮定向 `bunx --bun vitest run src/modules/console/billing/__test__ src/app/'[locale]'/console/__test__/billing-action-refresh.test.tsx`：30文件389用例通过（`billing-unit.log`）。两份源码/测试的类型感知oxlint零错误/警告（`lint.log`），主项目tsc退出0（`types.log`），架构与局部格式检查通过。日志、本轮前后快照和独立补丁保存于既有 git 外恢复目录的 `dialog-fix/`，不覆盖T2快照。

本轮未采集statements/branches/functions/lines覆盖率，未执行完整四门禁、E2E或浏览器验收；T2旧E2E结果不能代替修复版最终验收。未启动服务，无本轮遗留进程。等待新的只读复查和统一最终验证；未提交、push、部署或触碰support在途工作。


## 2026-11-10 充值入口与付款列表分工

本轮用户明确要求移除充值页内嵌订单区域，充值操作按钮只显示“发起支付”，到账在付款列表查询。当前分支 `main`，Bun 1.4.4；开始时 tracked 工作区干净，未跟踪的 `.codex-attachments/` 为用户附件，未修改。本轮未提交、推送或部署。

充值页移除 Stripe 恢复订单表、订单刷新按钮、无条件未知结果提示、重复到账说明及单独的新充值按钮。完整订单列表、分页、到账状态与刷新保留在充值记录页。billing 不再请求或传递订单列表，不启动订单 monitor，不再由订单读取触发钱包刷新；钱包沿用返回聚焦、可见性及手动刷新。清理随内嵌列表消失的 `watchUnknown`、`onRead`、`refreshKey` 内部接口及调用方。

两条渠道的充值操作按钮统一使用 `payments.submitPayment`。Stripe 下一次显式提交以当前草稿重新报价并创建，在途同步锁、禁用与 `aria-busy` 覆盖报价、创建和付款标签导航；尝试标记仅恢复 Stripe 渠道，不阻止显式下一笔，也不触发自动创建。实际创建错误继续显示未知结果错误反馈，正常付款链接不显示未知结果提示。NOWPayments 未决意图仍以原 key、金额和网络恢复。HTTP/DTO、存储键与格式、生产消息、依赖和配置未修改。

已取得两个新增症状用例的修复前失败证据：正常创建后找不到“发起支付”，恢复已存尝试会读取内嵌历史；修改后均通过。另一个在途可访问状态断言在补齐前因缺少 `aria-busy=true` 失败，补齐后通过。旧的订单恢复断言迁移为付款列表查询、充值页不查订单、返回只读刷新钱包和显式再次支付，不弱化身份、存储、幂等、并发和标签安全断言。独立只读审查未发现有效问题。

| 检查 | 本轮最终结果 |
| --- | --- |
| `bun run lint` | 退出 0，架构检查、类型感知 oxlint、格式检查通过，零错误及警告 |
| `bun run typecheck` | 退出 0，Next 类型生成、主项目与 deploy TypeScript 检查通过 |
| `bun run build` | 退出 0，Next.js 生产构建通过 |
| `bun run test` | 退出 0，372 文件、4441 单测通过；开发与生产模式各 14 个浏览器冒烟，共 28 个通过 |
| `bun run test:e2e e2e/stripe-payments.spec.ts e2e/payments.spec.ts` | 退出 0，15 个支付浏览器回归通过，包括回跳、付款列表、隔离账户、中文 375px 与阿拉伯语 320px |
| `git diff --check` | 通过 |

全仓实际覆盖率：statements 87.02%（11599/13329），branches 82.48%（10569/12813），functions 86.59%（3107/3588），lines 89.64%（10327/11520）。`vitest.config.ts` 配置内匹配范围的覆盖率门禁通过；这些数字不表示全仓所有文件达到各局部门禁阈值。

日志与截图位于 `output/verification/payment-entry-2026-11-10/`，已核对中文与 RTL 窄屏截图。支付回归使用仓库隔离装置，未执行真实支付或生产回调验收。浏览器装置输出 `NO_COLOR` 与 standalone 启动提示，所有最终命令退出 0。一次中间类型检查因本轮并发构建清理 `.next/types` 而失败，构建完成后已串行重跑通过，没有修改构建或类型配置。


## 2026-11-10 Stripe 最低额展示

用户要求 Stripe 支付卡片只显示最低金额。卡片现展示 `≥ {本地化美元金额}`，金额由 Core `stripe_min_topup` 对应的整数美元购买数量精确换算；移除上限、数量序列和乘法公式。最低额包含等值，原有整数数量与上限校验不变。PC 与移动端复用同一组件；不新增消息键、不写入或发布 CMS、不改变 HTTP/DTO、配置、持久化或支付流程。输入框行为仅按用户后续问题核对，未修改。

复用动态最低额用例验证最低额本身可提交、低于最低额不可报价、上限及小数仍受校验，并验证新能力更新到 7 美元时展示同步变化。目标断言在修改前因显示原数量公式失败，修改后相关 2 文件 34 用例通过。

最终 `bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 均退出 0。全量单测 372 文件、4441 用例通过；开发和生产各 14 个浏览器冒烟，共 28 个通过。实际覆盖率为 statements 87.02%（11599/13329）、branches 82.48%（10569/12813）、functions 86.59%（3107/3588）、lines 89.64%（10327/11520）；配置内匹配范围门禁通过，不表示全仓均达到局部阈值。

`bun run test:e2e e2e/stripe-payments.spec.ts --grep 'integer boundaries|chinese-375|arabic-320'` 退出 0，3 用例通过（8.2秒），覆盖桌面最低额边界、中文375px、阿拉伯语320px；截图沿用 `output/verification/payment-entry-2026-11-10/`，本轮日志位于 `output/verification/stripe-minimum-2026-11-10/`。`git diff --check` 通过。仍在 `main`，未提交、推送或部署。


## 2026-11-10 自定义金额输入修复与完整截图

用户明确要求修复已确认的全部输入问题，并在修复后交付完整页面截图。本轮保留之前的充值区域简化与最低额展示，修复编辑小数点时立即报错、只有置灰而无具体原因、重复点击自定义清空草稿，以及当前语言常见数字和小数格式被拒绝的问题。

复用 `parseMoneyCents`、`useMoneyInput`，不新建金额解析体系；UI 保留原始草稿，支付 hook 接收由精确 cents 转换的规范美元字符串。新增 `initialLocale` 明确旧 NOWPayments 规范金额的来源，避免逗号语言误读。整数限制、上下限、服务端复验、在途锁、旧意图 key/金额/网络及账户隔离均保留。错误失焦显示、编辑时隐藏，错误段落预留相同空间，防止失焦后布局移动使渠道点击落空。不可选的 Stripe 渠道同时说明金额原因，正常卡片仍只显示最低额。

金额草稿、渠道、自定义模式通过既有账户作用域导航机制恢复，沿用精确目标、一次性消费和30秒期限；不恢复报价或执行任务。独立审查发现并修复了初版缺少真实导航快照注册的问题，复查无发现；补充同账户卸载重建恢复与不同账户作用域隔离用例，真实语言下拉导航也已验证。

新增三个 CMS 消息键：`payments.amountInteger`、`payments.amountMinimum`、`payments.amountMaximum`。完整契约、五语言种子、十二语言测试资源和交接说明已同步；运行时不使用本地翻译回退。客户端上线前须在 CMS 实际启用语言中补齐并发布这些文案，本轮未写入或发布线上 CMS。

修复前症状回归有实际失败记录：输入中的小数点报错、重复自定义清空、整数/范围缺少原因、合法本地数字不能创建、旧意图在德语中恢复显示错误。真实卸载重建用例在导航注册修复前找不到恢复后的自定义输入框。浏览器初轮还验证了提示布局移动造成整卡点击落空，原断言保留并增加立即确认渠道已选中；修复后通过。付款次数断言等待异步创建完成，仍要求恰好一次，没有改弱业务断言。

| 检查 | 本轮最终结果 |
| --- | --- |
| `bun run lint` | 退出0，架构、类型感知oxlint、格式检查通过，零错误/警告 |
| `bun run typecheck` | 退出0，Next类型生成、主项目及deploy TypeScript通过 |
| `bun run build` | 退出0，Next.js生产构建通过 |
| `bun run test` | 退出0，373文件、4459单测通过；开发/生产模式各14个冒烟，共28个通过 |
| `bun run test:e2e e2e/topup-input.spec.ts e2e/stripe-payments.spec.ts e2e/payments.spec.ts` | 生产模式19用例通过（14.5秒），含真实语言导航、整卡切换、德语/阿拉伯文精确请求、中文PC/手机截图及原付款回归 |
| 独立只读审查 | 导航恢复问题修复后复查无发现；错误占位及可访问性复查无发现 |
| `git diff --check` | 通过 |

全仓实际覆盖率：statements 87.10%（11650/13374）、branches 82.61%（10632/12870）、functions 86.65%（3116/3596）、lines 89.73%（10372/11559）。`vitest.config.ts` 配置内匹配范围门禁通过；不以此声称全仓达到所有局部阈值。

一次开发模式定向复验在进入充值页前卡在登录恢复，保留失败日志，未改动任务外认证代码；最终业务回归使用重新构建的隔离生产环境完成，开发/生产完整冒烟也通过。所有支付数据来自仓库隔离测试装置，未执行真实付款。日志及中文完整截图位于 `output/verification/topup-input-2026-11-10/`，截图文件为 `desktop-full.png` 和 `mobile-full.png`，已目视核对。临时截图浏览器任务和独立本地测试服务已关闭。当前仍为 `main`，未提交、推送或部署。

## 2026-11-10 金额门槛与简洁支付行

用户要求无效金额不能选择支付方式，并参照简洁支付列表优化提示。两渠道改为紧凑纵向行，保留名称、图标、一行最低额或不可用原因和原生单选状态；底部仍只有“发起支付”。空、零、格式无效及输入中间态立即锁住两行；有效金额按各渠道独立限制禁用，保留原选择，不自动切换。网络注意事项移入已有NOW确认弹窗，整行点击、键盘和RTL金额方向继续支持。

当前渠道不接受金额、能力关闭或加载失败时隐藏新支付积分预览。能力加载失败使用专用不可用提示，避免误称订单待确认。未决NOW恢复行标明原付款金额，沿用原请求key、金额和网络，不以新草稿摘要暗示原请求已改变。未更改HTTP/DTO、配置、持久化格式或支付执行协议。

新增 `payments.chooseAmountFirst`、`payments.capabilityUnavailable`，已同步完整/客户端契约、五语言种子与十二语言测试资源。连同上一轮三个金额提示，共五个新消息键须在客户端上线前按CMS交接流程补齐并发布；本轮未发布线上CMS或客户端。

回归先取得实际失败：七个初始场景中六个因可切换无效金额渠道或错误积分预览失败，一个零金额场景原已通过。独立只读审查再发现能力关闭/失败仍保留积分预览，新增两个场景在修复前均失败，修复后九个场景全部通过。最终独立复查无新发现。原支付用例调整为先输入有效金额再选渠道，保留报价、锁、账号隔离、未知结果、原意图和付款安全断言。首轮浏览器18通过/1失败源于测试辅助步骤主动给新账号填5后又期望空金额；改为在新账号直接检查空草稿、默认渠道与禁用状态，最终19通过。

| 检查 | 本轮最终结果 |
| --- | --- |
| 定向Vitest | 33文件、454用例通过 |
| `bun run lint` | 退出0，架构、类型感知oxlint及格式检查通过，零错误/警告 |
| `bun run typecheck` | 退出0，Next类型生成、主项目及deploy TypeScript通过 |
| `bun run build` | Next.js生产构建通过 |
| `bun run test` | 退出0，374文件、4468单测通过；开发/生产各14个冒烟，共28个通过 |
| `bun run test:e2e e2e/topup-input.spec.ts e2e/stripe-payments.spec.ts e2e/payments.spec.ts` | 生产模式19用例通过（14.5秒），覆盖金额锁定、真实报价、账号隔离、原付款流程、中文375px和阿拉伯语320px |
| `bun run test:e2e e2e/topup-input.spec.ts` | 最终截图步骤4用例通过（4.8秒），含实际语言导航和德语/阿拉伯文精确请求 |
| `git diff --check` | 通过 |

实际覆盖率：statements 87.13%（11672/13396）、branches 82.65%（10667/12905）、functions 86.65%（3118/3598）、lines 89.74%（10393/11580）。`vitest.config.ts`配置内匹配范围门禁通过，不表示全仓每个文件达到局部门槛。

日志与最终完整截图保存于 `output/verification/payment-method-ui-2026-11-10/`。已目视核对 `desktop-empty.png`、`desktop-full.png`、`mobile-full.png`，截图移开鼠标以免悬停外观误示金额选择。隔离装置数据不代表真实付款。手机三张钱包卡首屏占用较多，作为后续布局建议记录，本轮保留钱包布局。当前仍在 `main`，未提交、推送或部署；工作区新增的四份中文政策文件不属于本任务，未修改。
