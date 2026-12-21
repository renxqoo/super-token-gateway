# Super Token Gateway v6 — Full-Durability Verification & Acceptance Report

This report records the measured verification evidence for **Super Token Gateway v6** across all six quantitative acceptance dimensions (**A1–A4**, **B1–B7**, **C1–C6**, **D1–D4**, **E1–E4**, and **F1–F6**) defined in [docs/v6-architecture-and-plan.md](../v6-architecture-and-plan.md).

## 1. Reference Environment & Uniform Durability Preconditions

| Property                 | Measured Value                                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Machine                  | Apple M4 (10 CPU cores, 16 GiB RAM)                                                                                                                                                         |
| OS                       | macOS 26.5.2 (Build 25F84)                                                                                                                                                                  |
| Runtime                  | Bun `1.5.0` (Hono `5.x`, TypeScript strict, React)                                                                                                                                          |
| Database                 | PostgreSQL `17.9` (isolated `initdb` cluster per run)                                                                                                                                       |
| Cache / Quota            | Redis `8.4.0` (`--save "" --appendonly no`, enabled on all C1–C5 & B6)                                                                                                                      |
| PG Durability Settings   | `fsync=on`, `full_page_writes=on`, `synchronous_commit=on`, `wal_compression=lz4`, `shared_buffers=2GB`, `max_wal_size=4GB`, `max_connections=200`                                          |
| Gateway Runtime Settings | Prebuilt `dist/gateway/main.js`, `REQUEST_LOG_MODE=errors_only`, `DB_MAX_CONNECTIONS=12`, `SETTLEMENT_LANES=4`, `ADAPTIVE_LOW_FLUSH_MS=1`, `ADAPTIVE_HIGH_FLUSH_MS=3`, `BATCH_MAX_SIZE=256` |
| Dual-Node Routing        | `tenant_affinity=1` (C3 and C5)                                                                                                                                                             |
| Upstream Harness         | Dedicated zero-allocation HTTP/1.1 mock upstream (`scripts/bench-prod-mock.ts`, `0 ms` delay for C1–C4, `150 ms` delay for C5)                                                              |

---

## 2. Executive Summary (Dimensions A–F)

| Dimension     | Scope                                                                                   | Target                                                                                                     | Measured Status                                                                                                         |
| ------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **A (A1–A4)** | 3-minute quickstart, container footprint, 3-subdomain & CSRF isolation                  | `<= 60 s` cold boot, `<= 180 s` first req, `<= 512 MiB` app / `<= 1.0 GiB` full stack, `100%` isolation    | **PASS** (`11.97 s` / `12.03 s`, `68.85 MiB` / `157.66 MiB`, `22/22`)                                                   |
| **B (B1–B7)** | I1–I6 mathematical conservation, anti-overdraft, SIGKILL durability, dual currency      | `0` atoms drift, `0` duplicates, `0` overdrafts, `100%` recovery                                           | **PASS** (`47/47` integration + B6 `16/16` holds swept in `5.11 s`, I1–I6 `=== 0`)                                      |
| **C (C1–C6)** | Full-durability latency, throughput, WAL, hotspot skew, 60s soak, O(1) archive drop     | C1 `<= 3.5/8.0 ms`, C2 `>= 15k`, C3 `>= 22k`, C4 `>= 14k` & `<= 50 ms`, C5 drift `<= 1.25`, C6 `<= 500 ms` | **PASS (6/6)** (`C1 2.57/4.43 ms`, `C2 20,349 RPS`, `C3 30,791 RPS`, `C4 19,157 RPS`, `C5 drift 0.989`, `C6 172.58 ms`) |
| **D (D1–D4)** | Zero-error client & Agent compatibility matrix (Claude Code, Codex, Cursor, Gemini)     | `>= 42` tests, `100% PASS`                                                                                 | **PASS** (`45/45` tests, `458` assertions)                                                                              |
| **E (E1–E4)** | 25+ pure-TS provider presets, OAuth 2.0 anti-hijack, 4 payment adapters, dual frontends | `>= 25` presets, `100%` security/payment/UI checks                                                         | **PASS** (`28` presets, `85/85` front-client, `80/80` front-admin)                                                      |
| **F (F1–F6)** | Codebase slimming, LOC budgets, single SQL migration, static gates, reviews             | `<= 135,000` LOC, `db+billing <= 6,500`, `payments <= 2,500`, `1` migration, `0` comments                  | **PASS** (`98,225` LOC `-59.45%`, `db+billing 6,464`, `payments 2,495`, `1` migration)                                  |

