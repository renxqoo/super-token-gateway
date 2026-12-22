# Super Token Gateway v6 — Formula & Multi-Resource Pricing Specification (V11)

## 1. Background & Objectives

Current v6 pricing relies on fixed dimension tables (`rates`, `cliff`, `progressive`, `matrix`, `quantizers`) rendered as a single expansive form. While precise and fast for standard linear token tariffs, it has three commercial limitations:

1. **Form & maintenance overhead**: Most models only need 2–3 core rates or a simple markup over supplier cost, yet operators must navigate dozens of fields and maintain `SUPPLIER` and `CUSTOMER` tables separately.
2. **Multi-resource expressiveness**: Modern AI resources span 6 invocation families (LLM text/reasoning/caching, image matrix/megapixel/steps/tokens, async video duration×resolution×audio×step, audio char/duration with minimums, retrieval/OCR pages/documents, and Agent hosted tools / custom upstream metrics) across 4 lifecycles (A: deterministic pre-known, B: bounded variable output, C: async long-running jobs, D: extensible streaming sessions).
3. **Extensibility without core redeploys**: Adding a new vendor-specific request/response metric (e.g. `steps`, `megapixels`, `compute_seconds`) should not require modifying 5 workspace packages.

### Hard Constraints

- **Zero new SQL migrations**: All formula metadata persists inside existing `price_versions.pricing_spec` (`JSONB`) and async calibration records persist inside existing `async_tasks.result_json` (`JSONB`). `packages/db/src/migrations/manifest.json` stays at 2 migrations.
- **Exact rational arithmetic (zero IEEE-754 drift)**: Formula compilation and evaluation run purely on `BigInt` `ExactRational` in `@gateway/kernel`, scaling currency major units by `10^decimals` and rounding `ceil` to integer `atoms`.
- **Financial conservation (I1–I6 = 0 drift)**: Every synchronous settlement, partial calibration refund, and calibration delta surcharge must satisfy all 6 invariants in `auditBillingConservation`.
- **Zero hot-path regression**: Legacy structured rate cards keep the zero-allocation `FastLinearPlan` path; formula cards compile once on `compileSnapshot` and evaluate immutable ASTs with zero dynamic `eval`/`Function`.
- **Code hygiene**: Zero code comments, zero `any`, every non-generated `.ts`/`.tsx` file `<= 800` lines, 100% Admin/Client API route coverage, OpenAPI checked.

---

## 2. Three-Layer Architecture

### Layer 1: Normalized Metering Facts (`packages/ai`)

Expose production-consumed pure helpers from `@gateway/ai`:

1. **`extractRequestPricingMetrics(operation, body)`**:
   Extracts standard pre-known request metrics as exact non-negative numeric strings:
   - `n` (candidate/item count, default `"1"`)
   - `width`, `height` (parsed from explicit `width`/`height` or `size: "1024x1024"`)
   - `megapixels` (exact rational decimal/fraction derived from `width * height / 1_048_576`, `"0"` when dimensions absent)
   - `steps` (diffusion / inference steps, `"0"` when absent)
   - `documents` (length of `documents` array for rerank, `"0"` when absent)
   - `fps` (video frame rate, `"0"` when absent)
   - `seconds` (parsed from `seconds` / `duration`, `"0"` when absent)
2. **`extractCustomMetrics(payload, extractors, source)`**:
   Evaluates safe dot-path `custom_extractors` (`source: "request" | "response"`, max 6 segments, forbids `__proto__`/`constructor`/`prototype`) against request or upstream response JSON payloads, returning `Record<string, string>` of non-negative decimal quantities (falling back to `default_value ?? "0"`).

### Layer 2: Exact Formula DSL & Reservation Engine (`packages/kernel`)

#### 2.1 Schema (`price_versions.pricing_spec.formula`)

```ts
export type FormulaCustomExtractor = {
  readonly name: string; // ^[a-z][a-z0-9_]{0,31}$
  readonly source: "request" | "response";
  readonly path: string; // safe dot path, <= 6 segments
  readonly default_value?: string;
  readonly ceiling?: string; // required when source === "response"
};

export type FormulaDisplaySummary = {
  readonly prompt?: string;
  readonly completion?: string;
  readonly unit_label?: string;
};

export type FormulaSpec = {
  readonly version: 1;
  readonly mode: "expression" | "cost_plus";
  readonly expr: string;
  readonly reserve_expr?: string;
  readonly custom_extractors?: readonly FormulaCustomExtractor[];
  readonly display_summary?: FormulaDisplaySummary;
  readonly async_calibrate?: boolean;
};
```

