# 推理交付、计费证据与 Playground 复审

2026 年 12 月 13 日，新加坡时间。基线为 `main` 的 `19c1e8816338bae34d0da79d7a69370979b1950a` 及当时工作区的 331 项改动。两路独立只读审查分别检查业务行为和结构，主审通过公开入口复现并核对改动。重点覆盖推理请求、协议转换、交付、账务和渠道恢复，再沿门户实际调用检查模型选择。保留在途修改，未提交、推送或部署。

## 先确定哪一层能作出决定

1. [Playground](../../apps/front-client/src/features/playground/playground-page.tsx) 根据操作和目录决定默认模型，手填型号优先。展示、保存和发送使用同一基础型号。路由后缀仅作用于实际请求。
2. [AI 协议层](../../packages/ai/src/protocol/stream.ts) 区分上游生成、目标协议输出和计量证据。隐藏的推理仍可能消耗供应商资源。审核后是否还有业务内容，须看[实际放行帧](../../packages/ai/src/protocol/review-stream.ts)。主动阻断沿用原有审核策略。
3. [转发层](../../apps/gateway/src/inference/attempt/stream-relay.ts) 在成功入队时报告业务输出。启用[保活转发](../../apps/gateway/src/inference/adaptive-stream-bridge.ts)时，以最外层成功入队为准。只跟踪第一块待交付内容，整包响应按首个实际正文块确认。保活不计入交付。这里无法证明用户设备已消费字节。
4. [记账层](../../apps/gateway/src/inference/accounting.ts) 保留预扣、结算和复核的唯一状态。未观察到业务输出时进入 `UNKNOWN` 和 `NO_OUTPUT`。扣款已提交、转发前被取消时登记 `UNCONFIRMED`，不自动退款或再次扣款。桥接生命周期延续到复核请求结束。内层已记录的完成日志不能单独证明外层送达。
5. [供应商观察](../../apps/gateway/src/inference/ai.ts) 在每次尝试内合并计价属性。移除遥测层对同一字段的再次覆盖，线上报价与迟到回执读取同一诊断。保留既有账本和复核入口，无需新增状态表或迁移。

## 已复现并修复

