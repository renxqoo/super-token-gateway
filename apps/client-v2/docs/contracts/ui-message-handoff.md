# 界面消息接入

客户端使用唯一一套无编号消息规则。CMS 管理文案、草稿、发布与原生历史，客户端不选择、比较或创建消息版本。

交付文件：

- `ui-message-contract.json`：当前完整消息契约，包含 35 个命名空间、2681 个消息键及其 ICU 参数和富文本标签规则。
- `ui-message-seeds.json`：唯一完整初始化与测试资源，提供 12 组语言资源，包含工单、模型目录及本地时间说明文案。
- `src/i18n/message-contract.json`：唯一客户端命名空间清单。
- `src/i18n/message-contract/`：各命名空间的键、ICU 参数和富文本标签规则。

运行时请求 `/v1/public/interface` 或 `/v1/public/interface?locale=<已发布语言代码>`，响应读取当前 CMS 发布的 messages，不要求消息版本字段。外层公共 HTTP 协议、内容 revision、CMS versionId 和原生历史继续使用既有机制。

不保留旧版消息交接稿、版本化增量文件或测试装置的文案覆盖补丁。文案变更直接更新当前完整资源，CMS 的原生修订和发布历史由 CMS 管理。

模型目录使用 `catalog.directory` 下的 18 个界面消息：`eyebrow`、`filterModels`、`clearFilters`、`availability`、`onlyCallable`、`priceNotice`、`referencePrice`、`discount`、`status`、`noPrice`、`off`、`available`、`unavailable`、`perImage`、`perSecond`、`perMillion`、`billedPerImage`、`billedPerSecond`。CMS 需要对每个实际启用语言补齐并发布这些键；仅修改本地种子不会改变线上文案。运行时缺键或 ICU 格式错误时，模型广场继续加载模型并显示消息键，同时在控制台警告，不使用本地翻译兜底。

语言路由只校验 CMS 发布的语言配置。客户端运行时校验消息数据的对象结构、键名和大小；缺少命名空间或单条文案不会阻断路由，next-intl 在实际使用处显示完整键名并输出控制台 warning。服务端直接读取文案的 metadata 与 `llms.txt` 使用相同键名回退。初始化种子与客户端完整契约要求全部已定义消息；CMS 规则保留既有必需键，允许目录新增可选键逐项补齐，对提供的词条继续校验 ICU、标签和大小，未知键仍拒绝。补词后的公开读取须通过客户端完整契约检查。运行时不使用本地翻译兜底。工单入口和路由不因 support 文案缺失而隐藏或停止请求 Core，业务能力仍按 Core 结果处理。

## CMS CLI 同步

使用 CMS 仓库的 `bun run cli`，通过明确的 `CMS_API_ORIGIN` 选择目标服务；先运行 `auth status` 核对已有登录，不输出凭据。

1. 通过 `public-content interface` 读取当前默认语言、实际启用语言和发布消息，逐语言对比完整消息契约，并检查 ICU 参数和标签。使用 CMS 的实际语言代码，不从本地种子推导启用语言或自动新增语言。
2. 使用 `collections get` 核对 `message-rules` 和 `message-bundles` 的发布能力，通过 `documents list/get` 读取并备份目标命名空间的现有规则、各语言文案、revision 和发布指针。若有草稿，先核对其变更及归属。
3. 已有命名空间要增加词条时，先把新增的可选规则合并到该命名空间的 `message-rules` 文档。每行填写 `key`、英文 `source` 和 `required: false`，CMS 从英文原文解析 ICU 参数和标签。规则已发布且签名一致时可直接处理翻译。需要新增时使用 `documents create`，更新时保留既有规则并使用最新 revision 运行 `documents update`。用 `documents validate` 对候选规则进行发布模式校验，并用草稿最新 revision 发布规则。原有内置词条改译文可以直接更新文案包。
4. 在目标语言现有 `message-bundles` 文档上补齐新键，按交接清单修改指定的既有文案。保留其余译文及身份字段。`zh-Hant` 可取用繁体中文测试资源，保留 CMS 的语言代码。
5. 对合并后的文案运行 `documents validate`，设置 `mode: "publish"`。收到 `invalid_message_contract` 时核对已发布规则、ICU 参数及标签。校验通过后，以最新 revision 更新，使用返回的 revision 和唯一 `idempotencyKey` 发布该语言文案。
6. 逐语言回读公开 interface，核对本次词条、完整契约及 ICU，并逐值检查本次范围外的译文。记录实际发布与回读结果。

## 验收与回退

检查工单导航、表单、四类问题、四种状态、错误、管理员界面和截图反馈；检查中文、RTL、窄屏以及 CMS 文案修改生效。工单正文来自网关，始终按纯文本展示，不经过 CMS 翻译。

