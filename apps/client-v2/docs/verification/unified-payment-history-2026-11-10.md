# 统一充值记录验证

验证日期：2026-11-10。当前分支 `main`，使用 Bun 1.4.4、Next.js 16.4.2。

## 行为与范围

`/console/recharges` 的首次读取、刷新和分页仅使用 `GET /api/user/topup/self`，参数为 `p` 和 `page_size`。页面展示一个列表，保留接口返回的全部支付渠道、支付方式、顺序、分页总数、状态与时间；数字订单 ID 不生成 NOWPayments UUID 详情链接。接口没有提供状态筛选，页面也不提供该筛选。非 Stripe 记录没有已核验的积分换算时显示无可用值。

已删除渠道 Tab、独立 NOWPayments 列表组件、列表 Action、服务端列表请求与解析、专属分页和筛选契约、入口的 provider 参数及旧列表 GET 放行。统一列表复用既有原生订单展示、刷新与生命周期逻辑，保留身份失效时隐藏旧记录、网络错误保留仍获授权数据、定时器及事件监听清理。充值创建、钱包和 NOWPayments 单笔详情继续使用各自既有接口。

当前方案同步到 [Stripe SPEC](../features/stripe/SPEC.md) 和 [统一充值入口 SPEC](../features/stripe/UNIFIED-TOPUP-SPEC.md)。本次未修改生产 HTTP 契约、配置、持久化或 CMS 文案。

## 回归与审查

改动前，目标断言分别因现有渠道 Tab 及记录页额外调用 NOWPayments 列表/能力而失败；改动后通过。统一列表组件用例覆盖 Stripe、NOWPayments 和其他 provider 同表展示、原生分页、手动刷新、错误与账号隔离。旧 NOWPayments 列表及筛选用例随对应功能移除，仍适用的日期、分页和权限用例迁移到统一列表；单笔详情状态覆盖保留。

只读独立审查沿路由、Action、service、请求白名单及 monitor 核查，未发现本次改动引入的可确认缺陷。浏览器回归运行隔离上游，覆盖支付返回、统一历史、登录后恢复、其他账号拒绝、中文窄屏与阿拉伯语 RTL。已查看桌面统一历史截图，确认无渠道 Tab、单一标题及单一表格。

## 检查结果

| 命令 | 结果 |
| --- | --- |
| `bun run lint` | 通过；架构检查、类型感知 oxlint 和格式检查零错误、零警告 |
| `bun run typecheck` | 通过；Next 类型生成、项目和部署 TypeScript 检查 |
| `bun run build` | 通过；生产构建 |
| `bun run test` | 通过；375 文件、4463 项单测；开发和生产模式浏览器冒烟各 14 项 |
| `bunx --bun vitest run src/modules/console/billing/__test__ src/modules/console/service/__test__/stripe-request.server.test.ts 'src/app/[locale]/console/__test__/console-page-auth.test.ts' src/app/_actions/__test__/stripe-payments.test.ts` | 通过；34 文件、445 项定向用例，未单独采集覆盖率 |
| `bun run test:e2e e2e/payments.spec.ts e2e/stripe-payments.spec.ts --workers=1 --output=/tmp/oneaster-unified-history-e2e` | 通过；15 项支付浏览器回归 |
| `git diff --check` | 通过 |

全仓覆盖率：statements **87.25%**（11620/13317）、branches **82.80%**（10600/12801）、functions **86.78%**（3101/3573）、lines **89.86%**（10343/11510）。`vitest.config.ts` 配置内的门禁全部通过；配置没有统一全仓最低阈值。

首次完整验证受沙箱本地端口监听限制，后续允许本地验证所需权限后重跑通过。支付浏览器辅助代码改为在导航前读取创建响应后，15 项回归全部通过。本次未提交、推送或部署；工作区其他在途修改未改动。
