# OpenRouter / LiteLLM 全面对标优化与真实渠道上线验收记录

验收分支：`feat/openrouter-litellm-prod-ready`，验收时间：2026-12-03（UTC+8）。本地独立启动 PostgreSQL（`stg_local` 与 `stg_console_local`）、Redis、Gateway（`all-in-one`）、Console API、`front-admin` 与 `front-client`，通过真实 MiniMax 与 DeepSeek 渠道完成四协议 SDK、多模态媒体、`pi` coding agent 多步骤编程任务、企业与个人完整账务流程、渠道切换以及 `ego-browser`（ego-lite）全页面实时验收。所有密钥均通过环境变量注入，未写入任何仓库文件。

## 1. 渠道、定价与汇率配置

| 项目                     | 渠道 / 协议                                                        | 官方价目 / 配置                                                                                                               |
| ------------------------ | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `minimax-openai`         | `https://api.minimax.cn`（`minimax-openai@1.2.0`）                 | 文本、图片、TTS、STT、异步视频、音乐；ZDR 开启                                                                                |
| `minimax-anthropic`      | `https://api.minimax.cn/anthropic`（`minimax-anthropic@1.2.0`）    | Anthropic Messages 原生协议；ZDR 开启                                                                                         |
| `deepseek-openai`        | `https://api.deepseek.com`（内置 `deepseek` `builtin:1.3.0`）      | OpenAI 兼容 + `backfill_missing_reasoning_on_tool_turns: true`                                                                |
| `deepseek-anthropic`     | `https://api.deepseek.com/anthropic`（`deepseek-anthropic@1.0.0`） | Anthropic Messages + `backfill_missing_reasoning_on_tool_turns: true`                                                         |
| MiniMax 文本成本 / 售价  | `MiniMax-M3.1-Flash`                                               | 成本 ¥1 / ¥0.10 / ¥4 每百万 token；直销售价 2×，`agent-pro` 售价 ¥2.5 / ¥0.25 / ¥10                                           |
| DeepSeek 文本成本 / 高峰 | `deepseek-flash`                                                   | 非高峰 $0.15 / $0.003 / $0.60 每百万 token；供应商侧 `PRODUCT` 修正 ×2（`Asia/Shanghai` 周一至周五 09:00–12:00、14:00–18:00） |
| MiniMax 媒体成本 / 售价  | 图片 / TTS / STT / 视频 / 音乐                                     | 图片 ¥15/M 文本输入 + ¥25/M 图片输出；TTS ¥3.5/万字；STT ¥2.5/小时；视频 768P 4s ¥2/次；音乐 ¥1/次；客户售价 2×               |
| 汇率                     | `USD ↔ CNY`                                                        | `USD→CNY 67128/10000`，`CNY→USD 10000/67128`（1 USD = 6.7128 CNY）                                                            |

四条真实渠道均通过管理端实时探测接口 `POST /admin/v1/channels/:id/test`（`mode: "live"`）返回 HTTP 200。

## 2. 四协议 SDK、多模态媒体与 OpenRouter / LiteLLM 对标能力验收

