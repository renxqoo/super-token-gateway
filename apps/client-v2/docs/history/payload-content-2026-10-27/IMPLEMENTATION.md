# Payload 接入实施

状态：当前实现分工，2026-10-23 核对。设计见 [DESIGN](./DESIGN.md)，接口见 [消费契约](../../contracts/payload-content-v1.md)，实际检查见 [交互验收记录](../frontend-interactions/ACCEPTANCE.md) 与 [真实服务记录](../frontend-interactions/REAL-SERVICES.md)。

| 所有者与入口 | 当前职责 |
| --- | --- |
| `lib/content/server.ts` | 构建固定的可信 Origin、匿名固定 GET、5 秒期限、2 MiB 预算、no-store、禁止重定向、错误分类和清理；固定上游 snapshot 并核对响应归属 |
| `i18n/server.ts`、`i18n/get-locale-messages.ts` | 严格读取发布语言与完整 `oneaster-ui.v4` 消息，校验 13 个 namespace、1210 个叶子键、ICU 和标签；界面启动通过独立接口在故障时加载同语言内置文案 |
| `proxy.ts`、`app/[locale]/layout.tsx` | 语言 URL、HTML lang/dir、Provider 及发布注册表装配；全部本地化路由动态 SSR |
| `models/server.ts`、`models/service/payload` | 发布模型列表、详情、路径、facets 及受控 query；校验 DTO、分页、媒体、链接和实际翻译关系 |
| `models/service/core`、`models/published` | Core 公开实时报价与发布模型内容按精确 modelId 组合；报价缺失不发明价格 |
| `home/server.ts`、`home/published` | 发布首页编排、推荐模型与账号空状态；页面注入 Core 报价，保留原有布局、响应式和动画 |
| `site/server.ts`、`site` | 发布品牌、导航、Footer、公开链接及 SEO；基础布局只接收安全投影 |
| `docs/server.ts`、`docs/published` | 发布文档列表、landing、正文及路径；原样代码、动态章节导航、多代码组键盘和语言交接 |
| `components/content` | lexical-public.v1 有界 parser/renderer、安全链接、文本转义和正文 h1 降级 |
| `app/[locale]/(site)` | 组合已发布内容和真实 Core 能力；只有真实上游 404 转 notFound，错误不进入演示装配 |
| `app/_seo`、`lib/seo`、`sitemap.ts` | 可信站点 Origin、实际译文、allowIndex 和内容时间；sitemap 对 snapshot 退役整体重启一次，失败不输出部分清单 |
| `app/_actions/content.ts` | 语言切换前校验目标发布资源；缺失进入安全入口，故障保留当前页面并反馈 |

当前消费 snapshot、languages、ui-messages、models 列表/详情、model-paths、model-facets、home、site、docs 列表/详情及 doc-paths，固定路径均位于 `/api/content`。查询与 DTO 由所属 reader 校验，不透传任意数据库条件或页面指定的上游地址。

`ONEASTER_CONTENT_ORIGIN` 未配置或为空时业务内容不可用，页面继续展示所属组件内置的固定文字、布局、导航和表单；动态模型、文档和账号区域留空或显示局部重试状态，没有本地业务 snapshot 或演示模型装配。Origin 在构建时固定，运行时显式不一致会拒绝启动，更换来源需重建。同一 Origin 上的兼容发布和语言在请求时读取；上游 snapshot 只是发布身份，不能替代来源配置，也不构成本地回退。

模型列表只读取当前 URL 页与受控条件，每页最多 100 条。模型及文档路径每页 100 条、最多 100 页；校验总量、页次、条目、重复及响应 snapshot，组合 sitemap 上限 10000 条。根相对媒体基于 CMS Origin 解析，正文与来源中的站内链接保留本站含义。

旧 demo 数据服务、模拟 Playground、假控制台 Provider、示例生成器及旧 DocsPage 已退役，裁决和测试迁移见 [退役设计](../../architecture/legacy-demo-retirement/DESIGN.md) 与 [验证记录](../../architecture/legacy-demo-retirement/VALIDATION.md)。冻结消息和测试装置继续支持验证与类型约束。认证、控制台、报价和执行资源使用独立 Core 接口，不由 Payload 推导。

历史迁移过程见 [MIGRATION](./MIGRATION.md) 与 [站点/首页/文档阶段计划](./SITE-DOCS-PLAN.md)。这些记录中的当时路径、旧数据源和测试数字不作为当前运行时说明；本页不复制滚动变化的最终测试结果。
