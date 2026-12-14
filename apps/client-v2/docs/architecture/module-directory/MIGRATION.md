# 业务模块目录迁移

状态：已核销；设计、实施和迁移验收合并记录。

## 设计与范围

用户裁决：全部业务模块统一放入src/modules，移除src/features，不保留旧路径别名。认证模块的平铺和Hook接口规范见[认证迁移](../auth-module/MIGRATION.md)。其余catalog、console、demo、docs、examples、home、model-detail仅搬移目录与引用，保留现有内部层级。

公开入口、参数、HTTP/DTO、Cookie、持久化、异步时序、UI、路由、国际化和演示数据行为保持。App Router页面与路由内状态仍归src/app；通用组件与函数仍归components和lib。此操作不新增请求、订阅、计时器或运行时对象，运行成本不变。

## 审计与施工

453个文件逐一映射；首页6个动画CSS和全部JSON原样复制。独立只读审计核对静态依赖、公共入口、跨模块装配、异步清理与资源路径；未确认需要随本波改变行为的缺陷或重复提取。十二语言保持同语种装配，zh-tw入口对应zh-TW资源。

影响面：App页面和布局、共享布局、国际化聚合、e2e源引用、模块公共入口、架构边界和样式所属规则、覆盖率路径及当前目录文档。既有覆盖率阈值不变，禁止features目录和所有旧业务导入；内部私有文件仍禁止跨模块引用。console的routes、console-types、analytics/index和billing/index保留明确入口。

认证迁移已作为试运行通过四门、独立行为对照与61条相关浏览器旅程。本批沿用同一流程：保存搬迁前内容和测试清单，按解析目标更新引用，移除旧目录，先目标单测及架构检查，再四门、独立AST/资源对照和涉及页面的浏览器旅程。禁止删除或减弱既有断言。

## 接口对照

| 旧路径 | 当前路径 | 契约 |
| --- | --- | --- |
| src/features/<module>/<path> | src/modules/<module>/<path> | 导出、签名和运行行为不变 |
| src/features/<module>/messages | src/modules/<module>/messages | 同语种JSON及消息入口不变 |
| src/features/home/animation | src/modules/home/animation | 样式内容及导入顺序不变 |

## 回滚

没有数据、配置值或依赖版本迁移；回滚无数据动作。用户提交后可按该提交反向应用文件和引用映射，保持单一路径；本任务不commit、push或提交PR。

## 验收

- [x] 453个原文件全部有唯一目标；旧目录不存在，无兼容入口。
- [x] 原有测试逐条保留，AST与CSS/JSON内容对照无未裁决偏差。
- [x] 架构与覆盖率规则只使用modules，旧路径负例继续拒绝。
- [x] lint、typecheck、build、test与双形态冒烟通过。
- [x] 涉及页面浏览器旅程通过，覆盖率达到原阈值。
- [x] README、AGENTS和当前架构定位同步；用户在途修改保留。

## 逐文件裁决

| 模块 | 文件 | 映射与裁决 |
| --- | --- | --- |
| catalog | 73 | [catalog](catalog.md) |
| console | 123 | [console](console.md) |
| demo | 32 | [demo](demo.md) |
| docs | 35 | [docs](docs.md) |
| examples | 7 | [examples](examples.md) |
| home | 95 | [home](home.md) |
| model-detail | 88 | [model-detail](model-detail.md) |

## 测试迁移矩阵

Vitest list基线：44个文件，207个列出的用例；参数化运行总数以最终门禁为准。全部移植，无删除或跳过。

