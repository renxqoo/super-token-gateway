# 07. 企业风控架构方案：细粒度 IP 访问控制与多维滑动窗口限流（V13）

- **所属版本**：Super Token Gateway v6（V13 增量演进，迁移版本 `2026122304` / `0006_v6_risk_control.sql`）
- **关联验收文档**：[08. V13 风控确定性数值验收基准集（V13-1 ~ V13-12）](./08-risk-control-deterministic-acceptance.md)
- **基线参照**：[01. 数据模型与账务](./01-data-model-and-billing.md)、[03. 网关路由与兼容](./03-gateway-routing-and-compatibility.md)、[04. 控制面与双前端](./04-control-plane-and-frontends.md)

---

## 1. 背景、目标与硬性约束

### 1.1 当前风控现状与已证实缺口

经核对当前 `v6` 实现，系统已有 `organizations.max_concurrency`、`api_keys.rpm_limit / tpm_limit / max_concurrency` 以及 Redis Lua 单 Key 近似滑动窗口限流，但在企业级风控场景存在 **6 个明确缺口**：

1. **缺失组织级与 API Key 级 IP 白名单（CIDR）**：密钥一旦泄露，任意公网 IP 均可直接盗刷推理额度或操作开发者控制台。
2. **Console 取客户端 IP 存在 Header 伪造漏洞**：[apps/console-api/src/http.ts](../../apps/console-api/src/http.ts) 当前 `getClientIp()` 直接读取 `X-Forwarded-For` 首段，攻击者伪造请求头即可绕过基于 IP 的防护；且 `apps/gateway/src/main.ts` 与 `apps/console-api/src/main.ts` 尚未把 `Bun.serve` 的 `server.requestIP(req)` 透传至请求上下文。
3. **缺少组织级（租户级）RPM / TPM 天花板与平台默认限额**：单一租户可通过创建多把 Key 绕过 Key 级限流，打爆共享上游渠道配额（Noisy Neighbor）。
4. **缺少模型级细粒度限流与覆盖体系**：无法对稀缺贵模型（如顶级推理/视频模型）设严格配额，同时对高吞吐低价模型保持宽松配额；也无法在企业组织内为测试 Key 单独收窄某贵模型限额。
5. **TPM 仅按最坏预估扣减、结算/失败不回补**：[apps/gateway/src/inference/admission.ts](../../apps/gateway/src/inference/admission.ts) 准入时按 `estimatedInputTokens + outBound` 累加 TPM 桶，请求实际只输出极少 Token 或上游报错失败后从不退回差额，极易触发假性 `429`。
6. **缺少 L0 边缘撞库防刷、标准限流响应头与盗刷告警闭环**：Gateway 鉴权前缺少按源 IP 拦截无效 Key 暴力撞库；429/200 响应缺少 OpenAI/Anthropic 生态依赖的 `Retry-After` 与 `x-ratelimit-*` 响应头；`usageMonitor` 缺少针对 IP 白名单连续拦截的盗刷告警。

### 1.2 硬性架构约束

- **零财务守恒退化**：所有被 IP 白名单、L0 撞库封禁或任意限流维度拒绝的请求，均不得产生任何账单、钱包扣款或残留 Redis 预扣，全链路保持 `I1–I6 === 0`。
- **零脏计数与零并发泄漏**：多维度限流必须在单次 Redis Lua 中完成「全部通过才写入、任一超限全部不写」的原子判定；所有并发槽位绑定 Hold 生命周期，进程 `SIGKILL` 后由 Worker 自动清扫归零。
- **零热路径吞吐回退**：未配置限流规则的高频租户继续命中 Tier-2 Escrow Lease；未配置覆盖表的 Key 不产生额外 Redis Key 与 RTT；两段式 TPM 校正复用现有 `SYNC_SETTLE_BATCH` / `RELEASE_HOLD` / `SWEEP_EXPIRED`，**0 额外 Redis RTT**。
- **工程与代码规范**：零代码/SQL/Lua 注释，零 `any`，单文件 `<= 800` 行，100% 前后端 API 覆盖率测试与 OpenAPI 契约同步，迁移必须登记到 `packages/db/src/migrations/manifest.json`。

---

## 2. 真实客户端 IP 提取（防 `X-Forwarded-For` 伪造）

### 2.1 统一提取算法（复用并硬化 `@gateway/runtime`）

继续以 [packages/runtime/src/ip.ts](../../packages/runtime/src/ip.ts) 为唯一事实来源，不做重复实现，并完成以下硬化与全链路接线：

1. **环境变量配置**：Gateway（`GatewayConfig`）与 Console API（`ConsoleConfig`）统一新增 `TRUSTED_PROXY_CIDRS`（逗号分隔 IPv4/IPv6 CIDR，默认空数组 `[]`）。启动时逐项通过 `validateCidr()` 校验，非法配置直接拒绝启动（Fail-Closed）。
2. **底层的 TCP 对端地址透传**：
   - `apps/gateway/src/main.ts`、`apps/console-api/src/main.ts`、`scripts/dev.ts` 及集成测试夹具通过 `Bun.serve` 的 `fetch(req, server)` 提取 `server.requestIP(req)?.address`，注入 Hono 环境变量（如 `Bindings: { peerIp?: string }`），再写入上下文变量 `clientIp`。
