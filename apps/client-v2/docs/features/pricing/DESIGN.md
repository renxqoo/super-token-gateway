# Pricing

`/[locale]/pricing` is the public pricing directory. It belongs to the shared `(site)` route group, which supplies the same SiteFrame, header, footer and root marketplace theme as the homepage, Models and local Docs. The shared navigation and pricing links target this page; the complete directory starts at `#model-rates`.

The page follows the reference pricing page's introduction, media rates, token rates, account controls, FAQ and closing action structure. It does not reproduce another platform's prices, trial credits, payment methods, discounts or enterprise promises.

Normal requests stream the directory independently. Without JavaScript, its loading region exposes a native link to `/{locale}/pricing?pricing=full#model-rates`. This complete mode awaits the same published directory on the server and renders it without a local Suspense boundary, so the table does not depend on script-driven fragment replacement. The old homepage `pricing=full` shortcut carries the same parameter to Pricing. Canonical metadata always targets the localized Pricing path without the query.

Prices use compact explicit units, such as `0.8 credits/image`, `8 credits/second` and `1 credits/1M tokens`, localized where appropriate. Insignificant trailing zeros are removed without changing credit precision. The shared catalog table's optional `showUnits` mode exposes its already formatted units on this page; other consumers retain their current presentation.

Model identity, category, specifications, capabilities, FAQ and editorial actions come from new-cms. The directory reads every published catalog page and displays supported models only. Core supplies credit-denominated rates through the existing public catalog and alias lookup. Missing or unavailable rates remain explicit; zero is displayed only when Core actually publishes zero. CMS failures never substitute local models or FAQ. Core-only entries are excluded because they lack published product content.

Alias lookups are isolated per published model in batches of at most 100 concurrent reads, so a failed or malformed alias cannot hide valid rates for other models. The directory exposes partial unavailability while retaining successful quotes. The browse-pricing anchor relies on the existing document scroll padding without adding a second offset.

The directory supports local model/provider search and category selection. Language models directly reuse the models page's catalog pricing table and input/output/context columns. Media tables use the same table primitives and model identity, with image/video groups and a starting-price column. Each billing category displays its actual minimum published rate with an explicit unit, never a minimum–maximum range or a conversion between credits and USD. Model detail links expose all conditional rates. Other published categories retain their own section. Tables scroll within their container on narrow LTR and RTL screens. Search and filters derive their results without effects or persisted user state.

Pricing interface text lives in the module's next-intl namespace, merged with the parent messages. It does not change the remote v11 message contract. Server metadata uses localized interface text and the enabled language publication. The CMS-owned sitemap remains unchanged.

The rate directory shares the homepage's category toolbar. A thin underline marks the selected category, and the search field sits below the categories on narrow screens. Search filters rates as the user types.

Pricing and Models consume the same published category order, names and filter visibility from new-cms. Categories hidden from the filter can still appear under All. Pricing uses the model technical type to group rates.

Verification covers catalog pagination and aliases, missing and unavailable rates, search/category combinations, real CMS FAQ, localized navigation, conditional price previews, desktop/narrow/RTL overflow, and repository lint, types, build, unit coverage and development/production smoke checks.
