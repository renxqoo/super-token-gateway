# 控制台工单设计

状态：当前设计；工单功能验证见 [VALIDATION](VALIDATION.md)，查询迁移验收见 [查询迁移验证](../../architecture/tanstack-query/VALIDATION.md)。日期：2026-11-16。

## 目标与依据

用户在控制台提交工单、查看自己的工单、回复、关闭和重新打开；管理员在同一控制台查看全部工单、回复和管理状态。支持关联本人任务或请求、上传和查看私有截图。

上游契约：[ONEASTER-SUPPORT.md](https://github.com/juyuanzhisuan/oneaster-gateway/blob/cbac4d1a66c50c17ad43fe26acf3fbee2504ff06/ONEASTER-SUPPORT.md)。补充核对同一提交的 `oneaster/src/support.ts`、`support-http.ts`、`management-client.ts` 和 `controller/task.go`。后端验收记录称已正式启用，这是上游记录，不代表本轮完成了生产前端验收。

控制台使用受保护布局、账号作用域、TanStack Query、只读 BFF、写入 Server Actions、`runConsoleQuery` 和请求路径白名单。认证会话及 Bearer 留在服务端。`AuthUser` 不含角色；`/oneaster/v1/account` 返回权威 `role/status`。用量 DTO 的 `id` 是原生日志编号，不能代替 `request_id`。

## 读取和执行通道

Server Component 直接读取服务，以 owner、AuthResult 和真实 dataUpdatedAt 装配首屏。浏览器通过四个 GET BFF 读取 bootstrap、列表、详情和引用，使用 Provider 内稳定的私有 QueryClient，查询键区分 owner、issuer、epoch、user/admin、筛选与分页。写操作保留四个 Server Actions 和原幂等意图，不把写入重试交给查询生命周期。

列表和引用新鲜度为15秒，详情5秒，bootstrap 5分钟；无人订阅后的缓存保留5分钟。过期挂载、焦点、重连和确认写入后更新相关查询，不启用周期轮询。确认写入先取消可能遮蔽结果的旧读取，再使对应列表和详情失效；活跃消费者读取新状态，无关资源及未订阅页面不强制请求。

普通403/404撤销对应查询数据并停止自动读取，人工成功读取才能恢复；401/session-changed立即停用私有账号查询并进入既有认证恢复。bootstrap确认停用或管理员资格撤回时，隐藏并清理对应子资源与附件；当前epoch不再接受相关旧SSR种子，重新授权走真实BFF。管理员资格撤回不清除仍获授权的用户资源。普通故障保留仍获授权的真实数据，origin_denied不触发账号退出。

## 职责和数据归属

| 位置 | 职责 |
| --- | --- |
| `src/modules/console/support` | 输入规则、DTO 验证、服务、Query 与失效、表单、列表、对话、附件生命周期和幂等恢复 |
| `src/app/_actions/support.ts` | 创建、回复、状态变更和删除未绑定上传；账号绑定，不持有业务状态 |
| `src/app/[locale]/console/support` | 列表、新建、详情及管理页面装配，沿用认证边界 |
| `src/app/api/console/support/{bootstrap,tickets,tickets/[id],references}` | 严格参数/owner/Origin校验、可取消的只读JSON BFF |
| `src/app/api/console/support/attachments` | 有界二进制上传及授权内容读取；不接收任意上游 URL |
| `src/modules/console/service` | 工单精确路径/方法白名单、真实 Origin 转发、无缓存、超时及错误包裹 |
| Core 与工单业务服务 | 身份、归属、角色、工单/消息/事件、版本、幂等记录和截图的权威状态 |
| new-cms | 所有界面文案；客户端只保留消息契约和验证资源 |

展示 DTO、读取错误和请求状态归所属 Query。草稿、截图 Blob URL 和操作意图归本地业务生命周期；二进制不进入 Query。结果不明的提交意图按 issuer、用户、操作存入现有账号 sessionStorage 作用域，保留 UUID 与原内容；退出或切换账号沿用现有清理机制，不保存令牌。未绑定上传由后端 24 小时到期回收。

## 入口与调用

- `/console/support`：我的工单，精确类型/状态筛选、分页、刷新、新建入口。管理员增加管理入口。
- `/console/support/new`：类型、标题、描述、关联记录和最多三张截图。
- `/console/support/[id]`：元数据、分页对话、最近状态记录、回复、关闭和重新打开。
- `/console/support/manage` 与 `/console/support/manage/[id]`：管理员列表、user_id 精确筛选和管理状态。
- 管理入口根据本次 `/oneaster/v1/account` 的 `role >= 10 && status === 1` 展示。上游每次验证权限，用户端请求只处理本人数据。

## 页面与接口对应关系

浏览器的读取和附件路径均以 `/api/console/support` 为前缀。四个 JSON 查询按登录账号隔离。新建和回复提交到绑定账号的 Server Actions，服务端向 Core 传递 Idempotency-Key。

| 场景 | 接口或动作 | 输入与结果 |
| --- | --- | --- |
| 所有入口 | GET `/bootstrap` | 能力、类型、状态、字数与附件上限、管理权限。停用或未授权时隐藏子资源和写入操作 |
| 查找工单 | GET `/tickets` | mode、page、size、status、type，管理端另支持 user_id。返回工单摘要、页码、每页数量和匹配总数 |
| 查看对话 | GET `/tickets/{id}` | mode、消息 page。返回指定工单、每页 20 条消息和最近状态事件。列表页码与消息页码相互独立 |
| 选择关联 | GET `/references` | type 为 task 或 request，page 和 search 选择本人记录。可按完整 ID 查询 |
| 提交工单 | `create` | UUID、类型、标题、描述、可选关联、附件 ID。生成问题必须关联本人记录。返回 ticket、message_id 和 reused |
| 回复 | `reply` | 工单 ID、UUID、正文和附件 ID。返回结构与创建相同。写入成功后读取最新消息页 |
| 变更状态 | `status` | 工单 ID、目标状态和当前 version。本人可关闭或重新打开，管理员还可设为处理中或已解决。返回更新后的工单 |
| 截图 | POST `/attachments`、POST `/attachments/{id}/content`、`removeUpload` | 上传返回带过期时间的附件，预览返回经授权的 PNG 字节，删除仅适用于未绑定的上传 |

## 操作流程

- 桌面和窄屏均按地址展示一个页面。列表只查询摘要，筛选、翻页、刷新不打开任何对话。点击工单行进入该工单，提交入口进入新建表单。新建不读取列表或会话，详情不读取列表。
- 列表、新建和详情都沿用控制台的响应式左右边距，填满主内容区。新建和详情共用返回入口和编辑器。页面自然滚动，按时间阅读消息，状态记录可展开。回复和创建共用截图、长度反馈、错误提示和发送位置。关闭前确认，关闭后提示重新打开。
- 页面内的返回入口保留列表筛选与页码，从详情返回定位原行。创建确认后用返回的工单 ID 替换表单历史记录，从新工单点击返回列表会显示未筛选的第一页。浏览器前进和后退恢复历史地址中的视图、筛选和页码。
- 在工单内切换时，新建草稿按来源区分，回复草稿按工单区分。草稿与已完成上传的标识仅在当前账号的页面内存中保留。切换后才确认成功的提交清理对应意图和草稿，使关联查询失效，保持当前视图。已确认删除的附件从草稿移除。明确拒绝的提交恢复编辑，结果不明的提交保留原始意图。
- 刷新只更新当前视图。详情读取被拒绝后隐藏对话、回复及状态操作，列表摘要不能代替详情授权。

```mermaid
sequenceDiagram
  participant UI as 控制台
  participant BFF as Next.js
  participant API as 工单服务
  participant Core as 原生身份与记录
  UI->>BFF: 创建意图 UUID + 冻结内容 + owner
  BFF->>BFF: 现有会话、Origin 与账号一致性检查
  BFF->>API: Bearer + 原 Origin + Idempotency-Key
  API->>Core: 当前身份与关联归属
  API-->>BFF: 工单及 message_id
  BFF-->>UI: 验证后的结果
  UI->>BFF: 刷新详情和分页消息
  BFF->>API: 无缓存读取最新状态
```

关联选择只读取本人原生 `GET /api/task/self` 或 `GET /api/log/self`，使用 `p/page_size` 和精确 `task_id/request_id` 查询。原生响应的分页字段为 `page/page_size/total/items`，由同一提交的 `common/page_info.go` 确认；工单服务才使用 `size`。适配器转换 page_size 并只投影 task_id/request_id 与显示用的模型、状态和时间。任务模型取 properties.origin_model_name，请求模型取 model_name，原生 created_at 以秒为单位。详情切换消息页期间保留已授权的回复草稿；页面读取失败保留草稿，明确拒绝访问后清除。控制台不把整数日志 id、供应商 id、用户手输内容或 URL 参数直接当作已选关联。通过日志或任务入口带入的标识需要先匹配本人查询结果。提交仍由上游再次检查归属。公开 task/self 未认证探针实际返回 401；本轮不以此声称已验证真实账号的任务列表。

## 错误、并发与资源

- 先读取 capabilities；`enabled:false` 只显示停用反馈，不渲染可提交表单。能力或服务失败显示实际错误，不构造空成功。
- 创建/回复先冻结 UUID 与完整原始内容。超时、网络中断、无效响应和结果不明的 5xx 保留意图并冻结编辑；重试复用原 Key、内容与附件 id。不循环自动重试。成功重放后读取最新详情，不能把旧快照当当前版本。
- 已确定失败允许修正后发起新操作；`support_idempotency_conflict` 不偷偷更换 Key 重发。附件不可用时重新上传。
- `origin_denied`保留已冻结的原UUID、内容和附件，显示原来源错误并等待显式重试，不自动重放，也不因这次拒绝丢弃之前结果不明的原意图。
- 状态 PATCH 使用最新版本。409 刷新元数据和消息，保留用户反馈，由用户重新操作。closed 不允许回复，先重新打开。
- 已保存的原回复意图即使工单已关闭仍可重放，以确认关闭前可能成功的提交；不把它当作新回复，也不自动重新打开。
- 401、非origin_denied的403、session-changed 或 404 后撤销旧查询数据；后续网络失败不能重新显示已拒绝访问的内容，直到再次成功授权读取。复合读取中已知身份/权限拒绝优先于其他支路的普通故障。
- 401/session-changed 交给已有控制台认证恢复；工单、附件及意图均绑定原账号，不能在新账号下继续旧操作。
- 所有工单请求 no-store、禁止重定向、使用有限超时。只转发请求实际带有的 Origin，不伪造；浏览器写操作经过现有严格同源校验。
- 上传只接受 PNG/JPEG/WebP 原始二进制，输入最多 5 MiB。后端负责完整解码、像素/动画限制和重写。前端不发送 multipart、URL 或 base64。
- 下载通过鉴权 fetch 有界读取后得到 Blob，超限或取消时停止流，创建临时 object URL；不将令牌或公开存储地址写入 URL。预览关闭/卸载及过期异步结果均撤销 URL。未提交且确定未绑定的截图移除时 DELETE；结果不明时不删除可能已绑定的附件。
- 明确映射无权、404、敏感凭据、引用失效、附件失效、冲突、429 和停用错误；正文使用普通文本节点。
- 新建及回复表单把输入校验错误放在对应字段下方，关联描述文本并标记无效状态；截图上传错误留在截图区域，提交与恢复错误保留表单级反馈。
- 截图上传使用 [shadcn Base UI Attachment](https://ui.shadcn.com/docs/components/base/attachment) 的附件卡片组合，展示文件名、大小与上传状态。卡片打开鉴权预览弹窗，移除按钮独立操作；弹窗支持 Escape、焦点约束及关闭后焦点恢复。上传数量、格式、大小、原始二进制传输和幂等恢复规则沿用上游契约。

## 影响面及发布顺序

增加 support 客户端/服务端公共入口并同步架构检查。扩展控制台入口与测试装置；不修改首页视觉、认证令牌格式、钱包、支付、数据库或网关配置。

消息规则使用无编号的固定资源。CMS 在现有当前配置中接受可选 support，客户端不传递或比较消息版本；不复制既有消息形成新版本。工单文案缺失或格式错误时界面显示对应消息键并在控制台警告，入口和业务请求继续按 Core 权限及能力工作。已有站点仅显式补缺，不自动初始化语言或覆盖编辑。发布正式文案仍需在 CMS 补齐相应语言的 support 消息，发布验证见 [VALIDATION](VALIDATION.md)。

## 验证

服务测试验证 HTTP/DTO、Origin、白名单、禁用能力、精确筛选、Unicode 边界、引用、幂等及版本；组件测试验证冻结重试、错误反馈、账号作用域和附件清理；浏览器装置覆盖用户/管理闭环、外人不可读、截图与窄屏 RTL。运行仓库 lint、typecheck、build、test，以及 support 定向 E2E。全仓原有在途变更造成的失败单独记录，不修改门禁。
