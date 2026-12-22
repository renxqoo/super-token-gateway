# Super Token Gateway v6 — Full-Durability Verification & Business Parity Acceptance Report

This report records the measured verification evidence for **Super Token Gateway v6 (Phase 1–8 Business Parity Complete)** across all seven quantitative acceptance dimensions (**A1–A4**, **B1–B7**, **C1–C6**, **D1–D5**, **E1–E4**, **F1–F6**, and **G1–G8 / V1–V9**) defined in [docs/v6-architecture-and-plan.md](../v6-architecture-and-plan.md) and [docs/v6/06-golden-verification-matrix.md](../v6/06-golden-verification-matrix.md). The machine-readable V9 acceptance artifact is stored in [v6-acceptance-report.json](./v6-acceptance-report.json).

## 1. Reference Environment & Uniform Durability Preconditions

| Property                 | Measured Value                                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Machine                  | Apple M4 (10 CPU cores, 16 GiB RAM)                                                                                                                                                         |
| OS                       | macOS 26.5.2 (Build 25F84)                                                                                                                                                                  |
| Runtime                  | Bun `1.5.0` (Hono `5.x`, TypeScript strict, React)                                                                                                                                          |
| Database                 | PostgreSQL `17.9` (isolated `initdb` cluster per run, schema version `2026122201`)                                                                                                          |
| Cache / Quota            | Redis `8.4.0` (`--save "" --appendonly no`, enabled on all C1–C5 & B6)                                                                                                                      |
| PG Durability Settings   | `fsync=on`, `full_page_writes=on`, `synchronous_commit=on`, `wal_compression=lz4`, `shared_buffers=2GB`, `max_wal_size=4GB`, `max_connections=200`                                          |
| Gateway Runtime Settings | Prebuilt `dist/gateway/main.js`, `REQUEST_LOG_MODE=errors_only`, `DB_MAX_CONNECTIONS=12`, `SETTLEMENT_LANES=4`, `ADAPTIVE_LOW_FLUSH_MS=1`, `ADAPTIVE_HIGH_FLUSH_MS=3`, `BATCH_MAX_SIZE=256` |
| Dual-Node Routing        | `tenant_affinity=1` (C3 and C5)                                                                                                                                                             |
| Upstream Harness         | Dedicated zero-allocation HTTP/1.1 mock upstream (`scripts/bench-prod-mock.ts`, `0 ms` delay for C1–C4, `150 ms` delay for C5)                                                              |

---

## 2. Executive Summary (Dimensions A–G)

| Dimension     | Scope                                                                                  | Target                                                                                                            | Measured Status                                                                                                                   |
| ------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **A (A1–A4)** | 3-minute quickstart, container footprint, 3-subdomain & CSRF isolation                 | `<= 60 s` cold boot, `<= 180 s` first req, `<= 512 MiB` app / `<= 1.0 GiB` full stack, `100%` isolation           | **PASS** (`11.97 s` / `12.03 s`, `68.85 MiB` / `157.66 MiB`, `22/22`)                                                             |
| **B (B1–B7)** | I1–I6 mathematical conservation, anti-overdraft, SIGKILL durability, multi-currency    | `0` atoms drift, `0` duplicates, `0` overdrafts, `100%` recovery                                                  | **PASS** (`86/86` integration + B6 `16/16` holds swept in `5.10 s`, I1–I6 `=== 0`)                                                |
| **C (C1–C6)** | Full-durability latency, throughput, WAL, hotspot skew, 60s soak, O(1) archive drop    | C1 `<= 3.5/8.0 ms`, C2 `>= 15k`, C3 `>= 22k` & `<= 900 B`, C4 `>= 14k` & `<= 50 ms`, C5 `<= 1.25`, C6 `<= 500 ms` | **PASS (6/6)** (`C1 2.67/4.75 ms`, `C2 18,548 RPS`, `C3 27,021 RPS / 836 B`, `C4 17,075 RPS / 44.9 ms`, `C5 1.010`, `C6 90.5 ms`) |
| **D (D1–D5)** | Zero-error client, Agent & OpenRouter/video/subsidy compatibility matrix               | `>= 52` tests, `100% PASS`                                                                                        | **PASS** (`56/56` tests, `555` assertions)                                                                                        |
| **E (E1–E4)** | 28 pure-TS provider presets, OAuth 2.0 anti-hijack, 4 payment adapters, dual frontends | `>= 25` presets, `100%` security/payment/UI checks                                                                | **PASS** (`28` presets, `100/100` front-client, `102/102` front-admin)                                                            |
| **F (F1–F6)** | Codebase slimming, LOC budgets, 2 SQL migrations, static gates, independent reviews    | `<= 165,000` LOC, `<= 2` migrations, `0` comments, `0` warnings, `VERDICT: CLEAN`                                 | **PASS** (`142,267` LOC `-41.27%`, `2` migrations `-98.41%`, `1,557` tests, R1–R4b `CLEAN`)                                       |
| **G (G1–G8)** | Multi-currency FX, multimodal/peak-offpeak pricing, ecosystem, ops, enterprise, V1–V9  | Exact integer/atom golden vectors V1–V9 (`0` drift), `13/13` automated acceptance gates                           | **PASS** (`ALL_PASSED=true` in `v6-acceptance-report.json`, all V1–V9 golden vectors exact)                                       |

