# 共享金额充值入口任务计划

日期：2026-11-09。需求与验收唯一来源为 [UNIFIED-TOPUP-SPEC.md](UNIFIED-TOPUP-SPEC.md)。本计划仅管理本轮入口改造；旧 [PLAN.md](PLAN.md) 是既有 Stripe 接入历史，不改写其已执行结果。

## 工作区与执行规则

基准 `main` / `8d7d6debcf85075d20b7366b65ba405c0bb49a7c`；开始时 `git status --short` 为空。Bun 1.4.4。沿用当前分支；每个下游任务先核对实际 HEAD/status 与前序产物，保留新增用户改动。不得提交、push、publish、部署、stash 或 reset。仅本轮必要文件写入，不改首页、HTTP/DTO、持久化格式、配置和依赖。

协调者为所有任务唯一派发者，每项任务使用 `fork_turns: none` 的全新上下文代理；子代理不得再委派。串行顺序为 T1 → T2 → T3 → T4；依赖经协调者读取实际 diff 与证据核验后才就绪。若并行必须使用物理隔离 worktree；本图无并行实施收益。实现者自查不能替代 T3 独立只读审查。每项最多初次执行加两次修复/重试，同一阻塞无新证据提前报告。

| ID | 交付结果 | 依赖 | 状态 | 代理与尝试 |
| --- | --- | --- | --- | --- |
| T1 | 本轮规格、职责与状态决定、验收矩阵、任务图 | 用户确认需求与实际仓库 | 已核验 | `/root/spec_design`，第1次，全新上下文 |
| T2 | 一套金额与渠道单选卡、原有安全执行/恢复、有效回归与文档 | T1已核验 | 已核验 | `/root/recover_implement_topup`，第2次，全新上下文 |
| T3 | 最终实现版本的全新只读独立审查结果 | T2已核验 | 已核验，唯一P2已修且经全新代理复核消除 | `/root/review_topup`，第1次，全新上下文 |
| T4 | 如有必要修复与新代理复核，最终门禁、运行时和真实验证报告 | T3已核验，或其发现已明确 | 复核、四门禁及生产验收通过；额外开发支付前置阻塞 | `/root/fix_dialog_invalidation` 第1次修复；`/root/final_verify_topup` 第1次最终验收，均全新上下文 |

## T1：规格与架构

输入：AGENTS、用户确认行为、设计参考、现有 Stripe SPEC/UI-VALIDATION、实际共享入口与两条 hook/存储/金额/身份恢复实现、邻近单测、scripts/配置。写入仅本目录 `UNIFIED-TOPUP-SPEC.md`、`TASK-PLAN.md` 及必要规格导航，不写产品或测试。

验收：说明原始金额唯一权威、provider卡片的动态最低额与保留选中规则、Stripe精确整数映射和Core报价、能力独立失败、原意图与attempted隔离、异步失效/锁/标签清理；U1–U12均有入口；列全受影响面并指明无外部契约迁移。完成后协调者读取产物核验，用户已授权实施，不增加方案审批。

T1基线：定向 `payment-pages`、`stripe-topup`、`payment-selection-flow` 三文件59用例通过；无覆盖率。文档阶段四门禁、浏览器未执行。

## T2：实施与回归

输入：已核验规格/计划，当前版本，Next.js安装文档，billing真实入口、hooks、确认/付款标签、账户边界、消息契约和测试设施。先以用户操作回归表达U1–U6，确认旧实现因目标差异失败，再实施；已有正确安全行为可保持绿。不得拿语法错误或fixture故障充当目标失败证据。

允许写入：`src/modules/console/billing/` 内共享金额/渠道/提交UI、对应hook内部输入接口、必要内聚组件和同目录测试；`billing/index.ts` 的实际必要显式导出；受影响调用方；`e2e/payments.spec.ts`、`e2e/stripe-payments.spec.ts` 及必要既有fixture；本目录与 `docs/features/nowpayments/DESIGN.md` 的当前行为说明/验证记录。若发现必须改外部契约、配置、其他模块边界，先向协调者给出证据，不能默认扩大范围。

验收：U1–U12，尤其USD10仍可选、NOW14.99/15.00动态边界、20.00→quantity20、15.01不quote、切换保留原输入、quantity5实际报价4.79、晚到报价失效、NOW失败Stripe正常、存储/身份/未知创建恢复。落实并记录未决NOW意图的草稿策略；迁移全部真实调用方与旧UI测试，删除无用旧接口，保留历史Tabs消费方。

