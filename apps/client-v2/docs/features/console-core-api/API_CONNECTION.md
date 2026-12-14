# API 接入地址

API 密钥页在标题与密钥列表之间展示接入地址卡片。OpenAI API 与 Anthropic（Claude）API 同时展示各自的协议名称、可选择的只读 Base URL 和复制按钮。文档入口使用当前语言的 docs.oneaster.ai 地址。桌面有足够空间时，两个协议并排展示。空间不足时，地址自动换行，始终完整显示并保持 LTR 阅读方向。团队密钥页在团队名称旁显示状态徽标。「创建 API 密钥」位于页头操作区，简体中文界面显示在右上角。

## 地址与配置

服务端在已认证的密钥页读取运行时 `ONEASTER_PUBLIC_API_ORIGIN`，只向客户端传递校验后的公开 Origin。它与供 BFF 使用的 `ONEASTER_API_ORIGIN` 独立，不能从内部 Origin、请求 Host 或本站地址推导。未配置、空值或无效配置时，卡片显示不可用提示，不提供示例地址或复制按钮，密钥管理仍可使用。

公开配置只接受不带路径、查询、片段及凭据的 HTTPS Origin；非生产环境还允许本机回环 HTTP。地址末尾的 `/` 规范化为无尾斜杠的 Origin。

| 协议 | Base URL | 依据 |
| --- | --- | --- |
| OpenAI 兼容 | `{公开 Origin}/v1` | Core 的 `/v1/chat/completions` 与 `/v1/responses` 路由 |
| Anthropic（Claude）兼容 | `{公开 Origin}` | Anthropic SDK 自行追加 `/v1`，Core 提供 `/v1/messages` |

路径已与配套后端 `backend/core/internal/core/server.go` 和 `docs/core-model-discovery-sdk.md` 核对。OneAster 公开服务配置为 `https://api.oneaster.ai` 时，用户复制的两个值分别为 `https://api.oneaster.ai/v1` 和 `https://api.oneaster.ai`。

复制复用 `copyText` 和现有 Toast。剪贴板成功才显示成功反馈；拒绝或不支持时提示手动复制。离开页面、配置变化或发起更新的复制操作后，旧操作不能追加过时反馈。不持久化地址、密钥或复制状态，不发起模型请求。

## 影响面

- 前端入口：密钥页装配公开配置，卡片在密钥列表加载失败时仍可使用；其他控制台页面与密钥创建弹窗不变。
- 公共入口：`console/keys/server` 显式导出配置读取函数；客户端入口不引用服务端运行时。
- HTTP/DTO 与持久化：不新增 Core 接口，不修改密钥 DTO、权限、存储与账务。
- 国际化：使用 new-cms 发布的 `oneaster-ui.v11`，复用 `cmsModel.apiDocumentation`、`cmsModel.readDocs`、`cmsModel.copied`、`cmsModel.copyFailed`、`docs.copy` 及 `site.contentFeedback.unavailableDescription`。协议品牌和 HTTP 路径为技术标识，不新增文案键或消息版本；本地资源仅用于测试。
- 发布配置：环境示例及部署校验支持 `ONEASTER_PUBLIC_API_ORIGIN`，构建不固定该值。

## 验证与发布

单测覆盖协议地址差异、配置拒绝、逐项复制、失败反馈、晚到结果、卸载与配置变化、CMS 文案和文档语言。浏览器回归覆盖真实剪贴板、桌面、窄屏与 RTL 展示。完整门禁使用项目既有 lint、typecheck、build 和 test；覆盖率按实际配置报告。配置、国际化契约与复制生命周期需独立只读审查。

运行前确保配置的真实 CMS 服务支持 v11，并设置与本环境 Core 对应的公开 API Origin。前端只读取 v11，不增加本地文案回退。接入地址功能不要求修改 CMS 服务或初始化新的消息。本次不执行生产 CMS 修改、付费调用或部署。
