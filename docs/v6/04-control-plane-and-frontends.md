# 04. 商业控制面 API、OAuth/支付安全、企业协作与双前端设计

- **所属总纲**：[Super Token Gateway v6 架构设计与验收总纲](../v6-architecture-and-plan.md)
- **边界原则**：`apps/console-api` 物理拆分监听两个端口——开发者面 `:8092`（仅挂载 `/api/v1/*`）与管理面 `:8093`（仅挂载 `/admin/v1/*`），共享单一 PG 17 数据库，彻底消除 `main` 的跨库 HTTP 代理与 Outbox 同步层；所有配置写入完成后原子递增 Redis `stg:config:epoch` 并广播 Pub/Sub，实现集群秒级热生效。

---

## 1. 安全基线：OAuth 2.0、子域名 Cookie 与 CSRF 防护

1. **GitHub / Google OAuth 2.0 登录**：
   - `GET /api/v1/auth/oauth/:provider/start`、`GET /api/v1/auth/oauth/:provider/callback`；
   - Redis 单次 `oauth_state:{state}`（TTL `300s`，回调通过 **`GETDEL`** 原子消费）+ PKCE S256 + HttpOnly Cookie Nonce；`return_to` 严格限定站内相对路径 `/^\/(?![\/\\])/`；已禁用账号 `100%` 拒绝；
   - **防预注册账号劫持**：OAuth 邮箱匹配未验证本地邮箱时，原子清空 `password_hash`、吊销全部旧 `sessions` 与旧 `api_keys`（写 `stg:key:revoked:{keyHash}`）、作废未接受邀请、移除非自身组织成员关系并置 `email_verified = true` 后再绑定 `oauth_accounts`。
2. **分域名 Cookie 会话与严格 CSRF**：
   - HTTPS 下使用 `__Host-stg_client_session`（`app.<domain>`）与 `__Host-stg_admin_session`（`admin.<domain>`），属性 `HttpOnly; SameSite=Lax`（本地 HTTP 开发须显式 `INSECURE_LOCAL_DEV=1`）；
   - 对全部非 `GET`/`HEAD`/`OPTIONS` 请求（包含 `application/json`，仅豁免 `/api/v1/webhooks/payments/*`）强制校验 `Origin` / `Sec-Fetch-Site` 严格同源；
   - **账号自助安全（Phase 8 恢复）**：支持已登录用户修改昵称/密码（校验旧密码、bcrypt/argon2id 重哈希并可选吊销其他会话），以及查看并逐条踢出当前名下所有活跃登录会话（含 IP、User-Agent、创建时间）。
3. **SSRF 统一防护**：渠道 URL、客户告警 Webhook URL、Moderation Webhook、上游测活与余额探针全部强制经过 `packages/runtime` 安全解析器，生产默认拦截内网/环回/云元数据地址。

---

## 2. 完整 API 契约清单（单库直连，覆盖 `main` 全部业务能力）

### 2.1 管理面 API（`:8093` · `/admin/v1/*`）

