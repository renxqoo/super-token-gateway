# Gateway LiteLLM 端到端验收

在仓库根目录运行。需要可新建测试库的本地 PostgreSQL 连接和 Python 3.10 或更新版本。沿用仓库的 `.env.local` / `DATABASE_URL` 配置。用例启动独立的 Gateway 和 Mock HTTP 监听，并在退出时清理监听与测试库。

```sh
python3 -m venv .local/litellm-venv
.local/litellm-venv/bin/python -m pip install -r apps/gateway/test/litellm/requirements.txt
LITELLM_PYTHON="$PWD/.local/litellm-venv/bin/python" bun run test:litellm
```

| 场景               | 验证内容                                                                                                                                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 基础调用           | 15 个内置 Provider 通过 Chat JSON 和 SSE 返回内容和用量。OpenAI、Claude、Gemini 验证 Responses 及目标协议推理参数，另验证原生 Messages 和 GenerateContent。                                            |
| Agent 工具链       | 21 个代表性型号部署通过 Chat 执行 JSON 和 SSE 两轮调用。客户端从真实 SDK 响应提取工具调用并运行本地天气函数，再按原调用 ID 回填。Mock 按厂商线协议验证参数和完整工具记录。                             |
| 原生及跨协议工具链 | OpenAI、Claude 和 Gemini 通过 Responses 执行两轮工具调用，另外执行原生 Claude Messages 和 Gemini GenerateContent 的两轮 JSON 和 SSE。                                                                  |
| 故障与结算         | 验证工具执行失败及错误回填、工具 ID 不匹配、认证失败、未知型号、非法参数、上游 400／429／503、畸形 JSON、超时、跨渠道故障切换和中途断流。逐笔检查结算、释放或保留待对账预扣，并验证账本守恒。          |
| 图片与并行工具     | 覆盖 Responses 工具结果带图片的原生转发、Claude Messages 转换和 MiniMax Chat 兼容转换，严格转换模式派发前返回 422。OpenAI Chat 和 Claude Messages 的并行工具结果按调用 ID 乱序回填，覆盖 JSON 和 SSE。 |
| 客户端断开与重放   | 首段正文前后关闭真实 HTTP 连接，核实上游连接取消、无跨渠道重发，以及预扣按配置估算结算或进入待对账。在流执行中重放原请求和同键的不同请求，验证返回 409 且无重复派发或预扣。                            |
| 入口防护           | 验证 Key 的模型、操作和 CIDR 限制，伪造转发 IP、畸形 JSON、非法 UTF-8、超大的定长和分块请求均在入口拒绝。使用有效请求对照并逐笔核对上游派发与账本。                                                    |
| 上游响应异常       | 验证 JSON 与 SSE 响应类型错配、上游非法 UTF-8、缺失用量和上游凭证被拒。核实公开的 502 错误码、异常流关闭和账本结果。客户端已接收可见正文后的截断流也验证无跨渠道重发。                                 |

所有上游使用独立的本地 Mock。覆盖范围以仓库内置 Provider 和测试文件列出的模型部署为准。这是 Gateway 的 SDK 兼容性套件，使用 `requirements.txt` 固定的 LiteLLM 版本。Python 用例直接通过 LiteLLM SDK 发起常规请求，在收到首段正文后调用 SDK 关闭流。非法请求字节、分块传输和正文前断开通过 HTTPX 验证，截断流另检查 Gateway 原始 SSE 的可见内容、错误帧和终止条件。

## Tokenizer 影子校验

使用同一 Python 环境运行 `python scripts/calibrate-stream-tokenizer.py --profile profile.json < samples.jsonl`。工具只输出计数及差异，不接入在线扣费。Profile 必填 `provider`、`upstream_model`、`model_revision`、`protocol`、`template_version`、`engine`、`engine_version`。选 `tiktoken` 时提供显式 `encoding`，选 `tokenizers` 时提供本地 `artifact` 和 `sha256`。样本逐行提供相同身份字段、`sample_id`、`scope`，并按可获证据提供 `rendered_input`、`output_sequences` 和供应商 `provider_usage`。

`rendered_input` 是该版本实际使用的模型模板文本。输出按候选或独立生成序列分组，每组先拼接增量再计数。`provider_usage` 使用同口径的输入总量和输出总量。完整流报告计数误差；取消流显示已观察估算和可用的供应商记录，省略误差，避免把未观测输出误认为 tokenizer 偏差。报告不包含样本正文。
