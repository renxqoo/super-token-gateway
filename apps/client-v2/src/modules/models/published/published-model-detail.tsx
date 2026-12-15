import { headingModel } from '../model-heading';
import { ContentRichText } from '../../../components/content';
import { showcaseExample } from '../showcase-contract';
import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import {
  getPublicModelPricing,
  trialKinds,
} from '../service/core/read-public-model-pricing.server';
import type { ModelCatalogResource } from '../model-catalog-contract';
import { ModelDetailHero } from './published-model-hero';
import { PreviewNotice, ModelExamples } from '../../cms-model-page';
import { PublishedModelSections } from './published-model-sections';
import {
  renderPublishedModelFaq,
  renderPublishedModelNotices,
  RelatedModels,
} from './published-model-overview';
import { renderPublishedModelIntegration } from './published-model-integration';
import { ModelPricingPanel } from '../pricing/model-pricing-panel';
import { getModelCapabilities } from '../capabilities/model-capability-data';
import { HeroSpecChipsRow } from './published-model-stitch-bands';
import {
  hasModelComparison,
  ModelComparisonMatrix,
  ModelEditorialSections,
  ModelBenefits,
  PricingNotes,
} from './published-model-comparison';
import {
  HeroPriceCard,
  ModelDetailClosingCta,
  heroShaderClass,
} from './published-model-detail-chrome';
import { ModelIntroduction } from './model-introduction';
import { visibleModelRichText } from './model-rich-text';
import {
  type PublishedModel,
  type PublishedModelCard,
  type PublishedModelKind,
} from '../published-model-contract';

