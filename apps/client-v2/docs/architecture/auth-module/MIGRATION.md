# 认证模块迁移

状态：已核销。范围：单一认证模块，设计、实施和迁移验收合并记录。

## 1 设计基线与裁决

- 用户裁决：认证迁入src/modules/auth；全部其他业务模块的目录统一见[目录迁移](../module-directory/MIGRATION.md)。
- 用户裁决：模块内平铺，不建立ui/model/domain/server目录；服务端运行时使用.server.ts后缀。
- 用户裁决：Hook声明明确返回类型，逐项公开实际使用字段；不透传内部运行时。不commit、push或提交PR，改动交由用户提交。
- index.ts保留客户端入口，server.ts保留三个Next服务端适配入口；server.ts与每个运行时.server.ts显式server-only。auth-server-types.ts保持纯类型。
- HTTP/DTO、Actions、Cookie、配置、四态与错误、刷新/退出、注册不自动登录、十二语言、可访问性与路由保持。AuthFormView只收敛UI接口，verification通过独立纯投影函数getAuthVerificationView选择字段；保留内部同步锁、生命周期及setter引用。
- 不建立旧路径别名，不改变其他业务、首页视觉或依赖版本。权限与撤销仍归后端。
- 每Provider最多一个刷新定时器、一个BroadcastChannel及一组可见性监听；不新增请求、定时器、持久化，Hook投影为常量时间。

## 2 审计结论与实施

47个客户端根实现、28个服务端文件、34个测试/辅助文件、13个消息文件及服务端入口，共123个文件已逐文件审计。两份独立只读审计未发现必须改变行为的确定bug。

- 正确性：保留故障与匿名区分、重复Cookie拒绝、有效refresh401才退出、验证码编辑及挂载代次。
- 契约：快照读取不刷新或写Cookie；Next请求上下文异常在通用catch之外传播；密码不trim，Unicode按码点校验。
- 质量缺口C1：useAuthForm展开内部state并透传verification/turnstile；定义AuthFormView逐项投影，隐藏mounted/submitting及内部操作。
- 依赖缺口C2：现有边界仅保护features，统一到modules并拒绝所有旧features路径；保留其他功能规则，保护私有导入、同语种例外及服务端隔离。
- 测试适配：保留happy-dom构造Response后append Set-Cookie，不更换环境或旧断言。
- 重复清单：未确认需要本波提取的新重复；HTTP、锁及生命周期按原样迁移。

实施顺序：认证模块路径与边界一次原样迁移是最小可运行单元，迁移后删除全部旧文件；按实际解析目标更新引用、mock、i18n和阈值。先跑原纯函数与认证契约测试，再四门和一条登录浏览器旅程，验证迁移流程。之后独立收敛AuthFormView、补门禁回归，最终四门、相关浏览器旅程及独立行为对照。全过程不建立旧路径转发入口。

AuthFormView根白名单：username、password、pending、setUsername、setPassword、enabled、securityReady、emailRequired、fieldsDisabled、submitDisabled、visibleError、clearError、submit、verification、turnstile。verification仅email、verificationCode、pending、seconds、sent、setEmail、setVerificationCode、send；turnstile仅resetKey、setToken。内部mounted/submitting/error/setPending/setError、verification的error/clearError/isPending及turnstile的token/reset均不透传。setToken直接引用原生setter，不本波重写verification的回调稳定性。

## 3 逐文件迁移裁决

