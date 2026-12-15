# OneAster 架构重构验收

验收日期：2026-10-23。本轮范围为现有领域边界、状态归属、语言路由、公开渲染与 SEO 基础。长期目标见 [DESIGN](./DESIGN.md)，逐项迁移与行为依据见 [MIGRATION](./MIGRATION.md)。本记录不代表外部系统全部接入完成。

## 1. 实施结果

- models 统一目录、详情、试用契约和服务端演示内容；app 不再拥有试用状态机、回复流程或十二语言详情数据。
- console 按 account、keys、analytics、billing 拆分。余额归 billing，密钥列表仅保留遮罩；完整密钥限于创建结果。移除全能 ConsoleStore、旧 Provider 和无用兼容入口。
- 认证页面流程归 auth/screen，Actions 归 app 协议适配。共享认证 Provider 保留跨页面生命周期，公开服务端不读取认证 Cookie、不等待认证上游；私有资源入口继续执行认证。
- locale URL 决定正文、metadata、HTML lang/dir，旧 URL 进入规范语言路径。语言偏好跟随已提交 URL，语言切换保留有界的公开输入及同一账户的未提交金额输入。
- 统一可信公开 Origin、canonical、hreflang、OG/Twitter、sitemap/robots；认证与控制台 noindex，临时目录筛选 noindex。实际缺失返回 404，点号模型路径可访问。
- 架构门禁覆盖显式公共入口、基础层方向、子域私有实现、动态导入、运行时循环及 server-only。原覆盖率约束继续匹配迁移后的代码，阈值未降低。
- 首页视觉、响应式、轮播、交互、现有演示内容和认证契约继续由原浏览器回归验证。既有 auth/service 21 个文件与本次开始时的未提交基线逐字节相同，没有覆盖另一会话的服务迁移。

首页可预渲染；模型目录、详情、文档保留服务器查询和无 JavaScript 返回行为，采用动态 SSR。数据缓存与完整 HTML 缓存分别设计，不把动态页面宣称为静态 HTML。

## 2. 四项检查

| 检查                                                       | 实际执行结果                                                 | 证据                                                 |
| ---------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------- |
| `bun run lint`                                             | 通过；架构、类型感知检查和格式检查 0 错误、0 警告            | `/tmp/oneaster-verified-lint.log`                    |
| `bun run typecheck`                                        | 通过；包含 Next 类型生成                                     | `/tmp/oneaster-verified-typecheck.log`               |
| `ONEASTER_SITE_ORIGIN=https://oneaster.test bun run build` | 通过，0 warning                                              | `/tmp/oneaster-verified-build.log`；隔离构建同样通过 |
| `ONEASTER_SITE_ORIGIN=https://oneaster.test bun run test`  | 隔离同源码快照通过；129 文件、1293 单测，开发/生产冒烟各 2/2 | `/tmp/oneaster-isolated-final-test-v2.log`           |

主仓最初完整 test 的单测通过，但开发冒烟被本仓已有的 Next dev 目录锁阻断；未停止该进程。最终在物理隔离 worktree 同步相同 src/scripts/e2e 与运行配置，逐文件 hash 核对 drift=[]，重新构建后执行完整 test。不是跳过开发冒烟或复用未知预览服务。两种模式均验证进程关闭及端口释放。

实际全仓覆盖率报告如下；配置门禁针对 `vitest.config.ts` 的匹配范围，不存在“全仓所有指标必须 90%”这一约束，不能以局部阈值通过代替全仓数字。

| 指标       | 实际值 | 覆盖数 / 总数 |
| ---------- | ------ | ------------- |
| statements | 91.69% | 3730 / 4068   |
| branches   | 88.25% | 2261 / 2562   |
| functions  | 88.56% | 1053 / 1189   |
| lines      | 93.73% | 3384 / 3610   |

配置内的全部覆盖率门禁通过。机器可读隔离验收记录为 `/tmp/oneaster-isolated-final-validation.json`；最终运行代码、测试和配置与主仓一致。

## 3. 浏览器与真实进程

