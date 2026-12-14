# 本地化路由、布局与 SEO 迁移

状态：本轮已完成，验收日期 2026-10-23。迁移单元：公开页面及认证入口。日期：2026-10-22。

设计：[DESIGN](./DESIGN.md)。施工图：[IMPLEMENTATION](./IMPLEMENTATION.md)。

## 行为基线与有意变更

保留所有现有页面、模型参数、文档示例、表单验证、认证取消/恢复和首页视觉。旧无语言前缀 URL 继续进入同一页面的规范语言 URL。语言切换从 Cookie 切换改为导航到同一页面的语言 URL；这是用户已确认多语言 SEO 目标的必需行为变更。显式 URL 的正文不再受 Cookie 影响。

认证 Server Actions 继续沿用现有 service 安全校验。公开布局采用 restoring 初值，在客户端复用现有 auth 恢复控制器；不再在公开服务端读取身份。认证与 console 布局承担其服务端身份快照。

## 逐文件裁决

| 原文件                                                     | 审计   | 动作                                                                |
| ---------------------------------------------------------- | ------ | ------------------------------------------------------------------- |
| `src/app/auth/__test__/auth-screen-availability.test.tsx`  | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/app/auth/__test__/auth-screen-notifications.test.tsx` | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/app/auth/__test__/auth-screen-restoration.test.tsx`   | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/app/auth/__test__/auth-screen-session.test.tsx`       | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/app/auth/__test__/auth-screen-test-fixture.ts`        | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/app/auth/__test__/auth-screen.test.tsx`               | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/app/auth/actions.ts`                                  | 已审计 | Actions 移到 app/_actions；可复用认证页面流程归 auth 模块并注入命令 |
| `src/app/auth/auth-screen.tsx`                             | 已审计 | Actions 移到 app/_actions；可复用认证页面流程归 auth 模块并注入命令 |
| `src/app/auth/use-auth-site-status.ts`                     | 已审计 | Actions 移到 app/_actions；可复用认证页面流程归 auth 模块并注入命令 |
| `src/app/auth/validate-auth-submission.ts`                 | 已审计 | Actions 移到 app/_actions；可复用认证页面流程归 auth 模块并注入命令 |
| `src/app/docs/docs-screen.tsx`                             | 已审计 | 移入本地化路由及嵌套布局；页面只装配                                |
| `src/app/docs/page.tsx`                                    | 已审计 | 移入本地化路由及嵌套布局；页面只装配                                |
| `src/app/home-screen.tsx`                                  | 已审计 | 移入本地化路由及嵌套布局；页面只装配                                |
| `src/app/layout.tsx`                                       | 已审计 | 移入本地化路由及嵌套布局；页面只装配                                |
| `src/app/login/page.tsx`                                   | 已审计 | 移入本地化路由及嵌套布局；页面只装配                                |
| `src/app/page.tsx`                                         | 已审计 | 移入本地化路由及嵌套布局；页面只装配                                |
| `src/app/register/page.tsx`                                | 已审计 | 移入本地化路由及嵌套布局；页面只装配                                |
| `src/components/layout/route-provider.tsx`                 | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |
| `src/components/layout/site-frame.tsx`                     | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |
| `src/i18n/__test__/language-load-error.test.tsx`           | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/i18n/__test__/language-selection.test.tsx`            | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/i18n/__test__/locale-messages.test.ts`                | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/i18n/__test__/locale-store.test.ts`                   | 已审计 | 迁移并按 URL 语言事实改写装配断言；业务断言保持                     |
| `src/i18n/app-locale-provider.tsx`                         | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |
| `src/i18n/apply-browser-locale.ts`                         | 已审计 | 移除旧 Cookie 语言真值机制；由 URL 导航及服务端 props 替代          |
| `src/i18n/create-locale-store.ts`                          | 已审计 | 移除旧 Cookie 语言真值机制；由 URL 导航及服务端 props 替代          |
| `src/i18n/get-locale-messages.ts`                          | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |
| `src/i18n/locale-bundles/ar.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/de.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/en.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/es.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/fr.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/id.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/ja.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/ko.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/pt.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/ru.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/zh-tw.ts`                         | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-bundles/zh.ts`                            | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/locale-provider.tsx`                             | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |
| `src/i18n/locale-registry.ts`                              | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |
| `src/i18n/locale-store-types.ts`                           | 已审计 | 移除旧 Cookie 语言真值机制；由 URL 导航及服务端 props 替代          |
| `src/i18n/messages/ar.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/de.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/en.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/es.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/fr.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/id.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/index.ts`                               | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/ja.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/ko.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/pt.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/ru.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/zh-TW.json`                             | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/messages/zh.json`                                | 已审计 | 保留内容；仅更新领域入口引用                                        |
| `src/i18n/request.ts`                                      | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |
| `src/i18n/resolve-locale.ts`                               | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |
| `src/i18n/testing/locale-provider.tsx`                     | 已审计 | 重构为 URL 语言装配、运行时注册表或明确布局作用域                   |

## 测试迁移矩阵

| 原测试                                 | 处置                                                                                                    | 依据                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| app/auth/**test** 全部                 | 随认证页面迁入 modules/auth；注入 Actions，保留异常、取消与恢复断言                                     | 认证流程归模块，app 仅协议装配     |
| i18n/locale-messages                   | 保留完整性与插值断言                                                                                    | UI 消息契约不变                    |
| i18n/language-selection                | 保留可用语言、文案和方向；改为 URL 提交后 props 驱动                                                    | URL 为唯一语言事实                 |
| i18n/locale-store、language-load-error | 旧 store 私有机制用例退役；等价的失败/等待、快速切换、离开页面、浏览器前进后退通过新路由装配和 E2E 验证 | 不保留第二套 Cookie/客户端消息事实 |
| 全部现有 e2e                           | 保留业务断言；仅 URL 与语言导航断言迁移到规范路径                                                       | 语言前缀为有意外部路径变化         |
| 新增语言/SEO e2e                       | 实际 HTML、状态、URL、内链、canonical、hreflang、sitemap、noindex、认证上游隔离                         | 原覆盖缺口                         |
| 新增语言读模型与 SEO 单测              | 验证非法配置、重复语言、缺省语言、URL 安全和实际翻译关系                                                | 边界契约                           |

没有数据库、外部 HTTP 或持久化数据变更。回滚只涉及本仓文件；旧 URL 不作为第二套规范正文继续发布。未提交和推送，避免混入其他会话的认证修改。

## 验收记录

四门、单测与覆盖率、完整 E2E、独立审查以及尚未接入的外部能力均已记录于 [VALIDATION](./VALIDATION.md)。本地快照不代表 Payload 导出或真实后台数据。

## 实测接缝修正

B-L1：真实浏览器确认 locale 路由重挂载使文档示例语言和试用草稿丢失（原回归 2 failed / 4 passed）。保留该既有行为：语言导航使用一次性的页面 UI 快照交接。快照由当前 Provider 实例登记，仅包含文档/模型代码标签与公开演示输入草稿；不登记凭据、身份、密钥、财务或服务端资源。仅写入当前浏览器标签的 sessionStorage，目标 URL 精确匹配、短期有效、恢复后即删除；不成为持久化草稿功能或跨请求用户 store。容量有界，读取校验；存储失败保留原页面并给出可重试错误，避免静默丢草稿。普通页面跳转不创建交接。

B-L2：真实浏览器确认后退到缓存语言时 Cookie 没有跟随生效 URL。语言偏好在 URL locale 提交后与浏览器 Cookie 同步；Cookie 写入失败不阻止语言导航。URL 仍为正文与方向的唯一语言来源。

B-SEO-1：URL 微复现与单测确认编码点段可能脱离语言前缀，修复后要求归一化路径仍属于指定语言目录。

### 无 JavaScript 的模型返回导航

真实 E2E 验证表明，不读取详情 query 时会失去无 JavaScript 场景的原目录筛选返回链接。保留已有可访问性行为：详情页解析并净化 catalog 参数，把返回链接作为可序列化 props 传入组件。模型正文与 metadata 仍使用同一内容事实；详情、目录、文档采用动态 SSR，公开服务端均不等待认证上游。缓存公共内容数据与是否缓存完整 HTML 分别管理，不再把这一详情路径声明为静态 HTML。

### 控制台金额输入的语言交接

公开UI交接另外允许同一身份下未提交的金额输入及支付方式草稿；通过账户scope限制，只登记输入，不登记余额、订单、已付款状态、密钥或身份凭据。恢复后仍须重新检查当前身份与可提交状态，不恢复异步命令或绕过付款确认。

### 独立审查后的语言输入恢复修正

延迟挂载的消费者必须在每次交付时重新校验完整目标 URL，避免离开模型页后把旧模型草稿交给新模型。进入新的账户 scope 时立即丢弃其他账户的待恢复值，避免后续切回时复活旧草稿。这两项独立微复现与模型参数、费用输入丢失回归共四项在修复前失败，修复后通过。

交接范围补全现有公开输入：模型 systemPrompt、temperature、maxOutputTokens 以及费用估算的 input/output 草稿。参数直接从页面实例的 Zustand store 捕获并通过现有参数规范化恢复，不增加第二份状态；不移交聊天记录、流式响应、错误状态或请求。费用估算仅移交输入字符串。公共基础键不含冒号，以便精确区分账户 scope。

### 部署 Origin 的进程验收

真实启动进程验证发现，单纯在 instrumentation 中抛出异常并不能保证当前 Next 版本停止监听。Node 启动校验在 Origin 不一致时明确以状态 1 退出，真实进程已验证。Node 专用终止逻辑经运行时条件动态导入，避免进入 Edge instrumentation；生产构建无 Node API/Edge 警告。认证的运行时 APP_ORIGIN 与公开 SEO 的构建 SITE_ORIGIN 各自保留所属语义。
