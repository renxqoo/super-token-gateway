# Super Token Gateway v6 架构设计、业务对齐与量化验收总纲

- **目标分支与工作树**：基于 `main@87867fb7` 建立独立分支 `v6`（原 `refactor/ledger-hotpath-v5` 与 `perf/ledger-v5-1-commercial` 作为 v5/v5.1 双侧复式账本归档分支完整保留）
- **架构决策记录**：[ADR 0020](./decisions/0020-v6-commercial-gateway-architecture.md)
- **技术栈**：**Bun 1.5.0**（`@types/bun@1.5.0`）+ **TypeScript** + **Hono v5**（`5.x`，ESM-only）+ **React** + **PostgreSQL 17** + **Redis 7/8**
- **前端形态**：保持双前端架构（`apps/front-client` 开发者门户 + `apps/front-admin` 管理后台），原生三子域名隔离（`api.` / `app.` / `admin.`）
- **核心原则（v6 修订总纲）**：
  - **架构做减法，业务不阉割**：v6 只剥离对聚合站明显过重的底层基础设施（双侧复式记账、16 分片供应商资金池/租约、Rust WASM 沙箱、双独立 PG 库与跨库同步、`ops-cli`），**`main` 中已验证成熟的商业、定价、多币种、多模态、异步任务、渠道运维与企业协作业务能力必须完整保留并在单库架构下打通**。
  - **代码纪律**：全仓库源码与 SQL **绝对禁止任何代码注释**、严格零 `any`、严禁跳过或弱化断言；单文件 `<= 800` 行，必须按领域与职责边界合理拆分，严禁机械截断或纯转发壳文件。

---

## 1. 文档导航（模块化专题文档，单篇均 `< 1,500` 行）

本方案按关注点拆分为 **1 篇总纲 + 6 篇专题规格文档**，任何架构调整必须同步更新对应专题文档：

| 文档                                                                                              | 核心职责与覆盖范围                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **本文（总纲）**                                                                                  | 产品目标与减重边界、`main` vs `v6` 业务对齐矩阵、系统拓扑与工作区依赖 DAG、验收总览与实施阶段地图                                                                                                                                  |
| [01. 单库数据模型、多币种账本与资金一致性协议](./v6/01-data-model-and-billing.md)                 | 单库 PG 17 全量 42 张表设计（基线 `0001` + 业务对齐迁移 `0002`）、零流水可改/有流水锁定币种规则、六条守恒不变量（I1–I6）、Redis Lua 零泄漏预占、成员子配额与 WAL 红线保护                                                          |
| [02. 多币种、全模态标准定价、峰谷分时与毛利风控](./v6/02-pricing-and-multicurrency.md)            | 动态 `currencies` 表与 `fx_rate_versions` 汇率版本、100% 接入 `packages/kernel/src/pricing/` 全 26 维度 `RateCard`（文本/图片/视频/音频/按次/矩阵/阶梯）、`pricing_modifiers` 峰谷分时与客户覆盖、试算器与配置实例                 |
| [03. 推理数据面、全协议兼容、异步任务与智能路由](./v6/03-gateway-routing-and-compatibility.md)    | 全 17 种推理端点、恢复 OpenRouter 生态查询端点（`/v1/key`, `/v1/credits`, `/v1/generation`, `/v1/models/:id/endpoints`）、视频异步任务查询/取消/失败自动退款、智能路由/熔断覆盖/价差补贴、非阻塞请求排障日志、Agent 零报错兼容矩阵 |
| [04. 商业控制面 API、OAuth/支付安全、企业协作与双前端](./v6/04-control-plane-and-frontends.md)    | 双端口隔离、OAuth 防劫持与 CSRF、统一 Payment SPI、完整 Admin/Client API 契约（含渠道测试/健康看板/上游余额/批量上架/全局日志与 Key/客户告警/路由偏好/成员配额/会话与改密）、Worker 任务表、双前端菜单与可视化定价 UX 规范         |
| [05. 量化硬性验收标准（维度 A–G）与分阶段实施路线](./v6/05-acceptance-and-roadmap.md)             | 维度 A–G 全部量化验收门槛（含多币种/全模态/峰谷/生态/运维/门户验收 G1–G8 与性能零回退 C1–C6）、Phase 1–5 基线总结与 Phase 6–8 业务对齐任务编排图                                                                                   |
| [06. 确定性数值验证基准集（Golden Vectors V1–V9）](./v6/06-deterministic-verification-vectors.md) | 独立人工推导核验的 **38+ 组精确数值黄金算例**（精确原子数、跨币种异精度 FX、全模态矩阵与量化、峰谷秒级边界、异步退款/价差补贴、并发配额、P99/时延/计数与零跳过机检脚本）                                                           |

