# CMS 公开媒体 URL 契约

公开媒体由 CMS 返回 bindingId、媒体身份、MIME、字节数、摘要、尺寸、替代文字和 url。client 使用 CMS 返回的地址，不配置或拼接 CDN 域名或协议。CMS 可返回绝对 HTTP/HTTPS CDN URL；有期限的地址可附带 ISO 时间 `urlExpiresAt`。统一升级传输协议时只修改 CMS 的 CDN base URL；HTTP 阶段使用 HTTP 页面验收，HTTPS 页面可能升级或拦截 HTTP 素材。

现有 `/v1/public/media/<bindingId>` 地址继续支持，使用已配置的 CMS origin 解析。预览媒体仍只通过 `/v1/preview/media/<bindingId>` 对应的同源预览 BFF 访问，不把预览授权传给 CDN。模型、开发者、站点与文档共用 `parseContentMedia`。

所有地址拒绝可执行协议、协议相对 URL、嵌入账号密码及片段；媒体身份、摘要、MIME 和尺寸继续按 CMS 契约校验。CDN URL 来自已配置的 CMS 内容源，其发布资格和签名由 CMS 保证；client 不持有 OSS 或 CDN 签名密钥。

资源撤回后，已签发 CDN 链接可在其有效期内继续访问。client 不将这类地址当作永久离线引用；重新读取公开内容会取得新的有效地址，bindingId 授权入口保留。
