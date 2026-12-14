# 发布模型消费切片

状态：当前模型消费边界，2026-10-23 核对。公开内容设计见 [DESIGN](./DESIGN.md)，协议见 [消费契约](../../contracts/payload-content-v1.md)，报价与执行边界见 [模型运行时设计](../model-runtime/DESIGN.md)。

服务端公共入口为 `models/server.ts`，提供 getPublishedModel、getPublishedModels、getPublishedModelPaths、getPublishedModelFacets、readPublishedModelsQuery 和 getPublicModelQuotes。模型身份保留 CMS 主键、Core 调用 modelId 与公开 slug 三者语义；发布内容使用 PublishedModel 契约。

内容来源只有配置的 Payload 交付端。未配置返回配置失败；空结果保持空结果，上游失败不变成旧目录、演示数据、英文或 404。详情读取用 React 请求内 cache，metadata 与正文共享发布读模型；只有真实上游 404 转为路由不存在。

列表按 URL 的受控搜索、developer、ids、能力和分页读取，每页最多 100 条，不加载全量。facets 来自对应语言的发布接口，不从当前页推算。路径清单每页 100 条、最多 100 页，核对页次、总量、条目数量、重复以及同一上游 snapshot；发布退役或响应不一致保留为失败。

所有展示字段均校验：封闭枚举、正安全整数或 null、有限参数、时间、署名、媒体、来源、FAQ、示例与 SEO。canonical 精确对应当前 locale 和稳定 slug；translations 不重复、指向同一 slug 并包含当前发布关系。外链限定 HTTP(S) 或安全站内绝对路径；Lexical 交给公共有界 parser。

根相对 logo 基于可信 CMS Origin 转为绝对地址，公开绝对媒体保持原目标；来源、FAQ、正文和使用资料的站内链接保留本站含义。首页推荐取发布 Home 的模型投影，按相同模型契约校验，没有本地模型或价格映射。

CMS 模型知识不决定真实计费。目录、详情与首页通过精确 modelId 组合 Core 公开报价，未知价格、未公开规格和失败按实际状态展示。文本模型进入真实 Studio；图片与视频任务进入独立历史面板。没有模拟模型响应、旧 Playground 或演示 CatalogModel 入口。

目录与详情动态 SSR，不输出静态参数枚举。详情使用实际发布 title/description、allowIndex 与可索引 translations；无站点 Origin 时 noindex。语言切换核对真实译文，缺失时进入目标语言目录，故障反馈并保留当前页面；直接访问缺失译文仍为 404。

| 测试面 | 验收口径 |
| --- | --- |
| DTO 与媒体 | 非法枚举、规格、URL、日期、富文本版本及正文拒绝；CMS 相对媒体与本站链接语义分开校验 |
| Query 与 facets | 受控搜索、筛选、ids、分页、空页及越界页；服务器 facets 与当前页独立 |
| SEO 与发布 | 外域、跨 slug、重复或缺失关系拒绝；真实 allowIndex、snapshot 及发布退役生效 |
| Core 组合 | 精确 modelId 匹配，报价失败不补造价格，文本/媒体执行入口符合实际任务能力 |
| 隐私与失败 | 公开内容不含私有账号资源；配置及上游错误不产生演示、英文或空页成功 |

有效旧行为已迁移到 Published/Core/Studio 的当前边界，退役测试清单见 [退役验证记录](../../architecture/legacy-demo-retirement/VALIDATION.md)。实际检查与真实服务证据见 [交互验收记录](../frontend-interactions/ACCEPTANCE.md) 和 [真实服务记录](../frontend-interactions/REAL-SERVICES.md)。