#### 2.2 DSL Specification

- **Statements**: Multi-line or `;`-separated. Assignment `<ident> = <expr>` binds an immutable local variable and records a named term for bill breakdown when numeric. The final expression (or final assignment to `total`) is the formula result in the card's currency major units (e.g. USD, CNY, POINTS).
- **Resource limits**: Max 4,096 chars, max 32 statements, max 256 AST nodes, max nesting depth 24.
- **Literals**: Exact decimals with optional `K` (`* 1_000`) / `M` (`* 1_000_000`) suffix, single/double-quoted strings, `true`/`false`.
- **Variables**:
  - All 25 standard `Dimension`s + `reasoning_tokens`
  - `req.n`, `req.width`, `req.height`, `req.megapixels`, `req.steps`, `req.documents`, `req.fps`, `req.seconds`, `req.est_input_tokens`, `req.output_bound`
  - `attrs.<key>` (string/number/boolean request attributes)
  - `ctx.operation`, `ctx.service_tier`, `ctx.execution_mode`, `ctx.model`
  - `custom.<name>` (must be declared in `custom_extractors`)
  - `supplier_cost` (allowed ONLY on `side === "CUSTOMER"` cards; anchored to the model's **baseline `SUPPLIER` rate card** converted into the customer card's currency via active FX — stable across channel failover)
- **Operators & Functions**:
  - `+`, `-`, `*`, `/` (divisor MUST be statically positive constant), unary `+`/`-`/`!`
  - Comparisons `==`, `!=`, `<`, `<=`, `>`, `>=`; logical `&&`, `||`; ternary `cond ? a : b`
  - Pure functions: `min(...)`, `max(...)`, `clamp(x, lo, hi)`, `ceil(x)`, `floor(x)`, `ceil_step(x, step)` (`step` positive constant), `if(cond, a, b)`, `in(val, v1, v2, ...)`
- **Static Type Checking**: Rejects mixed-type arithmetic, non-boolean conditions, unknown variables/functions, variable/zero division, `supplier_cost` on `SUPPLIER` cards, and undeclared `custom.*` names at compile time.

#### 2.3 Automatic Interval Upper-Bound Reservation & Save-Time Guardrails

1. **Interval Arithmetic**:
   - Known request inputs (`req.*`, `attrs.*`, `ctx.*`, `request`-sourced `custom.*`, `images`, `characters`, explicit `video_seconds`) collapse to point intervals `[v, v]` → Type A deterministic resources reserve the exact cost with 0 over-hold.
   - Text input dimensions enumerate simplex corners (`estIn` assigned to each referenced input/cache dimension) so standard text formulas produce exact non-inflated bounds.
   - `output_tokens` uses `[0, outputBound]` for safe upper-bound subtraction while evaluating positive output paths tightly at `outputBound`.
   - `response`-sourced `custom.<name>` uses `[0, ceiling]`.
   - `if(cond, a, b)` prunes cleanly when `cond` is definite (`[true]` or `[false]`) and takes `[min(a.lo, b.lo), max(a.hi, b.hi)]` when ambiguous.
   - `supplier_cost` evaluates the baseline `SUPPLIER` card's reservation upper bound in customer currency as `[0, sup_reserve]`.
   - Optional `reserve_expr` overrides auto-derived reservation when specified.
2. **Save-Time Guardrails (`validateFormulaGuardrails`)**:
   - Evaluates a deterministic probe suite (zero, small, medium, large, model bounds, context cliffs, multimodal combinations, custom extractor extremes).
   - Rejects (`400`) if any probe evaluates `< 0`, if `reserve < actual` on any probe, or if `reserve(outputBound)` decreases as `outputBound` increases.
   - Triggers existing `422 negative_margin` guardrail on `CUSTOMER` cards if any comparable probe has negative gross margin vs baseline `SUPPLIER` (unless `allow_negative_margin: true`).

### Layer 3: Billing Calibration & Admin UX (`packages/billing`, `apps/gateway`, `apps/console-api`, `apps/front-admin`)

