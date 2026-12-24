# AGENTS.md

## 项目目录结构

- `apps/` 存放应用入口。
  - `apps/gateway` 提供无状态公开推理数据面（`/v1/*`、`/v1beta/models/*`、`/livez`、`/readyz`、`/metrics`），直连单一 PostgreSQL 17 与 Redis 7/8。
  - `apps/worker` 负责基于 PostgreSQL 咨询锁选主的后台任务（孤儿 hold 清扫、Redis↔PG 对账、增量 `usage_daily_rollups` 刷新、渠道与 Key 健康探活、软预算保护、价格同步与 3 个月 `usage_charges` 分区跑道维护）。
  - `apps/console-api` 提供双端口商业控制面（开发者面 `:8092` `/api/v1/*` 与管理面 `:8093` `/admin/v1/*`），直连单一 PostgreSQL 17 与 Redis 7/8，覆盖 OAuth 2.0、组织权限、渠道号池、模型价格、支付/订阅/发票/兑换码/返佣与用量报表。
  - `apps/front-admin` 提供平台管理前端，通过 `/admin/v1` 调用 Console 管理 API，使用独立的 Vite、Vitest、ESLint 和 Prettier 配置。
  - `apps/front-client` 提供开发者门户前端，通过 `/api/v1` 调用 Console 客户 API，覆盖模型市场、多协议 Playground、API Key、用量、账单、充值/套餐、发票、兑换码与组织管理，使用独立的 Vite、Vitest、ESLint 和 Prettier 配置。
  - `apps/mock-providers` 提供本地开发和兼容性测试用的多协议上游替身。
- `packages/` 存放共享库（严格无环依赖 DAG）。
  - `packages/ai` 是最底层的模型能力库，负责模型词汇、协议转换与流解析、Provider 声明式适配和出站请求计划，不依赖其他 `@gateway/*` 包。
  - `packages/kernel` 负责纯函数精确有理数计量与 `USD`/`POINTS` 金额计算。
  - `packages/contracts` 定义统一 Zod 输入校验、错误码与公开推理 HTTP 契约。
  - `packages/runtime` 负责 HTTP/1.1 连接池、网络 SSRF 防护、版本化 AES-256-GCM 密钥环、AWS SigV4 / GCP Vertex 鉴权、路由与生命周期管理。
  - `packages/db` 负责单一 PostgreSQL 17 基线迁移（`0001_v6_baseline.sql`）、Drizzle Schema、连接池/超时装配、按月分区与校验式冷月归档卸载。
  - `packages/billing` 负责客户账本、Redis Lua ZSET+HASH `QuotaGuard`（含内存回退）、自适应同步微批结算、单调 `balance_version` 校准、退款/拒付回冲与 `auditBillingConservation`（I1–I6）。
  - `packages/payments` 负责统一 Payment SPI（Stripe、支付宝 RSA2、微信支付 v3、易支付主动核单）、发票与推广返佣编排。
  - `packages/providers` 负责 28 个内置纯 TS Provider 预设、纯 TS PII 防护脱敏、可选审核 Webhook 客户端与社区价格目录同步解析。
- `scripts/` 存放本地开发、迁移、归档、构建、代码行数门禁、基准（`bench-prod*.ts`）和验收脚本（`verify-quickstart.ts`、`verify-artifact.ts`、`verify-durability.ts`）。
- `tests/` 存放跨模块测试和测试夹具。
  - `tests/compatibility` 存放主流客户端与 Agent（Claude Code、Codex、Cursor/Cline、Gemini/多模态/无损切换）兼容矩阵测试。
  - `tests/integration` 存放使用真实 PostgreSQL 17、Redis 7/8 与 HTTP 服务的集成测试。
  - `tests/unit` 存放跨模块架构约束测试与前后端 API 覆盖测试。
  - `tests/fixtures` 存放协议、供应商计费和会话回放等测试夹具。
- `infra/` 存放三子域名 `Caddyfile` 与 systemd 部署单元；根 `Dockerfile` 与 `docker-compose.yml` 提供单预构建镜像的一键容器部署。
- `docs/` 存放架构决策、OpenAPI、v6 架构方案和审查记录。性能与验收实测报告见 `docs/performance/v6-verification.md`。
- `.github/workflows/` 存放 CI 验证流程。

## 重要的事