| 业务模块                                | 端点清单                                                                                                                                                                                                                                                                                                                                                                                                                      | 状态与说明                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **认证与初始化**                        | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `PATCH /auth/me`, `GET/DELETE /auth/sessions`, `GET /quickstart/status`, `POST /quickstart/bootstrap`                                                                                                                                                                                                                                                                | 补齐改密与会话管理；修复本地 Quickstart cURL 展示实际 Gateway 地址                              |
| **总览与分析**                          | `GET /dashboard/overview`, **`GET /overview/action-items`**（待处理异常通道/待复核异步任务/异常用量告警）, **`GET /analytics/timeseries`**（按模型/渠道/组织/币种多维拆解与现金流分析）                                                                                                                                                                                                                                       | Phase 7/8 补齐高级分析与待办                                                                    |
| **币种与汇率（Phase 6）**               | **`GET/POST /currencies`**, **`PATCH/DELETE /currencies/:code`**, **`GET/POST /fx-rates`**, **`POST /fx-rates/:id/cancel`**                                                                                                                                                                                                                                                                                                   | 完整动态多币种（含 `CNY`/`USD`/`POINTS`/自定义）与版本化汇率                                    |
| **标准定价、峰谷与覆盖（Phase 6）**     | **`GET/POST /pricing/versions`**, **`GET/POST/PATCH/DELETE /pricing/modifiers`**, **`GET/POST/PATCH/DELETE /pricing/overrides`**, **`POST /pricing/simulate`**, `POST /pricing/sync/preview`, `POST /pricing/sync/apply`                                                                                                                                                                                                      | 全面接通 `packages/kernel/src/pricing/`，支持全模态、矩阵、阶梯、峰谷 `time_windows` 与毛利试算 |
| **渠道号池、测活与健康（Phase 7）**     | `GET /providers/presets`, `GET/POST/PATCH/DELETE /channels`, `GET/POST/PATCH/DELETE /channels/:id/keys`, **`POST /channels/:id/test`**（一键测活与密钥验真）, **`POST /channels/:id/balance/refresh`**（上游余额探针）, **`GET /channels/health/summary`**, **`GET /channels/health/timeseries`**, **`GET /channels/health/events`**, **`POST /channels/:id/circuit/reset`**, **`PUT/DELETE /channels/:id/runtime-override`** | 保留 v6 多 Key 号池，全面恢复健康观测、手动熔断与上游余额                                       |
| **模型目录与批量上架（Phase 7）**       | `GET/POST/PATCH/DELETE /models`, `GET/POST/PATCH/DELETE /routes`, **`POST /channels/:id/discover-models`**, **`POST /models/onboarding/preview`**, **`POST /models/onboarding/apply`**                                                                                                                                                                                                                                        | 支持 `allowed_operations`、路由操作分流、价差补贴与上游批量发现一键上架                         |
| **全局日志、账单与异步任务（Phase 7）** | **`GET /request-logs`**, **`GET /request-logs/:requestId`**（含完整 `attempts` 故障转移诊断）, **`GET /charges`**, **`GET /charges/export.csv`**, `POST /charges/:chargeId/refund`, **`GET /async-tasks`**, **`POST /async-tasks/:taskId/resolve`**（人工复核退款/驳回）                                                                                                                                                      | 解决之前有退款接口但后台查不到 `chargeId` 与排障日志的问题                                      |
| **全局 API Key 与风控（Phase 7/8）**    | **`GET/PATCH/DELETE /api-keys`**（跨组织检索与紧急吊销泄露 Key）, **`GET /usage-monitor/findings`**, **`PATCH /usage-monitor/findings/:id`**, **`POST /usage-monitor/replay`**                                                                                                                                                                                                                                                | 补齐应急封禁与异常用量巡检闭环                                                                  |
| **商业化与运营**                        | `GET /orders`, `POST /orders/:id/refund`, `GET/POST/PATCH /plans`, `GET/POST /redeem-codes`, `GET /referrals`, `GET/PATCH /users`, `GET/PATCH /orgs`, `POST /orgs/:id/wallet/adjust`, `POST /orgs/:id/wallet/grant`, **`GET/POST/PATCH/DELETE /orgs/:id/allocations`**（查看/协助管理企业配额）, `GET/PATCH /settings`（含默认币种、基准报表币种、风控/预扣策略、SMTP）, `GET /audit-logs`, `POST /playground/completions`    | 保留 v6 全部商业化能力并补齐风控策略与多币种支持                                                |

### 2.2 开发者门户 API（`:8092` · `/api/v1/*`）

