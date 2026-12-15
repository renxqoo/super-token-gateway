# Studio 客户端验证

日期：2026-10-23。范围：本模块客户端、领域、生命周期、本地仓库及独立原生存储浏览器测试。完整 BFF、CMS 生产装配、正式供应商调用与四门由集成任务验证，本文件不将局部结果冒充全仓通过。

## 已执行

- TypeScript：`bunx --bun tsc --noEmit --incremental false` 通过。
- 定向类型感知 oxlint 和 oxfmt：Studio 与 `e2e/studio-storage.spec.ts` 错误、警告均为零。
- Vitest：8文件、169用例通过，包括单次POST、响应不确定只查原UUID、暂停/观察上限/取消、owner+issuer隔离、输入与保守窗口、定点金额、本地CAS/失败降级/未决UUID保护。
- 局部V8覆盖率：S86.90%、B90.68%、F80.00%、L88.75%。此范围包括UI及无法由Vitest统计浏览器执行的原生IndexedDB适配。domain均100%；lifecycle最低L97.84%、F100%、B95.65%；browser最低L95.23%、F91.66%、B95.83%；会话协调器S96%、B87.50%、F100%、L98.09%。现有配置未声明Studio门禁，集成方应按关键领域、生命周期、browser和协调器设置独立门禁，原生事务使用下面的真实浏览器验收，不降低既有门禁。
- 原生Chromium存储浏览器测试7/7通过：真实IndexedDB刷新恢复、CAS拒绝陈旧版本、模型/issuer隔离、明确清除、LRU保护未决UUID、实际CDP存储配额64KiB拒写且无部分记录、损坏及未来schema拒绝后不删除数据库。测试有独立本机HTTP入口，使用 `ONEASTER_E2E_EXTERNAL=1 bunx --bun playwright test e2e/studio-storage.spec.ts --workers=1` 可独立运行；正式总验收仍使用仓库 `test:e2e` 入口。

## 先红后绿证据

“清理过期登录UI导致本地未决UUID被覆盖”的回归先在缺少保护条件时失败：`/tmp/oneaster-studio-expired-pending-before.log` exit1；恢复保护后，该回归随169项测试通过。清理私人内存只清UI，不将空状态覆盖原本可恢复的本地意图。

## 未完成的集成验收

真实Studio页面需要集成任务提供CMS slug `minimax-m3-1-flash`、精确 Core modelId `MiniMax-M3.1-Flash`、本人可用Key及Core Studio装置。真实供应商成功、流式输出与扣费尚未验证；当前公开Core模型列表为空的审计事实不能当成调用成功。正式页面与账号切换/本地存储降级的端到端旅程、完整lint/build/test以及独立 `pr-review-loop` 留给已分配的集成与审查切片，未宣称完成。

## 会话选择数据完整性验证

两项审计缺陷均取得旧实现失败证据：`/tmp/oneaster-studio-p2-before.log` 中5项失败、9项通过；立即选择历史丢失新草稿/参数，另一个服务端运行的两条消息覆盖原四条完整本地消息和原UUID。修复后Studio客户端11文件180项测试全部通过，保留原169项业务断言。历史查询成功用例显式注入现有内存仓库，提供happy-dom不具备的成功持久化装置；真实保存失败仍阻止破坏性切换。

新增覆盖立即切换、配额/损坏/CAS失败、原未决UUID保存、纯历史GET取消与迟到响应、当前UUID只刷新、目标记录保存失败、离开作用域后慢保存、排队保存失败时持续禁止编辑。定向类型感知oxlint和oxfmt零错误/警告，包含Vitest setup类型声明的独立TypeScript范围检查通过。协调器S94.44/B88.29/F100/L98.50，生命周期S96.39/B95.60/F100/L97.84；两文件合计S95.23/B91.89/F100/L98.23。局部结果不代表全仓门禁。

`e2e/studio.spec.ts` 增加受控浏览器时钟冻结300ms草稿防抖后的即时历史切换，且扩展完整上下文旅程：查看另一服务端旧运行后恢复原完整聊天/未发送草稿，刷新后保持原聊天，POST总数不增加。本次隔离worktree未运行这两个页面旅程，等待主仓统一CMS/Core/App装配后执行；未改首次登录同步或Key弹窗装置。未执行本次隔离快照的全仓build/lint/test。
## 当前会话刷新一致性验收

旧实现回归证据：`/tmp/oneaster-studio-activity-before.log` 9项全部失败，包含同毫秒、时钟回拨、目标保存失败、跨标签页CAS以及服务端运行选择后的刷新。新鲜目标版本读取的补充回归证据位于 `/tmp/oneaster-studio-activity-fresh-cas-before.log`。最终13文件205项单测通过，其中15项仓库测试作为独立清理切片的只读依赖；原有业务断言保留。两个异步仓库装置改为返回实际请求记录及当前已保存revision，以提供目标激活保存的真实CAS条件。

三个运行时文件局部覆盖率S95.39/B91.48/F100/L98.89；协调器S94.08/B88/F100/L98.58，仓库与conversation-state各S/B/F/L100，均满足逐文件L90/F90/B85口径。定向类型感知lint和格式零错误/警告，独立范围TypeScript检查通过。原生Chromium存储7项再次通过，日志 `/tmp/oneaster-studio-activity-native.log`。页面强断言未调整，主仓统一CMS/Core旅程及全仓四门由集成任务复验。

## 可见计费密钥验证

独立审查C-2已通过真实Next生产页面取得旧实现失败证据：21Key在第二页选择保存后刷新，Picker显示占位且value为空，Run连续10秒保持enabled；`/tmp/oneaster-visible-key-browser-before.log` 与 `/tmp/oneaster-visible-key-before-trace/trace.zip` 保留证据。单测旧实现4失败/1通过，日志 `/tmp/oneaster-visible-key-unit-before.log`。

修复后Studio范围18文件335项单测通过，覆盖当前页外持久Key、列表加载中及失败、本地历史恢复、旧模型权限响应和会话失效后的挂起读取取消。标准production入口 `bun run test:e2e e2e/studio-controls.spec.ts --workers=2` 的9项全部通过，包含页外Key恢复后不能提交、重新可见选择后才POST且tokenId匹配界面、原8项控件旅程。日志 `/tmp/oneaster-visible-key-browser-after.log`。没有改消息契约、后台接口、持久schema或已有业务断言。

完整TypeScript检查通过，定向类型感知oxlint与oxfmt零错误/警告。两个UI文件局部汇总S95.91/B97.77/F93.33/L95.55；Picker S88.88/B100/F83.33/L88.46，Panel S98.59/B97.10/F100/L98.43。Picker未由单测统计的搜索输入与Reload回调由真实浏览器旅程验证；未将UI局部结果声称为全仓覆盖率门禁。全仓四门与合并后的完整浏览器集合由集成任务验证。
