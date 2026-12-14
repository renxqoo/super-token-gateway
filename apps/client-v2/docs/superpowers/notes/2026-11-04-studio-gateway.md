# 文字试用网关边界

文字试用通过登录用户的 Bearer 调用 `/pg/chat/completions`，URL 保留部署前缀；使用标准 OpenAI SSE，不发送内部服务凭据或强制 Idempotency-Key，不创建或揭示推理 Key。

完整流保存真实正文、reasoning、tool_calls、finish_reason 与供应商 request ID。usage 只记录实际返回的 token 计数；钱包扣费、预留和结算保持 unavailable，不以模型报价推算结算。已有应用请求大小限制继续生效。

本地已完成会话直接恢复其文本。新网关普通 chat 没有旧按 intent 的持久查询或历史能力；readRun/readHistory 返回 business/410 的客户端不可恢复状态，不请求旧 Core 或 /oa 路由，不重新发送生成。未完成本地会话保留 partialText 并终止为 unknown。

Key 元数据只读本人 `/oneaster/v1/keys` 与 `/oneaster/v1/keys/{id}`；筛选可用状态和模型限制在客户端执行。模型读取 `/oneaster/v1/model-catalog/detail?model=...`，复用 models 模块的 native 报价投影。未知模型 limits、版本或无法表达的售价省略；不影响已列出模型的实际可用状态。

验证使用真实 fetch 边界和合成标准协议响应，没有调用线上供应商或迁移旧数据。总集成仍需由主任务运行完整 lint/typecheck/build/test 和浏览器检查。

身份 issuer 使用认证模块产生的规范网关根 URL，包括 `/gateway-test` 前缀；浏览器请求、SSE、页面认证门禁、本地会话和 BFF 共用 `isGatewayIssuer`。本地旧 UUID issuer 只作为保存数据的格式兼容，当前认证 owner/issuer 仍必须逐字相等；会话 ID 和 run ID 继续独立验证为 UUID。