| 级别 | 触发条件与原后果                                                                                                                                                 | 修复与独立验证                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1   | Messages 的内外层或前后帧分别报告加价和普通档，后值覆盖前值，普通报价可以通过。                                                                                  | [属性合并](../../packages/ai/src/provider/response-observation.ts)逐项保留冲突。缺失和 `not_available` 不清除已有值。[流式矩阵](../../apps/gateway/src/__test__/messages-evidence-properties.test.ts)检查拆分、次序和大小写。[真实账本](../../tests/integration/gateway-billing-wire-and-receipt.test.ts)检查 `!conflict` 入库，收到 `FINAL` 并执行对账后客户扣款仍为空。                                                                                                                                                                                                              |
| P1   | Chat 总输入固定 100，已报写入从 20 增至 30，输出 2。普通输入和命中单价为 1，写入单价为 10，直接使用后帧会把算例从 282 变成 372。两个快照不可能同时是有效累计值。 | [累计分区](../../packages/ai/src/protocol/stream-openai-totals.ts)检查已报写入后剩余输入不能倒退。[协议性质](../../packages/ai/src/__test__/provider-stream.test.ts)独立枚举 1,617 组分区可行性，另有 768 组属性拆分、重排与重放。[结算性质](../../apps/gateway/src/__test__/settlement-evidence-properties.test.ts)核对缺失、零和非零命中及首次补报。                                                                                                                                                                                                                                 |
| P1   | 只剩隐藏推理、空推理外壳、审核新增提示或审核清空正文，仍被当作正常交付收费。                                                                                     | [普通响应](../../apps/gateway/src/inference/attempt/response/unary.ts)与[流式响应](../../apps/gateway/src/inference/attempt/response/conversation-stream.ts)检查转换、审核前后的内容。更新了旧用例中把提示或空壳计为交付的预期，保留正文和工具调用对照。见[非流式](../../apps/gateway/src/__test__/unary-moderation-properties.test.ts)、[多协议审核](../../apps/gateway/src/__test__/stream-review-properties.test.ts)、[Responses](../../apps/gateway/src/__test__/responses-moderation-properties.test.ts)和[推理隐藏](../../apps/gateway/src/__test__/request-reasoning.test.ts)。 |
| P1   | 成功状态下的空音频、空图片集合、只有终帧的媒体流、空 Gemini 部件也触发收费。                                                                                     | [媒体解析](../../packages/ai/src/provider/media.ts)和[多模态证据](../../packages/ai/src/protocol/usage-modalities.ts)检查实际载荷。[交付用例](../../apps/gateway/src/__test__/delivery-output-properties.test.ts)核对有无有效结果、预扣状态和复核原因。没有新增媒体编解码质量鉴定。                                                                                                                                                                                                                                                                                                    |
| P1   | 内层已经排队，外层只转发了角色帧就断开，仍按已交付估算。扣款确认期间或内层结束后取消读取，还会漏掉复核。                                                         | [请求资源](../../apps/gateway/src/inference/resources.ts)统一请求信号和读取取消，[桥接结束](../../apps/gateway/src/proxy.ts)补查已结算未交付的请求。[时序测试](../../apps/gateway/src/__test__/stream-disconnect-properties.test.ts)用实际读流、提交回调和记录完成信号区分排队、转发、已提交及已送达，核对复核条数和资源排空。                                                                                                                                                                                                                                                         |
| P2   | 工具调用或应答缺少有效 ID，跨协议转 Gemini 时可以失去关联。                                                                                                      | [请求转换](../../packages/ai/src/protocol/request.ts)拒绝来自要求 ID 的协议的空白标识，保留 Gemini 原生省略规则。[工具回放](../../packages/ai/src/protocol/__test__/request-tool-turn-properties.test.ts)包含有效 ID 和已消费调用对照。                                                                                                                                                                                                                                                                                                                                                |
| P2   | JSON 字符串中的无效 UTF-8 被替换后探测成功。同路由 Chat 流故障还会强制 embeddings 使用 SSE，妨碍恢复。                                                           | [探测解码](../../apps/gateway/src/channel-probe.ts)严格解码 JSON。[恢复决策](../../apps/gateway/src/route-recovery-probe.ts)按路由与操作共同匹配故障来源。[探测矩阵](../../apps/gateway/src/__test__/channel-probe.test.ts)覆盖非法字节、显式模式和跨操作对照。                                                                                                                                                                                                                                                                                                                        |
| P2   | 图像模型在目录首位，清空 Chat 输入后，提示为对话模型，实际保存和发送图像型号。对比模式也可能选中不兼容型号。                                                     | 删除目录下标回退和同步默认值的副作用。[浏览器矩阵](../../apps/front-client/src/features/models/__test__/client-portal.test.tsx)检查三个插入位置与三种输入的组合，核对保存的预设、两次实际请求体和渲染回复。没有兼容项时等待显式输入。对比优先选择另一个兼容模型，只有一个兼容选项时仍允许复用。                                                                                                                                                                                                                                                                                        |

**被反例否定的候选规则。** 曾尝试把 Chat 累计约束扩展到 Messages 的输入与缓存。首轮完整集成检查有 7 例失败。[Anthropic 计费算例](../../tests/integration/anthropic-stream-cases.ts)允许开场读缓存 5 修正为 0，写入 7 修正为 6，客户与供应商分别为 69 和 40 atoms。已撤回该约束，保留新快照覆盖和旧 TTL 明细失效的规则。17 个定向集成用例复验通过。

## 可重放的模型

[新增 SMT-LIB 模型](2026-12-13-stream-evidence-invariants.smt2)含 23 个带预期的查询。10 个 SAT 给出旧路径反例或可行状态，13 个 UNSAT 排除相应模型内的反例。

| 查询顺序     | 范围和假设                                                                                                                                                                                         |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–3          | 用缺失、已知值和冲突三种状态合并单项报价。结合律、交换律、幂等性和冲突吸收成立。接受合并值等价于接受每个有效报告。                                                                                 |
| 4–7          | 对两个明确写入量的累计快照，命中和普通输入非负且不减少。检验必要性，并分别给定起点或终点命中构造另一端。                                                                                           |
| 8–10         | 区分保留的文本、工具和无原文时新增的提示。构造隐藏输出和仅有提示的两种状态。                                                                                                                       |
| 11–15、18–19 | 假设队列先进先出，第一块业务数据可以识别。由初态和单步保持证明交付标志与已转发位置一致。取消发生在提交确认之前、期间或内层完成后，两个检查点在幂等保护下合并。假设复核写入成功，不覆盖数据库失联。 |
| 16–17        | 继承上次流模式需要相同路由和操作，显式流模式保留。                                                                                                                                                 |
| 20–21        | Messages 的明确零可替换开场计数。未报告值保留先前证据。                                                                                                                                            |
| 22–23        | 至少有两个不同的兼容候选时，插入不兼容项不改变已选型号的身份。手填目录外名称另由浏览器测试验证。                                                                                                   |