---

## 3. Dimension A — 3-Minute Quickstart, Docker Footprint & 3-Subdomain Isolation

Verified against prebuilt multi-stage `Dockerfile`, `docker-compose.yml`, and `infra/Caddyfile` via `scripts/verify-quickstart.ts`:

| Check                                      | Requirement                                                                                                 | Measured Result                                                                                                                                                                                    | Verdict  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **A1. Cold Boot to `/readyz`**             | `<= 60 s` across `api.`, `app.`, `admin.` on fresh volumes                                                  | **`11.97 s`** (`33.91 s` including cold `postgres:17-alpine` pull)                                                                                                                                 | **PASS** |
| **A2. First-Request End-to-End**           | `<= 180 s` via 60s setup wizard through first inference                                                     | **`0.06 s`** wizard + first inference (**`12.03 s`** total from cold boot)                                                                                                                         | **PASS** |
| **A3. Idle Memory Footprint**              | App stack `<= 512 MiB`; full 6-container stack `<= 1.0 GiB`                                                 | App stack **`68.85 MiB`** (`gateway` `20.59` + `console-api` `20.25` + `worker` `17.44` + `caddy` `10.57`); full stack **`157.66 MiB`** (`+ postgres:17-alpine` `84.62` + `redis:7-alpine` `4.19`) | **PASS** |
| **A4. Subdomain, Cookie & CSRF Isolation** | `100%` rejection of cross-subdomain routes, cross-audience cookies, and invalid `Origin` / `Sec-Fetch-Site` | **`22/22`** Caddy & Console isolation checks (`100%` rejection)                                                                                                                                    | **PASS** |

---

## 4. Dimension B — Billing Conservation & Anti-Free-Riding Adversarial Tests

All billing and business-parity integration tests (`bun run test:integration` — **86/86 PASS** across 15 files, `2,684` assertions) and the live `SIGKILL` crash drill (`bun run test:durability`) run against real PostgreSQL 17 and real Redis 8.4 and assert `auditBillingConservation(db, quotaGuard)` with **I1–I6 === 0**:

