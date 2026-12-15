# 图片、视频契约与内容恢复验证

日期：2026-10-29。接口依据为用户指定的 oneaster-backend 提交 `3c3b16bc33ed9e57dfa680b9a6b33bb53f4da207` 的图片交接文档，以及本地后端 `78b4da5` 的图片、视频、Wan/HappyHorse 与 Playground 实现。实现行为见 [媒体能力](../features/media-capabilities.md)、[图片工作区](../features/image-playground.md) 和 [内容反馈](../features/content-feedback.md)。

## 实现与回归证据

新版图片不再因存在 specifications 被过滤；分辨率、比例、单张价格、编辑模式按目录联动。视频保留音频报价档，支持纯图生和 Motion Control。PNG 上传经过身份校验、大小/头部/尺寸检查及 SHA-256 绑定，Core 在受理前负责完整图片解码。恢复查询不依赖文件；再次提交必须重新选择相同 PNG，使用原意图与素材 UUID。未执行真实付费生成。

初始三条新契约回归已取得旧实现失败、修复后通过的证据。独立审查发现的 JSON 直接编辑后报价滞后、非零 minimum 图生空白提示词和 Reset 与异步读取竞态均已修复。JSON 报价与 Reset 用例另保存真实修复前失败日志。恢复测试曾揭示选择文件后配置尚未更新的窗口，配置同步调整为 layout effect 后通过。最终只读独立核对未发现具体剩余缺陷。

内容故障用例使用共享上游控制开关，早期并行执行污染了不存在页请求；现放入独立故障项目，单 worker 串行执行，混合定向任务与普通旅程分开启动。保留不存在页的 HTTP 404、noindex、导航及 RTL 断言。上传浏览器测试按本次任务 ID 等待结果，避免把历史图片误判为新任务完成。

## 客户端检查

在独立工作副本使用冻结 lockfile 安装依赖，避免覆盖正在运行的开发缓存。最终副本为 `oneaster-media-api-verify-86yvbegp`，浏览器副本为 `oneaster-media-api-verify-omov0wpe`。

| 检查 | 结果 |
| --- | --- |
| `bun run lint` | 通过：架构检查、类型感知 lint 与格式检查 |
| `bun run typecheck` | 通过 |
| `bun run build` | 通过 |
| `bun run test:unit` | 335 文件，4,220 项通过；配置的覆盖率门禁通过 |
| `bun run test:smoke` | 开发 9 项、生产 9 项通过 |
| 定向浏览器生产模式 | 7 项媒体旅程、3 项内容反馈通过 |
| 定向浏览器开发模式 | 相同 10 项通过 |

`bun run test` 的两个组成步骤均已执行并通过。覆盖率实际值为 statements 91.65%、branches 87.58%、functions 91.42%、lines 93.91%；门禁以 `vitest.config.ts` 的配置范围为准，不代表每个文件都有统一阈值。

定向浏览器入口为 `bun run test:e2e`，选择 `image-reference.spec.ts`、`image-workspace.spec.ts`、`content-feedback.spec.ts`、`session-playground.spec.ts` 和 `media-creation-controls.spec.ts`，开发模式增加 `ONEASTER_E2E_MODE=development`。没有执行整个浏览器套件。此前较广的旧模型详情用例检查出现 10 项失败，本轮未重跑该文件，不能以本轮定向结果宣称全量浏览器通过。

## CMS 与真实本地页面

CMS 运行在本地 9091。启动失败的根因是待迁移的模型 schema 与历史草稿自定义校验；已在数据库备份后通过正式迁移入口完成回填与激活，历史草稿原值保留，当前发布仍接受完整校验。修复和验证位于 CMS 仓库的 `schema-backfill.ts`、`schema-history-validation.test.ts`、`startup-error.ts` 与对应文档。

CMS 注册并补齐 v10 的五种语言共 65 个缺失消息 bundle，保留已有内容和其他版本。client/CMS 契约及种子对象一致；五种语言的真实公开接口均返回 200、initialized=true。真实本地 `/zh/models/image-01` 返回 200 并展示输入/输出工作区；模型目录恢复可读取。

CMS 当前版本的 lint、typecheck、build 通过，build 保留既有 OG 动态文件追踪警告。7 个相关测试文件、27 项通过。较早尝试的 CMS 全量测试包含 SDK 环境及其他在途模块失败，长时间执行后主动中止，退出 130；没有完成全量覆盖率与后续全部浏览器检查。Python 缺少 openai 包已有独立诊断，Go SDK 用例也在该次运行失败；未越界修复这些环境与模块。

## 本地证据

`output/media-api-verification/` 保存最终客户端四项检查的组成日志、两种模式的定向浏览器日志、覆盖率 JSON、修复前失败日志、CMS 相关检查与未完成全量日志，以及图片编辑和 RTL 反馈截图。`output/content-recovery/` 保存内容恢复与真实页面截图。两者是被 Git 忽略的本地验证产物，未提交或发布。
