# 密钥控制浏览器验收

状态：已核销。分级：小；仅新增独立 Playwright 用例和本记录，不改变生产功能、公共导出、HTTP DTO、持久化或配置。

使用现有 auth fixture、HTTP Core fixture、真实 Next 页面和样式健康检查。整合 chat 已确认：通过 UI 创建第一把密钥，捕获该次合法 Action 的动态请求头和原始请求体，同一账户以 HTTP 重放准备其余数据；只替换唯一的名称和模型值，不猜 Action ID、不解析私有 Flight 协议、不解密 cookie。该方式仅用于前置数据，交互验收全部由页面操作完成。不输出一次性 secret 或 token。

验收口径：

- 前置 21 把密钥，15 把允许 `test/fast`，6 把允许 `test/fast-v2`；重载真实列表确认 20+1 分页、名称集合和按钮状态。
- 从第二页提交包含两侧空格的模型过滤，确认精确匹配、回到第一页，并包含原第二页成员；清空后恢复完整集合。
- HTTP 后台新增数据后，点击 Refresh 确认数据变化，保留已应用模型条件，未提交草稿不生效；另验证第二页 Refresh 保留页码并显示新增后移动到第二页的成员。
- 浏览器时区固定 Asia/Shanghai，填写未来两天 01:30；人工按 UTC+8 推出前一天 17:30Z。验证实际 Action 返回值、列表 UTC 日期，以及重载 SSR 的精确到期时间，证明数据持久化。
- 不增加固定等待、强制点击、重试、跳过或削弱原断言。独立审查确认数据准备不冒充交互覆盖。

实际验证基线：`f9f20d686457bf4436dea5ebff3f7e6bc990b5da` 加只读复制的整合工作区快照，基线树 `a32cd6fd6bd258dc7b362bcaee6d9352e9a4a0c3`。仅交付本记录及 `e2e/console-key-controls.spec.ts`，原有在途代码不纳入补丁。

| 检查 | 实际结果 |
| --- | --- |
| `bun run lint` | 通过，0 错误、0 警告，架构与格式检查通过 |
| `bun run typecheck` | 通过 |
| `bun run build` | 现有 E2E / smoke 入口执行的生产构建通过 |
| `bun run test` | 通过；169 文件、2,381 单元用例；开发与生产冒烟共 6 条通过 |
| `bun run test:e2e e2e/console-key-controls.spec.ts --project=journeys --workers=1` | 生产 2/2，通过，4.9 秒 |
| 同入口加 `ONEASTER_E2E_MODE=development` | 开发 2/2，通过，11.0 秒 |
| 独立对抗审查 | 无未处理发现；确认准备数据不冒充 UI 交互，未增加 wait、force、retry、skip 或安全绕过 |

全量快照覆盖率：statements 92.81%（6655/7170），branches 91.32%（5359/5868），functions 91.20%（1711/1876），lines 95.07%（5893/6198）。现有配置内覆盖率门禁通过；新增 Playwright 文件本身不计入 Vitest 覆盖率。

首次前置 HTTP 诊断发现 Playwright `request.headers()` 未返回实际 Origin，业务层正确拒绝请求。使用 `request.allHeaders()` 后仅保留白名单内的真实请求头，未更改应用安全检查、Action ID 或账户所有者。最终生产与开发用例均通过。后续合入、最终提交、推送和 PR 门禁由整合 chat 负责。

## 2026-10-26 控制台交互、加载与本地时间验收

交付范围：移除密钥列表内重复标题与说明，筛选工具栏适配桌面与窄屏；密钥、用量和流水直接复用 `TablePagination`，支持页码直达、当前页标记与省略号，总记录少于 10 条隐藏整个分页区域。会话恢复和路由加载使用对应页面的 Skeleton，保留公开标题、说明与表头，鉴权前不挂载私有内容。控制台时间按当前语言和浏览器本地时区显示，查询与导出保持原始 UTC 时间戳。

回归前证据：重复标题、短列表分页与页码直达用例在原实现中失败；恢复界面结构的 6 条用例在原实现中失败；请求时间的 3 条本地时区用例在原实现中失败。修复后覆盖 0/1/9/10 条边界、大整数计数、分页上限、加载禁用、键盘提交、375px 布局、错误恢复、私有弹窗清除、夏令时回拨、跨日与跨时区水合。

验证使用 Bun 1.4.3。本次执行期间工作区持续出现支付、认证和密钥创建的并行改动；共享工作区的 lint、类型检查、构建与全测存在这些在途文件引起的失败，未回滚或代修。隔离验证快照保留本次改动及任务开始时的已有改动，排除执行期间新增的并行实现；以下通过结果仅适用于该快照。

| 检查 | 实际结果 |
| --- | --- |
| `bun run lint` | 通过，架构、类型感知检查与格式检查无错误或警告 |
| `bun run typecheck` | 通过 |
| `bun run build` | 通过 |
| `bun run test` | 236 文件、3,315 单元用例通过；开发与生产浏览器冒烟共 14 条通过 |
| `bun run test:e2e e2e/console-key-controls.spec.ts e2e/console.spec.ts e2e/console-recovery.spec.ts --project=journeys --workers=1` | 生产模式 16/16 通过；包括纽约时区的中英文时间显示、日期范围与 CSV 范围一致性、Skeleton 和手机布局 |

隔离快照全量覆盖率：statements 92.98%（8470/9109），branches 91.85%（7350/8002），functions 91.96%（2242/2438），lines 95.13%（7488/7871）。`vitest.config.ts` 配置内门禁通过；这些数字不代表并行改动合入后的共享工作区覆盖率。

桌面、手机、会话 Skeleton 与用量页面截图已逐张核对，保存在 `output/console-ui-2026-10-26/`。时间提示文案沿用现有 `oneaster-ui.v4` 键，Payload 同步增量为 `docs/contracts/ui-message-handoff.md`；未执行发布、推送或提交。
