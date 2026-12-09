# 全面代码审查、重构与形式化核验记录

起点为 `main` 分支 `3331ad11a8c5411dbc8d18f5887b94ea719c1896`（紧接 [企业资金与路由审查](2026-12-09-enterprise-routing-review.md) 与用户详情及成员额度提交之后）。本轮采用两路独立只读审查（业务行为/隐含不变量、架构/重复实现/旧代码）加历史提交属性测试覆盖审计，先在真实本地环境（PostgreSQL 17.12、Redis）中通过代码探针逐项复现反例，再以 Z3 5.5.0 形式化证明关键不变量，最后完成修复、抽象统一、死代码清理与属性测试补齐。

## 核心数据流核查

- **推理内容审查（`packages/ai`）**：声明式/内置 Provider 可配置多段 `reasoning_field` 路径。一元响应（`review-response.ts`）与流式响应（`review-stream.ts`）经共享路径原语读取、脱敏/阻断并回写嵌套字段，同时保留同级元数据字段。
- **路由扩展排序（`apps/gateway`）**：候选经策略过滤后，在无显式 `order`/`sort` 分支上先施加 `stickyChannelId` 亲和加权（`topPriority + 1`），再统一应用 `preferredMaxLatency`/`preferredMinThroughput` 罚分档位偏移（`priority - penalty * span`），保证低罚分档位严格优先、同档位内粘性渠道严格优先。
- **企业多币种与成员额度（`packages/ledger` → `apps/console-api` → `apps/front-admin` / `apps/front-client`）**：Gateway 侧所有企业查询（余额、成员额度汇总、分配明细、回收）统一以 `billing_accounts.currency` 对应的当前钱包为唯一作用域并返回 `currency`。Console 侧统一经 `enterprise-gateway-client.ts` 与 `enterprise-member-lookup.ts` 校验契约与币种一致，不一致时严格 fail-closed（返回 `503 currency_mismatch` 或省略跨币种汇总字段并记录结构化错误日志）。
- **供应商超额复核与跨币种毛利（`packages/ledger`）**：`listCharges`、`getRequestBilling` 与 `getFinanceSummary` 统一采用 `reviewedSupplierCostDrizzle` / `reviewedSupplierCost`，确保复核确认成本在同币种与跨币种 FX 折算下完全一致。

## 环境探针复现的反例与修复