- 组件化是核心要求：基础组件、布局组件和业务功能组件分层组织，优先复用仓库已有实现。
- 业务计算、筛选、金额解析和状态转换保持独立、可测试；页面组件负责装配，基础组件保持通用。
- 不为局部问题新增框架、重复实现或平行架构；涉及公共导出、目录结构和组件边界的调整，必须同步更新引用、架构检查、测试和相关文档。

## `packages/ai` 边界规范

`@gateway/ai` 是最底层、零内部依赖（禁止依赖任何 `@gateway/*`）的纯协议与声明式适配引擎，约束由 [architecture.test.ts](tests/unit/architecture.test.ts) 强制检查：

- **必须写在 `packages/ai`**：
  - `src/values/`：协议、操作、维度、能力枚举与 `ModelError`。
  - `src/protocol/`：Chat / Responses / Messages / Gemini 双向编解码、SSE/流式重组、工具桥接、思维链映射、`strict`/`compat` 兼容策略、用量数量抽取、协议级文本遍历替换钩子与 Playground 客户端（`@gateway/ai/playground`）。所有协议事件名与协议体字段只允许出现在此处，严禁散落到 `apps/*`。
  - `src/provider/`、`binding.ts`、`plan.ts`、`metering.ts`：通用 `DeclarativeProviderConfig` 执行引擎、URL/变换/错误规则、出站请求计划（`prepareUpstreamRequest`）与输入/输出计量信号（只算“量”，不算“钱”）。
- **禁止写在 `packages/ai`（及正确位置）**：
  - 具体厂商名、模型名、上游域名（如 `deepseek`/`minimax`/`gpt-*`/`claude-*`/`api.openai.com`）→ `packages/providers/src/presets/`。
  - 价格、汇率、金额（atoms）、钱包与账本 → `packages/kernel`、`packages/billing`。
  - 真实凭据签名、网络发包与 SSRF 防护 → `apps/gateway/src/inference/ai.ts`、`packages/runtime`。
  - PII 脱敏规则、审核 Webhook、探活/余额/价格同步/异步轮询 → `packages/providers`。
  - 路由默认策略、选路、熔断、鉴权、DB/Redis 与业务 DTO → `apps/gateway`、`apps/console-api`、`packages/db`、`packages/contracts`。
- **导出与引用约束**：仅暴露 `.`、`./values`、`./playground` 三个入口，禁止 `export *`，每个导出必须有生产消费者；仅 `apps/gateway` 与 `packages/providers` 可引完整 `@gateway/ai`，`console-api`/双前端限 `@gateway/ai/{values,playground}`，`worker`/其他包限 `@gateway/ai/values`。

## 架构守卫与分层约定

除 `@gateway/ai` 边界外，以下跨服务约束由共享 Lint 插件（[lint-stg-plugin.mjs](scripts/lint-stg-plugin.mjs)，已接入根目录 `.oxlintrc.json` 与双前端 `eslint.config.js`）及 [architecture.test.ts](tests/unit/architecture.test.ts) 自动守卫，语义级原则须在设计与编码时遵守：

- **持久化数据与展示层分离**：数据库与后端 API 只存储、返回纯实体数据与结构化枚举（如 `organizations.name` 仅存实体名，`kind` / `layer` / `code` 表示类型与语义），禁止在后端用 CJK 正则猜语言、拼接 `" 的个人空间"` / `"'s Workspace"` 后缀或合成英文展示标签（如 `"Organization Override (...)"`）；本地化文案与徽标一律归前端。
- **安全策略默认 Fail-Closed**：所有 API 安全响应头统一经 `@gateway/runtime` 的 `applyApiSecurityHeaders` 输出，默认 `Cache-Control: no-store`（禁止使用过时的 HTTP/1.0 `Pragma: no-cache`）；仅明确可公开缓存的端点显式覆盖 `Cache-Control`，禁止维护“需保护的路径前缀白名单”。公开路由清单（如 `PUBLIC_ADMIN_ROUTES`）保持单一事实源，禁止在鉴权中间件与 OpenAPI 脚本中双份维护。
- **DI 装配、领域逻辑与共享原语分层**：`deps.ts` 仅负责依赖实例化与生命周期装配，禁止混入业务 SQL 或领域编排（领域编排独立成模块，如 `org-provisioning.ts`）；被 2 个及以上服务共用的纯计算收敛到 `@gateway/kernel`（零 I/O），运行时基础设施收敛到 `@gateway/runtime`，禁止跨 `apps/*` 拷贝粘贴。
- **结构化错误契约**：后端 `error.code` + `details` 是唯一机器可读契约，`error.message` 仅作开发排障英文描述；前端只按 `error.code` 与 `details` 映射本地化提示，禁止嗅探 `error.message` 子串做业务分支。

