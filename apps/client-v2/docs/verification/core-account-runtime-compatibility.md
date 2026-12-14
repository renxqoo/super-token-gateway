# 真实 CMS v4 与业务服务运行契约核验

本记录固定 2026-10-23 的前端源码 `09417ead2ad16d9e6e6b6cd5abf87ea90c9475f3` 和真实服务联调基线；后续环境升级的独立结果在 PR 验收记录中追加，不覆盖本轮失败证据。

## CMS 发布与厂商图片

真实交付入口 `http://127.0.0.1:4193` 的快照为 `0753ddbdb4b1b3f1a572996d18d9de87b12ce976296c8d03916b4c8a558c646b`。五组独立严格 HTTP 检查同一快照全部通过：

- `oneaster-ui.v2/v3/v4` 中英文消息、站点配置、首页均返回 200，并通过对应消费者校验。每种语言消息数分别为 1006、1166、1210；v4 的 13 个 namespace、1210 个键逐值等于已审查种子。
- 原 v2 中英文完整消息摘要与前一快照保持不变；只有 en/zh 处于启用状态。
- 模型卡片、详情、首页推荐及首页厂商展示共用已发布的 MiniMax 厂商图片。四字段 `developerLogo` 与 PNG 的 MIME、1600×1600 尺寸及官方 SHA-256 一致。
- 模型、指南、分页、筛选维度与 SEO 路径来自同一发布快照，列表和详情身份一致。
- 实际模型与指南内容没有推广已删除的模拟执行路由或部署开关；静态说明和未执行的代码例子仍明确保留其资料性质。

后台配置路径是「模型厂商」的「厂商 Logo」上传关联 Media，并填写来源链接与各语言 Logo 说明后发布。模型通过「大模型」的「模型研发方」关联已发布厂商。前端消费 `developerLogo`，不硬编码厂商图片。

严格检查证据为 `/tmp/oneaster-real-v4-final-{versions,logo,routes,no-mock,v4-seed}.json`。原生浏览器中文详情截图为 `/tmp/oneaster-real-v4-cms-logo-zh.png`。

## 实际浏览器基线

新版独立消费者的 1286 个源码路径与上述提交一致，私有配置未变。使用现有 `bun run test:e2e --real-service`，中英文、1440px 与 390px 四个项目的原封 28 项旅程实际为 16 通过、12 失败，无重试或跳过。

四组首页与语言切换、模型搜索及详情接入代码复制、指南代码 Tab/复制/锚点、匿名 Studio 编辑与登录跳转均通过。每组另外三项认证、控制台读取与私有 Studio 旅程因下面的业务服务契约差异失败，不能把本次结果写为全绿。完整脱敏证据为 `/tmp/oneaster-real-v4-http-dev-09417/summary.json`。

额外的生产运行模式尝试误用了现有 HTTP 本地配置。生产认证按既有 HTTPS 要求拒绝 `ONEASTER_APP_ORIGIN`，该轮同样为 16 个公共旅程通过、12 个登录旅程失败，证据另存 `/tmp/oneaster-real-v4-readonly-09417/summary.json`。恢复约定的 HTTP 开发入口后，后述状态接口差异仍独立存在；没有放宽生产 HTTPS、Cookie 或来源校验。

## 业务服务契约要求

前端认证在提交登录前读取 `/core/v1/status`，要求服务端明确提供下列布尔能力。缺失时返回真实的 `invalid-response`，不推断为允许登录或开放注册：

- `public_registration_enabled`
- `password_registration_enabled`
- `password_login_enabled`
- `registration_email_verification_enabled`

本轮对 `3300` 和统一入口 `8081` 的独立读取均为 Core `0.17.0`、`registration=invitation`，没有这些字段，因此无法开始登录请求。这与 CMS、密码错误和生产 HTTP 配置拒绝是不同原因。

上述能力已经在待合并的 [后端 PR #16](https://github.com/juyuanzhisuan/oneaster-backend/pull/16) 中提供，候选为 `56c2e167`、Core `0.18.1`；该候选保留既有登录、用户和媒体协议，并增加 `019` 邮箱迁移。联调依赖该候选的明确能力契约，不能将尚未合入主线的版本写成正式主线发布。采用候选前需独立验证当前数据库备份恢复、迁移与旧二进制回退，并保持邀请制和既有账户配置。注册规则另有分歧，当前注册不在验收范围，不能据此宣称注册已交付。

源码自身的完整本地门禁和精确提交的 [CI](https://github.com/juyuanzhisuan/oneaster-client/actions/runs/39957485083) 均通过：230 文件、3275 单测、6 冒烟和 253 生产浏览器。HTTP/HTTPS 装置通过、真实 CMS 发布、真实业务认证和真实供应商调用分别记录，不互相替代，也不证明生产高可用部署。