---

## 2. 产品目标、刻意剥离项与必须对齐的业务清单

### 2.1 六大核心产品目标

1. **上游供给、稳定性与精细运维**：28 个纯 TS 内置 Provider 预设（含 `openai_compatible` 通用预设）、多 Key 号池独立冷却、多维实时智能路由（`cost` / `latency` / `throughput` / `priority` + 账号偏好 + 请求级覆盖）、首字前无损切换、故障切换价差补贴、一键渠道测活、健康监控看板、手动熔断干预、上游余额探针与模型一键发现上架。
2. **多币种与全模态商业定价能力**：彻底去除币种硬编码，支持可配置任意法币/积分结算币种（内置 `CNY`、`USD`、`POINTS`）与版本化汇率；全面接通 `packages/kernel/src/pricing/` 支持文本/缓存/思考、图片（按张与尺寸/画质矩阵）、视频/音频/音乐（按秒与分辨率/音频矩阵及步长量化）、按次/托管工具、长上下文阶梯价（`cliff`）、峰谷分时折扣（`time_windows`）、客户专属覆盖与定价试算器。
3. **主流客户端与 Agent 零报错兼容**：深度打磨 `packages/ai`，覆盖 **Claude Code**、**Cursor**、**Codex**、**Cline/Roo** 及 **OpenAI / Anthropic / Gemini 官方 SDK**，补齐 `/v1/key`、`/v1/credits`、`/v1/generation`、`/v1/models/:id/endpoints` 与视频异步任务查询/取消/自动退款闭环。
4. **3 分钟开箱与 3 分钟变现**：开源用户 1 条 `docker compose up -d` 拉起三子域名拓扑并通过 60 秒向导发出首条请求；SaaS 用户支持 **GitHub / Google OAuth 2.0** 登录，3 分钟内完成支付充值并开始调用。
5. **完整商业变现与企业自助协作**：统一 Payment SPI（Stripe / 支付宝 / 微信支付 v3 / 易支付，多币种充值折算）、订阅套餐、电子发票与开票抬头、兑换码、推广返佣、客户告警规则（Webhook/邮件）、账号级路由偏好、企业成员子预算配额、改密码与活跃会话管理、全局请求日志排障与异常用量监控。
6. **强防薅羊毛 + 100% 资金扣款一致性 + 低硬盘 I/O**：高并发下杜绝 1 原子单位刷穿余额或超限额，保持 PostgreSQL 权威账本与 Redis 预占之间 I1–I6 数学零偏差，同时全耐久高并发 WAL 严格控制在 `<= 900 B/req`。

### 2.2 明确非目标（v6 刻意剥离、永不恢复的过重基础设施）

以下重型底层机制已被证实对绝大多数 AI Token 聚合平台过度复杂，v6 **永久移除**：

| 移除对象                                                                                       | `main` 原规模 | 永久剥离原因                                                              | v6 轻量替代方案                                                                                                     |
| ---------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 供应商实时资金池（16 分片 `supplier_cells` + `supplier_leases` + 供应商复式分录 + 对账回单机） | ~18,000 行    | 上游多为月结或预充渠道，热路径锁供应商资金池导致锁序复杂度翻倍与 WAL 激增 | 每笔账单记录精确 `supplier_cost_atoms` / `supplier_cost_usd_atoms` + 渠道软预算自动停用 + **上游余额 API 主动查询** |
| 银行清算级三层 PG 租约、`billing_holds` 预扣表与 `UNKNOWN` 人工复核状态机                      | ~14,000 行    | 同步预扣落 PG 使低并发延迟翻倍、WAL 达 3.8–6.2 KiB/req                    | Redis Lua ZSET+HASH 30s 可续租 hold + 自适应同步 PG 微批结算 + 单调 `balance_version` 校准                          |
| Rust `wasmtime` 沙箱插件（`native/`）与多节点插件/路由 ACK 发布协议                            | ~7,500 行     | 强依赖 Rust/WASM 工具链与多节点状态机，实际聚合站极少编写 WASM 插件       | 纯 TS 声明式 Provider 预设 + 纯 TS PII 脱敏 + 可选 HTTP Moderation Webhook + Redis `stg:config:epoch` 秒级热加载    |
| 双独立 PG 数据库、三套最小权限角色、内部同步代理与 Outbox 投影消费                             | ~22,000 行    | 双库一致性与同步补偿代码极重，排障成本成倍放大                            | 单一 PG 17 数据库（三服务独立连接池上限与语句超时物理隔离）                                                         |
| `apps/ops-cli` 与 Bun Canary AOT 双风味发布                                                    | ~13,500 行    | 自研部署 CLI 与双风味构建维护成本高                                       | 标准多入口 `Dockerfile` + `docker-compose.yml` + `Caddyfile`                                                        |
| 跨洲 Active-Active 写入、企业人工审批流与 ClickHouse 内置 OLAP                                 | ~8,000 行     | 属于超大体量定制化需求                                                    | 单主 PG 17 按月分区 + O(1) 冷月归档卸载 + `usage_daily_rollups`；团队自助创建即用，预留干净 OLAP 外接边界           |