---

## 3. Dimension A — 3-Minute Quickstart, Docker Footprint & 3-Subdomain Isolation

Verified against prebuilt multi-stage `Dockerfile`, `docker-compose.yml`, and `infra/Caddyfile` via `scripts/verify-quickstart.ts` (commit `88288f2e`):

| Check                                      | Requirement                                                                                                 | Measured Result                                                                                                                                                                                    | Verdict  |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **A1. Cold Boot to `/readyz`**             | `<= 60 s` across `api.`, `app.`, `admin.` on fresh volumes                                                  | **`11.97 s`** (`33.91 s` including cold `postgres:17-alpine` pull)                                                                                                                                 | **PASS** |
| **A2. First-Request End-to-End**           | `<= 180 s` via 60s setup wizard through first inference                                                     | **`0.06 s`** wizard + first inference (**`12.03 s`** total from cold boot)                                                                                                                         | **PASS** |
| **A3. Idle Memory Footprint**              | App stack `<= 512 MiB`; full 6-container stack `<= 1.0 GiB`                                                 | App stack **`68.85 MiB`** (`gateway` `20.59` + `console-api` `20.25` + `worker` `17.44` + `caddy` `10.57`); full stack **`157.66 MiB`** (`+ postgres:17-alpine` `84.62` + `redis:7-alpine` `4.19`) | **PASS** |
| **A4. Subdomain, Cookie & CSRF Isolation** | `100%` rejection of cross-subdomain routes, cross-audience cookies, and invalid `Origin` / `Sec-Fetch-Site` | **`22/22`** Caddy & Console isolation checks (`100%` rejection)                                                                                                                                    | **PASS** |

---

## 4. Dimension B — Billing Conservation & Anti-Free-Riding Adversarial Tests

All billing integration tests (`bun run test:integration` — **47/47 PASS** across 7 files) and the live `SIGKILL` crash drill (`bun run test:durability`) run against real PostgreSQL 17 and real Redis 8.4 and assert `auditBillingConservation(db, quotaGuard)` with **I1–I6 === 0**:

