# 数据来源与边界

| 产品数据 | 权威读取 | 客户端处理 |
| --- | --- | --- |
| 发布目录、名称、开发者、说明、规格、图片、例子、来源与审阅 | Payload /api/content/models 与 /api/content/models/{slug} | 严格 DTO、媒体 origin 归一与 verbatim 正文 |
| 开发者、任务、输入/输出类型和能力选项及计数 | Payload /api/content/model-facets?locale | 当前发布语言真实聚合，不使用固定厂商数据 |
| 搜索、厂商、收藏 fact ID 交集、排序与分页 | Payload models search/developer/ids 等 AND 查询 | 三个真实排序 order/name/updated；非法查询拒绝 |
| 当前公开可用性、输入/输出价格与限制、价格版本 | 匿名 Core /core/v1/models/public | ONEASTER_API_ORIGIN 固定路径、精确 modelId join、安全投影 |
| paid run、凭证选择与实际账务 | App 独立 Studio children | 本模块不模拟输出、不判断或重写 Core 账务 |
| 收藏 | 浏览器 oneaster.saved-published-models.v2 | 最多100个 CMS fact ID，不保存卡片/报价/凭证 |
| 费用估算输入与语言切换草稿 | 用户输入 | 只保存有界 token 数字草稿，报价与凭证不持久化 |

Core tokenCost 实现核对 oneaster-backend/backend/core/internal/core/ledger.go:16、预留 :115、结算 :219；Payload 类型核对 oneaster-cms/src/modules/public-content/{contracts,page-contracts}.ts，HTTP 参数与控制字符规则核对 query.ts。它们是独立服务，不复制其数据库或服务端实现进前端。
