# NewAPI Provider 插件

通过网关内部 API 登记的声明式 Provider 插件，适用于标准 NewAPI / OneAPI 兼容上游（如 Tianshu `https://ai.tianshuapi.com`、MI OneAster `https://mi.oneaster.ai`）。

| 文件                            | 插件名              | 协议                                                      | 上游端点                                                                   |
| ------------------------------- | ------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------- |
| `new-api-anthropic.plugin.json` | `new-api-anthropic` | `anthropic_messages`（`x-api-key`）                       | `/v1/messages`                                                             |
| `new-api-openai.plugin.json`    | `new-api-openai`    | `openai_chat`，`chat` 与 `responses` 原生透传（`Bearer`） | `/v1/chat/completions`、`/v1/responses` 等                                 |
| `new-api-gemini.plugin.json`    | `new-api-gemini`    | `gemini`（`x-goog-api-key`）                              | `/v1beta/models/{model}:generateContent`、`:streamGenerateContent?alt=sse` |

## 渠道与模型适配

- **Claude 5 / 5.5 采样与思考兼容**：`new-api-anthropic` 通过 `request_rules` 针对 `claude-haiku-5-5`、`claude-sonnet-5-5`、`claude-opus-5-5`、`claude-opus-5` 自动剥离 `temperature`、`top_p`、`top_k`，在 `model_profiles` 声明 adaptive reasoning effort 档位及 Chat 协议 `thinking: { type: "disabled" }` 别名。
- **GPT-6 Sol 采样与缓存写入计量**：`new-api-openai` 通过 `request_rules` 针对 `gpt-6-sol` 自动剥离 `temperature`、`top_p`，并通过 `usage_cache_partition` 声明 `prompt_tokens_details.cache_write_tokens` / `input_tokens_details.cache_write_tokens`，避免长上下文模型退回全窗口预扣。
- **Gemini 3 / 4 思考配置**：`new-api-gemini` 通过 `model_profiles` 声明 `gemini-3-*` / `gemini-4-*` 思考档位与 Gemini 4 `thinkingBudget` 约束。
- **模型级故障隔离**：三份 NewAPI 插件均在 `error_rules` 中将 HTTP `404`/`503` 且 `error.code == "model_not_found"` 分类为 `model_unavailable`（`health_scope: "route"`），只隔离失效路由而不熔断整条渠道。
- **内联图片预扣上界**：三份插件均在 `model_profiles["*"].input_image_tokens` 按协议声明单图 Token 上界（`new-api-openai` Chat/Responses `36,000`、`new-api-anthropic` Messages `4,787`、`new-api-gemini` Gemini `3,354`），使内联 Base64 图片走 `wire_with_images` 预扣而非满窗 ceiling；单渠道若有特殊需要可在渠道 `adapter_config.model_profile` 覆盖。

## 登记与绑定

```bash
curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/new-api/new-api-anthropic.plugin.json

curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/new-api/new-api-openai.plugin.json

curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/new-api/new-api-gemini.plugin.json
```

登记后通过 `POST /internal/v1/plugin-releases` 发布版本并绑定到对应 NewAPI 渠道（如 `tianshu-*`、`mi-oneaster-*`），绑定前可用 `POST /internal/v1/providers/preview` 核对出站请求。