## 架构守卫与分层约定

除 `@gateway/ai` 边界外，以下跨服务约束由共享 Lint 插件（[lint-stg-plugin.mjs](scripts/lint-stg-plugin.mjs)，已接入根目录 `.oxlintrc.json` 与双前端 `eslint.config.js`）及 [architecture.test.ts](tests/unit/architecture.test.ts) 自动守卫，语义级原则须在设计与编码时遵守：

- **持久化数据与展示层分离**：数据库与后端 API 只存储、返回纯实体数据与结构化枚举（如 `organizations.name` 仅存实体名，`kind` / `layer` / `code` 表示类型与语义），禁止在后端用 CJK 正则猜语言、拼接 `" 的个人空间"` / `"'s Workspace"` 后缀或合成英文展示标签（如 `"Organization Override (...)"`）；本地化文案与徽标一律归前端。
- **安全策略默认 Fail-Closed**：所有 API 安全响应头统一经 `@gateway/runtime` 的 `applyApiSecurityHeaders` 输出，默认 `Cache-Control: no-store`（禁止使用过时的 HTTP/1.0 `Pragma: no-cache`）；仅明确可公开缓存的端点显式覆盖 `Cache-Control`，禁止维护“需保护的路径前缀白名单”。公开路由清单（如 `PUBLIC_ADMIN_ROUTES`）保持单一事实源，禁止在鉴权中间件与 OpenAPI 脚本中双份维护。
- **DI 装配、领域逻辑与共享原语分层**：`deps.ts` 仅负责依赖实例化与生命周期装配，禁止混入业务 SQL 或领域编排（领域编排独立成模块，如 `org-provisioning.ts`）；被 2 个及以上服务共用的纯计算收敛到 `@gateway/kernel`（零 I/O），运行时基础设施收敛到 `@gateway/runtime`，禁止跨 `apps/*` 拷贝粘贴。
- **结构化错误契约**：后端 `error.code` + `details` 是唯一机器可读契约，`error.message` 仅作开发排障英文描述；前端只按 `error.code` 与 `details` 映射本地化提示，禁止嗅探 `error.message` 子串做业务分支。

## 事实来源

- 当前代码、测试、`package.json` 和工具配置用于核实当前行为；现有测试可能存在缺口或错误，不能自动作为目标行为的依据。
- 本次用户明确要求及已确认的业务规则、接口契约用于确定目标行为；README、DESIGN、ADR 等用于理解设计意图，不能代替对实现与测试的核对。
- 文档、实现与本次要求冲突时，指出具体差异，按本次授权更新实现、测试和相关文档，不以现有缺陷否定目标需求。
- 不得猜测脚本名、导出、环境变量、错误码、数据库字段或 HTTP 契约；使用前必须在仓库中查到定义和现有用法，新增内容须在本次授权范围内明确定义。

## 开始修改前

- 运行 `git status --short`，识别已有修改并保留与本次任务无关的改动。

## 本地服务启动

- Gateway、Console API 与 Worker 共用单一 PostgreSQL 17 数据库（本地开发固定为 `127.0.0.1:55442/stg_local`（由 `bun run setup:local` 与 `bun run infra:up` 管理）或 `127.0.0.1:5432/stg_local`，由 `.env.local` 中的 `DATABASE_URL` 配置）和同一 Redis 实例（`REDIS_URL`），仅需执行一次 `bun run db:migrate` 应用 `0001_v6_baseline.sql`。
- 日常本地启动：执行 `bun run setup:local` 生成 `.env.local`，执行 `bun run infra:up` 启动本地 PostgreSQL 17 与 Redis，执行 `bun run db:migrate` 初始化数据库，随后在仓库根目录执行 `bun run dev` 一键拉起 `mock-providers`、`gateway`（`:8080`）、`worker`（`:8082`）与 `console-api`（`:8092` / `:8093`），或按需分别运行 `bun run gateway`、`bun run worker`、`bun run console`，访问 `http://127.0.0.1:8080/readyz` 确认就绪。隔离测试数据库只用于对应的测试与压测任务。

