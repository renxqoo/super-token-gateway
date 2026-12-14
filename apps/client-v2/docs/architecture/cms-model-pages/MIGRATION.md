# 模型补充资料整合迁移

本记录说明 PR #6 的独立模型内容架构迁入 PR #5 已发布主体体系时的替换；当前行为以 [CMS 模型资料接入](../cms-model-pages.md) 为准。

## 被替换的独立入口

PR #6 曾提供 `/{slug}`、`/{locale}/{slug}`、根 `[segment]` 路由、独立模型布局与固定语言消息，并通过旧 `/api/model-pages/public` 读取正文。整合后，公开详情只有 `/{locale}/models/{slug}`；补充资料跟随主体详情的发布快照，目录及指南复用主模型清单。分类设计配图不再承担生产内容或 SEO 回退。

删除旧 `model-metadata.ts`、`model-discovery.ts`、`model-artwork.ts`、`cms-client.server.ts` 及只针对旧客户端、独立发现和旧读取器的测试。`content-contract.test.ts` 保留 DTO 投影、路由安全、输入和定价业务约束，仅移除旧独立 metadata 用例。客户端公共入口移除不再使用的分类配图导出。

服务端入口与 v2 预览读取器由主体整合统一装配；旧 v1 cookie/独立公开内容读取测试不能继续作为其正确性的证据。补充草稿授权、传输和签名断言归新预览边界测试。

## 业务断言迁移映射

| 原断言 | 现有公开接口及覆盖 |
| --- | --- |
| JSON-LD 无法关闭 script，解析后保留原文 | `models/server` 的 `serializePublishedModelStructuredData`；`published-model-seo.test.ts` 的脚本终止与 Unicode 分隔符用例 |
| 当前语言 FAQ 与可见内容一致，过滤空问题/答案 | 同一公开序列化接口；`published-model-seo.test.ts` 的本地化 FAQ 与空 FAQ 用例 |
| 任何定价类型都不能生成 Offer、评分或评论 | 同一公开序列化接口；增加真实主体 `documentation` 包含三类资料价格时的用例，原空 FAQ 约束保留 |
| 公开 canonical/hreflang 只使用正确主体翻译；预览禁止索引 | `models/server` 的 `publishedModelMetadata`；现有 `published-model-pages.test.tsx` 和 `published-model-seo.test.ts`，不再保留独立演示 metadata |
| sitemap 排除 noindex 与不可用语言 | 主 `app/sitemap.ts`；现有固定快照索引测试，并增加已存在但 noindex 或未启用语言的翻译过滤用例 |
| 不能因为另一个模型 URL 存在就把它列为当前模型翻译 | `models/server` 的 `getPublishedModel`；`published-model-reader.test.ts` 已有不一致翻译关系矩阵，拒绝跨主体 slug |
| 无效修改日期不能进入发现结果 | JSON-LD 保留现有无效日期省略用例；主公开路径读取器增加无效日期拒绝用例，避免在 sitemap 前接受非法时间 |
| 公开读取只请求精确语言、不携带预览凭据、不回退样本 | 统一 `lib/content` 传输及 `getPublishedModel`/`getPublishedModels` 的现有测试；旧 `/api/model-pages/public` 路径不再维持 |
| 文档指南完整枚举模型且故障不冒充完整目录 | `docs/server` 的 `getPublishedModelGuides`；现有 `published-model-guides.server.test.ts` 与 `published-model-guides.test.tsx` |

旧分类配图 fallback、独立演示 canonical、固定十八语言路由和 v1 预览协议均属于被移除行为，没有为了维持旧测试而增加兼容层。其他语言资料可以存储，只有完整站点语言被 CMS 启用后才进入站点与真实语言验收。

## 旧 HTTP 包装与验收记录

移除无人调用的 `parseModelPageList`、`parseModelPageResponse` 和 `ModelPageResponse`、`ModelPageListResponse` 类型及导出。公开模型仍通过主体 DTO 携带 `documentation`，不保留旧 `{page}`/`{pages}` 独立内容端点的兼容包装；资料对象投影 `parseModelPageContent` 与 v2 预览声明保持各自职责。

旧 `run-model-content-acceptance`、`run-model-preview-release-acceptance`、`run-model-release-acceptance`、`run-model-structure-acceptance` 及其审查辅助脚本、三份验收说明和四份紧凑 JSON 证据，统一移至 [PR #6 历史验收](../../history/pr6-model-pages-2026-10-23/README.md)。原记录中的旧 URL、v1 token、十八语言数量和通过结果只说明原独立 PR #6 环境，不描述本次整合版本。

本次迁移后公开接口针对验证为六个文件、114 项通过，包含新增的八条业务约束；未运行覆盖率，也不以该结果代替完整仓库门禁或真实 CMS/Core 浏览器验收。

## SSR cache headers

The installed Next.js 16.4.2 runtime generates the App Router Vary header for HTML/RSC routing. A real HTTP regression confirmed that its final header replaces a Cookie value supplied by Proxy. Preview isolation therefore uses the required private no-store cache policy, X-Robots-Tag and Referrer-Policy while preserving framework Vary semantics. This does not weaken the scoped token or response privacy requirements.

In development, the installed runtime's `base-server.js` sets rendered document responses to `Cache-Control: no-store`, replacing Proxy's complete cache policy. Real development browser acceptance requires `no-store`, indexing and referrer protection, and token-free navigation. Route tests and the production HTTP browser regression additionally require `private`; these production assertions remain unchanged.

## Supplemental integration labels

The primary integration tab and supplemental API reference share a model page. The supplemental heading uses its own `model-documentation-integration-title` identifier so its accessible section name cannot resolve to the primary tab's heading. A regression renders both sections together and verifies the supplemental name and the primary identifier's uniqueness.
