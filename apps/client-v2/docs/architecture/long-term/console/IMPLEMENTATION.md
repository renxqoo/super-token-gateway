# Console 领域历史施工图

状态：历史领域迁移施工与逐文件裁决记录。下文的 DemoProvider、旧资源契约和测试数字保留当时事实，不代表当前实现。当前资源入口见 [Core 控制台设计](../../../features/console-core-api/DESIGN.md)，Provider 与旧测试退役见 [退役验证](../../legacy-demo-retirement/VALIDATION.md)。

用户裁决：长期边界现在实施；保留演示功能和视觉；外部业务HTTP尚未定义，不假造上游。

## 审计结论

- B-C1（已复现）：服务端布尔授权不能区分 Alice 资源与随后登录的 Bob，ConsoleAuthBoundary仍展示旧children。ownerId必须匹配当前auth user.id；错配先隐藏、再刷新，同一错配只刷新一次。
- B-C2（已复现）：createConsoleStore把完整新secret永久写进keys列表。创建结果与列表契约分离，列表只持有maskedSecret。
- D-C1：dashboard/usage重复120条演示用量生成，集中analytics服务端演示源。
- C-C1：余额/密钥/充值同一资源store，重置依据认证revision，无法直接反映资源props。Provider改为直接接受资源和命令值，演示本地状态留在各域DemoProvider。
- C-C2：billing类型及余额展示位于console根；归billing。analytics只经billing入口读取只读余额投影。

## 目标边界

account只安全身份投影与交互作用域；keys拥有类型、预算、遮罩列表、创建结果、撤销与私有UI；billing拥有余额、充值、订单/记录；analytics拥有用量演示查询与现有纯计算；console根只shell、heading和路由。

真实资源由对应Provider直接接收value，新props立即可见。当前DemoProvider是明确的本地演示数据源，使用实例React状态及同步ref防止同帧命令覆盖，不模拟生产HTTP。资源以ownerId归属，auth revision仅限制客户端交互生命周期。DemoProvider以明确seed revision识别演示初始版本，同revision的RSC重发保留本地演示操作，更新seed revision才重建演示资源；实际KeysProvider/BillingProvider不缓存任何资源props。恢复期间隐藏内容并释放门户，相同身份恢复保留演示列表。

无新增网络请求、定时器、全局Map或跨请求用户单例。仍保留100密钥上限和原金额区间；一次创建仅返回一个完整secret，列表不保存secret。未来后台服务替换DemoProvider装配，UI资源契约不承担上游DTO。

## 逐文件裁决

