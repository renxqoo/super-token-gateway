# CMS 目录消息补齐验收（2026-11-09）

## 线上结果

通过 CMS CLI 更新并发布 11 份现有 catalog 消息文档，共补齐 198 条译文。发布于 2026-11-09 11:26:40 UTC 完成。逐语言回读 `/v1/public/interface`，均通过客户端完整键、ICU 参数及标签校验，原有 1481 条文案逐值保持一致。

| 实际启用语言 | 发布前键数 | 新增 | 发布后键数 | 缺失 |
| --- | ---: | ---: | ---: | ---: |
| de、en、es、fr、id、ja、ko、pt、ru、zh、zh-Hant（各语言） | 1481 | 18 | 1499 | 0 |

审计覆盖当前完整契约的 16 个命名空间，以及源代码中 560 处 CMS 静态消息调用。缺失项全部位于 `catalog.directory`：

`eyebrow`、`filterModels`、`clearFilters`、`availability`、`onlyCallable`、`priceNotice`、`referencePrice`、`discount`、`status`、`noPrice`、`off`、`available`、`unavailable`、`perImage`、`perSecond`、`perMillion`、`billedPerImage`、`billedPerSecond`。

语言列表来自线上 CMS。没有新增或启用语言；`zh-Hant` 保留 CMS 原有代码。CMS 原有 176 份消息文档保持身份不变，发布后仅 11 份 catalog 文档发生预期变更，另外 165 份的 revision、发布指针、时间及数据保持一致。保留修订数从 189 增至 200，11 份更新文档均无未发布草稿。

执行过程先对全部语言检查草稿和公开内容一致性，再对合并载荷运行 `documents validate` 的 publish 模式；全部通过后使用最新 revision 更新，并通过独立幂等键发布。没有覆盖已有译文，也没有创建另一组消息文档。

## 根因与修复

修复前，完整 interface 缺少上述 18 个键，客户端完整契约校验报 `Invalid message keys`；服务端对补词载荷返回 `invalid_message_contract`。针对既有消息文档追加目录译文的回归用例在修复前失败，同组结果为 1 失败、6 通过。

CMS 规则支持 `required: false`，18 个目录键采用可选增量规则。旧必需键仍必需，未知键仍拒绝，提供的词条继续校验 ICU 参数、标签、结构和大小。当前业务分组沿用 `oneaster-ui.v11`；没有变更线上文档身份。

规则变化对应消息集合 schema3 / `software-messages.v7`，保留 schema2/v6 的原始定义。标准生成的 `0017_catalog_directory_messages.sql` 仅新增六张投影表，原生迁移回填所有保留修订。迁移完成、补词开始前，对全部 176 份文档核对 ID、revision、当前与发布指针、时间及原有数据，均未变化。

主线同时保留不可变的 0016 和 0017 迁移，并由现有生成器生成 `0018_directory_message_manifest.sql`，登记完整物理表并集，避免生产先运行 0017 后再升级主线时重复建表。独立审查核对了旧 schema 指纹、迁移生成结果和生产隔离构建与主线规则的一致性，没有遗留阻塞项。

修复前线上旧客户端页面没有展示这组目录控件，HTML 未复现原始键。缺词证据来自实际 CMS interface 与服务端预检；发布后完整 interface 校验是本次补词验收依据。

## 生产发布与恢复边界

- 目标：`https://cms.oneaster.ai`，主机 `47.236.107.192`，Compose 项目 `new-cms`。
- 发布：`20261109-directory-schema3`；当前目录 `/opt/new-cms/docker/releases/20261109-directory-schema3`。
- 为避免混入主线其他功能，生产成品在 `codex/cms-directory-messages` 隔离工作树基于实际线上提交 `9cf9f79831b1495464688b94a27bc57a294160c0` 构建；相关源码和迁移已合入并推送 CMS main 的 `b0cd31e`。该生产成品不是整个 main 的部署。
- 构建入口：`bun run deploy:release -- 20261109-directory-schema3`，Linux amd64，执行完整检查和最终 API、worker、Admin 镜像验收。
- Docker 包 SHA-256：`b2bff37a69faf1ef11f7f08e88cab3a388a9d69452c2d0ed6ebe552c8b8f51c8`。
- 运行镜像 ID：`sha256:d980b2adaa4f08093a4c9f1b35dc94071fe4e1c274d8163996f6056760751503`；镜像归档 SHA-256：`9d88ff591b2285e9d7d2c358468b45f62d6e39149377f2da6930d051b2c8138e`。
- 隔离源码补丁保留在 CMS `output/new-cms-20261109-directory-schema3.source.patch`，SHA-256：`7138acb70585e3051a9b83be9dc7bae9aa2114aa8b575bd48b48126c908800a6`。离线包及摘要一并保留在该 output 目录。

停写并停止 CMS 六个角色和巡检后，取得一致 PostgreSQL custom-format 备份 `/var/backups/new-cms/20261109-directory-before-schema3.dump`，大小 3,966,803 字节，权限 0600，并检查归档包含文档及修订表。随后使用同一候选镜像的原生 `migrate.js` 完成 SQL、prepare、回填和 activate，并执行 `grant-runtime-role.js`。

