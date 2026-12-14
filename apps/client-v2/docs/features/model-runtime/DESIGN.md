# 发布模型运行时

状态：当前实现。浏览器验收与独立审查记录见 [交互验收](../frontend-interactions/ACCEPTANCE.md)。恢复既有目录与详情交互，同时只消费真实 Payload 发布内容和 Core 公开报价。CMS modelId 与 Core id 精确关联；slug、名称和厂商不参与关联。任何来源失败不回到演示目录、价格或回答。

第一切片提供匿名 Core 报价读取，独立 ONEASTER_API_ORIGIN，不读取认证 cookie、session key 或用户 token。固定 GET /core/v1/models/public，5 秒覆盖连接与正文、最多 2 MiB、拒绝重定向、严格 UTF-8/JSON、显式安全投影、精确十进制 micro 字符串。报价为读取时公开价格，不是锁价。成功但无匹配与来源不可用必须分开表达。

第二切片恢复发布目录搜索与快捷键、真实厂商和维度筛选、排序、分页、收藏与跨标签同步、新窗口安全链接，以及详情的完整目录查询/fragment 返回、复制 modelId、接入文档与 API Key 入口。Payload 搜索和 facets 按其已发布 HTTP 契约实现；收藏只保存 CMS fact ID，不保存任何业务凭证、价格、余额或输出。服务端内容保持可索引，交互能力由客户端组件补充。搜索、筛选、排序、收藏及重置控件在客户端事件处理可用前禁用；详情和分页仍使用可直接访问的原生链接。现有位置订阅通过独立的服务端快照区分未水合状态，不增加跨页面的就绪状态。已存在的 Studio children 插槽保留，模型执行与账务由独立 Studio 负责。

测试从公开入口覆盖报价精度、DTO 私密字段剥离、失败与无报价分离、Origin/HTTP/响应体边界、超时/取消/迟到清理、框架控制流；目录测试覆盖查询组合与恢复、键盘行为、分页不丢过滤、收藏跨标签及存储异常、复制结果、新窗口 noopener、详情接入入口与 children。浏览器旅程由根整合验证，不能以组件测试替代。

## 已核对的资源与交互契约

Payload `PublicModelFacets` 来源为独立 CMS 的 `src/modules/public-content/page-contracts.ts`；每个维度 `{value:string,count:number}`，count 为正安全整数。`contracts.ts` 与 `query.ts` 定义 search/developer trim 后 1–120 字符，ids 为最多 100 个正安全 fact ID，筛选共同 AND。发布目录只提供真实 order/name/updated 排序；旧演示价格排序无法跨 CMS 内容与 Core 价格形成真实全局排序，已移除对应演示选项，不以当前页局部排序伪装全局结果。

收藏使用新键 `oneaster.saved-published-models.v2`，仅保存最多 100 个 CMS fact ID。旧演示键与本地型号允许列表不迁入生产。Saved 将 ID 交集交给 Payload 查询，保留其他筛选和分页；空收藏用 fragment 表达，不发送非法空 ids。服务器返回的正文、卡片或价格不进入收藏持久化。 每次进入 Saved 目录时重新核对当前浏览器收藏；ID 集合未变时不重复导航、不重置分页，变化时保留其余查询条件并回到第一页。详情页取消收藏后，旧返回链接不能继续显示已取消的模型。

费用规则核对独立后端 `backend/core/internal/core/ledger.go:16` 的 tokenCost，以及 `:115` 预留与 `:219` 结算调用。输入、输出各自采用 `(tokens * price + 999999) / 1000000` 的整数除法，再相加。人工边界：输入 1 token、输出 1 token，两路价格各为 1 micro/百万 token，合计为 2 micro，即 0.0002 credits；合计后 ceil 得到 1 micro 是错误算法。1000 input token × 9007199254740993 micro/百万 token 应得 9007199254741 micro，不能经 JavaScript Number 中转。估算仅依据公开报价，不保证实际锁价；Core 实际账务仍为权威。

详情保留原 children 接缝，由 App 注入独立 Studio。API access 定位 integration，Try model 定位 App 的 studio。文档内容由 Payload 原文提供，不把型号查询参数伪装成正文模板插值。返回目录包含完整查询和 fragment，外站或非目录目标拒绝；复制反馈依据 clipboard helper 的真实 boolean 结果。