| 业务模块                          | 端点清单                                                                                                                                                                                                                                                                                                                                                                          | 状态与说明                                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **认证、OAuth 与安全**            | `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, **`PATCH /auth/me`**（改昵称与密码）, **`GET/DELETE /auth/sessions`**（会话查看与踢出）, `GET /auth/oauth/:provider/start\|callback`, **`GET /currencies`**（公开已启用结算币种列表供注册/建组织选择）                                                                                            | Phase 6/8 补齐改密、会话踢出与动态币种选择                                                       |
| **模型广场与估算**                | `GET /models`（完整多模态价格矩阵与当前峰谷状态）, **`GET /models/:publicId/endpoints`**（可用上游端点与延迟/吞吐/ZDR）                                                                                                                                                                                                                                                           | Phase 6/7 补齐多模态价格矩阵与端点透明展示                                                       |
| **组织、成员、配额与开票**        | `GET/POST/GET-one/PATCH /orgs`（支持零流水改币种）, `GET/PATCH/DELETE /orgs/:id/members`, `GET/POST /orgs/:id/invitations`, `POST /invitations/accept`, **`GET/POST/PATCH/DELETE /orgs/:id/allocations`** & **`POST /orgs/:id/allocations/batch`**（企业成员子预算配额）, **`GET/PUT /orgs/:id/billing-profile`**（开票抬头资料）, **`GET /orgs/:id/audit-logs`**（组织审计日志） | Phase 8 补齐企业团队协作核心刚需                                                                 |
| **路由偏好与自助告警**            | **`GET/PUT /orgs/:id/preferences`**（默认排序、屏蔽/仅用上游、默认回退模型、ZDR 开关）, **`GET/POST/PATCH/DELETE /orgs/:id/alerts`**, **`POST /orgs/:id/alerts/:ruleId/test`**, **`GET /orgs/:id/alerts/deliveries`**                                                                                                                                                             | Phase 8 全面恢复客户自助风控与路由偏好                                                           |
| **API Key、用量、日志与异步任务** | `GET/POST/PATCH/DELETE /orgs/:id/api-keys`（新增 `tags` 与 `member_user_id` 绑定）, `GET /orgs/:id/wallet`, `GET /orgs/:id/transactions`, `GET /orgs/:id/usage`, `GET /orgs/:id/usage/summary`, `GET /orgs/:id/usage/export.csv`, **`GET /orgs/:id/request-logs`**, **`GET /orgs/:id/request-logs/:requestId`**, **`GET /orgs/:id/async-tasks`**                                  | 补齐独立排障日志抽屉与异步任务查看                                                               |
| **商业支付、套餐与 Playground**   | `GET /plans`, `GET /orgs/:id/subscription`, `POST /orgs/:id/orders/topup`（支持多币种法币支付 + FX 冻结）, `POST /orgs/:id/orders/subscription`, `GET /orgs/:id/orders`, `GET /orgs/:id/invoices`, `GET /orgs/:id/invoices/export.csv`, `POST /orgs/:id/redeem`, `GET /orgs/:id/referrals`, `GET/POST /webhooks/payments/:provider`, `POST /orgs/:id/playground/proxy`            | 保留 v6 完整 Payment SPI（Stripe / 支付宝 / 微信支付 v3 / 易支付），升级多币种 FX 折算入账与返佣 |

---

## 3. Worker 后台任务总表（`apps/worker`）

单主选主（直连 PG `pg_try_advisory_lock`），所有任务均带独立超时、结构化日志与 Prometheus 指标：

| 任务模块                                  | 执行频率   | 核心职责                                                                                                                                                                                                 |
| ----------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orphan-holds-job`                        | 每 `30s`   | 扫描 Redis `stg:holds:exp` 中过期或失活网关节点的 hold，幂等 `HDEL` 归还组织/Key/成员 `reserved_atoms` 并对账同步余额                                                                                    |
| `rollups-job`                             | 每 `1–5s`  | 经 `BRIN (commit_xid)` 仅消费 `commit_xid < pg_snapshot_xmin(...)` 安全增量刷新 `usage_daily_rollups`                                                                                                    |
| `billing-maintenance-job`                 | 每 `60s`   | 过期 `wallet_grants`（`GRANT_EXPIRE`）、重置/过期 `subscriptions`、到期 `enterprise_member_allocations` 同步缓存、维护 `usage_charges` 与 `inference_request_logs` 未来 3 个月分区跑道并裁剪过期日志分区 |
| `channel-health-job`                      | 每 `30s`   | 自动探活冷却结束的 `channel_keys`、恢复到期 `channel_runtime_overrides`、检查渠道多币种软预算告警与自动停用、按周期刷新 `channels.upstream_balance_snapshot` 并清理 30 天前 `channel_health_events`      |
| `async-tasks-job`（**Phase 7 新增**）     | 每 `10s`   | 轮询非终态 `async_tasks`（视频等），推进完成/失败状态并按失败分类执行幂等 `CHARGE_REFUND` 自动退款                                                                                                       |
| `alerts-and-mail-job`（**Phase 8 新增**） | 每 `30s`   | 评估 `alert_rules`（低余额/日消费/错误率），生成 `alert_deliveries` 与 `mail_jobs` 并带指数退避投递 Webhook（SSRF 防护）或 SMTP 邮件                                                                     |
| `usage-monitor-job`（**Phase 8 新增**）   | 每 `60s`   | 滑动窗口检测组织/Key 费用突增、高频报错、高拒绝率异常并写入 `usage_monitor_findings`                                                                                                                     |
| `pricing-sync-job`                        | 按配置周期 | 可选拉取 OpenRouter / LiteLLM 价格目录生成待审差异                                                                                                                                                       |