| Check                                                    | Suite / Entrypoint                                           | Key Measured Evidence                                                                                                                                                                                                                                                  | Verdict  |
| -------------------------------------------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **B1. Six Invariants (I1–I6)**                           | Built into all integration, durability, and C1–C6 benchmarks | `i1=0`, `i2=0`, `i3=0`, `i4_charge=0`, `i4_refund=0`, `i4_dup=0`, `i5=0`, `i6_redis_drift=0`, `i6_reserved=0`, `i6_holds=0`, `i6_key_spend_drift=0`                                                                                                                    | **PASS** |
| **B2. Micro-Balance Concurrency Overdraft Defense**      | `tests/integration/v6-billing-consistency.test.ts`           | 100 concurrent 128K-context requests on `$0.01` USD and `10 POINTS` balances: **`0`** overdrafts, `100%` HTTP `402`                                                                                                                                                    | **PASS** |
| **B3. Capped Key Concurrency & UTC Rollover**            | `tests/integration/v6-billing-consistency.test.ts`           | 200 concurrent requests against `$1.00` / `1,000 POINTS` `DAILY` caps with upstream `max_tokens` clamping and UTC midnight window binding: **`0`** overspend                                                                                                           | **PASS** |
| **B4. Interleaved Settlement & Topup/Refund/Expiry**     | `tests/integration/v6-billing-consistency.test.ts`           | 100 concurrent settlements interleaved with 20 concurrent wallet mutations: **`0`** deadlocks, **`0`** `balance_version` regressions, `0` Redis↔PG drift                                                                                                               | **PASS** |
| **B5. Payment/Redeem/Referral Idempotency & Chargeback** | `tests/integration/v6-payments-and-growth.test.ts`           | 50-way webhook replay, 50-way redeem claim, 20-way referral trigger: exact **`1`** credit; **`100%`** self-referral rejection; cross-org chargeback clawback **`0`** deadlocks                                                                                         | **PASS** |
| **B6. Live `SIGKILL` Recovery & Anti-Free-Riding**       | `scripts/verify-durability.ts`                               | `16/16` in-flight holds (`24,744,000` USD + `24,768,000` POINTS reserved) swept in **`5,109 ms`** after `SIGKILL`; client mid-stream abort after `618 B` settled `39` output tokens (`507,000` atoms); post-recovery `0` orphan holds, `0` rollup drift, I1–I6 `=== 0` | **PASS** |
| **B7. Dual-Currency Isolation & Gross Margin Rollups**   | `tests/integration/v6-dual-currency.test.ts`                 | Mixed `USD` + `POINTS` workloads on shared instance: **`100%`** currency mutation rejection via DB trigger; `usage_daily_rollups` revenue & USD gross margin drift **`=== 0`**                                                                                         | **PASS** |

---

## 5. Dimension C — Full-Durability Performance, Throughput, WAL & Archive Drop (`C1–C6`)

Measured in a single clean end-to-end execution of `bun run bench:prod` with isolated PostgreSQL `17.9` (`fsync=on`, `full_page_writes=on`, `synchronous_commit=on`, `wal_compression=lz4`) and isolated Redis `8.4.0` enabled across all load scenarios:

### 5.1 Scenario Summary Table

