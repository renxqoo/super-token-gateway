历史快照：正式首页统一迁移前的预览设计；不描述当前路由、数据兜底或主题。当前实现见 [公开界面](../architecture/public-ui.md)。

# Home v3 preview

`/home-v3` is an independent English-language preview with its own root layout and `noindex, nofollow` metadata. It is not included in the sitemap or production navigation. The proxy exception matches only the exact preview route and its optional trailing slash.

The page follows a compact progression: immersive model showcase, model discovery, integration examples and platform facts, account controls, and a closing action. Its marketplace theme follows WaveSpeed's dark visual direction: neutral black and gray surfaces, white primary actions, lime highlights, the existing corners and typography. OneAster branding, content, layout and interactions remain its own. A 1280px content width and responsive gutters keep the page consistent. On narrow screens the hero follows its content height; text outputs receive a separate panel instead of overlapping the platform message.

## Theme configuration

`src/app/theme.css` is the configuration source for home-v3, the model catalog and model detail. All three select `data-theme="marketplace"`; home-v3 does not override palette variables inside JSX. The configuration includes surfaces, text, actions, selection, borders, focus, typography, control/card/panel radii, content widths, media overlays, model-cover fallbacks, code syntax colors and decorative gradients. `src/app/globals.css` exposes these values to component-owned Tailwind utilities. Layout and responsive composition stay in their owning components.

The existing Inter font, font weights, title sizes and radii remain unchanged; shared title metrics and radii are theme variables. The palette follows the reference dashboard's rendered elements: `.ws-bg` uses `#080608`, main panels use `#171717`, statistic/code surfaces use `#18181b`, primary actions use white with `#171717` text, and the announcement/Hot accent uses `#d4ff00`. Selected controls remain white or neutral gray; lime is reserved for small highlights. These applied styles, rather than unused framework color declarations, define the theme. The existing home-v2 preview retains a separate theme definition in the same configuration file. The published homepage and console keep their existing theme. Shared preview components consume semantic variables, including dedicated media tokens so text over photographs remains readable independently of the page palette.

The model toolbar groups category selection and catalog search. Search submits the trimmed query, selected category and callable filter to the published catalog. Category selection is independent from the hero. Loading uses a model-card skeleton; empty and unavailable states remain explicit and provide a catalog destination. No model records or prices are substituted.

The integration panel keeps modality and language selection separate. Its dark code surface has a bounded, keyboard-scrollable viewport; copying always retains the complete published request. Requirements, model documentation and copy failures remain available. Platform facts use the published catalog count and verified account capabilities.

## Reuse and boundaries

- `src/app/home-v3` owns metadata, root layout, server reads and independent Suspense sections.
- `src/modules/home-v3` owns presentation, interactions and its additional interface messages.
- The explicit `home-v2` client entry exposes the existing brand, navigation, actions, model cards, media player, API code panel, interface messages and data contracts required by both previews. Presentation options default to the existing v2 appearance.
- The existing `home-v2/server` entry supplies showcase, catalog and API readers. Content and examples come from new-cms; current OneAster prices come from Core. There are no new HTTP contracts, environment variables, persistent state or model execution paths.
- Shared media lifecycle and code-copy behavior remain in one implementation. Text output can render in a contained panel. The shared model code renderer supports a subtle dark presentation while retaining its default appearance elsewhere.

## Validation

Verify category and language switching, exact code copying, catalog search destinations, honest empty and unavailable states, source attribution, supported trial links, media cleanup and reduced motion. Check desktop composition and narrow LTR/RTL overflow, navigation dismissal and focus restoration. Run the repository lint, typecheck, production build and test gates, plus the focused home-v3 browser regression and existing home-v2 regressions for shared components.

The localized pricing route reuses the home-v3 header and footer in its own `(pricing)` route group. Shared navigation accepts localized destinations while the preview keeps its original layout and defaults. Its Pricing links open `/en/pricing`.