3. **从右向左安全剥离规则（硬化 `clientAddress`）**：
   - 先对 `peer` 做 IPv4-mapped IPv6 规范化（`::ffff:203.0.113.5` -> `203.0.113.5`）。
   - 若 `TRUSTED_PROXY_CIDRS` 为空，或 `peer` **不在** `TRUSTED_PROXY_CIDRS` 中：直接返回 `peer`，**完全忽略 `X-Forwarded-For` / `X-Real-IP`**。
   - 若 `peer` 在 `TRUSTED_PROXY_CIDRS` 中且存在 `X-Forwarded-For`：按逗号拆分后**从右向左**逐跳检查：
     - 遇到第一个不在 `TRUSTED_PROXY_CIDRS` 中的合法 IP 立即停止并返回该 IP；
     - 仅校验从右向左实际遍历到的跳数（最多 32 跳），遇到非合法 IP 立即抛出 `400 invalid_forwarded_ip`；**客户端在最左侧恶意拼接的伪造字段若位于已停止跳数左侧，不信任也不应放行绕过**（当已遍历跳数均合法且命中首个非可信公网 IP 即定锤，彻底杜绝攻击者伪造左侧 XFF 绕过或故意注入垃圾字符串触发误报）。
   - 若 `peer` 在 `TRUSTED_PROXY_CIDRS` 中且无 `X-Forwarded-For`，可选回退至 `X-Real-IP`（仅当其为合法 IP，否则拒绝）；若两者均无则返回 `peer`。
4. **移除 Console 历史盲信逻辑**：替换 [apps/console-api/src/http.ts](../../apps/console-api/src/http.ts) 中的 `getClientIp()`，使其统一走上述可信代理链结果。

### 2.2 CIDR 规范化与上限约束

- 所有持久化到数据库的 CIDR 字符串（`organizations.allowed_ip_cidrs`、`api_keys.allowed_ip_cidrs`）在写入口必须通过 `validateCidr()` 校验并按**网络掩码规范化去重**（例如 `203.0.113.10` -> `203.0.113.10/32`，`203.0.113.99/24` 规范化或保留合法网络前缀、`::ffff:198.51.100.7` -> `198.51.100.7/32`）。
- 单个组织或单个 API Key 最多配置 **`128`** 条 CIDR（防超大列表放大内存与匹配开销）。

---

## 3. IP 白名单（CIDR）访问控制设计

### 3.1 数据层级与交集规则（只紧不松）

| 字段                              | 归属表                 | 语义                                                         | 生效面                                                                      |
| --------------------------------- | ---------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| `allowed_ip_cidrs`                | `public.organizations` | 组织级 IP 白名单（空数组 = 不限）                            | Gateway `/v1/*`（始终生效） + Console `/api/v1/orgs/:orgId/*`（受开关控制） |
| `enforce_ip_allowlist_on_console` | `public.organizations` | 是否对开发者控制台组织接口强制执行组织白名单（默认 `false`） | Console `/api/v1/orgs/:orgId/*`                                             |
| `allowed_ip_cidrs`                | `public.api_keys`      | API Key 级 IP 白名单（空数组 = 继承组织规则）                | Gateway `/v1/*`                                                             |

**Gateway 判定公式（AND 交集，只紧不松）**：

```text
orgAllowed = (org.allowed_ip_cidrs.length === 0) || inCidrs(clientIp, org.allowed_ip_cidrs)
keyAllowed = (key.allowed_ip_cidrs.length === 0) || inCidrs(clientIp, key.allowed_ip_cidrs)
allowed    = Boolean(clientIp) && orgAllowed && keyAllowed
```

- 若组织已配置白名单，组织内任何成员新建/修改的 API Key 只能在其子集内进一步收窄，绝不可放宽突破组织边界。
- 任一侧未命中时，Gateway 在 **API Key 鉴权完成后、任何余额/限流/上游操作前** 立即拦截：
  - HTTP 状态码：`403`
  - 错误码：`ip_not_allowed`（`details.scope`: `"organization"` 或 `"api_key"`，便于排障）
  - 写入 `inference_request_logs`（`http_status = 403`, `error_code = 'ip_not_allowed'`, `organization_id`, `api_key_id`, `attempts = []`），供管理员审计及 `usageMonitor` `IP_BLOCK_BURST` 规则统计；**不写入 `usage_charges`、不扣费、不消耗 RPM/TPM**。

### 3.2 Console 开发者后台白名单、多组织隔离、防自锁与超管解锁

1. **多组织不误锁个人账号**：
   - 在 `clientApp` 上仅针对组织作用域路径 `/api/v1/orgs/:orgId/*` 挂载统一白名单校验（复用/内聚在组织鉴权中间件中，确保涵盖成员、Key、账单、用量、日志、告警、企业配额、Playground 等全部组织接口）。
   - 全局用户接口（`/api/v1/auth/login`、`/api/v1/auth/me`、`/api/v1/auth/sessions`、`/api/v1/orgs` 列表、`/api/v1/currencies`）**不受单个组织的白名单拦截**，确保同时隶属多个组织的用户仍可正常登录并访问未设白名单的个人或其他组织。
   - `/api/v1/orgs` 列表返回每条组织的 `ip_allowlist_enabled: boolean` 及 `current_ip_allowed: boolean`，前端切入受限组织时能清晰引导提示。
   - 拦截响应：`HTTP 403`，`error.code = "org_ip_not_allowed"`，`error.details = { client_ip, organization_id }`。