| 旧文件                                                               | 裁决      | 审计状态         | 动作                                                                             |
| -------------------------------------------------------------------- | --------- | ---------------- | -------------------------------------------------------------------------------- |
| `src/app/console/__test__/console-auth-boundary.test.tsx`            | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/app/console/__test__/console-page-auth.test.ts`                 | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/app/console/billing/page.tsx`                                   | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/app/console/console-auth-boundary.tsx`                          | 重构      | 已审计           | B-C1：只有ownerId等于当前身份才展示；刷新去重                                    |
| `src/app/console/keys/page.tsx`                                      | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/app/console/layout.tsx`                                         | 重构      | 已审计           | 演示种子移入所属域，ownerId绑定，按身份revision限定交互生命周期                  |
| `src/app/console/page.tsx`                                           | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/app/console/recharges/page.tsx`                                 | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/app/console/usage/page.tsx`                                     | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/__test__/console-session-provider.test.tsx`     | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/__test__/console-store.test.ts`                 | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/__test__/key-budget-locale.test.tsx`            | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/__test__/keys-page.test.tsx`                    | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/analytics/__test__/analytics-test-provider.tsx` | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/analytics/__test__/dashboard-page.test.tsx`     | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/analytics/__test__/download-usage-csv.test.ts`  | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/analytics/__test__/usage-page.test.tsx`         | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/analytics/__test__/usage-request-time.test.tsx` | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/analytics/analytics-heading.tsx`                | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/analytics-types.ts`                   | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/chart-colors.ts`                      | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/dashboard-page.tsx`                   | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/dashboard-summary.tsx`                | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/date-range-select.tsx`                | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/domain/__test__/usage-domain.test.ts` | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/analytics/domain/create-usage-csv.ts`           | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/analytics/domain/create-usage-series.ts`        | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/analytics/domain/filter-usage.ts`               | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/analytics/domain/group-model-spend.ts`          | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/analytics/domain/summarize-usage.ts`            | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/analytics/download-usage-csv.ts`                | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/index.ts`                             | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/messages/ar.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/de.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/en.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/es.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/fr.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/id.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/index.ts`                    | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/ja.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/ko.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/pt.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/ru.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/zh-TW.json`                  | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/messages/zh.json`                     | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/analytics/model-spend-chart.tsx`                | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/quick-start-card.tsx`                 | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/token-activity-chart.tsx`             | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/usage-empty.tsx`                      | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/usage-filters.tsx`                    | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/usage-metric.tsx`                     | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/usage-metrics.tsx`                    | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/usage-page.tsx`                       | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/usage-requests-table.tsx`             | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/analytics/use-usage-explorer.ts`                | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/animation/analytics-entry.css`                  | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/__test__/billing-domain.test.ts`        | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/billing/__test__/billing-locale.test.tsx`       | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/billing/__test__/billing-pages.test.tsx`        | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/billing/__test__/billing-payment.test.ts`       | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/billing/__test__/billing-test-provider.tsx`     | 重构      | 已审计           | 按子域迁移测试；保留断言语义，装置改为对应Provider                               |
| `src/modules/console/billing/billing-config.ts`                      | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/billing-page.tsx`                       | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/billing-types.ts`                       | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/domain/filter-recharges.ts`             | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/billing/domain/paginate-recharges.ts`           | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/billing/domain/parse-recharge-amount.ts`        | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/billing/download-recharge-receipt.ts`           | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/index.ts`                               | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/messages/ar.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/de.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/en.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/es.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/fr.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/id.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/index.ts`                      | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/ja.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/ko.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/pt.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/ru.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/zh-TW.json`                    | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/messages/zh.json`                       | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/billing/order-summary.tsx`                      | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/payment-amount.tsx`                     | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/payment-complete.tsx`                   | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/payment-confirmation.tsx`               | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/payment-method.tsx`                     | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/recharge-details.tsx`                   | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/recharge-status.tsx`                    | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/recharges-page.tsx`                     | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/recharges-summary.tsx`                  | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/recharges-table.tsx`                    | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/recharges-toolbar.tsx`                  | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/use-billing-payment.ts`                 | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/billing/use-payment-confirmation.ts`            | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-balance-card.tsx`                       | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-context.ts`                             | 重写      | 已审计           | 删除全能资源store，由account身份及keys/billing独立资源Provider替代               |
| `src/modules/console/console-header.tsx`                             | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-menu.tsx`                               | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-mobile-menu.tsx`                        | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-navigation.ts`                          | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-page-heading.tsx`                       | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-provider.tsx`                           | 重写      | 已审计           | 删除全能资源store，由account身份及keys/billing独立资源Provider替代               |
| `src/modules/console/console-session-provider.tsx`                   | 重写      | 已审计           | 删除全能资源store，由account身份及keys/billing独立资源Provider替代               |
| `src/modules/console/console-shell.tsx`                              | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-sidebar.tsx`                            | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/console-types.ts`                               | 重构      | 已审计           | 密钥/财务类型归对应域，ConsoleSection归routes公开，删除旧聚合类型                |
| `src/modules/console/create-console-store.ts`                        | 重写      | 已审计           | 删除全能资源store，由account身份及keys/billing独立资源Provider替代               |
| `src/modules/console/domain/create-console-key.ts`                   | 重构      | 已审计           | B-C2：创建结果secret与遮罩列表投影分离，生成明确归keys/demo/create-demo-key.ts   |
| `src/modules/console/domain/filter-console-keys.ts`                  | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/domain/parse-key-budget.ts`                     | 复制+微修 | 已审计           | 密钥预算/筛选移到keys/domain；demo生成归keys/demo；billing/analytics保留独立计算 |
| `src/modules/console/index.ts`                                       | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/keys/create-key-dialog.tsx`                     | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/keys/key-list.tsx`                              | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/keys/key-row.tsx`                               | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/keys/keys-page.tsx`                             | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/keys/new-key-secret.tsx`                        | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/keys/revoke-key-dialog.tsx`                     | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |
| `src/modules/console/messages/ar.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/de.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/en.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/es.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/fr.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/id.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/index.ts`                              | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/ja.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/ko.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/pt.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/ru.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/zh-TW.json`                            | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/messages/zh.json`                               | 复制      | 已核对未修改     | 保留现有消息契约与全部译文；未逐条重译                                           |
| `src/modules/console/routes.ts`                                      | 复制+微修 | 已核对受影响引用 | 保留交互/布局，迁移所属契约与公共入口                                            |

## 实施顺序

1. 回归先红：B-C1、B-C2在旧实现上因对应问题失败，其余59项通过。
2. 密钥类型/domain/Provider与演示操作先迁移，原行为用例保持。
3. 财务Provider与演示操作迁移；account身份作用域和页面装配迁移。
4. owner边界、props更新与身份切换回归；父任务迁移locale路由及门禁/覆盖路径。
5. 子域测试与typecheck通过，父任务执行集成四门和E2E、独立对抗审查。