| 编号   | 复现的反例（修复前实证）                                                                                                                                                                                                                                               | 根因与修复                                                                                                                                                                                                                                            | 回归与性质测试                                                                                                                                             |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BUG-1  | 账户从 `USD` 切换为 `EUR` 并分别发放 `22 USD` 与 `15 EUR` 后，`getEnterpriseMemberQuotas` 返回 `EUR / 15`，但 `getEnterpriseAllocations` 混算两币种返回 `total=2, total_granted=37` 且无 `currency`；传入 `{ member_id, member_ids: [] }` 漏返 `total_granted_atoms`。 | `getEnterpriseAllocations` 改为关联当前币种钱包（非企业抛 `not_found`）、限定 `a.wallet_id = w.id`、返回 `currency` 并在空命中分支补齐 `total_granted_atoms: "0"`；`revokeEnterpriseAllocation` 校验 `wallet_id`；Console 侧统一 fail-closed 校币种。 | [admin-org-member-quotas.test.ts](../../tests/integration/admin-org-member-quotas.test.ts)                                                                 |
| BUG-2  | 多段 `reasoning_field: ["trace", "thought"]` 在原生 Chat 审查中被完全绕过：一元与流式均未脱敏 `alice@secret.test`。                                                                                                                                                    | 在 `conversation-text.ts` 新增嵌套路径读写/省略/构造辅助，统一替换 `review-response.ts` 与 `review-stream.ts` 中 `reasoningPath?.length === 1` 限制，保留同级字段。                                                                                   | [nested-reasoning-review-properties.test.ts](../../packages/ai/src/protocol/__test__/nested-reasoning-review-properties.test.ts)                           |
| BUG-3  | 跨币种（`CNY/USD`, FX 7:1）已复核供应商超额（原 `100`、确认 `130`），`listCharges` 与 `getRequestBilling` 返回 `700`，`getFinanceSummary` 返回 `910`。                                                                                                                 | 在 `supplier-overrun.ts` 抽取 `reviewedSupplierCostDrizzle`，`queries.ts` 的 `convertedSupplierCostExpression` 统一使用确认成本后再折算。                                                                                                             | [ledger-overrun-conversion-properties.test.ts](../../tests/integration/ledger-overrun-conversion-properties.test.ts)                                       |
| BUG-4  | `applyRoutingExtensions` 在同时传入 `stickyChannelId` 与 `preferredMaxLatency`/`preferredMinThroughput` 时因提前 return 丢弃粘性加权（即便罚分均为 0）。                                                                                                               | 先执行 `stickyChannelId` 提升（`topPriority + 1`），再基于提升后的跨度 `span` 执行罚分偏移。                                                                                                                                                          | [routing-capacity-percentiles-and-semantic-fallbacks.test.ts](../../apps/gateway/src/__test__/routing-capacity-percentiles-and-semantic-fallbacks.test.ts) |
| BUG-5  | 单笔企业分配跨 2 个永久 `POINTS` `CASH` 来源批次时，20 次试验中 13 次因随机子批次 UUID 排序先扣了后入账订单（关闭了上轮复审记录的遗留敞口）。                                                                                                                          | `readEnterpriseFunding` 关联父批次按 `(src.created_at ASC, src.id ASC, l.id ASC)` 生成 `sourceRank`，并在积分/法币两条排序路径作为最终稳定 tie-breaker。                                                                                              | [ledger-enterprise-properties.test.ts](../../tests/integration/ledger-enterprise-properties.test.ts)                                                       |
| BUG-6  | 真实 `EXPLAIN` 显示 `getEnterpriseMemberQuotas` 因缺少 `a.billing_account_id = b.id` 退化为全表 `Seq Scan`；Console `enterprise_membership_history` 无任何二级索引。                                                                                                   | 在 `getEnterpriseMemberQuotas` 补齐 `a.billing_account_id = b.id` 命中 `enterprise_allocations_member_idx`；新增 Console 迁移 `0028_enterprise_membership_history_indexes.sql`（版本 `2026120901`）建立 `(user_id)` 与 `(org_id)` 索引。              | [admin-user-detail.test.ts](../../tests/integration/admin-user-detail.test.ts)                                                                             |
| BUG-10 | 跨模型供应商切换（`switchSupplierAttempt`）归还已关闭企业分配预占时，未立即把子批次退回父池批次，导致资金滞留直至后台清扫。                                                                                                                                            | `supplier-switch.ts` 在恢复任意企业子批次预占后立即调用 `returnClosedEnterpriseAllocations(tx, [wallet.id])`。                                                                                                                                        | [ledger-enterprise-properties.test.ts](../../tests/integration/ledger-enterprise-properties.test.ts)                                                       |

## 架构统一与死代码清理

