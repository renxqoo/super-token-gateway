# Chat、Messages 与 Gemini 的流式完成顺序

本轮针对 `97f7ace` 上复现的计量、审核和协议转换问题。相关用例通过 Gateway 的推理入口观察 SSE 与账本结果，跨协议单测另外核对译码器每次读取时可发送的帧。

- **计量样本单调。** Chat 渠道声明用量别名后，Gateway 用同一高水位校验原生字段与别名。计量解析器只提供本帧实际报告的归一值，继承字段继续参与归一化。新文本可以使旧用量失去结算资格，比较仍保留高水位。非终态的零输入占位仍按暂报处理。因此每个新样本都至少等于先前已接受值。同帧两个来源不一致时立即报错。 [用量回归](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- **完成帧受结算约束。** WASM 渠道的 Chat、Messages、Gemini 以及旧版 Completions 在识别完成原因后暂存后续输出。审核和用量校验完成后准备待发数据，成功结算后释放。WASM 在完成标记后只接受协议允许的尾帧。与完成信号同帧的正文一起等候结算。失败路径发协议原生错误。 [完成门回归](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- **审核和结构位置分别追踪。** Chat、Messages 和 Gemini 每条响应共用一个审核会话。工具、块和签名保留原有顺序，审核保持文字坐标时，已获批前缀可以及时发出。终审改写后的文字按原文边界映射，优先使用共同首尾、原文包裹关系和能够唯一匹配的邻接文字。整体改写缺少匹配时，按原始区间比例分配。输出分段保留 Unicode 字符边界。带签名的部件整段发送一次，文本为空时也保留签名。改写移除对应的原始 token 概率。原文、批准后的文本和待发后缀各有 8 MiB 字节预算，输出分段上限为 128。内部重编码的帧使用审核预算。 [审核顺序与预算](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- **工具位置和完成原因取决于目标协议。** Chat 的工具索引独立从零分配。Messages、Gemini 和 Responses 按有序来源中工具的首次出现确定其输出位置，工具之后续接的文字或推理开启新的输出块或项目。完整的 Gemini 工具可即时编码，块结束可释放已完整的 Anthropic 工具。Chat 转为 Responses 时，文字与推理分别写入各自的项目，工具统一缓冲到文字之后。等待期间相邻且属于同一块的文本可合并。已完整的缓冲前缀逐段释放，临时字节额度随释放回收，首文本标记按实际发帧计算。显式安全拦截和长度限制仍有优先级，含工具的正常完成映射为 Chat 的 `tool_calls`。 [转换回归](../../packages/ai/src/protocol/__test__/stream-conversion-order.test.ts)
