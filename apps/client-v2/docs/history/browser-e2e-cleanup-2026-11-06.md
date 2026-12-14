# 浏览器回归清理记录

范围：PR #19 的 `cleanup/remove-dead-tests` 分支。浏览器回归按可观察的导航、发布数据、表单提交、错误恢复、复制和键盘交互裁决。移动视口仅在需要打开移动菜单或验证视口变化后的交互时设置，不断言固定宽度、列数、坐标、边距或截图。

| 处理范围 | 裁决与保留保障 |
| --- | --- |
| `catalog-cards`、`catalog-loading`、`catalog-prices`、`catalog-views` | 删除按屏宽重复运行的列数、占位图尺寸、滚动条和表格位置检查；保留发布卡片与详情链接、筛选切换、分页、价格、价格弹窗和键盘切换。 |
| `model-content-width`、`table-style`、`branding` | 删除只验证容器宽度、表格像素样式及品牌图标尺寸的整份规格；详情数据和价格见 `model-detail-layout`、`model-detail-video-pricing`，品牌首页链接见 `home`、`header`。 |
| `home-visual`、`model-capabilities` | 删除依赖未发布首页活动或能力数据的用例。首页目的地与已发布活动切换分别由 `home`、`native-content` 验证；能力弹窗的数据与键盘行为由 `src/modules/models/capabilities/__test__` 的组件用例验证。 |
| `home-model-cards`、`home`、`header`、`footer-models`、`faq-shared`、`pricing-page`、`locales` | 移除标题折行、行列排布、宽度矩阵和截图；保留 CMS 身份、目录链接、语言选择、移动导航、FAQ 展开及价格筛选。未发布首页 FAQ 不再作为浏览器前置条件。 |
| `model-detail-header`、`model-detail-layout`、`model-detail-content-visibility`、`model-detail-video-pricing`、`playground` | 移除详情几何、价格容器尺寸和工作区左右排布检查；保留原生锚点、发布价格与代码、复制、试用请求及结果。 |
| 认证、控制台、支付与故障页面规格 | 移除控件像素、弹窗坐标、滚动宽度和无断言截图；保留认证错误、密钥创建与筛选、订单归属、支付状态、RTL 文案、故障恢复与焦点交互。CMS 故障时仅有“全部”分类，恢复后再验证完整分类数量。 |

清理期间，控制台移动菜单打开后焦点仍留在外部触发按钮；原键盘路径因此失败。`ConsoleMobileMenu` 为关闭按钮设置初始焦点，复测确认 Shift+Tab 留在弹窗内、Escape 后焦点恢复。旧 `/home-v2`、`/home-v3` 专用重定向及对应测试已删除；没有新增旧地址的 HTTP 状态断言。`/assets/home-v2/` 媒体路径仍被正式页面使用。

验证：`bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 均通过。单测 305 文件、3465 用例；开发与生产冒烟各 14 用例。全仓聚合覆盖率 statements 84.53%（8209/9711）、branches 79.76%（7578/9501）、functions 83.62%（2273/2718）、lines 86.69%（7293/8412）；`vitest.config.ts` 配置内覆盖率门禁通过。受影响的定向浏览器回归及路由 SEO 用例共 207/207 通过。
