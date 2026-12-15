# CMS 缺词核对与补齐（2026-11-10）

## 线上结果

已通过 CMS 原生 CLI 为十一种启用语言补齐并发布 1,881 条译文。目标为 https://cms.oneaster.ai；语言为 de、en、es、fr、id、ja、ko、pt、ru、zh、zh-Hant，没有新增或启用语言。

| 缺失范围 | 每种语言新增 | 十一种语言合计 |
| --- | ---: | ---: |
| payments | 5 | 55 |
| site.announcements | 4 | 44 |
| playground | 162 | 1782 |
| 合计 | 171 | 1881 |

充值五条为 `payments.amountInteger`、`amountMinimum`、`amountMaximum`、`chooseAmountFirst`、`capabilityUnavailable`；最低额和最高额分别要求 min、max 字符串参数。公告四条为 label、close、previous、next。

逐语言回读公开 interface，每种语言从 1,499 个键增至 1,670 个键，十七个命名空间的当前完整契约、ICU 参数与标签校验通过，缺失数为零。原有 1,499 条译文逐值保持，语言配置保持。消息文档从 176 份增至 187 份：更新二十二份既有 site/payments 文档，创建十一份 playground 文档，其余 154 份文档的内容、修订、指针及时间逐值保持，最终没有未发布草稿。不存在本地运行时翻译回退。

所有写入都经正式 documents update/create 和 publish 接口，使用当前 revision 与独立发布幂等键。旧文档保存前、所有文档保存后均执行 publish 模式预检。新建前的独立 validate 操作因身份字段只写规则返回 403，正常 create 仍执行原生校验；没有修改权限或绕过正常写入校验。

## 充值规则更新

原服务不认识五个新增 payments 键；发布预检返回 invalid_message_contract。按用户要求直接执行 CLI update 也得到 HTTP 400、invalid_input，字段诊断 messages / invalid_message_contract，requestId 为 6a740fca-2a5c-4137-b9e3-e5b58bac8fd4，没有保存或发布该失败请求。

用户明确授权“更新 CMS 规则后继续用 CLI 补齐”。基于实际线上提交 5bc822d061e1c3845e5ca14b2583dc67b2261555，只追加五条可选规则和十二语言初始化译文；旧必需键、未知键拒绝及 ICU 约束保留。消息集合升级为 schema6 / software-messages.v10，保留旧定义；标准生成 0021_payment_feedback_messages.sql 及 plan，新增六张投影表，没有删除或改写旧表。

生产发布为 20261110-payment-feedback-schema6。离线包 SHA-256 为 4e3d51cd22231bcc6a1db2ea7e6f6d66e0e6c8d6f53c52d7d4072fb95c083fde；运行镜像身份为 sha256:5a891d8de6c76db8391def771ed6634624585edc92753771177ac516be506e1d，配置身份为 sha256:90b9085687f21111e342224f0c14771e098533a9a66e2a88b2bc8e05ae9e0177。源代码补丁已同步至 CMS main 工作区，并保留在本地审计目录。

停写后备份数据库、素材与配置，校验备份归档和摘要，再以同一候选执行迁移及运行角色授权。迁移前后 384 份文档、666 份修订和 377 份发布的身份摘要保持一致。正式 check 通过，两个 API、两个 Admin 健康，两个 worker 的本次启动检查通过，六角色重启数均为零；巡检恢复 active，OneAster /health/ready 返回 ready:true。

有效备份位于 /var/backups/new-cms/20261110-payment-feedback-schema6-pre-migration-2。首次备份工具连接方式错误，预检阶段已恢复旧服务，没有进入迁移；修正 libpq 环境参数并在线确认连接与 schema5 后继续。一次重试被正常巡检持锁拦截，没有改变服务；有序停止巡检后完成迁移。schema6 激活前固定前向恢复指针，成功后移除不兼容的 previous 链接。旧发布目录保留审计，不能直接回退 schema5 二进制；数据库恢复须停写并审核后续编辑边界。

## 源码核对

源码核对 768 处静态翻译调用；展开可求值条件分支后为 887 处，另独立有界核对约 165 个动态映射路径。HomeUiProvider / PricingProvider 组装的六十二处消息单独识别。发现视频设置使用不存在的 playground.advancedSettings、图生视频失败及空结果使用不存在的 playground.unavailable；客户端分别改用已发布的 playground.settings、site.contentFeedback.unavailableDescription。三条组件回归在修复前因缺键失败，修复后通过。当前 main 已包含这两处修改；本任务没有重新部署客户端，它们随客户端发布生效。

## 实际验证与授权范围