2. **防自锁铁律（Client 端强校验）**：
   - 组织 `OWNER` / `ADMIN` 通过 `PATCH /api/v1/orgs/:orgId` 修改 `allowed_ip_cidrs` 或 `enforce_ip_allowlist_on_console` 时：
     - 若提交后的结果满足 `nextEnforceOnConsole === true` 且 `nextCidrs.length > 0`：后端强制检查当前请求解析出的 `clientIp` **必须命中 `nextCidrs`**；否则拒绝保存，返回 **`HTTP 400`**（`error.code = "ip_allowlist_self_lockout"`，`details.client_ip`）。
     - 若提交 `enforce_ip_allowlist_on_console: true` 但 `nextCidrs.length === 0`：后端拒绝返回 **`HTTP 400`**（`error.code = "ip_allowlist_empty"`），防止误导性配置。
   - 同时提供只读辅助字段：在 `GET /api/v1/orgs/:orgId` 与 `GET /api/v1/auth/me` 返回 `request_ip: string | null`，方便开发者后台 UI 直接展示“当前来访 IP”并提供“一键填入当前 IP”按钮。
3. **超管紧急解锁（Admin 独立逃生通道）**：
   - 平台超管运行在独立 `admin` 子域（`/admin/v1/*`），**永远不受任何租户的 `allowed_ip_cidrs` 限制**。
   - 平台超管可通过 `PATCH /admin/v1/orgs/:orgId` 修改/清空 `allowed_ip_cidrs` 或关闭 `enforce_ip_allowlist_on_console`，也可调用显式紧急解锁动作 `POST /admin/v1/orgs/:orgId/ip-allowlist/unlock`（将 `enforce_ip_allowlist_on_console = false`，可选 `clear_cidrs: boolean` 决定是否同时清空 Gateway 白名单），强制记录 `admin_audit_logs`（`action = 'org.ip_allowlist.unlock'`）并触发 `invalidator.invalidateConfig("org_ip_allowlist_updated")` + `org:invalidate` / 清除 Gateway `apiKeyCache`，确保全节点 `< 1s` 热生效。

---

## 4. 四层纵深限流与防刷架构（L0 + L1 + L2 + L3）

### 4.1 纵深防御总览

```mermaid
flowchart TD
    Req["推理请求 /v1/*"] --> IP["提取真实 clientIp<br/>(TRUSTED_PROXY_CIDRS 右向左剥离)"]
    IP --> L0["L0 边缘 IP 防护 (鉴权前)<br/>1. 撞库封禁黑名单检查<br/>2. 可选全局单 IP 突发 RPM"]
    L0 -->|命中封禁/超限| R429IP["429 ip_auth_blocked / ip_rate_limit_exceeded<br/>+ Retry-After"]
    L0 -->|放行| Auth["API Key 鉴权 (缓存/DB)"]
    Auth -->|无效/吊销/过期| AuthFail["记录 L0 失败计数<br/>超阈值写封禁 TTL -> 401"]
    Auth -->|通过| IpAllow["IP 白名单校验<br/>org.allowed_ip_cidrs ∩ key.allowed_ip_cidrs"]
    IpAllow -->|未命中| R403["403 ip_not_allowed<br/>写日志 + 供 usageMonitor 告警"]
    IpAllow -->|放行| Route["模型解析 + 路由候选 + 预估 Token/费用"]
    Route --> Lua["单次原子 Redis Lua RESERVE / RESERVE_BATCH<br/>同时校验 L1(Org) + L2(Key) + L3(Org×Model & Key×Model)<br/>的 RPM / TPM / Concurrency + 余额/配额"]
    Lua -->|任一超限| R429["429 (0 脏计数)<br/>+ Retry-After + x-ratelimit-*"]
    Lua -->|全部通过| Up["派发上游推理"]
    Up --> End["结算 / 失败释放 / SIGKILL 清扫<br/>释放全部并发槽位 + 0 额外 RTT 回补 TPM 差额"]
```

### 4.2 L0 边缘 IP 防护（Gateway 鉴权前）

为防止无 Key 洪水、随机碰撞 `sk_live_*` 撞库打穿鉴权缓存与数据库，同时避免误伤共享公司出口 NAT IP 的正常企业员工：

1. **无效 Key 暴力撞库保护（默认开启）**：
   - 配置项（`platform_settings`，经 `GatewaySnapshot` 热同步）：
     - `gateway_ip_auth_fail_limit`：单 IP 每 60s 窗口允许的鉴权失败次数，默认 **`30`**（`0` 表示关闭，范围 `0..100000`）。
     - `gateway_ip_auth_block_sec`：触发后封禁时长（秒），默认 **`300`**（范围 `10..86400`）。
   - 触发口径：仅在鉴权返回 `401`（缺少 Key、格式错误、不存在、已吊销、已过期）时记录 `${prefix}:edge:authfail:${clientIp}:${minBucket}`（加权双桶滑动窗口或 60s 滚动计数）；当失败次数 `>= gateway_ip_auth_fail_limit` 时写入 `${prefix}:edge:authblock:${clientIp}`（`EX = gateway_ip_auth_block_sec`）。
   - 拦截行为：封禁期内该 IP 任意推理请求在进入鉴权前直接返回 **`HTTP 429`**，`error.code = "ip_auth_blocked"`，携带精确 `Retry-After`（取 Redis `PTTL` 向上取整秒数），**0 DB 查询、0 余额查询**。
   - **企业 NAT 零误杀**：合法 Key 的正常请求、402 余额不足、400 参数错误、429 业务限流均**绝不计入**撞库失败计数。