在仓库根目录用 Z3 5.5.0 重放全部 42 个模型，772 个查询得到 469 个 UNSAT、303 个 SAT，无 unknown。150 个显式预期全部匹配，余下 622 个只核对求解完成和结果数量。模型假设与 TypeScript、网络和数据库的完整实现之间仍需执行测试。

```python
from collections import Counter
from pathlib import Path
import re
import subprocess

counts = Counter()
checked = 0
models = sorted(Path("docs/reviews").glob("*.smt2"))
for model in models:
    source = model.read_text()
    output = subprocess.check_output(["z3", "-T:30", str(model)], text=True)
    assert not re.search(r"^\(error|^unknown$|^timeout$", output, re.M), model
    results = re.findall(r"^(?:sat|unsat)$", output, re.M)
    assert len(results) == source.count("(check-sat)"), model
    expected = re.findall(r"\(set-info :status (\w+)\)", source)
    if expected:
        assert results == expected, model
        checked += len(expected)
    counts.update(results)
print(len(models), counts, checked)
```

## 历史映射与未证范围

逐条解析[前 193 个提交](2026-12-06-history-commits.md)与[后 38 个提交](2026-12-12-inference-recovery-review.md#历史修复与现行测试)的短哈希。与 `git rev-list HEAD` 比较，231 个提交全部唯一匹配，含 216 个非合并提交。`git rev-list --all --not HEAD` 另有 `a71d1970`、`e033e38a`、`a3dc59cc` 三个其他分支节点，未将其当成当前分支的修复记录。

- `78aa247`、`27a154a`、`dff9566`、`63ed1d94` 关联终态证据、缓存定价、跨帧合并与回执，见上文累计分区、Messages 和真实账本用例。
- `7f2c17b` 关联审核和交付顺序，新增审核后文本为空、工具单独有效、提交与断开交错的对照。
- `e0982e2` 的[价格时窗](../../apps/front-admin/src/features/pricing/__test__/parity-pages.test.tsx)已有多组时间边界。本轮把[门户消费与财务设置](../../apps/front-client/src/features/organization/__test__/enterprise-and-regressions.test.tsx)的固定样例扩为三种周期、两种币种、已用与预扣不同、剩余零和不限，以及财务与所有者提交空值、零和精确小数的对照。
- `f05f7038` 没有逐项迭代输入和预期，`c02d9e65` 记载的偶发 503 缺少错误码与原始轨迹。旧 Core、Files 和 Batch 等退役行为没有重新实现。索引覆盖提交无法推出每个历史缺陷都有独立性质测试。尚不能断言全部隐含不变量已发现或已证明。

## 运行证据

使用 Bun 1.4.5、隔离的 PostgreSQL 17.11、Redis 7.4.12、本机模拟上游和 Chromium。未使用日常业务库，未调用付费供应商。测试服务已关闭。

- 根目录 `bun run verify` 通过，3,223 个单测、1,930 个集成用例。类型、Lint、格式、OpenAPI、构建、产物与持久性均通过。进程强杀后恢复 16 笔预扣，8 笔释放、8 笔结算。提交后重放、备份恢复和账务守恒检查通过。
- 门户调整后单独复验 `bun --no-env-file test tests/unit`，本地监听可用时 16 项通过。沙箱禁止监听临时端口时，两项端点检查无法启动。
- `apps/front-client` 的 `bun run typecheck`、`bun run lint`、`bun run format:check`、`bun run build`、`bun run test` 通过。四个初始 Playground 反例修复前均失败，最终 97 个浏览器用例通过，先前的 Select 受控状态切换警告消失。
- 未采集行覆盖率，未运行管理前端全套浏览器测试、真实供应商验收或生产压测。已有[交付与分片审查](2026-12-13-delivery-review.md)记录其他账务风险和独立证据。