- 完整 production E2E：最终源码 163/163 通过（1.1 分钟），命令 `ONEASTER_SITE_ORIGIN=https://oneaster.test bun run test:e2e --workers=3`，日志 `/tmp/oneaster-verified-e2e.log`。
- 最终参数/金额 production 分组：7/7，通过（6.5 秒）。同一语言旅程新增 systemPrompt、temperature、maxOutputTokens 和两个费用输入断言；保留原草稿、metadata、金额格式与人工金额算例。
- development 五项源修复分组：5/5，通过（10.9 秒）；独立覆盖 docs 代码语言、模型草稿、金额草稿、历史 Cookie 与无 JavaScript 返回目录筛选。
- 全量首轮出现的装置差异、冷编译时序及真实源缺陷见 [E2E 迁移记录](./e2e/MIGRATION.md)；未跳过用例、降低视觉阈值或弱化业务断言。
- 真实 `next start` Origin 不一致测试：服务明确打印配置不一致并退出 1；没有把 instrumentation 抛异常但继续监听当成通过。最终 Node 专用校验经动态导入隔离，生产构建无 Edge API 警告。证据：`/tmp/oneaster-origin-startup-check.log`。

## 4. 独立审查与缺陷回归

| 已确认问题                           | 失败证据与处理                                                                           | 最终验证                                                  |
| ------------------------------------ | ---------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| 语言重挂载丢代码语言、试用草稿或金额 | 原真实 E2E 失败，补一次性交接；精确目标 URL、30 秒时限、16 项及 16384 字符预算、即读即删 | 原 E2E 断言保留并通过；存储失败留在原页面并反馈可重试错误 |
| 延迟消费者在另一模型页恢复旧草稿     | 独立 microrepro 与正式回归先失败；每次交付重新核对完整 URL                               | 独立 microrepro 转绿                                      |
| 账户切换后旧 scope 待恢复值复活      | 独立 microrepro 与正式回归先失败；进入新 scope 清理其他账户待恢复值                      | 独立 microrepro 转绿                                      |
| 模型参数与费用估算输入丢失           | 单测与真实浏览器新增断言先失败；从原 store 捕获参数并重新规范化，估算仅移交输入          | 相关单测及最终 7 项浏览器分组通过                         |
| 编码点段可脱离 locale URL 前缀       | URL 微复现与单测失败；归一化后检查仍处于所属语言目录                                     | 回归通过                                                  |
| 密钥撤销返回 false 仍显示成功        | 两个公开 Provider 资源更新回归先失败；按命令结果提示成功/失败，十二语言提供失败消息      | 回归通过                                                  |

独立审查没有复核自己的实现作为唯一依据。最终导航、参数、估算三个测试文件 31/31 通过，原跨 URL/跨账户独立复现转绿，未发现剩余阻断问题。四项导航/输入失败证据保存在 `/tmp/oneaster-handoff-review-before.log`。

交接仅包含公开输入及受账户 scope 限制的未提交支付输入，不移交认证凭据、完整密钥、账户资源、聊天记录、流式请求、错误状态或已付款状态；没有新增跨请求用户 store。

## 5. Payload 协作及当前接入边界

用户已明确授权与 Payload 工程师直接派活和联调。双方已对齐动态 languages、独立 model-translations、消息包发布、四个受控匿名内容端点和 SEO 发布事实。具体字段、参数、错误、DTO 与验收见 [内容消费契约](../../contracts/payload-content-v1.md)。

已提供 `oneaster-ui.v1` 的 10 个 namespace、735 个键及 en/zh 种子。独立核对两种语言共 1470 条消息与当前 UI 一致，ICU 参数与富文本标签兼容。英文 sourceSelectors 仅为参考，中文直接显示数量不强制照搬英文复数类别或 `=0` 分支；这项文档歧义已纠正并同步 CMS。

当前前端仍使用明确标记的本地内容和语言迁移数据。Payload 工程师正在实现语言/翻译/消息持久化与公开端点；实际匿名 Base URL、Lexical 白名单协议、成功/错误样例及跨项目联调尚未交付验收。没有声称 CMS 新增语言已自动上线，也没有自建 integrations/payload 或复制 CMS 项目。

认证已有真实 BFF 协议；密钥、财务、用量与模型在线试用仍为现有演示，后续接入业务后台的确认协议。本次没有新增虚假支付成功、生产接口失败回退演示数据或直接数据库访问。

没有提交、push 或 publish。保留开始时已有未提交改动，交付为当前工作区中的可审阅实现。
