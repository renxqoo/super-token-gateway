# 模型广场与开发文档迁移

状态：已核销；独立审查通过。
迁移单元：查找模型、保存模型并携带所选模型阅读示例。
关联：[设计](DESIGN.md)、[施工](IMPLEMENTATION.md)。

## 1. 行为规格基线

- `tests/models.test.js` 14例：六ID/样本价格；严格查找；featured不变；全字段大小写搜索；组合筛选；收藏交集；input/output数值排序；K/M排序；名称与稳定相等排序；非法选项；组合URL；非法/重复参数；200字符边界与编码；省略默认并round-trip。
- `tests/examples.test.js` 中9例：5种语言值保留model/placeholder/token/prompt、shell引号、缺省model、文档model一致、markup注入隔离。其余5例归演示迁移。
- `tests/docs.test.js` 4例：五锚点全部解析、三键盘tabs对应唯一选中panel、恶意model在属性/文本/JSON均为数据、执行JS示例并断言HTTP请求体和输出。
- 合计27例，全部移植或按React载体改写。

## 2. 审计证据

B-CAT-1：`models.js` cleanup与`docs.js` destroy可删除后续实例的WeakMap注册，再次初始化将遗留监听。React effect自有清理，增加卸载/重挂回归。
D-CAT-1：HTML共享shell三份；移至layout。D-CAT-2：字符串escape/icon与业务渲染耦合；React文本与基础Icon处理。
G-CAT-1：catalog对象可变；使用readonly领域数据，不在消费方写全局状态。

B-CAT-2（P1）：真实Next生产导航中，访问`/models?q=Claude`后改为Gemini、进入Docs并后退，Router Cache可重新使用Claude的RSC页面seed。将seed在客户端挂载时写回URL会覆盖浏览器已恢复的Gemini历史条目。服务端seed仅负责SSR及首个hydration快照；浏览器订阅初始化必须先读取当前URL恢复页面Zustand store，再按同一状态规范化URL。`popstate`沿用该URL来源，收藏仍只在客户端hydrate，禁止缓存seed重写当前历史。

## 3. 逐文件裁决

| 旧文件 | 裁决 | 审计状态/动作 |
| --- | --- | --- |
| models.html | 重构 | 已审计；主内容拆CatalogPage、filters、row、empty，shell统一 |
| models.js | 重写 | 已审计；每页面Zustand工厂store、URL/收藏hooks；保留失败降级、popstate、storage、焦点恢复，修复B-CAT-2 |
| catalog-data.js | 重构 | 已审计；typed domain，保持六模型所有事实与纯函数语义 |
| catalog.css | 重构 | 已审计；所属组件Tailwind保留五列表格、1023/767/359断点、44px目标 |
| examples.js | 重构 | 已审计；生成函数进modules/examples；字符串文档改React分节 |
| docs.html | 重构 | 已审计；五锚点sidebar与内容装配 |
| docs.js | 重写 | 已审计；tabs state、roving tabindex、scroll/hash effect清理 |
| docs-page.css | 重构 | 已审计；所属组件Tailwind保留sticky与767横向导航 |
| tests/models.test.js | 改写 | 14例保留，Vitest+typed import |
| tests/examples.test.js | 改写 | 本单元9例，演示5例单列 |
| tests/docs.test.js | 改写 | 4例保留；HTML生成断言改renderToStaticMarkup/DOM |

## 4. 接口与行为对照

| 旧接口 | 新接口 | 原因 |
| --- | --- | --- |
| initModelExplorer + model:select | CatalogPage({onSelectModel, initialState, dialogOpen}) | SSR seed创建页面独立store，客户端以实际URL恢复导航状态，显式回调与弹窗保护 |
| filterCatalog/getCatalogModel/parseCatalogParams/serializeCatalogParams | catalog领域同名函数 | 行为保持，TS类型契约 |
| getExample | modules/examples/get-example | 单一生成实现 |
| getDocsMarkup/initDocsPage | DocsPage({model,onOpenConsole,onCopy}) | React安全渲染和生命周期 |
| /models.html /docs.html | /models /docs | 用户要求全Next重构且删除旧实现，不保留旧路径 |

## 5. 测试矩阵与装置适配

逐条语义保留在对应模块`__test__`。字符串文档断言改React渲染结果，不保留旧HTML生成器；JS示例执行仍验证完整请求和输出；新增B-CAT-1生命周期测试、URL/存储/焦点/键盘/hash测试。旧model query恶意字符串仍允许作为文本，不能只接受目录ID而收窄边界。

逐条完整名称与计划路径见[48用例矩阵](TEST-MATRIX.md)，每行覆盖用例全部断言，不以本页摘要替代。

B-CAT-2新增回归覆盖SSR缓存seed过期时的“修改搜索→离开→后退重挂”和恢复无筛选URL。原hydration用例保留全部筛选与URL断言，仅将浏览器地址装置设置为真实SSR请求使用的相同query；缺少query而期待seed覆盖URL不属于正确hydration契约。SSR静态HTML用例继续直接断言首屏已按seed筛选。

## 6. 回滚

代码提交可独立revert；无数据库/数据迁移动作。旧品牌收藏不迁移，用户裁决遵循零兼容接口；新key见DESIGN。

## 7. 验收

- [x] 27旧例语义保留与新增回归全绿。
- [x] 四门、领域覆盖率90/90/85和新增交互报告。
- [x] 模型→详情→所选model文档、筛选/收藏刷新、tabs键盘真实浏览器通过。
- [x] 对抗审查偏差处置清零。

实施审查B-I18N-1：SSR locale cookie可读但拒绝写入时，持久化旧值不能压过当前Zustand选择；新增真实provider回归保留旧cookie且当前UI切换成功。

## 8. 最小试运行验收

文档/示例与catalog领域先行迁移已通过：57个Vitest用例，lint 0 error/0 warning、typecheck、Next静态build均成功；Playwright开发形态2/2、静态产物2/2，结束后4187/4191无残留监听。独立对抗审查发现B-I18N-1并修复；81组示例输出、2184组目录筛选/序列化对照一致。旧27例完整保留；preview旧5例也已移植。全src扩展范围行75.33%、函数70.46%、分支72.72%；这不是旧四数据模块分母，领域阈值90/90/85保持且通过。DOM环境为happy-dom，失败storage测试使用完整Storage facade并断言失败分支spy调用，避免绑定方法造成假绿。

组件样式批次：catalog/docs布局、色彩、排版、响应式与交互状态由各TSX的Tailwind工具类拥有；通用容器与按钮使用公共Container/Button，两域不依赖src/styles。文档重复展示规则由DocsInlineCode、DocsSectionHeading、DocsCodeSurface和DocsCodeBlock拥有。原文档测试改用DOMParser按code文本、导航锚点和响应code节点抽取，替代要求class完全相等或pre/code无属性的正则；保留原用例名称、模型值、安全注入向量、五锚点数量与全部请求/响应断言，不把工具类字符串当行为规格。

B-STYLE-2：深色代码语言tab移除hover:text-foreground，未选中Python/JavaScript悬停维持#a5acb8，选中tab仍为白色。真实浏览器回归同时验证两种未选中语言悬停颜色与选中颜色，避免静态样式采样遗漏交互状态。

最终验收：[验证记录](VALIDATION.md)，包含四门、覆盖率、真实浏览器、双形态进程与假绿抽查结果。