| Check                                                    | Suite / Entrypoint                                                               | Key Measured Evidence                                                                                                                                                                                                                                                  | Verdict  |
| -------------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **B1. Six Invariants (I1–I6)**                           | Built into all integration, durability, and C1–C6 benchmarks                     | `i1=0`, `i2=0`, `i3=0`, `i4_charge=0`, `i4_refund=0`, `i4_dup=0`, `i5=0`, `i6_redis_drift=0`, `i6_reserved=0`, `i6_holds=0`, `i6_key_spend_drift=0`                                                                                                                    | **PASS** |
| **B2. Micro-Balance Concurrency Overdraft Defense**      | `tests/integration/v6-billing-consistency.test.ts`                               | 100 concurrent 128K-context requests on `$0.01` USD and `10 POINTS` balances: **`0`** overdrafts, `100%` HTTP `402`                                                                                                                                                    | **PASS** |
| **B3. Capped Key Concurrency & UTC Rollover**            | `tests/integration/v6-billing-consistency.test.ts`                               | 200 concurrent requests against `$1.00` / `1,000 POINTS` `DAILY` caps with upstream `max_tokens` clamping and UTC midnight window binding: **`0`** overspend                                                                                                           | **PASS** |
| **B4. Interleaved Settlement & Topup/Refund/Expiry**     | `tests/integration/v6-billing-consistency.test.ts`                               | 100 concurrent settlements interleaved with 20 concurrent wallet mutations: **`0`** deadlocks, **`0`** `balance_version` regressions, `0` Redis↔PG drift                                                                                                               | **PASS** |
| **B5. Payment/Redeem/Referral Idempotency & Chargeback** | `tests/integration/v6-payments-and-growth.test.ts`                               | 50-way webhook replay, 50-way redeem claim, 20-way referral trigger: exact **`1`** credit; **`100%`** self-referral rejection; cross-org chargeback clawback **`0`** deadlocks                                                                                         | **PASS** |
| **B6. Live `SIGKILL` Recovery & Anti-Free-Riding**       | `scripts/verify-durability.ts`                                                   | `16/16` in-flight holds (`24,744,000` USD + `24,768,000` POINTS reserved) swept in **`5,099 ms`** after `SIGKILL`; client mid-stream abort after `618 B` settled `39` output tokens (`507,000` atoms); post-recovery `0` orphan holds, `0` rollup drift, I1–I6 `=== 0` | **PASS** |
| **B7. Dynamic Multi-Currency Isolation & Gross Margin**  | `tests/integration/v6-dual-currency.test.ts`, `v6-multicurrency-pricing.test.ts` | Mixed `CNY` + `USD` + `POINTS` + custom `EUR` workloads: zero-tx currency switch allowed, post-tx mutation rejected by DB trigger; `usage_daily_rollups` revenue & USD gross margin drift **`=== 0`**                                                                  | **PASS** |

---

## 5. Dimension C — Full-Durability Performance, Throughput, WAL & Archive Drop (`C1–C6`)

Measured in a single clean end-to-end execution of `bun scripts/verify-v6-acceptance.ts --with-bench` (which runs `bun run bench:prod`) against isolated PostgreSQL `17.9` (`fsync=on`, `full_page_writes=on`, `synchronous_commit=on`, `wal_compression=lz4`, schema `2026122201`) and isolated Redis `8.4.0`:

### 5.1 Scenario Summary Table