| 原文件 | 目标文件 | 裁决 | 审计 |
| --- | --- | --- | --- |
| `src/features/auth/__test__/auth-account-menu.test.tsx` | `src/modules/auth/__test__/auth-account-menu.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-channel-fixture.ts` | `src/modules/auth/__test__/auth-channel-fixture.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-controller-fixture.ts` | `src/modules/auth/__test__/auth-controller-fixture.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-error-message.test.tsx` | `src/modules/auth/__test__/auth-error-message.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-form-turnstile.test.tsx` | `src/modules/auth/__test__/auth-form-turnstile.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-form-verification.test.tsx` | `src/modules/auth/__test__/auth-form-verification.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-form.test.tsx` | `src/modules/auth/__test__/auth-form.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-mutation-race.test.ts` | `src/modules/auth/__test__/auth-mutation-race.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-page.test.tsx` | `src/modules/auth/__test__/auth-page.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-provider.test.tsx` | `src/modules/auth/__test__/auth-provider.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-session-status.test.tsx` | `src/modules/auth/__test__/auth-session-status.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-test-provider.tsx` | `src/modules/auth/__test__/auth-test-provider.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-text-field.test.tsx` | `src/modules/auth/__test__/auth-text-field.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-turnstile-field.test.tsx` | `src/modules/auth/__test__/auth-turnstile-field.test.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-turnstile-test-fixtures.ts` | `src/modules/auth/__test__/auth-turnstile-test-fixtures.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/auth-ui-test-fixtures.ts` | `src/modules/auth/__test__/auth-ui-test-fixtures.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/call-auth-action.test.ts` | `src/modules/auth/__test__/call-auth-action.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/create-account-auth-view.ts` | `src/modules/auth/__test__/create-account-auth-view.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/create-auth-controller.test.ts` | `src/modules/auth/__test__/create-auth-controller.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/get-auth-return-to.test.ts` | `src/modules/auth/__test__/get-auth-return-to.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/is-auth-field-valid.test.ts` | `src/modules/auth/__test__/is-auth-field-valid.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/request-auth-lock.test.ts` | `src/modules/auth/__test__/request-auth-lock.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/__test__/use-auth-verification.test.ts` | `src/modules/auth/__test__/use-auth-verification.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/apply-auth-restoration.ts` | `src/modules/auth/apply-auth-restoration.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/apply-auth-verification-result.ts` | `src/modules/auth/apply-auth-verification-result.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-account-menu.tsx` | `src/modules/auth/auth-account-menu.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-actions-port.ts` | `src/modules/auth/auth-actions-port.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-context.ts` | `src/modules/auth/auth-context.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-contract.ts` | `src/modules/auth/auth-contract.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-controller-options.ts` | `src/modules/auth/auth-controller-options.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-error-message.tsx` | `src/modules/auth/auth-error-message.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-form.tsx` | `src/modules/auth/auth-form.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-page.tsx` | `src/modules/auth/auth-page.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-password-field.tsx` | `src/modules/auth/auth-password-field.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-provider.tsx` | `src/modules/auth/auth-provider.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-session-status.tsx` | `src/modules/auth/auth-session-status.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-showcase.tsx` | `src/modules/auth/auth-showcase.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-text-field.tsx` | `src/modules/auth/auth-text-field.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-turnstile-field.tsx` | `src/modules/auth/auth-turnstile-field.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-turnstile-types.ts` | `src/modules/auth/auth-turnstile-types.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-types.ts` | `src/modules/auth/auth-types.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-verification-fields.tsx` | `src/modules/auth/auth-verification-fields.tsx` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-verification-types.ts` | `src/modules/auth/auth-verification-types.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/auth-view.ts` | `src/modules/auth/auth-view.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/call-auth-action.ts` | `src/modules/auth/call-auth-action.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/create-auth-attachment.ts` | `src/modules/auth/create-auth-attachment.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/create-auth-channel.ts` | `src/modules/auth/create-auth-channel.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/create-auth-controller-context.ts` | `src/modules/auth/create-auth-controller-context.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/create-auth-controller.ts` | `src/modules/auth/create-auth-controller.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/create-auth-restoration.ts` | `src/modules/auth/create-auth-restoration.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/create-auth-store.ts` | `src/modules/auth/create-auth-store.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/create-auth-synchronization.ts` | `src/modules/auth/create-auth-synchronization.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/create-auth-turnstile-widget.ts` | `src/modules/auth/create-auth-turnstile-widget.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/get-aborted-auth-result.ts` | `src/modules/auth/get-aborted-auth-result.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/get-auth-return-to.ts` | `src/modules/auth/get-auth-return-to.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/get-auth-turnstile-options.ts` | `src/modules/auth/get-auth-turnstile-options.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/index.ts` | `src/modules/auth/index.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/is-auth-field-valid.ts` | `src/modules/auth/is-auth-field-valid.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/ar.json` | `src/modules/auth/messages/ar.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/de.json` | `src/modules/auth/messages/de.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/en.json` | `src/modules/auth/messages/en.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/es.json` | `src/modules/auth/messages/es.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/fr.json` | `src/modules/auth/messages/fr.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/id.json` | `src/modules/auth/messages/id.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/index.ts` | `src/modules/auth/messages/index.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/ja.json` | `src/modules/auth/messages/ja.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/ko.json` | `src/modules/auth/messages/ko.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/pt.json` | `src/modules/auth/messages/pt.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/ru.json` | `src/modules/auth/messages/ru.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/zh-TW.json` | `src/modules/auth/messages/zh-TW.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/messages/zh.json` | `src/modules/auth/messages/zh.json` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/request-auth-lock.ts` | `src/modules/auth/request-auth-lock.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/run-auth-mutation.ts` | `src/modules/auth/run-auth-mutation.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/schedule-auth-restoration.ts` | `src/modules/auth/schedule-auth-restoration.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/send-auth-verification-request.ts` | `src/modules/auth/send-auth-verification-request.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/auth-fixtures.ts` | `src/modules/auth/__test__/auth-fixtures.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/create-auth-request.test.ts` | `src/modules/auth/__test__/create-auth-request.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/create-auth-service.test.ts` | `src/modules/auth/__test__/create-auth-service.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/create-auth-session-operations.test.ts` | `src/modules/auth/__test__/create-auth-session-operations.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/create-next-auth-cookie-jar.test.ts` | `src/modules/auth/__test__/create-next-auth-cookie-jar.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/create-session-cookie.test.ts` | `src/modules/auth/__test__/create-session-cookie.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/encrypt-login-password.test.ts` | `src/modules/auth/__test__/encrypt-login-password.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/next-auth-adapters.test.ts` | `src/modules/auth/__test__/next-auth-adapters.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/parse-auth-bundle.test.ts` | `src/modules/auth/__test__/parse-auth-bundle.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/read-auth-config.test.ts` | `src/modules/auth/__test__/read-auth-config.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/__test__/validate-auth-input.test.ts` | `src/modules/auth/__test__/validate-auth-input.server.test.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/auth-server-types.ts` | `src/modules/auth/auth-server-types.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/auth-value-guards.ts` | `src/modules/auth/auth-value-guards.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/create-auth-request.ts` | `src/modules/auth/create-auth-request.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/create-auth-service.ts` | `src/modules/auth/create-auth-service.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/create-auth-session-operations.ts` | `src/modules/auth/create-auth-session-operations.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/create-next-auth-cookie-jar.ts` | `src/modules/auth/create-next-auth-cookie-jar.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/create-session-cookie.ts` | `src/modules/auth/create-session-cookie.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/create-unavailable-auth-service.ts` | `src/modules/auth/create-unavailable-auth-service.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/encrypt-login-password.ts` | `src/modules/auth/encrypt-login-password.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/get-auth-snapshot.ts` | `src/modules/auth/get-auth-snapshot.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/login-auth-user.ts` | `src/modules/auth/login-auth-user.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/logout-auth-session.ts` | `src/modules/auth/logout-auth-session.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/next-auth-context.ts` | `src/modules/auth/next-auth-context.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/parse-auth-bundle.ts` | `src/modules/auth/parse-auth-bundle.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/prepare-auth-request.ts` | `src/modules/auth/prepare-auth-request.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/public-auth-session.ts` | `src/modules/auth/public-auth-session.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/read-auth-body.ts` | `src/modules/auth/read-auth-body.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/read-auth-config.ts` | `src/modules/auth/read-auth-config.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/read-auth-error.ts` | `src/modules/auth/read-auth-error.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/read-auth-status.ts` | `src/modules/auth/read-auth-status.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/read-next-auth-snapshot.ts` | `src/modules/auth/read-next-auth-snapshot.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/read-next-auth-status.ts` | `src/modules/auth/read-next-auth-status.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/refresh-auth-session.ts` | `src/modules/auth/refresh-auth-session.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/register-auth-user.ts` | `src/modules/auth/register-auth-user.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/restore-auth-session.ts` | `src/modules/auth/restore-auth-session.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/run-next-auth-action.ts` | `src/modules/auth/run-next-auth-action.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/send-auth-verification.ts` | `src/modules/auth/send-auth-verification.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server/validate-auth-input.ts` | `src/modules/auth/validate-auth-input.server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/server.ts` | `src/modules/auth/server.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/submit-auth-form.ts` | `src/modules/auth/submit-auth-form.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/use-auth-cooldown.ts` | `src/modules/auth/use-auth-cooldown.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/use-auth-error-focus.ts` | `src/modules/auth/use-auth-error-focus.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/use-auth-form-state.ts` | `src/modules/auth/use-auth-form-state.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/use-auth-form.ts` | `src/modules/auth/use-auth-form.ts` | 重构UI接口（C1） | 已审计 |
| `src/features/auth/use-auth-turnstile-state.ts` | `src/modules/auth/use-auth-turnstile-state.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/use-auth-verification.ts` | `src/modules/auth/use-auth-verification.ts` | 复制并修正路径/边界 | 已审计 |
| `src/features/auth/use-auth.ts` | `src/modules/auth/use-auth.ts` | 复制并修正路径/边界 | 已审计 |