- **契约与 OpenAPI 统一**：`packages/contracts/src/gateway-console.ts` 定义 `enterpriseMemberQuotaResponseSchema` 并接入 `scripts/openapi.ts` 与 `apps/console-api/src/enterprise-gateway-client.ts`（新增 502 `gateway_invalid_response` 校验与统一 404→503 `gateway_incompatible_api` 映射）；补齐 `/enterprise/balance`、`/enterprise/allocations/operations/:operationId` 与 `/console/enterprise-overruns` 的查询参数规范并重新生成 [openapi.json](../openapi.json)。
- **Console 路由去重与审计补全**：
  - `enterprise-member-lookup.ts` 抽取共享 `listOrgMembersPage`（统一 `admin-orgs.ts` 与 `orgs.ts`）与 `queryEnrichedEnterpriseAllocations`（统一 `admin-enterprise-finance.ts` 与 `enterprise-allocations.ts`），取消无外部消费的 `EnterpriseMemberSummary` 导出。
  - `routes/shared.ts` 抽取 `enrichEnterpriseBalanceFields` 供 `admin-finance.ts` 与 `marketplace-billing.ts` 共用。
  - `routes/enterprise-allocations.ts` 合并单笔与批量发放至 `executeMemberGrant`，批量目标成员改为单次 SQL 预加载（消除 N+1），并为单笔发放、批量发放与回收补全 `console_audit_logs` 审计写入。
  - `GET /admin/v1/orgs/:orgId` 删除未被前端消费的 200 行 `members` 查询，并将 `billing_accounts` 统一为显式 snake_case 投影。
- **前端去重与状态/类型清理**：
  - `front-admin` 抽取共享 `hooks/use-pager.ts` 供组织成员、成员额度与账户详情页共用；为 `lib/status.ts` 补齐 `allocation` 域并复用 `StatusBadge`；移除过时的 `'TEAM'` 组织类型、`'MEMBER'` 角色、未导出内部类型与冗余 `normalizeAccounts`；修复 `UserDetailPage` 忽略非托管企业账户链接、大小写 `?orgId=` 未归一化及跨用户切换未重置子状态问题；修复 `WalletPage` 在非托管账户打开 `?tab=allocations` 渲染空面板及切换 `accountId` 保留旧搜索状态问题。
  - `front-client` 删除 `MemberAllocation` 中服务端不存在的冗余字段，清理 `lib/status.ts` 中 12 个仅属于管理端的未使用域、`EXHAUSTED` 与 `'TEAM'`，并统一角色选项来源。

## 历史缺陷属性测试补齐

除上述 7 个本轮修复的回归/属性测试外，针对历史提交台账核查出的缺口补充了以下独立属性测试：

- **路由分位数与容量切分**：`packages/kernel/src/__test__/routing.test.ts`（分位数单调性、余量裁剪、慢启动边界）；`packages/runtime/src/__test__/candidate-order-properties.test.ts`（`partitionByCapacityLoad` 划分不变量与 `pickWeighted` 正权重支撑集性质）。
- **退款赠分上限与密码队列**：`apps/console-api/src/__test__/point-billing-policy.test.ts`（`allocatedBonusRefundLimit` 精确整数界性质）；`apps/console-api/src/__test__/auth-utils.test.ts`（有界 FIFO 密码哈希排队与背压性质）；`apps/console-api/src/__test__/enterprise-gateway-client.test.ts`（404→503 映射与畸形额度响应 502 守卫）。
- **企业跨端一致性、邀请限流与多时区时间戳**：`tests/integration/ledger-enterprise-properties.test.ts`（`getEnterpriseBalance`/`getEnterpriseMemberQuotas`/`getEnterpriseAllocations` 随机操作序列一致性）；`tests/integration/enterprise-scale-regressions.test.ts`（`inviteHourlyLimit` 未发送即撤销不计入配额、精确 429 边界）；`tests/integration/ledger-timestamp-properties.test.ts`（多时区精确瞬时扩展至 `wallet_lots` 与 `funding_operations`）。
- **管理端金额、时间与费率版本**：`apps/front-admin/src/lib/__test__/money.test.ts`（`minorToMajorDecimal`/`parseMajorToMinor` 跨精度无损往返与 `formatCompactAtoms` 非零不塌缩）；`apps/front-admin/src/lib/__test__/datetime.test.ts`（`nowLocalInput` 不早于原时刻且保留毫秒往返）；`apps/front-admin/src/features/shared/__test__/rate-versions.test.ts`（随机排程/排列下每币种对至多一个 `ACTIVE` 且与 `@gateway/kernel` `findActiveFx` 完全一致）；以及 `user-detail.test.tsx`、`enterprise-scale-regressions.test.tsx`、`wallet-page.test.tsx` 的浏览器回归测试。

