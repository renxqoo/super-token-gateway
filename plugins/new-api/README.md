# NewAPI 适配器

适用于协议兼容的 NewAPI 和 OneAPI 渠道。每份文件独立登记。

| 文件                            | 上游请求                             | 适配行为                                                                          |
| ------------------------------- | ------------------------------------ | --------------------------------------------------------------------------------- |
| `new-api-anthropic.plugin.json` | Messages，`x-api-key`                | 为列出的 Claude 5 和 5.5 型号移除不支持的采样参数，支持 Chat 关闭思考和自适应推理 |
| `new-api-openai.plugin.json`    | Chat、Responses 等，Bearer           | 为 `gpt-6-sol` 移除 `temperature` 和 `top_p`，识别输入明细中的缓存写入            |
| `new-api-gemini.plugin.json`    | 原生生成和流式生成，`x-goog-api-key` | 按配置的 Gemini 3、4 型号应用思考等级和预算限制                                   |

HTTP 404 或 503 且 `error.code=model_not_found` 时只隔离对应模型路由。内联图片的单张预扣上限分别为 Messages 4787 Token、Chat 和 Responses 36000 Token、Gemini 3354 Token。外部图片 URL 仍按完整上限预扣。

通过 `PUT /internal/v1/plugins` 登记所需文件，使用 `POST /internal/v1/providers/preview` 检查请求，再通过 `POST /internal/v1/plugin-releases` 发布并绑定指定渠道。仅加入文件不会启用插件。
