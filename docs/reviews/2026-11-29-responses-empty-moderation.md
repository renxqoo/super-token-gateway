# Responses 空输出审核与模块清理

本轮延续 [上次审查](2026-11-29-module-cleanup-followup.md) 的 Responses 空分道问题。基线为 `codex/gateway-throughput-main` 上已存在的工作树改动。

## Responses

自定义流末审核在没有文本或拒答分道时仍可返回文字。旧实现只发出固定 `msg_0` 增量，终态继续使用原供应商快照。有工具项时，旧增量还可能使用已有的输出位置。转换流可能在 `response.created` 前发送它。WASM 适配器给出终帧但缺计量或结算失败时，旧路径也可能先发通知。

审核通知现在以一个新助手消息追加到已脱敏的终态输出。此前缓冲的供应商事件依原有逻辑处理，通知的六个生命周期事件置于实际 `response.completed` 或 `response.incomplete` 之前。完成状态、不完整原因、原工具项及用量字段沿用供应商终态。供应商提供聚合文本时，终态将通知加入该字段。网关使用输出数组长度分配位置，通知 ID 与终态中已有项目的 ID 不重复。通用流构建器的旧 Responses 分支已删除。

- **同一通知在实时消费与终态消费中相等。** 追加操作只构造一个最终消息对象。它供项目结束帧和终态数组共同使用，内容完成相关帧也引用同一文本。测试核对 ID、输出索引、内容索引、增量、结束帧及终态。已知序列号的上游终帧为 `N` 时，插入事件占 `N` 至 `N+5`，终帧改为 `N+6`。该编号推导以此前事件已经有序为前提。原生审核流程的多个工具项目仍存在前置帧缓冲重排的反例。2026-11-30 复核：该反例属于 Chat、Messages 与 Gemini 审核流程，工具之前待审的文字被移到全部工具之后，由 `7f2c17b` 修复，见 [流式完成顺序](2026-11-30-conversation-stream-order.md)；Responses 审核流程在修复前后均保持原有顺序。无编号终帧沿用无编号。编号越界、原始 JSON 精度下的非整数、显式畸形输出以及重复或乱序终止会返回错误。 [生命周期性质](../../apps/gateway/src/__test__/responses-empty-moderation.test.ts)
- **通知只在结算成功后可见。** 先准备受终态字节上限约束的通知和终帧，再使用原始用量结算。成功后才发送。无有效终帧、缺用量或结算失败时的定向用例均不包含通知。中途取消沿用流写入器的取消门控。 [失败与结算](../../apps/gateway/src/__test__/responses-empty-moderation.test.ts)
- **供应商用量与审核文字独立。** 通知在供应商输出计量完成后才构造，不参与 Tokenizer 估算或扣费。空输出场景的结算输出仍为零，原有工具项用量保持真实值。 [原生与跨协议用量](../../apps/gateway/src/__test__/responses-empty-moderation.test.ts)

## Ledger 与 Console

- Ledger 合并四处相同的供应商候选预扣构造，保留各入口的账户锁、时间、切换策略与资金流转。使用 PostgreSQL 检查单笔、队列及复用和新分配路径，并枚举带价格与无价格版本。只有提供价格版本时才保存相关调整，价格快照照原有条件保存。 [供应商切换性质](../../tests/integration/ledger-supplier-switch-properties.test.ts)
- Console 客户和管理账单共用金额及小数格式化。移除只在消费端存在的 snake_case 输入别名，Gateway 内部账单与分录查询使用 Drizzle 返回的 camelCase 字段。对外字段、账户映射及客户白名单保持契约。对真实的历史 `billing_price_id = NULL` 行，序列化时继续省略该字段。 [账单端到端回归](../../tests/integration/console-api-billing-outbox.test.ts)

生产代码按前一轮的统计口径由 76,371 行变为 76,415 行，净增 44 行。

## 验证

各批均通过 `bun run verify`。Responses 新增 16 项回归，Ledger 新增 4 项持久化性质测试。Console 扩充现有账单集成场景，故意移除空值省略处理时在目标断言失败，恢复后通过。

| 批次                           | 单测 | 集成 |
| ------------------------------ | ---: | ---: |
| Responses 生命周期以及错误处理 |  592 |  397 |
| Ledger 供应商切换              |  592 |  401 |
| Console 财务投影               |  592 |  401 |
| 完成精确序列号复查后的最终版本 |  593 |  401 |

另通过 15 项 LiteLLM 用例、HTTP/2 断开、DeepSeek 和 MiniMax Tokenizer 资产回放。PostgreSQL 与 Redis 切换演练各处理 12 笔取消，各派发和结算 12 次且没有开放预扣。Redis 演练观察到 1 次已确认配额更新丢失。
