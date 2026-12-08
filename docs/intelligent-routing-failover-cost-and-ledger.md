# 长上下文 Agent 复杂切流测试与账本成本核算报告

本文记录基于真实 PostgreSQL 双重记账账本（`billing_holds` / `billing_charges` / `ledger_entries`）与独立多实例 `apps/mock-providers` 上游替身运行的端到端复杂 Agent 切流验证，完整拆解**渠道切换时 KV Cache 失效对客户账单、供应商成本、平台毛利与账本分录的精确变化**。

- **端到端集成测试文件**：[`tests/integration/agent-long-context-failover-ledger.test.ts`](../tests/integration/agent-long-context-failover-ledger.test.ts)
- **可编程上游替身与 KV Cache 模拟器**：[`apps/mock-providers/src/providers/agent-failover.ts`](../apps/mock-providers/src/providers/agent-failover.ts)、[`apps/mock-providers/src/providers/conversation.ts`](../apps/mock-providers/src/providers/conversation.ts)、[`apps/mock-providers/src/app.ts`](../apps/mock-providers/src/app.ts)
- **完整架构设计文档**：[`docs/intelligent-routing-and-channel-health-design.md`](./intelligent-routing-and-channel-health-design.md)

## 1. 测试复现方式与仿真拓扑

### 1.1 运行命令

```bash
bun --env-file=.env.local test tests/integration/agent-long-context-failover-ledger.test.ts --timeout 30000
```

### 1.2 上游与账本拓扑

测试启动完全独立的 `mock-providers` HTTP 实例，每个实例维护独立的内存 KV Cache 前缀表（`kvCache: Map<string, number>`）及可控故障注入端点（`/__control/scenarios`、`/__control/probe`）：

```mermaid
flowchart LR
    Agent["6 轮流式 Agent 客户端<br/>32k -> 72k 长上下文 + 5 个工具"] --> GW["Super Token Gateway<br/>SmartRouter + Prefix Sticky + Margin Guard"]
    GW -->|"Priority 10 (主渠道)"| PA["mock-providers 实例 A<br/>primary-cache ($2.00 / $0.20 / $10.00)"]
    GW -->|"Priority 5 (标准备渠道)"| PB["mock-providers 实例 B<br/>backup-std ($2.60 / $0.26 / $13.00)"]
    GW -->|"Priority 5 (高价备渠道)"| PC["mock-providers 实例 C<br/>backup-expensive ($3.60 / $0.36 / $18.00)"]
    GW --> PG["PostgreSQL 真实账本<br/>billing_holds / billing_charges / ledger_entries / channel_health_*"]
```

### 1.3 定价模型（18 位小数精确 atoms，`1 USD = 10^18 atoms`）

所有渠道对客户统一展示相同销售价（保证客户端无感且价格稳定），不同上游渠道具备各自真实的采购成本价（缓存读取享受 **90% 折扣**）：

| 角色 / 渠道                              | 未命中输入 `input_tokens` | 缓存读取 `cached_input_tokens` | 输出 `output_tokens` | 单价（atoms / token）          |          正常毛利率 |
| ---------------------------------------- | ------------------------: | -----------------------------: | -------------------: | ------------------------------ | ------------------: |
| **客户计费价（统一）**                   |               \$3.00 / 1M |                    \$0.30 / 1M |         \$15.00 / 1M | `3e12` / `3e11` / `1.5e13`     |                   — |
| **主渠道 A（`primary-cache`）**          |               \$2.00 / 1M |                    \$0.20 / 1M |         \$10.00 / 1M | `2e12` / `2e11` / `1.0e13`     |         **+33.33%** |
| **标准备渠道 B（`backup-std`）**         |               \$2.60 / 1M |                    \$0.26 / 1M |         \$13.00 / 1M | `2.6e12` / `2.6e11` / `1.3e13` |         **+13.33%** |
| **高价兜底渠道 C（`backup-expensive`）** |               \$3.60 / 1M |                    \$0.36 / 1M |         \$18.00 / 1M | `3.6e12` / `3.6e11` / `1.8e13` | **-20.00%（亏损）** |

