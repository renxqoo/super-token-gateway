# API 接入地址与本地访问恢复验证

2026-10-30，密钥页提供 OpenAI API 与 Anthropic（Claude）API 接入地址复制。实现、公开地址配置和窄屏规则见 [API 接入地址](../features/console-core-api/API_CONNECTION.md)。界面继续使用 new-cms 已发布的 v11 消息，卡片复用现有通用文案，不需要升级 CMS 或新增消息键。

## 首页 503 的复现与修复

修复前，`http://127.0.0.1:9090/` 返回 503 和 `Published content is unavailable`。本地内容来源指向未运行服务的 `127.0.0.1:9091`，同时客户端使用未由真实 CMS 提供的 v12 契约。独立测试装置提供 v12，因而此前测试未覆盖真实部署的版本差异。

新增回归读取独立 v11 发布种子，经过真实 proxy、界面读取及契约校验。修复前得到 503，与预期的 307 语言跳转不符；恢复消费 v11 后通过。卡片改用现有 `cmsModel`、`docs` 与 `site.contentFeedback` 通用消息，删除本功能的 v12 资源；没有加入旧版本重试或本地内容回退。

本地 `.env.local` 的内容来源改为 `https://cms.oneaster.ai`，公开 API Origin 设置为 `https://api.oneaster.ai`，其余配置保留并保存私有备份。以前台指定 `ONEASTER_APP_ORIGIN=http://127.0.0.1:9090` 启动开发服务。真实请求跟随跳转后返回 200 `/en` HTML，ego-browser 实际打开首页并显示 `/cn` 的 CMS 中文发布内容。

配套 CMS 根工作区有另一任务正在修改结构及生成物。本次没有修改其代码或数据库；仅启动检查过一次本地 CMS，随后关闭本任务启动的进程。验证阶段没有修改生产 CMS、部署或执行模型请求。

## 紧凑布局

卡片只显示协议名称、地址与复制按钮，不展示 `/v1/chat/completions`、`/v1/responses` 或 `/v1/messages` 路径说明。地址框最大 360px 宽、36px 高，复制按钮同高；窄屏随可用宽度缩小并保留手动选择能力。浏览器回归验证实际尺寸、隐藏路径、真实剪贴板、键盘操作、失败提示以及 RTL。

## 检查记录

首页修复后的完整检查通过：343 个单测文件、4334 个用例通过，开发与生产浏览器冒烟各 9 项通过。聚合覆盖率为 statements 91.86%、branches 87.85%、functions 91.73%、lines 94.09%；`vitest.config.ts` 配置匹配范围内的门禁通过，不表示全仓每个文件达到同一阈值。最终紧凑布局重新通过 `bun run lint`、`bun run typecheck`、`bun run build` 和 `bun run test`，用例数及上述覆盖率保持一致。定向 3 个单测文件的 43 项用例通过；开发模式接入地址浏览器回归 2 项通过；生产模式接入地址、密钥创建和 CMS 独有语言回归 4 项通过。桌面、窄屏和 RTL 截图已逐张检查。

独立只读复审确认 v11 消费者恢复完整、现有文案语义适用、复制按钮可访问名称可区分，复制与卸载清理保持有效；未发现运行时代码缺陷。单测不证明远端连通性，真实首页访问证据单独记录。

工作区既有模型选择、中文数量文案、v11 种子与相关用例仍由原任务维护，本次未回滚或提交其内容。

生产专项通过 `bun run test:e2e e2e/console-api-connection.spec.ts e2e/console-key-creation.spec.ts e2e/native-content.spec.ts` 入口，使用 `API base URLs|clipboard rejection|CMS language absent|numeric budgets` 筛选；测试装置不访问真实用户账号或执行模型请求。

## 复制按钮主题

按用户要求，两个复制按钮复用 `Button` 的默认主按钮变体，使用主题黑色背景、白色文字和图标；悬停与焦点继续使用主题交互状态，36px 高度和地址框尺寸保持一致。

该改动通过定向 14 项复制用例及开发模式 2 项浏览器回归；桌面、窄屏与 RTL 截图已逐张检查。`bun run lint`、`bun run typecheck`、`bun run build`、`bun run test` 全部通过，343 个单测文件、4334 项用例通过，开发及生产冒烟各 9 项通过。聚合覆盖率 statements 91.86%、branches 87.85%、functions 91.73%、lines 94.09%，配置匹配范围内门禁通过。
