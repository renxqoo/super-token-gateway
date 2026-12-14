# 登录与注册安全验证

登录与注册共用 Cloudflare Turnstile Managed 组件，位于密码输入框与提交按钮之间。验证期间允许填写凭据，只有取得有效 token 后才允许点击按钮或按 Enter 提交。字段校验沿用现有规则，验证通过不会自动提交。

## 配置与验证归属

本项目通过服务端环境变量配置，开发可放在 `.env` 或 `.env.local`，自定义环境文件使用 Bun 的 `--env-file` 显式加载；生产使用服务端运行环境。配置修改后重启服务。

| 配置 | 含义 |
| --- | --- |
| `TURNSTILE_ENABLED` | `true` 开启，`false` 关闭；未设置默认关闭 |
| `TURNSTILE_SITE_KEY` | Cloudflare 组件的公开 Site Key |
| `TURNSTILE_SECRET_KEY` | 同一组件的 Secret Key，仅在服务端使用 |

启用时两个密钥都必须有效配置，否则认证配置失败，不允许放行。Cloudflare 中选择 Managed 模式，将实际前端域名加入允许列表。服务端预期域名取 `ONEASTER_APP_ORIGIN`，分别校验 `login`、`register` action。开发和自动化验证使用 Cloudflare 官方测试密钥或隔离测试装置，生产不使用测试密钥。

验证归属 Next.js 服务端：浏览器将临时 token 随凭据交给现有 Server Action，认证 service 在调用登录或注册接口前向固定的 Cloudflare Siteverify 地址验证。检查 success、hostname、action，不信任客户端的按钮状态。token 不写入 Zustand、Cookie、浏览器存储或日志，也不转发给认证上游。

认证上游的 `turnstile_check` 应关闭；开启时沿用上游能力保护，密码登录与注册不可用，避免重复消费同一个 token。这一配置只保护本项目的登录、注册入口；上游自身公开入口的访问控制与风控由上游维护。

## 交互与资源管理

- 组件加载与验证期间提交按钮禁用，成功后可提交。Cloudflare 必要时提示勾选，通常自动完成。
- token 过期或交互超时立即禁用按钮，重新验证；加载或验证失败显示现有本地化反馈，并提供重试按钮。
- 字段校验在浏览器拦截时保留 token；发出提交请求后 token 视为已消费。失败保留用户名、密码及业务错误，重置组件获取新 token；成功保持按钮锁定直至跳转。
- 登录与注册切换、语言切换或配置变更后旧组件回调不能恢复旧 token。卸载时清理组件、监听和定时器；异步加载晚到时不得操作已卸载组件。
- 同一浏览器文档中的组件共享脚本加载任务、load/error 监听和 15 秒加载期限；期限从任务创建时计算，后加入的组件不延长期限。各组件独立取消订阅，最后一个等待者离开时清理加载任务并移除未完成脚本。成功、错误和超时同时结束全部等待者；失败后允许重新加载。
- Cloudflare 请求有认证超时预算，超时、网络故障、异常响应和无效 token 均拒绝本次动作，不自动重放登录或注册。页面反馈复用 CMS 的 `turnstileLabel`、`turnstileFailed`、`validation.turnstile`、`retry`，没有运行时本地文案回退。

## 影响面与验收

公共认证 DTO 增加可选 `turnstileToken`；站点状态仅在启用时包含公开 Site Key。账号、会话持久化与认证上游 HTTP body 不变。实现集中在 auth 模块，现有 Server Actions、表单和错误反馈共同使用这套契约，不增加独立认证 API。

验证覆盖：配置开关与半配置拒绝；按钮及 Enter 门禁；成功、过期、失败与重试；字段错误不消费 token；业务和网络失败重置；卸载及晚到回调清理；服务端拒绝缺失、伪造、过期、重放、错误域名和 action；成功后才允许调用上游且不泄漏 token、Secret Key。单元测试验证真实 service 与表单入口，浏览器用例验证实际页面和 Server Actions。交付执行 lint、typecheck、build、test 与受影响 E2E，并报告未配置真实密钥导致的线上验证限制。