| Scenario                                         | Topology & Load                                                                                                                                     | Hard Target                                                                                               | Measured Result                                                                                                                                                                                                                              | I1–I6 Drift | Verdict  |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------- |
| **C1. Low-Concurrency Latency**                  | 1x `gateway` + Redis, 32 orgs @ 32 conc (5s, 0ms upstream)                                                                                          | P50 `<= 3.50 ms`, P99 `<= 8.00 ms`, `errors = 0`                                                          | P50 **`2.671 ms`**, P95 **`3.606 ms`**, P99 **`4.748 ms`**, `11,316.18 RPS`, `56,609` settled, `errors = 0`                                                                                                                                  | `0`         | **PASS** |
| **C2. Single-Node Peak Throughput & WAL**        | 1x `gateway` + Redis, 32 orgs @ 1,024 conc (5s, 0ms upstream)                                                                                       | RPS `>= 15,000`, WAL `<= 900 B/req`, `errors = 0`                                                         | **`18,548.03 RPS`** (+23.7%), P50 `54.845 ms`, P99 `72.031 ms`, WAL **`834.13 B/req`** (-7.3%), `93,388` settled, `errors = 0`                                                                                                               | `0`         | **PASS** |
| **C3. Dual-Node Horizontal Scaling**             | 2x `gateway` + Redis (`tenant_affinity=1`), 32 orgs @ 1,024 conc (5s, 0ms upstream)                                                                 | RPS `>= 22,000`, WAL `<= 900 B/req`, `errors = 0`                                                         | **`27,020.79 RPS`** (+22.8%, `1.46x` scale), P50 `37.703 ms`, P99 `52.415 ms`, WAL **`836.22 B/req`** (-7.1%), `135,774` settled, `errors = 0`                                                                                               | `0`         | **PASS** |
| **C4. Capped Keys + Hotspot Skew**               | 1x `gateway` + Redis, 100 `DAILY`-capped keys + `25.19%` 2-hotspot skew @ 512 conc (5s)                                                             | RPS `>= 14,000`, P99 `<= 50.0 ms`, WAL `<= 1,100 B/req`, `errors = 0`                                     | **`17,074.51 RPS`** (+22.0%), P50 `29.828 ms`, P99 **`44.920 ms`**, WAL **`995.68 B/req`**, `85,636` settled, `errors = 0`                                                                                                                   | `0`         | **PASS** |
| **C5. 60s Commercial High-Concurrency Soak**     | 2x `gateway` + `worker` + Redis (`tenant_affinity=1`), 100 `DAILY`-capped keys + `25.09%` 2-hotspot skew + `150 ms` upstream @ **2,048 conc** (60s) | `errors = 0`, `duplicates = 0`, `tail_drift_ratio <= 1.25`, I1–I6 `=== 0`                                 | **`12,694.11 RPS`**, **`763,768`** settled, P50 `159.253 ms`, P99 `187.373 ms` (`0–30s: 186.238 ms`, `30–60s: 188.052 ms`), **`tail_drift_ratio = 1.0097`**, `errors = 0`, `duplicates = 0`, `rollup_drift_atoms = 0`                        | `0`         | **PASS** |
| **C6. O(1) Cold-Month Partition Archive & Drop** | `100,000` rows (`50,000 USD` + `50,000 POINTS`) in cold partition `2026-10`                                                                         | `DETACH + DROP <= 500 ms`, `100%` tampered manifest rejection, post-drop I4 `=== 0`, rollup drift `=== 0` | `dropArchivedUsageChargesMonth` total **`183.29 ms`** (file verify `92.79 ms` + SQL `DETACH + DROP` **`90.50 ms`**); export `4,369.56 ms`; **`3/3 (100%)`** tampered manifests rejected; post-drop I4 `=== 0`, rollup cost/row drift `=== 0` | `0`         | **PASS** |

### 5.2 Key Phase 6–8 Zero-Regression Engineering Controls

- **Zero-Staleness `WeakMap<CompiledRatingPlan>` + Bit-Exact `FastLinearPlan`**: Memoizes compiled pricing snapshots per immutable plan identity (honoring exact `effective_from`/`effective_to` millisecond transitions, minute-level IANA `time_windows`, and targeted org/group/channel modifiers) and compiles eligible linear `PROVIDER_USAGE` cards to common-denominator integer BigInt arithmetic (`100%` bit-exact equivalence verified against the full rational engine across fractional FX and charge bounds).
- **3 B-Tree + 1 BRIN Hot-Partition Discipline**: Kept `public.usage_charges` strictly at 3 B-tree + 1 BRIN(`commit_xid`) indexes and regex `CHECK` currency guards (eliminating random `response_id` B-tree FPIs and hot-path PG `FOR KEY SHARE` MultiXact contention on `public.currencies`), holding C3 WAL at **`836.22 B/req`** (`<= 900 B/req`) with full `pricing_snapshot` JSONB and `response_id` persisted.
- **Shared Hold-Renewal Registry**: Replaced per-request `setInterval`/`clearInterval` timer creation with a `WeakMap<QuotaGuard, SharedHoldRenewer>` registry, eliminating 17k/s timer churn while keeping `worker_orphan_holds_swept = 0` over 763,768 requests in C5.

---

## 6. Dimension D — Client, Agent & Ecosystem Zero-Error Compatibility Matrix (`D1–D5`)

Executed via `bun run test:compatibility` (**56/56 PASS**, `555` assertions, `0` failures):

