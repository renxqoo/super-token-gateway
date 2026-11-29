# Gateway LiteLLM 端到端验收

在仓库根目录运行。需要可新建测试库的本地 PostgreSQL 连接和 Python 3.10 或更新版本。沿用仓库的 `.env.local` / `DATABASE_URL` 配置。用例启动独立的 Gateway 和 Mock HTTP 监听，并在退出时清理监听与测试库。

```sh
python3 -m venv .local/litellm-venv
.local/litellm-venv/bin/python -m pip install -r apps/gateway/test/litellm/requirements.txt
LITELLM_PYTHON="$PWD/.local/litellm-venv/bin/python" bun run test:litellm
```

| 场景               | 验证内容                                                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 基础调用           | 15 个内置 Provider 通过 Chat JSON 和 SSE 返回内容和用量。OpenAI、Claude、Gemini 验证 Responses 及目标协议推理参数，另验证原生 Messages 和 GenerateContent。                                   |
| Agent 工具链       | 21 个代表性型号部署通过 Chat 执行 JSON 和 SSE 两轮调用。客户端从真实 SDK 响应提取工具调用并运行本地天气函数，再按原调用 ID 回填。Mock 按厂商线协议验证参数和完整工具记录。                    |
| 原生及跨协议工具链 | OpenAI、Claude 和 Gemini 通过 Responses 执行两轮工具调用，另外执行原生 Claude Messages 和 Gemini GenerateContent 的两轮 JSON 和 SSE。                                                         |
| 故障与结算         | 验证工具执行失败及错误回填、工具 ID 不匹配、认证失败、未知型号、非法参数、上游 400／429／503、畸形 JSON、超时、跨渠道故障切换和中途断流。逐笔检查结算、释放或保留待对账预扣，并验证账本守恒。 |

所有上游使用独立的本地 Mock，覆盖矩阵以仓库内置 Provider 和测试文件列出的模型部署为准。常规流程与 HTTP 错误经 LiteLLM SDK 驱动，截断流另检查 Gateway 原始 SSE 上的可见内容、错误帧和终止条件。