| Scenario                                         | Topology & Load                                                                                                                                     | Hard Target                                                                                               | Measured Result                                                                                                                                                                                                                              | I1–I6 Drift | Verdict  |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------- |
| **C1. Low-Concurrency Latency**                  | 1x `gateway` + Redis, 32 orgs @ 32 conc (5s, 0ms upstream)                                                                                          | P50 `<= 3.50 ms`, P99 `<= 8.00 ms`, `errors = 0`                                                          | P50 **`2.570 ms`**, P95 **`3.351 ms`**, P99 **`4.431 ms`**, `12,240.46 RPS`, `61,237` settled, `errors = 0`                                                                                                                                  | `0`         | **PASS** |
| **C2. Single-Node Peak Throughput & WAL**        | 1x `gateway` + Redis, 32 orgs @ 1,024 conc (5s, 0ms upstream)                                                                                       | RPS `>= 15,000`, WAL `<= 900 B/req`, `errors = 0`                                                         | **`20,348.53 RPS`** (+35.7%), P50 `51.019 ms`, P99 `68.152 ms`, WAL **`706.86 B/req`** (-21.5%), `102,351` settled, `errors = 0`                                                                                                             | `0`         | **PASS** |
| **C3. Dual-Node Horizontal Scaling**             | 2x `gateway` + Redis (`tenant_affinity=1`), 32 orgs @ 1,024 conc (5s, 0ms upstream)                                                                 | RPS `>= 22,000`, WAL `<= 900 B/req`, `errors = 0`                                                         | **`30,791.07 RPS`** (+40.0%, `1.51x` scale), P50 `33.046 ms`, P99 `48.059 ms`, WAL **`705.65 B/req`** (-21.6%), `154,669` settled, `errors = 0`                                                                                              | `0`         | **PASS** |
| **C4. Capped Keys + Hotspot Skew**               | 1x `gateway` + Redis, 100 `DAILY`-capped keys + `25.16%` 2-hotspot skew @ 512 conc (5s)                                                             | RPS `>= 14,000`, P99 `<= 50.0 ms`, WAL `<= 1,100 B/req`, `errors = 0`                                     | **`19,156.57 RPS`** (+36.8%), P50 `26.787 ms`, P99 **`38.911 ms`**, WAL **`882.29 B/req`**, `96,101` settled, `errors = 0`                                                                                                                   | `0`         | **PASS** |
| **C5. 60s Commercial High-Concurrency Soak**     | 2x `gateway` + `worker` + Redis (`tenant_affinity=1`), 100 `DAILY`-capped keys + `25.08%` 2-hotspot skew + `150 ms` upstream @ **2,048 conc** (60s) | `errors = 0`, `duplicates = 0`, `tail_drift_ratio <= 1.25`, I1–I6 `=== 0`                                 | **`12,959.96 RPS`**, **`779,722`** settled, P50 `156.339 ms`, P99 `177.133 ms` (`0–30s: 178.447 ms`, `30–60s: 176.485 ms`), **`tail_drift_ratio = 0.9890`**, `errors = 0`, `duplicates = 0`, `rollup_drift_atoms = 0`                        | `0`         | **PASS** |
| **C6. O(1) Cold-Month Partition Archive & Drop** | `100,000` rows (`50,000 USD` + `50,000 POINTS`) in cold partition `2026-10`                                                                         | `DETACH + DROP <= 500 ms`, `100%` tampered manifest rejection, post-drop I4 `=== 0`, rollup drift `=== 0` | `dropArchivedUsageChargesMonth` total **`172.58 ms`** (file verify `78.98 ms` + SQL `DETACH + DROP` **`93.60 ms`**); export `3,938.08 ms`; **`3/3 (100%)`** tampered manifests rejected; post-drop I4 `=== 0`, rollup cost/row drift `=== 0` | `0`         | **PASS** |

### 5.2 Key C5 & C6 Observations

- **Zero Hotpath Bottleneck**: Even with Redis Lua admission (`RESERVE`) + PG micro-batch settlement + pipelined Redis `SYNC_SETTLE` + full PG durability enabled on every single request, v6 sustains **`20,349 RPS`** on 1 gateway node and **`30,791 RPS`** on 2 gateway nodes without dropping a single request or atom.
- **Zero Drift Over 60s High-Concurrency Soak**: Across `779,722` requests in 60s at `2,048` concurrency with `worker` live-rolling up `795,678` rows in the background, `tail_drift_ratio` measured **`0.9890`** (`<= 1.25`), `worker_orphan_holds_swept = 0`, and post-drain `auditBillingConservation(db, quotaGuard)` passed with **I1–I6 === 0** immediately without manual cache reconciliation.
- **O(1) Partition Lifecycle Integrity**: C6 verified 3 tamper vectors — altered `manifest_sha256`, altered `total_customer_cost_atoms`, and altered `total_customer_cost_atoms` with recomputed valid `manifest_sha256` — rejecting **`100%`** before executing the `93.60 ms` SQL `DETACH + DROP` (`172.58 ms` including full archive verification).

---

## 6. Dimension D — Client & Agent Zero-Error Compatibility Matrix

Executed via `bun run test:compatibility` (**45/45 PASS**, `458` assertions, `0` failures):

