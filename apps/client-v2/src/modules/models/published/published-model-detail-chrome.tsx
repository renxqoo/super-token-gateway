import { PublishedLink } from '../../site';
import { ClosingCta } from '../../../components/ui/closing-cta';
import type { ModelCatalogResource } from '../model-catalog-contract';
import { landingActions } from './published-model-hero';
import type { PublishedModel, PublishedModelKind } from '../published-model-contract';
import { PublishedModelPriceSummary } from './published-model-price-summary';
import { OfficialTokenPriceView } from '../catalog/catalog-directory-price-view';
import { HeroPriceEstimator } from './hero-price-estimator';

export function heroShaderClass(kind: PublishedModelKind) {
  if (kind === 'image') return 'hero-shader-image';
  if (kind === 'video') return 'hero-shader-video';
  if (kind === 'audio') return 'hero-shader-audio';
  return 'hero-shader';
}

function pricingLinkClass(kind: PublishedModelKind, hasPricing: boolean) {
  if (!hasPricing) return 'text-on-surface-variant hover:underline';
  return kind === 'text' || kind === 'embedding'
    ? 'text-on-surface-variant transition-colors hover:text-foreground'
    : 'text-brand-secondary hover:underline';
}

export function HeroPriceCard({
  modelName,
  modelId,
  kind,
  quote,
  catalog,
  hasPricing,
  pricingLabel,
}: {
  modelName: string;
  modelId: string;
  kind: PublishedModelKind;
  quote: ModelCatalogResource;
  catalog: ModelCatalogResource;
  hasPricing: boolean;
  pricingLabel: string;
}) {
  return (
    <div className="rounded-3xl bg-surface-lowest p-6 text-foreground ambient-shadow-lg sm:p-7">
      <div className="mb-5 flex items-center justify-between gap-2">
        <h2
          className={
            kind === 'image' || kind === 'audio'
              ? 'font-heading text-base font-bold tracking-tight text-foreground'
              : 'font-heading text-base font-bold tracking-tight text-foreground sm:text-lg'
          }
        >
          {modelName} · {pricingLabel}
        </h2>
      </div>
      <PublishedModelPriceSummary catalog={quote} anchor={!hasPricing} />
      <UnlistedOfficialPrice catalog={catalog} modelId={modelId} />
      <HeroPriceEstimator kind={kind} detail={quote.status === 'available' ? quote.detail : null} />
      <nav aria-label={pricingLabel} className="mt-5 flex items-center pt-1 text-xs font-semibold">
        <a aria-label={pricingLabel} href="#pricing" className={pricingLinkClass(kind, hasPricing)}>
          {pricingLabel} ↓
        </a>
      </nav>
    </div>
  );
}

export function ModelDetailClosingCta({
  title,
  kind,
  description,
  trialLabel,
  hasGuide,
  documentationLabel,
  keyLabel,
  model,
  locale,
}: {
  title: string;
  kind: PublishedModelKind;
  description: string | null;
  trialLabel?: string;
  hasGuide: boolean;
  documentationLabel: string;
  keyLabel: string;
  model: PublishedModel;
  locale: string;
}) {
  if (![model.closingText, model.closingTitle, model.primaryCta, model.secondaryCta].some(Boolean))
    return null;
  const { trial, docs } = landingActions(model, locale, { trialLabel, documentationLabel });
  if (!trial && !hasGuide && !docs) return null;
  const contained = kind === 'text' || kind === 'embedding';
  const primaryClass =
    'inline-flex max-w-full items-center justify-center gap-2 rounded-full bg-white px-6 py-3 text-center text-sm font-semibold wrap-anywhere text-obsidian shadow-lg transition-transform hover:scale-[1.02] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white';
  const primary = trial ?? (hasGuide ? null : docs);
  const cta = (
    <ClosingCta
      variant={contained ? 'contained' : 'fullbleed'}
      className={kind === 'audio' ? 'dark-band-audio' : undefined}
      title={title}
      description={description}
      actions={
        <>
          {primary ? (
            <a href={primary.href} className={primaryClass}>
              {primary.label}
              <span aria-hidden="true">→</span>
            </a>
          ) : (
            <PublishedLink
              link={{ kind: 'action', action: 'console', section: 'keys', label: keyLabel }}
              className={primaryClass}
            >
              {keyLabel}
              <span aria-hidden="true">→</span>
            </PublishedLink>
          )}
          {docs && docs !== primary && (
            <a
              className="max-w-full rounded-full bg-white/12 px-6 py-3 text-center text-sm font-semibold wrap-anywhere text-white backdrop-blur-md transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
              href={docs.href}
            >
              {docs.label}
            </a>
          )}
        </>
      }
    />
  );
  return contained ? <div className="mx-auto max-w-[1240px] px-6 pb-20">{cta}</div> : cta;
}

function UnlistedOfficialPrice({
  catalog,
  modelId,
}: {
  catalog: ModelCatalogResource;
  modelId: string;
}) {
  const detail = catalog.status === 'available' ? catalog.detail : null;
  return detail?.modelName === modelId && !detail.available && detail.officialTokenPrice ? (
    <OfficialTokenPriceView price={detail.officialTokenPrice} />
  ) : null;
}
