# Model documentation integration

PR #6 is integrated into the published platform introduced by PR #5. The only public model route remains /{locale}/models/{slug}. Published languages, the existing detail layout, Core quotes and real Studio remain authoritative. The former [segment] routes, root layout and static-model fallbacks are retired during the migration.

## Publication contract

The model detail DTO gains a required, nullable documentation field. A non-null value uses the existing ModelPageContent schemaVersion 1 for variants, recursive parameters and constraints, media examples, sources, reference prices and integration material. Documentation shares the model publication snapshot and must match its locale, slug and uniquely bound model identifier. Model logo and developerLogo remain independent. The model-documentation.v1 profile includes both developerLogo and documentation. CMS publishes these fields in one frozen snapshot.

Public documentation is composed within the existing detail. Main overview, FAQ, language navigation and SEO remain part of the main published model. Runtime prices and billing continue to come from Core. Reference price sources and units remain visible.

## Interactions and messages

Variant selection, typed parameter editing, local validation, request mapping copies and media provenance remain available. The reference editor derives field errors and normalized JSON in the browser. It has no execution endpoint, response panel or API contract download. Real Studio continues to use Core; reference inputs do not replace its execution contract.

The current unnumbered message contract includes cmsModel and its ICU constraints. Static JSON is limited to types, publication seeds and tests. Production copy comes from current published CMS messages without a client-selected message version.

## Preview and validation

Preview uses CMS control GET /api/content/models/{slug}/preview?locale={locale} with Bearer HMAC v2 claims {v:2,scope:model-documentation,slug,locale,exp}. The frontend entry /api/model-preview validates the exact scope and existing published parent before setting its short-lived cookie and redirecting to the canonical model URL. All preview responses use private no-store, noindex/nofollow and no-referrer. Only supplemental documentation drafts under a published model can be previewed.

Lint, typecheck, build, test and browser regressions must pass before submission. Real-service acceptance uses the user-provided Core endpoint and the compatible delivery instance supplied by the CMS developer. HTTP fixtures do not prove real publication. Desktop and narrow-screen journeys retain screenshots and redacted results. Acceptance does not submit generation, payment or key mutations.
