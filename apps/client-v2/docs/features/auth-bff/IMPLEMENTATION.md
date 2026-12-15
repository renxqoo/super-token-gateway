# 认证实现

状态：已实施。

- service/read-auth-config.server.ts 校验网关与本站 Origin、会话密钥环、可信客户端地址头、超时和可选的 Turnstile 配置。
- service/create-auth-request.server.ts 集中定义原生网关端点、超时、有界 JSON 和错误信封。
- service/create-auth-api.server.ts 映射站点能力、加密登录、密码注册、本人、续期、退出和账号安全操作。原生令牌解析校验 Bearer、Access Token、会话时间、sid 及刷新 Cookie。
- service/create-auth-service.server.ts 负责本人核实、Cookie 读写、恢复及服务端身份上下文。登录要通过本人核实才写入 Cookie。续期先保存旋转后的凭据，网络故障可用新凭据重试。
- service/next-auth-adapters.server.ts 为 Server Action 和 Route Handler 适配 Next Cookie，并保留重复 Cookie 的检测。浏览器使用同源 `POST /api/auth/restore` 恢复，读取响应的 JSON 契约和 `X-OneAster-Server-Time`。该接口的错误响应仅提供结构化字段，界面使用本地化反馈。
- store 使用实例级状态、跨标签互斥和代际校验。静默续期的退避与整段会话到期共用一个调度入口。已校准的截止时间使用单调时钟。
- 密码输入约束见 [密码注册](PASSWORD-REGISTRATION.md)。测试使用隔离的原生网关替身和 HTTPS 浏览器入口。

## GitHub 登录与注册

HTTPS 登录页和创建账户页根据网关 `GET /api/status` 的 `github_oauth` 展示 GitHub 按钮。按钮提交同源 Server Action，BFF 向 `POST /api/oauth/state` 发起 GitHub 授权，并把浏览器绑定、state 和本站返回路径保存在短期加密 Cookie。网关为符合注册条件且拥有已验证主邮箱的 GitHub 用户创建账号，并为已绑定的用户登录。

GitHub App 的 Redirect URI 为 `ONEASTER_APP_ORIGIN` 加 `/oauth/github`。这个固定 GET 回调跳过语言路由，验证 Cookie、state 和有效期，将授权结果封存到短期加密 Cookie，然后以 303 跳转到 `/<locale>/github-return`，携带由 state 哈希得到的回站标识。发起授权及完成回调使用与会话刷新相同的跨标签锁。回站页通过同源 Server Action 向网关交换授权码，再导航到站内地址。开发代理在转发到 Next.js 前移除回调 URL 的查询，避免开发日志和追踪记录授权码或 state。部署层代理的访问日志也需要过滤回调的查询参数。

若网关返回二次验证挑战，BFF 将挑战保存在独立的短期 Cookie。用户可使用验证器、备用码或网关提供的 Passkey 验证。完成登录或二次验证时，BFF 校验会话用户后写入常规加密会话 Cookie。隐式会话刷新使用与原登录 Cookie 绑定的加密刷新 Cookie，较早登录的延迟刷新响应无法替换当前登录。

网关返回 `EMAIL_ALREADY_TAKEN` 时，客户端引导用户登录原账号并前往个人资料页绑定 GitHub。绑定使用网关针对 GitHub 的操作证明；GitHub 已绑定的无密码用户可在网关提供 OAuth 验证时，通过回站流程取得设置首个密码的证明。两种操作在原会话内完成，证明仅保存在 BFF 加密 Cookie。GitHub OAuth App 的 Client Secret 配置在网关端。

回归测试使用隔离的 GitHub 与网关替身，覆盖错误浏览器、过期、拒绝、重复回调、跨标签锁、二次验证和原会话绑定。运行 `bun run test:e2e e2e/auth-github.spec.ts` 检查 HTTPS 浏览器流程。 [OWASP ASVS 5.0.0，10.1.1、10.1.2、10.2.1–10.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x19-V10-OAuth-and-OIDC.md) ｜ [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
