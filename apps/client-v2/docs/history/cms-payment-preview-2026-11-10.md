# 充值预览消息发布验收（2026-11-10）

CMS 已部署 `20261110-payment-preview-schema7`，通过官方 CLI 在现有十一份 payments 文档各补齐并发布十条充值预览消息，共 110 条。语言为 de、en、es、fr、id、ja、ko、pt、ru、zh、zh-Hant，没有新增或启用语言。

消息为 `previewEstimate`、`previewGrossEstimate`、`previewNetUnknown`、`previewPromotion`、`previewFinalAmount`、`previewLoading`、`previewChanged`、`previewUnavailable`、`previewCredits`、`previewGrossCredits`，均位于 payments 命名空间。每种语言的公开 interface 已回读，并通过客户端完整消息键、ICU 参数和标签校验，缺键数均为零。原有文案逐值保持，另外 176 份消息文档完全不变；总数仍为 187，十一份更新文档均已发布且没有未发布草稿。

## 契约与迁移

线上旧服务对十一份合并载荷均返回 `invalid_message_contract`。新增回归用例在修复前失败，修复后通过。CMS 为十个键添加可选增量规则，保留旧必需消息与未知键拒绝规则；提供新消息时严格校验参数和标签。前端运行时代码没有改动，不增加本地翻译回退。

消息集合使用 schema7 / `software-messages.v11`，保留 schema2–6 定义和既有 `oneaster-ui.v11` 文档身份。标准生成的 `0022_payment_preview_messages.sql` 仅新增六张投影表。五个历史 schema 升级用例及旧目录发布升级主线的用例通过，原生 prepare、backfill、activate 保持文档身份、revision、发布指针和原始历史。

## 生产执行与恢复

目标为 https://cms.oneaster.ai，主机 47.236.107.192。发布基线是 `a44a1b37fcdcb2e49248d63f3a9f8176e71053b6`，成品包含本次未提交修复，不能仅用基线提交描述成品。源码补丁、变更文件归档及 SHA-256 指纹保留在 CMS `output/20261110-payment-preview-schema7-source/`，验证期间源码指纹一致。两仓库均在 main 完成本次改动。

Docker 包 SHA-256 为 `4a811beaa133fafa17cab4979cb27f87a74a62eb3ca6e767c07a5770cbdce98a`。镜像归档 SHA-256 为 `244a25ed2b08801cf45e31fb29ac047570b77cccfeb3de4ab208ee2dc7dc3ef6`，运行配置镜像 ID 为 `sha256:74ab8d5f65d60b2fffedaf086d2cf5f81f058b8ee5596deb7ce03fb0a1617b37`。

持有项目发布锁，禁用巡检 timer 并停止六个 CMS 角色后，取得一致数据库及素材备份 `/var/backups/new-cms/20261110-payment-preview-schema7-pre-migration-2/`。数据库 custom-format 备份 6,259,807 字节，已检查归档含文档和修订表；素材与配对配置在同一私有目录保存。首次迁移前记录并撤下旧 current/previous 链接，避免迁移中断后巡检重启旧 schema6。使用候选镜像的原生迁移及运行角色授权命令后，文档与原始修订整表指纹前后一致。官方 activate、check、status 全部通过，两个 API、两个 Admin 健康，两个 worker 当次启动就绪验证通过，六个角色重启数为零，巡检重新启用；OneAster readiness 正常。

准备阶段曾被巡检持锁、无须 reset 的 inactive unit 和已存在配对配置的防覆盖检查拦截，均发生于应用停止和迁移前；核实状态后复用同一摘要的已准备候选，没有覆盖已有发布成品。旧 schema6 发布目录保留，但不保留 previous 回滚链接。schema7 激活后只允许前向恢复同 schema7 成品；数据库恢复须停写并审核迁移后编辑范围，不能直接启动 schema6 或自动覆盖新内容。

CLI 发布过程中公网 Cloudflare 525 和运行时连接超时中断读取，只有德语先完成发布。随后通过同一 CLI、同一 CMS 身份和原生 API，从服务器直达已核实主机，保留 cms.oneaster.ai 的 Host、TLS SNI 与证书校验，完成全部预检、其余发布及公开回读。只刷新现有登录会话，未改变 DNS、共享入口、鉴权或消息校验。临时访问令牌文件已在本地和服务器删除。完整非敏感执行载荷与回读结果保留在客户端 `output/cms-preview-20261110/`。

## 验证结果

CMS Linux amd64 发布流水线的 lint、typecheck、build、test 及最终 Docker 镜像验收全部通过。首轮完整单测有一例显式迁移清单未包含新增 0022；同步该清单后重新执行完整流水线，没有跳过或弱化断言。本机定向迁移测试初次因 PostgreSQL 未运行而连接拒绝，后续已由流水线 PostgreSQL17 完整验证。

| 检查 | 结果 |
| --- | --- |
| CMS 单元测试与覆盖率 | 604 文件、4569 例通过 |
| CMS API 集成 | 12 文件、39 例通过 |
| CMS 浏览器门禁 | 46 次执行、102 例通过 |
| 客户端消息契约定向单测 | 36 例通过，未运行覆盖率 |
| 十一种语言真实发布回读 | 完整客户端消息与 ICU 校验通过，缺键 0 |

| 覆盖率 | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: |
| CMS 完整单测 | 93.09%（31891/34256） | 87.17%（23949/27471） | 95.81%（9389/9799） | 95.67%（28643/29937） |

CMS 配置内总体及分组门禁均通过。客户端仅补充交接与验收文档，没有运行时代码变化，未重跑其完整四项检查。没有对真实登录充值页执行浏览器或视觉回归，也没有创建支付订单；验收依据为真实 CMS 发布文档及逐语言公开 interface 的完整契约校验。