文案恢复通过 CMS 原生历史生成草稿，校验后独立发布；不回退客户端消息版本。工单与截图仍归网关，不因文案恢复而删除。

充值金额格式错误使用 `payments.invalidAmount`，NOWPayments 动态范围使用 `payments.amountMinimum`（`min` 参数）和 `payments.amountMaximum`（`max` 参数）。Stripe 的商品单价、购买数量和范围限制由统一预览接口判断。支付行复用已发布的支付金额、预计积分和金额限制文案；步长及报价错误显示 Core 返回的提示。对应译文已纳入完整消息契约、初始化种子及测试资源；客户端上线前需要在 CMS 实际启用语言中补齐、验证并发布，不能只更新本地资源。

初始金额留空时，金额区使用 `payments.chooseAmountFirst` 提示如何查看支付方式。选择档位或输入有效的正金额后才显示支付方式区。能力读取失败使用 `payments.capabilityUnavailable`。

2026-11-10 线上全量核对和补词结果见 [CMS 缺词核对与补齐](../history/cms-messages-2026-11-10.md)。公告、Playground 及上述五条充值消息已在全部十一种启用语言补齐并发布，公开 interface 当前完整契约缺键数为零。

密钥模型选择器的 `keyCreation.onlySelected` 表示全选，`selectionCount` 只显示已选数量（中文为“已选 {count}”）。密钥名称上限为 50 个 UTF-8 字节；模型范围、额度和到期时间均选填，模型最多选择 50 个，额度不超过钱包余额且最多四位小数，到期时间填写时须为将来时间。当前初始化种子、契约来源文案及测试资源采用相同规则，不能用旧发布快照重新初始化。

## 表单提示文案

字段说明先描述如何填写，以及留空后的实际结果；校验提示直接给出修正方法。采用简短、常用的表达，避免只列出内部约束或重复“选填”。数量、金额精度、编码长度与时间限制必须与实际校验一致，不将字节数写成字符数。含示例的数字输入说明应使用控件实际接受的格式。单条提示可省略句号，多句说明保留必要标点；各语言保持相同业务含义与 ICU 参数。