## 变更范围与完成标准

- 完成本次授权范围内的实现与验证，不以 TODO 代替应交付工作；不引入已知缺陷。任务外问题或环境阻塞须报告证据、影响和未完成检查，不越界代修，不宣称未执行的检查通过。
- 修复 bug 前先通过公开入口复现问题，在授权范围内消除已证实的根因，采用完整解决问题的最小充分改动；只有现有结构阻碍正确修复时才重构，不为假设中的需求预建抽象。
- 调整内部接口时，同步迁移受影响调用方、测试和文档，确认无使用后删除旧实现；不保留无必要的兼容层、旧路径别名或双轨字段。涉及外部契约或已持久化数据时，按明确的迁移要求处理。
- 本次改动不得引入安全问题或资源泄漏；受影响范围内发现的安全问题、内存泄漏和未清理任务必须修复，任务外问题按实际证据报告。
- 没有明确指定开发分支时，默认使用当前分支。切到其他分支开发后，交付时说明在哪个分支改了什么，以及当前分支状态。

## 代码风格

- 文件围绕一个内聚职责组织；紧密协作的私有函数和辅助组件可以共置。存在独立复用、独立变化原因或明显阅读负担时再拆分，避免纯转发模块。
- 函数保持单一职责，公共接口只暴露调用方需要的能力；优先使用 function，仅在需要 class 特有语义且能降低复杂度时使用 class。
- 禁止写代码注释。

## 测试编写规范