2. **单 IP 全局突发总 RPM 护栏（默认关闭，运维秒级可开）**：
   - 配置项：`gateway_ip_rpm_limit`（默认 **`0`** 关闭，范围 `0..1000000`）。
   - 开启（`> 0`）后，在鉴权前按 `${prefix}:edge:iprpm:${clientIp}:${minBucket}` 执行加权双桶滑动窗口校验，超限直接返回 **`HTTP 429`**，`error.code = "ip_rate_limit_exceeded"` + `Retry-After` + `x-ratelimit-*-requests`。
3. **Redis 不可用降级**：L0 使用与 `QuotaGuard` 相同的 Redis 客户端；无 Redis 本地单机模式自动回退到有界内存计数实现（`MemoryEdgeIpGuard`，`maxEntries = 50_000` 防 OOM）。

### 4.3 L1 / L2 / L3 三层业务限流与优先级矩阵

#### 4.3.1 组织级三态继承语义（L1）

在 `public.organizations` 新增 `rpm_limit INTEGER`、`tpm_limit BIGINT`（与既有 `max_concurrency INTEGER NOT NULL DEFAULT 20` 并列），在 `platform_settings` 新增 `default_org_rpm`（`integer | null`，默认 `null`）与 `default_org_tpm`（`bigint | null`，默认 `null`）：

| `organizations.rpm_limit` / `tpm_limit` 取值 | 业务含义               | 生效上限计算                                                                                 |
| -------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| `NULL`                                       | **继承平台全局默认**   | `platform_settings.default_org_rpm` / `default_org_tpm`（平台默认也为 `null` 或 `0` 时不限） |
| `0`                                          | **显式豁免（无限制）** | `0`（不限，即便平台全局默认开启也不约束该 VIP/压测组织）                                     |
| `> 0`                                        | **组织自定义上限**     | 该精确正整数值                                                                               |

#### 4.3.2 平台模型默认 + 组织/Key 模型覆盖表（L3）

1. **`public.models` 新增可选默认单租户限额**：
   - `default_rpm_limit INTEGER CHECK (default_rpm_limit IS NULL OR default_rpm_limit >= 1)`
   - `default_tpm_limit BIGINT CHECK (default_tpm_limit IS NULL OR default_tpm_limit >= 1)`
   - `default_max_concurrency INTEGER CHECK (default_max_concurrency IS NULL OR default_max_concurrency >= 1)`