### 2.3 `main` vs `v6` 业务能力对齐矩阵

为避免再次发生“减重误伤业务”，明确所有业务域在 v6 的最终状态：

| 业务域               | `main` 能力                                                                                   | v6 Phase 1–5 基线现状                         | v6 最终目标（Phase 6–8 补齐后）                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **多币种与汇率**     | 动态 `currencies` + `fx_rate_versions`                                                        | 写死 `USD`/`POINTS` + 单一 `points_per_usd`   | **全面恢复并升级**：可配置 `currencies`（含 `CNY`/`USD`/`POINTS`/自定义）+ `fx_rate_versions`，零流水可改、有流水锁定 |
| **定价引擎**         | `kernel/pricing` 全 26 维 + `pricing_modifiers`（峰谷）+ 客户覆盖 + 试算器                    | 仅文本 3 框扁平 JSONB                         | **100% 接通 `kernel/pricing`**：文本/图片/视频/音频/按次/矩阵/阶梯 + 峰谷分时 + 覆盖 + 试算器 + 可视化表单            |
| **公开推理 & 生态**  | 17 操作 + `/v1/key` `/v1/credits` `/v1/generation` `/v1/models/:id/endpoints` + 异步视频任务  | 17 操作（无生态查询，视频仅 POST 无轮询退款） | **全面恢复**：补齐全部 OpenRouter 生态查询端点与 `async_tasks` 查询/取消/自动退款                                     |
| **路由与渠道运维**   | 自适应路由 + 渠道测试 + 健康看板 + 手工解除熔断/临时覆盖 + 上游余额 + 模型批量上架 + 价差补贴 | 自适应路由 + 后台静默探活                     | **全面恢复**：保留 v6 多 Key 号池，补齐一键测活、健康看板、手工干预、上游余额、模型批量发现上架与价差补贴             |
| **日志、监控与风控** | 全平台请求日志排障 + 账单退款 + 全局 Key 管理 + 异常用量监控 + 客户告警                       | 仅有基础用量与单笔退款接口（无列表页）        | **全面恢复**：非阻塞分区请求日志、后台全局排障/退款/Key 管理、异常用量监控与客户自助告警                              |
| **门户与企业协作**   | 路由偏好 + 价格矩阵估算器 + 成员子配额 + 改密/会话管理 + 开票资料 + 审计日志                  | OAuth + 组织/邀请 + 商业支付/套餐/发票/返佣   | **全面融合**：保留 v6 全部新商业闭环，补齐门户偏好、价格矩阵、成员子配额、安全设置、开票资料与组织审计                |

---

## 3. 系统架构与工作区依赖 DAG

### 3.1 三服务 + 双前端 + 单库拓扑

```mermaid
flowchart LR
  subgraph Clients["客户端与浏览器"]
    Agent["Claude Code / Cursor / Codex / SDK"]
    DevBrowser["开发者浏览器"]
    AdminBrowser["管理员浏览器"]
  end

  subgraph Proxy["入口反代 (Caddy 原生三子域名与自动 TLS)"]
    DomApi["api.domain"]
    DomApp["app.domain"]
    DomAdmin["admin.domain"]
  end

  subgraph Apps["后端三服务 (共享同一预构建镜像)"]
    GW["apps/gateway\n纯推理数据面 /v1/*\n无状态可水平扩展"]
    Console["apps/console-api\n商业与运维控制面\nclient :8092 + admin :8093"]
    Worker["apps/worker\nPG 直连选主后台任务\n对账 / 探活 / 告警 / 异步任务 / 分区"]
  end

  subgraph Static["独立双前端静态产物"]
    FrontClient["apps/front-client"]
    FrontAdmin["apps/front-admin"]
  end

  subgraph Data["权威数据与热状态"]
    PG[("单一 PostgreSQL 17\n权威账本 · 配置 · 定价 · 分区账单与日志\nmax_connections=200")]
    Redis[("Redis 7/8\nZSET+HASH 预占 · 限流 · 熔断 · Pub/Sub")]
  end

  Upstream["上游模型渠道与多 Key 号池"]
  Pay["Stripe / 支付宝 / 微信 / 易支付"]
  OAuth["GitHub / Google OAuth"]
  Notify["客户 Webhook / SMTP 邮件"]

  Agent --> DomApi --> GW
  DevBrowser --> DomApp
  DomApp --> FrontClient
  DomApp --> Console
  AdminBrowser --> DomAdmin
  DomAdmin --> FrontAdmin
  DomAdmin --> Console

  GW --> Redis
  GW --> PG
  GW --> Upstream
  Console --> PG
  Console --> Redis
  Console --> Pay
  Console --> OAuth
  Console --> Upstream
  Worker --> PG
  Worker --> Redis
  Worker --> Upstream
  Worker --> Notify
```

