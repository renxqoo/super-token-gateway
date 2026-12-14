# Studio request dialog

Status: verified. Scope: medium UI interaction change within Studio.

## Contract and decisions

The transcript header contains icon buttons for the current request and local history. The request button is disabled before an intent exists. The shared Dialog displays only the current intent's model, messages, maximum output tokens, temperature and stream flag. Stored Key handles never enter displayed or copied JSON. Copy success and failure use existing localized messages. Closing returns focus to the trigger; Escape and focus containment use the shared dialog primitive, using the standard page workspace.

User decision: remove the restore-conversation cards from the page while preserving them inside the local-history dialog. History selection and confirmation-protected deletion retain existing behavior. User decision: edit-last-message, conversation export and completed-answer regeneration are removed together with their UI-only implementation. The duplicate online-trial toolbar, expansion action and colored workspace shell are removed. Configuration stays on the left and the conversation on the right; desktop cards stretch to equal heights with aligned headers; the transcript remains bounded to 460px on desktop and 420px on narrow screens with its own vertical scrolling, while narrow screens stack configuration first at their natural heights. API, persistence, execution and billing contracts are unchanged and remain owned by the existing Studio services.

## Implementation

Move request inspection from the inline conversation tools into a dedicated Studio request inspector composed into the transcript header. Use existing code and history icons with localized accessible labels and titles. Keep local history rendering conditional on its open state. Remove the obsolete workspace wrapper, conversation tools/actions and completed-turn fork API after migrating callers and tests. Error retry keeps its separate forkRetry behavior. No compatibility path, new timer or transport is introduced. Reverting this UI change restores the previous entry points without data migration.

## Verification

- Test the request trigger, disabled empty state, modal display, copy payload and clipboard failure.
- Verify history and request triggers are in the header and the restore list is absent from the page until history opens.
- Browser checks cover keyboard close, focus restoration, request copying, desktop and narrow layouts and history restoration without another paid request.
- Run lint, typecheck, build and test sequentially where Next output directories are shared; report unrelated failures and coverage honestly.

## Acceptance

- [x] Request JSON appears only in the dialog and excludes Key handles.
- [x] Both header entries use icons with accessible names.
- [x] Restore cards remain inside the history dialog only.
- [x] Focus, clipboard, removed actions and existing history are verified.
- [x] Independent review and validation results are recorded.

## Validation evidence

Bun 1.4.4. Lint, typecheck and production build passed. The complete unit run passed 307 files and 4028 tests. Whole-source coverage was statements 91.84%, branches 88.50%, functions 91.15%, lines 94.09%; the configured per-module thresholds passed. Development and production smoke each passed 8 tests. Before the bounded-scroll correction, five targeted production browser tests verified equal card and header heights, narrow stacking, transparent outer layout, request copying, Escape/focus restoration and local-history restoration without an extra paid request. Independent read-only review found no remaining blocking issue after the obsolete regeneration test was migrated to the removal contract.

The published model assembly and layout browser file also contain pre-existing changes from other ongoing work. Those mixed files are left uncommitted with this change; no push or deployment was performed.

The added long-output browser regression checks the actual viewport height and that scrollHeight exceeds clientHeight, in addition to live following and preserving the reader's scroll position. This catches a flex child expanding to its content height even when overflow-y is auto. Development focus-containment assertions wait for the dialog primitive to settle its focus guard after Tab rather than sampling during that transition.

The bounded-scroll regression failed before the correction with an actual transcript height of 2808px against the 460px limit. Replacing the growing flex basis with a non-growing transcript restored its fixed scroll viewport. After correction, six targeted browser tests passed in production and the same six passed in development with one worker. Final lint, typecheck and the targeted runner's production builds passed. The development run emitted a React key warning naming PublishedModelSections/PublishedModelDetail; the shared detail composition contains other ongoing changes, and this warning is recorded separately from the passing interaction assertions.