---

## 2. 场景一：6 轮复杂长上下文流式 Agent 全流程与逐轮账本明细

Agent 携带 32k 初始系统上下文与 5 个工具定义（`search_codebase` → `read_source_file` → `analyze_ledger_impact` → `run_verification_suite` → `generate_cost_report` → 最终总结），每轮工具返回增加 8k token（上下文从 **32k 线性增长到 72k**），每轮输出 500 token，路由配置：

- `adaptive_routing`: `mode: "active"`, `profile: "balanced"`, `fallback_margin_policy: { default_mode: "no_loss" }`
- 主渠道路由：`first_content_timeout_ms: 1200`, `retry_on_ambiguous: true`, `ambiguous_retry_max_input_tokens: 64000`, `cache_429_in_place_retry: { enabled: true, min_input_tokens: 16000, max_wait_ms: 2000 }`

### 2.1 逐轮执行路径与精确账本数据（均经 `billing_charges` 实测断言）

| 轮次         | 触发事件与路由行为                                                                                                                       | 最终承接渠道                 | 总输入 / 缓存命中 / 未命中 / 输出         |              客户实付 (`customer_atoms`) |         上游成本 (`supplier_cost_atoms`) |       平台毛利 |      毛利率 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------- | ---------------------------------------: | ---------------------------------------: | -------------: | ----------: |
| **Turn 1**   | 冷启动 Prefill，建立主渠道 KV Cache 与前缀粘性绑定，返回 `search_codebase`                                                               | Primary A                    | `32,000` / `0` / `32,000` / `500`         | **\$0.10350**<br/>(`103500000000000000`) |  **\$0.06900**<br/>(`69000000000000000`) |     +\$0.03450 |     +33.33% |
| **Turn 2**   | 粘性命中主渠道 KV Cache（80% 命中），返回 `read_source_file`                                                                             | Primary A                    | `40,000` / `32,000` / `8,000` / `500`     |  **\$0.04110**<br/>(`41100000000000000`) |  **\$0.02740**<br/>(`27400000000000000`) |     +\$0.01370 |     +33.33% |
| **Turn 3**   | Primary A 首次返回 `429 (Retry-After: 0.2s)`；命中高缓存原地等待重试策略，**不切备渠道**，200ms 后重试成功，返回 `analyze_ledger_impact` | Primary A                    | `48,000` / `40,000` / `8,000` / `500`     |  **\$0.04350**<br/>(`43500000000000000`) |  **\$0.02900**<br/>(`29000000000000000`) |     +\$0.01450 |     +33.33% |
| **Turn 4**   | Primary A 仅吐 `: ping` 空心跳假死，1.2s 首字超时在客户端零感知下切换至冷备渠道 B；Primary A 进入 `OPEN`，返回 `run_verification_suite`  | **Backup B（切流）**         | `56,000` / **`0`** / **`56,000`** / `500` | **\$0.17550**<br/>(`175500000000000000`) | **\$0.15210**<br/>(`152100000000000000`) |     +\$0.02340 | **+13.33%** |
| **Turn 5**   | Primary A 仍处于 `OPEN`；粘性已迁移至已预热的 Backup B，恢复 KV Cache 命中（87.5%），返回 `generate_cost_report`                         | Backup B                     | `64,000` / `56,000` / `8,000` / `500`     |  **\$0.04830**<br/>(`48300000000000000`) |  **\$0.04186**<br/>(`41860000000000000`) |     +\$0.00644 |     +13.33% |
| **Turn 6**   | 后台探活（`GET /v1/models`）成功，Primary A 恢复至 `SLOW_START`；会话内继续沿用 Backup B 粘性避免二次缓存抖动，返回最终总结              | Backup B                     | `72,000` / `64,000` / `8,000` / `500`     |  **\$0.05070**<br/>(`50700000000000000`) |  **\$0.04394**<br/>(`43940000000000000`) |     +\$0.00676 |     +13.33% |
| **6 轮合计** | 6 笔成功交付，1 次原地 429 重试，1 次无感跨渠道切流                                                                                      | Primary A ×3<br/>Backup B ×3 | `312,000` 总输入<br/>(`192,000` 缓存命中) | **\$0.46260**<br/>(`462600000000000000`) | **\$0.36330**<br/>(`363300000000000000`) | **+\$0.09930** | **+21.47%** |