## 4 测试迁移矩阵与行为口径

既有认证单元测试27文件、177用例，全部移植，无删除或跳过；其他功能测试保留。

| 原测试 | 目标测试 | 用例数 | 动作 |
| --- | --- | --- | --- |
| `src/features/auth/__test__/auth-account-menu.test.tsx` | `src/modules/auth/__test__/auth-account-menu.test.tsx` | 4 | 原断言移植 |
| `src/features/auth/__test__/auth-error-message.test.tsx` | `src/modules/auth/__test__/auth-error-message.test.tsx` | 3 | 原断言移植 |
| `src/features/auth/__test__/auth-form-turnstile.test.tsx` | `src/modules/auth/__test__/auth-form-turnstile.test.tsx` | 6 | 原断言移植 |
| `src/features/auth/__test__/auth-form-verification.test.tsx` | `src/modules/auth/__test__/auth-form-verification.test.tsx` | 6 | 原断言移植 |
| `src/features/auth/__test__/auth-form.test.tsx` | `src/modules/auth/__test__/auth-form.test.tsx` | 14 | 原断言移植 |
| `src/features/auth/__test__/auth-mutation-race.test.ts` | `src/modules/auth/__test__/auth-mutation-race.test.ts` | 2 | 原断言移植 |
| `src/features/auth/__test__/auth-page.test.tsx` | `src/modules/auth/__test__/auth-page.test.tsx` | 5 | 原断言移植 |
| `src/features/auth/__test__/auth-provider.test.tsx` | `src/modules/auth/__test__/auth-provider.test.tsx` | 6 | 原断言移植 |
| `src/features/auth/__test__/auth-session-status.test.tsx` | `src/modules/auth/__test__/auth-session-status.test.tsx` | 2 | 原断言移植 |
| `src/features/auth/__test__/auth-text-field.test.tsx` | `src/modules/auth/__test__/auth-text-field.test.tsx` | 2 | 原断言移植 |
| `src/features/auth/__test__/auth-turnstile-field.test.tsx` | `src/modules/auth/__test__/auth-turnstile-field.test.tsx` | 10 | 原断言移植 |
| `src/features/auth/__test__/call-auth-action.test.ts` | `src/modules/auth/__test__/call-auth-action.test.ts` | 2 | 原断言移植 |
| `src/features/auth/__test__/create-auth-controller.test.ts` | `src/modules/auth/__test__/create-auth-controller.test.ts` | 17 | 原断言移植 |
| `src/features/auth/__test__/get-auth-return-to.test.ts` | `src/modules/auth/__test__/get-auth-return-to.test.ts` | 2 | 原断言移植 |
| `src/features/auth/__test__/is-auth-field-valid.test.ts` | `src/modules/auth/__test__/is-auth-field-valid.test.ts` | 2 | 原断言移植 |
| `src/features/auth/__test__/request-auth-lock.test.ts` | `src/modules/auth/__test__/request-auth-lock.test.ts` | 6 | 原断言移植 |
| `src/features/auth/__test__/use-auth-verification.test.ts` | `src/modules/auth/__test__/use-auth-verification.test.ts` | 9 | 原断言移植 |
| `src/features/auth/server/__test__/create-auth-request.test.ts` | `src/modules/auth/__test__/create-auth-request.server.test.ts` | 5 | 原断言移植 |
| `src/features/auth/server/__test__/create-auth-service.test.ts` | `src/modules/auth/__test__/create-auth-service.server.test.ts` | 13 | 原断言移植 |
| `src/features/auth/server/__test__/create-auth-session-operations.test.ts` | `src/modules/auth/__test__/create-auth-session-operations.server.test.ts` | 25 | 原断言移植 |
| `src/features/auth/server/__test__/create-next-auth-cookie-jar.test.ts` | `src/modules/auth/__test__/create-next-auth-cookie-jar.server.test.ts` | 3 | 原断言移植 |
| `src/features/auth/server/__test__/create-session-cookie.test.ts` | `src/modules/auth/__test__/create-session-cookie.server.test.ts` | 6 | 原断言移植 |
| `src/features/auth/server/__test__/encrypt-login-password.test.ts` | `src/modules/auth/__test__/encrypt-login-password.server.test.ts` | 3 | 原断言移植 |
| `src/features/auth/server/__test__/next-auth-adapters.test.ts` | `src/modules/auth/__test__/next-auth-adapters.server.test.ts` | 9 | 原断言移植 |
| `src/features/auth/server/__test__/parse-auth-bundle.test.ts` | `src/modules/auth/__test__/parse-auth-bundle.server.test.ts` | 6 | 原断言移植 |
| `src/features/auth/server/__test__/read-auth-config.test.ts` | `src/modules/auth/__test__/read-auth-config.server.test.ts` | 2 | 原断言移植 |
| `src/features/auth/server/__test__/validate-auth-input.test.ts` | `src/modules/auth/__test__/validate-auth-input.server.test.ts` | 7 | 原断言移植 |