---

## 4. 双前端信息架构与核心 UX 规范

严格维持 `apps/front-admin` 与 `apps/front-client` 各自 6 层单向依赖（`api -> lib -> hooks -> components -> components/ui -> features -> routes`）与单文件 `<= 800` 行合理领域拆分规范。

### 4.1 管理后台（`apps/front-admin`）完整菜单与核心页面

| 分组           | 路由与页面                                                                                                                                                                | 关键交互与体验要求                                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **概览**       | `/` 总览仪表盘                                                                                                                                                            | 分币种营收卡片 + 统一基准币种折算总览（毛利/补贴/成本）、多维时序图（按模型/渠道/组织）、**待办告警条**（异常通道、待复核异步任务、异常用量发现）    |
| **供给与模型** | `/channels` 渠道与号池、`/channel-health` 渠道健康看板、`/models` 模型与路由（含“一键发现批量上架”抽屉）                                                                  | 渠道行内置**一键测试按钮**、上游余额显示、软预算进度条；健康看板展示实时状态板、延迟/错误率趋势、故障事件流、**手动解除熔断**与**临时降权/摘流**弹窗 |
| **定价与币种** | `/pricing` 定价中心（4 个 Tab：**标准价目表** / **峰谷与调价规则** / **客户覆盖与试算器** / **社区价格同步**）、`/currencies` 币种与汇率                                  | **重点优化可视化表单**（见下节 4.2），彻底解决原弹窗简陋 3 框与纯 JSON 难用问题                                                                      |
| **观测与风控** | `/request-logs` 全局请求日志与账单（含单笔排障抽屉与一键退款）、`/async-tasks` 异步任务、`/api-keys` 全局 Key 管理、`/usage-monitor` 异常用量监控、`/audit-logs` 审计日志 | 请求日志支持按组织/模型/渠道/状态码/错误码/`request_id` 筛选，点击展开每次路由 attempt 详情与定价快照，并可直接触发单笔 `CHARGE_REFUND`              |
| **商业与租户** | `/orders` 订单与退款、`/plans` 订阅套餐、`/growth` 兑换码与返佣、`/orgs` 组织管理（含币种、调账、赠金、成员配额查看）、`/users` 用户管理                                  | 组织列表按各自结算币种原生符号（`¥`/`$`/`pts`）准确格式化                                                                                            |
| **工具与系统** | `/playground` 调试台、`/settings` 平台设置（含默认币种、基准报表币种、授信/预扣策略、SMTP）、`/account` 账号安全（改密/会话）                                             | Quickstart 向导支持首启直接选 `CNY` / `USD` / `POINTS` 且展示准确 Gateway 调用地址                                                                   |

### 4.2 后台可视化多模态 & 峰谷定价 UX 规范（核心痛点解决）

针对用户指出的原弹窗缺陷，重新设计 `/pricing` 表单交互：