1. **Async Task Final-State Calibration (`packages/billing/src/async-task-calibration.ts`)**:
   - When an async task (`videos` / `batches`) reaches `SUCCEEDED` and the active pricing card has `formula.async_calibrate === true`:
     - Re-evaluates actual cost using actual terminal response metrics (`seconds`/`duration`/`resolution`/`usage`/`custom.*`).
     - Locks `async_tasks` row `FOR UPDATE`; idempotent via `result_json.billing_calibration`.
     - `actual < initial`: issues partial refund via `refundUsageChargeInTx` (`idempotencyKey = "async_calibrate_refund:" + taskId`), syncs Redis.
     - `actual > initial`: inserts delta `usage_charges` row + 3-tier waterfall deduction + `USAGE_BATCH` `wallet_transactions` (`idempotencyKey = "async_calibrate_charge:" + taskId`) + key/member spend update, syncs Redis.
     - `actual === initial`: records `status: "EXACT"` in `result_json.billing_calibration`.
     - `FAILED` (`UPSTREAM_SYSTEM`): retains full automatic refund of the unrefunded amount.
2. **Public `/v1/models` Pricing Summary**:
   - For formula cards: uses `formula.display_summary.prompt` / `completion` when provided; otherwise derives equivalent per-token display rates via 1M-token marginal probes (`[1M in, 0 out] - [0, 0]` and `[0 in, 1M out] - [0, 0]`).
3. **Admin API & UI**:
   - New read-only preview endpoint: `POST /admin/v1/pricing/formula/preview` (compiles formula, checks guardrails, returns named term breakdowns, reservation quotes, and margin vs baseline supplier across custom + default probes).
   - Redesigned `PricingVersionDialog` with 3 clean modes:
     - **简单模式**：only core fields for selected operation + dynamic **「+ 添加计费项」** + one-click **「转为公式」**.
     - **成本加成模式**：markup multiplier + optional fixed fee + optional min charge + async calibration toggle.
     - **公式模式**：DSL editor + variable quick-insert chips + multi-resource templates + custom extractors editor + optional `reserve_expr` + `/v1/models` display summary + live preview sandbox.

---

## 3. Deterministic Quantitative Acceptance Matrix (V11-1 .. V11-12)

