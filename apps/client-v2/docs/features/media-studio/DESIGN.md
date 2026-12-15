# Private media task history

Status: implemented; current verification and live-provider limits are recorded in [MINIMAX-ACCEPTANCE.md](MINIMAX-ACCEPTANCE.md). Size: medium. Uses feature-dev-v2.

## Contract and boundaries

`MediaStudioPanel({modelId, kind})` combines authenticated creation, private server-paginated history, selected detail and settled previews. The workspace prepares the owned OneAster online trial Key through the existing same-origin Studio preparation endpoint. Core supplies that Key’s current capabilities and prices. The parameter panel does not expose Key management; Key management remains in the console. Images and videos are independent of text conversations; history and artifacts stay on the server. Only one unconfirmed submission intent is retained in bounded session storage. Creation, explicit same-intent recovery and the v4 message contract are specified in [CREATION.md](CREATION.md).

GET `/api/media-studio/tasks` accepts exactly kind=image|video, modelId (nonblank, max 200 Unicode characters), page (1–100000), size (1–50). Detail and image content `/tasks/{uuid}` and `/tasks/{uuid}/content` accept exactly kind and modelId. Every request requires the expected full int64 owner ID and UUID session issuer headers. The BFF authenticates afresh through `runNextAuthenticatedRequest`; both identity fields must match before any Core request. The service rechecks identity and ownership on each projected task. Core queries use exact model and kind. The full backend projection is private input: supplier metadata, key IDs, prompts, internal errors and raw input never reach the browser.

The Core routes are GET `/core/v1/tasks`, `/core/v1/tasks/{id}`, `/core/v1/tasks/{id}/content`, verified against backend core `image_tasks.go` and `docs/core-{image,video}-tasks-api.md`. Strict DTO validation checks canonical IDs, finite timestamps, exact filter match, states, billing, decimal money and artifact metadata; unknown backend fields are discarded by explicit projection. Result union and errors follow the existing AuthResult contract. No fallback data or synthetic history is permitted.

Task history and selected-task creation timestamps use the shared `LocalTime` component: a numeric date in the active language's order, a 24-hour clock including seconds and the browser's local time zone. The date and time stay on one line; history rows place the task ID and status together below the timestamp. The full timestamp and UTC offset are available in the title and accessible label; the original timestamp remains in `time.dateTime`. Server rendering and initial hydration show a Skeleton until the browser can format its local time.

Only settled success artifacts are previewed. PNG is capped at 20 MiB, dimensions at 4096, MIME/signature/IHDR/declared bytes/SHA256 verified against the owned detail; browser reads are also bounded. Video delivery is direct HTTPS from the three exact hosts enforced by backend `kie/video.go`: file.aiquickdraw.com, tempfile.aiquickdraw.com, tempfile.redpandaai.co, with no credentials, explicit port or fragment and an MP4 path. Links remain temporary, unauthenticated at the provider, generally retained for 14 days, without OneAster archival. No video proxy or auto-play.

## Consistency and budgets

The latest task on the current history page is selected automatically. New tasks, history selection (including reselecting the current row), and Refresh use a single bounded observer with 2/4/8/15 second backoff and a five-minute deadline including in-flight reads. Terminal states, errors and unknown stop observation. Refresh explicitly restarts the observation budget; stop aborts local observation. Neither action cancels the server task. The result header provides compact icon actions, while history and task metadata are collapsed. Accepted generation parameters remain visible and disabled using the submitted catalog snapshot. Stop retains the last queried status/history while disposing requests and previews. One list request, one selected detail request and one private image request maximum; replacing or disposing each aborts it and a monotonically increasing revision rejects late results. Identity/model/kind changes remount the private subtree and abort all requests; private blob URLs are revoked on selection change, stop and unmount. No timer or subscription survives disposal.

Core JSON responses are at most 2 MiB and PNG responses at most 20 MiB, with declared and streamed byte limits. Ordinary reads retain the short authenticated timeout. Generation submission shares a 600-second deadline across catalog, capabilities, reference upload and synchronous generation, independent of authentication (at most 10 seconds per auth request). Browser submissions allow 630 seconds including BFF overhead; other browser reads retain 60 seconds. Operations race abort/timeout, cancel body readers and remove listeners. Redirects are rejected, credentials omitted, browser and BFF use no-store and no-referrer for provider previews. Binary BFF memory is bounded by two PNG-sized buffers plus JSON metadata. Browser PNG memory is bounded by a single preview and transient buffer.

## Implementation and test plan

1. Define contract, translation delta and fixtures before implementation.
2. Implement the private Core projection/service, identity query adapter and thin GET route handlers.
3. Implement bounded browser adapter and isolated observable UI, composing current shadcn buttons and auth/navigation seams.
4. Verify strict filters, duplicate/unknown query rejection, owner/issuer mismatch before fetch, cross-owner/model/kind responses, supplier/private-field stripping, pagination integrity, status/error redaction, redirects, MIME/size/UTF-8 corruption, cancellation/timeout/reader cleanup, PNG mismatch and unsafe video vectors.
5. Verify anonymous/restoring/unavailable UI, pagination/detail/refresh/stop, image URL revoke and identity switching through public interfaces; integrate browser HTTP fixture journeys through the root harness.
6. Run targeted checks, independent adversarial review and report truthful full-gate limitations to the integrating root agent. Root owns app mounting, architecture server entry registration, CMS publication and shared E2E fixture installation.

## Impact map

New public exports: `media-studio/index.ts` (client component/contracts), `media-studio/server.ts` (server service/query parser). New BFF DTO, no external Core contract changes. One bounded, identity-scoped session recovery record is used for unconfirmed creation; no local media history or artifact persistence. Trial preparation, creation requests and reads are abortable; restarting creation after New generation, forgotten recovery data or paused access uses a new preparation revision, so stale Key/catalog data cannot enable submission; writes require same-origin verification. Frontend entry mounting and global CMS contract are integration changes owned by the root agent.

## Acceptance

- [x] API contract and ownership matrix verified.
- [x] Response boundedness, disposal and strict artifacts verified.
- [x] UI isolation, pagination, selection and private previews verified.
- [x] Integrated creation browser acceptance.
- [ ] Real v4 producer publication.
- [x] Final four-gate evidence recorded in VALIDATION.md.
- [ ] Independent PR review and exact-head CI.
