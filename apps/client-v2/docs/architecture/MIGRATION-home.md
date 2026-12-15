# 首页与工作区演示迁移

状态：已核销；独立审查通过。
迁移单元：浏览平台能力与工作区演示，原生页面滚动查看三张卡片。
关联：[设计](DESIGN.md)、[施工](IMPLEMENTATION.md)。

## 1. 行为规格基线

`tests/showcase.test.js` 5例：项目合计128000/$35.70；请求成本来自catalog；三视图保留Production/Sample data/日期/Illustrative activity；sticky目标扣200/240/280；按目标更新active。

`tests/showcase-interaction.test.js` 11例：原生整页scroll；三稳定锚点；440px终态；40px露出和共同出口；倒序dots；reduced-motion instant；移动或左文过高normal flow；resize不移动页面；销毁清理与还原；重入单控制器；无workspace安全no-op。共16例，不删断言。

轮播还包含1900ms展开、首轮4000ms与后续3000ms/移动1800ms、focus/hidden/dialog/reduced-motion暂停、整卡CTA、连续反向切换和离屏卡片禁用焦点。保留这些未被旧测试覆盖的行为，新增浏览器/单元用例。

## 2. 审计与逐文件裁决

| 旧文件 | 裁决 | 审计状态/动作 |
| --- | --- | --- |
| index.html | 重构 | 已审计；hero、轮播三卡、provider strip、featured、showcase、quickstart、usecases、FAQ、closing逐组件 |
| homepage.js | 重写 | 已审计；catalog映射为React featured rows，不注入HTML |
| product-showcase.js | 重写 | 已审计；分离三视图/框体/scroll hook；原生滚动机制与清理保留 |
| showcase-data.js | 重构 | 已审计；typed facts与计算、scroll纯函数拆分 |
| carousel.js | 重写 | 已审计；React状态机、动画/暂停生命周期；无旧JS挂载 |
| hero-hover.js | 重构 | 已审计；组件ref与effect清理，保留眼睛/spotlight |
| routing-illustration.js | 重构 | 已审计；组件动画effect与清理 |
| usage-animation.js | 重构 | 已审计；指标计数/图表采样，生命周期清理 |
| border-beam.js | 重构 | 已审计；效果随组件生命周期销毁 |
| carousel.css | 重构 | 已审计；carousel组件工具类与owner动画keyframes |
| hero-eyes.css | 重构 | 已审计；HeroWords工具类保留geometry，keyframes就近 |
| homepage-preview.css | 重构 | 已审计；覆盖后的最终规则直接归所属组件Tailwind |
| homepage-content.css | 重构 | 已审计；工作区组件工具类保留卡片、sticky与响应式 |
| tests/showcase.test.js | 改写 | 5例React展示与纯函数同语义 |
| tests/showcase-interaction.test.js | 改写 | 11例适配React组件与scroll controller，断言目标不变 |

H-B03：初始1900ms不可见的轮播箭头仍可聚焦，展开前禁用，新增键盘可达性回归。H-B04：旧app丢弃动画cleanup，在Next客户端导航会累积资源；所有机制由effect返回cleanup。H-G01：工作区左文动态变高没有重测；ResizeObserver监听容器，locale改变重新布局。H-G02：移除项目总额/数量/预算硬编码，读共享项目事实。

## 3. 接口对照与测试矩阵

旧HTML/innerHTML渲染改独立React组件。showcase纯函数保持语义，展示字符串改ReactDOMServer。init/destroy重入断言适配effect mount/unmount/re-mount；销毁还原断言适配卸载后无遗留监听/RAF，不将旧控制器保留为兼容层。三个view、每个价格与日期必须保持。所有16例映射至home模块`__test__`。

## 4. 回滚

代码独立revert，无数据动作；不需要恢复数据库。

## 5. 验收

- [x] 16旧用例逐条等价，所有动画/监听清理有证据。
- [x] 首页桌面与移动视觉保持，仅品牌按用户要求替换。
- [x] sticky 200/240/280、40条/440边界与倒序导航真实浏览器通过。
- [x] 四门/覆盖率、reduced motion、后台与Dialog暂停通过。
- [x] 独立审查及假绿抽查无未处置偏差。

完整逐条旧用例见[48用例矩阵](TEST-MATRIX.md)，摘要不替代全部断言，含零值、未知视图与临界滚动位置。

## 6. 组件内 Tailwind 样式适配

布局、排版、颜色、边框、响应式与交互态由所属 TSX 的 Tailwind 工具类定义，保留 marker 类与 data 属性作为机制和测试查询点。轮播动态包装节点与边框光束由对应 React 组件传入工具类，控制器只负责资源和几何机制；原编号全局 CSS 不再作为首页样式接口。必要 keyframes 和可动画属性注册按所属动画就近保存，不承载布局规则。

SSR 组合测试原来使用完整 `class="featured-row"`、`class="walkthrough-card"` 及无属性 `<details>` 的正则计数。追加 Tailwind 类后这些字符串不再表达元素身份，改为 DOMParser 后按 `.featured-row`、`.walkthrough-card` 和 `details` 查询；断言仍分别为 6、3、5，未删除、跳过或降低断言。旧 16 个领域与滚动用例保持原语义。

## 7. 首页动画状态与减少动态效果回归

H-B05：旧 `app.js` 在装配时向 body 添加 `motion-enabled`，在 `visibilitychange` 时同步 `page-hidden`。React 迁移保留了这些祖先选择器，却遗漏其生产者，使 hero 入场动画未启用、SVG/CSS 动画在后台未暂停。首页 owner section 现由既有资源 effect 同步 motion preference 与页面可见性，三段入场的时长和 0.05/0.14/0.24 秒延迟不变；状态仅属于该首页 section，不修改 body，卸载时移除监听并还原 authored class 状态。单元回归覆盖初始正常/减少动态效果、偏好变化、后台/前台切换与卸载后停止响应。

H-B06：轮播展开后的 group + hover/active 选择器优先级高于减少动态效果下的 transform-none，悬停仍上移。所有 surface 悬停与按下位移现明确限定于 `motion-safe`，减少动态效果不再依赖低优先级规则抵消位移；原 6px 位移、按下比例及非减少动态效果下的过渡不变。必要动画 CSS 仍只有 keyframes/property 注册。

最终验收：[验证记录](VALIDATION.md)，包含四门、覆盖率、真实浏览器、双形态进程与假绿抽查结果。
