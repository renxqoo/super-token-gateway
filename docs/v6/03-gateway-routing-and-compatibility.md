# 03. 推理数据面、全协议兼容、异步任务与智能路由

- **所属总纲**：[Super Token Gateway v6 架构设计与验收总纲](../v6-architecture-and-plan.md)
- **核心定位**：`apps/gateway`（`:8080` / `api.<domain>`）是无状态、可水平扩展的纯数据面，负责全部 17 种推理操作、OpenRouter/Agent 生态查询端点、视频等异步长任务生命周期、多维智能路由与故障切换、多模态安全审查及低延迟高吞吐计费结算；**不承载任何后台管理或支付控制面路由**。

---

## 1. 公开 HTTP 端点全量清单（恢复 `main` 全部生态能力）

### 1.1 推理与 Token 计数端点（已覆盖并持续打磨）

- **对话与推理**：`POST /v1/chat/completions`、`POST /v1/responses`、`POST /v1/messages`、`POST /v1/completions`、`POST /v1beta/models/:model:generateContent`、`POST /v1beta/models/:model:streamGenerateContent`
- **多模态与媒体**：`POST /v1/images/generations`、`POST /v1/images/edits`（multipart）、`POST /v1/videos`、`POST /v1/audio/speech`（二进制流）、`POST /v1/audio/transcriptions`（multipart）、`POST /v1/audio/translations`（multipart）、`POST /v1/music/generations`
- **检索、批量与安全**：`POST /v1/embeddings`、`POST /v1/rerank`、`POST /v1/moderations`、`POST /v1/files`（multipart）、`POST /v1/batches`
- **Token 计数**：`POST /v1/messages/count_tokens`、`POST /v1/responses/input_tokens`、`POST /v1beta/models/:model:countTokens`

### 1.2 恢复 OpenRouter / Agent 生态查询端点（Phase 7 补齐）

主流 Agent（Cline、Roo Code、Cursor、Continue、OpenAI/OpenRouter SDK）高度依赖以下端点获取模型路由、Key 额度与单笔精确账单：