1. **新建/编辑价卡弹窗（三模式自适应：简单模式 / 成本加成 / 公式模式，高级能力按需展开）**：
   - 顶部作用域栏：**目标模型**、**适用操作**（全部 `*` / 文本对话 / 图片生成 / 视频生成 / 语音 / 向量）、**侧别**（供应商成本 / 客户售价）与**币种下拉框**（从 `currencies` 动态加载 `CNY ¥` / `USD $` / `POINTS pts` / 自定义），并在顶部展示当前模型已生效的**双侧参考价摘要**（客户售价与上游成本并列对照）；
   - **简单模式**（按模态自适应，支持一键“转为公式”）：
     - 文本：默认展示输入、输出、缓存命中（均标注当前币种 `/ 1M tokens`）及按需扩展计费项，折叠区展开 5m/1h 缓存写入、思考 Token 独立价、长上下文阶梯价（可增删行，如 `> 128,000` / `> 200,000`）与单笔保底/封顶；
     - 图片：支持“按张计费”或“按图像 Token 计费”，提供可视化**尺寸/画质/背景矩阵表格**（逐行添加如 `1024x1024` + `high` → `¥0.20 / 张`）；
     - 视频/音频：支持按秒/毫秒/字符计费，提供**分辨率/音频/画幅矩阵表格**（如 `1080p` + `带音频` → `¥1.50 / 秒`）与起算/步长量化输入框（如最少 `5` 秒、步长 `1` 秒）；
     - 录入客户售价且同模型存在生效上游成本价卡时，提交栏上方实时展示**实时参考毛利预览**（低于上游成本时立即以醒目警示提示，提交后仍由服务端 `422 negative_margin_detected` 二次确认护栏兜底）；
   - **成本加成模式**（仅客户侧）：基于 `supplier_cost` 基准成本配置加价倍率、单次固定附加费、单笔最低保底与异步按实校准，内置**护栏沙箱试算**校验正毛利与预扣覆盖；
   - **公式模式**：支持精确有理数 DSL 表达式、自定义请求/响应提取器、显式预扣表达式、常用公式模板与 AI 写公式提示词助手，提供保存前**多探测样本护栏试算沙箱**。
2. **峰谷与调价规则表单**：
   - 提供快捷预设按钮：**“DeepSeek 闲时五折（北京时间 00:30–08:30）”**、**“夜间八折（22:00–06:00）”**、**“Batch 批量五折”**；
   - 可视化选择器配置：时区下拉、星期多选、起止时间（自动处理跨午夜拆分）、作用范围（模型/渠道/组织/客户组/侧别）、调价方式（折扣倍率如 `0.5` 或切换指定低谷价卡）。
3. **内置实时试算器**：同一页面直接选模型 + 模拟时间（如切换高峰 `14:00` 与低谷 `02:00`）+ 模拟 Token/图片尺寸/视频时长，一键验证最终客户扣费、上游成本、命中规则与毛利，**所见即所得**。

### 4.3 开发者门户（`apps/front-client`）完整菜单与补齐页面

- `/` 概览（按组织结算币种符号展示余额、消费趋势与待补平欠费提示）
- `/models` 模型市场 & `/models/:id` 模型详情（**恢复多模态价格矩阵 `model-price-matrix`、实时峰谷提示、在线费用估算器 `model-cost-estimate` 与可用上游端点列表**）
- `/playground` 多模态 Playground（文本/图像/视频/音频/向量/重排，按模型能力自适应）
- `/keys` API Key 管理（新增标签 `tags` 与绑定成员子配额下拉）
- `/usage` 用量统计 + **`/logs` 独立请求日志与排障抽屉**（含异步任务状态页）
- `/billing` 账单中心（多币种充值 + 实时汇率折算预览、套餐、流水、发票、兑换码、推广返佣）
- **`/preferences` 路由偏好设置**（默认排序、允许/屏蔽上游、默认回退模型、ZDR 开关）
- **`/alerts` 告警中心**（低余额 / 日消费 / 错误率规则配置、一键发送测试 Webhook、投递历史）
- `/organization` 组织管理（成员、邀请、**成员子预算配额与批量分配**、**开票抬头资料**、**组织审计日志**；零流水组织支持切换结算币种）
- `/account` 个人账号安全（**修改资料与密码**、**活跃登录会话查看与踢出**、OAuth 绑定状态）
- `/docs` 接入文档（含 Claude Code / Cursor / Codex / `/v1/key` / `/v1/credits` / 视频异步接口接入示例）。