验证先运行修改直接相关的单测，再运行 `bunx --bun vitest run src/modules/console/billing/__test__` 和 `bun run test:e2e e2e/payments.spec.ts e2e/stripe-payments.spec.ts --workers=1`。保持用例的安全业务断言，不能skip、弱化、修改门禁换绿。涉及公共消息入口时补对应i18n检查。T2交付实际diff、文件/用例数、红绿证据、未执行项与后续风险；协调者核验后派发独立审查。

## T3：独立只读审查

输入：已核验T2实际版本与diff、规格U1–U12、验证日志、AGENTS与当前测试；使用全新上下文，只读源码和证据，不改产品/测试/文档，不复用实现者。

审查重点：唯一草稿的真实调用链、原字符串与精确整数映射、动态能力独立失败、已选disabled radio语义与键盘、旧quote/身份结果隔离、恢复执行快照不被草稿覆盖、同步锁/预开标签清理、hidden流程不启动无用轮询、历史Tabs仍可工作。每项发现给出准确路径/行号、触发条件、用户影响和最小复现；无发现也说明审查范围和未验证限制。必要只读测试可运行，不能把未运行检查说通过。

## T4：修复与最终验证

若T3发现范围内有效问题，协调者派发全新修复代理，输入原任务、准确复现和当前版本；先补症状回归取得失败证据，再最小充分修复，并同步方案改变。修复后由另一全新只读代理核对原发现及相关回归。无发现时T4直接进入最终集成验证，不制造修复任务。

允许写入：有效发现对应的T2授权范围、必要回归、本轮验证文档和本计划状态。完成后在同一最终版本串行执行，避免多个Next进程同时写构建产物：

1. 如修复影响支付交互，运行对应定向单测和 `bun run test:e2e e2e/payments.spec.ts e2e/stripe-payments.spec.ts --workers=1`；T2证据若版本未受影响可复用，说明依据。
2. `bun run lint`：Next typegen、架构、类型感知oxlint零错误/警告、oxfmt检查。
3. `bun run typecheck`：主项目与deploy TypeScript。
4. `bun run build`：独立生产构建，不能用E2E内部构建替代。
5. `bun run test`：全量单测覆盖率及开发/生产两模式冒烟。
6. 运行中浏览器核对桌面、中文375px、阿拉伯语RTL320px的共享金额、卡片布局、低额保留选中、Stripe单次发起、真实报价及焦点；使用仓库既有Next运行时/agent-browser设施，必要时保存截图并实际查看。
7. `git diff --check`、最终status/diff核对、无本任务遗留进程；保存最终版本和输入稳定性，明确已有用户修改归属。

最终报告保存本轮独立验证记录（可用 `UNIFIED-TOPUP-VALIDATION.md`），不要覆盖旧 `VALIDATION.md` 的历史数值。报告实际文件/用例数、E2E结果、每模式冒烟数、statements/branches/functions/lines覆盖率；按当前Vitest匹配范围说明门禁。没有统一全仓最低门禁，不能把局部范围过线说成所有源码达标。环境阻塞说明命令/错误/影响与未完成检查，不宣称通过，不扩大为生产付款验收。

## 恢复点

T1 已由协调者核验。T2 第1次由 `/root/implement_topup` 实施，用户意外将全部 tracked 在途改动回退到 HEAD 后中断；该代理已停止。T2 第2次由全新上下文 `/root/recover_implement_topup` 接手，先从获授权的旧实现工具写入记录在 git 外隔离目录重建 HEAD 上的充值快照，再按 billing 文件白名单恢复。幸存未跟踪文件保留；本轮之外的 support 在途修改不触碰。

恢复证据、选择性写入段、重建源码和阶段快照保存于 `/Users/wrr/.codex/visualizations/2026/11/09/01a1c044-a091-76c1-8461-0e37dca5ea72/topup-recovery/`。未执行整体会话 replay、Git reset/stash/add/commit/push 或部署。恢复版已实际重跑 billing 单测 29 文件 374 用例通过；随后补充共享能力失败/刷新/创建锁与 App 调用方验证，30 文件 383 用例通过。阶段验证详见本轮 `UNIFIED-TOPUP-VALIDATION.md`，旧阶段绿灯不替代新恢复版运行结果。

