# 模型文档草稿预览 v2

CMS 与客户端使用同一 `CMS_PREVIEW_SECRET`，至少 32 字符。令牌是规范 base64url 编码的 JSON payload 与 HMAC-SHA256 签名，claims 精确为 `{v:2,scope:'model-documentation',slug,locale,exp}`。仅接受有效签名、精确 scope、合法 slug/locale 和最多 600 秒剩余有效期；旧 v1、额外 claim、非规范 base64url 或过期令牌均拒绝。

入口为 `GET /api/model-preview?slug=...&locale=...&token=...`。只允许这三个查询键且各一次，查询路径必须与签名 claims 相同。服务端调用 `models/server` 的 `readModelDocumentationPreview` 验证对应草稿，成功后设置 `oneaster.model-preview` 短期 HttpOnly、SameSite=Lax cookie，并以 303 跳转 `/{locale}/models/{slug}`，不在目标 URL 保留令牌。HTTPS app origin 设置 Secure。

`GET /api/model-preview/exit` 验证 cookie 后返回对应公开模型路径；无有效 cookie 时返回 `/models`，并清除 cookie。所有成功与失败响应都设置 private no-store、noindex/nofollow 和 no-referrer。错误只返回固定 `invalid_preview`、`not_found` 或 `preview_unavailable`，不反射令牌。旧 `/api/cms-preview` 及旧 cookie 不保留兼容入口。

公开资料的 `readModelContentConfig` 只解析可选安全 CMS/app origins；没有 app origin 不阻塞公开读取。预览的 `readModelPreviewConfig` 单独要求 origins 与密钥齐全，production 的 app origin 必须 HTTPS，允许 HTTPS loopback；开发环境只允许明确的 loopback HTTP。站点 canonical 与索引归站点 SEO 配置管理。

单测通过独立 HMAC 签发器与模拟草稿 reader 验证严格 claims、编码、查询范围、cookie、固定跳转和所有错误路径；不访问真实 CMS。部署需 CMS 签发 v2 scope 并同步密钥，客户端入口、cookie 与模型详情草稿读取同步切换。
