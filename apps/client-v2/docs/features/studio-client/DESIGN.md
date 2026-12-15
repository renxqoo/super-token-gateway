# Studio 客户端历史切片设计

状态：历史客户端切片设计与接口裁决。下文保留实施时的旧 demo 路由和消息增量安排，不代表当前产品来源；当前消息契约为完整 oneaster-ui.v2，公开内容见 [Payload 当前设计](../payload-content/DESIGN.md)，演示退役见 [退役设计](../../architecture/legacy-demo-retirement/DESIGN.md)。

## 事实与裁决

真实后端依据 `/tmp/oneaster-studio-contract-audit.md` 的源码审计。当前仅支持文本 chat；CMS modelId 必须与 Core 公共模型 id 精确匹配，并同时通过本人 Key 的允许模型与 available 校验。用户要求接 MiniMax-M3.1-Flash；具体型号存在性及供应商可用状态由 Core 发布事实决定，客户端不将预览版本、名称或 slug 当成等价型号。

认证与同源 BFF 由根任务及认证负责人实现；本模块只消费公开 auth 客户端与 `StudioClient`。公开 SSR 不读取私人会话。Key 选择只使用本人有效 Key ID，不读取、接收、持久化或显示完整秘密。每次请求发送 expectedOwnerId；BFF 与当前会话核对，客户端同时拒绝 ownerId 错配结果。

## 客户端端口

`src/modules/studio/studio-contract.ts` 是窄投影契约。所有操作接受 AbortSignal 与 expectedOwnerId，返回 AuthResult；浏览器仅访问根任务定义的同源 BFF。

- readKeys：按 modelId、page、size、可选 search 读取有效本人 Key 的有界页。显式上一页、下一页，不自动扫描全部页。
- readModels：返回当前账号上下文中的 Core 公共模型与所选 Key 的允许模型；分别保留不存在、未授权和路由不可用语义。
- submitRun：仅提交一个不可变的 StudioIntent，返回 id；无论 POST 是否提供状态，均查询同一 UUID 的详情。
- readRun：本人详情、归一化 partialText/outputText 和独立的实时 Core 账务。stream 与非 stream 输出差异归 BFF 投影。
- readHistory：按当前 modelId 分页摘要，不在列表携带私人输入或输出；选中后只查询该 run UUID。

Owner ID 与 Key ID 是字符串；钱、Token 用量、历史 total 保留十进制字符串。价格单位固定 CREDITS，10000 最小单位/积分；不得套用演示 USD 价格。价格不是锁定报价，实际扣费依当前 Core 请求快照。

## 意图与状态

用户点击运行时验证输入，生成一次 UUID，并固定 Key ID、model、messages、stream、temperature 与 maxTokens。输入及请求引用不得在等待期间被后续编辑改变。同一意图提交最多一次；提交失败、超时、冲突或状态不确定时只查询原 UUID，GET 404 也不能自动创建新意图或重发 POST。

queued/running 才自动轮询。completed、rejected、unknown 是插件终态，均不自动重放或重新执行。新对话为明确的新意图；上一笔未确认或结果不确定时，需明确告知可能继续执行及重复费用，再由用户确认建立新对话。连续正常对话仅携带确认完成的回复。

“暂停更新”只取消本地读取与定时器，不宣称取消后台生成或退款。继续查询沿用原 UUID。插件状态与 Core 的 reserved/forwarding/completed/rejected/unknown 及 reserved/settled/released 独立展示；Core 查询 unavailable/not-recorded 不能显示免费、成功退款或零费用。

## 生命周期与预算

状态按组件实例建立，不使用跨请求或跨账号的单例。路由、模型或账号作用域变化先隐藏旧资源，再取消在途读取、轮询和计时器；迟到结果不得恢复旧数据。用户明确授权本机保存文本历史，持久数据只通过下面的本地仓库，不写 localStorage、sessionStorage、URL 或语言手工交接快照。

一次只允许一笔活跃执行意图、一笔 run 详情读取及一个轮询计时器。轮询每次读取完成后至少等待 1000ms，不重叠请求；自动观察最长 600000ms，达到后仅暂停本地观察。429 尊重 Retry-After。查询失败保留原 UUID，转为显式查询，不自动无限重试。

输入限制来自 Core：最多128条文本消息，禁止 NUL，temperature 有限且0..2，maxTokens整数1..min(65536, Core outputLimit)，提交正文上限256KiB。默认temperature=1，maxTokens=min(2048,Core outputLimit)，不假定供应商支持调节采样参数。输出和私有响应大小限制由 BFF 及客户端共同执行。

## 本地仓库和上下文窗口

模块私有、可注入 ConversationRepository 使用原生 IndexedDB v1，以已验证 ownerId + Core issuer 隔离。缺少可信 issuer 时仅保留有限内存并提示未保存，不从 window.origin 推断。只白名单保存文本、参数、Key ID、原 run UUID 和会话状态，不保存 Bearer、完整 Key 或供应商秘密。刷新后未决会话只查询原 UUID，绝不重新 POST；账务始终重新读取，保存的快照不冒充权威记录。

序列化 UTF-8 预算：全局32MiB、单账号16MiB、单会话6MiB；每会话最多200条文本、每账号20会话、全局100会话，TTL为30天。一次读写事务完成 revision/CAS、TTL、LRU 和预算淘汰，跨tab迟到写入不得覆盖新版本。未决会话免于自动淘汰；配额、blocked、不兼容版本、损坏或CAS冲突时不覆盖已存数据，转有限内存并明确未保存。显式删除当前会话或清除本人历史需确认，并说明不会取消后台任务或退费。

完整本地历史与发送窗口分开。发送窗口从 Core inputLimit 中预留 maxTokens 输出空间、整体128及每条64的协议开销，文本按UTF-8字节保守估算。此估算不是精确Token计数，也不能保证涵盖未知tokenizer隐藏模板；服务端限制仍权威。始终保留完整system与最新user，剩余预算只纳入最近完整user/assistant对；无法容纳则禁止提交，不截字。模型之间分别保存恢复，旧模型turn不能混入新模型。

## 组件与依赖

模块包含稳定的 contract、输入与定点金额领域函数、可独立测试的意图/资源生命周期、客户端 Hook 与 UI。复用 components/ui 的 Button、Input、Textarea、NumberInput、Dialog、分页与焦点原语；不复制演示生成器、流式动画、提示词数据或演示 retry 语义，不跨模块导入 playground 私有文件。

公共入口 `modules/studio/index.ts` 仅暴露根页面装配所需组件、客户端端口和公开类型。CMS 详情装配、认证适配、BFF、真实账户 Key 管理、语言发布与 E2E 上游装置由各自负责人实现；原 demo 路由保持原体验。

## 国际化

Studio 文案使用 CMS 当前发布消息中的 studio namespace。本地消息仅用于测试与类型约束，不以硬编码或局部消息补齐 CMS 缺译；完整契约与同步流程见 [当前消息交接](../../contracts/ui-message-handoff.md)。