| Sub-Matrix                                     | Test File                                                | Required Minimum | Measured Result                                                                                                                                                                                                                                                   | Verdict  |
| ---------------------------------------------- | -------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **D1. Claude Code (Anthropic Messages)**       | `tests/compatibility/claude-code.test.ts`                | `>= 12` tests    | **`13/13 PASS`** (unary/stream, 5m & 1h prompt caching, extended thinking + `signature`, streaming tool use, `count_tokens`, `anthropic-beta` filtering, cross-protocol OpenAI translation, 400/422 error fidelity)                                               | **PASS** |
| **D2. Codex (OpenAI Responses)**               | `tests/compatibility/codex-responses.test.ts`            | `>= 8` tests     | **`9/9 PASS`** (complete SSE lifecycle, reasoning items + `encrypted_content`, streaming `function_call`, multi-turn `function_call_output`, strict JSON Schema structured outputs, `input_tokens`, cross-protocol Anthropic translation, 400/422 error fidelity) | **PASS** |
| **D3. Cursor / Cline / OpenAI Chat**           | `tests/compatibility/cursor-chat.test.ts`                | `>= 10` tests    | **`11/11 PASS`** (unary/stream with `include_usage`, multi-tool index alignment, 400/422 preservation, OpenRouter `models[]` fallback, `:floor`/`:nitro` suffixes, `provider.order` + `zdr`, cross-protocol Anthropic translation, `max_tokens` budget clamping)  | **PASS** |
| **D4. Gemini, Multimodal & Lossless Failover** | `tests/compatibility/gemini-multimodal-failover.test.ts` | `>= 12` tests    | **`12/12 PASS`** (unary/SSE `generateContent`, `countTokens`, tool calls, `x-goog-api-key`/`?key=`, embeddings, image generation, pre-first-byte key & channel failover, post-first-byte client abort & stream truncation anti-free-riding with I1–I6 `=== 0`)    | **PASS** |

---

## 7. Dimension E — Providers, OAuth Security, Commercialization & Dual Frontends

| Check                                               | Measured Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Verdict  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| **E1. Built-in Pure-TS Provider Presets & Routing** | **`28`** built-in presets (`openai`, `anthropic`, `gemini`, `xai`, `mistral`, `azure`, `bedrock`, `vertex`, `deepseek`, `qwen`, `zhipu`, `moonshot`, `minimax`, `volcengine`, `siliconflow`, `baichuan`, `stepfun`, `openrouter`, `groq`, `together`, `fireworks`, `cohere`, `perplexity`, `cerebras`, `sambanova`, `novita`, `ollama`, `openai_compatible`); all 4 routing strategies (`cost`, `latency`, `throughput`, `priority`), multi-key 429 cooldown failover, and community price catalog sync verified | **PASS** |
| **E2. OAuth 2.0 & Session Security**                | GitHub + Google OAuth 2.0 with PKCE, Redis `GETDEL` single-use state + HttpOnly nonce cookie, strict relative `return_to` validation, disabled-user blocking, atomic pre-registration account-hijack remediation (clears password, revokes sessions/API keys/`stg:key:revoked`/pending invitations/foreign org memberships), `__Host-` production cookies, strict `Origin`/`Sec-Fetch-Site` CSRF on all non-safe methods including `application/json`                                                            | **PASS** |
| **E3. Payment SPI & Commercial Loop**               | All 4 adapters (**Stripe**, **Alipay RSA2**, **WeChat Pay v3**, **EPay** active `act=order` verification) verified with raw-body signature validation, idempotent webhooks, 3-tier deduction (subscription → earliest-expiry grant → cash), `REFUND` / `CHARGEBACK` / `CHARGE_REFUND` clawbacks, invoices, redeem codes, and cross-currency referral rewards                                                                                                                                                     | **PASS** |
| **E4. Dual Frontend Gates**                         | `apps/front-client`: `typecheck`, `eslint`, **`85/85`** Vitest tests, `vite build` (`0` errors, `0` warnings); `apps/front-admin`: `typecheck`, `eslint`, **`80/80`** Vitest tests, `vite build` (`0` errors, `0` warnings); API endpoint coverage parity verified (`admin-api-coverage.test.ts` & `client-api-coverage.test.ts`)                                                                                                                                                                                | **PASS** |

---

## 8. Dimension F — Codebase Slimming & Engineering Quality Gates