const heroSpacing: Record<PublishedModelKind, string> = {
  text: 'pt-28 pb-[74px] lg:min-h-[622px]',
  embedding: 'pt-28 pb-20',
  image: 'pt-[100px] pb-20 lg:min-h-[583px]',
  video: 'pt-20 pb-20 lg:min-h-[508px]',
  audio: 'pt-24 pb-32 lg:min-h-[640px]',
};
function HeroBandShell({ kind, children }: { kind: PublishedModelKind; children: ReactNode }) {
  return (
    <div
      className={`${heroShaderClass(kind)} relative overflow-hidden ${heroSpacing[kind]} text-white`}
    >
      {(kind === 'image' || kind === 'video') && (
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-b from-transparent to-surface ${kind === 'video' ? 'h-32' : 'h-28'}`}
        />
      )}
      <div className="relative z-10 mx-auto max-w-[1240px] px-6">{children}</div>
    </div>
  );
}

export async function PublishedModelDetail({
  model,
  locale,
  formattingLocale,
  children,
  catalog,
  catalogHref,
  related = [],
  variants = [],
  comparisons = [],
  comparisonDimensions = [],
  structuredData,
  preview = false,
}: {
  model: PublishedModel;
  locale: string;
  formattingLocale: string;
  children?: ReactNode;
  catalog: ModelCatalogResource;
  catalogHref?: string;
  related?: (PublishedModelCard & { reason: string })[] | null;
  variants?: PublishedModelCard[];
  comparisons?: PublishedModelCard[];
  comparisonDimensions?: string[];
  structuredData?: string | null;
  preview?: boolean;
}) {
  const kind = model.modelKind;
  const [t, reference, errors, integration, faq, notices, messages, comparisonPrices] =
    await Promise.all([
      getTranslations({ locale, namespace: 'modelDetail' }),
      getTranslations({ locale, namespace: 'cmsModel' }),
      getTranslations({ locale, namespace: 'auth.errors' }),
      renderPublishedModelIntegration({ model, locale, preview }),
      renderPublishedModelFaq({ model, locale, kind }),
      renderPublishedModelNotices({ model, locale, formattingLocale }),
      getTranslations({ locale }),
      readComparisonPrices(comparisons, comparisonDimensions, locale),
    ]);
  const taskLabels = new Set(
    getModelCapabilities(model, 'tasks')
      .filter((entry) => entry.published)
      .map((entry) => messages(entry.label).toLocaleLowerCase(locale)),
  );
  const tags = model.tags.filter((tag) => !taskLabels.has(tag.name.toLocaleLowerCase(locale)));
  const { quote, catalogDetail, trialReady, hasPricing } = detailState(catalog, model, children);
  const hasCompare = hasModelComparison(model, comparisons, comparisonDimensions);

  return (
    <main
      id="main"
      className="@container relative min-h-[70vh] overflow-x-clip bg-surface [&_.rounded-full]:rounded-action"
      data-model-kind={kind}
    >
      {preview && <PreviewNotice />}
      {structuredData && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      )}
      <HeroBandShell kind={kind}>
        <ModelDetailHero
          model={model}
          modelId={model.modelId}
          kind={kind}
          locale={locale}
          formattingLocale={formattingLocale}
          catalogHref={catalogHref}
          variants={variants}
          hasTrial={trialReady}
          hasGuide={Boolean(integration)}
          specs={
            <HeroSpecChipsRow
              model={model}
              kind={kind}
              catalog={catalogDetail}
              formattingLocale={formattingLocale}
            />
          }
          price={
            <HeroPriceCard
              modelName={model.name}
              modelId={model.modelId}
              kind={kind}
              quote={quote}
              catalog={catalog}
              hasPricing={hasPricing}
              pricingLabel={reference('pricing')}
            />
          }
          t={t}
          reference={reference}
        />
      </HeroBandShell>
      <PublishedModelSections
        kind={kind}
        showcase={renderModelShowcase(model, kind, Boolean(children))}
        overview={
          <ModelIntroduction
            model={model}
            tags={tags}
            t={t}
            messages={messages}
            formattingLocale={formattingLocale}
          />
        }
        playground={renderTrial(children, model.playgroundIntro)}
        pricing={hasPricing ? renderPricing(model, quote, formattingLocale) : null}
        integration={integration}
        hasCompare={hasCompare}
        hasParameters={Boolean(model.documentation?.playground.fields.length)}
        hasFaq={Boolean(faq)}
      >
        <ModelEditorialSections model={model} />
        <ModelComparisonMatrix
          model={model}
          comparisons={comparisons}
          dimensions={comparisonDimensions}
          comparisonPrices={comparisonPrices}
          currentQuote={catalogDetail}
          locale={locale}
        />
        <SelectionAdvice model={model} hasCompare={hasCompare} />
        <ModelBenefits model={model} />
        {faq}
        <div className={`mx-auto max-w-[1240px] px-6 ${kind === 'text' ? 'pb-24' : 'pb-20'}`}>
          <RelatedModels
            related={related}
            locale={locale}
            kind={kind}
            title={messages('modelSections.relatedTitle')}
            errors={errors}
          />
          {notices}
        </div>
      </PublishedModelSections>
      <ModelDetailClosingCta
        description={model.closingText}
        model={model}
        locale={locale}
        documentationLabel={reference('readDocs')}
        title={model.closingTitle ?? messages('modelSections.startTitle', headingModel(model.name))}
        kind={kind}
        keyLabel={t('integration.manageKeys')}
        trialLabel={trialReady ? t('tryModel') : undefined}
        hasGuide={Boolean(integration)}
      />
    </main>
  );
}

function visibleCatalog(
  catalog: ModelCatalogResource,
  model: PublishedModel,
  kind: PublishedModelKind,
): ModelCatalogResource {
  const detail = catalog.status === 'available' ? catalog.detail : null;
  const hasMatchingCatalog =
    detail?.modelName === model.modelId &&
    (kind === 'audio'
      ? Boolean(detail.audioCapabilities)
      : detail.kind === (kind === 'embedding' ? 'text' : kind));
  if (catalog.status === 'unavailable') return catalog;
  if (!hasMatchingCatalog || !detail?.available) return { status: 'available', detail: null };
  if (kind !== 'embedding') return catalog;
  const priceGroups = detail.priceGroups.flatMap((group) => {
    const rates = group.rates.filter(({ category }) => category === 'input');
    return rates.length > 0 ? [{ ...group, rates }] : [];
  });
  return {
    status: 'available',
    detail: {
      ...detail,
      priceGroups,
      summaries: detail.summaries.filter(({ category }) => category === 'input'),
    },
  };
}

function renderModelShowcase(model: PublishedModel, kind: PublishedModelKind, hasTrial: boolean) {
  if (model.showcase.length === 0) return null;
  return (
    <ModelExamples
      examples={model.showcase.map(showcaseExample)}
      fields={model.documentation?.playground.fields ?? []}
      presentation="detail"
      hasTrial={hasTrial}
      kind={kind}
    />
  );
}

function renderTrial(children: ReactNode, intro: string | null) {
  return children ? (
    <>
      {intro && <p className="mb-4 text-on-surface-variant">{intro}</p>}
      {children}
    </>
  ) : null;
}

function renderPricing(
  model: PublishedModel,
  catalog: ModelCatalogResource,
  formattingLocale: string,
) {
  return (
    <div className="min-w-0 rounded-3xl bg-card px-4 py-6 ambient-shadow sm:p-7">
      <ModelPricingPanel model={model} catalog={catalog} formattingLocale={formattingLocale} />
      <PricingNotes model={model} />
    </div>
  );
}

function SelectionAdvice({ model, hasCompare }: { model: PublishedModel; hasCompare: boolean }) {
  if (hasCompare) return null;
  const advice = visibleModelRichText(model.selectionAdvice);
  if (!advice) return null;
  return (
    <div className="mx-auto mt-6 max-w-[1240px] px-6 text-sm text-on-surface-variant">
      <ContentRichText content={advice} />
    </div>
  );
}

function detailState(catalog: ModelCatalogResource, model: PublishedModel, children: ReactNode) {
  const kind = model.modelKind;
  const quote = visibleCatalog(catalog, model, kind);
  const catalogDetail = quote.status === 'available' ? quote.detail : null;
  const trialReady = Boolean(children && catalogDetail && trialKinds(catalogDetail).includes(kind));
  const hasPricing = Boolean(catalogDetail?.priceGroups.length) || model.pricingNotes.length > 0;
  return { quote, catalogDetail, trialReady, hasPricing };
}
async function readComparisonPrices(
  comparisons: PublishedModelCard[],
  dimensions: string[],
  locale: string,
) {
  if (!dimensions.includes('price') || comparisons.length === 0) return [];
  const prices = await getPublicModelPricing(
    comparisons.map((card) => card.modelId),
    { locale },
  );
  return prices.status === 'available' ? prices.models : [];
}