## Z3 形式化证明

使用 Z3 5.5.0 对 [2026-12-09-followup-invariants.smt2](2026-12-09-followup-invariants.smt2) 的 21 条断言全部求值：

- **5 项 `sat`（旧实现反例构造）**：`1a`（跨币种额度混算）、`2a`（粘性路由与阈值罚分冲突）、`3a`（复核超额毛利高估）、`4a`（永久同级子批次 FIFO 倒挂）、`5a`（未受保护的非托管 `?tab=allocations` 空态）。
- **16 项 `unsat`（修复后不变量与核心边界证明）**：覆盖当前币种单调与守恒（`1b`, `1c`）、粘性路由同罚分严格优先且低罚分严格支配（`2b`）、复核超额 FX 折算与三接口一致（`3b`, `3c`）、多来源子批次严格 FIFO（`4b`, `4c`, `4d`）、受保护 tab 状态机（`5b`）、成员额度在途预扣守恒（`6a`）、`nowLocalInput` 秒级向上取整界（`7a`, `7b`）、`allocatedBonusRefundLimit` 精确最紧整数上界（`8a`）、供应商切换立即回收已关闭子批次守恒（`9a`, `9b`）。

## 验证结果与运维备注

- **后端全套门禁 `bun run verify`**（隔离 PostgreSQL 17.12 + Redis）：
  - `check`：887 文件 0 错误；`lint`：891 文件 0 警告 0 错误；`fmt:check`：1,331 文件通过；`openapi:check`：通过。
  - 单元与架构测试：2,650 项通过、0 失败（187 文件）。
  - 真实 PostgreSQL/Redis 集成测试：1,734 项通过、0 失败（162 文件，58,520 次断言）。
  - 构建与产物烟测：12 项构建产物通过（`schema_version: 2026120811`, `console_schema_version: 2026120901`），12 项 Console 部署检查与账本守恒通过；SIGKILL 耐久演练恢复 16 项预扣（8 项释放、8 项结算）、重放与 `pg_dump`/还原验证全部通过。
- **前端工作区门禁**：
  - `front-admin`：`typecheck`、`eslint`、`format:check`、`vitest` Chromium 测试（58 文件 413 项全部通过）、生产构建均通过；新增导出已通过 `knip` 核对无冗余。
  - `front-client`：`typecheck`、`eslint`、`format:check`、`vitest` Chromium 测试（5 文件 79 项全部通过）、生产构建均通过。
- **独立只读复查**：全新上下文只读审查确认 0 处代码注释、0 阻塞/重大缺陷，并关闭了其指出的 4 项 minor/nit（取消 `orgKindOptions` 冗余导出、收紧 `marketplace-billing.ts` 与 `admin-finance.ts` 缺失 `currency` 时的 fail-closed 守卫、移除 3 处前端测试夹具中废弃的 `members: []`、修复参数化测试标题路径展示）。
- **运维与遗留结构备注**：
  1. 本轮新增 Console 迁移 `0028_enterprise_membership_history_indexes.sql`（版本 `2026120901`）。本机常驻库 `stg_console_local` 当前仍在 `2026120806`，上线或重启本地 Console 前需执行 `bun run console:migrate`（本轮未擅自改动共享本机库）。
  2. `enterprise_members.id` 当前为主键，隐含一个 `scope_id` 至多绑定一个 `billing_account_id`；现行产品约束每个企业至多创建一个托管计费账户，故不变量成立，若未来支持单企业多托管账户需将其调整为复合主键。
  3. `GET /admin/v1/billing-accounts` 在携带 `frozen` 或 `has_debt` 筛选时仍需拉取全量匹配账户再分批调用 `/internal/v1/wallets/query`（既有规模上限，留作后续专项优化）。
