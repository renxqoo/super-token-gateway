# 具名回归的来源与入口

基线 `9ece12d` 的 97 个文件共有 417 行 `symptom:` 声明。下列链接固定到基线的具体行，每条后的提交来自 `git blame -w`。归属提交可能移动或改写过用例。一个声明可能覆盖多组输入或数个故障，同一故障也可能有多处声明。[对应现行性质、历史修复和未穷尽范围](2026-12-01-gateway-history.md)。

复核入口为 `git grep -n "symptom:" 9ece12d -- "*.ts"`。名称保留测试中的变量，实际取值见对应参数表。

## `apps/console-api/src/__test__/portal-allocations.test.ts`

- [rendering a new portal view after an ambiguous %s loses the original operation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/console-api/src/__test__/portal-allocations.test.ts#L5) · `d6c901f`
  在同一 sessionStorage 事件循环内，只清除仍与已完成请求相同的意图。先后保存 A、B，A 的迟到 POST、查询回执或 409 均须保留 B。见存储比较模型。 [现行见证](../../apps/console-api/src/__test__/portal-allocations.test.ts)

## `apps/gateway/src/__test__/adaptive-routing-stats.test.ts`

- [adaptive stream ranking treats distinct upstream protocols as equivalent](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/adaptive-routing-stats.test.ts#L7) · `30ec897`
  将 Chat/Responses 的两个流端点做四种排列，两个协议相同才能共同评分；同一路由的一元模式始终使用相同协议。 [现行见证](../../apps/gateway/src/__test__/adaptive-routing-stats.test.ts)

## `apps/gateway/src/__test__/bedrock-stream.test.ts`

- [multiline Bedrock payloads lose fields when forwarded as SSE](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/bedrock-stream.test.ts#L96) · `c39fd7f`
  分帧穷举：LF/CRLF × 3 种缩进，每个报文逐字节枚举二分切点；重组后事件名称与文本一致，换行归一且超安全整数原样保留。 [现行见证](../../apps/gateway/src/__test__/bedrock-stream.test.ts)
- [streaming multipart requests select the unary endpoint and mismatched frame decoder](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/bedrock-stream.test.ts#L104) · `c39fd7f`
  声明式 multipart 在流模式采用同一 isStream 选择目标 URI、查询参数、默认 Accept 与解码器。 renderMultipartEndpoint 将该标志传进声明式路径解析。流路径优先于普通路径，流参数仅在流模式加入。prepareUpstreamRequest 只计算一个 streamFraming，使用它的 accept 设置请求并将同一对象返回。无显式流路径时允许使用普通端点。 成立范围是已注册的三种 multipart 操作且管理配置未刻意改写 Accept。extra_headers 应用在默认 Accept 之后，声明任意自定义 header 都不影响协商并不成立；服务端是否真的按协商回传仍是另一条件。 [现行见证](../../apps/gateway/src/__test__/bedrock-stream.test.ts)

## `apps/gateway/src/__test__/billing-settlement-and-failover.test.ts`

- [a hold that closed during failover is reported to the client as a 400 request error](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/billing-settlement-and-failover.test.ts#L223) · `31ba9a4`
  故障转移时账本返回 hold_not_active，在主备报价相等、升价及降价三组情况下均返回 503 和原错误码。仅主路实际派发。 [现行见证](../../apps/gateway/src/__test__/billing-settlement-and-failover.test.ts)

## `apps/gateway/src/__test__/conversation-first-text.test.ts`

- [the first-text trace is assigned to a converted batch containing only tool frames](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-first-text.test.ts#L8) · `7f2c17b`
  有限枚举：1、2、5 个工具分别与首段文本合帧或拆帧，通过客户端实际 text_delta 标记独立核对 Gemini 转 Messages 首文本计时。 [现行见证](../../apps/gateway/src/__test__/conversation-first-text.test.ts)

## `apps/gateway/src/__test__/conversation-moderation-properties.test.ts`

- [Messages moderation moves approved text into another content block (tool only=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L23) · `7f2c17b`
  有限对照：只有工具和混合文本/工具两条 Messages 轨迹；审核后按原 block index 和结构发出内容，结束原因和账本用量保留。未生成 block 的任意排列。 [现行见证](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- [Chat moderation gives approved chunks a different response identity (converted=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L73) · `7f2c17b`
  有限对照：Chat 原生与 Messages 转 Chat 两条，审核后文本 id 与首帧相同，原生 created 保留，finish 在文本之后。 [现行见证](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- [Gemini moderation reorders tools and rounds an exact numeric argument](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L102) · `7f2c17b`
  有限枚举：Gemini 工具在四个插入位置之一，参数是大整数、负大整数或长小数；审核后文本与工具次序一致，十进制字面量不变。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [a WASM %s completion appears before settlement and loses metadata when coalesced](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L141) · `7f2c17b`
  有限枚举：Chat/Messages/Gemini WASM 混合完成帧分别尝试提交成功与失败；失败无完成、成功文本先于完成且保留相应用量。 [现行见证](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- [failed legacy completion settlement sends a successful finish reason](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L189) · `7f2c17b`
  有限枚举：Completions 的 stop/length × 成功/失败 × buffered/streaming，已交付前缀保持可见，成功提交才有 finish 及 sentinel。 [现行见证](../../apps/gateway/src/__test__/interrupted-provider-billing-properties.test.ts)
- [a separate WASM %s finish event escapes a failed settlement without moderation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L264) · `7f2c17b`
  有限枚举：无输出审核的三种 WASM 客户协议在独立 finish 上均只允许已产生文本；失败隐藏全部协议完成标志。 [现行见证](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- [live Chat moderation publishes content before the assistant role in a mixed delta](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L290) · `7f2c17b`
  有限枚举：同帧的角色及文本在 1/127/128/129/200/384 字符及两种缓冲方式下，角色先于全部正文且终态只结一次。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [Chat tools overtake an earlier text that is awaiting review](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L309) · `7f2c17b`
  普通正文、拒绝文本与两个具名工具采用五种顺序，分别经逐段或终态审核、普通或快速缓冲传输。比较客户端全部文本与调用名的相对顺序。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [Chat moderation replays stale token probabilities with approved text](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L342) · `7f2c17b`
  分数附在三段 Chat 正文的首、中、末位置。逐段或终态审核改写后输出完整大写文本且去掉原评分；相同输入关闭审核时保留原文和对应分数。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [Gemini moderation erases signatures on text and empty text parts](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L363) · `7f2c17b`
  单候选审核成功时，带签名的普通 Gemini 文本 part 保留其字段及位置，即使批准文本为空也仅交付一次。 带非 text 字段且非空的文本前后均关闭现有 lane，创建独立 atomic lane，渲染函数只替换 text。实时释放须具备整段批准文本，成功释放后移除队列项；剩余项只在终态遍历一次，atomic 即使改成空串也渲染。原本空但含元数据的 part 直接发布原对象。 保证签名与原 part 关联，不保证改写后签名仍有供应商侧加密语义。保留结构以合法帧、预算内且审核与结算成功为条件。 [现行见证](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- [many valid Messages text blocks hit a lower limit only when reviewed](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L391) · `7f2c17b`
  有限枚举：Messages 1/63/64/65/127 个文本块 × 两种读取方式，按每个索引独立比较全部原始文本。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [the moderation suffix sends an oversized approved response](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L412) · `7f2c17b`
  审核后须等待终态的后缀，在允许返回客户端之前必须同时通过内存记账和序列化后的 8 MiB 终帧限制。 未消费的批准文字、原文及结构分别按 UTF-8 字节或实际缓存长度记账。会话结束时先累计批准输出并核限，构造终帧再按实际字节逐项核限；任何异常都发生在成功 settle 和发布前。审核模式禁用中断估算，终止为 UNKNOWN 并输出错误。 8 MiB 是后缀相关预算，不能推出整个实时响应的累计字节数或进程峰值也小于该值。严格大于才触发该检查，等于仍受其他预算影响。 [现行见证](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- [fine text chunks after a Chat tool overfill the converted Messages settlement buffer (buffered=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L432) · `7f2c17b`
  有限对照：同一工具后 20000 个小文本片段分别经 buffered/streaming 转 Messages，全部字数与终态应保留；大小和数量固定。 [现行见证](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)
- [a signed Gemini text part is duplicated or dropped by review (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-moderation-properties.test.ts#L468) · `7f2c17b`
  有限对照：实时改写与结束时删空两种审核，原有 Gemini 签名必须恰好保留一次，串接文本等于审核结果加未修改部分；每个 hook 绑定一个改写。 [现行见证](../../apps/gateway/src/__test__/conversation-moderation-properties.test.ts)

## `apps/gateway/src/__test__/conversation-shared-review.test.ts`

- [an empty Gemini text fragment splits reassembly of ordinary text](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L20) · `7f2c17b`
  有限枚举：在三段 Gemini 正文每一处间隙插入 0/1/4 个空文本，只有一次末尾审核，实际正文与完整改写一致。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [a WASM %s adapter sends new output after a client-protocol completion marker](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L36) · `7f2c17b`
  有限枚举：三种协议各有合法用量/终止尾帧和非法新内容；前者照常结算，后者 UNKNOWN 且不交付完成。 [现行见证](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)
- [Gemini token scores still contain the original text after moderation (coalesced=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L79) · `7f2c17b`
  有限对照：Gemini 评分与结束同帧/分帧，输出替换后清除文字评分及均分，并保留最终用量。 [现行见证](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)
- [an explicit null Chat function_call breaks an ordinary text stream into separate reviews](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L111) · `7f2c17b`
  有限枚举：已知 512 字节窗口内，1/127/128/129 个 Chat delta 的 legacy function_call 缺失、首处 null、交替或全 null，比较审核次数、完整送审文本和最终输出。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [a Messages block decision is masked by later discarded approval output](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L137) · `7f2c17b`
  同一 Messages 回复中首个审核拒绝决定保持有效；后续块的批准内容不能将结果改为成功或生成 message_stop。 按 index 分开的是渲染位置，所有普通文字调用同一个 session.push。插件引擎的 blockedState 只从无到有，finalize 遇到该状态时返回拦截且不产生批准文字。网关先处理 finalMod.blocked 并返回，未进入成功终帧路径。 这个论证覆盖进入会话的文本与已作出的决定。送入末尾 hook 的上下文由配置窗口限定，不能把历史用例的短文本推广为任意长度全文一次送审；收费还取决于有效用量。 [现行见证](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)
- [%s structural boundaries split a single response review](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L162) · `7f2c17b`
  有限枚举：Chat/Gemini/Messages 中工具或 block 不得打断对前后文本的一次审核；按宿主位置分别写回改过的两段。 [现行见证](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)
- [already-approved Messages blocks wait behind the settlement gate](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L215) · `7f2c17b`
  在 4、11 字节审核窗口，将两段 ASCII 正文分成六种长度组合。按索引核对成功时全部文本与完成帧，结算失败时仅交付窗口外已批准前缀，未发布完成帧。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [separate local edits move unchanged text across a tool boundary in %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L247) · `7f2c17b`
  有限枚举：Messages/Gemini 两段分别改写并用工具隔开，各段剩余原文都留在工具原先一侧。 [现行见证](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)
- [a %s approved Messages prefix remains hidden after the next block starts](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L293) · `7f2c17b`
  总正文短于、等于、长于窗口，并令可交付前缀在第一个块内、块间或第二个块内结束。块号与大写改写逐字符一致；账本失败时保留最后一个窗口。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [a Chat refusal overtakes earlier text before end review](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L321) · `7f2c17b`
  在普通文本及两个具名工具之前、之间或之后放置 Chat 拒绝文本，交叉两种审核时机与两种传输。核对客户端字段种类及相对顺序。 [现行见证](../../apps/gateway/src/__test__/reviewed-stream-order-properties.test.ts)
- [approved %s text coalesced with completion escapes a failed settlement](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L342) · `7f2c17b`
  Chat 与 Gemini 交叉两种读取模式及三种正文长度和编码。完成帧内合并的正文随结算结果一起交付或扣留；失败无成功终帧。 [现行见证](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)
- [a WASM Messages adapter emits a contradictory use after message_stop](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L365) · `7f2c17b`
  WASM 转 Messages，message_stop 后的新语义帧不能修改完成原因、用量或进入成功流。 wasmHoldingTerminal 与 wasmMessageStopped 单调只置为 true。遍历同一适配批次的每个 chunk 时，message_stop 之后下一项在传给输出前被拒绝；插件已 done 后的后续非空事件在下一次适配前也被拒绝。成功终帧只有结算后才释放，unexpected_trailing_event 不属于允许估算的中断类型。 尚未出现 message_stop 而只出现 stop_reason 时，允许白名单内协议尾帧。空 SSE 心跳和客户端取消有独立处理，不属于新的语义帧。 [现行见证](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)
- [a converted text frame within the approval budget exceeds the raw frame parser limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/conversation-shared-review.test.ts#L389) · `7f2c17b`
  原始小帧完成转换后，审核层按 8 MiB 内部预算重新解析，允许比原始 1 MiB 帧上限更大的单个合并帧。 工具阻塞期间相邻同类文字可以合并，转换器完成时输出。审核层对内部 chunk 显式使用 8 MiB 的 SSEParser，按编码字节识别完整 SSE；正常路径仍按转换后的文本审查，最终缓冲也按实际字节核限。 不保证任意字符合并成功。转义后内层事件本身、累计源文本、等待的渲染内容以及终帧各自仍须在相应限制内。 [现行见证](../../apps/gateway/src/__test__/conversation-shared-review.test.ts)

## `apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts`

- [interrupted and moderated streams miss affordable usage above a price cliff](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts#L63) · `97f7ace`
  枚举参考模型：5 个阶梯位置 × 5 个预算，对 1..100 每个可行输出独立穷举，比较中断与审核结算的最大可负担用量。 [现行见证](../../apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts)
- [a missing cache-write cliff driver throws instead of deferring stream settlement](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts#L103) · `97f7ace`
  依赖具体缓存 TTL 计数的冻结阶梯，只有总数为零或另一个分区等能推出所需量时才能定价。 固定总数为 4 时短 TTL 可以为 3 或 4，输出同为 3 可分别收 300 或 6。修复前完整输入输出让审核直接返回歧义用量；现行入口在精确返回前分别核对两侧快照，供应商或客户缺驱动均返回空。 对两个计价侧和输出 0、3、17 均验证；补齐所需 TTL 后即使实际成本超过预扣，实测用量仍原样返回。 [现行见证](../../apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts)
- [estimated prompt total counted the observed cache partition twice](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts#L128) · `97f7ace`
  有限枚举：4 个 cacheRead × 3 个 cacheWrite × 3 种总数/TTL 表示，已知总输入减缓存后必须有 27 个未缓存 token。 [现行见证](../../apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts)
- [a shared permit revoked during tokenization still allows interrupted settlement](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts#L171) · `97f7ace`
  受控顺序覆盖 tokenizer 前撤销、tokenizer 等待中撤销与真实结算后撤销。前两者不落账，结算后只保留已承诺的一次写入。 [现行见证](../../apps/gateway/src/__test__/estimated-stream-cliff-pricing.test.ts)

## `apps/gateway/src/__test__/input-reservation.test.ts`

- [Chat text estimation accepts a payload with the MiniMax reasoning extension](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/input-reservation.test.ts#L35) · `d232e84`
  有限枚举：普通 Chat 有文本估算，加入 reasoning_split 或另一未知字段，无论布尔、字符串、对象值均转用保守估算。 [现行见证](../../apps/gateway/src/__test__/input-reservation.test.ts)

## `apps/gateway/src/__test__/multipart.test.ts`

- [multipart forwarding drops extensionless file Content-Type and rewrites audio/wav to audio/x-wav](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/multipart.test.ts#L104) · `0ae96be`
  有限枚举：真实 HTTP 转发三种文件名及 MIME 组合（含有无扩展和参数），逐字节比较名称、MIME、文件正文。字节样本固定。 [现行见证](../../apps/gateway/src/__test__/multipart.test.ts)

## `apps/gateway/src/__test__/pricing-and-async.test.ts`

- [resolveEffectiveCustomerPrice falls through to lower-priority wildcard override when higher-priority override is invalid or overflows](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/pricing-and-async.test.ts#L287) · `0ae96be`
  有限对照：无效较具体价卡不能使用较弱的通配定价，按损坏价卡、货币、乘数溢出等分支比较实际基础价与 overrideId。 [现行见证](../../apps/gateway/src/__test__/pricing-and-async.test.ts)
- [snapshotSupportsHostedTools fails closed on passthrough, custom/mismatched usage_dialect, and WASM lacking extract_usage or stream hook](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/pricing-and-async.test.ts#L405) · `0ae96be`
  有限分支：托管工具须能从匹配的用量方言或 WASM 授权和钩子取证；核对 passthrough、自定义/错配、WASM 缺权限、仅 unary、支持流式的正负例。 [现行见证](../../apps/gateway/src/__test__/pricing-and-async.test.ts)

## `apps/gateway/src/__test__/prometheus.test.ts`

- [escapeLabel leaves CR and Unicode line separators unescaped in Prometheus exposition](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/prometheus.test.ts#L4) · `0ae96be`
  构造依据：全局转义反斜杠与双引号，再全局将 CRLF 或单个 CR/LF/U+2028/U+2029 化为空格，所有剩余字符不变。现有组合断言另检查渲染后的每一行。 [转义规则](../../apps/gateway/src/prometheus.ts) · [现行见证](../../apps/gateway/src/__test__/prometheus.test.ts)

## `apps/gateway/src/__test__/provider-stream-billing.test.ts`

- [interrupted exact usage with output policy %s must respect whether stream review was pending](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/provider-stream-billing.test.ts#L49) · `97f7ace`
  有限枚举：四种策略选择下，收到精确账单后中断，仅有未决流审核的场景须 UNKNOWN；附正常结算的使用量对照。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- [a streamed request cancelled at %s on a buffered reply releases only with no response headers](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/provider-stream-billing.test.ts#L70) · `97f7ace`
  有限枚举：缓冲响应在 connection_ready/response_headers 两个时点取消，分别仅释放客户侧/记 UNKNOWN，传输取消且均不结算。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- [exact interrupted output usage demands a missing input field even when it is unpriced (input priced=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/provider-stream-billing.test.ts#L156) · `97f7ace`
  有限枚举：仅提供输出用量时，缺失输入是否在供应商侧计价决定 UNKNOWN/SETTLED；断言 SETTLED 只含所报输出。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- [a cumulative regression hidden by a later Gemini snapshot still blocks settlement (initial alias=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/provider-stream-billing.test.ts#L236) · `97f7ace`
  有限枚举：Gemini 切换原生与别名，累计样本 5→4/6→7，下降一旦发生不得被后续新高掩盖。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- [a later higher Chat sample hides an earlier crossed-source usage regression (buffered=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/provider-stream-billing.test.ts#L271) · `7f2c17b`
  有限枚举：Chat buffered/streaming × 初始别名/原生 × 最初终值 4/5，前值为 5；后续更高报告不能逆转源间下降。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- [a chat usage regression across fields is hidden when new text invalidates prior settlement evidence (buffered=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/provider-stream-billing.test.ts#L314) · `7f2c17b`
  有限枚举：早期别名或原生 × 新文本前有无 earlyFinal × 缓冲两态，累计下降必须 UNKNOWN 且无 [DONE]。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- [crossed-source Chat alias verification misreads a partial alternate usage dialect](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/provider-stream-billing.test.ts#L355) · `7f2c17b`
  有限枚举：Chat 用 Gemini 方言计量，新的 candidate 仅部分更新时，3 个已测 thought 数 × 2 个 candidate 数 × 2 种传输，最终别名比较应使用二者之和。 [现行见证](../../apps/gateway/src/__test__/interrupted-provider-billing-properties.test.ts)
- [a configured alias treats a provisional zero Chat input as final before cache details arrive (buffered=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/provider-stream-billing.test.ts#L386) · `7f2c17b`
  Chat 开场输入为零，最终 7 个输入中命中缓存 0、3、7 个。明细分别出现在正文、结束、总数同帧或总数之后。两种传输均须只结一次，缓存与未缓存输入合计为 7，最终输出为 5。进一步核对标准缓存和思考明细分帧时出现在同一条最终尾帧，并检查完整快照后仅增加输入或输出时尾帧与账本一致。四种目标协议另核对总量先到、中间到和最后到达均使用相同的加总规则。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts) · [尾帧更新](../../apps/gateway/src/__test__/native-chat-usage-properties.test.ts) · [跨帧总量](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts)

## `apps/gateway/src/__test__/proxy-admission.test.ts`

- [F1 slow JSON upload times out with 408 and frees admission slot instead of hanging indefinitely](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-admission.test.ts#L80) · `077fdd0`
  边界对照：固定长度与第 127 行 chunked 的真实 HTTP 请求在 body 未完成即超过截止时，各自收到 408 且 lifecycle 归零。超时前完成的正常路径和不同预算另需对照。 [现行见证](../../apps/gateway/src/__test__/proxy-admission.test.ts)
- [F1 slow chunked JSON upload times out with 408 and frees admission slot](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-admission.test.ts#L127) · `077fdd0`
  边界对照：chunked 已送前缀但无结束块时，body 超时应返回 request_timeout 并释放槽。与第 80 行共同覆盖两种传输分帧。 [现行见证](../../apps/gateway/src/__test__/proxy-admission.test.ts)
- [F1 single tenant slow uploads are capped at billingAccount concurrency before body read and cannot starve other tenants](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-admission.test.ts#L174) · `077fdd0`
  单一并发边界：同一账单账户两个上传占满其两个槽后，第三个收到 429，另一账户仍可通过并到达路由。可参数化每租户配额与占用后回收。 [现行见证](../../apps/gateway/src/__test__/proxy-admission.test.ts)
- [F8 distinct runtime instances isolate auth caches instead of sharing module globals](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-admission.test.ts#L240) · `077fdd0`
  有限对照：同一原始 key 在两个运行时分别属于不同账单账户；有缓存/无运行时状态都须返回当前快照归属。实例访问顺序固定。 [现行见证](../../apps/gateway/src/__test__/proxy-admission.test.ts)
- [native HTTP mid-body drain leaves stalled keep-alive upload open without connection close](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-admission.test.ts#L295) · `077fdd0`
  单一受控路径：真实 socket 在 body 中途开始 drain 后收到 503/connection: close，连接关闭、lifecycle 与内存预算回到零。可交叉内容长度、分块和进行中请求数。 [现行见证](../../apps/gateway/src/__test__/proxy-admission.test.ts)

## `apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts`

- [Idempotency-Key unary abort cancels pre-dispatch before connection_ready and enters grace after connection_ready](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L15) · `12c32a8`
  有限阶段：持幂等键的 unary 调用在 pre_dispatch 取消释放，connection_ready 后进入宽限并按返回用量结算；两者客户端均收到 499。 [现行见证](../../apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts)
- [non-fast chunked unary body read settles within grace window and aborts when grace or attemptTimeoutMs expires](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L40) · `12c32a8`
  有限偏序：body 在两限期以内完成、宽限先到、尝试截止先到，分别结算/未知/未知；后两种应按实际期限中止。 [现行见证](../../apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts)
- [unary hold expires_at covers full effectiveAttemptMs even when unaryClientAbortGraceMs is shorter](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L70) · `12c32a8`
  构造依据：正宽限的 unary hold TTL 至少为路由有效 attemptTimeout+30000，与配置基础 TTL 取较大值。四组独立算例覆盖宽限为零、基础预扣较长，以及宽限短于或长于尝试。核对实际预扣的到期时刻，包括 100ms 向上分桶。 [预扣实现](../../apps/gateway/src/inference/accounting.ts) · [现行见证](../../apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts)
- [non-Anthropic route with cache_write_tokens pricing falls back to ceiling reservation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L84) · `12c32a8`
  有限枚举：非 Anthropic 路由的 3 个 cache 写单价 × 3 种模型上限，实际预扣等于 1000 个输入、模型输出上限与 1000 个缓存写的独立算例。 [现行见证](../../apps/gateway/src/__test__/interrupted-provider-billing-properties.test.ts)
- [interrupted stream with complete observed usage settles without tagging estimated metric](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L97) · `12c32a8`
  分片/取消枚举：精确最终证据已到达才按原始输入输出结算，缺少尾帧不改变已观测账单；原回归另断言 estimated 计数为零。 [现行见证](../../apps/gateway/src/__test__/stream-disconnect-properties.test.ts)
- [final provider zero output settles only input after truncation with estimation=%s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L109) · `97f7ace`
  有限对照：无产出的文本流，明确最终 0 即使随后截断也只结算 7 个输入且不记估算，允许/禁止估算两态一致。 [现行见证](../../apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts)
- [temporary zero reported with observed output does not bill zero on truncation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L126) · `97f7ace`
  有限枚举：同帧临时输出 0 × 缓冲方式 × 估算开关 × 4/12/28 个已接收 ASCII 字符，只有允许估算时记已观测输入及相应正文估算。 [现行见证](../../apps/gateway/src/__test__/interrupted-provider-billing-properties.test.ts)
- [%s retains the hold for reconciliation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L175) · `97f7ace`
  有限枚举：仅占位输入后报最终输出、生成正文后最终为 0、最终累计值回退三个矛盾态均保留 hold 待核实。 [现行见证](../../apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts)
- [final aliased output usage replaces an earlier native placeholder zero](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L184) · `97f7ace`
  有限枚举：buffered/streaming × 先后两种原生/别名 × 早期 0/2/5/6 对最终 5，合法单调进展取最终值；旧测试额外核对保留输入。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- [a standalone final usage frame supersedes an inline zero at the Chat sentinel](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L200) · `97f7ace`
  有限枚举：Chat sentinel 前独立最终计数覆盖早期同帧零，在先后两种计量表示与两条传输路径中核对账本。 [现行见证](../../apps/gateway/src/__test__/provider-stream-billing.test.ts)
- [final alias output does not promote an inline input placeholder into free usage](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L214) · `97f7ace`
  Chat 最终别名帧单报 output，不能把上个 inline 帧中未经佐证的 input=0 变成已确认输入。 每一帧另取本帧报告，不是直接读累计值。在最终帧不报输入、旧输入为零、此前未最终确认且无正缓存佐证时，从旧用量移除该维度再合并。禁估算且输入为定价维度时缺输入不能结算。 输入在最终帧明确报告、存在正缓存佐证，或定价不要求输入，均与此命题不同；截断允许估算时可依据另一份证据结算。 [现行见证](../../apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts)
- [Gemini final candidate counts require updated thinking usage after another thought chunk (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L234) · `97f7ace`
  有限对照：原回归在更新后的 Gemini thought 后有无新 reasoning 证据分别结算/未知；混合方言另交叉新推理/普通文本、重复/缺失、两传输模式。 [现行见证](../../apps/gateway/src/__test__/mixed-usage-settlement-properties.test.ts)
- [stream already settled before terminal frame client disconnect neither double-settles nor tags estimated](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L270) · `12c32a8`
  阶段枚举：按帧前缀及部分字节取消，最终证据已收到的路径只结一次并释放资源；原回归单独核对完成后断开不记 estimated。 [现行见证](../../apps/gateway/src/__test__/stream-disconnect-properties.test.ts)
- [client disconnect at upstream step.done boundary settles observed output instead of marking UNKNOWN](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L421) · `12c32a8`
  阶段枚举：已取输出再断开，按所收证据、估算开关与取消来源决定终结；原回归还控制 reader 第一次返回 done 的交错。 [现行见证](../../apps/gateway/src/__test__/stream-disconnect-properties.test.ts)
- [normalizing an Anthropic model mutates the source of a metering alias (fast=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts#L589) · `97f7ace`
  改写 Anthropic model 之前读取原始字段的计量别名。两条传输路径都核对输入 1、7、31 的实扣分项，以及开场占位零缺少最终确证时进入核账。 [现行见证](../../apps/gateway/src/__test__/proxy-grace-and-stream-settlement.test.ts)

## `apps/gateway/src/__test__/proxy-hardening.test.ts`

- [tryPrepareUpstreamRequestSync never marks unsafe bearer secrets headersValidated and preserves content-type](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-hardening.test.ts#L16) · `f0f096c`
  有限分支：自定义 headers、不可预验证的 bearer 与普通 ASCII bearer 分别验证 headersValidated，另检查 JSON Content-Type。安全属性按目标代码路径作静态防御复核。 [现行见证](../../apps/gateway/src/__test__/proxy-hardening.test.ts)
- [WASM adapt_response non-client logical errors expose unsanitized non-4xx/5xx HTTP status codes](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-hardening.test.ts#L608) · `077fdd0`
  有限分支：WASM 三类逻辑错误将 200/204/503 映射至协议约定的 502/429/503；HTTP 传输的 300..599 全域测试不能替代此插件错误路径。 [现行见证](../../apps/gateway/src/__test__/proxy-hardening.test.ts)

## `apps/gateway/src/__test__/proxy-response.test.ts`

- [a buffered response settles after the client disconnects when grace is disabled or exceeded](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L16) · `12c32a8`
  有限阶段：缓冲响应取消时，零宽限/超宽限记 UNKNOWN，派发之前取消则 RELEASED 且派发数为零，客户端统一 499。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [a charged JSON response passes an upstream BOM to strict clients](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L45) · `077fdd0`
  有限枚举：Chat/Messages/Gemini × 可选前导 BOM × 两种上游读取，客户端严格 JSON 可读、正文内的 BOM 和多字节文字不变。 [现行见证](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts)
- [a later SSE error in the same upstream read drops already validated text](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L54) · `077fdd0`
  在 1、3、5 个合法前缀之后，分别送正常终帧或供应商错误。普通单次读取、按事件分读及 UTF-8 字符内切分均须交付完整有序前缀；错误仅终结为 UNKNOWN，成功提交才出现 [DONE]。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [fast-buffered SSE drops already validated text when a later event errors](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L138) · `147759e`
  快速缓冲与同一组普通流读取共享 1、3、5 个前缀的成功及出错对照。检查所有客户端事件顺序、终态次数、结算用量与 [DONE]。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [$operation forwards an unbounded request ($fields)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L186) · `6cc94be`
  有限分类：多候选/批次、外部上下文引用等请求按各自错误码在 hold 和 dispatch 前拒绝，样例横跨 Chat、Completions、Gemini、Responses 等操作。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [a route transform adds a hosted tool after client validation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L198) · `6cc94be`
  声明式 JSON 变换后的托管工具必须符合该路由计量维度；拒绝早于预扣及派发。 存在变换时，准备函数对最终载荷执行计量校验。该函数在取得预扣之前为所有声明式 JSON 认证方案运行；签名仅消费已经验证的序列化字节。 原有工具、变换新增工具及两者同时出现均有对照。WASM 插件输出在执行插件后验证。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [JSON settles when the provider omits metered output tokens](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L211) · `6cc94be`
  有限枚举：客户/供应商两侧各自计价或不计输出 × 有无输出报告；缺任一所需计数时 502/UNKNOWN，其他得到真实结算。 [现行见证](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts)
- [Chat SSE strips $evidence output usage in strict mode and estimates plaintext instead of stale counts by default](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L241) · `12c32a8`
  有限枚举：Chat 缺失或过时的输出证据在严格模式下 UNKNOWN；可估算时按全部实际正文收费，保留实际输入；包括开场/缺失样本及缓冲路径。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [Anthropic SSE ignores provisional output_tokens in strict mode and estimates plaintext output while keeping input_tokens by default](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L280) · `12c32a8`
  有限策略：Anthropic 开始帧输出用量始终暂定；严格模式缺最终输出时 UNKNOWN，估算模式用完整响应文本及已知输入。另有带/不带别名的开场样本测试。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [Gemini SSE strips stale output usage in strict mode and estimates full plaintext output by default](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L326) · `12c32a8`
  有限策略：Gemini 样本之后出现新文本，则较早输出数不再充当最终账单；严格模式 UNKNOWN，估算模式取全部正文和已知输入。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [a request-priced chat response sent as %s skips output review and reaches the client](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L499) · `31ba9a4`
  有限枚举：三种非 JSON 内容类型即使按请求计价、有输出审核也须 502/UNKNOWN；同文件另以合法 JSON 证明输出审核确会拒绝。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [$name during the response body reports an internal error and keeps the channel healthy](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L541) · `31ba9a4`
  有限故障枚举：响应体连接中断、超时、帧错误分别返回约定 502/504/502，保留 UNKNOWN 并使渠道不可用，不公开内部传输信息。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [a lost connection during a $operation stream exposes the internal upstream address](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L567) · `31ba9a4`
  有限枚举：Chat/Completions 发送前缀后断开，只交付已有文本及 stream_interrupted，内部地址不出现在响应。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [an upstream HTTP %i reaches the client as a redirect instead of a gateway error](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L590) · `31ba9a4`
  有界穷举：300..599 × unary/stream 全部转为客户端错误、无 Location、一次终结且不收费；基线逐个对典型 3xx 增验 502、upstream_error、释放。 [现行见证](../../apps/gateway/src/__test__/upstream-status-properties.test.ts)
- [$name before response headers is reported as a timeout with the raw transport message](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L621) · `31ba9a4`
  有限分支：headers 前连接丢失/状态行无效均为 502；分别给出 upstream_error / invalid_upstream，不能误分类为超时，账本 UNKNOWN。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)
- [$name upstream response above the size limit tells the client its request is too large](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/proxy-response.test.ts#L635) · `31ba9a4`
  有限分支：同一超大响应分别使用 buffered/chunked 均须 502 invalid_upstream、UNKNOWN，渠道仍可用。缺少按响应字节数在限额两侧的对照。 [现行见证](../../apps/gateway/src/__test__/proxy-response.test.ts)

## `apps/gateway/src/__test__/request-compatibility.test.ts`

- [unsupported cross-protocol parameters acquire a hold before rejection](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L10) · `30ec897`
  strict 模式下 Chat 请求提供 Messages 无法保留的参数应当 422，且不应先获取财务预扣。 原实现 query 与 none 对不支持的同一字段分别取得 1 和 0 次预扣。现行 planDeclarativeRequest 先转换并验证最终正文，异步认证只在派发阶段发生，因此两者均零预扣、零派发。 合法控制均恰好一次预扣和派发。[五种认证的实际出站](../../apps/gateway/src/__test__/declarative-authorization-properties.test.ts) [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [a provider transform leaves a converted Gemini thinking budget above the final output cap](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L48) · `30ec897`
  有限枚举：8 个 route 变换后的生成上限验证下游思考预算必须小于回答总额度；低于最低可用值须零持款，原上限或更大值可派发。 [现行见证](../../apps/gateway/src/__test__/provider-model-compatibility-properties.test.ts)
- [a native Gemini request forwards a thinking budget below the model minimum](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L77) · `30ec897`
  临界对照：原生 Gemini Pro 思考预算等于最低值时可派发，少一时须 422、零 hold 与派发。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [native %s dispatches conflicting or unsupported thinking controls %j](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L111) · `30ec897`
  有限枚举：预算与等级同设、别名冲突、未知模型的两种键名，共五组配置都应在持款之前拒绝。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [native Gemini rounds a fractional thinking budget up to an allowed integer](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L130) · `30ec897`
  有限枚举：三个合法原生预算分别与两个超过 JavaScript 精度的非整数尾数对照；整数精确定价配置可派发，非整数必须 422 且无 hold。 [现行见证](../../apps/gateway/src/__test__/provider-model-compatibility-properties.test.ts)
- [native Gemini Flash sends a budget above the model limit when the output cap is higher](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L145) · `30ec897`
  临界对照：Gemini Flash 预算 24576 在高输出上限下可派发，24577 应在 hold 前拒绝；覆盖该模型上限两侧。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [Responses tool output with call ID %j fails on the wrong layer](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L170) · `30ec897`
  有限枚举：Responses 工具输出缺失/空 ID 或有 ID 但无结果须在转换阶段 422，零 hold、零派发。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [native Claude Opus 5.5 forwards manual thinking budgets](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L190) · `30ec897`
  有限对照：原生 Claude Opus 5.5 接受自动思考，拒绝手写预算，下游只见受支持的 adaptive 形式。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [native Messages sends a thinking budget disallowed by %j](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L210) · `30ec897`
  有限枚举：不支持思考或存在最低预算的 Messages 档案均应拦住不合法预算，422 并无预扣/派发。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [a malformed Chat message acquires a hold before the Gemini conversion rejects](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L224) · `30ec897`
  有限枚举：合法交替角色历史作为对照；3 种非对象消息依次插入 4 个位置，均须在 400 前保持零持款与派发。 [现行见证](../../apps/gateway/src/__test__/provider-model-compatibility-properties.test.ts)
- [target model receives unsupported reasoning effort from another protocol](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L399) · `30ec897`
  有限对照：仅允许 low 的 Messages 目标分别接收支持/不支持的跨协议 effort；前者保真派发，后者 422、零 hold。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [a primary route rejecting a parameter blocks a compatible backup](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L425) · `30ec897`
  有限对照：请求不带/带被主路禁用的 seed；两种情况下只派发兼容路由，备用请求只取得一次 hold。主备顺序和路由数量固定。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [a billed service tier is dropped in compat mode while the request still succeeds](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L495) · `30ec897`
  有限对照：已计价 priority tier 在兼容转换中必须保留，可保留则送达，不可保留则 422、零预扣派发。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [conflicting Gemini tier aliases bypass preservation of the priced tier](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L513) · `30ec897`
  有限对照：Gemini 两种 tier 别名相同 priority 可派发，不同则必须 422 且无 hold、无派发。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [a converted sampling value rounds across the target model's range](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L545) · `30ec897`
  分别生成 2、16、19、31、63 位小数，从两侧逼近 1。超过上界一单位必须在预扣前拒绝，合法值必须按原精度写入目标请求。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [a fractional top_k rounds to a valid integer during conversion](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L568) · `30ec897`
  在 1、3、11、31 附近生成不同长度的非零小数尾，不得被当成整数。相同整数加全零小数尾必须派发且保留整数值。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)
- [Responses image tool results are rejected before reaching Claude's native tool_result](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L604) · `30ec897`
  有限枚举：1/2/4 个工具回执 × 图像和文字两种顺序，各工具携带不同媒体字节及交替 MIME；实际派发的 Claude 工具 ID、媒体和顺序逐项比较。 [现行见证](../../apps/gateway/src/__test__/provider-model-compatibility-properties.test.ts)
- [Chat-compatible Responses endpoint sends the wrong body and rejects image tool history](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-compatibility.test.ts#L627) · `30ec897`
  有限对照：相同带图工具历史在 Chat-compatible Responses 端点按 compat 转消息并报告丢弃字段，strict 须在 hold/dispatch 前拒绝。 [现行见证](../../apps/gateway/src/__test__/request-compatibility.test.ts)

## `apps/gateway/src/__test__/request-content-properties.test.ts`

- [a %s request field hides another field from input review](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-content-properties.test.ts#L60) · `31ba9a4`
  有限枚举：3 个操作 × prompt/input 的 null、空、非空值，两字段均按实际位置参与审核，每次改写回原位并保留其他字段。 [现行见证](../../apps/gateway/src/__test__/request-content-properties.test.ts)
- [text in Completions prompt arrays and suffixes skips input review](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-content-properties.test.ts#L90) · `31ba9a4`
  有限枚举：对 prompt 数组与 suffix 的每个文字位置依次阻断和全允许；均只访问阻断点前缀，保留原始对象或产生精确的完整改写。 [现行见证](../../apps/gateway/src/__test__/request-content-properties.test.ts)
- [$name reaches the upstream without input review](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-content-properties.test.ts#L124) · `31ba9a4`
  有限枚举：prompt 数组、suffix 和 speech 独立 input 均在真实准入中交叉改写/拦截，分别仅发送改过的正文或零派发。 [现行见证](../../apps/gateway/src/__test__/request-content-properties.test.ts)
- [$name as the prompt bypasses input review (stream: $stream)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-content-properties.test.ts#L164) · `31ba9a4`
  有限枚举：不透明 token-ID prompt 的各表示 × stream/unary，启用文字审核时在预扣前拒绝；同文件另有关闭审核及纯文本数组正常通过的对照。 [现行见证](../../apps/gateway/src/__test__/request-content-properties.test.ts)

## `apps/gateway/src/__test__/request-metering-and-params.test.ts`

- [non-default service_tier bypasses billing ceiling instead of returning 422 before hold](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-metering-and-params.test.ts#L38) · `0ae96be`
  有限枚举：Chat/Messages/Gemini 的协议默认 tier 可用，不受价格覆盖的特殊档与类型错误在 hold 前拒绝，确认接受对照也有实际结算。 [现行见证](../../apps/gateway/src/__test__/request-metering-and-params.test.ts)
- [resolveOutputBound accepts cross-protocol, duplicate, or non-positive output bounds](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-metering-and-params.test.ts#L109) · `0ae96be`
  生成与固定例：7 对源和目标、每对 150 轮生成字段、数值与重复项，已派发上限不可超过预扣；具名回归另外要求具体跨协议/重复/非正字段返回 400。 [现行见证](../../apps/gateway/src/__test__/output-bound-properties.test.ts)
- [Gemini snake_case generation_config.max_output_tokens is ignored by reservation and duplicated by capKnownOutput](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-metering-and-params.test.ts#L172) · `0ae96be`
  有限枚举：Gemini 原生 snake 与混合键、空 camel 占位，分辨有无显式上限，断言预扣值以及派发后只有一个有效键，保留温度。 [现行见证](../../apps/gateway/src/__test__/request-metering-and-params.test.ts)
- [chat stream_options injection wipes sibling options like include_obfuscation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-metering-and-params.test.ts#L231) · `0ae96be`
  有限枚举：缓冲/流式 × 原 include_usage 缺失/false/true × include_obfuscation 两态；强制取用量同时保留所有其他选项。 [现行见证](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts)
- [cross-protocol chat to messages clamps omitted max_tokens to hardcoded 32768 instead of model max_output_tokens](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-metering-and-params.test.ts#L246) · `0ae96be`
  有限枚举：未给上限的 Chat 转 Messages 取 1/31/32767/32768/32769/65536，派发与客户预扣都等于独立给定模型上限。 [现行见证](../../apps/gateway/src/__test__/provider-wire-billing-properties.test.ts)
- [images and multipart image_edits accept invalid or duplicate n values instead of returning 400](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-metering-and-params.test.ts#L259) · `0ae96be`
  有限分类：JSON 图像数 n 的各不合法类型、multipart 重复/错误、显式合法和默认空，分别检查实际 400 或预扣额度。 [现行见证](../../apps/gateway/src/__test__/request-metering-and-params.test.ts)
- [extended-precision decimal literals on images.n and max_tokens and invalid multipart stream bypass 400 validation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/request-metering-and-params.test.ts#L373) · `0ae96be`
  有限分类：扩展精度的 images.n、Chat 和 Gemini 的 token 限制以及非法 multipart stream 均应在预扣前 400；output-bound-properties 另生成 token 上限，不覆盖图像/multipart。 [现行见证](../../apps/gateway/src/__test__/request-metering-and-params.test.ts)

## `apps/gateway/src/__test__/responses-moderation-properties.test.ts`

- [Responses moderation reorders completed tools before a later tool (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/responses-moderation-properties.test.ts#L201) · `97f7ace`
  有限分片枚举：同一双工具序列在 buffered、一次读取、拆分读取下核对整条客户端事件顺序与两侧工具参数，结算用量一致。 [现行见证](../../apps/gateway/src/__test__/responses-moderation-properties.test.ts)
- [tool-only Responses publishes an item completion before the final gate (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/responses-moderation-properties.test.ts#L411) · `97f7ace`
  有限枚举：只含工具时审核拒绝或账本提交失败都不释放 item.done/response.completed；已发 added 仍可见，并检查两种相应账务结果。 [现行见证](../../apps/gateway/src/__test__/responses-moderation-properties.test.ts)
- [a large approved multibyte delta fails after a deferred Responses tool completion](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/responses-moderation-properties.test.ts#L546) · `97f7ace`
  Responses 已推迟工具完成后的批准文本，在各预算内须完整交付并反映在文本聚合项与最终响应。 pending 一旦非空，后来批准的 delta 标记为 approved，按实际编码字节归入独立的 2 MiB 队列。放行阶段按原序访问，只有 approved 项使用 2 MiB 解析预算；同一 lane.text 依批准顺序追加并用于回写 done 和最终聚合项。有 sequence 的帧按 last+1 与原序号的最大值递增。 还需满足 1 Mi UTF-16 码元的批准文本累计限制、2 MiB 完成帧及 4 MiB 待发普通帧等各自限额。序号在连续输入时连续，一般只保证严格递增；未保证任意大小改写。 [现行见证](../../apps/gateway/src/__test__/responses-moderation-properties.test.ts)
- [output review empties streamed tool input of $kind ($hook)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/responses-moderation-properties.test.ts#L597) · `31ba9a4`
  有限枚举：不同 Responses 工具 delta 类型 × 两个审核 hook，含多字节的三段输入必须在 delta 与 done 保持相同拼接结果。 [现行见证](../../apps/gateway/src/__test__/responses-moderation-properties.test.ts)

## `apps/gateway/src/__test__/routing-resilience.test.ts`

- [parseRetryAfterMs treats negative and non-HTTP-date numeric headers as zero cooldown instead of undefined](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/routing-resilience.test.ts#L683) · `0ae96be`
  反例已修：306..308 个 9 的秒数曾溢出为 Infinity，错误使用最大冷却；现检查毫秒乘积。10 的 0..310 次方验证有限毫秒/无可表示结果的边界。 [现行见证](../../apps/gateway/src/__test__/routing-resilience.test.ts)

## `apps/gateway/src/__test__/stream-moderation-leaks.test.ts`

- [redacted streamed output still reaches the client through $name ($hook)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-moderation-leaks.test.ts#L206) · `31ba9a4`
  有限枚举：多协议文本、元数据等已知位置 × 可用审核 hook，客户端只见改写结果且报告的用量不变；同文件另验可阻断的文本载体。 [现行见证](../../apps/gateway/src/__test__/stream-moderation-leaks.test.ts)

## `apps/gateway/src/__test__/stream-review-properties.test.ts`

- [a second $name candidate reaches the client without review ($hook)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-review-properties.test.ts#L76) · `31ba9a4`
  有限枚举：多个候选的不同协议/直通表示 × 审核 hook 应全部拒绝，客户端不含未审核内容，账本 UNKNOWN。 [现行见证](../../apps/gateway/src/__test__/stream-review-properties.test.ts)
- [Chat token probabilities in an event without text reach the client (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-review-properties.test.ts#L86) · `31ba9a4`
  有限枚举：Chat 仅有打分元数据、无文本的事件在两个审核 hook 下都不向客户端泄露词元，正常文字仍可见且结算。 [现行见证](../../apps/gateway/src/__test__/stream-review-properties.test.ts)
- [the full message in a final $name bypasses stream review ($hook)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-review-properties.test.ts#L128) · `31ba9a4`
  有限枚举：完成项有无 delta、delta 空/有文字、直通与 Completions × hook，最终 aggregate 不得携带原未审核内容，并且客户只见一次完成。 [现行见证](../../apps/gateway/src/__test__/stream-review-properties.test.ts)
- [Gemini source text in an event without text reaches the client (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-review-properties.test.ts#L147) · `31ba9a4`
  有限枚举：Gemini 只有引用元数据的尾部事件在两审核 hook 下不携带原文，其他被允许的引用信息与正文仍返回。 [现行见证](../../apps/gateway/src/__test__/stream-review-properties.test.ts)
- [SSE comments and events without data pass a reviewed $name stream ($hook)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-review-properties.test.ts#L277) · `31ba9a4`
  有限枚举：两种 Chat/Completions 原生或直通系列 × hook，带无 data 的事件、注释时隐藏原注释；正常正文、完成和用量照常交付。 [现行见证](../../apps/gateway/src/__test__/stream-review-properties.test.ts)
- [a non-streaming Completions request accepts an event stream without review](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-review-properties.test.ts#L415) · `31ba9a4`
  非流式 Completions 返回 SSE 时必须在读取、审核及转发正常响应之前收到 502 invalid_upstream。 两种传输先取 content-type 并共用 JSON 识别规则。非流式且非 JSON 的 reviewed operation 上分支结束 exchange、取消可用的响应 body，再抛错；此分支在 unary/stream 路由之前。text/event-stream 大小写和参数变体也不符合允许的 JSON 规则。 判断以响应元数据为准。缺失 Content-Type 默认视为 application/json，随后由 JSON 解析负责判定。原回归另观测账本 UNKNOWN 和响应中无上游正文。 [现行见证](../../apps/gateway/src/__test__/stream-review-properties.test.ts)
- [$operation requests reach the upstream when their output reviewer has no capacity](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-review-properties.test.ts#L431) · `31ba9a4`
  有限枚举：Chat 和 Completions × 审核容量有/无，分别只派发一次或 503 零派发。 [现行见证](../../apps/gateway/src/__test__/stream-review-properties.test.ts)

## `apps/gateway/src/__test__/stream-usage-estimate.test.ts`

- [buildEstimatedStreamUsage returns null instead of fabricating debt when observed usage exceeds customer or supplier hold](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-usage-estimate.test.ts#L35) · `12c32a8`
  四协议各用三组实测用量，包含超安全整数。独立计算两侧不同分数费率的原子金额，再枚举预算各少一原子、相等和多一原子。任何一侧不足时拒绝，足额时保留实测值。 [现行见证](../../apps/gateway/src/__test__/stream-usage-estimate.test.ts)
- [interrupted non-PROVIDER_USAGE streams return null while completed streams settle normally](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-usage-estimate.test.ts#L109) · `12c32a8`
  四协议枚举客户、供应商各三种计费依据的九种组合，比较正常结束与已收到最终计数后断开。断开时仅双方均按提供方用量计费可结算，正常结束保留实测值。 [现行见证](../../apps/gateway/src/__test__/stream-usage-estimate.test.ts)
- [an insufficient hold can reduce provider-reported Gemini reasoning usage](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-usage-estimate.test.ts#L280) · `0ae96be`
  报告 4、11、40、81 个思考 token。两侧平价预算恰好覆盖输入和思考时保留实测数，单独降低任一侧一个原子后拒绝估算。 [现行见证](../../apps/gateway/src/__test__/stream-usage-estimate.test.ts)
- [moderation estimation miscounts CJK text or reduces provider-reported reasoning usage](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-usage-estimate.test.ts#L321) · `0ae96be`
  审核文本区分 CJK/ASCII、双边限额、输出推理下限。相同 Unicode 码点的字符串和 UTF-8 表示在审核及中断估算中产生相同的计费数。测试包含 BMP、补充字符和混合文本。 [原性质](../../apps/gateway/src/__test__/stream-usage-estimate.test.ts) · [编码等价](../../apps/gateway/src/__test__/unicode-billing-estimate-properties.test.ts)
- [a blocked stream without input usage bills cached prompt tokens twice (%j)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-usage-estimate.test.ts#L450) · `31ba9a4`
  有限枚举：cache 写、读、混合三组分区，加回未缓存输入后均等于相同未分区对照的 100；另一个阶梯测试泛化的是中断估算入口。 [现行见证](../../apps/gateway/src/__test__/stream-usage-estimate.test.ts)
- [stream and moderation fallbacks fail closed when authorized hosted tools or priced non-token snapshot dimensions are unobserved](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-usage-estimate.test.ts#L602) · `0ae96be`
  有限分支：允许的托管工具或已定价非 token 维度未观测时，两种估算均不可假定为零；补齐工次数后检查回传真实次数。 [现行见证](../../apps/gateway/src/__test__/stream-usage-estimate.test.ts)
- [moderation estimation accepts flat settlement with a missing rated duration](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/stream-usage-estimate.test.ts#L728) · `8acc06a`
  有限对照：供应商侧 audio_seconds 计价，缺时审核回退返回 null，有明确 1.5 秒时须保留。可交换价格侧、维度及显式零。 [现行见证](../../apps/gateway/src/__test__/stream-usage-estimate.test.ts)

## `apps/gateway/src/__test__/unary-moderation-properties.test.ts`

- [redacted output still reaches the client through $name](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/unary-moderation-properties.test.ts#L211) · `31ba9a4`
  有限枚举：已知各协议的文本和伴随数据载体在改写后客户端不可见原文，且保留用量；相邻用例还对可审核位置验证阻断。 [现行见证](../../apps/gateway/src/__test__/unary-moderation-properties.test.ts)
- [redaction moves Messages text ahead of its thinking block](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/unary-moderation-properties.test.ts#L233) · `31ba9a4`
  原例与生成对照：Messages 中 thinking、签名、工具和改写文本按原序。每协议 120 轮生成工具/文字布局补充顺序保障；生成器未加入 thinking。 [现行见证](../../apps/gateway/src/__test__/unary-moderation-properties.test.ts)
- [redaction moves Gemini tools ahead of text and drops its signature](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/unary-moderation-properties.test.ts#L253) · `31ba9a4`
  生成对照：带签名的 Gemini 文本与工具 120 轮生成布局，各自保留原位置和签名；生成四类改写并逐次比较整份响应结构。 [现行见证](../../apps/gateway/src/__test__/unary-moderation-properties.test.ts)
- [redaction merges Responses messages, replaces their IDs and drops refusals](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/unary-moderation-properties.test.ts#L272) · `31ba9a4`
  原例与生成对照：Responses 文字项 ID、拒绝、工具、思考和聚合文本由原例检查；另有 120 轮随机文本/工具及 ID 比较，生成器不含拒绝。 [现行见证](../../apps/gateway/src/__test__/unary-moderation-properties.test.ts)
- [redacting a $operation response rounds an exact number](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/apps/gateway/src/__test__/unary-moderation-properties.test.ts#L308) · `31ba9a4`
  有限枚举：Chat/Gemini 两种信封的 index 为 9007199254740993 时，经输出审核后精确字面量保留。应变动原始数字类型、嵌套路径与符号。 [现行见证](../../apps/gateway/src/__test__/unary-moderation-properties.test.ts)

## `packages/kernel/src/__test__/money.test.ts`

- [kernel cost calculation accepts mismatched partial cache write partitions and reasoning_tokens above output_tokens](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/money.test.ts#L279) · `f7d6170`
  总缓存写入与已知分区必须相容，思考量不能超过总输出。覆盖零、相等、差一及超安全整数边界，错误类别与有效对照分开验证。 [现行见证](../../packages/kernel/src/__test__/money.test.ts)
- [calculateCompiledCostAtoms fast-path loses float64 precision across 21 unit-safe dimensions](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/money.test.ts#L408) · `0ae96be`
  各维度单项可精确表示仍不保证和可精确表示。17 至 21 个维度用 BigInt 独立求和，加入单位余数使浮点吞位可见。 [现行见证](../../packages/kernel/src/__test__/money.test.ts)

## `packages/kernel/src/__test__/pricing-engine.test.ts`

- [TTL-only cliff driver under-reserves an aggregate cache write rate](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-engine.test.ts#L20) · `0ae96be`
  仅依据短 TTL 定阶时，已知总量和任一个 TTL 可推出另一个。在上限 10 内枚举总量和所有分配，逐一与阶梯单价乘积比较。 [现行见证](../../packages/kernel/src/__test__/pricing-engine.test.ts)
- [unmatched matrix rejects a valid base reasoning rate](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-engine.test.ts#L56) · `0ae96be`
  属性矩阵仅替换匹配行的费率。逐一枚举输出 0 至 10 和全部思考子集，普通与 premium 应按两种独立单价结算。 [现行见证](../../packages/kernel/src/__test__/pricing-engine.test.ts)
- [a snapshot settles with missing %s usage](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-engine.test.ts#L79) · `0ae96be`
  缺少已计价的思考或搜索证据必须拒绝。对应维度显式为零与有正用量时，按独立算例分别检查收费。 [现行见证](../../packages/kernel/src/__test__/pricing-engine.test.ts)

## `packages/kernel/src/__test__/pricing-regressions.test.ts`

- [an unpriced cliff driver is treated as zero when upstream omitted it](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-regressions.test.ts#L20) · `8acc06a`
  用未单独计价的输入量或搜索次数作为阶梯驱动，分别检查单维以及与图片数量相加的双维驱动。逐一省略驱动时，金额与明细入口均拒绝结算。显式为零和阈值前、等于、超过阈值的用量，则按 1 或 10 原子乘以输出数，实际明细同时返回匹配的阶梯。 [现行见证](../../packages/kernel/src/__test__/pricing-regressions.test.ts)
- [progressive.output_tokens with reasoning_rate under-reserves interior breakpoint split](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-regressions.test.ts#L55) · `0ae96be`
  当可见输出采用累进费率、思考另计费时，预扣至少覆盖任意拆分的实付。小上限内逐量穷举，并对多个可复现的价卡与计算的最大值比较。 [现行见证](../../packages/kernel/src/__test__/pricing-properties.test.ts)
- [cliff + progressive.output_tokens + reasoning_rate flips curve precedence when reasoning_tokens > 0](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-regressions.test.ts#L91) · `0ae96be`
  输入低于、等于和高于阶梯阈值时，对输出为 0、1、7、100 的所有思考与可见文本拆分，直接比较输入费用、可见输出费用和思考费用之和。两张价卡的高阶思考单价分别与可见输出相同或不同。 [现行见证](../../packages/kernel/src/__test__/pricing-properties.test.ts)
- [tightened reservation under-reserves subset or unpriced cliff.driver dimensions](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-regressions.test.ts#L139) · `0ae96be`
  限缩输入时，缓存分区和未直接计价的驱动仍能抬高整单价格。固定反例配合生成价卡以及可行输入的预扣下界检查。 [现行见证](../../packages/kernel/src/__test__/pricing-properties.test.ts)
- [cross-layer cache/bound conflicts, side leaks, and matrix-vs-progressive shadowing fail or misbill](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-regressions.test.ts#L214) · `0ae96be`
  客户和供应商价卡选择各自独立；匹配矩阵改变的费率不能被较低优先级曲线遮盖。交叉选择用同一用量、不同费率辨认选错的一侧。 [现行见证](../../packages/kernel/src/__test__/pricing-regressions.test.ts)
- [progressive-only token/cache omissions, negative margin rounding, >38-digit modifiers, prototype attrs, and invalid calendar dates](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-regressions.test.ts#L338) · `0ae96be`
  只存在累进费率的维度仍需用量；数值边界涉及有符号舍入、38 位精度和有效日历日。这条历史声明包含多个不同故障，各自有正反输入。 [现行见证](../../packages/kernel/src/__test__/pricing-regressions.test.ts)
- [effective_card strips matrix, partial cache-write TTL ceilings fail closed, EXACT_RATE_CARD rejects BEST_FOR_CUSTOMER, and hasCompleteSnapshotUsage guards non-token & reasoning dimensions](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-regressions.test.ts#L576) · `0ae96be`
  冻结价卡后只保留生效矩阵结果；不完整的 TTL 上限或缺少计价维度时拒绝结算。另在执行与市场入口对照精确价卡不可用情形。 [现行见证](../../packages/kernel/src/__test__/pricing-regressions.test.ts)
- [an aggregate cache cliff accepts a single TTL or uses only one of both TTLs](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/kernel/src/__test__/pricing-regressions.test.ts#L762) · `8acc06a`
  以缓存总和作为驱动时，缺总量且缺一个 TTL 会有多种合法总数；同时给出两个 TTL 才能用其和确定阶梯。多个分区组合核对阶梯上下界。 [现行见证](../../packages/kernel/src/__test__/pricing-regressions.test.ts)

## `packages/ledger/src/__test__/ledger-core.test.ts`

- [separate arrivals in a sustained burst each open a durable batch](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/ledger/src/__test__/ledger-core.test.ts#L56) · `0990f82`
  一个正在工作的批次中，后到的请求应由排队批次合并。控制完成信号并改变容量和到达点，检查每个公开请求的结果和实际批次。 [现行见证](../../packages/ledger/src/__test__/ledger-core.test.ts)
- [an idle request waits behind the prior batch's timer](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/ledger/src/__test__/ledger-core.test.ts#L78) · `0990f82`
  空闲时第一项不继承前一个批次的等待时间。对不同容量和刷新模式，先观察完成、再送入新项，检查可观察批次。 [现行见证](../../packages/ledger/src/__test__/ledger-core.test.ts)
- [settlement charges only the input when supplier-priced output evidence is absent](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/ledger/src/__test__/ledger-core.test.ts#L229) · `6cc94be`
  双方用量完整性随各自价格改变。对调两侧费率并分别省略输出或输入，缺失计价维度返回 UNKNOWN，完整或明确替代计价可结算。 [现行见证](../../packages/ledger/src/__test__/ledger-core.test.ts)

## `packages/plugin-engine/src/__test__/async-tasks.test.ts`

- [exponent notation changes the numeric ID used for provider task queries](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L21) · `c39fd7f`
  在可展开为少于 256 位的有限整数范围内，改变 JSON 的小数点、尾零或指数拼写不改变查询用的十进制 ID。 独立大整数系数和十进制指数计算期望，固定种子 2000 例，含 2⁵³ 邻值及负数。实现对更长数字保留原词法。 [现行见证](../../packages/plugin-engine/src/__test__/exact-number-properties.test.ts)
- [an exactly representable task ID at or above 1e21 is queried in exponent form](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L31) · `f7d6170`
  同一范围内，1e21 以上的整数 ID 仍展开为十进制，失败任务的整数错误码也保留精确值。 ID 与错误码共用 exactNumberText；两组各 2000 个整数与等值拼写、相邻值比较，基线另断言 3e24 的实际返回码。 [现行见证](../../packages/plugin-engine/src/__test__/exact-number-properties.test.ts)
- [configured exponent error codes stop matching their exact numeric task errors](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L51) · `f7d6170`
  四个指数 × 三个系数，展开/指数原文与两种配置拼写交叉，比较相邻整数与非退款优先。 非数值上游字符串不参与这种规范化。 [现行见证](../../packages/plugin-engine/src/__test__/provider-evidence-families.test.ts)
- [an undeclared MiniMax error field makes a failed task refundable](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L120) · `d232e84`
  失败且仅供应商私有路径给出错误码时，显式声明才提供退款证据；已计费指示优先。 穷举声明与计费两个布尔值及两类错误码，共八种输入，核对完整解释结果。 [现行见证](../../packages/plugin-engine/src/__test__/async-tasks.test.ts)
- [a non-scalar upstream error code prevents the failed task from being handled](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L129) · `c39fd7f`
  五种正常结构化值 × 三个配置路径，以同一路径的有效标量作阳性对照，状态仍为 FAILED/unknown。 未涵盖所有上游状态或非 JSON 对象。 [现行见证](../../packages/plugin-engine/src/__test__/provider-evidence-families.test.ts)
- [a rounded provider error code becomes refundable](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L137) · `c39fd7f`
  退款/不可退款规则相差一个单位时，即使浮点表示相同，也按精确上游整数分类。 2000 个生成的整数交换近邻与规则类别，独立大整数预言机核对分类与代码。 [现行见证](../../packages/plugin-engine/src/__test__/exact-number-properties.test.ts)
- [a dot-only task ID normalizes out of the configured path segment](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L150) · `c39fd7f`
  去空格后的点段 ID 作完整路径段时拒绝，作查询值时保留；其他合法 ID 保留。 以相同双点 ID 对照两个传输位置，并有正常 ID 对照。判定联合检查点段值与路径模板的完整分段；单点分支在实现中，基线只举双点。 [现行见证](../../packages/plugin-engine/src/__test__/async-tasks.test.ts)
- [a published fractional refund code stops matching its exact upstream value](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L159) · `c39fd7f`
  数字型小数退款规则范围合法且十进制值确切相等时才命中，浮点舍入近邻不命中。 2000 组随机等值和上下近邻，含 4.5、1e-7 和 123456.789；以独立大整数缩放比较为准。 [现行见证](../../packages/plugin-engine/src/__test__/exact-number-properties.test.ts)
- [an unsafe numeric refund rule automatically refunds a response with the rounded code](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/async-tasks.test.ts#L175) · `c39fd7f`
  绝对值大于 MAX_SAFE_INTEGER 的数字型退款规则永不产生系统错误退款证据。 同组数值规则同时包含最大安全整数、2⁵³ 和 1e21，边界内命中与边界外拒绝均检查。 [现行见证](../../packages/plugin-engine/src/__test__/exact-number-properties.test.ts)

## `packages/plugin-engine/src/__test__/media-usage.test.ts`

- [a matched usage alias drops Gemini tool-use input reported in a later media frame](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/media-usage.test.ts#L41) · `f7d6170`
  计量别名出现在哪一帧均不改变 Gemini 媒体的净输入＝提示＋工具输入－缓存，输出＝候选＋思考。 500 组随机金额无关计数及 2～5 帧分配，预言机直接使用生成时的总量，并检查别名实际落在两个输入分量之间。 [现行见证](../../packages/plugin-engine/src/__test__/media-usage.test.ts)
- [billing images by result entries counts metadata; all eight-slot delivery masks agree with the actual artifacts](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/media-usage.test.ts#L94) · `d6c901f`
  指定八个返回槽中，图片数量等于含有效 URL 或有效 base64 产物的槽数，同内容逆序流式投递数量相等。 穷举八槽的 256 个有效位掩码，独立取置位数；无效槽在四种形状中按位置选择。未穷举所有图像字段或槽数。 [现行见证](../../packages/plugin-engine/src/__test__/media-usage.test.ts)

## `packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts`

- [cutoff drops an upstream Webhook transformation for %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L34) · `97f7ace`
  两种 Webhook 模式 × 64/96 字节限制 × 四种正文分片 × 有无句号，比较 benign 扩写全文、最终交付、UTF-8 有界送审片段。 检查正向转换的完整性；异步截止、重叠命中、不同 plugin 优先级裁决仍由原有各自测试证明。 [现行见证](../../packages/plugin-engine/src/__test__/webhook-window-families.test.ts)
- [%s rejects a full Webhook window instead of sending bounded fragments](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L86) · `97f7ace`
  两种 Webhook 模式 × 64/96 字节限制 × 四种正文分片 × 有无句号，比较 benign 扩写全文、最终交付、UTF-8 有界送审片段。 检查正向转换的完整性；异步截止、重叠命中、不同 plugin 优先级裁决仍由原有各自测试证明。 [现行见证](../../packages/plugin-engine/src/__test__/webhook-window-families.test.ts)
- [a large first cutoff fragment waits for the Webhook verdict (separate stages: %s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L118) · `97f7ace`
  首段超过 cutoff 窗口时，推入可在审查尚无决议时交付原文。 一个与多个阶段两种拓扑挂起首个 verdict，先等待审查已进入，再观察实际 push 是否完成。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts)
- [a lower-priority cutoff reviews the retained overflow suffix first (limit %s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L159) · `97f7ace`
  早期 cutoff 与晚期 cutoff 都能拦截溢出尾段时，由前者决定规则和收费。 80/128 两个下游限额，两个阶段返回可区分决议，核对优先规则和费用策略。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts)
- [cutoff overflow defers a sentence-ending suffix to the wrong hook](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L195) · `97f7ace`
  一个完整窗口之后的带句末标点尾段必须在 chunk 钩子被审查。 仅 chunk 钩子能拦截该尾段，观察 finalize 的规则；只有一个窗口尺寸及一个句末符号样本。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts)
- [a cutoff overflow sends the partial next window before its text arrives](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L223) · `97f7ace`
  已满窗口之后留存的未完成尾段与后续推入组成下一次审查文本。 跨两次推入的尾词只有合并才命中，观察最终拦截；仅固定切分。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts)
- [a cutoff transformation exceeds the next Webhook byte limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L248) · `97f7ace`
  两种 Webhook 模式 × 64/96 字节限制 × 四种正文分片 × 有无句号，比较 benign 扩写全文、最终交付、UTF-8 有界送审片段。 检查正向转换的完整性；异步截止、重叠命中、不同 plugin 优先级裁决仍由原有各自测试证明。 [现行见证](../../packages/plugin-engine/src/__test__/webhook-window-families.test.ts)
- [HOLD review with an overlap releases a blocked word split by $where](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L316) · `f7d6170`
  配置足够重叠的 HOLD 窗口时，跨边界匹配的任何部分不得在阻断前泄露，无匹配则交付原文。 随机字符、切块和若干重叠/窗口/声明组合逐一对照整段扫描；原例另覆盖超大首段、句末、末批。 [现行见证](../../packages/plugin-engine/src/__test__/stream-review-properties.test.ts)
- [a HOLD rewrite that outgrows the next window lets its reviewer miss a split word](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L354) · `f7d6170`
  上游 HOLD 扩写越过后级窗口时，后级重叠审查仍能拦截跨窗词，放行时精确交付改写文本。 控制同一改写触发/不触发后级，并检查所有审查片段的实际字节数；固定词和边界。 前后 HOLD 分别改写时，每一段须保留属于该审查者自己的重叠区。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts)
- [an invalid stored overlap sends requests above the review window limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L444) · `f7d6170`
  存量 HOLD 的重叠配置不合法时，在网络调用前阻断并给出 webhook_buffer_limit。 实现预检覆盖非整数、负值、两倍重叠超上限；用例只覆盖超上限一类，确认无回调。 对分段进入与 EOF 进入的文本核对后段所见重叠。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts)
- [a downstream rewrite replaces the overlap an earlier reviewer needs](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L456) · `f7d6170`
  下游 HOLD 改写不能替换上游保留的重叠，后续输入继续与上游自己的原尾段匹配。 两个阶段使用不同决策文本，跨两次推入后核对上游判定；每个 stage 单独保存 carry。 后段改写不得清空前段窗口，在 UTF-8 分割和 EOF 扩写条件下核验。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts)
- [text released by an earlier webhook at the end splits a word across later windows](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts#L474) · `f7d6170`
  只在 EOF 释放的前级文本仍经过下游有界重叠窗口；命中才拦截，放行时完整交付。 相同两阶段拓扑用存在/不存在的词对照，检查所有送审片段；固定窗口和切分。 多段重写的结果还要经过后段独立审核，验证了实际保留的窗口。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline-webhook-stream.test.ts)

## `packages/plugin-engine/src/__test__/pipeline.test.ts`

- [%s ignores its configured position relative to WASM (Webhook first: %s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline.test.ts#L28) · `c39fd7f`
  WASM 和 Webhook 的配置优先级决定后者见到原文还是改写，最终客户端见改写结果。 穷举 Webhook 的两模式和两种先后，核对实际送审文本与最终拼接。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline.test.ts)
- [a lower-priority cutoff decides how a blocked stream is charged (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline.test.ts#L103) · `c39fd7f`
  两个 cutoff 都会阻断时，较低优先级回调不能抢先决定扣费，包含中间 WASM 扩写的情形。 受控挂起首个裁决，三种窗口/扩写条件核对规则、费用和已启动回调。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline.test.ts)
- [a fragment released by HOLD at EOF skips downstream WASM chunk review](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline.test.ts#L179) · `c39fd7f`
  上游 HOLD 在 EOF 释放一段文字，仍须经过后级 WASM 的 chunk 审查。 WASM 仅在 chunk 钩子拒绝该尾段，核对最终不发正文及阻断规则；固定输入。 三种 WASM/HOLD 组合在 EOF 发生正常改写后，后续阶段和消费者得到正确正文。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline.test.ts)
- [a WASM end transform skips the next WASM chunk reviewer](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline.test.ts#L234) · `c39fd7f`
  WASM end 追加的正文也属于下一 WASM 的 chunk 输入。 后级仅在 chunk 审查追加的页脚时拒绝；核对已批准前缀和最终阻断。仅单组页脚。 三种 WASM/HOLD 组合在 EOF 发生正常改写后，后续阶段和消费者得到正确正文。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline.test.ts)
- [a terminal drain can exceed the downstream Webhook byte limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline.test.ts#L286) · `c39fd7f`
  EOF 流入只支持 end 的下游 Webhook 时，超限正文在发送前返回 host_capacity。 22 个三字节字符越过 64 字节预算，观察阻断、错误种类和零次发送；单一超界样本。 三种 WASM/HOLD 组合在 EOF 发生正常改写后，后续阶段和消费者得到正确正文。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline.test.ts)
- [a configured WASM cannot handle an explicitly empty stream fragment](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/pipeline.test.ts#L343) · `c39fd7f`
  显式 push 空字符串仍触发已声明 chunk 钩子的 WASM。 替身只为空字符串生成可区分的变换，核对可观察的 emit；空串本身是本性质的唯一正文。 [现行见证](../../packages/plugin-engine/src/__test__/pipeline.test.ts)

## `packages/plugin-engine/src/__test__/providers.test.ts`

- [a rounded JSON error number could falsely confirm that a paid request did not execute](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/providers.test.ts#L50) · `77271b4`
  对供应商错误数字的 equals 或 in 匹配，只有与安全整数配置精确相等才可归为 NOT_EXECUTED。 2000 个等值及极近上下邻值样本，独立大整数比较；固定 HTTP 503 和嵌套取值路径。 [现行见证](../../packages/plugin-engine/src/__test__/exact-number-properties.test.ts)
- [applyBodyTransforms clamp skips extended-precision JSON literal that rounds to the bound](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/providers.test.ts#L726) · `0ae96be`
  clamp 的输入在精确十进制区间内保持原值，越界取相应边界，包含仅在浮点舍入后等于边界的值。 3000 次单边/双边整数与小数界生成，用系数和指数判定越界并比对精确序列化输出。 [现行见证](../../packages/plugin-engine/src/__test__/exact-number-properties.test.ts)

## `packages/plugin-engine/src/__test__/request-profiles.test.ts`

- [a custom Gemini dialect inherits reasoning rules without declaring a model profile](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/request-profiles.test.ts#L15) · `d232e84`
  自定义 Gemini 方言单凭模型名字不能继承内置推理配置，必须具备适用的显式模型配置。 移除内置模型表再请求 low 得到 422；同文件另覆盖显式 route 配置与内置名称的成功对照。 [现行见证](../../packages/plugin-engine/src/__test__/request-profiles.test.ts)
- [%s misclassifies Responses endpoints %s, stream=%s, override=%s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/request-profiles.test.ts#L154) · `30ec897`
  线协议由实际端点路径、查询与覆盖共同决定；查询值中出现另一个公共路径不能改变线协议。 八行路径矩阵含模板、规范化和流覆盖；同文件的双基础方言和双向目标矩阵另外验证选择器。未穷举 URL 空间。 [现行见证](../../packages/plugin-engine/src/__test__/request-profiles.test.ts)
- [a private endpoint with a distinct query overrides the plugin's declared wire protocol](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/request-profiles.test.ts#L181) · `d232e84`
  私有路径使用声明协议，换到已知公共路径则按新目的地，显式协议覆盖可直接选定。 同一配置三种选路有区分结果；两种流模式另核对实际输出的 messages/input。 [现行见证](../../packages/plugin-engine/src/__test__/request-profiles.test.ts)
- [streaming Responses reusing the regular %s Chat address gets a Responses body](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/request-profiles.test.ts#L212) · `30ec897`
  Responses 的流地址若恰为 Chat 常规地址，流式选 Chat，非流仍选 Responses。 穷举 Chat 声明在 chat 或 default 的两个位置，两个传输模式。 [现行见证](../../packages/plugin-engine/src/__test__/request-profiles.test.ts)
- [Responses and Chat URLs with distinct query selectors are treated as the same endpoint (stream=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/request-profiles.test.ts#L235) · `30ec897`
  即使 pathname 相同，已声明的不同 query 选择器也可区分 Chat/Responses 线协议。 除流/非流双例，另交叉两个基础方言、源、目的地和附加 query，并检查逆序键和实际编码正文。 [现行见证](../../packages/plugin-engine/src/__test__/request-profiles.test.ts)
- [a valid custom Responses path is rejected when an unused Chat template cannot render](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/request-profiles.test.ts#L255) · `30ec897`
  不能渲染的备用 Chat 模板不能否决已可渲染的 Responses 路径。 固定 deployment..v2 模型和未使用模板；仅证实此例外分支。 三种正常模型名带双点时，未使用的 Chat 模板不可渲染，不应阻止选择有效 Responses 端点。 [现行见证](../../packages/plugin-engine/src/__test__/request-profiles.test.ts)
- [overriding an endpoint with its rendered URL loses its declared protocol](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/request-profiles.test.ts#L271) · `d232e84`
  两个显式线协议 × 两个传输模式 × 三个模型名，在私有路径与流式路径完成渲染后核对选择。 流路径单独声明 stream_protocol；只比较无歧义地址。 [现行见证](../../packages/plugin-engine/src/__test__/provider-evidence-families.test.ts)
- [provider path validation accepts a placeholder with hard-coded Gemini actions](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/request-profiles.test.ts#L287) · `d232e84`
  通用端点模板的占位符集合不包含将 Gemini 动作硬编码到宿主的 stream_action。 以一个包含合法和未注册占位符的模板核对拒绝原因；不涉及其他未知标记。 [现行见证](../../packages/plugin-engine/src/__test__/request-profiles.test.ts)

## `packages/plugin-engine/src/__test__/webhook.test.ts`

- [HOLD text escapes approval with only $hook declared](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/webhook.test.ts#L139) · `c39fd7f`
  单独声明 chunk 或 end 的 HOLD Webhook 在审批完成前不得发出文本，拒绝后正文仍为空。 两个声明与相异的触发窗口，以回调实收正文和最终 rule_code 为判据；没有覆盖全部钩子和窗口组合。 [现行见证](../../packages/plugin-engine/src/__test__/webhook.test.ts)
- [a successful Webhook callback from before the failure incorrectly closes the circuit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/webhook.test.ts#L185) · `077fdd0`
  断路器开启后，开启前发出的成功回复不能关闭当前一代断路器。 控制旧回调、失败开路、旧回调成功、随后再调用的次序；观察第三次不触发网络且返回开路。单一并发交错。 [现行见证](../../packages/plugin-engine/src/__test__/webhook.test.ts)
- [compressed webhook response with small Content-Length buffers past max_response_bytes instead of cancelling stream](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/plugin-engine/src/__test__/webhook.test.ts#L652) · `077fdd0`
  Webhook 读取响应受实际解码字节数约束；超过上限即取消读取，合法小响应通过。 替身产生已解码正文并报告较小 Content-Length，观察取消和特定故障码。未穿过真实内容编码层。 [现行见证](../../packages/plugin-engine/src/__test__/webhook.test.ts)

## `packages/protocol/src/__test__/conversion.test.ts`

- [modifying a completed stream's bytes corrupts subsequent DONE frames](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/conversion.test.ts#L17) · `077fdd0`
  逐位置改变一个实际 DONE 返回字节，重新编码下一帧时每个字节仍与协议常量相等，并恢复该位置。 仅验证标准 DONE 固定帧的单字节修改。 [现行见证](../../packages/protocol/src/__test__/stream-evidence-families.test.ts)
- [SSEParser strips mid-stream U+FEFF at chunk boundaries while preserving stream-start BOM stripping](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/conversion.test.ts#L627) · `077fdd0`
  有效 SSE 流切换传输分块不改变语义，只去除流开头的 BOM，正文中的 U+FEFF 必须保留。 3000 个随机流有/无开头 BOM，正文字符集含 U+FEFF；参考结果从生成时的完整逻辑行计算，并同解析后的字段比较。 [现行见证](../../packages/protocol/src/__test__/sse-partition-properties.test.ts)

## `packages/protocol/src/__test__/kernel.test.ts`

- [CRLF separators are undercounted against the SSE event byte limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/kernel.test.ts#L143) · `8acc06a`
  SSE 单事件限制按实际 UTF-8 字节含分隔符计数，CRLF 占两字节，恰好限额可通过。 不同分块、Unicode、三类换行与接近最大事件字节数的限额，以独立编码完整原始事件的大小为准，3000 个生成流。 [现行见证](../../packages/protocol/src/__test__/sse-partition-properties.test.ts)

## `packages/protocol/src/__test__/metering.test.ts`

- [Gemini loses previously metered thoughts when the final text frame omits them](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/metering.test.ts#L338) · `6cc94be`
  Gemini 的最终输出＝最后有效候选计数＋最后有效思考计数；思考缺省沿用，显式零替换。 Gemini 的 3000 组随机快照以生成时的分量总计核对，基线与相邻用例另外给出缺省和显式零的固定对照。 [现行见证](../../packages/protocol/src/__test__/usage-snapshot-properties.test.ts)
- [hosted tool counts are extracted from OpenAI Responses output\[\] and Anthropic server_tool_use with alias conflict checks](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/metering.test.ts#L609) · `0ae96be`
  OpenAI 工具输出项按类别计次，与正文项或次序无关；Anthropic 读取 server_tool_use；已报别名冲突必须报错。 1/2/5 次搜索交叉三种排列，有无冲突对照；同文件具名回归另外验证 Anthropic、代码执行和 Responses 终帧。 [现行见证](../../packages/protocol/src/__test__/metering.test.ts)
- [an OpenAI-compatible response applies undeclared DeepSeek cache fields](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/metering.test.ts#L713) · `d232e84`
  OpenAI 方言未声明 DeepSeek 字段时，该字段不能拆分缓存桶；声明两分量后才校验合计与提示总数。 固定未声明的矛盾分区仍返回原始总数；相邻性质在显式声明后穷举三个分帧字段的六种顺序与两个总数结果。 [现行见证](../../packages/protocol/src/__test__/metering.test.ts)

## `packages/protocol/src/__test__/request-compat.test.ts`

- [Responses echoed input items with id/status and text-array function_call_output fail conversion](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L4) · `0ae96be`
  独立选择 item id/status 有无和多段文本形态，以实际 Chat 结果的 call_id 与文本顺序判定。 不是所有历史 Response item 的类型。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [Responses rejects its previous output text with empty annotations in %s mode](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L72) · `30ec897`
  Chat 历史回放在两种转换模式、ASCII/Unicode/换行/空白的四种正文都保留原文。 只覆盖空 annotations。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [Responses reasoning.summary fails in compat mode while remaining rejected in strict mode](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L124) · `0ae96be`
  三个 effort × 三种有效 summary，各检查 compat 丢弃记录/保留 effort 及 strict 拒绝。 未知 summary 类型仍由基线测试。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [Anthropic tool_result text-block arrays and compat is_error fail conversion](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L147) · `0ae96be`
  两种转换模式、is_error 缺省/false/true 和两种文本数组，核对工具消息与唯一丢弃记录。 结构化错误值在基线固定例。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [Anthropic thinking parameter fails cross-protocol conversion](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L224) · `0ae96be`
  Messages disabled、adaptive、enabled 预算分别按其可表达语义归一化；严格模式拒绝预算信息损失，兼容模式记录损失，冲突不得掩盖。 同一测试列出关闭、自适应、预算阈值、显式 effort、相互矛盾和非法类型，对各分支检查结果；预算只测代表点。 [现行见证](../../packages/protocol/src/__test__/request-compat.test.ts)
- [compat conversion silently drops the MiniMax reasoning extension](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L365) · `d232e84`
  通用 Chat 请求中私有 reasoning_split 在 strict 与 compat 均显式拒绝。 同一输入穷举两个模式；字段白名单与兼容可丢弃名单共同限制该行为。 [现行见证](../../packages/protocol/src/__test__/request-compat.test.ts)
- [Gemini snake_case request fields fail decoding and duplicate camel/snake aliases silently collide](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L415) · `0ae96be`
  两种顶级拼写 × 四个生成选项的全部 16 种混合拼写，并逐字段制造合法值相同的重复声明验证拒绝。 未覆盖 Gemini 所有别名字段。 [现行见证](../../packages/protocol/src/__test__/gemini-request-families.test.ts)
- [reasoning-only items interrupt parallel Chat tool results when images are attached](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L552) · `30ec897`
  两至四个倒序图像工具结果，穷举在每个中间位置插入推理项的掩码，检查角色、ID、URL。 未枚举任意长历史或工具结果混入多种媒体。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [Responses tool image detail is rejected before choosing a protocol](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L589) · `30ec897`
  low/high × 1/3 张图，单独比较实际 Chat 图像细节、Messages 严格拒绝或仅一次丢弃；丢失/空/空格 ID 均拒绝。 数据 URI 由已有独立固定测试。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [image tool result without a call ID would emit an empty Messages tool_use_id](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L634) · `30ec897`
  low/high × 1/3 张图，单独比较实际 Chat 图像细节、Messages 严格拒绝或仅一次丢弃；丢失/空/空格 ID 均拒绝。 数据 URI 由已有独立固定测试。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [generic Chat conversion treats a vendor reasoning alias as a public request field](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-compat.test.ts#L676) · `d232e84`
  Chat 公共请求中的私有 message.reasoning 字段必须拒绝。 以同一条含供应商字段的消息观察字段级错误。字段白名单包含公共转换接受的 reasoning_content，未包含 reasoning。 [现行见证](../../packages/protocol/src/__test__/request-compat.test.ts)

## `packages/protocol/src/__test__/request-conversion.test.ts`

- [cross-protocol chat conversion rejects store: false instead of preserving stateless execution](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-conversion.test.ts#L4) · `12c32a8`
  Chat 的 store=false/null 跨格式保持无状态；Chat/Responses 的 store=true 不受 strict/compat 的选择影响而被拒绝。 穷举两种 mode 与两个来源的 true，另核对 false/null 的 Responses store 和流标记与 Messages 正文；字符串 false 是类型对照。 [现行见证](../../packages/protocol/src/__test__/request-conversion.test.ts)
- [cross-protocol chat conversion rejects reasoning_effort instead of mapping to responses and messages effort](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-conversion.test.ts#L43) · `12c32a8`
  合法 reasoning effort 在可表达的 Chat、Responses、Messages 目标保留；null 为缺省，不支持的目标配置或坏类型显式拒绝。 来自三种协议的有限 effort 和目标矩阵，核对实际字段或精确报错；不代表任意模型能力组合。 [现行见证](../../packages/protocol/src/__test__/request-conversion.test.ts)
- [%s writes none into Messages effort instead of disabling thinking](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-conversion.test.ts#L178) · `30ec897`
  Chat 或 Responses 指定 none 再转 Messages 时得到 disabled thinking，且不生成 output_config.effort=none。 两个来源穷举，同一目的编码有专门的 none 分支，只在非预算路径写 disabled。 [现行见证](../../packages/protocol/src/__test__/request-conversion.test.ts)
- [encodeRequest fails on empty tool arguments, accepts non-object tool args, and rounds large integers in tool history](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-conversion.test.ts#L256) · `0ae96be`
  请求工具参数要求对象，空参数串表示空对象，非对象拒绝，对象中的精确数不能改变。 生成嵌套精确数字对象，对四种源和各目标核对数值；空串与非对象由本行固定对照覆盖。 [现行见证](../../packages/protocol/src/__test__/exact-number-properties.test.ts)

## `packages/protocol/src/__test__/request-params-and-tools.test.ts`

- [encodeRequest emits unsupported stop field for responses target instead of rejecting in strict mode and dropping in compat mode](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-params-and-tools.test.ts#L73) · `0ae96be`
  空、单项及含换行/Unicode 的多项 stop 在四种目标/模式检查实际回写或记录。 有限 stop 内容和长度。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [cross-protocol tool turns split parallel function calls and tool outputs into consecutive same-role messages](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-params-and-tools.test.ts#L112) · `0ae96be`
  并行调用和结果在跨协议后保持关联与顺序，要求角色交替的目标对相邻同角色合并。 生成多轮、多调用与结果重排，以独立事件序列检查各协议对、ID 配对和角色交替；固定回归另拒绝孤立结果。 [现行见证](../../packages/protocol/src/__test__/request-tool-turn-properties.test.ts)
- [tool_choice accepts contradictory type/name combinations while valid parallel_tool_calls and Gemini allowedFunctionNames map strictly](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-params-and-tools.test.ts#L299) · `0ae96be`
  四个已声明工具的全部非空子集，正反两序与加入未知值对照，检查唯一选定/必选与保留下来的工具集合。 其他 tool_choice 语法仍用有效/非法固定例。 [现行见证](../../packages/protocol/src/__test__/request-compatibility-families.test.ts)
- [response_format and Gemini responseMimeType silently accept invalid or schema-less formats](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-params-and-tools.test.ts#L393) · `0ae96be`
  输出格式或 MIME 必须有可表达且有效的声明；合法 JSON 对象/普通正文按其语义保留，非法或缺必需 schema 时拒绝。 四类协议的有效和无效格式表逐项校验；未生成 JSON Schema 语法空间。 [现行见证](../../packages/protocol/src/__test__/request-params-and-tools.test.ts)
- [decodeRequest rejects JSON null optional parameters and silently masks conflicting max_tokens and max_completion_tokens](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-params-and-tools.test.ts#L457) · `0ae96be`
  各协议所支持的可选采样、工具或输出参数为 null 时按缺省处理。Chat 两个非空输出上限同时出现时必须拒绝。 四个来源分别检查代表 null 字段，检查冲突输出上限返回 422；实现先排除 null，再检查两字段共存。 [现行见证](../../packages/protocol/src/__test__/request-params-and-tools.test.ts)

## `packages/protocol/src/__test__/request-reasoning-and-strict-tools.test.ts`

- [converted %s output schema rounds exact numerical constraints](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-reasoning-and-strict-tools.test.ts#L136) · `30ec897`
  三个目标各用 minimum、maximum、multipleOf 与三个超出二进制双精度精确整数范围的正整数交叉验证，约束位于 schema.properties.n。其他约束深度不在这个矩阵中。 [现行见证](../../packages/protocol/src/__test__/request-reasoning-and-strict-tools.test.ts)
- [Gemini minimal reasoning is rejected before a custom Messages budget can map it](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-reasoning-and-strict-tools.test.ts#L147) · `30ec897`
  Gemini MINIMAL 可延迟到目标 Messages 预算策略解释；声明最小值时按该值生成，缺配置拒绝。 只差 target profile 的成功/拒绝对照；encodeThinkingBudget 对无显式映射的 minimal 取 minimum，仍受输出上限约束。 三个不同的定制下限都须映射为对应预算；无该映射时拒绝。 [现行见证](../../packages/protocol/src/__test__/request-reasoning-and-strict-tools.test.ts)
- [an undeclared high effort gets assigned a fixed reasoning budget on %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/request-reasoning-and-strict-tools.test.ts#L164) · `d232e84`
  两个预算型目标分别枚举 low、medium、high、xhigh 映射的全部 16 个子集。已声明等级按其独有预算编码，逐项缺省时以 422 conversion_loss 拒绝同一个请求。 [现行见证](../../packages/protocol/src/__test__/request-reasoning-and-strict-tools.test.ts)

## `packages/protocol/src/__test__/response-conversion.test.ts`

- [Responses incomplete with content_filter reason is misclassified as length in response and stream decoding](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/response-conversion.test.ts#L15) · `0ae96be`
  Responses incomplete 若原因为 content_filter，目标保留对应的过滤终止原因，不能归为长度截止。 四种协议之间生成含三类 finish 的非流回复，以目标字典独立判定；本行另验证流式 Chat/Messages 及 max_output_tokens、原因缺失和未知原因。 [现行见证](../../packages/protocol/src/__test__/response-content-properties.test.ts)
- [non-streaming encodeResponse fails on empty tool arguments, accepts non-object tool args, and rounds exact large integers](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/response-conversion.test.ts#L121) · `0ae96be`
  单次响应工具参数的空串成为空对象，非对象拒绝；有效对象中所有被支持的精确数值跨目标不变。 对四种响应源及目标以生成的数字对象交叉检查，基线含空/非法对象对照。 [现行见证](../../packages/protocol/src/__test__/exact-number-properties.test.ts)
- [a configured upstream reasoning path is ignored during conversion](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/response-conversion.test.ts#L311) · `d232e84`
  深度 1、2、4 的声明路径，与同一响应中的替代私有文本相区分；转换后恰好得到期待的思考与正文，保持顺序。 [现行见证](../../packages/protocol/src/__test__/response-conversion.test.ts)
- [a converted stream silently drops a malformed configured reasoning field](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/response-conversion.test.ts#L329) · `d232e84`
  三种合法路径深度各用数字、布尔、数组、对象作为非字符串值，在转为 Messages 时应给出 502 conversion_loss。 [现行见证](../../packages/protocol/src/__test__/response-conversion.test.ts)
- [a private Chat reasoning field is decoded without the configured field](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/response-conversion.test.ts#L341) · `d232e84`
  对深度 1、2、4 的正常响应分别省略配置或指向缺失的子路径时，结果精确等于一条普通文本，私有字段内容没有被采纳。 [现行见证](../../packages/protocol/src/__test__/response-conversion.test.ts)
- [Gemini frames discard final output reported in the configured OpenAI usage dialect](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/response-conversion.test.ts#L352) · `d232e84`
  Gemini 帧的线协议和 OpenAI 用量方言相互独立，最终实报的输出量能成为结算依据。 Gateway 用 buffered 双值和 STOP 内或尾帧两种位置核对实际结算；单测另核对译码器数量与 finalOutputUsage。 [现行见证](../../apps/gateway/src/__test__/mixed-usage-settlement-properties.test.ts)
- [combining the Chat wire with Gemini metering waits for a nonexistent thought count](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/response-conversion.test.ts#L377) · `d232e84`
  Chat 线协议配 Gemini 方言且未观察到思考内容时，候选计数足以成为最终输出用量。 固定的纯正文例同时核对输入、输出及 finalOutputUsage；跨网关另检查有思考时的缺/全计数与 buffered 双模式。 [现行见证](../../apps/gateway/src/__test__/mixed-usage-settlement-properties.test.ts)

## `packages/protocol/src/__test__/stream-chat-content.test.ts`

- [Chat text parts disappear when a stream is converted to %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-chat-content.test.ts#L30) · `31ba9a4`
  同一段包含重复文本、Unicode 和换行的内容经过全部八种分帧，交替使用文本部件数组和字符串。读取 Messages、Gemini、Responses 目标协议的可见正文事件，连接结果须逐字等于原文。 [现行见证](../../packages/protocol/src/__test__/stream-chat-content.test.ts)
- [a Chat content part that cannot be expressed in %s is dropped from a stream](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-chat-content.test.ts#L44) · `31ba9a4`
  Chat 内容数组有不可表达的部件时，转到 Messages/Gemini/Responses 均以 502 conversion_loss 拒绝。 相同 thinking 形状穷举三个目标，正常文本在相邻测试成功。其他非法形状未穷举。 [现行见证](../../packages/protocol/src/__test__/stream-chat-content.test.ts)
- [Chat text parts are missing from the observed stream output](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-chat-content.test.ts#L52) · `31ba9a4`
  四个 ASCII、汉字、组合音标和补充平面字符样本沿每个码点边界切分，分别用字符串序列和文本部件数组传递。ASCII 数及分片数用独立计算核对，非 ASCII 数与未切分时比较；固定例另对纯 ASCII 数量精确断言。 [现行见证](../../packages/protocol/src/__test__/stream-chat-content.test.ts)
- [first text timing ignores Chat content sent as $name](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-chat-content.test.ts#L67) · `31ba9a4`
  对三个候选穷举可见正文出现于哪些位置。空部件和推理元数据不触发首字；任一候选出现空格、汉字或表情文本都触发。原来的纯 thinking 部件等三种固定例仍保留。 [现行见证](../../packages/protocol/src/__test__/stream-chat-content.test.ts)

## `packages/protocol/src/__test__/stream-conversion-order.test.ts`

- [Gemini to Chat assigns the tool index after text or loses tool_calls on a separate finish frame (coalesced=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L37) · `7f2c17b`
  Gemini 工具映射到 Chat 后按工具出现顺序编号，含调用的响应以 tool_calls 结束，与文本和完成帧分组无关。 生成 text/tool 混排与碎片，读取目标工具索引和最终原因；原回归穷举完成帧与正文合并/拆开。 [现行见证](../../packages/protocol/src/__test__/stream-order-properties.test.ts)
- [a Gemini tool followed by text fails to convert to ordered Messages blocks](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L66) · `7f2c17b`
  Gemini 工具之后的文本转 Messages 时，工具块在前，正文块在后。 各源/目标组合 200 组生成序列，独立重建目标有序段并检查 Messages stop_reason。 [现行见证](../../packages/protocol/src/__test__/stream-order-properties.test.ts)
- [Messages text, tool and following text lose their positions in %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L103) · `7f2c17b`
  Messages 的文本、工具、后续文本进入 Chat/Gemini 后，工具索引与文本序列符合目标格式。 Gemini 输出段逐一比对，Chat 的结构化预言机另验文本拼接、工具列表与索引；原用例额外核对实际线序。 [现行见证](../../packages/protocol/src/__test__/stream-order-properties.test.ts)
- [Gemini text after a tool is merged into an earlier Responses message item](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L147) · `f7d6170`
  Gemini 的工具分隔两个文本段时，Responses 目标要为后一个文本分配新消息项。 读回所生成的 Responses 事件，映射输出项得到段序列并与源比较；原回归另固定校验响应项位置。 [现行见证](../../packages/protocol/src/__test__/stream-order-properties.test.ts)
- [fragmented Chat reasoning and content exhaust Responses item indexes (content=%j)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L187) · `f7d6170`
  Chat 多次交错发推理与正文片段，不应随片数不断新建 Responses 输出项。 分别用空正文或每帧 x 重复 70 次，核对最终一个推理项及一个消息项的完整拼接；未测任意片数。 三个完成/回收时点互换后，等待者只收到已经连续就绪的前缀。 [现行见证](../../packages/protocol/src/__test__/stream-conversion-order.test.ts)
- [a complete Gemini tool defers unrelated following text until settlement](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L212) · `7f2c17b`
  已完整的 Gemini 工具及其后无依赖的文本，到相应源帧即可在 Responses 观察。 逐帧比较接收源前缀与目标输出，200 个生成序列/路线，未等待 finalize 才比较。 [现行见证](../../packages/protocol/src/__test__/stream-order-properties.test.ts)
- [Anthropic tool stop does not release a complete tool to Gemini](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L233) · `7f2c17b`
  Messages 工具被 block_stop 封闭后，在同一输入帧即可向 Gemini 交付完整调用；封闭前不得伪造完整结果。 生成前缀测试验证完成时可见；原正反对照明确检查 stop 前为空、stop 后恰有完整调用。 [现行见证](../../packages/protocol/src/__test__/stream-order-properties.test.ts)
- [continued Chat tool arguments allocate artificial text block indexes in Messages](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L251) · `7f2c17b`
  Chat 同一工具的续传参数不能生成虚假的 Messages 文本块；真实后续正文仍完整。 重复续传与正文片段后核对块类型/索引、128 个 x；实现只把工具的首个 delta 放入有序输出结构。 三种工具完成顺序还验证容量随已交付内容回收。 [现行见证](../../packages/protocol/src/__test__/stream-conversion-order.test.ts)
- [a pending later tool holds a complete earlier tool and its text](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L301) · `7f2c17b`
  同时挂起三项 Responses 调用及三个后续文本，六种完成排列逐步核对 Gemini 可发送的最长已完成前缀。 目标限 Gemini，有限三个调用。 [现行见证](../../packages/protocol/src/__test__/stream-evidence-families.test.ts)
- [sent tool suffixes keep charging bytes against the next conversion buffer](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion-order.test.ts#L330) · `7f2c17b`
  已释放的排队文本和工具条目不再占据后续转换的缓存额度。 150 字节预算内重复三轮，累计超过额度、各轮未超；flush 对每个已发送条目扣除入队时登记的 bytes。 比较下一工具启动前后及后项先完成三种合法顺序的交付与容量回收。 [现行见证](../../packages/protocol/src/__test__/stream-conversion-order.test.ts)

## `packages/protocol/src/__test__/stream-conversion.test.ts`

- [fragmented streamed tool function names overwrite earlier fragments across protocols](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion.test.ts#L427) · `0ae96be`
  交错发送的 Chat 工具函数名和参数碎片必须按各工具索引分别拼接并保留。 两个函数名与两组参数，第二帧反向发索引，用完整名称/参数检查多个目标；未对任意分割位置生成用例。 [现行见证](../../packages/protocol/src/__test__/stream-conversion.test.ts)
- [fragmented tool names can exceed the response conversion byte budget](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion.test.ts#L596) · `0ae96be`
  分段发送工具名时，聚合限制按所有片段的实际 UTF-8 字节数累计。 5 字节限额下每个汉字 3 字节，第一个通过，第二个触发超额。只覆盖跨界一组。 对完整 UTF-8 编码的合法名字枚举字符间的所有分割，在恰好用满预算及剩余一字节时核对完整名字。[现行见证](../../packages/protocol/src/__test__/stream-evidence-families.test.ts) [现行见证](../../packages/protocol/src/__test__/stream-conversion.test.ts)
- [text after a deferred function call announces a later Responses item first](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-conversion.test.ts#L611) · `0ae96be`
  Chat 的未定型工具转 Responses 时，正文可先于该工具公布；输出项索引按公布次序，文本事件引用实际消息 ID。 生成性质以先正文后工具的规范序列为预期；基线另核对 output_index/item_id 以及在名称后缀补齐后公布工具。 [现行见证](../../packages/protocol/src/__test__/stream-order-properties.test.ts)

## `packages/protocol/src/__test__/stream-plaintext.test.ts`

- [Chat content after stop leaves stale finish evidence for token counting](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/stream-plaintext.test.ts#L186) · `97f7ace`
  stop/length × 单段及 Unicode 多段前缀，先验证结束证据确已存在，再验证迟到正文后两项证据失效。 其他不透明或已经丢弃的正文不在本性质。 [现行见证](../../packages/protocol/src/__test__/stream-evidence-families.test.ts)

## `packages/protocol/src/__test__/tool-call-id-properties.test.ts`

- [calls that $source sends without IDs repeat their IDs across $mode $target responses](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/tool-call-id-properties.test.ts#L108) · `31ba9a4`
  Chat/Gemini 不带调用 ID 时，各次生成的 ID 满足目标语法，同一次多调用不同；两次响应的生成集合应分离。 穷举两种源、其余三种目标、流和单次，用两个批次检查基数与不相交。实现依赖 randomUUID，有限样本和随机 UUID 都不能证明全球绝对无碰撞。 [现行见证](../../packages/protocol/src/__test__/tool-call-id-properties.test.ts)

## `packages/protocol/src/__test__/tool-result-conversion.test.ts`

- [parallel Gemini calls without IDs share one tool call ID in Chat](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/tool-result-conversion.test.ts#L57) · `31ba9a4`
  同名、无 ID 的并行 Gemini 调用转 Chat 后分配区分开的 ID，结果各自回答预期调用。 生成多轮次、多个工具及结果重排；另有显式/生成标识碰撞的有限次序矩阵。基线直接比较同名调用的两个结果。 [现行见证](../../packages/protocol/src/__test__/request-tool-turn-properties.test.ts)
- [a Gemini object result becomes invalid Messages tool content](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/tool-result-conversion.test.ts#L73) · `31ba9a4`
  1/2/4 个同名调用、正反结果顺序、浅层与嵌套结构，用实际 JSON 文本读回验证 ID 和值。 不含需要独立精确保真的超大数词法。 [现行见证](../../packages/protocol/src/__test__/gemini-request-families.test.ts)
- [a Gemini result without a matching call reaches %s without a call ID](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/tool-result-conversion.test.ts#L87) · `31ba9a4`
  没有可匹配调用的 Gemini 工具结果，编码到要求调用 ID 的 Chat/Messages/Responses 时须返回 422 conversion_loss。 穷举三个目标，同文件含匹配时能成功编码的对照。 [现行见证](../../packages/protocol/src/__test__/tool-result-conversion.test.ts)
- [Chat text parts in a tool result reach Responses as serialized JSON](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/tool-result-conversion.test.ts#L96) · `31ba9a4`
  Chat 工具结果的文本部件数组转 Responses 时产生用换行连接的正文。 生成的 split 轮次跨目标比较内容与配对，期望基于生成时文本；原回归用 first/second 明确检验分隔符。 [现行见证](../../packages/protocol/src/__test__/request-tool-turn-properties.test.ts)

## `packages/protocol/src/__test__/usage-dialects.test.ts`

- [OpenAI usage charges for undeclared foreign cache, reasoning, and server-tool fields](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/usage-dialects.test.ts#L4) · `d232e84`
  OpenAI 计量不使用未配置的其他方言缓存、思考或托管工具字段，原有输入和输出不变。 文件中有固定混杂例，并跨三方言挑选四种外来值（零、正数、大整数文本、无效文本）与明确的账目期望比较。 [现行见证](../../packages/protocol/src/__test__/usage-dialects.test.ts)
- [Gemini adds a foreign reasoning count to billed output](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/usage-dialects.test.ts#L17) · `d232e84`
  Gemini 只把本方言的 thoughtsTokenCount 加到候选输出；外来的 reasoning_tokens 不改变账目。 原例同时设置本地/外来计数且数值不同；另验证在只有外来字段时，四种可区分值均不变更结果。 [现行见证](../../packages/protocol/src/__test__/usage-dialects.test.ts)
- [an earlier OpenAI usage-details object conceals contradictory cache evidence](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/usage-dialects.test.ts#L33) · `d232e84`
  同一 OpenAI 计量桶的两个已声明别名必须精确相等，否则 502 usage_alias_conflict。 枚举键的有序对，选 1、2⁵³ 与 10³⁰，在相等和相差一的情况下检查接受/拒绝。 [现行见证](../../packages/protocol/src/__test__/usage-snapshot-properties.test.ts)
- [a declared nested cache-hit counter leaves all prompt tokens in the uncached bucket](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/protocol/src/__test__/usage-dialects.test.ts#L44) · `d232e84`
  深度 1/2/4，命中量零/全/部分/大整数，与错误声明路径对照，按独立 BigInt 相减核对账。 生成路径是普通对象自身字段。 [现行见证](../../packages/protocol/src/__test__/stream-evidence-families.test.ts)

## `packages/runtime/src/__test__/circuit-event-properties.test.ts`

- [a later short 429 reopens a channel before an earlier longer cooldown ends in some arrival order](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/circuit-event-properties.test.ts#L117) · `31ba9a4`
  429 冷却截止不得被较短回报缩短。枚举到达顺序与独立期限，断言在较长截止前仍不可用。 [现行见证](../../packages/runtime/src/__test__/circuit-event-properties.test.ts)

## `packages/runtime/src/__test__/network.test.ts`

- [fast handshakes can start a new dial burst before the rate budget refills](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/network.test.ts#L7) · `cac90e4`
  同一目标的新连接启动共享速率。两档每秒启动数和不同请求形态的并行序列须遵守间隔，实际回读所有响应。 [现行见证](../../packages/runtime/src/__test__/network.test.ts)
- [streamed request bodies can bypass the upstream dial rate limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/network.test.ts#L36) · `cac90e4`
  流式 POST 与普通请求共享拨号限额；正文逐笔区分，混合两种顺序与纯流式序列均检查真实回环服务收到的内容。 [现行见证](../../packages/runtime/src/__test__/network.test.ts)
- [buffered and streamed upstream requests to the same host split dial concurrency and rate caps](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/network.test.ts#L72) · `077fdd0`
  同一目标上的流式和缓冲 POST 共享并发及速率预算。在单并发、两档速率的混合序列上检查全部返回值与抵达间隔。 [现行见证](../../packages/runtime/src/__test__/network.test.ts)
- [an ordinary exchange can block a prepared dispatch while holding its pool slot](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/network.test.ts#L108) · `cac90e4`
  保留最后一个连接槽的请求能够提交，等待中的普通 GET 或 POST 随后也能完成。检查两个结果，覆盖这两种普通入口。 [现行见证](../../packages/runtime/src/__test__/network.test.ts)
- [a queued preflight times out despite a reusable upstream socket returning](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/network.test.ts#L131) · `cac90e4`
  有连接返回池时，正在排队的预派发可以复用。对两种不可能在等待截止内重新拨号的速率，受控释放首个请求，两次都实际抵达上游。 [现行见证](../../packages/runtime/src/__test__/network.test.ts)
- [slow DNS lookup honours onCancelRegister and dispatchDeadline without AbortSignal](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/network.test.ts#L582) · `f0f096c`
  解析仍在等待期间，外部取消与派发截止都须报告未派发。两个独立完成条件在返回地址前检查，测试不代表所有 DNS 调度。 [现行见证](../../packages/runtime/src/__test__/network.test.ts)
- [validateAuthCredentials rejects CRLF and Unicode-to-Latin1 bearer and header secrets](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/network.test.ts#L617) · `f0f096c`
  可用的头值在正常 bearer 与自定义 header 路径通过，非法值在被交给传输前同样受验证；校验范围由 HTTP header 值契约限定。 [现行见证](../../packages/runtime/src/__test__/network.test.ts)

## `packages/runtime/src/__test__/router.test.ts`

- [late failures from one burst keep extending an open circuit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/router.test.ts#L28) · `cac90e4`
  每个打开世代只发出一次 OPEN。对阈值 1、2、3、7 和超过阈值的多次失败，记录的打开时间只有初始 15 秒。 [现行见证](../../packages/runtime/src/__test__/router.test.ts)
- [an expired newer remote OPEN leaves the channel blocked by an older deadline](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/router.test.ts#L38) · `f7d6170`
  已过期的新 OPEN 不能复活较老期限。控制时钟、重复旧消息并检查只有一个半开探测；乱序另有最多三个熔断世代的枚举。 [现行见证](../../packages/runtime/src/__test__/router.test.ts)
- [a reordered remote CLOSE allows a stale attempt to reopen the channel](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/router.test.ts#L74) · `f7d6170`
  CLOSE 先于或晚于相同 OPEN，均应拒绝较早尝试重新打开电路。新尝试的失败仍可打开，提供有效对照。 [现行见证](../../packages/runtime/src/__test__/router.test.ts)
- [expired probe results can release a successor and close the newer circuit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/router.test.ts#L244) · `cac90e4`
  旧探测的持有者不能释放或关闭已接替它的新探测。推进超过 1、37、10000 毫秒的租期并交回旧句柄，核对新探测仍持有。 [现行见证](../../packages/runtime/src/__test__/router.test.ts)
- [local connection failures can make the same route unavailable on another node](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/router.test.ts#L284) · `cac90e4`
  本地拨号失败只冷却当前节点。在 3、4、8 次失败的突发中检查本地不可用、对端可用和超时后重新可用。 [现行见证](../../packages/runtime/src/__test__/router.test.ts)
- [reordered circuit events make peers disagree or reopen a completed probe](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/router.test.ts#L298) · `cac90e4`
  同一组熔断消息不同到达顺序应收敛。最多三个世代的 9422 种排列与发出顺序比较，另用最新世代的独立规则校验基准顺序。 [现行见证](../../packages/runtime/src/__test__/circuit-event-properties.test.ts)
- [a completed newer circuit delivered before an older open leaves the channel unavailable](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/router.test.ts#L322) · `f7d6170`
  较新世代已关闭后收到旧 OPEN，最终仍可用。历史具体反例和最多三个世代的全部到达排列覆盖有限事件域。 [现行见证](../../packages/runtime/src/__test__/circuit-event-properties.test.ts)

## `packages/runtime/src/__test__/tls-network.test.ts`

- [native TLS handshake rejects CA-trusted mismatched DNS SAN and IP-literal against DNS-only cert](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/tls-network.test.ts#L82) · `077fdd0`
  受信 CA 仍要求证书名称匹配 DNS/IP 身份。用真实 TLS 握手检查受信证书下的正常与失配类型，论证限于受测证书和传输。 [现行见证](../../packages/runtime/src/__test__/tls-network.test.ts)
- [a stalled TLS address prevents dispatch to a healthy DNS answer](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/tls-network.test.ts#L210) · `077fdd0`
  多个候选地址中有一个 TLS 握手停滞，只要另一个可用，请求正文恰到达一次。测试互换 DNS 顺序并检查实际主机与正文。 [现行见证](../../packages/runtime/src/__test__/tls-network.test.ts)
- [transient single-address TLS handshake reset fails without a safe pre-dispatch retry](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/packages/runtime/src/__test__/tls-network.test.ts#L312) · `12c32a8`
  握手完成之前的一次连接重置可安全重试，而已送出的请求不能被再次发送。实际 TLS 夹具从请求开始的两侧观察正文次数。 [现行见证](../../packages/runtime/src/__test__/tls-network.test.ts)

## `scripts/__test__/bench-http.test.ts`

- [benchmark $name](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/scripts/__test__/bench-http.test.ts#L17) · `f7d6170`
  基准接收器只有看到合法的内容和完成证据才接纳流结果。改变分块、完成形态及 choice 索引，跨选择拼接是已复现反例。 [现行见证](../../scripts/__test__/bench-http.test.ts)
- [benchmark $name](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/scripts/__test__/bench-http.test.ts#L62) · `f7d6170`
  一元基准拒绝额外候选，流式基准也核验推理增量的脱敏结果。另在零索引、缺省索引和非零索引中验证只计入本次请求的候选。 [现行见证](../../scripts/__test__/bench-http.test.ts)

## `tests/integration/adaptive-routing.test.ts`

- [the Gateway route API stores a malformed request policy](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adaptive-routing.test.ts#L41) · `8acc06a`
  三组合法与无效路由策略穿过 Console POST、PATCH 及 Gateway PUT；逐次检查错误和两端最终策略。 Gateway 路由接口用一份有效策略对照两种拒绝，断言数据库保留前值。不同嵌套键组合及 Console 与 Gateway 的同输入等价性未在此例穷举。 [现行见证](../../tests/integration/adaptive-routing.test.ts)
- [a historical flat price blocks unrelated pricing simulation after upgrade](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adaptive-routing.test.ts#L77) · `0ae96be`
  独立冻结历史摘要。价卡键序改变仍可重放，侧别、请求费率或历史上限任一改变均返回冲突，重放原值随后仍成功。 历史价格行只有一种缺省 ceilings 编码，未推及其它历史 schema 与客户/供应商价卡组合。 [现行见证](../../tests/integration/adaptive-routing.test.ts)
- [route execution policy ignores configured HTTP non-execution evidence (proof=%p)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adaptive-routing.test.ts#L461) · `8acc06a`
  相同主渠道 HTTP 失败仅在路由提供未执行证据时可请求备用。两种情况下核对实际调用次数、供应商预扣序列及账单。 [现行见证](../../tests/integration/adaptive-routing.test.ts)
- [an upstream that waits forever to finish is excluded from failures after the stream deadline](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adaptive-routing.test.ts#L650) · `77271b4`
  输出部分文本后悬挂至截止，客户端没有 DONE，路由指标记已派发失败，估算账务仍 SETTLED。单一失效阶段。 截止时点只取已收到部分文本之后。首字前截止、已有最终用量、异常终帧三种阶段不能由该用例推断。 [现行见证](../../tests/integration/adaptive-routing.test.ts)

## `tests/integration/adversarial-billing.test.ts`

- [a pre-dispatch wallet %s timeout returns HTTP 500 instead of retryable overload](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-billing.test.ts#L31) · `0990f82`
  钱包锁超时、语句超时均返回 503 ledger_busy，该 ID 无预扣，解锁重试后只有一笔收费。 [现行见证](../../tests/integration/adversarial-billing.test.ts)
- [an open fail-closed output Webhook still dispatches paid upstream requests](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-billing.test.ts#L89) · `992fa51`
  输出 Webhook 首次失败形成供应商成本；熔断和半开探测期间额外请求不派发。检查上游次数、累计双边金额及探测后的恢复。仅一个恢复时序。 开路后等待恢复期、单半开探测和一笔并发干扰有见证。半开探测同时取消以及另一节点相同时间探测未纳入。 [现行见证](../../tests/integration/adversarial-billing.test.ts)
- [a saturated fail-closed output WASM queue still dispatches paid upstream requests](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-billing.test.ts#L221) · `0990f82`
  WASM 队列饱和时流式与非流式均 503，真实上游零调用、数据库零预扣。恢复及幂等重放只产生一笔双边账单。 [现行见证](../../tests/integration/adversarial-billing.test.ts)

## `tests/integration/adversarial-cancellation-cases.ts`

- [a freshly issued Key is rejected as expired when Gateway runs outside UTC](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-cancellation-cases.ts#L16) · `077fdd0`
  新发及已过期两个 UTC 时间戳原样返回，前者可列模型，后者 401 key_expired。缺少多时区及夏令切换时点的交叉对照。 [现行见证](../../tests/integration/adversarial-cancellation-cases.ts)
- [fixed input ceilings reject short text on a Key that can pay for the request](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-cancellation-cases.ts#L65) · `077fdd0`
  对三种 Unicode 短文本，分别在预扣金额减一和恰好足额时发起请求，核对准入边界、实际收费与释放的差额。 [现行见证](../../tests/integration/adversarial-cancellation-cases.ts)
- [client cancels SSE mid-stream after consuming output -> settles via plaintext estimate with exact conservation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-cancellation-cases.ts#L144) · `12c32a8`
  收到 Hello 后取消，客户实扣等于账单且介于零和预扣之间，输入输出均有计数，余额、保留额和开放请求核销。只覆盖这一处取消点。 Chat 实际读到 Hello 后断开时有真实钱包核对。其他 harness 可验证 reader/request 取消及已冻结用量，但不能等同于每个已输出字节数都有 PG 对账。 [现行见证](../../tests/integration/adversarial-cancellation-cases.ts)
- [strict-mode SSE cancel enters UNKNOWN and manual HTTP resolve SETTLE settles once with replay idempotency](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-cancellation-cases.ts#L230) · `12c32a8`
  严格模式取消先 UNKNOWN，同一手工结算再次执行回放，客户仅付 10，保留款及未决数归零。 人工处置覆盖两种 UNKNOWN 来源、两种金额、两种决定及审计写失败后重放。[补充验证](../../tests/integration/ledger-resolution-retry-properties.test.ts) [现行见证](../../tests/integration/adversarial-cancellation-cases.ts)
- [RELEASE on a cancelled request refunds exactly the hold and never more](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-cancellation-cases.ts#L311) · `077fdd0`
  取消后两次以相同决定释放，第一次与重放后钱包均逐字段等于请求前。单笔固定预扣。 人工处置覆盖两种 UNKNOWN 来源、两种金额、两种决定及审计写失败后重放。[补充验证](../../tests/integration/ledger-resolution-retry-properties.test.ts) [现行见证](../../tests/integration/adversarial-cancellation-cases.ts)
- [a cancel storm of 100 concurrent SSE requests leaves funds exactly conserved with no negative balances and no duplicates](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-cancellation-cases.ts#L381) · `077fdd0`
  100 路真实请求分别在读取第 1、2、3 个正文事件后取消。逐 ID 复核客户与供应商收费等于账单记录的输入用量、客户未超预扣、零债务、每笔恰有一个结算事件。钱包支出等于所有账单之和。 [现行见证](../../tests/integration/adversarial-cancellation-cases.ts)

## `tests/integration/adversarial-recovery-cases.ts`

- [replaying the same Idempotency-Key returns one charge, not two](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-recovery-cases.ts#L17) · `077fdd0`
  第一笔请求已到达上游且尚未获准返回时，分别发起 1、2、4 个同身份请求。每个收到进行中冲突，确认成功后重放收到终态冲突。实际派发次数、独立账单数量均为一，预留资金恢复且守恒。 [现行见证](../../tests/integration/adversarial-recovery-cases.ts)
- [%s returns the wrong idempotency decision](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-recovery-cases.ts#L100) · `077fdd0`
  相同原文换路由仍重放；两份原文脱敏后相同仍冲突，旧两种指纹拒绝。检查唯一派发、唯一账单，以及重放关联原请求。 [现行见证](../../tests/integration/adversarial-recovery-cases.ts)
- [invalid auth, unknown model, oversized body and malformed JSON never create a hold](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-recovery-cases.ts#L242) · `077fdd0`
  八种无效请求产生客户端错误，整个账户钱包等于原值且预扣表为空。部分分支接受多种状态码。 无预扣/钱包无变化的保障比精确 HTTP 状态强。malformed 与 empty model 分支容许多个状态码，无法区分这些状态码之间的回归。 [现行见证](../../tests/integration/adversarial-recovery-cases.ts)
- [client disconnects before the upstream answers -> hold becomes UNKNOWN within 2.5s, nothing charged, ops RELEASE restores the wallet exactly](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-recovery-cases.ts#L337) · `077fdd0`
  已预扣 100 但上游尚无回包，断开后 2.5 秒内 UNKNOWN，客户无收费，处置 RELEASE 后钱包恢复。单时序，有独立超时界限。 人工处置覆盖两种 UNKNOWN 来源、两种金额、两种决定及审计写失败后重放。[补充验证](../../tests/integration/ledger-resolution-retry-properties.test.ts) [现行见证](../../tests/integration/adversarial-recovery-cases.ts)
- [wallet with insufficient funds is rejected before any upstream call and leaves no hold](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-recovery-cases.ts#L426) · `077fdd0`
  贫资账户请求被拒，上游调用数不变、数据库无预扣。接受 402 或 403，未在此例锁定余额不足专属错误。 HTTP 402/403 两者都允许。只证明在该贫资账户上游零调用、零预扣，无法以此断言区分配额配置错误与资金不足。 [现行见证](../../tests/integration/adversarial-recovery-cases.ts)
- [internal admin API rejects a forged or missing token and never exposes resolve](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-recovery-cases.ts#L483) · `077fdd0`
  缺省或无效管理凭据调用 resolve 或审计端点受拒。部分分支允许 404，此例没有同一目标的合法凭据对照或状态回读。 [现行见证](../../tests/integration/adversarial-recovery-cases.ts)
- [an upstream business error prematurely releases an evidence-required hold](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/adversarial-recovery-cases.ts#L518) · `077fdd0`
  同一上游 429 在有无未执行证明时分别 RELEASED 和 UNKNOWN；错身份回执不释放，正确回执处理后保留额归零。 [现行见证](../../tests/integration/adversarial-recovery-cases.ts)

重新启动后的属性测试在 1 和 2 次真实供应商切换后从同一数据库重放，核对原请求返回、冲突拒绝、派发不增加及唯一双边账单。同一公开幂等请求走无租约的预扣，租约切换另用隔离账本验证。 [重启回放](../../tests/integration/gateway-billing-restart-replay-properties.test.ts) · [租约切换](../../tests/integration/ledger-lease-transition-replay.test.ts)

## `tests/integration/anthropic-stream-cases.ts`

- [an aggregate tariff finalizes an undercharged stream with only one cache write TTL detail](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/anthropic-stream-cases.ts#L336) · `24e8809`
  无总额且仅 5m TTL 明细时，聚合价返回 invalid_upstream_usage、无 DONE、无账单、UNKNOWN；双 TTL 明细的相邻对照成功。 [现行见证](../../tests/integration/anthropic-stream-cases.ts)
- [a cache total without customer TTL details finalizes an undercharged Anthropic stream](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/anthropic-stream-cases.ts#L364) · `24e8809`
  只有写缓存总额时客户采用 TTL 价即缺证据，返回 invalid_upstream_usage，无终帧、无账单并进入 UNKNOWN。配置别名的版本用两组总量及四种快照布局验证此前 TTL 不可沿用，客户或供应商单独采用 TTL 价均保留待核账；双方采用聚合价则按新合计结算。 同一请求在原生字段和别名之间切换时，30 笔真实调用核对新合计、分帧明细、同帧冲突和双边金额。另验证显式零、零未缓存输入和后续纠正无法掩盖同帧矛盾。 [混合缓存](../../tests/integration/stream-mixed-cache-properties.test.ts) · [计量边界](../../apps/gateway/src/__test__/mixed-usage-settlement-properties.test.ts) [现行见证](../../tests/integration/anthropic-stream-cases.ts)
- [one missing supplier TTL detail finalizes an underpriced Anthropic stream](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/anthropic-stream-cases.ts#L370) · `24e8809`
  客户聚合价可计算但供应商 TTL 价缺 1h 项，同样不出成功终帧及账单。两侧都有合法用量才允许结算。 [现行见证](../../tests/integration/anthropic-stream-cases.ts)
- [an aggregate tariff settles a stream whose only cache TTL detail exceeds the total](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/anthropic-stream-cases.ts#L380) · `24e8809`
  单项 5m 值 4 超过总数 2 时返回 usage_alias_conflict，无收费；同测试表 4 小于总数 6 的对照可结算。 [现行见证](../../tests/integration/anthropic-stream-cases.ts)
- [an Anthropic JSON response with missing priced cache TTL usage returns success](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/anthropic-stream-cases.ts#L504) · `24e8809`
  对客户独立采用 TTL、供应商独立采用 TTL、双侧采用 TTL 枚举四种分项子集和三组拆分。缺证据时无账单并进入 UNKNOWN。合法时逐笔对照双边费用、实际成功指标与账单唯一性。 [现行见证](../../tests/integration/anthropic-stream-cases.ts)

## `tests/integration/builtin-provider-upgrade.test.ts`

- [upgrading channels with no binding event leaves the Console projection without a baseline](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/builtin-provider-upgrade.test.ts#L261) · `97f7ace`
  从旧库无事件状态升级两次，只生成一条含当前绑定和版本的快照事件。这里只读 Gateway Outbox，未通过 Console 消费验证该历史事件。 升级前无绑定事件、升级两次只有一条基准 Outbox 事件；现行另有 Console 消费乱序测试，两者之间没有把同一迁移库的原始事件直接推给 Console 的联合测试。 [现行见证](../../tests/integration/builtin-provider-upgrade.test.ts)
- [an existing custom version label prevents builtin Provider upgrade](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/builtin-provider-upgrade.test.ts#L485) · `c39fd7f`
  历史自定义 openai 版本占用目标标签时，迁移后保留原自定义配置及独立内置版本。固定冲突标签。 历史旧 label 冲突测试保留现有自定义插件及备用内置版本；相邻 canonical UUID 冲突有单独拒绝路径，未遍历多个连续备用 label 均已占用。 [现行见证](../../tests/integration/builtin-provider-upgrade.test.ts)

## `tests/integration/channel-failover-cases.ts`

- [unary client abort during retryable primary failure does not fail over to backup channel](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/channel-failover-cases.ts#L572) · `12c32a8`
  单次主渠道已收到请求时取消，响应 499，备用零调用；先观察主渠道到达再取消，延迟 20ms 后允许主渠道返回 503。缺少先失败/后取消对照。 已用 primaryArrived 确保上游收到首请求，客户端先 abort 后延迟 20ms 放主渠道返回，备用未调用。相反顺序不属此例，对近同时成功探测/取消没有全调度保证。 [现行见证](../../tests/integration/channel-failover-cases.ts)
- [unary failover from short-timeout primary to long-timeout backup extends hold expires_at](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/channel-failover-cases.ts#L611) · `12c32a8`
  短超时主路由转长超时备路由时，按备端截止延长存储的预扣有效期。另覆盖多路切换和歧义前序尝试，并逐笔核对预扣生存期和最终单一账单。 [原回归](../../tests/integration/channel-failover-cases.ts) · [多路切换](../../tests/integration/routing-failover-retention-properties.test.ts)

## `tests/integration/cluster-and-media.test.ts`

- [corrupted non-numeric Redis ingress counter admits traffic and overwrites key instead of failing closed](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/cluster-and-media.test.ts#L87) · `077fdd0`
  Redis 单请求与混合批次中坏计数器均 503，该键原值不变，同批正常请求可继续进入认证。 [现行见证](../../tests/integration/cluster-and-media.test.ts)
- [idle ingress Redis connection closed by server causes fail-closed 503 burst on healthy Redis](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/cluster-and-media.test.ts#L135) · `077fdd0`
  实际关闭空闲 Redis 入口连接后，四个后续请求均通过配额并进入认证。只测固定恢复间隔，未覆盖第一笔与断连通知的竞争。 手动断开空闲 Redis 连接后等 40ms 再发四笔，首个新请求与重连通知先后交换的路径未被强制建立。 [现行见证](../../tests/integration/cluster-and-media.test.ts)
- [bursts of readiness and metrics checks each open a PostgreSQL probe](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/cluster-and-media.test.ts#L314) · `cac90e4`
  并发 ready 与 metrics 共用一次数据库探测；缓存到期的失败只再探一次，drain 时不探。固定缓存周期及探测数量。 固定缓存期与一个探测批次。可证明样例共享一次探测并缓存失败，不能推为所有哨兵轮询间距或过期边界都不重复探测。 [现行见证](../../tests/integration/cluster-and-media.test.ts)
- [missing and completed video queries and cancellations bypass the shared billingAccount rate limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/cluster-and-media.test.ts#L360) · `99ff7f2`
  两个网关共享同账户 RPM，查不存在、跨归属和已完成任务均消费额度；拒绝取消后任务仍 QUEUED，另一账户可成功取消。 [现行见证](../../tests/integration/cluster-and-media.test.ts)

## `tests/integration/console-auth-admission-cases.ts`

- [uppercase UUID spelling rejects valid Key updates and allows self-rotation](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-auth-admission-cases.ts#L103) · `077fdd0`
  同一 UUID 的大小写可更新 Key，混合拼写的自轮换返回 409，换为不同 Key 成功且保留根资源归属。固定拼写。 全大写与原标准 UUID 有对照，混合字母大小写未沿全部 Key 操作枚举。测试中 Key ID 与作用域根 ID 有库内回读。 [现行见证](../../tests/integration/console-auth-admission-cases.ts)

## `tests/integration/console-catalog-recovery-cases.ts`

- [Console accepts malformed route policies as valid catalog edits](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-catalog-recovery-cases.ts#L19) · `8acc06a`
  非法策略创建或修改均 400，有效策略可创建且拒绝修改后从 Console DB 读出原策略。未联动枚举 Gateway 与 Console 两入口。 Console 与 Gateway 均有非法策略回归，但没有同一份策略库在两入口做逐例相同结果及最终持久值对照。 [现行见证](../../tests/integration/console-catalog-recovery-cases.ts)

## `tests/integration/console-channel-binding-cases.ts`

- [%s leaves committed channel bindings stale in Console](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-channel-binding-cases.ts#L35) · `97f7ace`
  发布后丢响应、无法读回、本地投影失败及回滚丢响应下，两个渠道的最终 Console 绑定与 Gateway 实存状态一致；需要恢复时实际消费 Outbox。 [现行见证](../../tests/integration/console-channel-binding-cases.ts)
- [malformed Gateway channel write (%s) does not return a controlled sync error](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-channel-binding-cases.ts#L146) · `97f7ace`
  成功响应体为空、null、缺版本时，Console 返回 502 gateway_invalid_response，渠道同步未确认；固定三种响应形状。 已检查缺配置版本、null、空回复三种 Gateway 失配。回复有版本但其他必填数据不完整、不满足类型或负版本不在该矩阵。 [现行见证](../../tests/integration/console-channel-binding-cases.ts)
- [replaying a superseded plugin release writes an outdated channel binding back to Console](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-channel-binding-cases.ts#L308) · `97f7ace`
  旧发布响应含原 changes，重放、过期 PATCH、Outbox 消费不覆盖渠道当前绑定，普通编辑仍保留绑定。另见现行 263 行六种版本排列加重复投递。 [现行见证](../../tests/integration/console-channel-binding-cases.ts)

## `tests/integration/console-enterprise-properties.test.ts`

- [an empty Gateway success falsely confirms an unapplied %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L19) · `d6c901f`
  grant/revoke 的空成功回执只标待确认。状态查询当时 404，同 ID 重试后成功，操作可查询。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [ordinary registration makes an unexpired %s invitation unclaimable](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L54) · `d6c901f`
  覆盖账户激活及企业所有者邀请。相同邮箱的普通注册得到 activation_required，原邀请可领取。企业成员立即可同步或暂时不可同步，均在真实后台恢复后读到原申请 OPEN。后者另验证领取成功与 OPENING 可以同时成立。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [reclaiming an abandoned mail job ignores the attempt limit (attempts=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L104) · `d6c901f`
  过期邮件 claim 在尝试数 7/8/9 的边界按剩余额度投递，到上限后清理密文及 claim，数据库保留尝试数。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [Console clock skew can change whether a member invitation is %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L134) · `d6c901f`
  对活动和已过期两种邀请施加应用时钟偏移，实际接受结果分别 200、410，以数据库到期为准。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [an invitation ID can cross purposes if issued first as %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L159) · `d6c901f`
  账户邀请和企业邀请两种发起顺序复用相同 ID 均冲突，重放原用途仍成功。覆盖两个用途的排列。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [a suspension retry confirms Gateway fencing before acknowledgment (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L204) · `d6c901f`
  组织暂停在 Gateway 写前或写后丢回执时只返回待确认；重试拿到回执才完成，暂停后用原 Key 调用推理返回 401。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [a previously applied grant cannot be replayed after target %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L243) · `d6c901f`
  成员删除或组织暂停后重放已提交 grant，仍可取原操作；不同内容同 ID 冲突，新操作被拒，查到的原分配仅一项。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [a lost grant reply (%s) cannot be reconciled with its operation ID](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L303) · `d6c901f`
  写前、写后或上游 503 模糊结果以同一 operation_id 重试，查询区分有无提交，最终列表仅一个 grant。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [a delayed member %s can target a new membership after the same user rejoins](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L363) · `d6c901f`
  移除并重加的用户拥有新成员 ID，发往旧成员的改角色/删除请求不影响新成员角色及其分配余额。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [a valid %s-case member UUID changes the result of allocation filtering or role updates](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L407) · `d6c901f`
  同一成员 UUID 大/小写筛选得到同一 grant，更新角色回应规范成员 ID 和角色。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [enterprise invitation retry loses its original membership (%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L432) · `d6c901f`
  首次邀请在幂等重放及丢回包恢复后绑定原成员 ID；移除并重加后再重放仍指旧 ID，实际成员列表只有新 ID。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [delayed %s still changes enterprise membership after the organisation is suspended](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L489) · `d6c901f`
  在数据库锁等待已建立后暂停组织，再放行修改/删除。请求返回 403，成员角色和待删除标识保持原值。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)
- [one revocation ID can target two grants without a stable conflict response (parallel=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-enterprise-properties.test.ts#L574) · `d6c901f`
  同一撤销 ID 以顺序和并发方式指向 2、3、4 笔不同金额分配。只能成功一次，其他目标均返回 409。胜者可原样重放，成员余额等于所有失败目标金额的和。 [现行见证](../../tests/integration/console-enterprise-properties.test.ts)

## `tests/integration/console-model-onboarding-media.test.ts`

- [direct Gateway route creation enables a video provider without a task query](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-model-onboarding-media.test.ts#L83) · `c39fd7f`
  直接创建视频路由分别验证缺 task query、冲突的 task query 和合法映射。前两者 400，合法者 200。 [现行见证](../../tests/integration/console-model-onboarding-media.test.ts)

## `tests/integration/console-model-onboarding.test.ts`

- [Console clock skew prevents recovery of a durable draft due at the database](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-model-onboarding.test.ts#L462) · `97f7ace`
  Gateway 故障留下 PENDING 草稿，应用时钟偏移后对数据库已到期草稿运行 reconcile，最终 commit ID 与配置 epoch 回读相符。单个偏移与草稿。 后台数据库到期草稿在一个应用时钟偏移后可提交，未验证多个不同草稿同时 due 或跨进程出队顺序。 [现行见证](../../tests/integration/console-model-onboarding.test.ts)

## `tests/integration/console-video-task-cases.ts`

- [a failed video task refund write leaves a committed refund without a receipt](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-video-task-cases.ts#L44) · `8acc06a`
  视频失败后退款写被触发器拒绝时返回 503，任务、钱包及退款事件均未变；解除后重复轮询仅一个 refund_id，钱包全额恢复。另见现行 44 行失败/取消两种先后。 [现行见证](../../tests/integration/console-video-task-cases.ts)
- [a manual refund using the automatic reference leaves the task unresolved or mislabels the receipt (%s, %s, same reason=%p)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-video-task-cases.ts#L101) · `8acc06a`
  手工退款占用自动引用的几种金额与原因组合，经失败轮询按实际手工收据归属处理，已退款金额与原手工操作一致。 手工占用自动退款引用的几种金额与相同/不同 reason 均有测试，未遍历重复使用引用与多个手工退款混合分摊时的所有先后。 [现行见证](../../tests/integration/console-video-task-cases.ts)
- [the task sweeper expires a video refreshed by a concurrent provider poll](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-video-task-cases.ts#L140) · `8acc06a`
  两种初态 × 两种轮询结果 × 三种提交次序；实际锁阻塞后，已提交的轮询更新阻止误过期，回滚和扫描先提交时任务只超时一次。[补充验证](../../tests/integration/async-task-expiry-properties.test.ts) [现行见证](../../tests/integration/console-video-task-cases.ts)
- [%s video replies lose large task IDs or fail registration](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-video-task-cases.ts#L212) · `8acc06a`
  普通与 vendor JSON 回复中的大数字 ID 9007199254740993 保留原词形；随后用网关 ID 轮询读回完整上游 ID。 精确视频 ID 9007199254740993 在两种响应媒体类型上有真实注册及查询；其他整数词形和字符串 ID 无法由单数值样本推导。 [现行见证](../../tests/integration/console-video-task-cases.ts)
- [a video response without a task ID settles or reports a usage error (metered=%p, conflicting usage=%p)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-video-task-cases.ts#L267) · `8acc06a`
  缺 task ID 时无论固定价、按量和别名冲突均先报 invalid_upstream_task；回读 UNKNOWN、零账单零任务、一个 admission。 [现行见证](../../tests/integration/console-video-task-cases.ts)
- [failed video task registration leaves a committed charge without a task](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-video-task-cases.ts#L322) · `0ae96be`
  依次阻断任务、收费或结算事件三处写入，每次核对 503、UNKNOWN、保留准入，以及按请求 ID 查询时三种产物均为空。成功对照关联同一任务与账单，客户 5000、供应商 1000 原子，结算事件可查。 [现行见证](../../tests/integration/console-video-task-cases.ts)
- [a video poll blames the client or the gateway for $name from the provider](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-video-task-cases.ts#L514) · `31ba9a4`
  不同不合法上游轮询回复都给 502 upstream_poll_failed，原任务状态保留，下一次正常轮询转 PROCESSING。 [现行见证](../../tests/integration/console-video-task-cases.ts)
- [a stale Gateway can read or cancel video tasks after a Key policy is tightened](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/console-video-task-cases.ts#L597) · `077fdd0`
  replica 停止刷新后紧缩模型、操作和 CIDR，旧快照下 GET/取消依然返回对应 403，取消目标仍 QUEUED；仅实际列出的三对组合。 旧快照下覆盖模型/GET、操作/GET、CIDR/POST 的三个组合。并未把每一种收紧策略分配给 GET 和取消两个动作各测一次。 [现行见证](../../tests/integration/console-video-task-cases.ts)

## `tests/integration/gateway-cancellation-billing.test.ts`

- [a streamed cancel before upstream headers keeps the customer wallet reserved](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/gateway-cancellation-billing.test.ts#L199) · `97f7ace`
  已派发无头时取消，四次相同幂等键重试均指原 ID，客户 RELEASED，供应商 UNKNOWN；回执只结一次供应商款，上游总计一次。 [现行见证](../../tests/integration/gateway-cancellation-billing.test.ts)

## `tests/integration/gateway-tokenizer-plugin.test.ts`

- [an unbound tokenizer is compiled before any route references it](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/gateway-tokenizer-plugin.test.ts#L11) · `97f7ace`
  用会记录 compile 的测试执行器验证上传、发布尚不编译，实际绑入路由后才编译；只测首次绑定，没有解绑重绑或引用计数的覆盖。 编译记录来自受控执行器，结论限于首次发布未绑定及首次绑定；无法由此证明解绑重绑、并发发布及多路由共享引用的编译次数。 [现行见证](../../tests/integration/gateway-tokenizer-plugin.test.ts)

## `tests/integration/ledger-concurrency.test.ts`

- [a leased precharge succeeds after the supplier is disabled while waiting on a wallet lock](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-concurrency.test.ts#L142) · `077fdd0`
  钱包行锁阻塞租约预扣后，分别提交停用、停用后恢复、恢复后再停用。解锁后按供应商最后一次提交的状态接受或拒绝。核对持久化预扣行、返回错误码和双边守恒。 [现行性质](../../tests/integration/ledger-supplier-admission-properties.test.ts)
- [a hold waiting for the sole funded cell blocks a settlement on another cell](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-concurrency.test.ts#L482) · `077fdd0`
  交换两个资金单元的角色，在 PostgreSQL 确认新预扣阻塞后，让另一钱包实际结算。在解锁前回读客户收费 100、独立单元供应商支出 50。解锁后仅目标单元接受预扣，释放后双方资金守恒。 [现行性质](../../tests/integration/ledger-supplier-admission-properties.test.ts)
- [commit_leased_batch succeeds under least-privilege stg_data outbox column grants](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-concurrency.test.ts#L561) · `077fdd0`
  以受限 DB 角色执行两批各 20 笔实际预扣和结算，检查 Outbox 数量、租约路径、切供应商期限，直接写序列和分片均因 42501 拒绝。 [现行见证](../../tests/integration/ledger-concurrency.test.ts)

## `tests/integration/ledger-enterprise-properties.test.ts`

- [verified UNKNOWN enterprise usage of %i can strand an authorized ten-atom hold](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-enterprise-properties.test.ts#L108) · `d6c901f`
  已授权 10 的 UNKNOWN 被验证回执终结，客户最多计 10，超过部分记录精确差额；重复回执与批处理不再扣款，资金无未决。 [现行见证](../../tests/integration/ledger-enterprise-properties.test.ts)
- [newer %s allocations consume before an older allocation with the same expiry](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-enterprise-properties.test.ts#L173) · `d6c901f`
  两分配同到期或永久时，人为让 ID 顺序与微秒创建顺序相反，13 单位只从较早分配保留。 [现行见证](../../tests/integration/ledger-enterprise-properties.test.ts)
- [an existing legacy Key can be reattributed to a member at cutover](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-enterprise-properties.test.ts#L218) · `d6c901f`
  旧 Key 不能被改派给成员，同归属更新成功，新 Key 可另行发行。以 catalog 写入校验不可变归属。 [现行见证](../../tests/integration/ledger-enterprise-properties.test.ts)
- [unswept expired enterprise cash cannot be accessed by %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-enterprise-properties.test.ts#L395) · `d6c901f`
  分配过期尚未清扫时余额查询、扣款或资金恢复须正确反映归属，重试及后续清扫不重复返还 37。仅表内两种恢复入口。 [现行见证](../../tests/integration/ledger-enterprise-properties.test.ts)

## `tests/integration/ledger-key-spend-properties.test.ts`

- [refunding a charge made before a Key cap was activated frees budget it never used](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L223) · `31ba9a4`
  模型以预扣时是否计入额度为标记，未计入的历史收费退款不释放已用预算。基线 70 用量拒 31，对应模型分别检查有/无 cap 的退款分支。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [removing and restoring a Key cap clears the amount already used](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L250) · `31ba9a4`
  移除再启用额度时保留之前计入的支出，模型在每次切换后对照实际限额、剩余和准入。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [a charge settled while its Key cap is removed is missing when the cap returns](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L266) · `31ba9a4`
  预扣时计入的账单即使在移除额度后结算仍计入历史，启用时可恢复；模型要求该结算分支实际命中。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [a $operation made while a Key cap is removed is missing when the cap returns](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L286) · `31ba9a4`
  已计入收费在关闭限额期间的退款或调整仍更新恢复后的支出；原用例固定两类变更，模型逐步对照。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [a $operation of a charge made without a Key cap changes the amount used before it](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L301) · `31ba9a4`
  未计入预算的收费在重开限额后退款或调整不改变既有 70。模型分别覆盖调整和退款及原收费的计入身份。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [a charge held without a Key cap uses the budget of a cap set before settlement](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L316) · `31ba9a4`
  无额度时建立的未计入预扣在重开限额后结算仍不占用该限额，模型在 cap 变更与结算之间保留原身份。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [a charge held without a Key cap uses the budget when it settles with a counted charge](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L329) · `31ba9a4`
  两个计入、两个未计入的预扣轮换提交次序。以 PostgreSQL 行的事务号和命令号确认同一写入语句生成四张账单。Key 支出只计 41、钱包实际支出 101，批次重放返回同一组账单。 [现行见证](../../tests/integration/ledger-key-spend-properties.test.ts)
- [a top-up made while a Key cap is removed lets later requests exceed the restored cap](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L344) · `31ba9a4`
  计入额度的 hold 在关闭额度时补款后，恢复额度须含补款。原例 130 对 150 余 20；模型强制命中补款与拒绝分支。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [changing a lifetime Key cap to $window clears the amount already used](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L377) · `31ba9a4`
  从 LIFETIME 切到 DAILY 或 MONTHLY 仍结转已有余额，原例核对 31 的准入分界及退款，模型对不同窗口切换逐步比较。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [a Key changed to $window loses its lifetime total when changed back later](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L400) · `31ba9a4`
  经历周期清零后恢复 LIFETIME，历史计入和历史退款仍影响全期总额；模型并行保存各窗口预期值。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [a Key changed from MONTHLY to DAILY loses the month's total when changed back a day later](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L425) · `31ba9a4`
  MONTHLY 转 DAILY，跨天后再转回保留相应月累计；按是否跨 UTC 月界区分 90/20，模型覆盖日、月滚动。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)
- [removing a Key cap without naming its window changes how the window rolls over](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-key-spend-properties.test.ts#L456) · `31ba9a4`
  去掉 cap 时未指定新窗口则仍按原窗口滚动，模型对照无额度操作后窗口及计数。 [现行见证](../../tests/integration/ledger-key-window-properties.test.ts)

## `tests/integration/ledger-lease-recovery.test.ts`

- [a stale lease owner settles a supplier attempt replaced by another ledger engine](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-lease-recovery.test.ts#L429) · `077fdd0`
  保留两侧租约 ID 并替换 1、3、6 次，原所有者及另一引擎竞争提交所有旧尝试，双边仍零支出。随后从两个引擎重放最终尝试，仅生成一张收费账单及一个结算事件。替换引擎已排空，未联合注入进程强退。 [现行见证](../../tests/integration/ledger-lease-recovery.test.ts)

## `tests/integration/ledger-leases.test.ts`

- [a wallet lease is recreated between bursts inside the configured retention window](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-leases.test.ts#L5) · `077fdd0`
  两种保留时间及阈值前一毫秒、恰好到期和到期后一毫秒分别验证复用或闭合。另覆盖有在途预扣、三种波间空隙及第二波请求数。 [租约性质](../../tests/integration/ledger-lease-retention-properties.test.ts) · [原回归](../../tests/integration/ledger-leases.test.ts)
- [default wallet lease retention survives 900ms inter-arrival gaps and short retention prevents demand thrashing](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-leases.test.ts#L687) · `147759e`
  默认配置下 900ms 空隙仍复用原钱包与供应商租约，短保留配置低需求下六波未创建钱包租约。只覆盖两条负载轨迹。 默认 900ms 和短期六波 290ms 的实际样本覆盖不同负载。不能据此得到任意到达频率下的租约数量或创建上界。 [现行见证](../../tests/integration/ledger-leases.test.ts)

## `tests/integration/ledger-lot-clock-properties.test.ts`

- [$name expires lots by a node clock that is an hour off](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-lot-clock-properties.test.ts#L204) · `31ba9a4`
  多种资金操作在节点 -1h/0/+1h 与 DB 有效/过期的组合，逐 lot 核对预期可用、保留、支出与过期，再审计守恒。 [现行见证](../../tests/integration/ledger-lot-clock-properties.test.ts)
- [closing a wallet lease expires unused lots by a node clock that is an hour off](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-lot-clock-properties.test.ts#L226) · `31ba9a4`
  关闭含剩余额度的租约时，同样三种节点时钟和两种 DB 有效性，余额按真实剩余额回到可用或过期，守恒。 [现行见证](../../tests/integration/ledger-lot-clock-properties.test.ts)
- [a lot that $name while another lot's lock is awaited is judged after the wait](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-lot-clock-properties.test.ts#L265) · `31ba9a4`
  建立另一个 lot 的真实行锁等待，等待期间过期或仍有效两种情况按释放锁之后的 DB 有效性决定是否可准入。 [现行见证](../../tests/integration/ledger-lot-clock-properties.test.ts)
- [a Key budget read uses the node clock for a window stored $stored](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-lot-clock-properties.test.ts#L326) · `31ba9a4`
  昨日/当日窗口记录分别在节点 ±48h 及无偏移时读，支出只由 DB 窗口决定。 [现行见证](../../tests/integration/ledger-lot-clock-properties.test.ts)

## `tests/integration/ledger-outbox.test.ts`

- [an unused Outbox consumer shard lock stalls claim and acknowledgement](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-outbox.test.ts#L195) · `077fdd0`
  逐一锁住唯一活动分片以外的 15 个分片，活动分片的部分确认、续租、令牌到期重投与旧令牌拒绝不受阻。[补充验证](../../tests/integration/ledger-outbox-shard-properties.test.ts) [现行见证](../../tests/integration/ledger-outbox.test.ts)

## `tests/integration/ledger-plugin-publication.test.ts`

- [concurrent channel edit and provider publication deadlock over the same binding](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-plugin-publication.test.ts#L39) · `97f7ace`
  真实会话分别调度发布先持锁、编辑先持锁。前者两写成功，后者旧 epoch 冲突且无副作用，按新 epoch 发布和重放后保留 RPM、正确绑定、单一绑定事件。 [现行见证](../../tests/integration/ledger-plugin-publication.test.ts)
- [route content and tokenizer bindings deadlock against concurrent plugin publication](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-plugin-publication.test.ts#L102) · `97f7ace`
  分别让发布或路由编辑先占锁，查询 pg_locks 核实确有竞争。编辑先到时旧发布被拒，新 epoch 重试和重放后保留优先级、内容链与 tokenizer。 [现行见证](../../tests/integration/ledger-plugin-publication.test.ts)

## `tests/integration/ledger-reconciliation.test.ts`

- [a settlement statement timeout discards measured usage for other requests in its batch](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-reconciliation.test.ts#L16) · `077fdd0`
  三笔不同用量逐位成为阻塞项；剩余两笔独立入账，释放后重复提交仍一请求一单，实际客户和供应商金额分别吻合。[补充验证](../../tests/integration/ledger-settlement-progress-properties.test.ts) [现行见证](../../tests/integration/ledger-reconciliation.test.ts)
- [unknown holds stay pending without evidence and duplicate receipts can settle or release only once](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-reconciliation.test.ts#L239) · `077fdd0`
  同一持久预扣在无回执时保持未决；FINAL 和 NOT_EXECUTED 经重复提交、重跑各生效一次，冲突回执转 REVIEW，单笔账单及两侧余额可回读。 两个已知供应商裁决、重复/冲突回执及丢失证据有回读。另验证待处理回执的阻断与已经关闭的旧尝试不阻断后续人工结算。真实锁等待后回读唯一账单、审计和 Outbox。已驳回的 FINAL 回执追加已批准用量仍冲突，留存审核历史。显式恢复后两引擎竞争接收和消费同一回执，完成一次双边结算。 跨请求复用供应商请求标识、证据引用或分别命中两条回执时，冲突提交方也留下待复核记录，阻断豁免和普通人工决议。用真实 PostgreSQL 行锁覆盖 Worker 先应用与先冲突两类次序，并验证升级保留既有标识占用。 当 2 或 3 个请求各占用两个已有请求的标识时，重新创建 Worker 后仍保留争议证据和人工复核约束。 [跨请求争议](../../tests/integration/ledger-receipt-identity-properties.test.ts) [现行见证](../../tests/integration/ledger-reconciliation.test.ts) · [人工核账补充验证](../../tests/integration/ledger-resolution-retry-properties.test.ts) · [驳回与恢复](../../tests/integration/ledger-receipt-review-properties.test.ts)
- [a late supplier receipt after a bounded customer waiver never reopens the customer charge](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-reconciliation.test.ts#L455) · `077fdd0`
  waiver 需预算达到 40，晚到 FINAL 的 1/16/40 或 NOT_EXECUTED 经不同批长只处置供应商，客户余额仍 500、保留及支出为 0，再跑零处置。 [现行见证](../../tests/integration/ledger-waiver-properties.test.ts)

接管与重放补充见证使用真实 PostgreSQL 和 SIGKILL。供应商先入账以及旧尝试独立结算时，客户保留唯一的末次尝试账单，并引用原供应商凭证。独立回执以两种顺序入队，分别回读两边的余额、终态及结算事件。钱包及供应商租约覆盖独立到期、同时到期、时钟偏差及等待行锁后到期。 [跨进程性质](../../tests/integration/ledger-crash-takeover-properties.test.ts) · [回执与人工决议](../../tests/integration/ledger-reconciliation-takeover-properties.test.ts) · [租约到期](../../tests/integration/ledger-lease-expiry-settlement-properties.test.ts)

## `tests/integration/ledger-settlement.test.ts`

- [aggregate cache settlement charges usage %s before correction](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-settlement.test.ts#L24) · `24e8809`
  聚合价仅一项 TTL 无总数或单项超总数时不收费，保留原预扣。5m 与 1h 的四种错误形状交叉四组拆分，含合法的零分项。纠正后逐笔核对双边原子金额、重放及资金守恒。 [现行见证](../../tests/integration/ledger-cache-settlement-properties.test.ts)
- [direct settlement can charge a hold using the %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-settlement.test.ts#L555) · `077fdd0`
  经过 1、2、5 次切换后，历史 attempt 在原渠道与当前渠道提交均拒绝，当前 attempt 配错渠道亦拒绝。失败时双方资金和零账单状态不变，正确证据结算及重放仅产生一笔实际费用。 [现行见证](../../tests/integration/ledger-settlement.test.ts)

## `tests/integration/ledger-state-machine-properties.test.ts`

- [supplier %s rejects a valid revision above the bigint limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-state-machine-properties.test.ts#L525) · `f7d6170`
  在两个入口分别从 2⁶³−1、2⁶³+1 和 10³⁸−3 开始执行预扣或切换，再结算。回读版本精确加二、客户收取 70、供应商支出 35，审计资金守恒。最高起点的终态恰好到达 NUMERIC(38,0) 上限。 [现行性质](../../tests/integration/ledger-state-machine-properties.test.ts)

## `tests/integration/ledger-supplier-overrun.test.ts`

- [a failed isolation write leaves an overrun account active after the settlement is retried](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-supplier-overrun.test.ts#L75) · `31ba9a4`
  可用 10 时分别尝试支出 9、10、11、40。前两种在阻断隔离写的情况下正常结算，后两种返回故障注入的 SQLSTATE。失败前后双边余额、账单、事件和账户状态一致。恢复后重试只生成一笔成本和一个结算事件。 独立变化预扣与实付，检查实际双网关路由及重复终态的唯一账单。[补充验证](../../tests/integration/ledger-replay-properties.test.ts) · [补充验证](../../tests/integration/supplier-isolation-routing-properties.test.ts) [现行见证](../../tests/integration/ledger-supplier-overrun.test.ts)
- [a manual settlement commits funds when isolating the overrun account fails](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-supplier-overrun.test.ts#L96) · `31ba9a4`
  手工处理 UNKNOWN 时隔离写失败，核对 PostgreSQL 错误码、两侧金额及预扣、审计、事件和配置纪元全部回滚。上游余额与实付分别为 10/11、10/40、21/22，恢复后并发三次，只有一次扣款并推进一个纪元。 [现行见证](../../tests/integration/ledger-supplier-overrun.test.ts) · [实际路由状态补充验证](../../tests/integration/supplier-isolation-routing-properties.test.ts)
- [gateways keep routing to an isolated account when the supplier cost is $name](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-supplier-overrun.test.ts#L130) · `31ba9a4`
  成本超/等于预扣时，DB 账户状态与 epoch 增量分别为隔离/+1 与有效/0。没有观察网关刷新及实际派发，也未枚举低于阈值。 独立变化预扣与实付，检查实际双网关路由及重复终态的唯一账单。[补充验证](../../tests/integration/ledger-replay-properties.test.ts) · [补充验证](../../tests/integration/supplier-isolation-routing-properties.test.ts) [现行见证](../../tests/integration/ledger-supplier-overrun.test.ts)

## `tests/integration/ledger-supplier-switch-properties.test.ts`

- [a deadlock rejects a $path supplier switch instead of retrying it](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-supplier-switch-properties.test.ts#L145) · `31ba9a4`
  用两事务形成真实死锁，三种供应商切换路径重试成功，原尝试释放、新尝试持有指定金额，最终释放后守恒。 [现行见证](../../tests/integration/ledger-supplier-switch-properties.test.ts)

## `tests/integration/ledger-timestamp-properties.test.ts`

- [a Key window miscounts a settled hold created milliseconds before or after a reset](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-timestamp-properties.test.ts#L112) · `31ba9a4`
  以毫秒级多组 reset 与预扣时间关系调用实际结算，Key 是否计入逐组对照预定义真值。 [现行见证](../../tests/integration/ledger-timestamp-properties.test.ts)
- [a refund or adjustment changes a Key window that never counted the original charge](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-timestamp-properties.test.ts#L131) · `31ba9a4`
  同一毫秒时间关系矩阵另放独立 70 收费，再调整及退款原账单，按原计入归属检查三个阶段总额。 [现行见证](../../tests/integration/ledger-timestamp-properties.test.ts)
- [lots that differ only by milliseconds are spent out of $rule order](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-timestamp-properties.test.ts#L176) · `31ba9a4`
  到期或创建排序仅差毫秒，按刻意打乱输入插入六个 lot，逐次结算后回读精确消耗次序。 [现行见证](../../tests/integration/ledger-timestamp-properties.test.ts)

## `tests/integration/ledger-v4.test.ts`

- [concurrent requests with zero settled balance can all draw new credit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-v4.test.ts#L279) · `cac90e4`
  零现款时用两个账本引擎交叉请求数、单笔金额和信用额度，准入笔数受到可支用信用额限制。待核账、处置、还款后的同一判据有逐步回读，并审计双边资金守恒。 [现行见证](../../tests/integration/ledger-v4.test.ts)
- [a %s must not discard an active funded lease](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-v4.test.ts#L389) · `0990f82`
  为已全额预留资金的活租约注入 lock/statement timeout，后续 200 仍从租约获得、无需信用，守恒。 [现行见证](../../tests/integration/ledger-v4.test.ts)
- [expired unused credit grants must not hide negative wallet balance on leased holds](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-v4.test.ts#L460) · `cac90e4`
  已有债务和活动租约时，尚有效 grant 可准入；相同余额的未用 grant 过期后拒绝。核对净保留为 -50 及守恒。 活动租约与三类过期赠额、资不抵债差额的组合已验证。另有固定种子的多 lot、到期、限制范围、授信、还款及退款状态序列。 [现行见证](../../tests/integration/ledger-v4.test.ts)
- [a grant that expires while waiting for a %s lock cannot fund a new hold](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-v4.test.ts#L554) · `992fa51`
  确认准入在钱包、lot 或供应商 cell 的锁后等待，先等 grant 到期再放行，各入口均拒绝 insufficient_balance。 [现行见证](../../tests/integration/ledger-v4.test.ts)
- [a demoted Key can cancel a task while waiting for its row lock](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/ledger-v4.test.ts#L625) · `077fdd0`
  task 行锁等待期间收紧 Key 策略，等待中的取消返回 null，原任务仍 QUEUED；无授权控制请求也不能占用该 task 锁。 当前证据建立 task 行锁等待时收紧 Key 的既定交错，不概括每类组织、角色或策略更新与所有任务操作的笛卡尔积。 [现行见证](../../tests/integration/ledger-v4.test.ts)

## `tests/integration/multimodal-routes-cases.ts`

- [flat-priced transcription settles without duration evidence](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/multimodal-routes-cases.ts#L8) · `8acc06a`
  同一路径内，带时长的转写实付客户 200/供应商 40，缺时长 502 invalid_upstream_usage、UNKNOWN 且无账单。手工释放后守恒。 同一转写输入有时长与缺时长，实际双边扣款能对照；完整链只用一个报告时长，不包含所有精确小数字面量与双方费率的组合。 [现行见证](../../tests/integration/multimodal-routes-cases.ts)

## `tests/integration/pricing-simulation.test.ts`

- [pricing simulation mishandles a fixed %s fee when usage is omitted](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/pricing-simulation.test.ts#L21) · `8acc06a`
  缺 usage 时两种固定价侧都只报价本侧 7，完整证据时报另一侧 13 并核对差额正负；半份证据 400，上游零调用。 固定价在客户/供应商两侧的互换有报价与毛利对照；模拟接口自身不会派发。对实际计费一致性的保证限于另有实际入口对照的那些价卡。 [现行见证](../../tests/integration/pricing-simulation.test.ts)
- [fixed-fee pricing simulation accepts invalid usage evidence](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/pricing-simulation.test.ts#L68) · `8acc06a`
  遍历 Kernel 计量维度及思考量，验证 38/39 位整数、媒体秒数的 18/19 位小数以及其他计数拒绝分数。对安全整数内外的总数上下扰动一个单位，分别核对思考子集、单档 TTL 与完整 TTL 分区。合法证据客户与供应商各报 7，错误证据返回 400，测试期间零供应商调用。 [现行性质](../../tests/integration/pricing-simulation.test.ts)
- [character-only simulation cannot quote a character price beside a metered supplier price](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/pricing-simulation.test.ts#L101) · `8acc06a`
  在同一语音路由上，用 1、8、3 个 Unicode 码点（包括汉字和 emoji）计算客户每字符 3 原子的报价与预扣。实际调网关完成三笔合成，客户账单匹配各自报价，供应商按真实报告的两秒另收 8 原子。仅给字符数时没有供应商报价或毛利，显式不完整用量返回 400。 [现行见证](../../tests/integration/pricing-simulation.test.ts)

## `tests/integration/provider-media-stream.test.ts`

- [configured image streams charge for reported images without any matching artifact](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-media-stream.test.ts#L13) · `c39fd7f`
  上游报告 1、2、3 张时，实际交付相同数量和少一张分别通过真实网关。足量时逐字节回读并核对精确账单，短缺时返回 usage_alias_conflict、无成功终帧、累计账单不增加。 [现行见证](../../tests/integration/provider-media-stream.test.ts)
- [the terminal-frame budget rejects authorized multi-image results within the body limit](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-media-stream.test.ts#L40) · `c39fd7f`
  已补为 1、2、3 张图和 3 张换序、各帧不同长度，与完整 response.text 比较并回读累计金额。旧索引的“只查总长度”已失效。没有用此组证明超过全局 body 限额时的行为。 [现行见证](../../tests/integration/provider-media-stream.test.ts)

## `tests/integration/provider-preflight.test.ts`

- [changing a channel label validates new credentials against the wrong Provider](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-preflight.test.ts#L14) · `c39fd7f`
  保留原 Provider 绑定改渠道标签时，普通 bearer 被原 Bedrock 凭据合同拒绝，合规凭据成功。固定两种凭据和一种改名。 改名后仍按不可变 Provider 绑定校验凭据，这是固定供应商及两份凭据；不推及所有旧配置、凭据类型和改名序列。 [现行见证](../../tests/integration/provider-preflight.test.ts)
- [provider preview rounds out-of-range decimals and permits multiplying candidates](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-preflight.test.ts#L55) · `30ec897`
  预览接受合法 0.1，拒绝超过精确小数界限及变换后增大的候选数量；固定边界，未把实际派发报文与预览并列比较。 当前 provider-preflight 现行 361 行起另以精确小数在预览、发布校验与真实推理间交叉比对。未对所有 request transforms、所有协议的准备报文内容做逐字比较。 [现行见证](../../tests/integration/provider-preflight.test.ts)
- [preview accepts an invalid input bound or candidate count that a transform would remove](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-preflight.test.ts#L92) · `30ec897`
  变换能删掉的非法负上限或 n=2 仍拒绝，n=1 成功；检验原始输入在转换前受约束。 [现行见证](../../tests/integration/provider-preflight.test.ts)
- [preview uses different stream modes for SSE headers and the provider body](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-preflight.test.ts#L122) · `30ec897`
  显式 stream=true 使预览 body 与 Accept 同步，false 覆盖 client_body 的 true；仅 false 分支未断言最终 Accept。 现行 false 分支明确检查 prepared.body.stream=false，其断言没有约束 accept；true 分支两者均检查。 [现行见证](../../tests/integration/provider-preflight.test.ts)
- [preview rejects an exact mock usage count above the JavaScript safe integer bound](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-preflight.test.ts#L151) · `30ec897`
  已用 rawJSON 验证 0、2^53-1、2^53、2^53+1 以及一个 38 位值，每个均回读数字词形。旧“没有邻值”的边界已消除；未覆盖所有十进制语法。 [现行见证](../../tests/integration/provider-preflight.test.ts)
- [a declarative release without a sample bypasses the route policy (stream-only=%s)](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-preflight.test.ts#L190) · `30ec897`
  无样本发布仍须以生成输入执行路由策略；普通及只流式两种声明被拒，均未请求上游。未在同路由上线后派发作对照。 无样本生成输入与 stream-only/普通声明的发布拒绝仍有对照。新增实际推理对照针对 numeric-sample 列，不据此声称每个无样本的被拒发布都已上线同配置。 [现行见证](../../tests/integration/provider-preflight.test.ts)
- [declarative preflight does not respect the live contract for %s](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/provider-preflight.test.ts#L261) · `30ec897`
  已补同一已发布 numeric-sample 路由，精确边界在 preview、validate、public Chat 三入口返回一致，观测真实派发次数；其余 generated、generated-messages 和 unary-only 行不因此获得完整线上等价证明。 [现行见证](../../tests/integration/provider-preflight.test.ts)

## `tests/integration/redis-permits-cases.ts`

- [a timed-out Redis acquire creates a leaked permit after the first cleanup](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/redis-permits-cases.ts#L210) · `077fdd0`
  初次清理先于延迟 Redis 写时，等命令真实执行再观察 permit 移除，下笔准入成功；固定单个晚写交错。 早清理/晚执行/二次清理用可观测命令完成同步。未覆盖多个晚命令跨重连交错或永久不返回。 [现行见证](../../tests/integration/redis-permits-cases.ts)
- [queued Redis requests hang behind %i timed-out acquire batches](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/redis-permits-cases.ts#L261) · `077fdd0`
  调整在途超时批数后，排队请求在限定时段内可成功或按后端容量快速失败；对照处理中的批数，未枚举任意负载。 只覆盖既定数量的在途超时批与两个排队申请。不同队列上限、部分结果返回的时钟与重连组合未穷举。 [现行见证](../../tests/integration/redis-permits-cases.ts)
- [a NOSCRIPT reply after the Redis acquire deadline still starts a quota write](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/redis-permits-cases.ts#L321) · `077fdd0`
  Redis 已过期才返回 NOSCRIPT 时不补发写命令，正常连接 PING 后 RPM 键仍空。另见 redis-acquire-properties 对缓存失效、序列化、迟回复三种截止阶段。 [现行见证](../../tests/integration/redis-permits-cases.ts)

## `tests/integration/smart-routing-failover.test.ts`

- [chat SSE bills and emits DONE when EOF leaves a partial trailing event](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/smart-routing-failover.test.ts#L474) · `077fdd0`
  同一上游正常结束时有 DONE 和一笔账单；改为不完整尾帧则 stream_interrupted、无 DONE、无新收费，一个 UNKNOWN。 [现行见证](../../tests/integration/smart-routing-failover.test.ts)
- [a tail heartbeat turns a completed chat SSE stream into UNKNOWN](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/smart-routing-failover.test.ts#L510) · `077fdd0`
  完整 Chat SSE 之后单个尾心跳仍一次收费 15、正常 DONE，预扣 SETTLED；只测一个尾随布局。 原样例完整终止后追加一个心跳，与截断尾帧行为有对照。未验证任意心跳数量/分片、多个终止标记及非心跳数据排列。 [现行见证](../../tests/integration/smart-routing-failover.test.ts)
- [an ended chat SSE response leaves moderation running (${termination})](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/smart-routing-failover.test.ts#L540) · `077fdd0`
  按中断类型触发审核结束，观察先有 inFlight 再降零、signal 中止、无 DONE、零账单、一个 UNKNOWN。覆盖实际表中终止路径。 [现行见证](../../tests/integration/smart-routing-failover.test.ts)
- [an accepted Unicode channel name breaks chat response headers with stream=${stream}](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/smart-routing-failover.test.ts#L647) · `077fdd0`
  配置中文渠道名后，流式及普通响应头均取稳定渠道 ID，正文仍可含中文，各一次上游调用、收费 15。固定一种非 ASCII 名。 非 ASCII 渠道标签选择稳定 ID 的两种响应模式有实际费用回读。具体 header 边界字符、长度上限与代理重写未在此例枚举。 [现行见证](../../tests/integration/smart-routing-failover.test.ts)
- [cancelled or saturated inference waits create reservations before the dial is admitted](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/smart-routing-failover.test.ts#L675) · `cac90e4`
  一个挂起派发占容量时，另两请求取消或被拒分别 499/503，只有第一笔预扣、派发及收费；部分交错靠 15ms 延时。 一笔等待中、两个超限/取消请求的 observable 结果明确，但 15ms 延迟不证明各请求总在同一个排队阶段，且未验证全部队列位置。 [现行见证](../../tests/integration/smart-routing-failover.test.ts)

## `tests/integration/upstream-response-format.test.ts`

- [invalid UTF-8 in an upstream JSON response returns internal_error](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/upstream-response-format.test.ts#L78) · `6cc94be`
  除单个非法首字节外，分别截断 2、3、4 字节字符的全部非空不完整前缀，保持周围 JSON 字段和标点正常。实际网关都返回 502 invalid_upstream_json、预扣 UNKNOWN 且无收费。 [现行见证](../../tests/integration/upstream-response-format.test.ts)
- [non-streaming chat returns SSE and settles when upstream ignores the stream flag](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/upstream-response-format.test.ts#L90) · `6cc94be`
  使用普通、携带 charset、大小写不同的 SSE 媒体类型响应非流式 Chat。实际网关返回 JSON 502 invalid_upstream、预扣 UNKNOWN、无账单。相同正文经流式请求可完成并收费。 [现行见证](../../tests/integration/upstream-response-format.test.ts)

## `tests/integration/webhook-overlap.test.ts`

- [a published webhook overlap does not stop a word split across windows](https://github.com/renxqoo/super-token-gateway/blob/9ece12dc40daea4bcb1986631f848f6d8996614b/tests/integration/webhook-overlap.test.ts#L24) · `f7d6170`
  真实已发布 Webhook 以 64 字节窗、重叠 16 拦截跨窗词，未设重叠对照允许；共享引擎 219 行另以固定种子拆分文本、变化窗宽检验跨窗拦截。 [现行见证](../../packages/plugin-engine/src/__test__/stream-review-properties.test.ts)