| Sub-Matrix                                                         | Test File                                                 | Required Minimum | Measured Result                                                                                                                                                                                                                                                   | Verdict  |
| ------------------------------------------------------------------ | --------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **D1. Claude Code (Anthropic Messages)**                           | `tests/compatibility/claude-code.test.ts`                 | `>= 12` tests    | **`13/13 PASS`** (unary/stream, 5m & 1h prompt caching, extended thinking + `signature`, streaming tool use, `count_tokens`, `anthropic-beta` filtering, cross-protocol OpenAI translation, 400/422 error fidelity)                                               | **PASS** |
| **D2. Codex (OpenAI Responses)**                                   | `tests/compatibility/codex-responses.test.ts`             | `>= 8` tests     | **`9/9 PASS`** (complete SSE lifecycle, reasoning items + `encrypted_content`, streaming `function_call`, multi-turn `function_call_output`, strict JSON Schema structured outputs, `input_tokens`, cross-protocol Anthropic translation, 400/422 error fidelity) | **PASS** |
| **D3. Cursor / Cline / OpenAI Chat**                               | `tests/compatibility/cursor-chat.test.ts`                 | `>= 10` tests    | **`11/11 PASS`** (unary/stream with `include_usage`, multi-tool index alignment, 400/422 preservation, OpenRouter `models[]` fallback, `:floor`/`:nitro` suffixes, `provider.order` + `zdr`, cross-protocol Anthropic translation, `max_tokens` budget clamping)  | **PASS** |
| **D4. Gemini, Multimodal & Lossless Failover**                     | `tests/compatibility/gemini-multimodal-failover.test.ts`  | `>= 12` tests    | **`12/12 PASS`** (unary/SSE `generateContent`, `countTokens`, tool calls, `x-goog-api-key`/`?key=`, embeddings, image generation, pre-first-byte key & channel failover, post-first-byte client abort & stream truncation anti-free-riding with I1–I6 `=== 0`)    | **PASS** |
| **D5. OpenRouter Ecosystem, Async Video, Subsidy & Member Quotas** | `tests/compatibility/openrouter-ecosystem-parity.test.ts` | `>= 10` tests    | **`11/11 PASS`** (`/v1/key`, `/v1/auth/key`, `/v1/credits`, `/v1/generation`, `/v1/generations/:id`, `/v1/models/:id/endpoints`, async video task create/poll/cancel + deterministic auto-refund, fallback subsidy cap, member sub-quota enforcement)             | **PASS** |

---

## 7. Dimension E — Providers, OAuth Security, Commercialization & Dual Frontends

| Check                                               | Measured Evidence                                                                                                                                                                                                                                                                                                                                                      | Verdict  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **E1. Built-in Pure-TS Provider Presets & Routing** | **`28`** built-in presets, SSRF-safe channel probe / batch model discovery / upstream balance probe, 4 routing strategies (`cost`, `latency`, `throughput`, `priority`), 4-layer org routing preferences, multi-key 429 cooldown failover, runtime priority/weight overrides, and community price catalog sync -> `price_versions`                                     | **PASS** |
| **E2. OAuth 2.0 & Account/Session Security**        | GitHub + Google OAuth 2.0 with PKCE, Redis `GETDEL` single-use state + HttpOnly nonce cookie, strict relative `return_to` validation, pre-registration hijack remediation, `__Host-` production cookies, strict `Origin`/`Sec-Fetch-Site` CSRF, `PATCH /auth/me` password change revoking other sessions, `GET/DELETE /auth/sessions` active session kickout           | **PASS** |
| **E3. Payment SPI & Commercial Loop**               | All 4 adapters (**Stripe**, **Alipay RSA2**, **WeChat Pay v3**, **EPay** active `act=order` verification) with dynamic multi-currency FX freezing (`fx_rate_version_id` + `fx_rate_snapshot`), 3-tier deduction, `REFUND`/`CHARGEBACK`/`CHARGE_REFUND` clawbacks, org billing profiles auto-snapshotted on invoices, redeem codes, and cross-currency referral rewards | **PASS** |
| **E4. Dual Frontend Gates**                         | `apps/front-client`: `typecheck`, `eslint`, **`100/100`** Vitest tests, `vite build` (`0` errors, `0` warnings); `apps/front-admin`: `typecheck`, `eslint`, **`102/102`** Vitest tests, `vite build` (`0` errors, `0` warnings); 100% API endpoint coverage parity verified (`admin-api-coverage.test.ts` & `client-api-coverage.test.ts`)                             | **PASS** |

---

## 8. Dimension G — Business Parity Golden Verification Matrix (`V1–V9`)