| 验证对象 | 结果 | 单元用例 | 接口用例 | 浏览器 |
| --- | --- | ---: | ---: | --- |
| 客户端本次修改完成时 | lint、typecheck、build、test 通过 | 375 文件 / 4471 例 | 包含于单测 | dev 14 + production 14 冒烟 |
| CMS Linux 候选 | lint、typecheck、build 通过 | 606 文件 / 4559 例 | 12 文件 / 39 例 | 完整门禁未通过，见下文 |
| CMS 定向规则及迁移 | 通过 | 七文件 42 例；增强支付发布旅程后相关两文件 13 例；迁移清单 17 例 | 原生 CLI 实际写入与回读 | 不以局部结果冒称完整门禁通过 |

| 覆盖率范围 | Statements | Branches | Functions | Lines |
| --- | ---: | ---: | ---: | ---: |
| 客户端完整单测 | 87.28% | 82.84% | 86.79% | 89.89% |
| CMS Linux 完整单测 | 93.09% | 87.17% | 95.81% | 95.67% |

以上覆盖率通过各仓库配置内的匹配范围门禁，不表示全仓所有文件或所有指标均达到统一 90%。

CMS 完整浏览器门禁在未修改的 admin-assets.browser.spec.ts 开发模式媒体上传流程触及原有 30 秒期限；生产同用例通过。本机同一开发模式文件按原参数定向复跑一例通过（13.8 秒）。Linux 浏览器截至失败执行八组，二十三例通过、一例超时，后续组未运行。没有添加 skip、弱化断言、放宽超时或降低覆盖率。

用户明确确认“按已验证范围发布，继续 CLI 补齐”。按此例外，仅重新构建并复用正式打包和最终运行镜像检查，不再运行全量测试。离线包校验及六角色运行、健康、静态资源和匿名访问保护检查通过；不能将此次发布描述为 CMS 四门完整通过。首次完整单测的迁移清单断言漏追加 0021 已同步，最终 4559 例全部通过；客户端最初的沙箱端口限制与构建/类型生成竞争已在顺序重跑后通过。

独立审查覆盖规则、迁移、动态消息映射及生产协调脚本，已处理停写恢复边界、前向恢复指针、一次性进程超时和清理一致性问题，没有剩余阻断发现。本任务未执行 Git 提交或 push；保留并行工作，未使用 stash 或 reset。

非敏感审计在 output/cms-messages-2026-11-10/：audit.json 为缺词基线，result.json 为最终公开回读，payments-publications.json 为充值发布回执，verification-scope.json 记录授权范围，production-health.log 记录正式健康检查。该目录不是运行时消息源。备份凭据仅保存在服务器受限文件，没有写入本地审计或命令参数。

发布后按容器 ID、镜像 ID、状态、启动时间和重启次数比较，同机其他七个容器保持一致。本次专用上传目录、解压副本、临时数据库、验证容器及验证镜像已清理；正式发布目录、完整发布包、源码补丁、审计日志和有效备份保留。临时隔离工作树的十三个文件逐字节匹配 CMS main 后已移除。清理后正式 Docker check 通过，巡检 active，客户端 ready:true。

## 旧文案修正与本地清理

首次补词仅校验缺键，保留已有译文并不代表已有文案符合当前行为。用户指出模型选择器的旧文案后，核对发布前快照确认“仅看已选”和“已选 {count} / 50”原已在线上，上次补词保持了这两个旧值。随后通过 CMS CLI 在十一种启用语言修正 `keyCreation.onlySelected`、`selectionCount`，中文为“全选”和“已选 {count}”；公开回读通过，其他词条保持。记录在 output/cms-key-picker-copy-2026-11-10/。

对照当前控件和 new-gateway 接口，又通过 CLI 修正十一种语言的六条旧说明：`keyCreation.modelHelp`、`budgetInvalid` 和 `console.keyPage.modelsHelp`、`expiryHelp`、`liveValidation`、`liveBudgetHelp`。共更新 66 条译文，2026-11-10 04:47:41 UTC 完成全部公开回读，其他词条保持。名称上限为 50 个 UTF-8 字节，额度、模型和到期时间均选填；删除旧的 80 字节、365 天限制和固定额度上限说明。记录在 output/cms-key-help-copy-2026-11-10/。这些线上文案修改没有重新打包、部署或执行全量测试。

按用户要求，本地当前初始化、契约来源和测试资源同步上述八条文案；CMS 删除未被任何源码引用的 ui-message-contract.v12.json 和 ui-message-seeds.v12.json，只保留实际加载的完整资源。现有 oneaster-ui.v11 持久化身份及原生历史迁移保持，发布前快照只作为历史证据保存在审计目录，不参与初始化和运行时读取。

同时删除过期且与当前消息交接重复的 docs/features/console-core-api/KEY_MODEL_SELECTION.md，将设计文档引用统一指向当前消息交接，并同步其密钥可选字段与 50 个模型上限说明。此次本地清理使用现有消息契约、语言完整性和模型选择器检查：客户端 3 文件 / 60 用例、CMS 1 文件 / 8 用例通过；资源格式通过。未重新运行全量 lint、typecheck、build、浏览器测试或覆盖率，也未提交、push 或部署。