## T2 新的用户决定

用户明确删除两张支付卡内的能力刷新 UI/专用逻辑，以及 Stripe 报价后的确认按钮。T2 继续实施：Stripe 改为一次发起支付覆盖同步预开标签、Core quote、当前执行/身份校验及 create；共享锁覆盖整个流程，失败或晚到报价不能创建并关闭空标签。NOW 网络确认保留。按此决定迁移既有双阶段测试与 E2E，保留有效安全断言；前一版 14 用例 E2E 仅作变更前证据，不能证明新目标已验收。变更前文件清单和快照保存在 git 外 `topup-recovery/before-single-payment/`。

## T2 第2次交付

当前目标已实施：共享金额与 radio 卡片；卡内能力刷新 UI/专用手动逻辑已删除；Stripe 单次发起覆盖 quote、即时窗口/身份校验与 create，无第二次确认；NOW 币种网络确认保留。共享锁覆盖整个支付执行，普通 quote 失败可用同一主按钮显式重试，create 发出后保留 attempted 查询恢复。报价中关标签在 create 前取消，不增加轮询。

最新定向单测 30 文件、384 用例通过；类型感知局部 oxlint、主项目 tsc、架构检查、局部 oxfmt 通过。两份支付 E2E 新流程 15 用例通过，最终相同功能版本复跑结果与日志记录在 [UNIFIED-TOPUP-VALIDATION.md](UNIFIED-TOPUP-VALIDATION.md)。未采集覆盖率。T3独立只读审查及T4四项完整门禁/开发生产冒烟与最终运行时验收尚待协调者派发，T2不代替这些检查。

## T4 第1次修复

T3唯一P2：NOW网络弹窗因动态能力失效或渠道隐藏而关闭后，旧 `selecting` 请求仍保留，恢复有效金额/能力或渠道时自动重开。已先将症状迁入 billing 正式测试，5个新增场景在修复前均因自动重开失败；修复在选择条件失效时取消旧请求，恢复后必须重新点击发起支付。不使用 effect 同步状态，不改变创建协议。

修复后共享入口15用例通过，billing与App装配30文件389用例通过；局部类型感知oxlint、主项目tsc、架构检查及局部格式检查通过。未采集覆盖率，未运行完整四门禁、E2E或运行时验收；由后续任务统一执行。证据及本轮前后快照位于 git 外 `topup-recovery/dialog-fix/`；待另一全新上下文代理只读复查。

## T4 最终独立验收

`/root/final_verify_topup` 已独立读取 F1 修复/红绿证据，核对同一27文件及清单 hash，重跑共享入口15例通过，确认原P2消除，无新增充值范围 finding；没有复用实现者自查作为独立审查。

串行四门禁全部通过：完整 lint/typecheck、独立生产 build、`bun run test`。全量334文件3885单测；statements86.74%、branches81.66%、functions86.27%、lines89.10%，当前局部匹配阈值通过，不代表全仓90%。通用smoke开发14例、生产14例均通过。修复版支付生产E2E15/15通过；已实际查看桌面、中文375px、RTL320px截图，核对共享金额、低额灰卡、卡内范围、无卡内刷新和无Stripe二次确认。

额外开发支付4例未完成：前两例在登录前置等待用户名输入超时，尚未进入充值；第三例中断、第四例未运行。trace显示反复登录页导航/HMR重连及恢复会话状态，具体根因未证实。协调者允许停止共有阻塞前置；没有越界修改认证/Next/harness或盲重跑。本项单列为未通过的额外开发运行时验收，不推翻已实际通过的四门禁、两模式通用smoke和生产支付证据，也不虚称开发支付通过。

最终源码hash仍为 `89161ca9337eebe5a8020b644f3a5a8af0c6f84d8cf68fa13dfa2b6e430f5a85`，分支main、HEAD `8d7d6debcf85075d20b7366b65ba405c0bb49a7c`，未提交/推送/部署。本任务自有runner及orphan harness已清理，用户9090开发服务PID46260保留，其他在途修改未触碰。真实数值、命令、边界和产物位置详见 [UNIFIED-TOPUP-VALIDATION.md](UNIFIED-TOPUP-VALIDATION.md) 的T4章节；Git外 `topup-recovery/final-verification-T4-V1/` 保留最终源码与验收文档快照。