| 验收项                             | SDK / 协议                                                                                         | 账户     | 结果                                                                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI Chat 非流式                 | `openai@7.69.0`                                                                                    | 企业 CNY | PASS：`MiniMax-M3.1-Flash` 返回 `HELLO_MINIMAX`（prompt 211 / cached 128 / completion 7）                                                                                              |
| OpenAI Chat 流式 + 工具调用        | `openai@7.69.0`                                                                                    | 个人 USD | PASS：`deepseek-flash` 流式输出 `get_weather({"city":"Tokyo"})`，命中 cache partition 计量                                                                                             |
| OpenAI Responses 非流式            | `openai@7.69.0`                                                                                    | 企业 CNY | PASS：`agent-pro` 返回 `391`，完整 `reasoning_tokens` 计量                                                                                                                             |
| OpenAI Responses 流式 + 工具调用   | `openai@7.69.0`                                                                                    | 个人 USD | PASS：`agent-pro` 59 个 SSE 事件，成功触发 `multiply` 工具并收到 `response.completed`                                                                                                  |
| Anthropic Messages 非流式          | `@anthropic-ai/sdk@1.16.0`                                                                         | 个人 USD | PASS：`MiniMax-M3.1-Flash` 正常返回并统计 `cache_read_input_tokens: 197`                                                                                                               |
| Anthropic Messages 流式 + 工具调用 | `@anthropic-ai/sdk@1.16.0`                                                                         | 企业 CNY | PASS：`deepseek-flash` 返回 `tool_use`（`lookup_price`）及 `thinking_tokens`                                                                                                           |
| Anthropic `countTokens`            | `@anthropic-ai/sdk@1.16.0`                                                                         | 个人 USD | PASS：`POST /v1/messages/count_tokens` 返回 `input_tokens: 11`                                                                                                                         |
| Google Gemini 非流式 + 工具调用    | `@google/genai@3.7.0`（默认 `/v1/models/*`）                                                       | 个人 USD | PASS：`agent-pro` 返回 `functionCalls: [get_stock(AAPL)]`                                                                                                                              |
| Google Gemini 流式 + `countTokens` | `@google/genai@3.7.0`                                                                              | 个人 USD | PASS：`deepseek-flash` 23 个流块返回 `OK_GEMINI`，`totalTokens: 13`                                                                                                                    |
| OpenRouter / LiteLLM 扩展          | `/v1/chat/completions`, `/v1/models/:m/endpoints`, `/v1/auth/key`, `/v1/credits`, `/v1/generation` | 个人 USD | PASS：`:floor` 后缀、内联 `usage.cost` 与 `x-gateway-cost-decimal` 一致（`0.000035007746394947 USD`）、响应缓存 `MISS → HIT`、`endpoints` 返回 4 条实时端点、`/v1/generation` 返回 200 |
| 图片生成                           | `openai.images.generate`（`MiniMax-H3-Image`）                                                     | 企业 CNY | PASS：生成真实图片 URL（输入 2,685 / 图片输出 16,428 token，扣费 ¥0.90195）                                                                                                            |
| 语音合成 TTS                       | `openai.audio.speech.create`（`Speech-2.8-HD`）                                                    | 个人 USD | PASS：返回 65,652 字节 `audio/mpeg`                                                                                                                                                    |
| 语音转写 STT                       | `openai.audio.transcriptions.create`（`asr-1.0`）                                                  | 个人 USD | PASS：转写上一步 MP3，输出原文一字不差（`你好，这是超级令牌网关语音合成测试。`）                                                                                                       |
| 异步视频生成                       | `POST /v1/videos` + `GET /v1/videos/:id`（`MiniMax-H3`, `16:9`, `768P`, `4s`）                     | 个人 USD | PASS：85.4 秒内由 `PROCESSING` 收敛为 `SUCCEEDED`                                                                                                                                      |
| 音乐生成                           | `POST /v1/music/generations`（`music-3.0`）                                                        | 企业 CNY | 上游账号返回 HTTP 410（网关正确透传 `upstream_client_error`，预扣全额释放无扣费）                                                                                                      |

## 3. `pi` Coding Agent 真实多步骤任务

使用 `@mariozechner/pi-coding-agent@0.73.1` 接入本地网关 `http://127.0.0.1:8080`，分别通过 OpenAI Completions 与 Anthropic Messages 完成两个真实的多文件读、改、测、增功能编码任务：

| 任务                                       | 账户 / 协议           | 轮次 / 工具调用     | `pi` 记录用量（input / cacheRead / output） | 验证结果                      |
| ------------------------------------------ | --------------------- | ------------------- | ------------------------------------------- | ----------------------------- |
| `pi-e1` 购物车修复与 `checkout` 扩展       | 企业开发者 CNY / Chat | 4 轮 / 5 次工具调用 | 3,677 / 10,240 / 1,383                      | `bun test` 6/6 通过（8.76s）  |
| `pi-p1` RFC 4180 CSV 解析与 `csvToObjects` | 个人 USD / Messages   | 8 轮 / 8 次工具调用 | 3,010 / 20,096 / 2,122                      | `bun test` 5/5 通过（15.19s） |

## 4. 渠道切换、权限边界与账务守恒对账

| 场景                                     | 触发方式                                                                                                                               | 实测结果                                                                                                                                         |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 鉴权失效自动故障转移与熔断重置           | 故意将 `minimax-openai` Key 改为非法值后请求 `agent-pro`，再恢复 Key 并调用 `POST /admin/v1/channels/:id/circuit/reset`                | 首次请求 `attempts=2` 自动切到 `deepseek-openai` 返回 200（MiniMax 预扣释放、无重复扣费）；重置熔断后立即以 `attempts=1` 恢复到 `minimax-openai` |
| 会话中途跨厂商切换（MiniMax → DeepSeek） | `agent-pro` 首轮经 `minimax-openai` 生成 `tool_calls`，移除 `reasoning_content` / `thinking` 后停用两条 MiniMax 渠道继续第二轮工具回传 | Chat（`deepseek-openai`）与 Messages（`deepseek-anthropic`）均返回 HTTP 200（`42`），彻底消除 12-02 验收中的跨厂商 HTTP 400 中断问题             |
| 同优先级权重分流 + 会话粘性              | `agent-lb` 两条同优先级渠道：固定 `x-session-id` 连发 4 次；随机 8 个会话各发 1 次                                                     | 固定会话 4/4 粘性命中 `minimax-openai`；8 个不同会话均衡分流至 `minimax-openai`（5）与 `deepseek-openai`（3）                                    |
| 账户级路由偏好实时同步                   | 调用 `PUT /api/v1/billing-accounts/:id/preferences` 设置 `ignored_providers: ["minimax-openai"]`，再清空                               | 返回 `gateway_synced: true`；生效后 `attempts=1` 直落 `deepseek-openai`，清空后恢复 `minimax-openai`                                             |
| 企业成员额度边界拦截                     | 给 `ent-fin` 分配 ¥1.00 额度并调用需预扣 ¥7.00 的 `Speech-2.8-HD`                                                                      | 返回 HTTP 402 `member_allocation_insufficient`，拦截生效且零扣费                                                                                 |

