# 退役验证记录

验证日期：2026-10-23。独立 worktree：`retire-legacy-demo`，从当前已确认的产品代码快照开始；没有提交或推送。

## 依赖与实现裁决

删除前以 App 路由的命名运行时导入图核对 165 个旧 source 候选，再核对类型、测试与消息装配引用。删除旧 models service/demo 的数据 JSON、domain、catalog/detail 私有实现和模拟 Playground；删除 console 假密钥、假充值及假用量树；删除公共 demo store、示例生成器、旧 DocsPage 私有组件及首页假项目/请求辅助代码。

保留当前 Published/Payload/Core 模型实现、Studio 与媒体 Studio 实现、5 个实际复用的 catalog helper、详情 not-found、真实 Core 控制台、NewKeySecret、图表/导出组件、文档代码表面和动态章节导航、首页滚动几何。NewKeySecret 的 sample 属性及唯一实际 Core 调用方的旧参数已删除。移动控制台旧 Preview workspace 标签已删除。

`oneaster-ui.v2` 仍为 12 个 namespace、1006 个消息键；本次没有修改任何消息 JSON、契约或 locale bundle。模型演示 service 中删除的 JSON 是已无消费者的旧模型数据，并非消息契约。测试专用 HTTP 装置继续存在。

## 测试迁移

- 44 个旧测试文件路径退役，见下方完整清单。其中 keys-page.test.tsx 的 6 个实际 NewKeySecret 用例保留到 new-key-secret.test.tsx，继续验证手工复制错误反馈、关闭/卸载后的延迟复制与新旧复制竞争；其余旧密钥列表、模拟容量和本地状态用例随旧实现退役。
- ConsoleAccountProvider 改为 6 个可观察的账号上下文和局部私有状态用例：相同账号在 restoring/unavailable 后保留私有草稿；revision、owner 或 issuer 改变清理草稿；相同身份的新 props 更新上下文且保留草稿。不再依赖假密钥或假充值 Provider。
- docs-interactions.test.tsx 保留并迁移 3 个真实导航用例到 PublishedDocumentPage：CSS scroll-padding/scrollspy、hash 后手动滚动、StrictMode 单监听与取消帧。发布文档现有测试继续验证原文、键盘、LTR、ARIA、复制空白、语言移交与文档隔离。旧例子生成/插值测试随旧 DocsPage 退役。
- home/showcase.test.tsx 仅删除前 2 个假项目合计/假费用测试，保留 3 个真实几何和账号隐私测试。旧 FeaturedModel 导航测试由当前 Published 首页边界现有用例覆盖。
- catalog shortcut 改为围绕实际 hook 的最小搜索表单，继续保留编辑控件、修饰键和全局弹窗行为。UTC 时间测试改验真实 Core 请求表格。模型 App 路由测试删除 getCatalogModel 哨兵，正向验证 Payload reader 参数及发布模型 props，所有真实 404、配置/上游失败、无回退、文本/媒体边界与隐私断言保留。sitemap 测试删除无调用方的 MODEL_CATALOG mock 导出，保留所有发布一致性断言。
- 新增 15 个真实会话持久化边界用例，经受控浏览器 IndexedDB API 装置验证 owner/issuer/model/过期筛选、未决任务保留、原子 revision、旧 tab 冲突、LRU 退役、scoped 删除、数据库错误/超时/版本变更、畸形记录与全局存储预算，不修改 Studio 实现。
- 移动菜单新增 1 个回归用例。修复前以真实渲染的 Preview workspace 段落失败，删除该段落后通过。

## 覆盖率门禁

移除 12 个仅匹配退役 fake 业务的旧门禁，新增两个逐文件门禁，覆盖 11 个 Payload/Core 模型 reader/解析/查询文件与 14 个 Studio domain/lifecycle/conversations 文件；每文件至少 lines 90%、functions 90%、branches 85%。原 Studio 服务逐文件门禁及 Auth/Core、credits/validation 门禁不变；home/data 门禁继续匹配保留的 2 个滚动计算文件。目录契约逐项验证全部模式非空、业务最低阈值和当前领域/生命周期归属；旧 demo/examples 的跨模块 runtime 入口与旧 catalog/playground 白名单已拒绝。

首次新会话门禁暴露旧 IndexedDB 实现单测覆盖不足（行 83.8%、函数 75.4%），补持久化边界用例后，全部逐文件门禁通过。没有删除有效断言、跳过用例、降低阈值或加入空匹配。

## 实际检查

| 检查 | 结果 |
| --- | --- |
| 独立 bun install --frozen-lockfile | Bun 1.4.3 成功；没有依赖升级或 node_modules 符号链接 |
| bun run lint | 成功，架构检查、类型感知 oxlint 与格式检查 0 错误/0 警告 |
| bun run typecheck | 成功 |
| bun run build | 成功，生产构建包含文本/媒体 Studio API 与所有动态语言页面 |
| 最终 bun run test:unit | 166 文件、2358 用例全部通过，覆盖率门禁通过 |
| 最终 bun run test:smoke | 开发/生产各 3 个 pilot 通过，共 6 个 |