| Vector Group                                           | Scope & Exact Numerical Assertions                                                                                                                                                                                | Suite / Artifact                                                                                                                                                                     | Verdict  |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| **V1. Multi-Currency & Hetero-Decimal FX**             | `CNY(9)`, `USD(9)`, `POINTS(6)`, custom `EUR(9)`, `JPY(3)`; exact formula `(N/D) * 10^(d_q - d_b)`; zero-tx switch & post-tx lock; FX-frozen payment orders                                                       | `packages/kernel/src/__test__/multicurrency-golden-vectors.test.ts`, `tests/integration/v6-multicurrency-pricing.test.ts`                                                            | **PASS** |
| **V2. Multimodal Pricing Curves**                      | Image matrix `1K/2K/4K`, video `video_seconds` quantizer (`min_units`/`step`), long-context `cliff` (`128K` boundary), `progressive` bands, `min_charge`/`max_charge`, negative-margin guardrail                  | `packages/kernel/src/__test__/multicurrency-golden-vectors.test.ts`, `tests/integration/v6-multicurrency-pricing.test.ts`, `tests/integration/v6-console-pricing-currencies.test.ts` | **PASS** |
| **V3. Peak / Off-Peak & Modifier Stacking**            | Asia/Shanghai `00:30–08:30` `0.5x` window boundary (`00:29:59` vs `00:30:00` vs `08:30:00`), `EXCLUSIVE`/`BEST_FOR_CUSTOMER`/`MULTIPLY` stacking, `org_pricing_overrides` + simulator exact parity                | `packages/kernel/src/__test__/multicurrency-golden-vectors.test.ts`, `tests/integration/v6-multicurrency-pricing.test.ts`, `tests/integration/v6-console-pricing-currencies.test.ts` | **PASS** |
| **V4. Async Video Tasks & Fallback Subsidy**           | Video task create/poll/cancel + deterministic single `CHARGE_REFUND` on `FAILED`/`TIMEOUT`/`CANCELLED`; fallback subsidy absorption + hourly cap + `subsidy_atoms` conservation                                   | `tests/integration/v6-ecosystem-parity.test.ts`, `tests/compatibility/openrouter-ecosystem-parity.test.ts`                                                                           | **PASS** |
| **V5. Enterprise Member Sub-Quotas**                   | 200-way concurrent burst against member cap (`0` overspend, `402 member_allocation_exceeded`), immediate revoke/expiry rejection, zero overhead for non-member keys, I1–I6 `=== 0`                                | `tests/integration/v6-enterprise-parity.test.ts`                                                                                                                                     | **PASS** |
| **V6. OpenRouter Ecosystem & Request Logs**            | 200-way burst on `/v1/key` & `/v1/credits` with Singleflight coalescing (zero staleness), `/v1/generation` sanitized snapshot (`sc` stripped), non-blocking partitioned `inference_request_logs`                  | `tests/integration/v6-ecosystem-parity.test.ts`, `apps/gateway/src/__test__/r4-security-regressions.test.ts`                                                                         | **PASS** |
| **V7. Ops Probes, Batch Onboarding, Alerts & Monitor** | SSRF-safe channel probe/discovery/balance probe, batch model onboarding, global logs/charges/CSV/keys, 4-layer org routing prefs, SMTP alerts + cooldown, anomaly usage monitor, billing profiles, org audit logs | `tests/integration/v6-ops-health-onboarding.test.ts`, `tests/integration/v6-enterprise-parity.test.ts`                                                                               | **PASS** |
| **V8. Account Security & R4 Adversarial Regressions**  | Password change revoking sibling sessions, active session kickout, 9 real PG+Redis R4 security regressions (`C1–C2`, `H1–H4`, `M1–M4`, `L1–L4`)                                                                   | `tests/integration/v6-enterprise-parity.test.ts`, `tests/integration/v6-r4-security-regressions.test.ts`                                                                             | **PASS** |
| **V9. One-Command Deterministic Acceptance Report**    | `bun scripts/verify-v6-acceptance.ts --with-bench` -> `13/13 PASS`, `ALL_PASSED=true`, `142,267 <= 165,000` LOC                                                                                                   | [v6-acceptance-report.json](./v6-acceptance-report.json)                                                                                                                             | **PASS** |