- 新增UI Hook根/verification/turnstile精确公开键及setter引用稳定回归；同步锁、mounted/revision、密码及验证码清理保持。
- 新增架构回归：modules公开/私有入口、同模块内部、跨模块私有入口及旧路径拒绝、十二语种JSON例外、客户端runtime不触达服务端或Node、服务端marker完整。
- 客户端glob为src/modules/auth/!(server|*.server).{ts,tsx}，服务端glob为src/modules/auth/{server,*.server}.ts，server.ts归服务端；两组独立保留语句/行/函数90%、分支85%，须非空、互斥并覆盖所有生产根文件。测试fixture不计生产marker或覆盖率分组。
- 四门为lint、typecheck、build、test，保留开发与生产各2条smoke。
- 浏览器沿用auth-bff、auth-isolation、auth、header、console-entry、console六文件34旅程；消息迁移额外执行locales，断言不削弱。
- 本地HTTPS替身只替换网络对端，Cookie/Actions/Flight装配保持；不操作真实账号或付费接口，真实上游验证不属于目录迁移。

## 5 路径与API对照

| 调用 | 目标 | 行为 |
| --- | --- | --- |
| features/auth | modules/auth | 公开UI、AuthView与Hook保持 |
| features/auth/server | modules/auth/server | 三个Next适配入口保持 |
| auth/server/*.ts | auth/*.server.ts | 原签名、协议、错误、副作用保持 |
| useAuthForm推断返回 | useAuthForm(): AuthFormView | 隐藏UI不用的refs与内部状态，交互保持 |

## 6 回滚与协调

没有数据库、HTTP契约或用户数据迁移。若用户需要回滚，按清单逆向恢复路径和引用，并恢复明确列出的Hook接口、架构及阈值改动；不执行stash、reset或整工作区回滚。改动保持未提交，用户自行提交。AGENTS.md已有React规则完整保留，同步全部模块目录说明；测试自动生成的Next块单独清理。

## 7 验收

- [x] 全部123文件有唯一目标，既有用例、消息无丢失，旧认证路径不存在。
- [x] AuthFormView明确且最小，AuthView保持，内部锁与setter身份保持。
- [x] 私有入口、服务端隔离、locale及覆盖率分组受门禁约束。
- [x] 四门和相关浏览器回归通过，独立行为对照无遗留。
- [x] 记录实际用例数与覆盖率，用户在途改动保留，无commit/push。


## 8 实测核销

原123文件迁移独立对照完成，客户端与服务端协议、副作用和旧断言保持；AuthFormView新增2条接口与真实提交回归，原177条认证用例全部保留。全部11个客户端入口依赖图无服务端或Node泄漏，28个生产服务端入口具有server-only标记。覆盖率两组保持原阈值，实际匹配非空、互斥且完整。

认证收口曾通过110文件951用例与7文件61条浏览器旅程；全目录统一后通过111文件961用例及138条受影响浏览器旅程，lint/typecheck/build/test和开发/生产各2条冒烟均通过。全仓覆盖率语句92.36%、分支88.17%、函数89.72%、行94.32%；完整迁移数字与浏览器装置适配见[目录迁移](../module-directory/MIGRATION.md)。

独立审查无遗留问题；未提交或推送，保留用户在途修改。
