# APIMart Provider 插件

通过网关内部 API 登记的声明式 Provider 插件，上游为 [APIMart](https://docs.apimart.ai/en)。

| 文件                         | 插件名           | 协议                                      | 上游端点                                                                   |
| ---------------------------- | ---------------- | ----------------------------------------- | -------------------------------------------------------------------------- |
| `apimart.plugin.json`        | `apimart`        | `openai_chat`，chat 与 responses 原生透传 | `/v1/chat/completions`、`/v1/responses`                                    |
| `apimart-gemini.plugin.json` | `apimart-gemini` | `gemini`                                  | `/v1beta/models/{model}:generateContent`、`:streamGenerateContent?alt=sse` |

Claude 模型使用内置 `anthropic` 预设，渠道 `kind` 设为 `anthropic` 且不传 `provider_plugin_id`。

## 与标准协议的差异

- APIMart chat 接口的 `stream` 默认为 `true`。客户端与上游同协议时网关原样透传请求体，因此 `apimart` 用 `set_default` 补 `stream: false`，避免非流式请求收到 SSE 后返回 `502 invalid_upstream`。
- APIMart Gemini 原生接口文档使用 `Authorization: Bearer`，内置 `gemini` 预设使用 `x-goog-api-key`，因此单独登记 `apimart-gemini`，不覆盖内置 `gemini`。
- 余额不足返回 HTTP 402。网关对非 2xx 只按状态码判定重试，402 不触发渠道切换。

## 登记与绑定

```bash
curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/apimart/apimart.plugin.json

curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/apimart/apimart-gemini.plugin.json
```

渠道 `base_url` 填 `https://api.apimart.ai`，`provider_plugin_id` 填登记返回的 `id`。登记后先用 `POST /internal/v1/providers/preview` 核对实际请求。

## 上线前须实测

APIMart chat 与 Gemini 文档示例的响应带 `{code, data}` 外层，Claude 文档声明 `/v1/*` 无外层。若实测带外层，网关无法提取 usage，需要改用 WASM 插件的 `adapt_response`。
