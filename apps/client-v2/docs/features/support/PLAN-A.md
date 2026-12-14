# 方案 A：复用控制台 Server Actions

来源：子 agent support_plan_a 的独立只读调查。完整契约和最终决策见 DESIGN、SPEC。

## 结构

在 `src/modules/console/support` 增加工单领域。JSON 沿用账号绑定的 Server Actions、`runConsoleQuery`、`ConsoleRequest` 和服务端 DTO 验证；截图采用独立同源 Route Handler。页面沿用 ConsoleAuthBoundary 和 ConsoleAccountProvider。

路由为 support 列表、新建、详情、manage 列表和管理详情。侧栏增加一个工单入口；页面通过新鲜 `/oneaster/v1/account` 的 role/status 判断管理入口，不修改 AuthUser 或认证 Cookie。每个管理员操作由上游重新授权。

## 关键流程

- 同一个 bootstrap Action 并行读取 capabilities/account；同一个详情 Action 读取 metadata/messages，避免依赖客户端并行调度 Actions。
- 扩展精确 support 路径/方法白名单；请求层转发真实 Origin，读取不能被 runConsoleQuery 覆盖丢失。不存在 Origin 时不伪造。
- 创建和回复冻结 UUID、内容、reference、附件 IDs；按现有账号 sessionStorage 作用域保存。结果不明只能重试原操作。重放后重新读详情。
- 状态使用最新 version；冲突只刷新，等待用户再次操作。closed 回复需先重开。
- 二进制上传不经过全局 16 KiB Action 请求体。流实际读取上限、超时和取消均有界；后端负责图片解码和重写。
- fetch Blob 预览；切页、卸载、替换和迟到结果清理 object URL。结果不明的附件不得自动删除。

## 接点与成本

当前请求层仅创建支付订单转发 Origin，必须扩展。认证恢复复用现有流程，不在 support 复制 refresh 协议。当前 AuthUser 没有 role，analytics.id 不是 request_id。

reference 在 support 内做专用本人查询，投影原生 task_id/request_id；不使用供应商操作 id。消息严格来自 CMS，需要新契约、完整种子和同步发布，不能本地回退。

优势是延续现有控制台装配，新增内部 HTTP 协议少。限制是 JSON Action 不具备浏览器 fetch 的完整取消接口；通过账号重建、请求代次和有限超时拒收过期结果。首版手动刷新适合这一结构。

## 验证

覆盖原生归属、实时角色、Origin、精确分页、Unicode、幂等响应丢失/刷新恢复、版本冲突、附件私有性和清理。扩展现有 TLS 上游装置，定向 E2E 后执行四项门禁。调查未运行测试，也未验证生产工单行为。