### 2.2 关键成本变化定量拆解

#### A. Turn 3：短 429 原地等待重试 vs 盲目切冷备渠道

首内容总预算内有可用备渠道时，原地等待和下一次派发共享一份按剩余尝试数分配的时间。若等待已占满这份预算，则直接切换。共用同一主渠道的另一条路由不计作备渠道。

若 Turn 3（48k 上下文）遇到 `429 Retry-After: 0.2s` 时不做原地等待、直接切往冷备渠道 B：

| 对比维度   | 原地等待 200ms 重试 Primary A（实际） | 盲目切往冷备渠道 B（反事实） | 差值 / 收益                  |
| ---------- | ------------------------------------: | ---------------------------: | ---------------------------- |
| 客户账单   |                             \$0.04350 |                    \$0.15150 | **节省 \$0.10800（-71.3%）** |
| 上游成本   |                             \$0.02900 |                    \$0.13130 | **节省 \$0.10230（-77.9%）** |
| 平台毛利率 |                               +33.33% |                      +13.33% | 保住 +20 pct 毛利率          |

**结论**：对于长上下文且具备缓存折扣的渠道，付出 200ms–2s 的原地等待换取 83% 的 KV Cache 命中率，单次请求即可避免 **3.5 倍以上**的成本跳涨。

#### B. Turn 4：主渠道假死切冷备渠道的“缓存失效税（Cache-Miss Tax）”

Turn 4（56k 上下文）因主渠道空心跳假死被迫切往冷备渠道 B，全部 56,000 input token 失去缓存折扣并由成本更高的 Backup B 承接：

| 对比维度   | 若留在热 Primary A（基准） | 切往冷 Backup B（实际） | 变化拆解                                                                                                |
| ---------- | -------------------------: | ----------------------: | ------------------------------------------------------------------------------------------------------- |
| 客户账单   |                  \$0.04590 |               \$0.17550 | **+\$0.12960（+282%）**：全额来自 48k 缓存失效重算（`48k × (\$3.00 - \$0.30)/1M`）                      |
| 上游成本   |                  \$0.03060 |               \$0.15210 | **+\$0.12150（4.97x）**：其中缓存失效占 **+\$0.08640**，渠道单价差（\$2.60 vs \$2.00）占 **+\$0.03510** |
| 平台毛利率 |                    +33.33% |                 +13.33% | 压缩 20 pct，但因 Backup B 采购价仍低于客户价，本轮依然保持正毛利（+\$0.02340）                         |

**账本与对账状态（Turn 4 `billing_holds` 实测）**：

- `billing_holds.state = 'SETTLED'`，客户钱包仅按 Backup B 实际交付结果扣款一次（`\$0.17550`），无任何重复扣费。
- `billing_holds.supplier_holds` 完整保留两次尝试轨迹：
  - `supplier_holds[0]`（Primary A，HTTP 200 空心跳超时）：`state = 'UNKNOWN'`（标记为待供应商对账，防止隐蔽双计或漏账）
  - `supplier_holds[1]`（Backup B，成功交付）：`state = 'SETTLED'`（按真实 `usage` 扣除 Backup B 供应商账户余额）

#### C. Turn 5–6：切流后在备渠道重新预热 KV Cache 的成本收敛

- Turn 4 虽然付出一次冷启动成本（`\$0.15210`），但同时预热了 Backup B 的 KV Cache。
- Turn 5（64k 上下文）粘性继续留在 Backup B，缓存命中 56k，上游成本立即从 `\$0.15210` 回落至 `\$0.04186`（**-72.5%**）。
- Turn 6 主渠道虽已通过探活进入 `SLOW_START`，但活跃会话继续使用已预热的 Backup B 直到会话结束或缓存过期，避免刚切完立刻回切引发第二次 64k 缓存雪崩。

