# 网站装配与本地演示迁移

状态：已核销；独立审查通过。
迁移单元：共享导航、弹窗、控制台、密钥和模拟模型访问。

## 1. 基线与逐文件裁决

| 旧文件 | 裁决 | 审计状态/动作 |
| --- | --- | --- |
| app.js | 重写 | 已审计；494行混合shell/弹窗/复制/代码/动画；显式React状态、分功能组件、共享provider |
| preview-data.js | 重构 | 已审计；三个固定响应、安全缺省、空prompt拒绝；返回新对象 |
| styles.css | 重构 | 已审计；共享布局和基础组件Tailwind工具类保留geometry |
| content.css | 重构 | 已审计；功能展示规则改所属React组件工具类，删除全局层叠 |
| home.css | 重构 | 已审计；响应式和排版由对应组件Tailwind变体拥有 |
| site-ui.css | 重构 | 已审计；header/footer组件工具类保留颜色与布局 |
| theme.css | 重构 | 已审计；字体与semantic tokens统一至app/theme.css |
| tailwind.input.css | 重构 | 已审计；改Next全局入口与TSX扫描，删除旧source路径 |
| build.mjs | 不移植 | 已审计；Next build负责；用户明确删除离线HTML |
| server.mjs | 不移植 | 已审计；标准Next dev/start替代，无自建后端 |
| scripts/check.mjs | 不移植 | 已审计；typecheck/lint/build覆盖旧语法CSS检查 |
| eslint.config.js / .htmlvalidate.json | 不移植 | 已审计；oxlint类型感知与React TSX替代 |
| package.json / package-lock.json | 重构/不移植 | 已审计；Bun精确锁定依赖、移除npm锁 |
| standalone.html / docs-standalone.html / models-standalone.html | 不移植 | 用户裁决删除离线交付 |
| dist/** | 不移植 | 跟踪的重复生成产物删除，Next产物不入库 |
| assets/** / favicon.svg | 复制 | 已审计；移public并保留授权 |
| .openai/hosting.json | 不移植 | 已审计；静态hosting不适用SSR，删除旧配置，不执行发布 |
| README.md | 重写 | 已审计；只描述当前运行方式、功能及验证 |
| docs/*.md / previews/** | 归档/保留 | 历史设计集中docs/CHANGELOG.md，截图保留为历史参考 |
| AGENTS.md / .oxlintrc.json / .oxfmtrc.json | 用户文件 | 已读取；用户明确授权与当前全部改动一并提交 |

## 2. 行为与缺陷

五个旧preview用例：三个model各自响应/label/tokens/cost一致且返回新对象、空/非文本拒绝、unknown/prototype安全缺省。移至demo同目录测试，数量和断言保持。

控制台保留overview/tokens/logs/billing四视图、创建会话内示例key（名称trim/32字符、随机值）、切视图仍可复制。playground三模型切换/重播、先等待再逐字响应、关闭与切模型取消。状态固定五provider未连接提示。模型详情保留输入/输出各自0..1e9钳制，价格展示<1为6位否则2位。

B-SHELL-1：旧动画/全局监听无统一卸载入口，页面切换/重挂可遗留回调。React effect统一清理，回归覆盖取消与重挂。B-SHELL-2：旧控制台日志和项目演示价格/预算与showcase重复且不一致；以已有完整单测约束的showcase-data项目事实为唯一来源；控制台统一Playground $8.70、Development $2.20/$25，修复同一key的矛盾并新增回归。

## 3. 适配与测试

旧全局委托点击改显式回调；clipboard失败保留可理解的手工复制提示，当前浏览器标准API作为唯一复制接口，不新增已废弃execCommand兼容实现。Base UI负责Dialog焦点/关闭/遮罩，所有退出必须释放动画与滚动锁。示例凭据前缀统一为`oa_demo_`，不保留旧品牌前缀。

新增测试覆盖成本钳制、空key名/名称长度/随机格式、复制成功失败、菜单Escape/导航、对话框取消/焦点、动画取消。真实浏览器覆盖受影响旅程与无实际模型请求。

## 4. 回滚与验收

无后端或数据迁移。每批提交可独立revert。

- [x] 5旧preview用例与新增回归通过。
- [x] Next源码/构建产物真实进程冒烟通过，终止后无残留端口。
- [x] 四门全绿、覆盖率数字如实记录。
- [x] 旧HTML/JS/构建器删除，无兼容路径、无代码注释、所有文件≤400行。
- [x] 用户授权的全部现存改动纳入交付，包含规则、工具配置和首页样式。

完整逐条旧用例见[48用例矩阵](TEST-MATRIX.md)，摘要不替代全部断言，含零值、未知视图与临界滚动位置。

## 5. 未有旧测试的行为映射

| 旧行为 | 新owner | 回归位置 |
| --- | --- | --- |
| `/`键无ctrl/meta、非编辑区域、无Dialog时聚焦model search | catalog键盘hook | catalog/__test__/catalog-shortcut.test.tsx |
| Playground关闭重开保留最近选择 | demo provider持有model ID | components/layout/__test__/site-session.test.tsx 与e2e |
| scrollY>10时header加is-scrolled | layout header effect | layout/__test__/site-header.test.tsx 与e2e |
| app.js代码tabs方向/Home/End | 原首页已无#code-example和.code-language-tabs，该段是不可达旧代码；实际可达文档tabs迁DocsPage | docs/__test__/docs-interactions.test.tsx；删除不可达旧机制无需创造新UI |
| 菜单Escape/导航关闭、Dialog Escape/遮罩/焦点恢复 | layout、Base UI Dialog | layout和demo测试、e2e |

B-SHELL-3：reduced-motion中途完成后未推进内部打字进度，visibility恢复会把完整响应退回部分文字；finish同时终结位置和requesting，新增媒体偏好→后台→前台交错回归。

B-SHELL-4：创建示例密钥遗漏旧成功公告；共享通知生命周期独立到createDemoNotices，创建/复制/endpoint成功与失败使用消息key与live region，创建成功由浏览器旅程和会话测试覆盖。

B-SHELL-5：Zustand通知资源在React StrictMode的模拟卸载后永久停用，开发形态复制成功无公告；真实dev冒烟捕获，资源激活/销毁配对并增加StrictMode创建密钥公告回归。生产与开发形态都必须验证，不能仅看生产测试。

B-I18N-2：五个可达导航/演示组的读屏名称遗漏本地化，已归入site/demo消息目录，中文SSR与客户端交互回归验证语义名称随locale变化。

## 6. Tailwind组件样式批次

共享布局/UI/demo布局和响应式样式归所属TSX；Container、Wordmark、FooterGroup、Table、Badge、ToggleButton、DemoKicker/Notice/Metrics及CostCalculator复用单一规则。Dialog保持实际81/73px标题栏、表格横向滚动、桌面/移动不同footer和reduced-motion；globals只保留主题/reset。B-STYLE-1：tailwind-merge默认不识别自定义control/pill圆角token，组件传入16px/10px仍被基础12px覆盖；通过正式theme扩展修复并加回归。排版迁移显式保留原继承行高，不让text-sm/text-xs默认行高覆盖设计。

B-I18N-3：模型详情末尾的价格单位短句仍固定英文；归入next-intl消息目录并新增中文回归，英文显示保持原值。

最终验收：[验证记录](VALIDATION.md)，包含四门、覆盖率、真实浏览器、双形态进程与假绿抽查结果。
