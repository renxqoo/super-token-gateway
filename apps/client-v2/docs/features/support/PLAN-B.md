# 方案 B：功能专属 HTTP BFF

来源：子 agent support_plan_b 的独立只读调查。完整契约和最终决策见 DESIGN、SPEC。

## 结构

页面和业务领域与 A 相同，全部浏览器交互通过 support 专属 Route Handler。BFF 内严格枚举操作，不接受任意 URL、path 或请求头；向上游保留原路径、方法及 DTO。仍复用 runNextAuthenticatedRequest，不暴露 Bearer。

浏览器查询可使用 `POST /api/console/support/query`，body 枚举 bootstrap/list/detail/messages/references；创建、回复和状态各有固定路由。管理员使用明确 admin 路由；附件上传和内容读取同样通过功能 BFF。

查询 POST 的价值是每次浏览器请求均有真实 Origin，均可执行现有 mutation 同源校验；上游实际操作仍是 GET。所有调用比较 owner/issuer，禁止旧页面在新账号下继续操作。

## 关键流程

- bootstrap 从 capabilities 和 account 投影 enabled/isAdmin，不迁移全局角色状态。
- 文件直接二进制上传；正文、截图限制和成功包裹在 BFF 验证。
- 用户点击提交后先持久化 UUID 和冻结快照，201 或 200 reused 后重读；响应丢失复用原操作。
- 管理员回复自动进入 in_progress，closed 先重开；PATCH 用最新 version，409 不自动重发。
- 上传没有幂等协议，响应丢失不循环重传；未知孤立上传依赖 TTL 清理。下载固定 ID 路径并 fetch Blob，禁止开放 content_url 代理。
- fetch 使用 AbortController，详情竞态按代次隔离；清理 reader、计时器及 object URL。

## 接点与成本

独立 account 角色投影、reference 专用适配和 CMS 升版要求与 A 相同。原生 task/self 和 log/self 的最小列表契约须核实，不能把路径存在当作完整联调通过。

优势是 JSON/二进制具有一致的 HTTP 状态、取消和客户端并发读取能力，适合频繁刷新或新增 HTTP 消费者。成本是新增一套内部请求 DTO、路由解析、错误序列化和传输测试。当前首版手动刷新，新增成本大于收益。

## 验证与综合建议

除 A 的业务矩阵，增加所有内部 BFF 操作的字段白名单、实际来源、取消和 HTTP 状态测试。两方案均使用同一 support service 和认证体系。

建议综合采用 A 的 JSON Actions，吸收 B 的二进制路由、账号投影、持久化意图和资源清理。调查未修改代码或执行测试，生产后端记录不能替代前端验收。
