# 真实服务浏览器验收

本记录来自独立本地前端实例的真实浏览器操作，不使用测试 HTTP 替身。自动化全交互矩阵另见 ACCEPTANCE.md；严格接口读取检查不计作浏览器交互覆盖。

## 文本执行主流程

- 前端使用本地受信入口 http://127.0.0.1:56358，读取真实 Payload delivery 4193 和统一业务入口 8081。
- 浏览器通过登录表单进入普通用户账户，选择已有 API Key，打开真实发布的 MiniMax-M3.1-Flash。
- 输入 `Reply exactly ONEASTER_E2E_OK with no other text.`，通过 Run request 按钮提交。
- 浏览器显示 `ONEASTER_E2E_OK`、Completed 和独立的 Settled 账单状态。
- 刷新页面后，同一会话、输出、Studio run ID 与 Core request ID 均恢复；没有再次点击提交。
- 随后通过 Console 导航检查真实汇总：2 次请求均 Completed、合计 436 个 reported tokens；与先前一次 207+3 及本次 217+9 相符，刷新没有额外创建请求。

| 字段 | 实际结果 |
| --- | --- |
| Studio run ID | 474dbb8c-b8dc-4f90-bf17-c5bf95e16d8a |
| Core request ID | a031fc2a-061c-454a-a06a-a650bf52d616 |
| 输入 / 输出 Token | 217 / 9 |
| 本地测试计费 | 0 credits |

截图与脱敏结果保存在本地 `/tmp/oneaster-real-browser-completed.png` 和 `/tmp/oneaster-real-browser-result.json`，不包含账户凭据、会话 Cookie 或供应商密钥。

收藏返回与可见计费 Key 的最终修复同步到该独立实例后，再次刷新，已过期的登录会话显示登录入口。通过原有本地测试账户重新登录后，同一 Key、完整输出、上述两个请求编号及 217/9 Token 结算记录恢复。开发服务器记录仍只有一次 `POST /api/studio/runs`，没有再次执行供应商请求。最终截图为 `/tmp/oneaster-real-browser-completed-final-zh.png`。

## 发布内容交互

最终运行源码同步后，真实浏览器首页显示 Core 返回的输入/输出零测试价，点击接入地址复制后显示成功反馈。通过语言选择器从英文切换到中文，首页和模型说明均来自当前 CMS 发布；进入中文文档后切换 Python Tab，并点击复制，页面显示中文复制成功反馈。

目录首次交互修复同步后，真实浏览器从模型详情返回中文目录，选择“文本对话”，URL 更新为 `/zh/models?task=chat&page=1`。刷新后，任务仍为 `chat`、控件已启用，返回实际发布的 MiniMax 模型；截图 `/tmp/oneaster-real-browser-catalog-final-zh.png`。随后通过浏览器返回恢复原 Studio UUID、可见 Key 2 及相同 217/9 结算，没有新建执行请求。

文档重复滚动修复同步后，真实浏览器读取 Payload 的英文文档，点击 Request format，再进入 Read the response 并通过浏览器返回。返回后的 hash 为 `#request-format`、导航为 `aria-current="location"`，标题 top 为 95.75px、根元素 scroll padding 为 96px，偏差 0.25px。截图 `/tmp/oneaster-real-browser-docs-anchor-final.png`；这是额外的真实服务手动验收，不计入自动化用例数，也没有提交模型请求。

## 验收边界

这证明本地真实登录、Key 选择、供应商文本执行、计费展示与刷新恢复的主流程已连通。测试零售价不是生产售价；本地单实例验收不能证明部署高可用。

首次媒体联调使用 Core 0.17.0，普通用户图片/视频创建和原意图查询接口已随 Issue #8 关闭而提供。当时真实普通用户 Key 的图片/视频目录均返回 200 空列表，历史也为空，没有可用于真实媒体生成的已配置渠道。该版本目录仅支持 KIE；MiniMax 图片与视频适配分别跟踪 [Issue #14](https://github.com/juyuanzhisuan/oneaster-backend/issues/14) 和 [Issue #15](https://github.com/juyuanzhisuan/oneaster-backend/issues/15)，总需求为 [Issue #13](https://github.com/juyuanzhisuan/oneaster-backend/issues/13)。前端创建、恢复、历史与资源交互的 HTTP 装置验证不能当作真实供应商媒体生成完成。没有失败后的演示结果兜底；高可用交付要求仍见 [Issue #1](https://github.com/juyuanzhisuan/oneaster-backend/issues/1)。

真实 Payload 已发布 MiniMax 厂商 Logo：英文和中文的模型卡片、详情及首页推荐返回相同的四字段 `developerLogo`，模型自有 `logo` 仍为 null。官方 PNG 经严格 HTTP 验证为 1600×1600、348254 字节，SHA-256 为 `dead3bc35c62af9e13d8d341f0037c51c97dff543e9084468976b029f76acb59`。真实 snapshot 为 `162e162326715a3799c667715849d0254995ad9f158ce21ccc984401479ee8c5`；原 v2 中英文各 1006 条消息的完整摘要保持不变。

对独立实例的 625 个运行时输入进行核对，仅同步已提交的 24 个布局和 Logo 改动，8 项工具配置及本地私有环境配置不变。真实浏览器显示官方 Logo，概览、接入指南、在线试用原有分栏及右侧计价和参数布局恢复。点击接入指南、在线试用、通过登录表单重新登录后，同一 Key、原有对话、Studio/Core 请求编号及 217/9 Token 结算恢复；展开 Core 历史返回原有 2 笔请求，没有新建生成。截图为 `/tmp/oneaster-real-detail-cms-logo.png`、`/tmp/oneaster-real-detail-studio-restored.png`。该轮验收针对恢复布局的 v2 消费者。

后续真实 CMS 已发布 `oneaster-ui.v2/v3/v4`，新版消费者的严格接口检查、中英文页面、Logo 以及实际业务服务版本差异见 [运行契约核验](../../verification/core-account-runtime-compatibility.md)。两轮使用不同源码与发布快照，旧轮的真实文本成功不替代新版认证验收。
