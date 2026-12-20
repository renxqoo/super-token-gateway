# KIE 适配器

这三份声明式插件供按需登记，现有的 `kie_anthropic` 配置保持独立。

| 文件                        | 渠道根地址示例               | 上游协议           |
| --------------------------- | ---------------------------- | ------------------ |
| `kie-claude.plugin.json`    | `https://api.kie.ai/claude`  | Anthropic Messages |
| `kie-responses.plugin.json` | `https://api.kie.ai/codex`   | OpenAI Responses   |
| `kie-openai.plugin.json`    | 对应模型的 OpenAI 兼容根地址 | OpenAI Chat        |

三者使用 Bearer 认证。上游在 HTTP 200 中通过 `code` 返回错误时，按认证失败、限流、可重试错误或客户端错误处理。内联图片预扣上限按每张计算，Messages 为 4787 Token，Responses 为 36000 Token，面向 Gemini 的 Chat 适配器为 3354 Token。外部 URL 仍按完整上限预扣。

Claude 适配器为列出的 Claude 5 和 5.5 型号移除不支持的采样参数，并支持 Chat 的 `thinking.type=disabled`。Responses 适配器为 `gpt-6-sol` 移除 `temperature` 和 `top_p`，按输入明细识别缓存写入。

通过 `PUT /internal/v1/plugins` 登记所需文件，使用 `POST /internal/v1/providers/preview` 检查请求，再通过 `POST /internal/v1/plugin-releases` 发布并绑定指定渠道。仅加入文件不会启用插件。
