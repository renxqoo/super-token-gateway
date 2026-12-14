# Playground recovery verification

Validated on 2026-11-06 in the isolated `codex/playground-request-recovery` frontend worktree. Heavy gates ran with Bun 1.4.4 on `oneaster-macmini` under `/Users/bell/Library/Caches/oneaster-tests/client-playground-recovery-20261106/client`. Source sync excluded credentials, Git internals, dependencies and build output. This verifies the frontend and synthetic browser/HTTP services; no production deployment or paid provider was exercised.

| Check | Final result |
| --- | --- |
| `bun run lint` | Passed; architecture, oxlint and format checks; 0 warnings and errors |
| `bun run typecheck` | Passed; app and deployment TypeScript projects |
| `bun run build` | Passed; Next.js production build |
| `bun run test` | Passed; 310 Vitest files and 3,545 tests, plus development and production browser smoke |
| Development browser smoke | 2 documentation + 12 publication cases passed |
| Production browser smoke | 2 documentation + 12 publication cases passed |
| `bun run test:e2e e2e/playground.spec.ts` | 18 browser cases passed |

Global coverage: statements 85.28%, branches 80.07%, functions 84.64%, lines 87.60%. The configured file-scoped coverage thresholds passed. The repository does not define a global 90% coverage gate. Production browser startup emitted Next.js's existing `next start` / `output: standalone` warning; the smoke checks passed.

Initial red regressions reproduced missing intent forwarding, frozen JSON rejection and image response loss. Review regressions reproduced assistant Markdown whitespace rejection, native HTTP errors incorrectly returned as 200, native 500/501 incorrectly returned as 502, missing wallet refresh after failed and resumed video tasks, replay of a running prefix, and an unattached assistant turn sent after metadata-only refresh. Each symptom passed after its fix. A browser timeout now enters original-request lookup with a fresh read-only deadline; leaving the workspace cancels polling. Unknown evidence never creates a new generation.

The browser suite covers text/image/video response loss and recovery after refresh with exactly one generating POST, original video stop/resume, native multipart image editing and first-frame video, desktop/narrow/RTL layout, and the supplied-key speech boundary. Unit and real local HTTP fixtures cover exact original JSON/header bytes, saved SSE string parsing, multipart field/file order and names, account isolation, nullable billing evidence and metadata-only storage. The final frontend contract is [Playground request recovery](../new-gateway/playground-recovery.md).

Raw gate logs are retained in the named remote cache and copied to the worktree's ignored `output/verification/playground-recovery-2026-11-06/` directory. The final shell gate sequence exited 0. An earlier full-unit run exposed two legacy synthetic HTTP POSTs without intent headers; the fixture and HTTP assertions were corrected and the complete four-gate sequence rerun successfully.

The final live same-intent retry regression first reproduced a complete response incorrectly left uncertain when its recovery completeness header was absent. Completion now requires a clean finish event and successful full stream read, or an explicit complete snapshot; a saved partial snapshot and a truncated live stream remain uncertain. Both live retry cases retain the same intent and exact original body. All four gates were rerun after this change (logs prefixed `p3-`); the 18-case targeted browser run remains the prior integration run.
