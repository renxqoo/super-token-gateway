# Super Token Gateway v6

[English](./README.md) | 简体中文

面向生产与商业化运营的高性能 LLM 网关与计费平台，基于 **Bun 1.5.0**、**TypeScript**、**Hono v5**、**React**、**PostgreSQL 17** 与 **Redis 7/8** 构建。

核心目标：**3 分钟一键开箱部署**、**主流 Coding Agent 与官方 SDK 零报错兼容**（Claude Code、Codex、Cursor、Cline），以及在 PostgreSQL 全耐久配置（`fsync=on`、`synchronous_commit=on`、`full_page_writes=on`）与真实 Redis 下实现 **30,000+ RPS** 吞吐与 **I1–I6 === 0 atoms 数学级资金守恒**。

---

## 核心特性

- **3 分钟开箱与原生三子域名隔离**：单条 `docker compose up -d` 拉起 PostgreSQL 17、Redis 7、共享预构建后端镜像（`gateway`、`console-api`、`worker`）、双 React 前端与 Caddy 入口反代：
  - `api.<domain>` → `gateway:8080`（公开推理面 `/v1/*`、`/v1beta/models/*`）
  - `app.<domain>` → `front-client` + `console-api:8092`（开发者门户 `/api/v1/*`）
  - `admin.<domain>` → `front-admin` + `console-api:8093`（平台管理后台 `/admin/v1/*`）
- **28 个内置纯 TS Provider 预设与智能路由**：多 Key 号池独立 429 冷却隔离、4 种路由策略（`cost`、`latency`、`throughput`、`priority`）、OpenRouter 兼容扩展（`models[]`、`:floor`、`:nitro`、`:thinking`、`provider.order`、`provider.zdr`）、首字前无损切换，以及一键社区模型价格目录同步（`openrouter` / `litellm`）。
- **主流客户端与 Agent 零报错兼容（`45/45` 实测通过）**：覆盖 **Claude Code**（`/v1/messages`、5m & 1h Prompt Caching、Extended Thinking 与 `signature` 保真、流式 Tool Use、`count_tokens`、`anthropic-beta` 透传过滤）、**Codex**（`/v1/responses` 完整 SSE 生命周期、Reasoning item、流式 `function_call`、Strict Structured Outputs、`input_tokens`）、**Cursor / Cline / OpenAI Chat** 与 **Gemini / 多模态**，支持跨协议无损转换与上游 400/422 错误原样保真。
- **可证明的资金扣款一致性（I1–I6 === 0）**：Redis Lua ZSET+HASH 零静默过期预占（30s 可续租 + 网关 15s 心跳）、单调 `balance_version` 防乱序覆盖、自适应同步 PG 微批结算、低余额/限额 Key 上游 `max_tokens` 预算钳制、客户端流末断连防白嫖，以及 O(1) 冷月分区归档卸载。
- **开箱即用的完整商业化闭环**：组织级不可变双币种结算（`USD` 9 位小数 / `POINTS` 6 位小数）、**GitHub & Google OAuth 2.0** 登录（PKCE + 防预注册账号劫持 + `__Host-` 独立域名 Cookie 与全非安全方法 `Origin`/`Sec-Fetch-Site` CSRF 防护）、统一 Payment SPI（**Stripe**、**支付宝 RSA2**、**微信支付 v3**、**易支付**主动核单）、订阅套餐、三层扣减（套餐 → 最早过期赠金 → 现金）、订单退款与拒付跨组织回冲、发票、兑换码与跨币种推广返佣。

---

## 3 分钟 Docker 快速启动

```sh
cp .env.example .env
# 生产环境请务必替换 .env 中的 POSTGRES_PASSWORD、ENCRYPTION_KEYS 与 KEY_PEPPER
docker compose up -d
```

预构建镜像冷启动约 12 秒即可全部就绪：

