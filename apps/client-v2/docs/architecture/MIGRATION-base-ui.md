# Base UI 基础组件迁移

状态：实现与验证已核销；独立审查通过；按用户授权提交并推送当前分支。

## 1. 设计与用户裁决

用户明确要求shadcn使用Base UI，移除Radix UI。沿用当前分支，不修改首页设计、业务Zustand状态、SSR路由、i18n或持久化契约。基础交互唯一依赖为官方 `@base-ui/react`，按npm registry最新稳定版本精确锁定；shadcn配置改为 `base-nova`。

Base UI Button只承载操作按钮；导航独立ButtonLink使用Next Link，和Button共享同一份cva变体，保留原生链接角色、href与键盘/新标签页语义。删除asChild接口及全部调用，不保留Slot兼容实现。Dialog保留现有open/onOpenChange受控接口，使用Root/Portal/Backdrop/Popup/Title/Close；焦点、遮罩和滚动锁交由Base UI管理。

公开受影响面：Button移除asChild，新增ButtonLink；Dialog调用接口不变。无HTTP/DTO、持久化和后台任务变更。Portal/焦点/滚动锁的浏览器资源必须随Dialog关闭或卸载清理，不新增全局监听、useEffect或useCallback。

官方依据：[shadcn Base Button](https://ui.shadcn.com/docs/components/base/button)、[Base UI Button](https://base-ui.com/react/components/button)、[Base UI Dialog](https://base-ui.com/react/components/dialog)、[shadcn手工配置](https://ui.shadcn.com/docs/installation/manual)。Base UI明确要求导航链接直接保持a语义；不采用强制button角色的render链接。

## 2. 审计与逐文件裁决

| 文件 | 裁决与行为映射 |
| --- | --- |
| components/ui/button.tsx | 重写；Slot替换Base UI Button，原几何/颜色/cva变体不变 |
| components/ui/button-variants.ts | 抽取；唯一按钮视觉规则，Button及ButtonLink复用 |
| components/ui/button-link.tsx | 新载体；Next Link直接使用共享样式，不实现第二套交互原语 |
| components/ui/input.tsx | 重写；使用官方base-nova同款Base UI Input，保留label、type、value/onChange、ref与Tailwind样式 |
| components/ui/dialog.tsx | 重写；Overlay映射Backdrop，Content映射Popup；可访问标题、Close、受控Escape/外部关闭、焦点恢复保持 |
| home/hero-section、closing-section、quickstart，catalog/catalog-outro，docs/docs-next，demo/model-details | 改写；6处asChild链接迁ButtonLink，既有href/文案/图标/布局保持 |
| components/layout/site-header.tsx | 修复B-UI-1：移动菜单打开Dialog前将焦点交给持久菜单开关，避免恢复到已隐藏的菜单按钮；不新增effect |
| package.json、bun.lock | 替换；清除radix-ui及所有@radix-ui依赖，精确锁定Base UI |
| components.json | 改写；base-nova，保持现有主题与Tailwind路径 |
| DESIGN、MIGRATION-shell、README | 同步当前Base UI规范，不保留错误依赖描述 |

## 3. 测试计划与验收

既有126个单测保留，旧48例迁移矩阵不变。Dialog、Button、ButtonLink和Input测试置于各自ui/__test__；优先验证行为，不锁死第三方DOM结构。按钮验证默认type、disabled、点击及表单提交；输入验证label、受控输入与ref；链接验证真实href/link角色与共享几何；Dialog验证可访问名称、打开/关闭/重开、Escape、Close、初始焦点、受控切换与原触发器恢复。后台资源由既有控制台/在线调用测试继续覆盖。

浏览器增加共享弹窗回归：Tab/Shift+Tab焦点不逃逸；Escape、Close和真实遮罩点击关闭并恢复触发器；关闭/站内导航/卸载释放滚动锁，保留原有滚动位置和可用性；切换控制台视图不重置弹窗焦点。复用e2e/layout与models的详情→文档旅程，校验桌面/移动81/73px标题栏和800/366px宽度。全站按钮组件变更同时回归首页调用/控制台及文档默认冒烟，不执行无关全量旅程。原models浏览器中的Radix专属data-scroll-locked断言替换为实际computed overflow与可滚验证，避免更换依赖后断言恒绿；移动菜单触发器卸载时焦点必须落在仍存在且可用的页面位置。

四门：lint 0/0、typecheck、SSR build、test（Vitest覆盖率与dev/start双形态冒烟），领域覆盖率阈值不变。四门后由独立只读审查者核对行为映射、测试断言及依赖清除，再按用户授权提交并推送origin同名功能分支。回滚以本批独立提交revert，无数据迁移。

- [x] 方案独立审查完成。
- [x] Radix与asChild彻底移除，Base UI配置正确。
- [x] 既有用例与新增行为回归通过，样式保持。
- [x] 四门及受影响浏览器旅程通过，覆盖率如实记录。
- [x] 独立实现审查、假绿抽查清零；用户授权的全部现存改动一并交付。

## 4. 迁移回归记录

B-UI-1：移动菜单中的console触发器随菜单关闭而隐藏，Base UI默认返回的此前焦点不可用。真实浏览器已复现关闭后菜单开关未获焦点，独立header单元用例同时复现焦点仍在隐藏按钮。菜单打开Dialog前由显式事件将焦点移至持久开关，让Base UI自有默认恢复机制管理整个弹窗生命周期；不在通用Dialog中耦合菜单选择器或自建全局恢复监听。

焦点测试装置适配：Base UI的FocusGuard在requestAnimationFrame中将Tab边界焦点移入Popup。浏览器断言等待实际Popup包含activeElement，再验证反向/正向闭环，避免把库内部一帧的guard转移当作页面焦点逃逸；不跳过双向焦点断言。

## 5. 验收与交付

四门通过：lint 0 error / 0 warning、typecheck、SSR build、135个Vitest用例（32文件）与开发/生产各2例真实进程冒烟。14个受影响独立浏览器旅程通过（home5、models4、layout3、docs2）；原领域阈值不变。完整覆盖率和行为证据见[验收记录](VALIDATION.md)：行92.73%、函数87.72%、分支79.66%、语句89.71%。Base UI源码与最终diff由未参与实现的审查者独立核对，无未处置偏差或断言弱化。

源码、package.json、bun.lock不再包含Radix依赖或asChild实现；shadcn配置base-nova已按官方schema核对。锁文件根名称与package.json统一oneaster，`bun install --frozen-lockfile`验证无依赖漂移。使用Base UI的默认焦点/滚动锁资源管理，没有新增Effect或Callback。

首页Hero的命令栏样式与ButtonLink修改完整保留。用户明确授权“push所有代码”，将本批全部互依组件/调用点、首页样式及原暂存的AGENTS、oxlint、oxfmt配置一并提交，通过origin/codex/architecture-modularization交付。提交前重新运行四门，135个Vitest用例与开发/生产冒烟全部通过。
