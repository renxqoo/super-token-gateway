# 控制台 Core 验证

本文件保留控制台隔离开发切片的历史验证记录，包括当时的用例数、环境限制与交接职责。当前集成代码的验证结果以[前端交互验收矩阵](../frontend-interactions/ACCEPTANCE.md)及其关联记录为准。

切片交接时状态：实现、四项门禁、生产浏览器及真实普通用户 Core 联调已通过；精确差量交由主 chat 合入原工作区并统一完成 CMS v2 集成、提交与 PR。

## 缺陷基线

2026-10-23，统一入口8081和Core3300请求 /api/status 均404；现有auth请求表仍使用 /api/status、/api/user/login 等New API路径。GET /core/v1/status 返回200且registration=invitation、payment_enabled=false；匿名 /core/v1/me 返回401。后端注册路由仅存在管理用户创建，公开模型列表为空。

## 验收清单

- [x] Core认证完整旅程与旧协议删除
- [x] 注册按用户裁决/真实后端能力呈现
- [x] 所有受保护入口使用C端数据，错误不回退演示数据
- [x] Key创建秘密一次显示、失败与撤销确认、普通用户隔离
- [x] 钱包/冻结余额/流水金额与后端一致，支付状态真实
- [x] 用量聚合、筛选、分页与导出范围一致
- [x] 会话/Origin/DTO/超时/响应大小/异步清理边界
- [x] lint 0错误0警告、typecheck、build、test真实结果
- [x] 用例数与四项覆盖率、局部门禁结果
- [x] 受影响E2E与真实8081联调
- [x] 独立审查及假绿抽查处置完毕
- [ ] 原工作区只合入本次差量、无他人修改丢失、无push

## 初始切片验证结果

- `bun run lint`：架构检查、类型感知 oxlint 和 oxfmt 通过，0 错误、0 警告。
- `bun run typecheck`：通过。
- `bun run build`：Next.js 生产构建通过。
- `bun run test`：162 文件、1818 单元用例通过；开发与生产文档冒烟分别 2 项通过。
- 全仓覆盖率：statements 91.17%（4957/5437）、branches 89.24%（3528/3953）、functions 87.88%（1357/1544）、lines 93.05%（4433/4764）。所有配置内局部覆盖率门禁通过；没有全仓 90% 的 functions 门禁声明，没有降低既有阈值。
- 独立生产构建后，认证、认证隔离、控制台、架构 SEO、HTTP IP、焦点和新会话恢复九份 Playwright 文件共 56 项通过（26.2 秒）。覆盖概览真实钱包可用/总额/冻结三值、320px/RTL、UTC 范围、一次性密钥、CSV、缓存布局导航 401/503、操作 401 后秘密弹窗卸载。
- 真实本地普通用户：受信 3300 登录、8081 本人和 issuer 恢复、钱包/流水/用量/请求、独立 1micro 测试 Key 创建/重载/撤销及退出，1 项完整旅程通过。未执行付费推理或支付，未操作并行 chat 的测试 Key，凭据仅进程内读取。
- 认证专项 40 文件、642 用例通过，覆盖率 S98.73/B98.72/F99.07/L99.28；独立协议/issuer审查另复验 7 文件、186 用例。
- 控制台恢复相关 24 文件、294 用例通过；独立审查另复验 9 文件、78 用例，无遗留可操作发现。

## 回归与对抗证据

以下缺陷取得修前因该症状失败、修后通过证据：旧协议路径、Key 撤销最后一页、同账号服务器刷新仍保留旧 Key/弹窗、导出丢失 Retry-After、三个互相矛盾统计算例、登录仍走公共 edge 而用户 IP 被合并、缓存布局导航空白/认证终态未恢复，以及新 SSR 账号的数据挂到旧账号布局。合法 unknown 与 pending 重叠、不同查询时刻计数不同保持可用。

日桶缺失/重复/错序、微秒边界、大整数、ledger(null)、下载成功/失败/取消/晚返回/Object URL 清理等 42 个新边界回归均通过。焦点测试的 Base UI guard 时序竞争通过真实键盘路径修正，保留所有 outline/边框/阴影断言；Textarea 继承统一全局焦点样式。

最终代码未进入任何管理端路径或 gateway 路径；负向安全测试中的非法路径仅用于证明拒绝行为。受保护五页不挂 DemoProvider，也不从演示账户、余额、图表、Key 或记录回退。

