# 管理后台资金划转

平台管理员在「财务与对账 → 资金划转」选择转出及转入组织的所有者和计费账户。转出用户和转入用户必须不同。同一用户名下的不同组织或账户之间也不能划转。币种跟随转出账户，只能转入同币种账户，包括 POINTS 到 POINTS。单笔最多动用 16,384 个批次，每批两行分录，符合账本行号范围。可划转额按单笔上限展示。金额按 18 位小数精确处理，必须为正，原因必填。提交前展示双方可用余额变化并二次确认。余额预览不锁定资金。

## 范围和账务

仅转出未预扣、未分配成员、无到期和使用限制的 CASH 批次。排除赠金、赠送积分、授信和租约占用。双方账户须启用，钱包无冻结和未清欠款。仅在 Gateway 账本库内操作，按固定顺序锁账户和钱包，在锁内复核资金。禁止用两个调账请求拼接。以一个 TRANSFER 日记账记录各批次借贷，划转单号同时为日记账 ID。扣减原批次的可用额并增加 adjusted_atoms，接收方按原批次创建等额现金或付费积分。划转本身不算充值、消费或收入。

付费积分经多次划转仍关联最初的购买批次。原订单只能退回原批次剩余可退积分，转出的部分不能再由原订单退款。转入账户及其企业成员实际消费时，计入原订单收入确认。纠错需反向发起新划转，保留原单。

## 接口和部署

- 管理端 GET /admin/v1/billing-accounts 支持 owner_user_id。GET /admin/v1/finance/billing-accounts/:billingAccountId/transfer-balance 返回可用额、可划转额和阻止原因。账户、组织或所有者停用时返回 HTTP 409 和 `account_disabled`。内部余额查询必须传入 `currency`。
- POST /admin/v1/finance/transfers 接受 external_ref（一次操作的 UUID）、source_user_id、source_account_id、target_user_id、target_account_id、currency、amount_decimal 和 reason。服务端校验归属并转换为网关账户 ID。若双方用户相同，返回 HTTP 400 和 `validation_error`，不产生划转单或账本分录。重试同笔操作时保持参考号和内容不变，变更意图返回冲突。超时后管理端先按原参考号查单。查到成功回执时展示单号，不再提交。未找到回执时允许管理员再次确认后以原参考号重试。查询失败时只能重新查单或关闭。
- GET /admin/v1/finance/transfers 按 limit、offset 分页，可用 reference 精确查单号或参考号。列表包含完整成功回执和双方余额快照，可直接查看详情。拒绝或事务回滚不生成成功单。Gateway 单据保存实际操作人，Console 记录管理审计。
- 管理端通过 `@gateway/contracts/wallet-transfers` 使用划转契约。Gateway 与 Console 共享契约版本 12。先在隔离库验证同币种、跨用户、并发重试、余额不足、失败回滚、积分来源及守恒，再验证管理接口与浏览器交互。上线先按当前版本完整执行 Gateway 迁移并应用 `infra/postgres/roles.sql`，再更新 Gateway、Worker、Console 和后台。0081 创建划转单及批次来源，0085 为企业积分来源建立索引。划转日记账每个批次由相邻的偶数行和奇数行组成，前者转出、后者转入。数据库按日记账、时间和行号核对每对分录的币种、账户、方向和金额，任何一对不平衡都将回滚整笔操作。停用时关闭入口并保留单据、批次和账本，不删除已入账数据。