2. **新增 `public.rate_limit_overrides` 表**（同时承载 `ORG × Model` 与 `API_KEY × Model` 覆盖）：
   - `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
   - `scope_type TEXT NOT NULL CHECK (scope_type IN ('ORG', 'API_KEY'))`
   - `scope_id UUID NOT NULL`
   - `organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE`
   - `api_key_id UUID REFERENCES public.api_keys(id) ON DELETE CASCADE`
   - `model_id UUID NOT NULL REFERENCES public.models(id) ON DELETE CASCADE`
   - `rpm_limit INTEGER`
   - `tpm_limit BIGINT`
   - `max_concurrency INTEGER`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
   - **数据库级铁约束**：
     - `UNIQUE (scope_type, scope_id, model_id)`
     - 至少一项非空：`rpm_limit IS NOT NULL OR tpm_limit IS NOT NULL OR max_concurrency IS NOT NULL`
     - 引用一致性：`(scope_type = 'ORG' AND api_key_id IS NULL AND scope_id = organization_id) OR (scope_type = 'API_KEY' AND api_key_id IS NOT NULL AND scope_id = api_key_id)`
     - 数值边界：`ORG` 作用域允许 `>= 0`（`0` 表示对该组织豁免该模型的平台默认限额，`NULL` 表示仅覆盖其他维度、该维度继续继承模型默认）；`API_KEY` 作用域仅允许 `IS NULL OR >= 1`（Key 级只能收窄，不允许设 `0` 绕过组织或模型默认）。

#### 4.3.3 单次请求的 4 维生效上限解析公式

对请求 `(orgId, apiKeyId, primaryModelId)`，Gateway 在内存中以 $O(1)$ Map 查找解析出 4 组独立上限（值为 `0` 代表该维度不启用，Lua 自动跳过且不建 Redis Key）：

1. **L1 组织总上限（`org`）**：
   - `orgConc = org.max_concurrency`
   - `orgRpm = resolveOrgLimit(org.rpm_limit, settings.default_org_rpm)`
   - `orgTpm = resolveOrgLimit(org.tpm_limit, settings.default_org_tpm)`
2. **L2 Key 总上限（`key`）**：
   - `keyConc = key.max_concurrency ?? 0`
   - `keyRpm = key.rpm_limit ?? 0`
   - `keyTpm = key.tpm_limit ?? 0n`
3. **L3a 有效组织×模型上限（`org_model`）**：
   - 对每一项（`rpm / tpm / max_concurrency`）：
     - 若存在 `ORG` 覆盖且该项为 `0` -> 生效为 `0`（显式豁免模型默认）；
     - 若存在 `ORG` 覆盖且该项 `> 0` -> 生效为该覆盖值（替代模型默认，可提额也可降额）；
     - 否则回退至 `model.default_* ?? 0`。
4. **L3b Key×模型上限（`key_model`）**：
   - 若存在 `API_KEY` 覆盖，按项取 `override.* ?? 0`；否则全为 `0`。

**运行时强制 AND 交集**：4 组独立维度在同一次 Redis Lua 内全部并行检查——例如某组织对 `claude-opus` 的有效上限为 `200 RPM`，某测试 Key 对 `claude-opus` 设了 `5 RPM`，两者同时受各自计数桶约束（测试 Key 最多打 `5 RPM`，且整个组织下所有 Key 加起来最多打 `200 RPM`；若某 Key 误填 `300 RPM`，实际第 `201` 次仍被 `org_model` 桶拦截，且 UI 表单实时给出黄色预警提示）。

- **多模型容灾链归属规则**：若请求带模型别名或降级链（如 `fallback_models`），限流维度统一绑定至**准入时解析出的主目标模型 `primaryModelId`**，确保 Hold 并发计数与 `x-ratelimit-*` 响应头确定一致。

---

## 5. Redis Lua 原子算法、精确 `Retry-After` 与两段式 TPM 回补

### 5.1 Redis Key 规范（严格 O(1) 空间）

| 维度          | 并发槽位 Key（随 Hold 释放/清扫）         | RPM 滑动桶 Key（`EX = 125s`）       | TPM 滑动桶 Key（`EX = 125s`）       |
| ------------- | ----------------------------------------- | ----------------------------------- | ----------------------------------- |
| L1 Org        | `${p}:org:${oid}`（已有 `inflight` 字段） | `${p}:rl:rpm:org:${oid}:${b}`       | `${p}:rl:tpm:org:${oid}:${b}`       |
| L2 Key        | `${p}:conc:key:${kid}`（已有）            | `${p}:rl:rpm:${kid}:${b}`（已有）   | `${p}:rl:tpm:${kid}:${b}`（已有）   |
| L3a Org×Model | `${p}:conc:om:${oid}:${mid}`              | `${p}:rl:rpm:om:${oid}:${mid}:${b}` | `${p}:rl:tpm:om:${oid}:${mid}:${b}` |
| L3b Key×Model | `${p}:conc:km:${kid}:${mid}`              | `${p}:rl:rpm:km:${kid}:${mid}:${b}` | `${p}:rl:tpm:km:${kid}:${mid}:${b}` |

其中分钟桶号 $b = \lfloor \text{now\_ms} / 60{,}000 \rfloor$，未配置上限（`limit == 0`）的维度绝不读写任何 Redis Key。

### 5.2 加权双桶滑动窗口与精确 `retry_after_ms` 数学公式

设窗口 $W = 60{,}000\text{ ms}$，当前桶内已流逝时间 $e = \text{now\_ms} \bmod W \in [0, W)$，上一分钟桶权重 $w = 1 - e / W \in (0, 1]$，上一分钟桶计数值为 $P$，当前分钟桶计数值为 $C$，本次请求增量 $d$（RPM 为 `1`，TPM 为 `estTokens`），上限为 $L > 0$：

1. **当前窗口有效用量**：
   $$U = P \cdot w + C$$
2. **判定条件**：
   - 允许放行当且仅当：$U + d \le L$（为杜绝浮点精度偏差，在 Lua 中可等价写成整数/精确比较或保留标准浮点并取 `math.floor` / `math.ceil` 一致化；具体采用整数化判定：$P \cdot (W - e) + (C + d) \cdot W \le L \cdot W$，**零 IEEE-754 边界误差**！）。
3. **剩余配额（供 `x-ratelimit-remaining-*`）**：
   - 放行后：`remaining = max(0, floor(L - (P * (W - e) / W + C + d)))`
   - 拒绝时：`remaining = 0`
4. **精确 `retry_after_ms` 推导（被拒时）**：
   - **情况 A（$C + d \le L$ 且 $P > 0$，由上一分钟残余权重触发）**：
     $$\text{retry\_after\_ms} = \max\left(1,\ \left\lceil \frac{P \cdot (W - e) - (L - C - d) \cdot W}{P} \right\rceil\right)$$
     验证：等待至 $e' = e + \text{retry\_after\_ms} \le W$ 时，$P \cdot (W - e') \le (L - C - d) \cdot W$，请求**数学保证必定通过**。
   - **情况 B（$C + d > L$ 且 $d \le L$，当前桶本身已满需跨入下一分钟）**：
     $$\text{retry\_after\_ms} = (W - e) + \left\lceil \frac{(C + d - L) \cdot W}{C} \right\rceil$$
     验证：跨入下一分钟后原 $C$ 变为新 $P'$、新 $C' = 0$，再过上述毫秒数时 $C \cdot (W - e_{\text{next}}) \le (L - d) \cdot W$，请求**数学保证必定通过**。
   - **情况 C（$d > L$，单次请求预估 Token 超过整分钟 TPM 上限）**：
     返回 `retry_after_ms = 60000`，拒绝原因为 `RATE_LIMIT_TPM`（附明细 `single_request_exceeds_tpm_limit`）。
5. **跨维度“最紧约束”汇总**：
   - 放行时，对所有启用的 RPM 维度分别计算 `(limit, remaining, reset_ms)`，取 **`remaining` 最小（相等时取 `limit` 最小）** 的维度作为 `x-ratelimit-*-requests`；对所有启用的 TPM 维度同理取最紧维度作为 `x-ratelimit-*-tokens`。
   - 拒绝时，若多个维度同时超限，优先级按 `Concurrency -> RPM -> TPM`（同类中取 `retry_after_ms` 最大者）返回具体错误码与 `Retry-After: ceil(retry_after_ms / 1000)`。

### 5.3 两段式 TPM 预扣与 0 额外 RTT 结算回补

解决“按最坏 `max_tokens` 预估扣减导致假性 429”的完整生命周期：

1. **Hold 元数据扩展（向后兼容解析）**：
   - 现有 `hmk` 元数据格式为 `atoms|kid|wk|gw|ts|mu|kc`（7 段）；
   - V13 扩展为 13 段（`parse_meta` 兼容旧 7/6/5 段格式，滚动升级零中断）：
     `atoms|kid|wk|gw|ts|mu|kc|mid|omc|kmc|tpm_b|tpm_est|tpm_mask`
     - `mid`：`primaryModelId`（仅当 `omc/kmc` 或模型级 TPM 启用时非空，节省内存）
     - `omc` / `kmc`：`'1'` 或 `'0'`（是否占用了 Org×Model / Key×Model 并发槽位）
     - `tpm_b`：准入时写入的分钟桶号 $b$
     - `tpm_est`：准入时实际计入 TPM 桶的 `estTokens`
     - `tpm_mask`：4 位整数掩码（`1=org_tpm`, `2=key_tpm`, `4=om_tpm`, `8=km_tpm`），精确标记哪些 TPM 桶被扣过。
2. **结算时差额校正（`SYNC_SETTLE` / `SYNC_SETTLE_BATCH`）**：
   - Gateway 结算项新增 `actualTokens?: bigint`（等于 `inputTokens + outputTokens + cacheReadTokens + cacheWrite5mTokens + cacheWrite1hTokens + reasoningTokens`）。
   - Lua 释放 Hold 时读取 `tpm_b, tpm_est, tpm_mask`，计算 `delta = actualTokens - tpm_est`：
     - 若 `tpm_mask > 0` 且 `delta != 0`：对掩码命中的每个 TPM 桶 key `${bucketKey}:${tpm_b}`，仅当该 key 仍存在（未过 125s 过期窗）时执行 `INCRBY delta`，若结果 `< 0` 则钳制为 `0`（避免并发跨桶出现负计数）。
     - **实测效果**：预估 `65,536` tokens、实际只用 `200` tokens 时，结算瞬间立即退回 `65,336` tokens 至原分钟桶；若实际超预估（如流式追加）则补扣正差额；全程**0 额外 Redis RTT**。
3. **失败 / 取消 / 孤儿清扫全额回补（`RELEASE_HOLD` / `SWEEP_EXPIRED`）**：
   - 未进入结算（如上游 503/超时、鉴权后失败、Gateway `SIGKILL` 后由 Worker `SWEEP_EXPIRED` 清理）时，等价于 `actualTokens = 0`：
     - 立即释放 `org_conc`、`key_conc`、`org_model_conc`（`omc == '1'`）、`key_model_conc`（`kmc == '1'`）；
     - 立即从 `tpm_mask` 命中的未过期桶全额退回 `-tpm_est`（下限钳制 `0`）。
4. **Tier-2 Escrow Lease 协同边界**：
   - [packages/billing/src/escrow-lease.ts](../../packages/billing/src/escrow-lease.ts) 的 `isEligible()` 扩展判断：仅当 `orgRpm == 0 && orgTpm == 0n && keyRpm == 0 && keyTpm == 0n && orgModelRpm == 0 && orgModelTpm == 0n && orgModelConc == 0 && keyModelRpm == 0 && keyModelTpm == 0n && keyModelConc == 0 && keyMaxConc == 0 && memberUserId == ""` 时走本地租约。
   - 一旦命中任一细粒度限流策略，自动走 Redis `RESERVE` / `RESERVE_BATCH` 精准合批路径，保证多 Gateway 节点下跨实例严格不超限。

### 5.4 标准 HTTP 限流响应头契约

Gateway 在以下响应中输出标准 Header：

- **所有 `429` 响应**：必带 `Retry-After`（正整数秒 `Math.max(1, Math.ceil(retryAfterMs / 1000))`）；若由 RPM/TPM 触发，同时输出对应 `x-ratelimit-*` 头。
- **所有 `200` 推理响应（非流式 & 流式首字节响应头）**：当该请求至少命中 1 个启用的 RPM 维度时输出 `x-ratelimit-limit-requests`、`x-ratelimit-remaining-requests`、`x-ratelimit-reset-requests`；当至少命中 1 个启用的 TPM 维度时输出 `x-ratelimit-limit-tokens`、`x-ratelimit-remaining-tokens`、`x-ratelimit-reset-tokens`。
- `x-ratelimit-reset-*` 采用 OpenAI 兼容可读时长格式（`< 1000ms` 为 `${ms}ms`，否则 `${(ms/1000).toFixed(1)}s` 省略 `.0`，如 `12s`、`1.5s`、`450ms`）。
- 细分 429 错误响应体结构（保持 OpenAI/Anthropic 协议外层兼容，并在 `error` 对象内清晰标注触发维度）：
  - `code`: `rate_limit_exceeded`（保持既有 SDK 兼容性）或 L0 专用的 `ip_auth_blocked` / `ip_rate_limit_exceeded`
  - `reason` / `details`: `{ limit_kind: "rpm" | "tpm" | "concurrency" | "ip_auth" | "ip_rpm", scope: "org" | "api_key" | "org_model" | "key_model" | "ip", limit, retry_after_ms }`

---

## 6. 数据库迁移、控制面 API 与监控告警设计

### 6.1 数据库迁移 `0006_v6_risk_control.sql`（`version: 2026122304`）

1. `ALTER TABLE public.organizations` 新增：
   - `allowed_ip_cidrs TEXT[] NOT NULL DEFAULT '{}'::text[]` + `CHECK (cardinality(allowed_ip_cidrs) <= 128)`
   - `enforce_ip_allowlist_on_console BOOLEAN NOT NULL DEFAULT false`
   - `rpm_limit INTEGER` + `CHECK (rpm_limit IS NULL OR rpm_limit >= 0)`
   - `tpm_limit BIGINT` + `CHECK (tpm_limit IS NULL OR tpm_limit >= 0)`
2. `ALTER TABLE public.api_keys` 新增：
   - `allowed_ip_cidrs TEXT[] NOT NULL DEFAULT '{}'::text[]` + `CHECK (cardinality(allowed_ip_cidrs) <= 128)`
3. `ALTER TABLE public.models` 新增：
   - `default_rpm_limit INTEGER` + `CHECK (default_rpm_limit IS NULL OR default_rpm_limit >= 1)`
   - `default_tpm_limit BIGINT` + `CHECK (default_tpm_limit IS NULL OR default_tpm_limit >= 1)`
   - `default_max_concurrency INTEGER` + `CHECK (default_max_concurrency IS NULL OR default_max_concurrency >= 1)`
4. `CREATE TABLE public.rate_limit_overrides`（见 4.3.2 节定义），建索引：
   - `rate_limit_overrides_scope_model_uidx UNIQUE (scope_type, scope_id, model_id)`
   - `rate_limit_overrides_org_idx ON (organization_id, scope_type)`
   - `rate_limit_overrides_model_idx ON (model_id)`
5. `ALTER TABLE public.usage_monitor_findings` 更新 `usage_monitor_findings_rule_code_check` 增加 `'IP_BLOCK_BURST'`。
6. 同步更新 Drizzle Schema（`packages/db/src/schema/identity.ts`, `catalog.ts`, `columns.ts`, `monitoring.ts`）与 `packages/db/src/migrations/manifest.json` SHA-256 校验和。

### 6.2 控制面 API 变更清单（严格同步 OpenAPI 与前后端覆盖率测试）

#### 扩展现有端点（零破坏性，向后兼容）

- `GET/PATCH /api/v1/auth/me`：新增只读 `request_ip`。
- `GET/PATCH /api/v1/orgs/:orgId`：新增 `allowed_ip_cidrs`、`enforce_ip_allowlist_on_console`、`rpm_limit`、`tpm_limit`（只读返回，含 `effective_rpm_limit` / `effective_tpm_limit`）、`request_ip`；`PATCH` 仅允许 `OWNER`/`ADMIN` 修改 `allowed_ip_cidrs` 与 `enforce_ip_allowlist_on_console`（带防自锁校验，不可自改组织 `rpm_limit`/`tpm_limit` 提权）。
- `GET/POST/PATCH /api/v1/orgs/:orgId/api-keys` 及 `/:keyId`：新增 `allowed_ip_cidrs` 字段（`MEMBER` 仅可维护自己名下 Key 且不可突破组织白名单）。
- `GET/PATCH /admin/v1/orgs` 及 `/:orgId`：新增 `allowed_ip_cidrs`、`enforce_ip_allowlist_on_console`、`rpm_limit`、`tpm_limit`。
- `GET/PATCH /admin/v1/api-keys` 及 `/:keyId`：新增 `allowed_ip_cidrs`。
- `GET/POST/PATCH /admin/v1/models` 及 `/:modelId`：新增 `default_rpm_limit`、`default_tpm_limit`、`default_max_concurrency`。
- `GET/PATCH /admin/v1/settings`：新增 `default_org_rpm`、`default_org_tpm`、`gateway_ip_auth_fail_limit`、`gateway_ip_auth_block_sec`、`gateway_ip_rpm_limit`、`usage_monitor_ip_block_burst_threshold`。

#### 新增细粒度风控管理端点

- `POST /admin/v1/orgs/:orgId/ip-allowlist/unlock`：超管紧急解锁（关闭 `enforce_ip_allowlist_on_console`，可选 `clear_cidrs: boolean`，强制写审计日志并立即发布失效通知）。
- `GET /admin/v1/rate-limit-overrides`（按 `organization_id` / `api_key_id` / `model_id` / `scope_type` 筛选）
- `PUT /admin/v1/rate-limit-overrides`（按 `(scope_type, scope_id, model_id)` 幂等 Upsert）
- `DELETE /admin/v1/rate-limit-overrides/:overrideId`
- `GET /api/v1/orgs/:orgId/rate-limit-overrides`（开发者查看本组织及本组织 Key 的模型级限流配额，含模型默认、组织生效值与 Key 覆盖值）
- `PUT /api/v1/orgs/:orgId/api-keys/:keyId/model-limits/:modelId`（组织 `OWNER`/`ADMIN` 为指定 Key 设置/更新模型级收窄限额）
- `DELETE /api/v1/orgs/:orgId/api-keys/:keyId/model-limits/:modelId`

所有写操作均写入 `admin_audit_logs` 并触发 `invalidator.invalidateConfig(...)`（修改 Key 白名单或 Key 限流时同步发布 `key:revoked` 或清缓存事件），保证多节点 Gateway `< 1s` 热生效。

### 6.3 异常监控与可观测性闭环

1. **新增 `usageMonitor` 规则 `IP_BLOCK_BURST`**（扩展 [packages/billing/src/usage-monitor.ts](../../packages/billing/src/usage-monitor.ts) 现有单遍查询，零额外扫表）：
   - 在 `req_logs` CTE 中同步聚合 `count(*) FILTER (WHERE l.http_status = 403 AND l.error_code = 'ip_not_allowed') AS ip_block_count`；
   - 阈值读取 `platform_settings.usage_monitor_ip_block_burst_threshold`（默认 `10`），单分钟 `ip_block_count >= threshold` 生成 `WARN`（`>= 2 * threshold` 生成 `CRITICAL`）的 `IP_BLOCK_BURST` 告警，并在 `metrics` 记录 `ip_block_count`、`total_count`、`threshold`。
2. **新增 Prometheus 指标（Gateway `/metrics`）**：
   - `stg_gateway_ip_allowlist_blocked_total{scope="org|api_key"}`
   - `stg_gateway_edge_ip_blocked_total{reason="auth_fail|ip_rpm"}`
   - `stg_gateway_rate_limit_rejected_total{scope="org|api_key|org_model|key_model",kind="rpm|tpm|concurrency"}`

### 6.4 双前端渐进式 UI 交互设计

- **管理后台（`apps/front-admin`）**：
  - `settings` 页新增「全局风控与默认限流」卡片（`default_org_rpm`、`default_org_tpm`、`gateway_ip_auth_fail_limit`、`gateway_ip_auth_block_sec`、`gateway_ip_rpm_limit`、`usage_monitor_ip_block_burst_threshold`）。
  - `models` 页编辑弹窗新增可选「单租户默认限额（RPM / TPM / 并发）」。
  - `orgs` 页组织详情抽屉新增「访问控制与限流」面板：组织 `rpm_limit / tpm_limit` 三态选择（跟随全局默认 / 显式不限 / 自定义数值）、组织 IP 白名单列表、Console 拦截开关与**红色「紧急解锁控制台白名单」按钮**，以及折叠式 **「按模型覆盖限流（+ 添加模型覆盖）」** 子表。
  - `api-keys` 页支持查看/编辑 `allowed_ip_cidrs` 与 Key 级模型覆盖。
  - `usage-monitor` 页新增 `IP_BLOCK_BURST` 筛选标签与中文语义展示。
- **开发者门户（`apps/front-client`）**：
  - `organization` 页新增「安全与 IP 白名单」卡片（仅 `OWNER`/`ADMIN` 可编辑）：顶部高亮显示**“当前来访 IP：`x.x.x.x`”+“一键加入白名单”**，开启“同时保护开发者控制台”开关前若当前 IP 未在列表内直接前端禁提并给红字提示；同时只读展示本组织生效的 `RPM / TPM / 并发` 与模型级配额表。
  - `keys` 页创建/编辑 Key 弹窗新增「IP 白名单（CIDR，多行输入）」以及默认折叠的 **「按模型细分限流（可选，+ 添加模型规则）」**（若填写数值超过组织上限，实时提示受组织上限封顶）。

---

## 7. 分阶段实施路线图（实现前审阅顺序）

1. **Phase 1 — 底座与迁移**：`packages/runtime/src/ip.ts` 硬化 + `0006_v6_risk_control.sql` + Drizzle Schema + `manifest.json` + `@gateway/contracts` Zod 契约。
2. **Phase 2 — Billing & Lua 多维引擎**：扩展 `QuotaGuard`（Redis + Memory）、`RESERVE` / `RESERVE_BATCH` / `SYNC_SETTLE` / `SYNC_SETTLE_BATCH` / `RELEASE_HOLD` / `SWEEP_EXPIRED`、精确 `retry_after_ms`、两段式 TPM 回补、`escrow-lease.ts` 边界、`usage-monitor.ts` `IP_BLOCK_BURST`。
3. **Phase 3 — Gateway 执行面**：`main.ts` 透传 `peerIp`、L0 `EdgeIpGuard`、鉴权加载 `allowed_ip_cidrs` 与组织三态限额、`Snapshot` 加载模型默认与 `rate_limit_overrides`、标准 `Retry-After` & `x-ratelimit-*` 响应头、Prometheus 指标与热失效。
4. **Phase 4 — Console API 控制面**：`main.ts` 透传 `peerIp`、替换 `getClientIp()`、`/api/v1/orgs/:orgId/*` 白名单守卫 + 防自锁校验 + 超管紧急解锁 + 全量 CRUD 端点 + `openapi.json` 重生成。
5. **Phase 5 — 双前端 UI 与全量验收**：`front-admin` + `front-client` 渐进式表单、编写覆盖 [08. 确定性验收基准集](./08-risk-control-deterministic-acceptance.md) 全部 `V13-1 ~ V13-12` 的单测与真实 PG/Redis 集成测试、全量 `bun run verify` 与双前端构建单测通过。
