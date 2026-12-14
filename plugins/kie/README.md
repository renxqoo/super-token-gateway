# KIE Provider 插件

通过网关内部 API 登记的声明式 Provider 插件，上游为 KIE（`https://api.kie.ai`）。

| 文件                        | 插件名          | 协议                                             | 典型渠道 `base_url`                                                                        |
| --------------------------- | --------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `kie-anthropic.plugin.json` | `kie_anthropic` | `anthropic_messages`（`/anthropic/v1/messages`） | `https://api.kie.ai`                                                                       |
| `kie-claude.plugin.json`    | `kie-claude`    | `anthropic_messages`（`/v1/messages`）           | `https://api.kie.ai/claude`                                                                |
| `kie-responses.plugin.json` | `kie-responses` | `openai_responses`（`/v1/responses`）            | `https://api.kie.ai/codex`、`https://api.kie.ai/grok`、`https://api.kie.ai/openai`         |
| `kie-openai.plugin.json`    | `kie-openai`    | `openai_chat`（`/v1/chat/completions`）          | `https://api.kie.ai/gemini-4-argon-openai`、`https://api.kie.ai/gemini-4-carbon-openai` 等 |

## 与标准协议的差异

- KIE 使用 `Authorization: Bearer` 鉴权，部分错误响应会以 HTTP `200` 包裹 `{"code": 401|402|403|429|5xx, "msg": "..."}`，由各插件内置 `error_rules` 统一分类为 `auth_error`、`rate_limit`、`retryable` 或 `client_error`。
- `kie-claude` 与 `kie-responses` 在插件内通过 `request_rules` 针对不支持非默认采样参数的模型（Claude 5 / 5.5、`gpt-6-sol`）自动剥离 `temperature`、`top_p`、`top_k`。
- `kie-claude` 通过 `model_profiles["*"].request_aliases` 支持 Chat 协议 `thinking: { type: "disabled" }` 映射到 `reasoning_effort: "none"`。
- `kie-responses` 声明 `usage_cache_partition`，使 OpenAI Responses 缓存写入按估算预扣而非退回全窗口 ceiling。
- 三份插件均在 `model_profiles["*"].input_image_tokens` 声明按协议生效的内联 Base64 图片单图 Token 上限（`kie-claude` `4,787`、`kie-responses` `36,000`、`kie-openai` 面向 KIE Gemini 通道 `3,354`），使内联图片请求按 `wire_with_images` 预扣而非退回满窗 ceiling；外部图片 URL 仍按网关规则保留 ceiling。

## 登记与绑定

```bash
curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/kie/kie-claude.plugin.json

curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/kie/kie-responses.plugin.json

curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/kie/kie-openai.plugin.json
```

登记后通过 `POST /internal/v1/plugin-releases` 发布并绑定到对应渠道，绑定前可用 `POST /internal/v1/providers/preview` 核对出站请求。
