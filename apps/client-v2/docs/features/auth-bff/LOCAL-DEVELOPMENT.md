# 本地认证开发

使用 Bun 1.4.3，从 .env.example 创建忽略的 .env.local。统一后端设置 ONEASTER_API_ORIGIN=https://api.oneaster.ai、本站 ONEASTER_APP_ORIGIN、独立随机 ONEASTER_SESSION_KEYS 及 ONEASTER_CLIENT_IP_HEADER=x-oneaster-client-ip。ONEASTER_LOGIN_PROXY_TOKEN 必须从受控服务端配置取与 Core 的 CORE_LOGIN_PROXY_TOKEN 相同值；长度32–128，只允许字母、数字、下划线和连字符，不使用测试秘密。

bun run dev 会启动可信代理，并把 Next 固定绑定到 IPv6 回环地址 [::1]:9090；代理使用 IPv4 或局域网地址上的相同端口 9090。默认浏览器入口为 http://127.0.0.1:9090；浏览器须使用与配置完全一致的 Origin。代理覆盖客户端 IP 头，不能把 Next 内部端口直接公开。

本站在局域网使用 HTTPS 时配置 ONEASTER_DEV_TLS_KEY 与 ONEASTER_DEV_TLS_CERT，并让访问设备信任证书；回环 HTTP 开发可留空。会话密钥为 kid:base64url，每项解码32字节，最多三项，不复用测试密钥、不入库。

Core 密码注册由真实站点能力决定，成功后跳转登录；邮箱链接模式尚未接入。登录成功后验证本人身份和期限；会话到期重新登录。Core 负责账号权限与撤销，前端不调用管理接口。

BFF 在登录和注册请求中写入服务端代理凭据与已校验客户端单 IP，不接受浏览器自报代理凭据。统一网关必须按受控代理配置处理认证来源；本机部署统一设置 ONEASTER_API_ORIGIN 为支持全部所需接口及可信代理协议的 Core 或网关入口，不能只发送 X-Forwarded-For；存量 Key 记录恢复还需支持 /core/internal/v1/...。普通状态、本人、退出及控制台请求不携带登录代理凭据。Core 连接必须使用 TLS 或受限本机回环网络，Next 内部端口也不得直接公开。真实回归从忽略文件进程内读取现有账号凭据，不将密码、Bearer、Key 秘密写入仓库、日志或截图，不发起付费推理或支付。

更改 Origin、会话密钥或代理设置后重新启动开发入口。配置错误、上游故障或非法响应应显示错误，不能回退演示登录。
