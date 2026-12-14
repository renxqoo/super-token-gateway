# PR 6 integration validation

The integration preserves the platform merged in PR 5 and composes published model documentation on /{locale}/models/{slug}. Its baseline is PR 6 head c5a8bbe8a6e5814b3b6b483dc4a19bee103fc19b together with main e6faf6300ef0fb9884d5f5f7245cd9611f972cf4. Both are ancestors of the reviewed integration.

## Completed checks

- bun run lint: passed, zero errors and warnings.
- bun run typecheck: passed.
- bun run build: passed with Next.js 16.4.2.
- bun run test: 219 Vitest files and 2958 tests passed. Aggregate statements 93.11%, branches 91.69%, functions 91.82%, lines 95.22%. Configured scoped thresholds passed; no repository-wide threshold is configured.
- Development and production browser smoke: 3 tests per mode, 6 passed in total.
- Current Core 0.18 authentication browser regression: 26 passed, covering BFF boundaries, identity isolation, session restoration and the immediate-post-login race.
- Final affected browser regression for authentication, model details, Studio editing/storage/scroll/expiry, media history and production preview privacy: 55 passed. Restored homepage artwork, carousel, animations and mobile layout: 6 browser cases passed. The earlier integrated catalog/docs/languages/SEO regression passed 51 cases.
- Actual CMS release source to public projection to client parser: 684 of 684 records passed across 18 stored languages. No field was deleted to obtain a pass. This is a read-only protocol check, without HTTP or database acceptance. See cms-client-protocol-audit.json for input hashes and scope.

The source-level parameter audit passed all 38 default request examples and 46 of 47 variant-specific examples. The remaining Kling Motion Control example requires public HTTPS input URLs; the local HTTP/IP delivery references are intentionally rejected by the existing URL policy. It is not counted as a valid reference request. See model-variant-source-audit.json.

## Regression evidence

Canonical documentation anchors failed for en and zh-TW before the parser accepted the integrated model path. Frozen SEO-image and GIF media paths failed before contract alignment. Earlier tests also reproduced variant-specific required-field overrides, unrelated supplement bindings, input-stream deadlines, unsafe export data and preview privacy-header omissions. Each fix retains behavior-level regression coverage. Old standalone PR 6 evidence is archived under docs/history and does not establish integration acceptance.

## Real service acceptance

The front-end origin is http://127.0.0.1:4187. CMS control is http://127.0.0.1:4192 and the compatible delivery service is http://127.0.0.1:4194. Core and the plugin service use the user-specified unified https://api.oneaster.ai, Core version 0.18.0. Both /core/health/ready and /oa/health/ready returned ready=true. Published snapshot is 7bf0655b3ed2588905dde1ea3c1c8387f4e7e74626a24701399d65136e47f3da under model-documentation.v1. Only en and zh are enabled. Dedicated preview configuration remains in ignored mode-0600 local files.

The final public real-service run passed all 15 selected journeys with zero browser diagnostics and 84 screenshots. It covers both locales on desktop/mobile, home language navigation, catalog/search/integration, documentation code tabs/copy, every English model and variant, the independent manual-input path, and the real scoped draft preview with exit restoring public content. The matrix visited 39 models, including 38 with documentation, and observed 47 variants: 46 CMS examples validated, one required public HTTPS media inputs. The separately edited synthetic input case passed and is not counted as a successful CMS reference example.

The completed unified-API acceptance covers 31 distinct journeys across en/zh desktop and mobile, with 148 retained screenshots and zero browser diagnostics. It adds actual existing-account login, session restoration, key filtering, usage filtering, payment-disabled wallet and the actual empty-ledger view; anonymous Studio editing without private requests and execution-triggered login navigation; and login returning to the exact model #studio location with successful real key-metadata and plugin-history reads. These results consolidate the latest result per project/title from unified-api-complete, unified-auth-final and unified-usage-final. The initial raw assertion failures and targeted reruns remain available: Next route announcements must not count as application errors, hidden select inputs must not match the model textbox, key selection must distinguish its same-named region, and an empty ledger intentionally renders a dedicated empty view rather than a table. Business alerts remain checked, including other Shadow DOM components.

The previous login-configuration blocker is resolved. Only the matching proxy setting was read from the verified formal Core environment file and loaded into ignored local mode-0600 configuration; no secret was printed or committed and no remote setting was changed. The previously rejected process-environment extraction was not performed. Core 0.18 status accepts invitation/password/email_verification and requires the independent password_login_enabled boolean. Disabled login is rejected by the server action before credentials are sent. New regressions reproduced six failures before the correction; all 266 authentication service cases then passed. Public registration is being implemented in a separate user-authorized task and remains disabled in this integration.

The machine's default Bun changed to 1.4.4 during this work. A controlled same-code, same-dependency comparison reproduced different branch attribution despite identical passing test assertions. Final checks explicitly use verified Bun 1.4.3 for both bun and bunx, preserving the configured tests and thresholds. An initial development smoke also failed while the real frontend held the Next development lock; the task-owned frontend was stopped, the complete test command passed, and the real frontend was restored.

The public run is retained at ignored output/real-service/2026-10-23T07-14-32Z-final with summary.json, screenshots, and repository-check logs. Clear native browser screenshots are in output/real-service/presentation-proof. This directory is independent of ordinary test-results cleanup. See [machine-readable final results](./live-service-summary.json) for counts, cases, publication identity, screenshot hashes and current configuration and acceptance scope. Acceptance performs no paid inference, payments, key creation/revocation or account changes.


## Full CI browser regression and native scrolling

The first GitHub run 39930156981 at fa1145a passed all 2958 unit cases and six smoke cases, then passed 218 full browser cases with one failure; seven dependent publication-fault cases were not run. The sole failure was the existing docs hydration/native-anchor case: the trace captured scrollY at zero after its instant reset, then one approximately 36ms later. The production docs navigation does not write scroll positions. A local unchanged 12-repeat run passed, so the one-pixel symptom is not claimed as locally reproduced and its browser-internal cause is not established.

The test now installs a document-only scrollend observer before the first anchor click, still releases hydration while native scrolling is in progress, and waits for that first scroll to finish before checking its final offset and preparing keyboard navigation. Exact scrollY===0, active links, focus, Enter navigation and offset assertions remain intact. The observer aborts on completion and on failure cleanup, and its browser handle is disposed. The corrected case passed 12 consecutive local repetitions. No production scroll behavior, timeout, retry count or tolerance was changed.

## Later content publications

Japanese release 5e5a2182ae66a2de35201065ea156804e99997e2ed3336ac1016edbd79ffe248 passed six real desktop/mobile home, language, catalog/detail and docs/copy journeys plus two direct supplementary-parameter reads, retaining 22 screenshots with zero diagnostics. This is separate from the earlier 31 en/zh journeys.

The subsequent b76e103b7cd3bae665abebe86937821b15bf49f6b242a0890bf8984e096cb371 publication changes only site-settings#1.apiBaseUrl from the prior loopback address to https://api.oneaster.ai/v1. Three languages across desktop/mobile passed all six direct endpoint-display and clipboard checks, with six screenshots, zero diagnostics and exact copied values. The CMS publisher recovered its expired delivery lease before these checks; the checks do not count the earlier 503 interval as successful availability. Other content, drafts, media and preview/source URLs were not changed by that field publication.

The local Chinese evidence gallery is output/real-service/browser-evidence.html, with screenshot-manifest.json. It combines 37 distinct browser journeys, two supplementary reads and six endpoint reads, and retains 176 associated screenshots. Each content publication keeps its own snapshot and raw report.