### 3.2 工作区依赖 DAG 与职责边界

严格保持无环依赖并由 [tests/unit/architecture.test.ts](../tests/unit/architecture.test.ts) 强制校验：

- **`packages/ai`**（零 `@gateway/*` 依赖）：多协议请求/响应/流式转换、17 种操作规范化、26 个计量维度词汇表、多模态输入测量与输出预算估算、Playground 辅助。
- **`packages/kernel`** → `ai/values`：动态多币种精度解析与精确有理数金额计算、`packages/kernel/src/pricing/` 完整标准定价编译器/解析器/评估器/预占器（支持多币种 FX、全模态矩阵、阶梯价、峰谷时间窗、商业覆盖与毛利风控）。
- **`packages/contracts`** → `kernel`, `ai`, `ai/values`：统一公开 `/v1/*`、开发者面 `/api/v1/*`、管理面 `/admin/v1/*` Zod 契约与错误码。
- **`packages/runtime`** → `kernel`, `contracts`, `ai/values`：HTTP 传输池（`http-pool`/`bun-http1*`）、SSRF 防护安全网路、云厂商鉴权（AWS SigV4 + GCP Vertex OAuth JWT）、版本化 AES-256-GCM 密钥环、路由与生命周期管理、本地限流回退。
- **`packages/db`** → `kernel`, `contracts`：单一 PG 17 Drizzle Schema、基线迁移 `0001_v6_baseline.sql` + 业务对齐迁移 `0002_v6_business_parity.sql`、按月分区跑道与 O(1) 归档卸载、连接池与语句超时隔离。
- **`packages/billing`** → `kernel`, `contracts`, `db`：单侧强一致客户账本、Redis Lua ZSET+HASH `QuotaGuard`（含组织余额、Key 限额与企业成员子配额实时校验）、自适应同步微批结算、单调 `balance_version` 校准、退款/拒付/异步任务退款回冲、`auditBillingConservation`。
- **`packages/payments`** → `kernel`, `contracts`, `db`, `billing`, `runtime`：统一 Payment SPI（Stripe、支付宝 RSA2、微信支付 v3、易支付主动查单）+ 多币种汇率入账、发票与跨币种返佣编排。
- **`packages/providers`** → `contracts`, `ai`, `ai/values`, `runtime`：28 个纯 TS 声明式 Provider 预设（含 `openai_compatible` 通用预设）、纯 TS PII 脱敏与可选 Moderation Webhook、社区价格目录同步（OpenRouter/LiteLLM）、上游模型列表发现器、上游账户余额查询器。

服务端三应用连接与职责隔离：

- **`apps/gateway`**（`:8080`）：纯推理与生态查询数据面；PG 连接池上限 **`12`**、`statement_timeout = 3s`；热路径零 DB 读（内存编译快照 `CompiledCatalogSnapshot` + `CompiledPricingPlan` + Redis 热配额），结算同步微批，排障日志与健康事件独立异步微批落盘。
- **`apps/console-api`**（`:8092` 开发者面 + `:8093` 管理面）：物理双端口控制面；PG 连接池上限 **`12`**、`statement_timeout = 15s`；写操作完成后立即递增 `stg:config:epoch`、写 `stg:key:revoked:{keyHash}` 并发布 Redis Pub/Sub 通知；支持渠道即时探活、上游余额查询与模型发现（走 `packages/runtime` SSRF 防护传输层）。
- **`apps/worker`**（`:8082` 健康/指标端点）：直连 PG 会话通过 `pg_try_advisory_lock` 选主，连接池上限 **`4`**；负责孤儿 hold 清扫与对账、`usage_daily_rollups` 水位线增量刷新、冷却 Key 自动探活、渠道软预算监控、视频异步任务轮询与自动退款、客户告警评估与 Webhook/SMTP 投递、异常用量检测、社区价格同步、订阅/赠金/成员配额过期落账与 3 个月分区跑道维护。

