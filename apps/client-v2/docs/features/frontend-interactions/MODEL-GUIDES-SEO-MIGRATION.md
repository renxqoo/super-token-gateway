# 发布模型目录与结构化数据

## 当前实现与范围

文档使用 main #5 的 PublishedDocumentPage 与 CMS 发布正文。模型指南目录从相同公开模型 HTTP 读取分页装配，使用当前文档语言和 CMS 的 cmsModel 消息；目录链接统一为 /{locale}/models/{slug}#model-integration。没有静态模型、独立语言查询覆盖或旧 DocsScreen。分类依据主模型投影的任务与输入输出模态，计数按当前发布语言格式化；空集合与读取失败显示发布消息，不显示部分目录。

JSON-LD 仅描述主 PublishedModel 已投影且页面可见的模型、来源时间和 FAQ，不输出价格 Offer、评分或供应商能力推断。WebPage 与 BreadcrumbList 使用主 canonical；存在可见 FAQ 才输出 FAQPage。序列化转义小于号、U+2028 和 U+2029，避免脚本标签终止。预览不输出结构化数据、canonical 或语言 alternates。

## 公共接口与装配

modules/docs/server 显式导出 getPublishedModelGuides；PublishedDocumentPage 可接收 modelGuides publication 和已发布 cmsModel labels。两个文档路由从 getLocaleMessages 与公开模型服务装配目录，原正文、代码示例和章节导航保持。

modules/models/server 显式导出 serializePublishedModelStructuredData(model, locale, {origin, preview?})，返回安全 JSON 字符串或 null。publishedModelMetadata 使用同样的第三参数 {origin, preview?}，默认行为保持；模型路由中的 script 由整合负责人装配，不在本轮编辑模型 page.tsx。

## 验证约束

通过公开接口验证跨页目录完整性、分类与本地化计数、CMS-only 语言、无 JavaScript 原生链接、空态、上游失败与 XSS。结构化数据验证主 canonical、可见 FAQ、无 Offer/评分、脚本安全和预览隔离，保留既有 metadata 行为回归。旧 #6 针对18固定语言和模拟执行入口的期望不作为当前目标；目录、语言、SEO和安全的有效行为转由新发布实现验证。

## 本轮验证结果

最终定向回归 17 文件、129 用例通过；包含既有 sitemap 的下架、实际翻译和 canonical 约束。lint 的架构、类型感知检查与格式均通过，零错误、零警告。预览隔离回归在修复前实际因泄露 alternates/canonical 失败，日志 /tmp/oneaster-guides-seo-before.log。

最终接口为自然三参数 SEO 上下文对象，不保留旧 origin 第三参数形状。整合负责人保留负责的模型 page.tsx 未在本补丁编辑；该路由旧调用仍传 readSiteOrigin()，需要改为 {origin: readSiteOrigin()}，并装配 serializer 返回的 JSON-LD。独立树的 typecheck 唯一错误为此调用；完整覆盖率入口尝试结果为 180 文件中 179 通过、1 失败，2494 用例通过、3 失败，全部失败在该模型路由 metadata 的旧调用。失败后未生成有效覆盖率报告，不能沿用前轮数字报告本轮覆盖率。本轮生产构建和浏览器流程留待整合该调用后执行。最终相关日志 /tmp/oneaster-guides-seo-{related,lint,typecheck,unit}.log。
