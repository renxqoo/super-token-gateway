# 导航菜单客户端验证

客户端消费 interface 的 `navigationMenus.site-header`，菜单通过 `SitePublicationProvider` 独立传递；`site=null` 不丢失导航。桌面与移动共享已发布数组，空菜单、缺失或非法菜单均省略导航，不阻断页面，也无固定入口兜底。创作消息不控制菜单显隐，隐藏顶部入口不移除创作路由或模型详情入口。

契约来源为 CMS `bun run client:generate` 的 `packages/api-client/src/public-content.generated.ts`。本次客户端 `src/lib/content/contracts.generated.ts` 与该产物逐字一致。严格解析入口 `modules/site/navigation.server.ts` 通过显式公共边界供 interface 使用，避免站点读取与 interface 解析的运行时依赖环。

## 已执行验证

| 检查 | 结果 |
| --- | --- |
| 修复前发布菜单 UI 回归 | 5 例失败：固定列表忽略发布顺序与标签，缺菜单和空菜单仍显示固定入口 |
| 相关 Vitest | 25 文件、304 例通过；覆盖 site、layout、i18n、interface HTTP 装置、浏览器计划、真实发布探针与 llms |
| `bun run lint` | 通过，架构检查与类型感知 oxlint 无错误警告；1552 文件格式检查通过 |
| `bun run typecheck` | 通过，Next 类型生成与两个 TypeScript 工程通过 |
| header、docs、隐藏创作入口的定向生产浏览器回归 | 6 例通过；独立生产测试构建成功 |
| `bun run test:e2e e2e/navigation-menus.spec.ts e2e/header.spec.ts e2e/docs.spec.ts` | 12 例通过：导航 6 例、既有 header/docs 6 例；独立生产测试构建成功 |
| 长菜单修复前浏览器回归 | en/ar 2 例失败：1024px 下头部 scrollWidth 分别为 68104px/30411px；控制台和注册超出视口 |
| 长菜单修复相关 Vitest | 4 文件、29 例通过；layout、语言根布局、发布导航与文档链接 |
| `git diff --check` | 通过 |

单测通过公开 interface 和 UI 入口验证菜单 null/空、UUID、时间、变体、target、安全 URL、重复行、最大行数、site=null 的 server layout 装配、en/zh/ar 标签与顺序、最长分段高亮与同路径首项、文档语言映射和显式外链。移动菜单的外跳、`_blank` 与修饰键点击继续关闭，回调只执行一次；Esc 与点击关闭后的焦点恢复保持有效。

浏览器使用隔离 CMS/Core 装置：隐藏创作入口时仍可直达创作页并从模型详情进入；上游发布启用项后，同一客户端的桌面和移动菜单恢复入口。en/zh/ar 的菜单顺序、高亮、文档目标与 Esc 焦点恢复均验证通过。受控菜单发布旅程纳入现有顺序执行的 publication-faults 组，避免修改共享上游时干扰其他旅程。

桌面导航在可用宽度内横向滚动，长标签以省略号显示；内容溢出或标签被截断时，显式显示复用同一完整菜单弹窗的导航按钮。键盘焦点即时滚入导航视区。弹窗内长连续标签完整换行，逐项焦点保留轮廓所需空间；ResizeObserver 随菜单变化重建并在卸载时断开。普通短菜单保持原有排列与单行视觉。

长菜单浏览器使用每语言 20 项、每项 256 字符的发布输入，验证 en/ar 的首页、模型列表、模型详情在 1024px 下控制台和注册均可点击；1024/1440px 下逐项 Tab 与指针可达；320/390px 下完整标签换行且无横向溢出，逐项焦点轮廓在滚动区内可见，控制台和注册可经键盘到达，Esc 和选项点击均关闭弹窗并恢复焦点。

## 集成版本完整检查

协调者在独立修复复查通过后的相同运行时代码上执行正式生产构建和完整测试，再将逐文件一致的结果集成回原 main 工作区。

| 检查 | 实际结果 |
| --- | --- |
| `bun run build` | 通过，使用 CI 的生产 site/content origin |
| `bun run test` | 358 文件、4251 个单测全部通过；覆盖率门禁失败，组合入口在单测覆盖率阶段退出 1 |
| `bun run test:smoke` | 独立执行通过，开发和生产各 12 项，共 24 项 |

完整单测实际覆盖率：statements **83.86%**（12240/14595）、branches **79.86%**（11257/14095）、functions **83.55%**（3261/3903）、lines **86.30%**（10905/12635）。配置按范围和 per-file 设置门禁，没有全仓统一最低阈值，以上汇总不能代替各范围门禁结果。

三项失败与本次开始时的价格模块基线完全相同：`model-pricing-panel.tsx` branches 75% < 85%；`price-cell.tsx` statements 78.26% < 90%、lines 80.48% < 90%。本次没有修改这些价格文件、有效断言或覆盖率门禁，完整 test 不宣称通过。

完整日志位于本机 `/private/tmp/navigation-client-final-{build,test,smoke}.log`，lint/typecheck 与定向浏览器证据保存在相应 `navigation-t3-*`、`navigation-t4a-f1-*` 日志。未执行生产迁移、内容发布或部署。