---

## 4. 验收维度总览（维度 A–G）

所有验收项均须在隔离真实环境中以可复现自动化测试与基准脚本取证，详见 [05. 量化硬性验收标准与实施路线](./v6/05-acceptance-and-roadmap.md)：

| 维度  | 核心验收主题                                 | 关键量化红线                                                                                                      | 当前状态                                           |
| ----- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| **A** | 3 分钟开箱、容器化与三子域名隔离             | 冷启动 `<= 60s`、首请求 `<= 180s`、全栈内存 `<= 1.0 GiB`、跨子域名/CSRF 拦截 `100%`                               | Phase 5 已通过，Phase 8 复验                       |
| **B** | 资金扣款一致性与防薅羊毛                     | I1–I6 偏差 `=== 0` atoms、低余额/限额 Key/成员配额 `0` 刷穿、`SIGKILL` 零泄漏                                     | Phase 5 已通过，Phase 6/8 扩展多币种与成员配额复验 |
| **C** | 全耐久性能、吞吐与低存储 I/O                 | C1 P50 `<= 3.50 ms` / P99 `<= 8.00 ms`、C2 `>= 15k RPS` / WAL `<= 900 B/req`、C3 `>= 22k RPS`、C5 60s 浸泡 `0` 错 | Phase 5 已通过，Phase 8 必须零回退通过             |
| **D** | 主流客户端与 Agent 零报错兼容                | Claude Code / Codex / Cursor / Gemini / 多模态 + 生态查询端点与视频异步任务 `100% PASS`                           | Phase 3 已通过基础，Phase 7 补齐生态与异步任务     |
| **E** | 上游供给、商业闭环、OAuth 与双前端           | 28 个内置预设（含 `openai_compatible`）、4 支付渠道、OAuth 防劫持 `100%`、双前端 0 错 0 警                        | Phase 4 已通过基础，Phase 8 复验                   |
| **F** | 代码规模、模块化与对抗审查                   | 全仓非测试代码 `<= 165,000` 行（较 `main` 仍减重 `>= 32%`）、0 注释、单文件 `<= 800` 行、`VERDICT: CLEAN`         | Phase 5 已通过（R1–R3），Phase 8 执行 R4           |
| **G** | **多币种、全模态峰谷定价与 `main` 业务对齐** | G1–G8 覆盖 `CNY`/自定义币种、26 维全模态、峰谷时区边界、生态端点、渠道运维、门户告警/偏好/子配额 `100% PASS`      | **Phase 6–8 新增核心验收**                         |

---

## 5. 演进路线地图

- **Phase 1–5（已完成，PR #19 基线）**：完成 Bun 1.5.0 + Hono v5 技术栈升级、单库 PG 17 + Redis Lua 零泄漏预占与 I1–I6 资金一致引擎、纯 TS Provider 号池与基础路由、Claude/Codex/Cursor/Gemini 兼容基线、Payment SPI/订阅/发票/兑换码/返佣/OAuth/Quickstart、容器三子域名部署与 C1–C6 全耐久性能达标。
- **Phase 6（多币种、全模态标准定价与峰谷引擎对齐）**：落地迁移 `0002_v6_business_parity.sql`、动态 `currencies` + `fx_rate_versions`、100% 接入 `packages/kernel/src/pricing/`（`price_versions` + `pricing_modifiers` + `org_pricing_overrides` + 试算器）与后台可视化多模态/峰谷/币种 UI。
- **Phase 7（Gateway 生态端点、异步任务、渠道运维与排障对齐）**：恢复 `/v1/key`, `/v1/credits`, `/v1/generation`, `/v1/models/:id/endpoints`、视频异步任务查询/取消/自动退款、故障切换价差补贴、非阻塞分区 `inference_request_logs`、渠道一键测试/健康看板/手动熔断干预/上游余额、模型批量发现上架、全局请求日志与全局 API Key 管理。
- **Phase 8（门户自助、企业协作、异常监控与全量复验 R4）**：恢复客户告警规则与 Webhook/SMTP 投递、账号级路由偏好、模型价格矩阵与估算器、企业成员子预算配额、改密码与会话管理/开票资料/组织审计、异常用量监控；重跑维度 A–G 全量验证并完成最终独立对抗审查（R4）。