| 入口         | 本地默认地址                   | 用途                                                                           |
| ------------ | ------------------------------ | ------------------------------------------------------------------------------ |
| 平台管理后台 | `http://admin.localhost:8088`  | 60 秒首启向导、多 Key 渠道号池、价格目录同步、订单/退款、毛利与健康看板        |
| 开发者门户   | `http://app.localhost:8088`    | 自助注册 / OAuth 登录、多协议 Playground、API Key、用量、充值/套餐、发票与推广 |
| 公开推理 API | `http://api.localhost:8088/v1` | OpenAI Chat / Responses、Anthropic Messages、Gemini、Embeddings、Images        |

生产 HTTPS 自动 TLS 部署时，在 `.env` 中配置 `STG_DOMAIN=example.com`、`STG_SCHEME=https`、`STG_AUTO_HTTPS=ignore_loaded_certs`、`STG_HTTP_PORT=80`、`STG_HTTPS_PORT=443`、`INSECURE_LOCAL_DEV=0`、`CLIENT_ORIGIN=https://app.example.com` 与 `ADMIN_ORIGIN=https://admin.example.com`（详见 [.env.example](./.env.example)）。

---

## 全耐久实测性能表现

参考机：**Apple M4（10 核 / 16 GiB）**、**Bun 1.5.0**、隔离 **PostgreSQL 17.9**（`fsync=on`、`full_page_writes=on`、`synchronous_commit=on`、`wal_compression=lz4`）与隔离 **Redis 8.4.0**（全部压测场景全程开启 Redis）。完整方法与维度 A–F 全项实测证据见 [docs/performance/v6-verification.md](./docs/performance/v6-verification.md)。

| 场景                         | 压测配置                                                                      | 硬性门槛                                              | 实测结果                                                                 | 守恒（I1–I6） |
| ---------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ | ------------- |
| **C1. 低并发延迟**           | 1 节点 GW + Redis，32 组织 @ 32 并发（5s）                                    | P50 `<= 3.50 ms`，P99 `<= 8.00 ms`                    | P50 **`2.57 ms`**，P99 **`4.43 ms`**（`12,240 RPS`，`0` 错）             | `0` 偏差      |
| **C2. 单节点极限吞吐与 WAL** | 1 节点 GW + Redis，32 组织 @ 1,024 并发（5s）                                 | `>= 15,000 RPS`，WAL `<= 900 B/req`                   | **`20,349 RPS`**，WAL **`706.9 B/req`**（`0` 错）                        | `0` 偏差      |
| **C3. 双节点水平扩展**       | 2 节点 GW + Redis（`tenant_affinity=1`），32 组织 @ 1,024 并发（5s）          | `>= 22,000 RPS`，WAL `<= 900 B/req`                   | **`30,791 RPS`**，WAL **`705.7 B/req`**（`0` 错）                        | `0` 偏差      |
| **C4. 限额 Key + 热点偏斜**  | 1 节点 GW + Redis，100 全限额 `DAILY` Key + 25% 2 热点 @ 512 并发（5s）       | `>= 14,000 RPS`，P99 `<= 50 ms`，WAL `<= 1,100 B/req` | **`19,157 RPS`**，P99 **`38.91 ms`**，WAL **`882.3 B/req`**（`0` 错）    | `0` 偏差      |
| **C5. 60 秒商业高并发浸泡**  | 2 节点 GW + Worker + Redis，100 限额 Key + 25% 热点 + 150ms 上游 @ 2,048 并发 | `0` 错、`0` 重复、`tail_drift_ratio <= 1.25`          | **`779,722` 笔**、**`12,960 RPS`**、漂移 **`0.989`**（`0` 错、`0` 重复） | `0` 偏差      |
| **C6. O(1) 冷月归档卸载**    | 10 万行冷月账单（5 万 USD + 5 万 POINTS），归档 + 篡改校验 + 卸载             | `<= 500 ms`、`100%` 篡改拒绝、I4 `=== 0`              | 全程 **`172.6 ms`**（SQL `DETACH+DROP` **`93.6 ms`**），`3/3` 篡改拒绝   | `0` 偏差      |