---

## 9. Dimension F — Codebase Slimming & Engineering Quality Gates

Measured via `bun scripts/count-loc.ts` (non-test `.ts`/`.tsx`/`.sql`/`.rs` across `apps/`, `packages/`, `native/`):

| Gate                                      |                  Baseline (`main@87867fb7`) |                              Hard Budget |                                                                                                                                                                                                                             Measured v6 |         Delta | Verdict  |
| ----------------------------------------- | ------------------------------------------: | ---------------------------------------: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | ------------: | -------- |
| **F1. Total Non-Test LOC**                |                                   `242,228` |                             `<= 165,000` |                                                                                                                                                                                                             **`142,267`** (`662` files) | **`-41.27%`** | **PASS** |
| **F2a. `packages/db + packages/billing`** |                `37,097` (`packages/ledger`) |                              `<= 12,000` |                                                                                                                                                                                              **`10,896`** (`6,079 + 4,817`, `30` files) | **`-70.63%`** | **PASS** |
| **F2b. `packages/payments`**              |                                           — |                               `<= 3,000` |                                                                                                                                                                                                                **`2,775`** (`14` files) | within budget | **PASS** |
| **F3. Database Migrations**               |              `126` (`84` GW + `42` Console) |                                   `<= 2` |                                                                                                                                                                        **`2`** (`0001_v6_baseline.sql` + `0002_v6_business_parity.sql`) | **`-98.41%`** | **PASS** |
| **F4. Native & Ops CLI Removals**         | `native/` 6 files, `apps/ops-cli/` 34 files |                                `0` / `0` |                                                                                                                                                                                                                       **`0`** / **`0`** |   **`-100%`** | **PASS** |
| **F5. Static & Automated Gates**          |                                           — | `0` errors / `0` warnings / `0` comments | `13/13 PASS` (`check`, `lint`, `fmt:check`, `openapi:check`, `1,213` unit, `56` compat, `86` integration, `102` admin + `100` client Vitest, `build`, `artifact`, `durability`, `C1–C6`); `0` comments, every `.ts`/`.tsx <= 800` lines |             — | **PASS** |
| **F6. Independent Adversarial Reviews**   |                                           — |                         `VERDICT: CLEAN` |                                                                                                                                      Phase 2 R1 (`CLEAN`), Phase 4 R2/R2b (`CLEAN`), Phase 5 R3/R3b (`CLEAN`), Phase 8 R4/R4b (`CLEAN`) |             — | **PASS** |

### Workspace LOC Breakdown (`bun scripts/count-loc.ts`)

| Workspace             |   Files | Non-Test Lines |
| --------------------- | ------: | -------------: |
| `apps/console-api`    |      35 |         15,176 |
| `apps/front-admin`    |     183 |         29,573 |
| `apps/front-client`   |     174 |         22,437 |
| `apps/gateway`        |      28 |         10,712 |
| `apps/mock-providers` |      12 |          2,624 |
| `apps/worker`         |      12 |          3,196 |
| `packages/ai`         |      87 |         22,391 |
| `packages/billing`    |      14 |          4,817 |
| `packages/contracts`  |      22 |          4,756 |
| `packages/db`         |      16 |          6,079 |
| `packages/kernel`     |      24 |          5,145 |
| `packages/payments`   |      14 |          2,775 |
| `packages/providers`  |      16 |          3,494 |
| `packages/runtime`    |      25 |          9,092 |
| **GRAND TOTAL**       | **662** |    **142,267** |

---

## 10. Reproducing This Verification

```sh
export LC_ALL=C LANG=C
export PG_TOOLS_DIRECTORY=/opt/homebrew/opt/postgresql@17/bin
export DURABILITY_REDIS_SERVER=/opt/homebrew/opt/redis/bin/redis-server

# One-command full 13-gate V9 + C1-C6 acceptance & JSON report generation
bun scripts/verify-v6-acceptance.ts --with-bench

# LOC budget verification (F1-F4)
bun scripts/count-loc.ts

# Docker Compose 3-subdomain quickstart & memory certification (A1-A4)
bun run test:quickstart
```
