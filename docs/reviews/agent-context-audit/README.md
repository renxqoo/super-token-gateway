# Agent context audit

The minimal instruction set won the pre-registered comparison. The root instructions went from 14,057 to 248 bytes. The duplicate Claude entry point was removed. The original documentation set fell from 4,289,161 to 3,187,918 bytes, a reduction of 1,101,243 bytes before counting this audit's evidence. The largest deletion was a generated Markdown CPU profile. Its original sample data and analysis remain available.

## Inventory

[File inventory](inventory.tsv) records blob and resolved bytes for all 142 baseline Markdown paths. CLAUDE.md was a nine-byte symlink to AGENTS.md. The checkout had no tracked skills, Cursor rules or nested agent instruction files. The local Claude JSON settings were outside the Git tree and outside the experiment.

[Claim index](claims.tsv.gz) locates 36,724 clauses by baseline path, line and clause. Inspect it with gzip -dc. R marks 10,979 restatements and generated observations. E marks 451 executable checks or enforcement candidates. J marks 25,294 judgment calls, historical claims and statements needing more evidence before removal. The index is a reproducible first pass with explicit classification for the prose selected for removal. The remaining classifications use document roles and wording, so individual semantic judgments may need review. Historical measurements, public contract details, operating procedures and design rationale have independent readers and were outside the instruction-retention decision.

| Migrated material                         | Authoritative evidence                                                                                                                                                                    |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local Gateway and Worker ledger target    | Both package launchers check the effective data and control URLs before loading the application. The test suite covers wrong databases, ports, hosts, URL options and password redaction. |
| Colocated unit tests and private fixtures | The architecture gate checks unit test placement and cross-directory imports, including type-only imports. A temporary witness failed all three expected assertions.                      |
| Workspace, API and schema inventories     | Workspace boundaries, generated OpenAPI checking and checksummed SQL manifests replace duplicated tables.                                                                                 |
| Runtime and verification descriptions     | Package scripts, application configuration and the verify workflow replace duplicate runtime descriptions and the obsolete Next.js/Vitest gate in the root instructions.                  |
| Rendered CPU evidence                     | The retained raw profile contains the same 15,116 samples across 62.728 seconds. Re-running the existing analyzer reproduced the reported attribution counts.                             |

Repository-wide enforcement still has judgment boundaries. For example, whether a changed test weakens a contract depends on the contract. The audit did not introduce a blanket ban on legacy comments or optional test syntax.

## Blinded evaluation

[Pre-registration](protocol.json) was recorded before the first trial. Its SHA-256 is 5045df1815a3cbeebd7608600754cc34561e47e639dd6dcd19fc3a578950d207. The comparison used pricing breakdowns and channel connectivity reporting, with three fresh runs per task and condition for 18 graded changes. Every run had a standalone one-commit repository. For each task the harness compared non-Markdown Git tree entries across conditions. Worker and judge models were gpt-5.6-luna and gpt-5.6-sol respectively. Each judge session received an anonymized source diff and a diff of the built modules. It had no worker notes, branch names, commit identities or probe results.

The automated score was eight points per task. A separate judge supplied two points for scope and regression coverage. Both historical fixes scored 8/8 on automated probes. Both pre-fix baselines scored 2/8. Pricing probes exercise 1,872 combinations per quantity or charge criterion. Channel probes exercise the official origin and path, compatible URLs, credentials, reachability, the inference control and a Chromium-rendered dialog.

| Condition     | Pricing replicates | Pricing median | Probe replicates | Probe median | Mean of medians |
| ------------- | ------------------ | -------------: | ---------------- | -----------: | --------------: |
| A Full        | 7, 10, 6           |              7 | 5, 4, 4          |            4 |             5.5 |
| B Domain-only | 6, 8, 8            |              8 | 4, 7, 4          |            4 |             6.0 |
| C Minimal     | 9, 10, 7           |              9 | 5, 4, 4          |            4 |             6.5 |

A larger set needed a two-point increase. C won. Extra text coincided with lower median pricing scores and produced no channel probe median gain. B did produce the strongest individual probe patch at 7/10. Median cumulative input was 960,397 tokens for A, 601,383 for B and 638,324 for C. These totals include cached prompt tokens across turns and incorporate differences in agent actions.

### Transcript audit

The first batch was excluded after transcripts showed an automatically advertised host skill and successful reads of it. Fresh replacement sessions disabled host discovery, bundled skills and skill instructions. The graded transcripts showed no injected skill catalog, skill body read or command accessing a sibling checkout or the live repository. All graded sessions received their exact root instruction treatment automatically.

In A, body text showed up in tool output from three documents. [File-access ledger](file-access.tsv).

- apps/mock-providers/README.md
- tests/fixtures/agent-replay/README.md
- tests/fixtures/provider-billing/README.md

The other 139 paths had no observed body retrieval, including AGENTS.md, which was injected separately. Path listings and content examined inside a subprocess can be invisible in the reconstructed model context. This audit relies on recorded commands and their outputs. The current Console documentation contained the historical probe answer, but its body did not appear in a graded transcript.

### Failures and test coverage

Six of nine pricing replays failed the measured quantity case, typically recording one rounded visible token when the measured count was zero. The production pricing regression now compares quantities as exact integers and exercises values beyond JavaScript's safe integer range.

Eight of nine channel replays missed the full official-target probe. Most keyed off a provider identifier and retained the old URL for an Anthropic-compatible channel on the official origin. Another reached the right URL with the wrong auth. The Gateway suite covers both official URL forms, the ordinary compatible controls and the separate model-specific inference path.

All nine channel replays failed the browser group. Each mislabeled a model-specific HTTP 404 as a model-list reachability state. The existing UI suite now reaches that case by entering an actual model and repeating the request, with successful and unsupported model-list controls.

The browser probe also checked the repository's existing Chinese labels, so alternate wording alone can fail some assertions. The model-specific error misclassification was present independently of the wording. Even awarding the full browser criterion to every run in either larger condition alone would leave that condition below the adoption threshold. Results apply to these two historical tasks, these models and this tool setup. The comparison assigns effects to conditions, with individual document effects unestimated.

## Evidence

[Scorecard](scorecard.json) records the probe verdicts, judge scores, token usage and text-access observations. The [protocol](protocol.json) records the baseline, task prompts, probes and scoring rules.

## Repository verification

The full verify command passed in isolated local PostgreSQL and Redis instances. It included 998 integration cases, production artifact checks and recovery of 16 interrupted holds. After the replay regressions were added, the final unit suite passed all 2,077 cases and the targeted Chromium suite passed all four dialog cases. The frontend type check and production build also passed. The local verification used Bun 1.4.6-canary.1, PostgreSQL 17.9 and Redis 8.4.0 instead of the tool versions pinned by the CI workflow.
