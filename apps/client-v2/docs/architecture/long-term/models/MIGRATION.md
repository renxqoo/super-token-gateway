# 模型目录、详情与试用迁移

状态：本轮完成，最终集成验收见 [VALIDATION](../VALIDATION.md)。旧实现：src/modules/catalog、src/modules/model-detail 和 src/app/models。逐文件审计与裁决见 [IMPLEMENTATION](./IMPLEMENTATION.md)。

## 行为规格基线

模型目录保留六个模型事实、筛选与收藏存储、查询序列化和导航。详情保留 metadata、概览、价格估算、接入代码、相关模型及三标签页。试用保留参数归一、重复发送抑制、重试、取消、隐藏页与减弱动效、错误反馈与卸载清理。全部原测试迁移，不删除用例，不放宽断言。

## 公共接口迁移

| 原入口                     | 新入口                            | 变化                                 |
| -------------------------- | --------------------------------- | ------------------------------------ |
| modules/catalog            | modules/models                    | 共享模型契约、演示只读目录和展示能力 |
| modules/catalog 的目录页面 | modules/models/catalog            | 目录交互入口                         |
| modules/model-detail       | modules/models/detail、playground | 详情与试用职责入口                   |
| app 私有 fixture           | modules/models/server             | 服务端读取当前语言正文后传 props     |
| app 私有试用状态           | modules/models/playground         | 按页面实例创建状态                   |

## 测试迁移矩阵

| 旧文件                                                                      | 新文件                                                                         | 裁决                   |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------- |
| `src/app/models/[modelId]/__test__/model-detail-data.test.ts`               | `src/modules/models/service/demo/detail/__test__/model-detail-data.test.ts`    | 移植，仅导入和装配适配 |
| `src/app/models/[modelId]/__test__/model-detail-locales.test.ts`            | `src/modules/models/service/demo/detail/__test__/model-detail-locales.test.ts` | 移植，仅导入和装配适配 |
| `src/app/models/[modelId]/__test__/start-model-reply.test.ts`               | `src/modules/models/playground/__test__/start-model-reply.test.ts`             | 移植，仅导入和装配适配 |
| `src/app/models/[modelId]/__test__/stream-model-reply.test.ts`              | `src/modules/models/playground/__test__/stream-model-reply.test.ts`            | 移植，仅导入和装配适配 |
| `src/app/models/[modelId]/__test__/use-model-playground.test.tsx`           | `src/modules/models/playground/__test__/use-model-playground.test.tsx`         | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/catalog-card.test.tsx`                        | `src/modules/models/catalog/__test__/catalog-card.test.tsx`                    | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/catalog-integrity.test.ts`                    | `src/modules/models/catalog/__test__/catalog-integrity.test.ts`                | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/catalog-page.test.tsx`                        | `src/modules/models/catalog/__test__/catalog-page.test.tsx`                    | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/catalog-shortcut.test.tsx`                    | `src/modules/models/catalog/__test__/catalog-shortcut.test.tsx`                | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/catalog-ssr.test.tsx`                         | `src/modules/models/catalog/__test__/catalog-ssr.test.tsx`                     | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/catalog-storage.test.tsx`                     | `src/modules/models/catalog/__test__/catalog-storage.test.tsx`                 | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/catalog-test-provider.tsx`                    | `src/modules/models/catalog/__test__/catalog-test-provider.tsx`                | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/create-storage-facade.ts`                     | `src/modules/models/catalog/__test__/create-storage-facade.ts`                 | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/model-navigation.test.tsx`                    | `src/modules/models/catalog/__test__/model-navigation.test.tsx`                | 移植，仅导入和装配适配 |
| `src/modules/catalog/__test__/models.test.ts`                               | `src/modules/models/catalog/__test__/models.test.ts`                           | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/calculate-model-cost.test.ts`            | `src/modules/models/domain/__test__/calculate-model-cost.test.ts`              | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/create-playground-props.ts`              | `src/modules/models/playground/__test__/create-playground-props.ts`            | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/model-detail-direction.test.tsx`         | `src/modules/models/detail/__test__/model-detail-direction.test.tsx`           | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/model-detail-navigation.test.tsx`        | `src/modules/models/detail/__test__/model-detail-navigation.test.tsx`          | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/model-integration.test.tsx`              | `src/modules/models/detail/__test__/model-integration.test.tsx`                | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/model-overview.test.tsx`                 | `src/modules/models/detail/__test__/model-overview.test.tsx`                   | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/model-parameters.test.tsx`               | `src/modules/models/playground/__test__/model-parameters.test.tsx`             | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/model-playground.test.tsx`               | `src/modules/models/playground/__test__/model-playground.test.tsx`             | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/normalize-playground-parameters.test.ts` | `src/modules/models/domain/__test__/normalize-playground-parameters.test.ts`   | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/overview-test-provider.tsx`              | `src/modules/models/detail/__test__/overview-test-provider.tsx`                | 移植，仅导入和装配适配 |
| `src/modules/model-detail/__test__/playground-test-provider.tsx`            | `src/modules/models/playground/__test__/playground-test-provider.tsx`          | 移植，仅导入和装配适配 |

## 回滚与验收

本迁移没有数据库或持久化格式变更；回滚无数据动作。没有提交或发布权限，本次由根任务按基线文件清单集成，隔离 worktree 保留审查材料。

- [x] 原测试迁移且断言语义保留
- [x] 类型检查与相关单测
- [x] 全量四门、覆盖率门禁和开发/生产冒烟（根任务）
- [x] 模型旅程 E2E 与首页行为回归（根任务）
- [x] 独立行为对抗审查（根任务）

## 范围验证记录

2026-10-22：迁移范围 Vitest 34 文件、194 用例通过，未运行覆盖率。新增返回目录导航测试覆盖服务端稳定默认值、浏览器查询恢复、不可信目标和重复参数拒绝。现有测试 provider 补齐日期与模型公共消息，所有原断言保留。

范围 oxlint 类型感知检查错误与警告均为零。全仓 typecheck 当前仅因两个 E2E 文件仍引用旧 catalog 和 app fixture 路径而失败；这些共享消费者由根任务迁移。架构脚本、覆盖率路径、全量四门、模型旅程 E2E 和独立审查统一在根任务集成后核销，本记录不将局部通过表述为全部完成。

原始演示目录仍是客户端可安全读取的不可变数据源，集中在 service/demo；当前没有 Payload HTTP 接入。十二语言详情正文只由 server.ts 服务端入口读取，页面将当前语言内容与相关模型通过 props 交付，客户端不再导入详情全文集合。

最终集成已通过四门、1293 单测、双模式冒烟与完整 production 163 项；导航/参数/估算恢复的独立审查和先红后绿证据见父目录 VALIDATION。