### 2.3 双重记账守恒审计（实测结果）

- `ledger_entries` 共生成 **12 笔独立凭证**（每轮 1 笔客户凭证 + 1 笔供应商凭证），每一笔凭证的 `SUM(atoms) = 0`（借贷绝对平衡）。
- 客户钱包 `spent_atoms = 462600000000000000`（精确等于 6 轮 `billing_charges.customer_atoms` 之和），`reserved_atoms = 0`。
- `GET /internal/v1/audit/conservation` 返回：`ok: true`、`unbalanced_journals: 0`、`wallet_mismatches: 0`、`open_holds: 0`、`unknown_holds: 0`。

---

## 3. 场景二：切往高价亏损备渠道（64k Context -> Backup C）的毛利保护与补贴账本

当主渠道故障且唯一备渠道是**采购价高于客户售价的高价通道 C**（输入 `\$3.60/1M > \$3.00/1M`，输出 `\$18.00/1M > \$15.00/1M`）时，一笔 64,000 input + 500 output 的冷切换账本如下：

- **客户实付**：`64,000 × \$3.00/1M + 500 × \$15.00/1M = \$0.19950`（`199500000000000000` atoms）
- **上游实扣**：`64,000 × \$3.60/1M + 500 × \$18.00/1M = \$0.23940`（`239400000000000000` atoms）
- **平台单笔净补贴（亏损）**：**`-\$0.03990`**（`39900000000000000` atoms，毛利率 **-20.00%**）

### 3.1 三档毛利策略实测对照

| 策略模式                             | 配置参数                                  | 请求结果                                      |  客户扣款 |  上游扣款 |     平台净损益 | 健康事件与指标                                                                   |
| ------------------------------------ | ----------------------------------------- | --------------------------------------------- | --------: | --------: | -------------: | -------------------------------------------------------------------------------- |
| **`no_loss`（默认）**                | `{ default_mode: "no_loss" }`             | `503 margin_guard_blocked`（未发往 Backup C） |       \$0 |       \$0 |            \$0 | `margin_guard_blocked +1`；0 hold 残留                                           |
| **`budgeted_subsidy` 第 1 单**       | 单次上限 `\$0.06` / 小时上限 `\$0.05`     | `200 OK`（切换至 Backup C）                   | \$0.19950 | \$0.23940 | **-\$0.03990** | 预估补贴占小时预算 >= 80%，触发 `SUBSIDY_BUDGET_WARN`，写入 `subsidy_loss_atoms` |
| **`budgeted_subsidy` 第 2 单**       | 同上（小时剩余不足）                      | `503 margin_guard_blocked`                    |       \$0 |       \$0 |            \$0 | 触发 `SUBSIDY_BUDGET_EXHAUSTED`（`critical`），`margin_guard_blocked +1`         |
| **`availability_first`（VIP 覆盖）** | `customer_group_overrides.enterprise_vip` | `200 OK`（切换至 Backup C）                   | \$0.19950 | \$0.23940 | **-\$0.03990** | 优先保障 VIP SLA，负毛利如实入账                                                 |

### 3.2 关键账本与风控细节

1. **预切流保守预估 vs 最终精确结算**：
   - 切流前 Gateway 按保守上界估算（`estimatedInputTokens`，例如 64,000 ASCII 字符对应约 `64,247` 预留 token）计算预期补贴额，并在 `switchSupplier` 成功后原子扣减小时补贴预算；
   - 请求完成后 `billing_charges` 按上游真实返回的 `usage` 精确入账（`\$0.19950` vs `\$0.23940`），确保预算控制“宁可保守不超支”，最终账本“按实一分不差”。