| ID         | Target Capability                                                                          | Quantitative Deterministic Acceptance Criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **V11-1**  | Exact Rational Formula DSL & Safety                                                        | `input_tokens * 0.30 / 1M + output_tokens * 1.20 / 1M` on `(123456, 7890)` yields exact `ceil((123456*0.30/1e6 + 7890*1.20/1e6)*1e9) = 46_504_800` atoms (0 drift vs rational hand calc); named terms (`in_cost`, `out_cost`) match component breakdown sum; static validator rejects `1 / input_tokens`, `if(123, 1, 2)`, undeclared `custom.foo`, `supplier_cost` on `SUPPLIER`, and `> 256` AST nodes with `400`.                                                                                                                                                                                              |
| **V11-2**  | Multi-Resource Formulas (Image Megapixels/Steps, Video Compound, Audio Step, Base+Overage) | Exact atom equality across 4 resource formulas: (1) Image `ceil(req.megapixels) * req.steps * 0.001` at `1024x2048, steps=25` = `2 * 25 * 1_000_000 = 50_000_000` atoms; (2) Video `ceil_step(video_seconds, 5) * (attrs.resolution == "1080p" ? 0.08 : 0.05) * (attrs.has_audio ? 1.5 : 1)` at `7s, 1080p, audio=true` = `10 * 0.08 * 1.5 = 1.20 USD = 1_200_000_000` atoms; (3) Audio STT `max(15, ceil_step(audio_seconds, 1)) * 0.0001` at `6s` = `1_500_000` atoms; (4) Base+overage `0.005 + max(0, output_tokens - 1000) * 1.20 / 1M` at `out=500` → `5_000_000` atoms, at `out=3000` → `7_400_000` atoms. |
| **V11-3**  | Context Cliff & Multi-Branch Formula + Modifier & FX Composition                           | Context cliff formula `ctx = input_tokens + cached_input_tokens; total = if(ctx > 128K, input_tokens * 0.60 / 1M + output_tokens * 2.40 / 1M, input_tokens * 0.30 / 1M + output_tokens * 1.20 / 1M)` switches cleanly at `128_000` vs `128_001`; combined with 0.5x off-peak modifier and `USD->CNY = 7.25` FX matches exact rational hand calculation to 1 atom.                                                                                                                                                                                                                                                 |
| **V11-4**  | Automatic Interval Reservation & Low-Balance Output Clamping                               | Deterministic video/image formula reserves exact cost (`reserve === actual`, 0 over-hold); text+cache formula reserves `max(input_rate, cache_rate)*estIn + out_rate*outputBound` without over-multiplying; base+overage formula under tight balance clamps `outputBound` via binary search so `clamped.maxEstAtoms <= availableBudget` and `outputBound + 1` exceeds budget.                                                                                                                                                                                                                                     |
| **V11-5**  | Optional `reserve_expr` & Save-Time Guardrails                                             | Negative formula (`-0.01`) rejected with `400`; under-reserving `reserve_expr` (`0.0001` when probe actual is `0.05`) rejected with `400`; non-monotone `reserve_expr` rejected with `400`; valid explicit `reserve_expr` overrides auto bound and passes all probes.                                                                                                                                                                                                                                                                                                                                             |
| **V11-6**  | Baseline `supplier_cost` Cost-Plus & Failover Stability                                    | `CUSTOMER` card `mode: "cost_plus"`, `expr: "supplier_cost * 1.20 + 0.0001"` on model with baseline USD supplier (`1.00 / 4.00` per 1M) and CNY org (`USD->CNY = 7.25`) charges exact `ceil((supUsd * 1.20 + 0.0001) * 7.25 * 10^9)` regardless of whether primary channel (1.0x cost) or fallback channel (0.8x discounted `cost_multiplier_bps=8000`) handled the request; `usage_charges.supplier_cost_usd_atoms` reflects actual channel 0.8x cost.                                                                                                                                                           |
| **V11-7**  | Custom Metering Extractors (`custom.*`) End-to-End                                         | Model with `custom_extractors: [{ name: "compute_sec", source: "response", path: "usage.compute_seconds", ceiling: "600" }, { name: "quality_level", source: "request", path: "extra_quality", default_value: "1" }]` and formula `custom.compute_sec * custom.quality_level * 0.01`: Gateway reserves `600 * quality_level * 0.01`, settles exact upstream `usage.compute_seconds = 12` → `12 * 2 * 0.01 = 0.24 USD = 240_000_000` atoms, releases hold with I1–I6 = 0 drift.                                                                                                                                    |
| **V11-8**  | Async Task Final-State Calibration (Partial Refund, Surcharge, Exact, Idempotency)         | Video task with `async_calibrate: true`, formula `ceil_step(video_seconds, 1) * 0.10`: (a) submitted `10s` (`\$1.00`), completed `6s` (`\$0.60`) → auto partial refund `\$0.40`, `usage_charges.refunded_atoms = 400_000_000`; (b) submitted `5s` (`\$0.50`), completed `8s` (`\$0.80`) → auto delta surcharge `\$0.30` via new adjustment charge + `USAGE_BATCH`; (c) 10x concurrent terminal polls apply calibration **exact 1 time**; (d) `auditBillingConservation` reports `I1..I6 = 0` drift across PG + Redis.                                                                                             |
| **V11-9**  | Negative Margin 422 Guardrail on Formula & Cost-Plus Cards                                 | Publishing `CUSTOMER` formula `supplier_cost * 0.80` (or fixed formula below supplier) without `allow_negative_margin` returns `422` with `code: "negative_margin"`; retrying with `allow_negative_margin: true` returns `201`.                                                                                                                                                                                                                                                                                                                                                                                   |
| **V11-10** | Public `/v1/models` Display Summary & Probe Fallback                                       | Formula card with explicit `display_summary: { prompt: "0.35", completion: "1.40" }` exposes exact `"0.00000035"` / `"0.0000014"`; formula card without `display_summary` derives exact marginal per-token display rates from 1M probes; non-token video/image formula gracefully omits token rates without error.                                                                                                                                                                                                                                                                                                |
| **V11-11** | Console Formula Preview API & Simulator Parity                                             | `POST /admin/v1/pricing/formula/preview` returns compile status, variable list, guardrail checks, named term breakdowns, reservation quotes, and margin vs supplier with **0 atoms drift** compared to live Gateway `POST /v1/chat/completions` settlement.                                                                                                                                                                                                                                                                                                                                                       |
| **V11-12** | Admin UI 3-Mode Flow & Full Gate Verification                                              | Vitest browser tests verify: Simple mode dynamic "+ 添加计费项" & one-click "转为公式"; Cost-Plus mode preview & submit; Formula mode live preview sandbox, custom extractor row, guardrail error display, and submit; full repo `check`, `lint`, `fmt:check`, `openapi:check`, `test`, `test:compatibility`, `test:integration`, front-admin & front-client `typecheck`/`lint`/`test`/`build`, and AST audit (`0` comments, `0` `any`, `<= 800` lines).                                                                                                                                                          |
