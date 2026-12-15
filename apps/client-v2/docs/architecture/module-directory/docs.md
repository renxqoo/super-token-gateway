# 文档入口归属

公开文档统一由 `docs.oneaster.ai` 管理。站内文档页面、章节渲染、代码复制和 CMS 文档读取均已移除，当前入口规则见[独立文档站](../../features/external-documentation.md)。

`src/lib/documentation.ts` 提供外部地址与站内文档地址跳转规则，`src/proxy.ts` 在读取 CMS 语言前处理文档跳转。站点发布链接与控制台文档入口复用该规则。

完整模型索引读取位于 `src/modules/models/service/cms/read-published-model-index.server.ts`，通过模型模块公开入口提供给 `/llms.txt`。模型 API 接入与模型补充资料继续归模型模块。

`src/modules/docs/messages` 是当前 v11 软件消息契约的冻结资源，其中复制按钮文案仍由控制台 API 地址组件消费；该资源不提供站内文档功能。