| 原测试 | 目标 | 列出用例数 |
| --- | --- | --- |
| `src/features/catalog/__test__/catalog-card.test.tsx` | `src/modules/catalog/__test__/catalog-card.test.tsx` | 6 |
| `src/features/catalog/__test__/catalog-integrity.test.ts` | `src/modules/catalog/__test__/catalog-integrity.test.ts` | 2 |
| `src/features/catalog/__test__/catalog-page.test.tsx` | `src/modules/catalog/__test__/catalog-page.test.tsx` | 5 |
| `src/features/catalog/__test__/catalog-shortcut.test.tsx` | `src/modules/catalog/__test__/catalog-shortcut.test.tsx` | 1 |
| `src/features/catalog/__test__/catalog-ssr.test.tsx` | `src/modules/catalog/__test__/catalog-ssr.test.tsx` | 3 |
| `src/features/catalog/__test__/catalog-storage.test.tsx` | `src/modules/catalog/__test__/catalog-storage.test.tsx` | 8 |
| `src/features/catalog/__test__/model-navigation.test.tsx` | `src/modules/catalog/__test__/model-navigation.test.tsx` | 3 |
| `src/features/catalog/__test__/models.test.ts` | `src/modules/catalog/__test__/models.test.ts` | 14 |
| `src/features/console/__test__/console-session-provider.test.tsx` | `src/modules/console/__test__/console-session-provider.test.tsx` | 2 |
| `src/features/console/__test__/console-store.test.ts` | `src/modules/console/__test__/console-store.test.ts` | 12 |
| `src/features/console/__test__/key-budget-locale.test.tsx` | `src/modules/console/__test__/key-budget-locale.test.tsx` | 2 |
| `src/features/console/__test__/keys-page.test.tsx` | `src/modules/console/__test__/keys-page.test.tsx` | 4 |
| `src/features/console/analytics/__test__/dashboard-page.test.tsx` | `src/modules/console/analytics/__test__/dashboard-page.test.tsx` | 1 |
| `src/features/console/analytics/__test__/download-usage-csv.test.ts` | `src/modules/console/analytics/__test__/download-usage-csv.test.ts` | 2 |
| `src/features/console/analytics/__test__/usage-page.test.tsx` | `src/modules/console/analytics/__test__/usage-page.test.tsx` | 3 |
| `src/features/console/analytics/__test__/usage-request-time.test.tsx` | `src/modules/console/analytics/__test__/usage-request-time.test.tsx` | 1 |
| `src/features/console/analytics/domain/__test__/usage-domain.test.ts` | `src/modules/console/analytics/domain/__test__/usage-domain.test.ts` | 9 |
| `src/features/console/billing/__test__/billing-domain.test.ts` | `src/modules/console/billing/__test__/billing-domain.test.ts` | 4 |
| `src/features/console/billing/__test__/billing-locale.test.tsx` | `src/modules/console/billing/__test__/billing-locale.test.tsx` | 2 |
| `src/features/console/billing/__test__/billing-pages.test.tsx` | `src/modules/console/billing/__test__/billing-pages.test.tsx` | 6 |
| `src/features/console/billing/__test__/billing-payment.test.ts` | `src/modules/console/billing/__test__/billing-payment.test.ts` | 4 |
| `src/features/demo/__test__/demo-store.test.ts` | `src/modules/demo/__test__/demo-store.test.ts` | 2 |
| `src/features/demo/__test__/preview-data.test.ts` | `src/modules/demo/__test__/preview-data.test.ts` | 3 |
| `src/features/demo/__test__/sample-animation.test.ts` | `src/modules/demo/__test__/sample-animation.test.ts` | 4 |
| `src/features/docs/__test__/docs-interactions.test.tsx` | `src/modules/docs/__test__/docs-interactions.test.tsx` | 7 |
| `src/features/docs/__test__/docs.test.tsx` | `src/modules/docs/__test__/docs.test.tsx` | 7 |
| `src/features/examples/__test__/get-example.test.ts` | `src/modules/examples/__test__/get-example.test.ts` | 2 |
| `src/features/home/__test__/animation.test.ts` | `src/modules/home/__test__/animation.test.ts` | 4 |
| `src/features/home/__test__/carousel.test.ts` | `src/modules/home/__test__/carousel.test.ts` | 11 |
| `src/features/home/__test__/featured-entry.test.ts` | `src/modules/home/__test__/featured-entry.test.ts` | 8 |
| `src/features/home/__test__/featured-model-navigation.test.tsx` | `src/modules/home/__test__/featured-model-navigation.test.tsx` | 1 |
| `src/features/home/__test__/home-animation-state.test.ts` | `src/modules/home/__test__/home-animation-state.test.ts` | 4 |
| `src/features/home/__test__/home-page.test.tsx` | `src/modules/home/__test__/home-page.test.tsx` | 6 |
| `src/features/home/__test__/showcase-interaction.test.ts` | `src/modules/home/__test__/showcase-interaction.test.ts` | 12 |
| `src/features/home/__test__/showcase.test.tsx` | `src/modules/home/__test__/showcase.test.tsx` | 5 |
| `src/features/home/carousel/__test__/get-carousel-expand-delay.test.ts` | `src/modules/home/carousel/__test__/get-carousel-expand-delay.test.ts` | 3 |
| `src/features/model-detail/__test__/calculate-model-cost.test.ts` | `src/modules/model-detail/__test__/calculate-model-cost.test.ts` | 4 |
| `src/features/model-detail/__test__/model-detail-direction.test.tsx` | `src/modules/model-detail/__test__/model-detail-direction.test.tsx` | 2 |
| `src/features/model-detail/__test__/model-detail-navigation.test.tsx` | `src/modules/model-detail/__test__/model-detail-navigation.test.tsx` | 4 |
| `src/features/model-detail/__test__/model-integration.test.tsx` | `src/modules/model-detail/__test__/model-integration.test.tsx` | 1 |
| `src/features/model-detail/__test__/model-overview.test.tsx` | `src/modules/model-detail/__test__/model-overview.test.tsx` | 7 |
| `src/features/model-detail/__test__/model-parameters.test.tsx` | `src/modules/model-detail/__test__/model-parameters.test.tsx` | 7 |
| `src/features/model-detail/__test__/model-playground.test.tsx` | `src/modules/model-detail/__test__/model-playground.test.tsx` | 8 |
| `src/features/model-detail/__test__/normalize-playground-parameters.test.ts` | `src/modules/model-detail/__test__/normalize-playground-parameters.test.ts` | 1 |