2. **禁止亏损备渠道粘性固化（重要风控规则）**：
   - 端到端测试暴露并验证了一条关键不变量：当某次请求是通过**亏损补贴切流**（`subsidyLossAtoms > 0`）或主渠道仅瞬时失败仍可用时，Gateway **不会**把 `stickyKey` 绑定到该备渠道。否则后续轮次会直接命中粘性跳过主渠道与 `fallback_margin_policy`，导致补贴耗尽后仍持续产生无上限亏损。

---

## 4. 场景三：首字输出后中途断流（Mid-Stream Interruption）的成本底线

当 Primary A 已经向客户端发送了实质性文本（例如 `partial-agent-delta`）后连接异常截断（`truncate: true`）：

- **绝不静默重切备渠道**：测试确认 `mockExpensiveBackup.stats.requests` 保持不变（`0` 次重试），避免重复支付 32k–100k+ 的二次 Prefill 费用和拼接乱序回复。
- **确定性错误与清晰结算**：向客户端发送 `stream_truncated` / `stream_interrupted` SSE 错误帧，记录渠道健康 `stream_interrupted` 失败计数，账本按实际交付策略收敛且 `open_holds = 0`。

---

## 5. 上下文长度 × 切流成本敏感度矩阵与配置建议

基于本文定价（客户 `\$3.00/\$0.30`，主渠道 `\$2.00/\$0.20`，备渠道 B `\$2.60/\$0.26`，高价渠道 C `\$3.60/\$0.36`，单轮 8k 新增输入 + 500 输出，缓存命中率按 `(N-8k)/N`）：

| 当前上下文长度 `N` | 热 Primary A 上游成本 | 切冷 Backup B 上游成本（放大倍数） | 切冷 Backup C 上游成本（单次平台亏损） | 推荐路由策略                                                                                       |
| ------------------ | --------------------: | ---------------------------------: | -------------------------------------: | -------------------------------------------------------------------------------------------------- |
| **16k tokens**     |             \$0.02260 |                 \$0.04810（2.13x） |                \$0.06660（-\$0.01110） | 允许直接切流或小额 `budgeted_subsidy`                                                              |
| **32k tokens**     |             \$0.02580 |                 \$0.08970（3.48x） |                \$0.12420（-\$0.02070） | 启用 `cache_429_in_place_retry`（>=16k）；优先同价备渠道                                           |
| **64k tokens**     |             \$0.03220 |                 \$0.17290（5.37x） |                \$0.23940（-\$0.03990） | 严格启用 `no_loss` 或有上限 `budgeted_subsidy`；控制 `ambiguous_retry_max_input_tokens`            |
| **128k tokens**    |             \$0.04500 |                 \$0.33930（7.54x） |                \$0.46980（-\$0.07830） | 禁止无上限 `UNKNOWN` 重试；仅对 VIP 客户组开启 `availability_first`                                |
| **200k tokens**    |             \$0.05940 |                 \$0.52650（8.86x） |                \$0.72900（-\$0.12150） | 强烈建议 `cache_429_in_place_retry` + 延长单渠道 `first_content_timeout_ms`（如 90s–120s）避免误切 |

### 生产推荐基线配置

1. **普通高性价比对话 / Agent 流量**：
   - `fallback_margin_policy.default_mode = "no_loss"`
   - `retry_policy.cache_429_in_place_retry = { enabled: true, min_input_tokens: 16000, max_wait_ms: 2000 }`
   - `retry_policy.ambiguous_retry_max_input_tokens = 32000`
2. **核心 SLA / 付费企业客户**：
   - 顶层 `default_mode = "budgeted_subsidy"`（配置明确的 `max_loss_per_request_atoms` 与 `max_loss_per_hour_atoms` + 80% / 100% 告警）
   - `customer_group_overrides.enterprise_vip = { mode: "availability_first" }`
3. **推理型 / 超长上下文渠道**：
   - 在渠道 `routing_policy.timeouts.first_content_timeout_ms` 上单独配置 60s–120s（避免慢首字误判超时并重复 Prefill），并结合自适应 SSE keep-alive 宽限期防止上游网关/反向代理断连。
