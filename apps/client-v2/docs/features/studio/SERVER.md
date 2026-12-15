# Studio 服务端消费实现

本文描述 Core 扩展服务的既有 API。文本在线试用客户端使用 [OpenAI SDK 流式对话](../studio-streaming.md)；客户端生成不再通过插件运行写入或轮询，既有插件历史仍可只读恢复。

状态：实现完成，待独立审查与整合验收。级别：中。依赖 [总体设计](./DESIGN.md) 与 [客户端设计](../studio-client/DESIGN.md)。本切片只消费已冻结 StudioClient，不改认证、App 路由、供应商或账务。

服务接口为 createStudioService(access, fetcher?)，每个方法接受 expectedOwnerId、expectedIssuer 与 AbortSignal，返回 AuthResult。access 由认证装配注入当前用户字符串 ID、认证 Core issuer、普通用户 accessToken、可信 upstreamUrl 和 timeoutMs，不读取环境变量或接收浏览器 user_id。每次操作在任何网络调用前校验 owner 与 issuer；两个 issuer 都必须为合法 UUID 且原样相等，缺失、非法或错配返回 session-changed。请求/响应采用显式投影，无原始上游 message、stack、SELECT *、请求哈希或秘密。

固定操作只使用本人 active Key 搜索、公共型号详情、所选 Key 允许列表、Studio 创建/详情/当前模型历史。CMS modelId 必须精确匹配 Core 公共 ID。公共详情404与真实允许列表未命中为 null；其余错误保持失败。价格固定 CREDITS、10000单位/积分；金额和 total 保留十进制字符串，Key ID限制在后端 Node 安全整数范围。

单次传输响应最多8MiB，实际snake_case提交正文最多256KiB；timeoutMs为1..60000ms，覆盖等待响应头及响应体。外部取消、超时与并行组合失败均取消传输、计时器、监听和读取器；不依赖fetcher一定响应abort。只允许HTTP loopback或HTTPS Origin，固定路径，不跟随重定向，不转发浏览器Cookie、身份声明或服务Token。catch首先保留Next框架控制流，再归一化应用错误。httpStatus仅来自可信HTTP响应，Retry-After只接收合法有限秒数。

parseStudioIntent校验封闭camel DTO，转换maxTokens并保留文本空白；parseStudioHttpQuery校验keys/models/history/run的窄查询，不接任意路径。两者返回AuthResult，仅接受普通对象而非 URLSearchParams，路由先单独处理 owner/issuer，并在转换查询前拒绝重复参数。UUID/Key/型号/分页/消息数量/温度/字节预算均验证，不自动重发。详情与历史绑定请求资源；仅详情读取input/partial/output。stream{text}和非stream choices[0].message.content归一为outputText。实时Core账务与插件执行状态独立，not-recorded/unavailable不是零金额。

测试口径先行：五方法 owner/issuer 错配零请求，包含相同用户 ID 跨 Core、缺失或非法 issuer；当前owner×Key/run/history隔离；原始secret/user_id/hash/message不泄漏；404与真实故障区分；分页/重复/错误模型/超安全整数；两个输出形状及账务组合；POST一次及snake精确字段；HTTP状态和Retry-After；2xx非法envelope；UTF8/JSON/上限/重定向；响应头与流超时；外部取消与迟到响应；并行失败取消；Next动态控制流穿透。Root负责跨进程BFF/UI旅程和整仓最终四门，服务切片先做定向测试、覆盖率、类型和0错误0警告检查，再交独立审查。

本切片验证基于独立工作树快照，未包含后续 App BFF 和真实 Studio UI 装配。`bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 均通过；单测为 149 文件、1656 用例，开发与生产浏览器冒烟各 2 用例通过。服务切片 4 个测试文件、124 用例；7 个运行时文件覆盖率为 statements 95.95%、branches 94.50%、functions 97.72%、lines 99.01%，每文件均满足 90/85/90/90。当前配置原有 16 组覆盖率门禁通过；新增服务范围的显式门禁由根集成。整仓实际覆盖率分别为 92.25%、90.00%、89.99%、94.33%，不以局部覆盖率代表整仓阈值。

先红后绿证据包括：相同用户 ID 跨 Core issuer 的 5 个方法、缺失或非法 issuer 的闭合拒绝，以及 completed 无持久输出和午夜 24 点时间戳的错误成功投影。新增身份约束不保留单 ID 授权分支。真实认证、真实账务和供应商完成结果须由整合后的跨进程旅程单独验收。