全仓实际覆盖率：statements 92.78%（6632/7148）、branches 91.25%（5321/5831）、functions 91.12%（1704/1870）、lines 95.03%（5871/6178）。这是全仓观测值，配置只对明确匹配的业务范围设置门禁，不声称其他文件有全局覆盖率门禁。

`bun run test` 首次组合执行的 2355 个单测与覆盖率通过，但开发 smoke 的语言切换出现一次 CSS `net::ERR_TOO_MANY_RETRIES`，被已有 stylesheet guard 正确拒绝；没有修改或弱化该 guard。此前同装置 6 个 pilot 已通过；最后按原入口独立重跑 test:unit（随后增加 3 个旧入口 guard 用例）与 test:smoke 全部通过。原失败日志 `/tmp/oneaster-retirement-test.log`，最终日志 `/tmp/oneaster-retirement-unit-final.log`、`/tmp/oneaster-retirement-smoke-final.log`。

现有 1006 键 HTTP 测试语言数据、浏览器断言、媒体与 Core 服务测试均按快照保留；仅导入主任务已经冻结的 3 文件 HTTP fixture seam 修复作为验证依赖，不计入本切片拥有路径。完整跨浏览器和真实 Payload/Core 复核由主任务统一执行，此记录不宣称已替代这些检查。

## 退役测试文件清单

- `src/modules/console/analytics/__test__/dashboard-page.test.tsx`
- `src/modules/console/analytics/__test__/download-usage-csv.test.ts`
- `src/modules/console/analytics/__test__/usage-page.test.tsx`
- `src/modules/console/analytics/domain/__test__/usage-domain.test.ts`
- `src/modules/console/billing/__test__/billing-domain.test.ts`
- `src/modules/console/billing/__test__/billing-locale.test.tsx`
- `src/modules/console/billing/__test__/billing-navigation-state.test.tsx`
- `src/modules/console/billing/__test__/billing-pages.test.tsx`
- `src/modules/console/billing/__test__/billing-payment.test.ts`
- `src/modules/console/billing/__test__/demo-billing.test.tsx`
- `src/modules/console/keys/__test__/key-budget-locale.test.tsx`
- `src/modules/console/keys/__test__/keys-domain.test.tsx`
- `src/modules/console/keys/__test__/keys-page.test.tsx`
- `src/modules/demo/__test__/demo-store.test.ts`
- `src/modules/demo/__test__/preview-data.test.ts`
- `src/modules/demo/__test__/sample-animation.test.ts`
- `src/modules/docs/__test__/docs-navigation-state.test.tsx`
- `src/modules/docs/__test__/docs.test.tsx`
- `src/modules/examples/__test__/get-example.test.ts`
- `src/modules/home/__test__/featured-model-navigation.test.tsx`
- `src/modules/models/catalog/__test__/catalog-card.test.tsx`
- `src/modules/models/catalog/__test__/catalog-integrity.test.ts`
- `src/modules/models/catalog/__test__/catalog-page.test.tsx`
- `src/modules/models/catalog/__test__/catalog-ssr.test.tsx`
- `src/modules/models/catalog/__test__/catalog-storage.test.tsx`
- `src/modules/models/catalog/__test__/model-navigation.test.tsx`
- `src/modules/models/catalog/__test__/models.test.ts`
- `src/modules/models/detail/__test__/model-detail-direction.test.tsx`
- `src/modules/models/detail/__test__/model-detail-navigation.test.tsx`
- `src/modules/models/detail/__test__/model-integration.test.tsx`
- `src/modules/models/detail/__test__/model-navigation-state.test.tsx`
- `src/modules/models/detail/__test__/model-overview.test.tsx`
- `src/modules/models/detail/__test__/use-model-catalog-href.test.tsx`
- `src/modules/models/domain/__test__/calculate-model-cost.test.ts`
- `src/modules/models/domain/__test__/normalize-playground-parameters.test.ts`
- `src/modules/models/domain/__test__/read-catalog-state.test.ts`
- `src/modules/models/playground/__test__/model-parameters.test.tsx`
- `src/modules/models/playground/__test__/model-playground.test.tsx`
- `src/modules/models/playground/__test__/playground-navigation-state.test.tsx`
- `src/modules/models/playground/__test__/start-model-reply.test.ts`
- `src/modules/models/playground/__test__/stream-model-reply.test.ts`
- `src/modules/models/playground/__test__/use-model-playground.test.tsx`
- `src/modules/models/service/demo/detail/__test__/model-detail-data.test.ts`
- `src/modules/models/service/demo/detail/__test__/model-detail-locales.test.ts`