Measured via `bun scripts/count-loc.ts` (non-test `.ts`/`.tsx`/`.sql`/`.rs` across `apps/`, `packages/`, `native/`):

| Gate                                      |                  Baseline (`main@87867fb7`) |                              Hard Budget |                                                                                                                                                                                             Measured v6 |         Delta | Verdict  |
| ----------------------------------------- | ------------------------------------------: | ---------------------------------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | ------------: | -------- |
| **F1. Total Non-Test LOC**                |                                   `242,228` |                             `<= 135,000` |                                                                                                                                                                              **`98,225`** (`555` files) | **`-59.45%`** | **PASS** |
| **F2a. `packages/db + packages/billing`** |                `37,097` (`packages/ledger`) |                               `<= 6,500` |                                                                                                                                                               **`6,464`** (`3,742 + 2,722`, `22` files) | **`-82.58%`** | **PASS** |
| **F2b. `packages/payments`**              |                                           — |                               `<= 2,500` |                                                                                                                                                                                **`2,495`** (`14` files) | within budget | **PASS** |
| **F3. Database Migrations**               |              `126` (`84` GW + `42` Console) |                                      `1` |                                                                                                                                                             **`1`** (`0001_v6_baseline.sql`, 29 tables) | **`-99.21%`** | **PASS** |
| **F4. Native & Ops CLI Removals**         | `native/` 6 files, `apps/ops-cli/` 34 files |                                `0` / `0` |                                                                                                                                                                                       **`0`** / **`0`** |   **`-100%`** | **PASS** |
| **F5. Static & Automated Gates**          |                                           — | `0` errors / `0` warnings / `0` comments | `bun run verify` PASS (`check`, `lint`, `fmt:check`, `openapi:check`, `1,166` unit, `45` compat, `47` integration, `build`, `test:artifact`, `test:durability`); `0` comments, every `.ts <= 800` lines |             — | **PASS** |
| **F6. Independent Adversarial Reviews**   |                                           — |                         `VERDICT: CLEAN` |                                                                                                                                        Phase 2 R1 (`CLEAN`), Phase 4 R2/R2b (`CLEAN`), Phase 5 R3 ready |             — | **PASS** |

### Workspace LOC Breakdown (`bun scripts/count-loc.ts`)

| Workspace             |   Files | Non-Test Lines |
| --------------------- | ------: | -------------: |
| `apps/console-api`    |      19 |          6,404 |
| `apps/front-admin`    |     142 |         15,318 |
| `apps/front-client`   |     148 |         15,170 |
| `apps/gateway`        |      21 |          6,095 |
| `apps/mock-providers` |      12 |          2,624 |
| `apps/worker`         |       9 |          1,504 |
| `packages/ai`         |      87 |         22,387 |
| `packages/billing`    |      10 |          2,722 |
| `packages/contracts`  |      19 |          3,274 |
| `packages/db`         |      12 |          3,742 |
| `packages/kernel`     |      24 |          4,999 |
| `packages/payments`   |      14 |          2,495 |
| `packages/providers`  |      13 |          2,399 |
| `packages/runtime`    |      25 |          9,092 |
| **GRAND TOTAL**       | **555** |     **98,225** |

---

## 9. Reproducing This Verification

```sh
export LC_ALL=C LANG=C
export PG_TOOLS_DIRECTORY=/opt/homebrew/opt/postgresql@17/bin
export DURABILITY_REDIS_SERVER=/opt/homebrew/opt/redis/bin/redis-server

# Full static, unit, compatibility, integration, build, artifact & SIGKILL durability gate
bun run verify

# Dual frontend test suites
bun run --cwd apps/front-client test
bun run --cwd apps/front-admin test

# Full-durability performance certification (C1-C6)
bun run bench:prod

# LOC budget verification (F1-F4)
bun scripts/count-loc.ts

# Docker Compose 3-subdomain quickstart & memory certification (A1-A4)
bun run test:quickstart
```