- 跨模块架构约束测试放在 `tests/unit/`，使用真实 PostgreSQL、Redis 或 HTTP 服务的集成测试放在 `tests/integration/`，客户端与 Agent 兼容矩阵测试放在 `tests/compatibility/`。
- 共享测试辅助代码使用明确的公共测试目录。单测位置和私有夹具的导入边界由[架构检查](tests/unit/architecture.test.ts)验证。
- 测试通过公开接口验证业务规则、可观察行为、边界条件和异常路径；期望值来自独立需求、人工算例或明确契约，不能复用被测逻辑计算。
- 不写仅复述实现的无效测试，例如只断言常量等于其声明值、照抄静态对象或配置作为期望值，或断言测试自己构造的数据；常量和配置承载的真实业务约束、公共契约及跨数据一致性仍应验证。
- 行为错误时测试应失败；仅改变内部实现、保持行为不变时，测试应继续通过，不绑定私有函数调用顺序或内部协作方式。
- 每个 bug 修复必须有回归用例，用例名注明症状；先确认用例在缺陷存在时因该缺陷失败，再确认修复后通过。无法取得修复前失败证据时，说明原因与实际验证方式。
- 禁止为通过门禁添加 skip、删除或弱化有效断言、调低覆盖率阈值，也不为凑用例数或覆盖率添加无意义断言；目标行为确已改变时，同步更新对应测试及变更依据。
- 明确要捕获的故障: 从当前契约中选定风险，写清触发条件、预期行为，以及哪种错误结果必须使测试失败。新增用例应提供独立保障。
- 选择能触达故障的测试层级和入口: 通过承载目标行为的实际接口执行，保留触发故障所需的装配。跨层验证时，明确每一层独有的保障。
- 按等价类和风险选择输入: 为等价条件选代表值，分别覆盖触发不同规则、临界条件或错误路径的输入和运行条件。参数化用例沿用同一行为目标。
- 构造有区分力的测试数据: 用最少的必要数据触发目标规则，给参与判断的值设置足够的差异，使错误取值、选择或转换产生不同结果。
- 让每条用例聚焦一个行为: 可独立成功或失败的行为分别验证。同一契约需要一组状态变化共同成立时，在同一用例中验证这组变化。
- 让名称和失败信息指向条件与行为: 用名称说明触发条件和预期结果。参数化测试应能从失败输出识别出具体输入或条件。
- 为期望值找独立依据: 从需求、协议、独立算例或可判定的不变量推导结果。避免复制被测算法、自比较或复述测试数据的声明值。固定值属于契约时，可以直接断言。
- 通过稳定且可观察的结果断言: 使用调用方或用户可观察的状态、输出和副作用。把内部结构、调用次数和顺序作为断言时，应有独立的契约依据。
- 按契约检查展示与交互: 只锁定验收要求明确约束的文案、呈现形式和交互细节。定位操作对象时优先使用稳定的语义信息。
- 限定快照的范围: 只记录与目标契约有关且稳定的输出。控制无关变化，并让差异能直接定位到受约束的内容。
- 保证集合断言覆盖必要结果: 契约要求有结果时，先验证必需的成员或数量条件，再检查成员属性或整体性质。契约要求无结果时，直接验证为空。
- 观察契约规定的完成结果: 按用例目标验证实际传输的数据、状态落地或其他可观察结果。动作发起、请求受理和操作完成分别使用能证明该状态的断言。
- 验证约定的失败反馈: 用契约规定的错误类型、结果或状态区分目标错误与其他失败。统一对外反馈按统一契约验证。
- 为拒绝行为建立有效对照: 让同一操作在满足条件的对照中能成功。验证拒绝时，仅改变要验证的限制条件，并确认其余前置条件仍成立。
- 验证中途失败后的状态: 在契约规定的失败点触发错误，检查已经发生的变更是否按约定保留或撤回，以及后续恢复能否收敛到预期状态。
- 验证重复执行的契约: 以契约定义的同一次操作触发重复执行，核对相应返回值、状态和副作用。分别验证被视作独立操作的条件。
- 按目标确定依赖边界: 用可控替身隔离外部依赖，保留要验证的真实逻辑。实际集成属于目标时，在受控环境穿过真实边界，并遵循访问权限和副作用限制。
- 建立真实有效的前置条件: 通过正常入口或等价的受控设置建立所需状态。确认动作实际进入目标路径，避免跳过校验、强制操作或吞掉意外异常。
- 隔离用例的可变状态与资源: 让用例能独立执行且不受顺序影响。明确共享状态的边界，并在通过或失败时都清理本次占用的资源。
- 控制会影响结果的不确定因素: 显式控制与目标有关的时间、随机输入和环境配置。使用随机采样时，保留复现失败所需的输入或种子。
- 等待与目标行为关联的异步信号: 用可观察状态、事件或完成信号同步断言。确认相关任务的失败可传到测试，避免固定等待和反复执行动作来掩盖时序问题。
- 在可判定的时点检查禁止行为: 确认触发条件已被处理，再用完成信号或契约限定的观察窗口检查禁止的副作用。观察范围应覆盖副作用可能发生的时段。
- 主动建立目标并发顺序: 控制相关操作的交错，确认竞争条件确实出现。等相关操作进入可判定状态后，检查结果和副作用是否满足契约。
- 用明确判据验证度量约束: 契约约束时间、次数或其他资源指标时，定义可重现的测量条件和独立阈值，并让越界导致失败。采样结果用于自动回归时应有明确的通过标准。
- 实际运行新用例并确认其判定依据: 核实正确行为能通过，已有缺陷的回归用例还应确认其因目标缺陷而失败。无法取得修复前证据时，记录实际验证方式。

## 验证

代码变更提交前通过适用的项目门禁。完整门禁由 `bun run verify` 执行，具体步骤以根目录 [package.json](package.json) 和 [CI 工作流](.github/workflows/verify.yml) 为准。涉及前端时，运行对应工作区定义的检查。

- 修改过程中先运行与当前改动直接相关的关键用例；完整检查集中在可独立验收的功能或性能里程碑及最终交付前，不把每次小改动都视为里程碑。
- 已通过的检查，仅在相关代码又有改动、出现新失败或有具体未验证风险时重跑或扩大范围。失败后先分析证据、缩小复现范围，不以大量重复运行代替定位，不无依据地反复跑全套检查或压测；明确验收契约要求的重复测量仍须执行。
- 纯文档修改和只读审阅按实际影响核对内容、引用和格式。仅涉及文档时，说明未执行的运行时检查。

## 提交与交付规范

- 只能提交自己改动的代码：只提交自己点名的文件路径；共享产物混有他人未提交变更时不提交，留待协调；他人在途的门禁失败如实标注归属，不越界代修。
- 并行开发使用 git worktree 物理隔离，不共享工作区。
- 禁止 `git stash`、`git reset --hard` 等会隐藏或丢弃他人改动的 Git 操作。
- 没有 push 指令时，禁止任何 push 或 publish 操作。
- 方案与代码同变：实现推翻方案时，在同一提交内先更新相关文档，再修改代码，不以口头说明代替文档更新。