## 后端能力与并行集成

注册按用户裁决保持现有 UI/提示。Core 当前支付关闭，前端展示真实余额与账务流水；支付开通能力不等于存在已实现的支付订单 API。

通过 [to-issue](/Users/wrr/work/workflow/skills/to-issue/SKILL.md) 创建高可用总纲 [#1](https://github.com/juyuanzhisuan/oneaster-backend/issues/1)，执行归属 [#2](https://github.com/juyuanzhisuan/oneaster-backend/issues/2)、异步任务 [#3](https://github.com/juyuanzhisuan/oneaster-backend/issues/3)、Studio worker [#4](https://github.com/juyuanzhisuan/oneaster-backend/issues/4) 和双副本部署验收 [#5](https://github.com/juyuanzhisuan/oneaster-backend/issues/5)。定位档 1，静态核实；未启动第二 Core 或执行故障注入，不能声明平台已实现高可用。标签 API 403，类型已在票内标为 feature。

新增消息由 oneaster-ui.v2 合入。隔离验证环境的临时 v1 镜像不交付，不覆盖冻结的外部 v1 契约；并行主 chat 在原工作区统一完成 v2 与 Studio/CMS 集成，并处理提交、push 和 PR。


## Token 日期本地化回归

用量趋势 tooltip 与横轴复用既有 useLocalizedDate，以当前 locale 和 UTC 日历呈现日期；非法 label 省略日期，Token 继续用原始字符串与 BigInt 格式化，坐标的 Number 不用于 tooltip。

原组件单测9项失败、1项通过；修后11项通过，相关4文件28项通过。独立生产浏览器在相同959键合法消息fixture上先验证旧组件失败：期望23. Okt. 2026 UTC，实际2026-10-23 UTC；仅替换组件后通过，横轴23. Okt.、输入2.500及输出500保持一致。与快速登录回归联合2项通过（8.4s），没有修改消息契约或把原ISO作为目标。此前缺27目录键的德语/阿语/法语fixture由所属工程师补齐，不属于本次代码差量。

本轮隔离快照全量单测193文件2340项与配置内覆盖率门禁通过，整体S91.33/B89.58/F88.76/L93.42。日期组件定向S100/B93.75/F100/L100，组件没有独立门禁，不以该数字代替全仓结果。typecheck、build、架构和本次文件类型感知lint/格式通过；带入快照的全仓lint和旧开发docs冒烟阻塞见auth验证记录，不宣称本轮四门全绿。生产浏览器直接使用现有API-only HTTP fixture的Playwright journeys，未使用未配置Content Origin的额外恢复build。

## 2026-10-30 刷新反馈回归

本地浏览器复测能观察到刷新请求及数据更新，未复现请求未发出的情况。已确认的问题是各页刷新按钮缺少可见的请求进度；新增七个浏览器回归在修复前均因按钮没有 `aria-busy` 而失败。统一 `RefreshButton` 后，概览钱包、概览统计、用量、密钥、充值钱包、流水和充值记录七项在开发、生产模式均通过：等待服务端请求时显示刷新图标与忙碌状态、禁止重复点击，请求完成后恢复可用，并确认上游身份读取次数增加。原有密钥回归同时确认刷新取回新数据并保留已应用的筛选和分页，不应用输入草稿。

- `bun run typecheck`、`bun run build` 通过。
- `bun run test` 通过：332 文件、4236 单元用例；开发及生产模式各 9 项冒烟，共 18 项通过。
- 整体覆盖率：statements 91.65%（10979/11978）、branches 87.55%（9658/11031）、functions 91.50%（2864/3130）、lines 93.90%（9693/10322）。配置内局部门禁全部通过，未修改阈值。
- `bun run test:e2e e2e/console-refresh.spec.ts e2e/console-key-controls.spec.ts e2e/console.spec.ts e2e/payments.spec.ts --workers=2`：生产模式 27 项通过，涵盖实际刷新、订单焦点与支付旅程、320px 窄屏及 RTL。
- 全仓 `bun run lint` 的架构检查与类型感知 oxlint 通过；oxfmt 因任务开始前已修改的 `tsconfig.json` 格式失败。本次 11 个代码与测试文件的格式检查通过，未改动该共享配置。
- 扩展开发模式旧用例仍有失败：`console-entry.spec.ts` 的快速日期切换用例读取旧 ISO/bdi 结构，当前页面使用本地化 `time`；`console-key-controls.spec.ts` 的到期用例重载后找不到行，该用例在生产模式通过。两处没有改变本次刷新实现，不宣称扩展开发回归全绿。
- 独立只读审查无遗留可操作发现，另复验 4 文件、34 单元用例通过。所有浏览器检查使用现有本地 HTTP fixture；没有执行真实支付或部署。

## 2026-10-30 紧凑单行时间回归

控制台概览、用量、密钥、流水、充值订单和创作记录复用统一的本地时间显示。数字日期沿用实际语言的顺序，时间使用补零的 24 小时制，日期和时间保持单行；记录精确到秒，范围和趋势提示精确到分钟。中文示例为 `2026/10/30 14:52:39`。完整时间和 UTC 偏移通过悬浮提示及辅助技术标签提供，原始时间戳保留在 `time.dateTime`。

CMS 路由代码与实际语言可以不同，例如 `cn` 对应 `htmlLang=zh-CN`；本地时间和趋势横轴使用后者格式化。RTL 数字时间移除双向控制字符并以 LTR 隔离，创作历史将任务 ID 与状态排在时间下方。Core 的 UTC 查询、导出、统计桶、HTTP/DTO、持久化与异步任务契约保持原样。

修复前证据：

- 旧时间组件、请求时间和密钥时间的 10 条回归失败，显示英文月份、12 小时制或缺失到期时分秒；创作记录跨日回归另 1 条失败，原显示 `Oct 22, 2026`，目标为本地 `10/23/2026 02:14:39`。
- 375px RTL 浏览器中，折行时间高度为 38px，单行上限 24px 的回归失败。
- 数字日期中的方向控制字符使 RTL 日期与钟点交错；阿语组件回归和浏览器文字位置回归均先失败。320px 创作历史中，时间与状态的矩形相交回归也先失败，调整后通过。
- 夏令时回拨的两个 01:30 通过完整提示中的 GMT-04:00 与 GMT-05:00 区分；跨时区水合继续从 Skeleton 切换到浏览器本地时间，没有服务端日期闪现或水合错误。

最终验收在 `main@6f386acc1a57388e82ed78fc63b290c756f46ba0` 的隔离工作树完成，仅带入本次时间差量。已逐字节确认 26 个完整文件与原工作区一致；共享的充值设计文档仅带入本次时间说明段落。本机使用当前 `package.json` 声明的 Bun 1.4.4，未调整依赖或工具版本。

| 检查 | 实际结果 |
| --- | --- |
| `bun run lint` | 架构、类型感知 oxlint、oxfmt 全部通过，零警告 |
| `bun run typecheck` | 通过 |
| `bun run build` | 生产构建通过 |
| `bun run test` | 337 文件、4272 单元用例通过；开发和生产模式各 9 项冒烟，共 18 项通过 |
| 定向 `bun run test:e2e` | 生产模式 6/6 通过，耗时 10.3 秒 |

定向浏览器入口为 `bun run test:e2e e2e/core-usage-locale.spec.ts e2e/console.spec.ts e2e/console-key-controls.spec.ts e2e/media-studio.spec.ts e2e/payments.spec.ts --grep 'German Core|single-line|request dates and ranges|selected key expiry|NOWPayments creates an exact quote' --workers=1`。覆盖中英文纽约时区、德文趋势提示与精确 Token 值、密钥精确到期时间持久化、375px RTL 数字顺序、320px 创作记录与状态不重叠，以及订单日期显示。

全仓实际覆盖率为 statements 91.79%（10970/11951）、branches 87.70%（9672/11028）、functions 91.65%（2856/3116）、lines 94.02%（9685/10300）。配置内局部门禁全部通过，阈值未调整；`LocalTime` 和 `useLocalDateTime` 的四项覆盖率均为 100%，这两个文件没有单独门禁。覆盖率摘要与已逐张核对的四份最终截图保存在 `output/time-format-2026-10-30/`。

共享工作区在验收期间出现其他任务的支付状态、文档导航改动：全量测试有 4 条文档链接断言失败；额外支付浏览器用例的全局 option 定位器将语言选项计入状态选项，导致 1 条失败。以上文件保留给所属任务处理，本节通过结果适用于仅含时间改动的隔离快照。本次浏览器测试使用既有本地 HTTP fixture，没有执行真实支付、部署或推送。
