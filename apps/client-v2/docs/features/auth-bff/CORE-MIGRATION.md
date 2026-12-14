# Core 认证协议迁移记录

2026-10-23：联调入口切换为 https://api.oneaster.ai，Core 0.18.0 的 registration 接受 invitation、password、email_verification，独立的 password_login_enabled 必须为布尔值。状态解析和服务端登录均尊重该开关，不将注册模式当作现有账户登录限制。缺失或错型能力字段返回 invalid-response，不再假设登录开启。注册合同与旧表单校验不同，由独立任务接入，本次不启用旧注册或验证码流程。登录仍经 /me 核对身份与 issuer 后保存密封 HttpOnly cookie。

2026-10-23：运行服务为独立 Core 0.13.0，原 New API /api/status 与 /api/user/* 在统一入口返回404。认证迁移为 /core/v1/status、auth/login、me、auth/logout；不保留旧路径或环境变量别名。

配置 NEW_API_URL 改为 ONEASTER_API_ORIGIN。旧 access/refresh/sid Cookie 与新版单会话结构不兼容，部署后旧会话需重新登录；不存在可供迁移的本站会话数据库。旧密码加密公钥与 refresh 实现、旧远程协议用例已按 Core 目标迁移。客户端安全用户 ID 从数字改为十进制字符串，避免64位编号丢失精度。

用户裁决：注册先不动，不改提示。保留注册表单，不通过管理端创建账号伪装注册。Core 当前不提供公开注册和支付订单，分别由后端后续能力负责。
