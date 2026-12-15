# 文档章节导航

文档正文、章节顺序、标题和锚点来自 Payload。服务端输出实际的标题 ID 与 `href="#章节锚点"` 链接，初始带 fragment 的请求和未加载 JavaScript 的页面均可使用浏览器原生导航。

浏览器负责同页锚点、键盘 Enter 和历史记录的滚动；Next.js 负责客户端路由进入文档时的 fragment 定位。两者都沿用根元素的 `scroll-padding-top`：桌面 96px，窄屏 80px。文档导航模块只观察 hash、滚动和窗口大小以更新 `aria-current="location"`，不另外调用滚动 API，不安排延迟锚点修正，因此后续手动滚动仍由用户控制。

监听器与合并的 animation frame 在页面卸载时释放。章节高亮使用同一份 CSS scroll padding，并允许 4px 的像素舍入误差；JavaScript 加载期间链接保持可访问。

## 回归验证

`e2e/docs.spec.ts` 保留代码 Tab、Home/End、语言切换、精确复制、XSS、客户端导航、hash 与历史断言，并验证锚点的 4px 几何对齐。额外旅程覆盖浏览器滚动途中 hydration、同一 hash 的键盘再次导航、手动返回顶部，以及禁用 JavaScript 的初始 fragment。

受控 hydration 旅程只延迟实际 Next.js 脚本响应，在原生链接已开始滚动后恢复下载；不替换滚动 API、不禁用平滑滚动、不扩大超时或误差。单元测试验证章节选中、手动滚动更新和 StrictMode 清理，并约束导航观察器不发起额外滚动。

## 缺陷记录

CI run `39865177851` 在请求章节点击后出现 23.25px 偏移。trace 中第一次即时滚动停在 `scrollTop=1819`，下一次原生平滑滚动帧又将其推进到 1842；字体响应在实际点击前约 319ms 已结束，标题布局没有变化。原因是浏览器原生锚点滚动与文档 `hashchange` 监听器的即时 `scrollIntoView` 同时操作同一个滚动位置。

隔离 production 回归通过延迟脚本，在 hydration 期间复现旧实现 49.25px 偏移。修复移除文档监听器的重复滚动，保留浏览器与路由的原生行为以及所有导航断言。具体本地与 CI 验收数字以 [交互验收记录](./ACCEPTANCE.md) 为准。