| 端点                                                      | 鉴权    | 核心返回契约与数据来源                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/models`                                          | API Key | 返回 Key `allowed_models` 过滤后的模型列表，携带 `context_window`, `max_output_tokens`, `capabilities`, `allowed_operations`, `pricing`（按组织结算币种经 `CompiledPricingPlan` 实时计算当前展示单价，含峰谷当前生效提示）                                                                                                                                    |
| `GET /v1/models/:id`                                      | API Key | 单模型详情（同上）                                                                                                                                                                                                                                                                                                                                            |
| `GET /v1/models/:id/endpoints`                            | API Key | **新增恢复**：返回该模型所有可用上游路由端点（脱敏渠道标签、支持的操作集、`context_window`、`max_output_tokens`、`zdr`、`data_collection`、`region`、当前 EWMA TTFT/TPS、当前有效客户价卡摘要），与 OpenRouter 端点元数据格式兼容                                                                                                                             |
| `GET /v1/key` 与 `GET /v1/auth/key`                       | API Key | **新增恢复**：返回当前 Key 标识、所属组织币种、限额窗口（`spend_limit_atoms` / 已消费 / 剩余额度）、`rpm_limit`、`tpm_limit`、`max_concurrency`、`allowed_models`、`expires_at`、成员子配额剩余（如有）                                                                                                                                                       |
| `GET /v1/credits`                                         | API Key | **新增恢复**：返回当前组织钱包结算币种、`total_credits_atoms`（累计充值/赠金）、`total_usage_atoms`（累计消费）、`available_atoms`（实时可用余额）、`frozen_debt`（与 OpenRouter `/credits` 字段语义对齐）                                                                                                                                                    |
| `GET /v1/generation?id=<id>` 与 `GET /v1/generations/:id` | API Key | **新增恢复**：按 `request_id` 或 `response_id` 查询当前组织单笔请求记录（强制 `organization_id` 租户隔离），返回 `model`, `operation`, `provider_name`, `tokens_prompt`, `tokens_completion`, `cached_tokens`, `reasoning_tokens`, `media_units`, `total_cost`（原币种与格式化字符串）, `currency`, `latency_ms`, `ttft_ms`, `pricing_snapshot`, `created_at` |

---

## 2. 异步长任务生命周期与防滥用自动退款（Phase 7 恢复）

针对视频生成（`/v1/videos`）及异步批处理等无法在单次 HTTP 请求内完成的任务，完整恢复 `main` 的 `async_tasks` 闭环并适配 v6 单库账本：

1. **创建受理（`POST /v1/videos`）**：
   - 经 `CompiledPricingPlan` 依据请求属性（`resolution`, `duration`/`video_seconds`, `has_audio`, `aspect_ratio`）完成预占与受理计费，在上游返回 `upstream_task_id` 后写入 `async_tasks`（绑定 `request_id`, `charge_id`, `organization_id`, `channel_id`, `channel_key_id`, `status = 'QUEUED'`），并向客户端返回平台公开任务 ID（不泄露上游凭据与内部路由）。
2. **查询与取消端点**：
   - `GET /v1/videos`：分页列出当前组织的异步任务（支持按 `status` / `model` 过滤）；
   - `GET /v1/videos/:taskId`：校验组织归属；若任务未终态则按最小刷新间隔实时向上游轮询最新状态并更新 `async_tasks`（含结果 URL / 资产信息）；
   - `POST /v1/videos/:taskId/cancel`：向上游发送取消请求，将 `user_cancelled = true`、`status = 'CANCELLED'`、`refund_eligibility = 'DENIED_USER_CANCELLED'`（明确防止用户生成到一半主动取消恶意白嫖算力）。
3. **Worker 后台轮询与失败自动退款状态机**：
   - `apps/worker` 定期扫描非终态 `async_tasks` 推进状态；当任务进入终态 `FAILED` 时，严格按 `failure_category` 判定退款资格：
     - **自动全额退款（`AUTO_REFUNDED`）**：`UPSTREAM_SYSTEM`、`TIMEOUT` 且 `upstream_billed = false` → 在单一事务内调用 `packages/billing` 统一 `CHARGE_REFUND`（幂等键 `async_refund:${task.id}`），将现金份额退回 `wallets.cash_atoms`、非现金份额退回无过期 `wallet_grants`，更新 `async_tasks.refund_tx_id`，确保 I1–I6 零偏差；
     - **拒绝自动退款**：`USER_CANCELLED`（`DENIED_USER_CANCELLED`）、`CONTENT_POLICY` / `INVALID_INPUT`（`DENIED_POLICY_OR_CLIENT`）、`UPSTREAM_BILLED`（`DENIED_UPSTREAM_BILLED`）；
     - **人工复核（`MANUAL_REVIEW`）**：`UNKNOWN` 类别，在管理后台 `/async-tasks` 列表高亮待办，由管理员核实后一键触发退款或驳回。

---

## 3. 智能路由、偏好合并、熔断干预与价差补贴

### 3.1 四层路由偏好合并优先级

网关按以下确定性优先级合并路由策略与候选过滤规则（高优先级覆盖低优先级）：

1. **请求级显式参数（最高）**：OpenRouter 扩展体字段 `provider`（`order`, `only`, `ignore`, `sort`, `allow_fallbacks`, `zdr`, `data_collection`）、回退模型列表 `models: [...]`、模型后缀 `:nitro`（吞吐优先）/`:floor`（成本优先）、以及 `X-Gateway-*` 请求头；
2. **账号级持久化偏好（`org_routing_preferences`，Phase 8 恢复）**：开发者在门户设置的 `default_provider_sort`、`allowed_providers`、`ignored_providers`、`fallback_models`、`zdr_only`（内存快照缓存，随 `stg:config:epoch` 秒级生效）；
3. **模型与路由级约束（`models.allowed_operations` & `model_routes.operations`）**：过滤不支持当前 `operation` 的路由，应用 `model_routes.request_policy`（如参数默认值与上限）；
4. **平台全局默认策略**：按路由 `priority` / `weight` 与实时 EWMA 指标排序。

### 3.2 四种排序策略与多 Key 号池独立冷却

- **`cost`**：按 `CompiledPricingPlan` 在当前时刻 `rated_at`（含当前峰谷倍率与汇率折算）计算的供应商真实单价（乘以渠道 `cost_multiplier_bps`）由低到高排序；
- **`latency`**：按各渠道近期 EWMA TTFT（首字延迟）由低到高排序；
- **`throughput`**：按各渠道近期 EWMA TPS（每秒输出 Token）由高到低排序；
- **`priority`**：按 `model_routes.priority` 与加权随机（结合 `channel_runtime_overrides` 生效权重）排序。
- **多 Key 号池独立冷却**：同渠道下某个 `channel_key` 返回 `429` / `401` / 余额耗尽时，仅将该 Key 置入指数退避冷却，**立即无损切换同渠道其他健康 Key**；仅当渠道内全部 Key 冷却时才触发渠道级故障转移至下一备选渠道。

### 3.3 管理员运行时覆盖与手动熔断控制（Phase 7 恢复）

- **手动解除熔断（`POST /admin/v1/channels/:id/circuit/reset`）**：立刻清除该渠道及名下 Key 在 PG 与 Redis 中的冷却/熔断状态、重置 `consecutive_failures = 0`、写入 `channel_health_events`（`CIRCUIT_RESET`）并递增 `stg:config:epoch`；
- **临时运行时覆盖（`PUT /admin/v1/channels/:id/runtime-override`）**：支持在不修改持久化基线配置的情况下，为渠道设置带过期时间（`expires_at`）的 `forced_status`（`NORMAL` \| `DRAINING` \| `DISABLED`）、`weight_override` 或 `priority_override`，适合大促切流或上游波动临时降权；过期后由 Worker 自动恢复原配置。

### 3.4 故障切换价差补贴（`fallback_subsidy_policy`，Phase 7 恢复）

- 当主路由（如低价直连渠道）在首字前失败，网关自动无损切换至更贵的备选渠道时：
  - 若路由配置了 `fallback_subsidy_policy`（含 `enabled`, `max_subsidy_per_request_atoms`, `max_subsidy_per_hour_atoms`），在未超出单笔及每小时补贴上限的前提下，**客户仍按原预期价计费**，备选渠道高出的差价计入 `usage_charges.subsidy_atoms` 与 `usage_daily_rollups.subsidy_atoms`，在平台毛利报表中清晰核算；
  - 若未开启补贴或超出补贴预算，则严格按实际履约渠道/模型重校验预占余量（避免欠扣或隐性亏损）。

### 3.5 预算钳制与零白嫖结算

- 低余额或临近 Key/成员配额上限时，利用 `packages/kernel/src/pricing/reserver.ts` 与 `output-budget.ts` 自动钳制发往上游的 `max_tokens`，尽量让请求在剩余预算内正常完成而非直接 `402`；
- 流式响应中每 `10s` 续期 Redis hold `+30s`；流结束或客户端提前断开时，结算逻辑挂载独立超时上下文（与客户端 `AbortSignal` 解耦），保证已交付 Token 100% 落账。

---

## 4. 非阻塞请求排障日志（`inference_request_logs`）

- 每笔公开推理请求结束后，将轻量结构化排障记录推入有界内存环形队列（上限 4,096 条，满载丢弃最旧并累加 Prometheus 指标 `stg_gateway_request_log_dropped_total`，绝不反向阻塞推理热路径）；
- 后台刷盘协程每 `500 ms` 或累积 `256` 条执行单条批量 `INSERT` 写入当月 `inference_request_logs` 分区，包含：
  - `request_id`, `charge_id`, `organization_id`, `api_key_id`, `operation`, `model_public_id`, `channel_id`, `http_status`, `duration_ms`, `ttft_ms`, `error_code`, `error_message`, `response_id`, `app_referer`（来自 `HTTP-Referer`）, `app_title`（来自 `X-Title`）, `tags`（合并 Key 标签与请求标签）
  - `attempts` 数组：每次上游尝试的 `channel_id`, `channel_key_hint`, `upstream_model`, `status`, `latency_ms`, `ttft_ms`, `retry_kind`, `error_code`（脱敏不存密钥与用户对话正文）。
- 支持 `INFERENCE_LOG_MODE = full | errors_only | off` 环境变量切换，兼顾商业排障全量可观测性与压测极致低 WAL。

---

## 5. 主流客户端 / Agent 零报错兼容矩阵与上游探针

### 5.1 扩展后的兼容测试矩阵（`tests/compatibility/`）

在已有 D1–D4（42+ 用例）基础上，Phase 7 补充 **D5 生态查询与异步任务兼容套件**：

- **D1. Claude Code（Anthropic Messages）**：`/v1/messages` 流/非流、`ephemeral_5m` & `1h` Cache 计费、Extended Thinking + `signature` 保真、Tool Use 流式 `input_json_delta`、`/v1/messages/count_tokens`、`anthropic-beta` 透传过滤；
- **D2. Codex（OpenAI Responses）**：`/v1/responses` 全套 SSE 生命周期事件、reasoning item、function_call 流式拼接、structured outputs、`/v1/responses/input_tokens`；
- **D3. Cursor / Cline / Roo / OpenAI Chat**：`/v1/chat/completions`、`stream_options.include_usage`、多 tool call index 对齐、`400/422` 错误原样保真、OpenRouter 扩展参数 + `HTTP-Referer` / `X-Title` 追踪；
- **D4. Gemini & 多模态 + 无损切换**：Gemini `generateContent`/`streamGenerateContent`/`countTokens`、图像生成与编辑、音频 TTS/STT、Embedding/Rerank、首字前 429/5xx 切 Key & 切渠道无损恢复；
- **D5. OpenRouter 生态查询 & 异步视频闭环**：`/v1/key`, `/v1/auth/key`, `/v1/credits`, `/v1/generation`, `/v1/generations/:id`, `/v1/models/:id/endpoints` 契约验真 + `/v1/videos` 创建/轮询/取消/失败自动退款全流程。

### 5.2 纯 TS Provider 预设与上游探针（`packages/providers`）

- 保持 **28 个内置纯 TS Provider 预设（含 `openai_compatible` 通用预设）**（覆盖全球前沿、中国前沿、推理云、AWS Bedrock SigV4、GCP Vertex OAuth、Azure OpenAI 等）；
- 在 `packages/providers` 内补齐两个纯 TS 工具模块（供 `console-api` 与 `worker` 共享，全程经过 `packages/runtime` SSRF 防护与解密密钥环）：
  1. **上游模型发现器（`discoverChannelModels`）**：调用上游 `GET /v1/models`（按预设适配路径与认证方案），自动归一化模型 ID、上下文窗口与能力标签，支撑后台“一键发现并批量上架”；
  2. **上游余额探针（`fetchProviderBalance`）**：内置主流支持余额 API 的上游适配器（如 DeepSeek `/user/balance`、OpenRouter `/api/v1/credits`、Moonshot、SiliconFlow、OneAPI/NewAPI 兼容格式等），返回原币种余额与查询时间并写入 `channels.upstream_balance_snapshot`；不支持余额查询的官方后付费渠道（如原生 AWS/Vertex）返回明确 `unsupported` 状态而非报错。
