# DeepSeek 和 MiniMax 官方流式响应回放

2026-11-29（UTC+8），本地 Gateway 通过 DeepSeek `deepseek-flash` 和 MiniMax `MiniMax-M3.1-Flash` 官方渠道发送了相同的多轮对话。`conversations.json` 保留完整输入、两种实际发送的请求形状和测试时的本地价格。两个 SSE 文件保留整个上游响应，包括思考和正文增量、最终用量和结束帧。补全 ID、创建时间和系统指纹已替换为占位值。

用以下命令在 PostgreSQL 测试库回放，不接触供应商 API。

```sh
bun --env-file=.env.local test tests/integration/gateway-recorded-provider-billing.test.ts
```

| 模型               | 非缓存输入 | 缓存读取 | 输出（含思考） | Gateway 用户扣费 | Gateway 供应商成本 |
| ------------------ | ---------: | -------: | -------------: | ---------------: | -----------------: |
| DeepSeek Flash     |        126 |        0 |     422（102） |    USD 0.0002721 |       CNY 0.001814 |
| MiniMax M3.1 Flash |         42 |      256 |      371（49） |    CNY 0.0015516 |      CNY 0.0015516 |

测试按上游 usage 校验归一化后的用量，检查相同的对话在当前路由发出完整请求并完整回传 SSE，最后校验扣费金额和预扣释放。官网公开价复算得到 DeepSeek `(126 × 1 + 422 × 4) / 1,000,000` CNY，MiniMax `(42 × 1 + 256 × 0.1 + 371 × 4) / 1,000,000` CNY。MiniMax 实测渠道使用订阅 Key，费用列是 Gateway 按配置记录的成本。 [DeepSeek 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) · [MiniMax 价格](https://platform.minimax.cn/docs/pricing/overview)

## Tokenizer 实测

用 `tokenizers 0.23.3` 渲染官方公开模板，思考文本与可见正文分别拼接后重新编码。输入计数为包括缓存读取在内的总量。

| 模型资产版本                                        | 本地输入 / API 输入 | 本地输出 / API 输出 |             输出补入模型边界标记后 |
| --------------------------------------------------- | ------------------: | ------------------: | ---------------------------------: |
| DeepSeek `08c8657f02291e11b6f6b63e0e16014f8e748518` |           126 / 126 |           421 / 422 |               加思考结束标记后 422 |
| MiniMax `ce7f4df87d2e05262f5775f373dac4772f134041`  |           287 / 298 |           368 / 371 | 加两个思考边界及回合结束标记后 371 |

后来用同一官方中国区 Chat 端点、同一订阅 Key 和相同模型做了八组输入对照。每次最多生成 32 个输出 token。完整输入省略、显式 `max` 和显式 `low` 时，API 均报告 298 个输入 token。冷缓存与 256 个缓存命中的请求也报告同样的总输入。官方 Chat 文档说明省略档位时默认 `max`，公开模板不补默认档位。为公开模板显式传 `max`，完整对话从 287 变为 296。 [官方 Chat 参数](https://platform.minimax.io/docs/api-reference/text-openai-api#minimax-m3-1-flash-minimax-m3-request-parameters) · [MiniMax 模型资产](https://huggingface.co/MiniMaxAI/MiniMax-M3.1-Flash/tree/ce7f4df87d2e05262f5775f373dac4772f134041)

| 控制变量                       | 公开模板 | 公开模板加 `max` | 官方 API |
| ------------------------------ | -------: | ---------------: | -------: |
| 原完整对话                     |      287 |              296 |      298 |
| 去掉系统消息                   |      273 |              282 |      284 |
| 仅末条用户消息                 |      232 |              241 |      243 |
| 首条 `system` 改为 `user`      |      298 |              307 |      309 |
| 首条 `system` 改为 `developer` |      287 |              296 |      309 |

普通 Chat 对照在显式档位后仍余 2 个，`developer` 对照则余 13 个。公开模板存在多个能复现单个总数的更改，托管端使用的序列未随 Chat 响应返回。配置的中国区 Anthropic 计数端点在该轮两次探测均在响应前断开。保留各样本实测的总量和缓存分区，Tokenizer 继续作为影子比较。 [对照样本](minimax-input-calibration.json) · [官方 Anthropic 计数端点](https://platform.minimax.io/docs/api-reference/text-anthropic-api#multimodal-input)

## 取消后的真实用量

下表和 `cancellations.json` 保存采集时的历史账单。以下估算展示旧路径和 MiniMax 对照。DeepSeek 当前回放要求可验证的缓存分区，中断且未报告用量时不按字符估算扣款。四段消息分别有 108、75、11、165 个普通字符和 0、6、2、0 个中日韩文字。每段按普通字符每四个估一个 Token、中日韩文字每个估 1.5 个 Token 再向上取整，合计 27 + 28 + 6 + 42 = 103。输出沿用录制前缀估算的 163 和 87。按 `conversations.json` 的单价，若继续用旧估算，DeepSeek 客户金额为 103 × 150000000000 + 163 × 600000000000 = 113250000000000 atoms，供应商成本为 755000000000000 atoms。MiniMax 双侧各为 451000000000000 atoms。估算无法替代供应商最终用量。

| 模型               | 首包前断开        | 中途断开的 Gateway 估算（输入 / 输出） | 同一段已接收输出的 tokenizer 计数 |
| ------------------ | ----------------- | -------------------------------------: | --------------------------------: |
| DeepSeek Flash     | `UNKNOWN`，未扣费 |                              157 / 163 |                               194 |
| MiniMax M3.1 Flash | `UNKNOWN`，未扣费 |                               161 / 87 |                               126 |

请求已派发、首包前断开且无法确认上游是否执行时，[回放用例](../../integration/gateway-recorded-provider-billing.test.ts)要求客户预扣处于 `UNKNOWN`、登记 `NO_OUTPUT` 并保留全部冻结，已扣金额为零。财务复核后执行 `RELEASE` 才解除客户冻结。供应商尝试仍为 `UNKNOWN`，继续独立核对。中途断开回放重放相同多轮请求与实际收到的 SSE 前缀，客户端取消后观察上游关闭，并用同一个幂等 Key 验证只有一次派发。DeepSeek 分区未知，客户和供应商均待核，客户保留原冻结且零扣款。MiniMax 沿用原有规则，仅扣一次。真实前缀独立保存在 `deepseek-cancelled.sse` 和 `minimax-cancelled.sse`。DeepSeek 回放采用有隔离账单增量证据的那笔中途取消。表中 tokenizer 输出含模型边界标记。

首包前断开时，探针确认请求已写入上游连接，尚未收到上游响应字节。中途断开时，两家均未返回最终 usage。四次取消均由 Gateway 主动结束上游连接，客户端发出取消至连接关闭均小于 3 毫秒。MiniMax 订阅明细按小时合并，本次无法按补全 ID 匹配。

DeepSeek 另发了一笔中途取消。在按实际 API Key 筛选的两次官方导出之间，仅增加 1 笔、126 个未缓存输入 token、0 个缓存读取 token 和 260 个输出 token。官方金额增加 CNY 0.001166。Gateway 以 157 输入和 163 输出估算，计 CNY 0.000809，少记 CNY 0.000357。这一笔已接收的思考加正文是 193 token，加上思考结束标记是 194 token。导出结果表明，仅靠 Gateway 已收到的内容仍无法还原全部上游结算用量。 [DeepSeek 用量页](https://platform.deepseek.com/usage) · [MiniMax 订阅用量页](https://platform.minimax.cn/console/usage)

随后单独重跑 DeepSeek 首包前取消。请求写入后在上游返回任何字节之前关闭连接。6 分 15 秒后的同 Key 官方导出中，请求数、各项 token 和金额的增量均为零。Gateway 没有扣费，预扣仍处于 `UNKNOWN`。