安装器在激活前先后拦截了预检生成的额外 `image.env` 和巡检服务的 failed 状态。核对并仅删除该 staging 文件、清除已停止巡检的失败状态后，使用官方 `dockerLock`、`verifyDockerPackage`、`activateDocker` 和 `checkDocker` 完成已准备候选的激活。没有绕过镜像、包或健康校验。

最终通过正式 `deploy/docker.ts check` 和 `status`：两个 API、两个 Admin 健康，两个 worker 的本次启动 readiness 验证通过，六个角色均为本次发布且重启数为 0；正式检查涵盖登录页、静态资源、匿名访问保护和公网 TLS。`CMS_DOCKER_CONFIG` 使用 `/opt/new-cms/docker/cli`，不输出服务器配置或凭据。

最终公网检查中，CMS `/readyz`、OneAster `/health/ready` 和 11 种语言的 `/models` 均返回 HTTP 200；页面可见 HTML 中未发现完整的 `catalog.directory.*` 原始键。该检查不替代浏览器交互或视觉回归。本次生产切换涉及 CMS；客户端代码已在 main，未在此任务重新部署客户端。

schema3 激活后不能直接恢复 schema2 二进制。已移除指向旧版本的 `/opt/new-cms/docker/previous` 链接，旧版本目录保留用于审计。前向恢复使用保留的 schema3 镜像和离线包；数据库恢复须先停写、核对恢复边界并使用上述备份，不能自动覆盖迁移后其他编辑。仅恢复旧译文不会回退数据库 schema。

## 客户端交接清理

保留唯一当前交接文件 [ui-message-handoff.md](../contracts/ui-message-handoff.md)，以及完整 `ui-message-contract.json`、`ui-message-seeds.json` 和客户端无编号消息规则。将原有两条本地时间测试覆盖文案合入完整测试资源，移除测试装置的增量补丁依赖；运行时仍只读取 CMS。

删除以下 14 份旧交接或增量文件，并更新现有文档引用：

- `docs/contracts/auth-feedback-copy.v10.delta.json`
- `docs/contracts/auth-registration-copy.delta.json`
- `docs/contracts/catalog-runtime-messages.delta.json`
- `docs/contracts/cms-model-messages.v3.delta.json`
- `docs/contracts/console-core-messages.delta.json`
- `docs/contracts/console-local-time-messages.delta.json`
- `docs/contracts/media-creation-messages.delta.json`
- `docs/contracts/media-studio-messages.delta.json`
- `docs/contracts/model-documentation-migration-copy.v1.json`
- `docs/contracts/payment-status-messages.delta.json`
- `docs/new-gateway/cms-guidance-patch.json`
- `docs/history/ui-message-v4-handoff-2026-10-27.md`
- `docs/features/frontend-interactions/I18N-V3-MIGRATION.md`
- `docs/features/studio-client/MESSAGES-V2.md`

这些清理已包含在客户端 main 的既有提交中；截至验收前，main 为已推送的 `44e58991`。没有回滚或改写并行任务的提交。

## 检查结果

客户端完整 `lint`、`typecheck`、`build`、`test` 通过，检查期间源文件指纹一致。后续仅补充文档，本验收记录不再重复执行运行时门禁。针对目录缺词的 E2E 另行通过 1 例；i18n 与 HTTP 定向测试通过 15 文件、206 例。

| 验证对象 | 完整检查 | 单元测试 | API 测试 | 浏览器测试 |
| --- | --- | --- | --- | --- |
| 客户端 | lint、typecheck、build、test 通过 | 331 文件、3857 例 | 已包含在单元测试范围 | dev 14 + production 14 例冒烟 |
| CMS main | 提交钩子 `bun run ci` 全部通过 | 600 文件、4507 例 | 12 文件、39 例 | 45 次执行、101 例 |
| CMS 生产隔离成品 | 发布流水线全部通过，最终镜像验收通过 | 596 文件、4419 例 | 12 文件、39 例 | 45 次执行、101 例 |

| 覆盖率范围 | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: |
| 客户端完整单测 | 86.06%（9405/10928） | 81.02%（8669/10699） | 85.55%（2582/3018） | 88.48%（8354/9441） |
| CMS main | 93.05%（31747/34117） | 87.16%（23897/27416） | 95.78%（9331/9742） | 95.63%（28505/29806） |
| CMS 生产隔离成品 | 93.04%（31338/33682） | 87.20%（23667/27139） | 95.72%（9246/9659） | 95.63%（28132/29417） |

以上覆盖率均通过各仓库实际配置的门禁。客户端门禁按配置中的匹配范围执行，不表示所有文件或所有指标达到 90%。没有跳过测试、弱化断言或调整覆盖率阈值。

非敏感执行摘要保留在客户端 `output/cms-messages-2026-11-09/result.json`。该 output 是本地审计产物，不是客户端运行时翻译源；本记录保存可随代码审阅的验收结论。
