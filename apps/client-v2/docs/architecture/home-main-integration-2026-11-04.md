# 首页与模型内容集成验证

首页消费 CMS 的 topic、featuredModels、apiAccess、advantages、FAQ 与 closing 配置，首屏展示项由独立 hero-slides 集合提供。模型业务标签与可播放的视频、音频样例进入模型详情；未完成的参数资料仅在草稿预览中省略，正式发布仍严格校验。首页 metadata、H1、FAQ JSON-LD 与语言链接使用发布内容。

本次执行：

- `bun run lint`：通过，架构、类型感知检查与格式检查无错误和警告。
- `bun run typecheck`：通过。
- `ONEASTER_E2E_CONTENT=1 bun run build`：通过，使用独立输出目录保留本地开发进程。
- `bun run test`：356 个测试文件、4,381 项单元测试通过，开发与生产模式各 13 项浏览器冒烟通过。
- 全仓采集范围覆盖率：statements 92.62%、branches 89.06%、functions 93.15%、lines 94.69%。`vitest.config.ts` 中按模块及文件配置的覆盖率门禁通过；配置未声明全仓统一覆盖率门禁。
- 两个未完成参数资料回归先在修复前失败，再在修复后通过。来源信息继续按现有设计显示为普通文本。

这里只验证本地代码，没有部署客户端或变更线上数据库。
