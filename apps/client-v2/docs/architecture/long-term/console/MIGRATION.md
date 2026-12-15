# Console 迁移

状态：本轮完成，最终集成验收见 [VALIDATION](../VALIDATION.md)。关联 [施工图](IMPLEMENTATION.md) 与 [长期设计](../DESIGN.md)。

## 行为基线与API变化

保留密钥名40 UTF-16长度、预算100至1000000分、密钥100项上限、仅active可撤销、搜索过滤分页、完整secret一次显示与复制取消竞态、充值500至1000000分、card/alipay确认一次、余额和历史原子变化、记录筛选分页收据、用量计算和导出、认证恢复与私有门户清除。

| 旧能力                                          | 新能力                                     | 理由                                |
| ----------------------------------------------- | ------------------------------------------ | ----------------------------------- |
| ConsoleAccount含全部资源                        | keys与billing各自资源/命令契约             | 数据所有权                          |
| ConsoleProvider initial→Zustand副本             | KeysProvider/BillingProvider value直接透传 | 资源props更新不被旧store遮蔽        |
| createKey返回ConsoleKey含secret                 | CreatedKey含key投影与secret                | B-C2                                |
| ConsoleSessionProvider revision重建所有账户数据 | AccountProvider身份投影/生命周期           | ownerId是归属，revision是UI生命周期 |
| ConsoleAuthBoundary serverAuthenticated         | ConsoleAuthBoundary ownerId                | B-C1                                |

## 测试迁移矩阵

| 旧测试                                                               | 新去处                                                                                                        | 动作                                                                        |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `src/app/console/__test__/console-auth-boundary.test.tsx`            | `src/app/console/__test__/console-auth-boundary.test.tsx`                                                     | 移植；保留原断言                                                            |
| `src/app/console/__test__/console-page-auth.test.ts`                 | `src/app/console/__test__/console-page-auth.test.ts`                                                          | 移植；保留原断言                                                            |
| `src/modules/console/__test__/console-session-provider.test.tsx`     | `account/__test__/console-account-provider.test.tsx`                                                          | 改写：保留恢复不丢演示数据与身份切换清理，改验公开资源和UI而非store对象身份 |
| `src/modules/console/__test__/console-store.test.ts`                 | `keys/__test__/keys-domain.test.tsx；billing/__test__/demo-billing.test.tsx；__test__/console-routes.test.ts` | 改写装置，按业务归属拆分，全部47项原用例保留并增加B-C2                      |
| `src/modules/console/__test__/key-budget-locale.test.tsx`            | `keys/__test__/key-budget-locale.test.tsx`                                                                    | 移植：公开DemoKeysProvider代替全能ConsoleProvider                           |
| `src/modules/console/__test__/keys-page.test.tsx`                    | `keys/__test__/keys-page.test.tsx`                                                                            | 移植：公开DemoKeysProvider代替全能ConsoleProvider                           |
| `src/modules/console/analytics/__test__/dashboard-page.test.tsx`     | `src/modules/console/analytics/__test__/dashboard-page.test.tsx`                                              | 移植；保留原断言                                                            |
| `src/modules/console/analytics/__test__/download-usage-csv.test.ts`  | `src/modules/console/analytics/__test__/download-usage-csv.test.ts`                                           | 移植；保留原断言                                                            |
| `src/modules/console/analytics/__test__/usage-page.test.tsx`         | `src/modules/console/analytics/__test__/usage-page.test.tsx`                                                  | 移植；保留原断言                                                            |
| `src/modules/console/analytics/__test__/usage-request-time.test.tsx` | `src/modules/console/analytics/__test__/usage-request-time.test.tsx`                                          | 移植；保留原断言                                                            |
| `src/modules/console/analytics/domain/__test__/usage-domain.test.ts` | `src/modules/console/analytics/domain/__test__/usage-domain.test.ts`                                          | 移植；保留原断言                                                            |
| `src/modules/console/billing/__test__/billing-domain.test.ts`        | `src/modules/console/billing/__test__/billing-domain.test.ts`                                                 | 移植；保留原断言                                                            |
| `src/modules/console/billing/__test__/billing-locale.test.tsx`       | `src/modules/console/billing/__test__/billing-locale.test.tsx`                                                | 移植；保留原断言                                                            |
| `src/modules/console/billing/__test__/billing-pages.test.tsx`        | `src/modules/console/billing/__test__/billing-pages.test.tsx`                                                 | 移植；保留原断言                                                            |
| `src/modules/console/billing/__test__/billing-payment.test.ts`       | `src/modules/console/billing/__test__/billing-payment.test.ts`                                                | 移植；保留原断言                                                            |

未删除任何业务行为断言；机制对象身份断言转为公开资源/行为验证。E2E由父任务统一改locale，不在本子任务修改。

## 回滚

仅前端内部架构，无数据存储或外部协议迁移；父任务按changed/deleted清单回退本切片。无数据库动作。

## 验收记录

- [x] B-C1/B-C2修复前失败证据：2 failed，59 passed，2026-10-22 22:28 SGT。
- [x] 子域单元/组件回归：17文件147用例通过，2026-10-22 22:39 SGT。
- [x] typecheck：临时应用父任务既定home/home-types.ts → console/routes调用方迁移后通过；验证后还原，交由父任务集成。
- [x] 集成四门与覆盖率（父任务）
- [x] 对抗审查（父任务）
- [x] Console/auth关键E2E：console.spec、console-entry.spec、auth-isolation.spec共19项通过；父任务集成locale后再次验收。

## 实施验证

- 定向oxlint（type-aware、deny-warnings）与oxfmt检查通过，范围src/modules/console及src/app/console。
- 生产build通过。初次构建因baseline依赖符号链接越过Turbopack根失败；本worktree执行锁定依赖安装后通过，未变更依赖或lockfile。
- Console定向覆盖：statements 89.37%、branches 74.22%、functions 84.91%、lines 90.96%。该范围含未在本切片执行的shell/图表UI，不代表全仓覆盖。
- 迁移后的keys/domain、keys/demo/create-demo-key、keys/demo/demo-keys-provider、billing/demo/demo-billing-provider、analytics/domain、billing/domain所有文件四指标均100%；父任务按原阈值迁移配置并执行完整门禁。
- 新增验证：身份owner变更即使auth revision不变也清理资源；直接Provider接受新资源props不依赖认证revision；相同演示seed revision重发不丢本地操作，seed更新重建；同帧100密钥容量与双笔充值不覆盖；身份变更时私有门户立即卸载。
- 无新增HTTP/DTO、持久化或外部服务配置；真实密钥、余额、订单与用量接口仍由业务后台项目契约明确后接入。

生产形态E2E通过19/19，用时16.9s；使用真实Next构建产物、现有TLS代理及脚本化业务认证替身。测试脚本入口未修改。

最终集成已通过四门、1293 单测、双模式冒烟与完整 production 163 项；密钥撤销结果、身份 scope 与金额草稿的独立审查和回归结果见父目录 VALIDATION。
