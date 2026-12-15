# 密码注册与邮箱验证

注册页使用 `ONEASTER_API_ORIGIN` 下的原生网关接口。页面通过同源 BFF 读取能力和发送验证码，通过现有 Server Action 提交注册。

| 网关能力 | 可观察行为 |
| --- | --- |
| `register_enabled` 或 `password_register_enabled` 关闭 | 禁止密码注册及发送验证码 |
| `email_verification=false` | 只提交用户名和密码 |
| `email_verification=true` | 密码注册同时要求邮箱和验证码 |
| 能力缺失、类型错误或接口失败 | 显示错误并提供重试 |
| `turnstile_check=true` | 保持原生 Turnstile 能力限制，本站 Turnstile 仍按其独立配置校验注册提交 |

`GET /api/status` 是能力的权威来源。认证状态将 `email_verification` 建模为必填布尔字段 `emailVerificationRequired`。发码和提交均重读能力。表单提交的邮箱验证模式与服务端读到的模式不一致时，刷新能力并保留用户名和密码，由用户按最新表单重新提交。

浏览器向同源 `POST /api/auth/register/email-code` 发送 `{email}`。Route Handler 检查 Origin、请求体和请求预算，复用认证服务配置的可信客户端 IP，由 Next.js 向 `GET /api/verification?email=…` 发请求。邮箱去除首尾空白，长度不超过 50 个字符。客户端只转换 ASCII 大写字母，网关负责完整的邮箱规范化。邮箱策略、占用检查和 IP 限流由网关执行。查询参数只在服务端转发。包含验证码、密码及完整邮箱的请求信息不得进入浏览器存储或客户端日志。

发码成功后，同一邮箱需等待 60 秒才能重新发送。按钮显示剩余秒数，倒计时结束后恢复可用。收到 HTTP 429 时采用服务端指定的等待时间，未指定时等待 60 秒。切换邮箱清空验证码与发信成功状态，取消请求并丢弃迟到结果。网关按邮箱和注册用途检查验证码，默认有效期 10 分钟，重发替换旧码。取消请求或超时后的发信结果可能不确定，重试由用户触发。

`POST /api/user/register` 在未启用邮箱验证时提交 `{username,password}`，启用时增加 `email` 和 `verification_code`。用户名校验为 1–20 个字符，首尾无空白，密码为 8–128 个字符并原样传输。验证码在提交前去除首尾空白并转小写，格式为六位十六进制字符。两条接口同时判定 HTTP 状态和 JSON `success`，已知错误映射为本地化提示。注册成功后记住用户名并转到现有登录入口。注册超时或网络中断时，可先尝试登录确认结果。

新文案由 new-cms 提供。上线前通过公开 interface 回读实际启用语言，并确认网关和入口代理发码日志已脱敏。隔离环境先验收关闭和开启两个模式及实际邮箱绑定。发布客户端后由网关负责人开启 `EmailVerificationEnabled` 并回读能力，使用获授权的真实邮箱验证。关闭同一开关可恢复用户名与密码注册。

契约来源见 [网关邮箱验证前端对接](https://github.com/juyuanzhisuan/oneaster-gateway/blob/main/ONEASTER-EMAIL-VERIFICATION-FRONTEND.md)。