## 浏览器装置适配

首页既有“capability controls, playground and console navigation”旅程仍按匿名用户可进入Dashboard准备前置条件。当前console页面已有真实认证守卫，浏览器实测匿名跳转登录页，其他137条通过。该用例使用现有signInForTest完成真实登录前置，再执行原首页、弹窗和控制台断言；不删除或弱化断言，不修改认证与导航行为。此适配属于既有认证接入后的测试准备修正。


## 验收结果

- 453个文件均有唯一目标：314个TS/TSX在仅归一化模块定位后AST完全等价，132个JSON与7个CSS逐字节一致。既有126个auth文件与本批搬迁前完全一致。
- 44个原业务测试文件的207个Vitest list条目全部保留；参数化后全仓111个测试文件、961条用例通过，无skip或删除断言。lint零错误零警告，typecheck与build通过。
- 全仓覆盖率：语句92.36%（3399/3680）、分支88.17%（1990/2257）、函数89.72%（987/1100）、行94.32%（3075/3260），与本批搬迁前完全一致；全部原分组阈值通过。
- 开发与生产进程分别通过2条真实浏览器冒烟，进程与端口清理完成。
- 21个受影响浏览器测试文件共138条旅程完成验证：首次137通过，首页登录前置适配后对home/header/console/auth-isolation的26条定向复跑全部通过。断言与产品行为保持。
- 独立审查核对逐文件AST、资源、引用、公开入口、服务端隔离、覆盖率实际匹配及测试断言；无遗留偏差，无待迁文件。
- 架构规则拒绝全部features目标和旧目录；9个非auth覆盖率规则匹配生产文件数依次为3、1、5、3、1、9、4、1、5。用户AGENTS在途修改保留；无commit、push或PR操作。

全站公共文案归属与验收见[公共文案目录迁移](site-messages.md)。