- **单机全栈空闲内存（A3）**：应用栈 `68.85 MiB`（`gateway` + `console-api` + `worker` + `caddy`），含 PG 17 + Redis 7 全 6 容器总计 `157.66 MiB`。
- **`SIGKILL` 强杀崩溃恢复（B6）**：16 笔在途 hold 在 `5.11 s` 内全部清扫，零残留预占，客户端流末断连 100% 落账防白嫖。

---

## 系统架构

```mermaid
flowchart LR
  Agents["Claude Code / Codex / Cursor / SDKs"] --> Api["api.&lt;domain&gt; (Caddy)"] --> GW["apps/gateway (:8080)"]
  Dev["开发者浏览器"] --> App["app.&lt;domain&gt; (Caddy)"] --> FrontClient["apps/front-client"]
  App --> ConsoleC["apps/console-api (:8092)"]
  Admin["管理员浏览器"] --> Adm["admin.&lt;domain&gt; (Caddy)"] --> FrontAdmin["apps/front-admin"]
  Adm --> ConsoleA["apps/console-api (:8093)"]
  GW --> Redis[("Redis 7/8")]
  GW --> PG[("PostgreSQL 17 (单库)")]
  ConsoleC --> PG
  ConsoleA --> PG
  ConsoleC --> Redis
  Worker["apps/worker"] --> PG
  Worker --> Redis
```

### 目录结构

- `apps/gateway` — 无状态公开推理数据面（`/v1/*`、`/v1beta/models/*`、`/livez`、`/readyz`、`/metrics`）
- `apps/console-api` — 双端口商业控制面（开发者面 `:8092`、管理面 `:8093`）
- `apps/worker` — 基于 PG 咨询锁选主的后台任务服务（孤儿 hold 清扫、Redis↔PG 对账、增量日汇总、渠道探活、价格目录同步、3 个月分区跑道维护）
- `apps/front-client` / `apps/front-admin` — 独立双 React 前端（Vite、Vitest、ESLint）
- `apps/mock-providers` — 本地开发与多协议兼容性验证的模拟上游
- `packages/ai` — 零 `@gateway/*` 依赖的多协议转换、流解析与出站请求计划库
- `packages/kernel` — 纯函数精确有理数费率与 `USD`/`POINTS` 原子计量库
- `packages/contracts` — 统一 Zod HTTP 契约、错误码与公开推理路径定义
- `packages/runtime` — HTTP/1.1 连接池、版本化 AES-256-GCM 密钥环、AWS SigV4 / GCP Vertex 鉴权与生命周期管理
- `packages/db` — 单库 PG 17 基线迁移（`0001_v6_baseline.sql`，29 张表）、Drizzle Schema、按月分区与校验式归档卸载
- `packages/billing` — Redis Lua ZSET+HASH `QuotaGuard`、自适应微批结算、钱包变更与 `auditBillingConservation`
- `packages/payments` — 统一 Payment SPI（`stripe`、`alipay`、`wechat`、`epay`）、发票与返佣编排
- `packages/providers` — 28 个内置纯 TS Provider 预设、纯 TS PII 脱敏、可选审核 Webhook 客户端与社区价格解析器

---

## 本地开发与验证

前置依赖：**Bun 1.5.0**、**PostgreSQL 17**、**Redis 7/8**。

```sh
bun install
bun run setup:local
bun run infra:up
bun run db:migrate
bun run dev
```

运行完整验证与基准：

```sh
# 类型检查、Lint、格式、OpenAPI、单测(1,166)、兼容矩阵(45)、
# 真 PG+Redis 集成测试(47)、构建、产物检查与 SIGKILL 耐久演练
bun run verify

# 双前端测试（front-client 85 + front-admin 80）
bun run --cwd apps/front-client test
bun run --cwd apps/front-admin test

# 全耐久性能认证（C1–C6）
bun run bench:prod
```

---

## 相关文档

- [v6 架构设计、重构实施与量化验收方案](./docs/v6-architecture-and-plan.md)
- [ADR 0020 — v6 商业化网关架构决策](./docs/decisions/0020-v6-commercial-gateway-architecture.md)
- [v6 全耐久性能与六维验收实测报告](./docs/performance/v6-verification.md)
- [OpenAPI 契约文档](./docs/openapi.json)