账务守恒与经营收益对账（`GET /internal/v1/audit/conservation` 返回 `ok: true`，0 项差异）：

| 币种 / 工作空间                  | 结算笔数 | 充值总额 | 客户净收入            | 上游成本（含跨币种汇率折算） | 平台毛利（毛利率）              | 余额核对                                                                                        |
| -------------------------------- | -------- | -------- | --------------------- | ---------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------- |
| **CNY**（企业 `Acme AI Corp`）   | 12       | ¥200.00  | ¥0.932955069200000000 | ¥0.462679909891200000        | ¥0.470275159308800000（50.41%） | 可分配 ¥99.00 + 成员可用 ¥100.0670449308 + 成员已用 ¥0.9329550692 = ¥200.00（精确至 18 位小数） |
| **USD**（个人 `Alice Personal`） | 53       | $20.00   | $0.608627249273030658 | $0.303256649427481838        | $0.305370599845548820（50.17%） | 余额 $19.391372750726969342 + 已用 $0.608627249273030658 = $20.00（精确至 18 位小数）           |

企业成员用量归因（`GET /api/v1/billing-accounts/:id/usage/by-member`）：

- `Carol Dev`（`DEVELOPER`）：`agent-pro` 9 笔 ¥0.02948875 + `deepseek-flash` 1 笔 ¥0.0012687192 + `MiniMax-M3.1-Flash` 1 笔 ¥0.0002476 = ¥0.0310050692，剩余额度 ¥49.9689949308。
- `Bob Owner`（`OWNER`）：`MiniMax-H3-Image` 1 笔 ¥0.90195（加浏览器 Playground 实测 1 笔 ¥0.00478824024），剩余额度精确对应。
- `Dave Finance`（`FINANCE`）：分配 ¥1.00，已消费 ¥0.00，剩余 ¥1.00。

## 5. `ego-browser`（ego-lite）实时浏览器 QA

- **管理端 `front-admin`（19 个核心页面）**：全部正常加载，0 个控制台异常、0 个意外失败请求；经营概览实时呈现 CNY/USD 分币种净收入、网关配置纪元与 4 条健康渠道；`/enterprise-openings` 与 `/plugin-releases` 均修复并正常渲染。
- **开发者门户 `front-client`（企业端 13 页 + 个人端 6 页）**：全部 0 控制台异常、0 意外失败请求；模型详情页实时展示 4 条上游端点与 SDK/Pi Agent 接入片段；Playground 流式对话真实返回模型内容与费用徽章；企业组织页成员额度分配与用量分析“按企业成员”页数据与账本完全一致；个人端异步任务页准确展示 `MiniMax-H3` 视频任务 `SUCCEEDED`。

## 6. 实测期间新发现并顺手修复的问题

1. **全新数据库迁移临时表重名**：`packages/ledger/src/migrations/0025_deepseek_reasoning_backfill.sql` 与 `0024` 同事务内均创建 `TEMP TABLE deepseek_preset` 导致全新库迁移报错 `42P07`；已改为独立表名 `deepseek_preset_v130` 并更新 `manifest.json`，全新库一次迁移至 `2026120303`。
2. **`@google/genai@3.x` 默认路径兼容**：官方 Gemini SDK v3 默认请求 `/v1/models/<model>:generateContent` 与 `:countTokens`（不再仅限 `/v1beta/models/*`）；已在 `apps/gateway/src/public-inference.ts` 同时挂载 `/v1/models/*` 与 `/v1beta/models/*` 并补充回归用例。
3. **实时渠道探测内部超时裁剪**：Console API 调用 Gateway `POST /internal/v1/channels/:id/probe` 时原先沿用 15 秒固定内部超时，导致用户指定 15–20 秒探测超时被提前截断为 504；已支持按次扩展请求超时并补充回归用例。
