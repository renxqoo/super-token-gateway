import { type PricingSide } from '@gateway/kernel'
import { type PricingOperation } from '@/api/pricing'

export const FORMULA_SYNTAX_RULES: readonly string[] = [
  '最终返回非负数值，单位为当前币种主单位（如 CNY 元 / USD 美元 / POINTS 积分）。',
  '支持多行局部变量（用换行或分号 ; 分隔），变量名小写字母开头且不可重复赋值；裸表达式仅允许出现在最后一行。',
  '数值支持整数、小数、K/M 后缀（128K、1M）及科学计数法（1e6、2.5e-4，指数范围 [-18, 18]），底层全部按 BigInt 精确有理数求值。',
  '除号 / 的右操作数与 ceil_step(x, step) 的步长必须是正数常量，禁止除以变量。',
  '请求级指标必须带 req. 前缀（req.megapixels、req.steps、req.documents、req.fps、req.width、req.height、req.n）；自定义字段必须先在提取器声明并用 custom.<name> 引用。',
  '仅支持 8 个内置函数：if(cond, a, b)、in(val, opt1, ...)、min(...)、max(...)、clamp(x, lo, hi)、ceil(x)、floor(x)、ceil_step(x, step)；也支持三元 cond ? a : b。',
]

export function buildFormulaAiPrompt(input: {
  operation: PricingOperation
  side: PricingSide
  currency: string
  symbol: string
  currentExpr?: string
  requirement: string
}): string {
  const requirement =
    input.requirement.trim() ||
    '（请在此粘贴上游官方定价表或描述你的计费规则，例如阶梯价、缓存折扣、分辨率倍率等）'
  const lines = [
    '请把下面的模型定价需求翻译为 Super Token Gateway 的「精确有理数定价公式 DSL」。',
    '',
    '## 目标上下文',
    `- 适用操作：${input.operation}`,
    `- 定价侧别：${input.side}${input.side === 'SUPPLIER' ? '（禁止引用 supplier_cost）' : '（允许引用 supplier_cost 表示模型基准上游成本）'}`,
    `- 计价币种：${input.currency}（${input.symbol}，公式最终结果直接返回该币种主单位金额）`,
    '',
    '## 严格语法规范（不可违背）',
    '1. 语句由换行或分号 `;` 分隔；可先写多条局部变量赋值 `var_name = expr;`（小写 snake_case，不可重复赋值），最后一行返回最终非负金额。',
    '2. 数值字面量支持小数、K/M 后缀（如 `128K`、`1M`）和科学计数法（如 `1e6`、`2.5e-4`）。',
    '3. 运算符：`+` `-` `*` `/`、`==` `!=` `<` `<=` `>` `>=`、`&&` `||` `!`、三元 `cond ? a : b`。强类型：比较与分支两侧必须同类型。',
    '4. 强安全约束：除号 `/` 右侧必须是正数常量（禁止除以变量）；`ceil_step(x, step)` 的 `step` 必须是正数常量；禁止循环、对象、数组或未声明变量。',
    '5. 仅允许以下 8 个内置函数：`if(cond, a, b)`、`in(val, opt1, ...)`、`min(a, b, ...)`、`max(a, b, ...)`、`clamp(x, lo, hi)`、`ceil(x)`、`floor(x)`、`ceil_step(x, step)`。不要使用 `tier()`、`progressive()`、`Math.*` 等未定义函数。',
    '6. 可用变量：',
    '   - 计量维度（裸写）：`input_tokens`, `output_tokens`, `cached_input_tokens`, `reasoning_tokens`, `cache_write_5m_tokens`, `cache_write_1h_tokens`, `cache_write_12h_tokens`, `image_input_tokens`, `image_output_tokens`, `audio_input_tokens`, `audio_output_tokens`, `video_input_tokens`, `images`, `video_seconds`, `audio_seconds`, `characters`, `requests`, `search_units`, `pages`, `web_search_calls`, `code_interpreter_sessions`, `file_search_calls`。',
    '   - 请求指标（必须带 `req.` 前缀）：`req.megapixels`, `req.width`, `req.height`, `req.steps`, `req.documents`, `req.fps`, `req.seconds`, `req.n`, `req.est_input_tokens`, `req.output_bound`。',
    '   - 请求属性：`attrs.resolution`, `attrs.size`, `attrs.quality`, `attrs.mode`（字符串），`attrs.has_audio`, `attrs.hd`, `attrs.enable_thinking`（布尔）。',
    '   - 上下文：`ctx.operation`, `ctx.model`, `ctx.service_tier`, `ctx.execution_mode`。',
    '   - 自定义提取器：`custom.<name>`（若使用，请同步列出需要配置的 `name` / `source(request|response)` / `path` / `default_value` / `ceiling`）。',
    '',
    '## 示例',
    '- 长上下文跳档：',
    '  ctx_in = input_tokens + cached_input_tokens;',
    '  in_rate = if(ctx_in > 128K, 3.0, 1.5);',
    '  out_rate = if(ctx_in > 128K, 12.0, 6.0);',
    '  input_tokens / 1e6 * in_rate + output_tokens / 1e6 * out_rate',
    '- 像素面积计费：',
    '  mp = ceil(max(1, req.megapixels));',
    '  mp * max(1, images) * if(attrs.quality == "hd", 0.08, 0.04)',
    '',
    '## 我的定价需求',
    requirement,
    ...(input.currentExpr?.trim()
      ? ['', '## 当前已有公式（可在此基础上修改）', input.currentExpr.trim()]
      : []),
    '',
    '## 输出要求',
    '1. 先直接给出可直接粘贴到「定价公式表达式」框里的纯公式代码块（不含注释）。',
    '2. 若使用了 `custom.*`，再单独给出提取器配置清单；否则说明无需自定义提取器。',
    '3. 用 2–3 组具体算例验证结果金额。',
  ]
  return lines.join('\n')
}