表达方式参考 [Ant Design 文案规范](https://ant.design/docs/spec/copywriting)。文案发布与验证记录见 [表单提示优化](../history/form-hints-2026-11-10.md)。

## 视频价表

`cmsModel.officialPrice` 用于视频规格价格的官方价列，英文原文为 “Official price”，无 ICU 参数。它是独立的可选 CMS 规则，保留既有 `referencePrice` 的解释文案。已在正式 CMS 的 11 种启用语言发布并回读该词条。

`cmsModel.currentPrice` 用于视频价表的当前价列，英文原文为 “Current price”，无 ICU 参数。该独立可选规则及其译文已在正式 CMS 的 11 种启用语言发布并回读。

`cmsModel.unitItem` 为 Core 未提供可用计量标签的计数费率提供单位，英文原文为 “item”，无 ICU 参数。尚未提供该词条的 CMS 语言展示每一个计费单位。

## 充值摘要文案

`payments.estimate` 用于订单金额摘要；充值入口展示格式化的美元报价。金额与积分参数均由组件按当前语言格式化后传入。简体、繁体、日语和韩语资源采用相同的支付与接收表达，其余现有语言沿用对应含义。`billing.live.walletHint` 没有消费者，已从当前完整契约及初始化资源移除，钱包卡片后不再显示账务换算说明。

文案仍从 CMS 发布结果读取，修改本地种子不会改变 CMS 中的已有译文；发布前按上述原生流程核对并更新实际启用语言中的 `payments.estimate`，不连带发布其他草稿。摘要不是订单成功或钱包到账状态，实际结果继续以 Core 为准。


## 充值预览

报价加载动画使用 `payments.previewLoading` 作为读屏名称。报价变更和不可用状态分别使用 `payments.previewChanged` 和 `payments.previewUnavailable`。本金、积分和费用模式读取 Core。付款入口在渠道名称旁展示已取得的美元报价。优惠码在支付页面应用。

以上消息已包含于完整契约、五语言初始化种子与十二语言测试资源。客户端运行时只读 CMS 发布消息；CMS 必须接受这些键，并在实际启用语言中补齐与发布。十一种线上语言的发布及逐语言公开回读已通过，见[充值预览消息验收](../history/cms-payment-preview-2026-11-10.md)。本地文件更新本身不代表 CMS 已发布。


## 充值入口与托管收银台

`payments.cardAndWallets` 用于银行卡及数字钱包入口，稳定币入口在各语言下均显示 `crypto`。所有支付行使用 `payments.quote` 标注成功返回的报价。稳定币入口等待用户选网时使用 `payments.selectNetwork` 提示操作，弹窗标题也使用该文案。稳定币金额低于 Core 返回的下限时，在渠道内通过 `payments.amountMinimum` 显示当前语言的最低美元金额。等于下限时可选择支付网络。`payments.paying` 显示「正在打开收银台…」，同时用于预开标签的无障碍状态。

`payments.presetCreditBasis` 解释快捷金额旁的积分面值，按钱包的 US$1 = 100 积分展示，支付方式旁的美元金额来自 Core 报价。该说明没有 ICU 参数。

当前完整契约、种子和测试资源沿用通用限额文案。下表记录正式 CMS 已发布的可选词条，其中 `stablecoinThreshold` 仅供旧版客户端读取。

| key | 英文 source | required |
| --- | --- | --- |
| `cardAndWallets` | Cards and digital wallets | false |
| `stablecoins` | Stablecoins | false |
| `presetCreditBasis` | At wallet value, US$1 equals 100 credits. | false |
| `stablecoinThreshold` | Stablecoin payments are available for amounts over {amount}. | false |

2026-12-02 已通过 CMS CLI 向正式 CMS 的 11 种启用语言发布这四个词条，并同步 `chooseAmountFirst` 和 `paying`。共核对 66 个译值，64 个发生变化，德语与日语的 `paying` 原值已符合要求。逐语言回读公开 interface，确认全部 99 个充值词条通过客户端消息契约与 ICU 校验，六个目标词条以外的译值与发布前一致。已发布的 `previewNetUnknown` 继续供旧版客户端读取，新版充值页在支付方式名称旁展示美元金额。 同日通过 CMS CLI 发布并回读了全部 11 种启用语言的 `presetCreditBasis`，仅保留美元与积分的换算说明。

## 控制台消费统计文案

`analytics.core.requests` 表示消费日志记录数，`tokens` 表示已聚合总 Token，`charge` 表示已记录消费，`trend` 表示总 Token 聚合趋势，`empty` 表示无匹配记录。`attribution` 说明消费日志与 Token 窗口不同、Token 按 UTC 日及完整小时聚合、可能存在延迟或缺失，并指明 Token 范围在图中单独显示。六个既有键均无新增 ICU 参数，完整消息来源与测试资源已同步；上线时需按本文 CMS CLI 流程核对并更新实际启用语言。更新本地资源不代表 CMS 已写入或发布。

## 企业团队控制台文案

`teams` 提供团队管理、站内邀请、成员额度、密钥归属、成功结算用量和写入恢复界面的文案。它随控制台路由作用域加载。启用团队界面前，在目标 new-cms 对实际启用语言补齐并发布该命名空间，逐语言核对公开界面接口。该命名空间的 12 组翻译位于 `src/i18n/testing/resources/teams/`，可供 CMS 同步使用；客户端测试资源不会用于生产回退。

资金流水使用 `teams.deduct` 作为扣减积分的表格、筛选和小计文案。英文为“Deduct credits”，无 ICU 参数，随团队命名空间同步至 CMS 的实际启用语言。

团队管理页在已确认列表可读且没有团队时显示 `teams.noTeams`。列表不可读时使用 `teams.workspacesUnavailable`，随团队命名空间同步至 CMS 的实际启用语言。

团队详情使用 `noMembers`、`noSentInvitations`、`noUsage` 和 `noFundingHistory` 显示已确认的空态。成员列表只有负责人时直接显示成员表，具备邀请权限时显示发送邀请按钮。`teamAwaitingProvision` 用于待开户团队，`invitationSent` 用于发送成功的提示。按用户名邀请使用 `inviteeUnavailable` 提示无法邀请的目标，使用 `invitationRecordUnavailable` 提示无法读取的记录。上线前同步这些消息以及 `overview`、`members`、`received` 和 `invitations` 的更新。

企业成员总览使用 `teams.memberActivity` 展示个人请求用量、近期请求和状态。请求趋势使用 `trend`。请求数、使用模型数、已记录实扣和已记录 Token 分别使用 `requests`、`models`、`recordedCharge` 和 `recordedTokens`。数据受查询上限约束时使用 `limited`，缺少实扣记录或完整 Token 记录时分别使用 `unreportedCharge` 和 `unreportedTokens`，三条提示均接收按当前语言格式化的 `count`。同步 CMS 时，按上文流程追加可选规则，英文原文见初始化种子中的 `en.teams.memberActivity`。

邀请列表成功返回空且没有待确认操作时，不显示「收到的邀请」区块。

个人资料页和账号菜单使用 `console.profile`。完整契约、初始化种子和各语言测试资源均包含该组消息。上线前须在目标 CMS 的实际启用语言补齐并发布。

## 注册邮箱验证

注册复用邮箱、发码与倒计时文案，验证码提示按六个字符显示。新增 `auth.validation.usernameTaken` 与 `auth.verification` 消息用于邮箱占用、验证码失效、发信失败、发信或注册结果不确定，以及能力切换。启用邮箱验证前，在 new-cms 实际启用语言中发布相应消息并回读公开 interface。
