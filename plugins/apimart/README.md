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
- 上游在首帧前返回 HTTP 402 时，网关结合错误码与响应状态分类。按当前插件配置，`insufficient_quota` 会识别为供应商额度不足。允许切换且有可用备用渠道时可切换，客户只承担成功尝试的费用。请求显式设置 `provider.allow_fallbacks: false` 且收到上述错误时，网关返回 HTTP 502 和 `upstream_quota_depleted`，释放该次预扣。

## 登记与绑定

```bash
curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/apimart/apimart.plugin.json

curl -sS -X PUT $GW/internal/v1/plugins \
  -H "authorization: Bearer $SECURITY_TOKEN" -H 'content-type: application/json' \
  -d @plugins/apimart/apimart-gemini.plugin.json
```

登记后通过 `POST /internal/v1/plugin-releases` 发布版本。渠道 `base_url` 填 `https://api.apimart.ai`，`adapter_version_id` 填已发布版本的 `id`。绑定前用 `POST /internal/v1/providers/preview` 核对实际请求。

[本地回归](../../tests/integration/gateway-apimart-properties.test.ts)通过内部 API 登记这两份配置，使用本机上游替身核对 Chat、Responses、Gemini 的 JSON 和 SSE 请求、计量及 402 切换规则。

## 上线前须实测

APIMart chat 与 Gemini 文档示例的响应带 `{code, data}` 外层，Claude 文档声明 `/v1/*` 无外层。若实测带外层，网关无法提取 usage，需要改用 WASM 插件的 `adapt_response`。
