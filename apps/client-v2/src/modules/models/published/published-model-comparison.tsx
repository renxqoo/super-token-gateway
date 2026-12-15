import { headingModel } from '../model-heading';
import type { ModelCatalogDetail } from '../model-catalog-contract';
import type { CoreModelPricing } from '../public-model-pricing-contract';
import { CatalogDirectoryPriceView } from '../catalog/catalog-directory-price-view';
import { Globe, KeyRound, Layers } from 'lucide-react';
import { ExampleMedia } from '../../cms-model-page';
import { showcaseExample } from '../showcase-contract';
import { cn } from '../../../lib/cn';
import { ModelDarkActionBand, ModelEvidence } from './published-model-stitch-bands';
import { Link } from '../../../lib/navigation';
import { ContentRichText } from '../../../components/content';
import { visibleModelRichText } from './model-rich-text';
import type {
  PublishedModel,
  PublishedModelCard,
  PublishedModelKind,
} from '../published-model-contract';
import { ModelCapabilities } from '../capabilities/model-capabilities';
import { useTranslations } from '../../../lib/i18n';

function value(card: PublishedModelCard, key: string, locale: string) {
  if (key === 'inputs' || key === 'outputs' || key === 'tasks') {
    const scopes = { inputs: 'input', outputs: 'output', tasks: 'tasks' } as const;
    return <ModelCapabilities model={card} scope={scopes[key]} variant="inline" />;
  }
  const specs = card.specifications;
  const fields: Record<string, string | number | undefined | null> = {
    contextWindowTokens: specs.contextWindowTokens,
    maxOutputTokens: specs.maxOutputTokens,
    maxResolution: card.modelKind === 'image' ? specs.imageMaxResolution : specs.videoMaxResolution,
    maxDurationSeconds:
      card.modelKind === 'audio' ? specs.audioMaxDurationSeconds : specs.videoMaxDurationSeconds,
    dimensions: specs.dimensions,
    sampleRateHz: specs.sampleRateHz,
  };
  const raw = fields[key];
  if (typeof raw === 'number') return new Intl.NumberFormat(locale).format(raw);
  return raw === '' ? '—' : (raw ?? '—');
}
function cardColumns(count: number) {
  return cn(
    'grid grid-cols-1 gap-6',
    count === 2 && 'md:grid-cols-2',
    count > 2 && 'md:grid-cols-3',
  );
}
function comparisonSpacing(kind: PublishedModelKind) {
  return cn('mx-auto max-w-[1240px] px-6 pt-20', kind === 'text' && 'pt-24');
}
export function hasModelComparison(
  model: PublishedModel,
  comparisons: PublishedModelCard[],
  dimensions: string[],
) {
  return comparisons.length > 0 && (dimensions.length > 0 || model.comparisonRows.length > 0);
}

export function ModelComparisonMatrix({
  model,
  comparisons,
  dimensions,
  comparisonPrices = [],
  currentQuote,
  locale,
}: {
  model: PublishedModel;
  comparisons: PublishedModelCard[];
  dimensions: string[];
  comparisonPrices?: readonly CoreModelPricing[];
  currentQuote?: ModelCatalogDetail | null;
  locale: string;
}) {
  const t = useTranslations('modelSections');
  const reference = useTranslations('cmsModel');
  if (!hasModelComparison(model, comparisons, dimensions)) return null;
  const advice = visibleModelRichText(model.selectionAdvice);
  const cards = [model, ...comparisons];
  const kind = model.modelKind;
  const highlightClass = ['text', 'embedding', 'image'].includes(kind)
    ? 'bg-tertiary-container/10 dark:bg-tertiary-container/12'
    : 'bg-secondary-container/35 dark:bg-brand-secondary/15';
  return (
    <section id="compare" className={comparisonSpacing(kind)}>
      <h2 className="mb-8 font-heading text-3xl font-extrabold tracking-tight text-foreground">
        {t('comparisonTitle', headingModel(model.name))}
      </h2>
      <div className="overflow-hidden rounded-3xl bg-card p-2 ambient-shadow sm:p-6 lg:p-8">
        <div
          tabIndex={0}
          role="region"
          aria-label={t('compare')}
          className="overflow-x-auto rounded-2xl focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <table className="w-full table-fixed border-separate border-spacing-0 text-start text-sm wrap-anywhere max-md:block">
            <thead className="max-md:block">
              <tr className="text-on-surface-variant max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-1">
                <th className="w-32 px-4 py-4 text-start font-semibold max-md:sr-only" scope="col">
                  {reference('specifications')}
                </th>
                {cards.map((card) => (
                  <th
                    key={card.id}
                    scope="col"
                    className={cn(
                      'px-3 py-2 text-start font-heading text-xs font-bold text-foreground md:px-4 md:py-4 md:text-sm',
                      card.id === model.id && 'rounded-t-2xl max-md:rounded-lg',
                      card.id === model.id && highlightClass,
                    )}
                  >
                    {card.id === model.id ? (
                      card.name
                    ) : (
                      <Link
                        className="text-brand-secondary underline decoration-brand-secondary/40 underline-offset-4 hover:decoration-current"
                        href={`/models/${card.slug}`}
                      >
                        {card.name}
                      </Link>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="max-md:block">
              {model.comparisonRows.map((dimension) => (
                <ComparisonRow
                  key={`custom-${dimension.label}`}
                  label={dimension.label}
                  cards={cards}
                  highlightClass={highlightClass}
                  renderValue={(card) =>
                    card.id === model.id
                      ? dimension.currentValue
                      : (dimension.alternatives.find((item) => item.documentId === card.id)
                          ?.value ?? '—')
                  }
                />
              ))}
              {dimensions.map((key) => (
                <ComparisonRow
                  key={key}
                  label={key === 'price' ? reference('pricing') : dimensionTitle(t, key)}
                  cards={cards}
                  highlightClass={highlightClass}
                  renderValue={(card) =>
                    key === 'price' ? (
                      <Link
                        className="font-semibold text-brand-secondary hover:underline"
                        aria-label={`${card.name} · ${t('price')}`}
                        href={`/models/${card.slug}#pricing`}
                      >
                        <ComparisonPrice
                          card={card}
                          quote={
                            card === model
                              ? currentQuote
                              : comparisonPrices.find((price) => price.modelId === card.modelId)
                          }
                          fallback={t('price')}
                        />
                      </Link>
                    ) : (
                      value(card, key, locale)
                    )
                  }
                />
              ))}
            </tbody>
          </table>
        </div>
        {advice && (
          <div className="mt-6 rounded-2xl bg-surface-low px-5 py-3.5 text-xs text-foreground">
            <ContentRichText content={advice} />
          </div>
        )}
      </div>
    </section>
  );
}
function ComparisonRow({
  label,
  cards,
  highlightClass,
  renderValue,
}: {
  label: string;
  cards: PublishedModelCard[];
  highlightClass: string;
  renderValue: (card: PublishedModelCard) => React.ReactNode;
}) {
  return (
    <tr className="max-md:mt-3 max-md:block">
      <th
        scope="row"
        className="border-t border-divider px-3 py-3 text-start font-bold text-foreground max-md:block max-md:w-full md:px-4 md:py-4 md:font-semibold md:text-on-surface-variant"
      >
        {label}
      </th>
      {cards.map((card, index) => (
        <td
          key={card.id}
          data-model={card.name}
          className={cn(
            'px-3 py-2.5 text-[13px] leading-relaxed text-on-surface-variant max-md:grid max-md:grid-cols-[42%_1fr] max-md:items-baseline max-md:gap-3 max-md:rounded-lg max-md:before:text-xs max-md:before:font-medium max-md:before:text-on-surface-variant max-md:before:content-[attr(data-model)] md:border-t md:border-divider md:px-4 md:py-4 md:text-sm',
            index === 0 && 'font-medium text-foreground',
            index === 0 && highlightClass,
          )}
        >
          <div className="min-w-0">{renderValue(card)}</div>
        </td>
      ))}
    </tr>
  );
}

export function ModelEditorialSections({ model }: { model: PublishedModel }) {
  const t = useTranslations('modelSections');
  const { useCases: cases } = model;
  const casesLabel = t('casesTitle', headingModel(model.name));
  const benchmarks = visibleModelRichText(model.benchmarks);
  const articles = cases.map((item) => {
    const sample = model.showcase.find((entry) => entry.id === item.showcaseId);
    return (
      <article className="rounded-3xl bg-card p-7 ambient-shadow" key={item.title}>
        <small>{item.audience}</small>
        <h3 className="font-heading text-base font-bold text-foreground">{item.title}</h3>
        <p className="mt-2 text-sm leading-relaxed text-on-surface-variant">{item.task}</p>
        <p className="mt-3 text-sm">
          {item.input} → {item.result}
        </p>
        {sample && (
          <details className="mt-4 border-t border-divider pt-3">
            <summary className="cursor-pointer rounded-md text-sm font-semibold text-brand-secondary focus-visible:outline-2 focus-visible:outline-ring">
              {sample.title}
            </summary>
            <div className="mt-3">
              <ExampleMedia example={showcaseExample(sample)} presentation="detail" />
            </div>
          </details>
        )}
      </article>
    );
  });
  return (
    <>
      {(benchmarks !== null || model.highlights.length > 0) && (
        <h2 className="mx-auto max-w-[1240px] px-6 pt-8 pb-10 font-heading text-3xl font-extrabold tracking-tight sm:text-4xl">
          {t('actionTitle', headingModel(model.name))}
        </h2>
      )}
      {benchmarks && (
        <section className="mx-auto max-w-[1240px] px-6 pb-16">
          <h2 className="mb-8 font-heading text-3xl font-extrabold tracking-tight text-foreground">
            {t('benchmarkTitle')}
          </h2>
          <div className="min-w-0 rounded-3xl bg-card p-6 ambient-shadow sm:p-8">
            <ContentRichText content={benchmarks} variant="editorial" />
          </div>
        </section>
      )}
      <ModelDarkActionBand model={model} />
      {cases.length > 0 && (
        <section className={comparisonSpacing(model.modelKind)}>
          <h2 className="mb-8 font-heading text-3xl font-extrabold tracking-tight text-foreground">
            {casesLabel}
          </h2>
          <div className={cardColumns(articles.length)}>{articles}</div>
        </section>
      )}
    </>
  );
}

export function PricingNotes({ model }: { model: PublishedModel }) {
  return model.pricingNotes.map((note) => (
    <aside
      key={note.body}
      className="mt-5 rounded-2xl bg-secondary-container/45 p-4 text-xs text-on-secondary-container"
    >
      {note.body}
      <ModelEvidence model={model} sourceId={note.sourceId} />
    </aside>
  ));
}

export function ModelBenefits({ model }: { model: PublishedModel }) {
  const t = useTranslations('modelSections');
  const kind = model.modelKind;
  if (model.platformBenefits.length === 0) return null;
  const cards = model.platformBenefits.map((item, index) => ({
    ...item,
    icon: [Layers, KeyRound, Globe][index % 3],
    tone: [
      'bg-primary/10 text-primary',
      'bg-secondary-container text-on-secondary-container',
      'bg-tertiary-container/20 text-tertiary',
    ][index % 3],
  }));
  const isBoxedIcon = kind === 'text' || kind === 'embedding';
  const isTextOnly = kind === 'audio';

  return (
    <section className={comparisonSpacing(kind)}>
      <h2 className="mb-8 font-heading text-3xl font-extrabold tracking-tight text-foreground">
        {t('benefitsTitle', headingModel(model.name))}
      </h2>
      <div className={cardColumns(cards.length)}>
        {cards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.id ?? card.title}
              className="min-w-0 rounded-3xl bg-card p-7 wrap-anywhere ambient-shadow"
            >
              {!isTextOnly &&
                (isBoxedIcon ? (
                  <span
                    className={cn(
                      'mb-4 inline-flex size-10 items-center justify-center rounded-2xl',
                      card.tone,
                    )}
                  >
                    <Icon className="size-5" aria-hidden="true" />
                  </span>
                ) : (
                  <Icon className={cn('mb-4 size-6', card.tone)} aria-hidden="true" />
                ))}
              <h3 className="font-heading text-base font-bold text-foreground">{card.title}</h3>
              {card.description && (
                <p className="mt-2 text-sm leading-relaxed whitespace-pre-wrap text-on-surface-variant">
                  {card.description}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function dimensionTitle(t: ReturnType<typeof useTranslations<'modelSections'>>, key: string) {
  const fields = [
    'contextWindowTokens',
    'maxOutputTokens',
    'maxResolution',
    'maxDurationSeconds',
    'dimensions',
    'sampleRateHz',
    'inputs',
    'outputs',
    'tasks',
    'price',
  ] as const;
  const field = fields.find((entry) => entry === key);
  return field ? t(field) : key;
}

function ComparisonPrice({
  card,
  quote,
  fallback,
}: {
  card: PublishedModelCard;
  quote: ModelCatalogDetail | CoreModelPricing | null | undefined;
  fallback: string;
}) {
  if (
    !quote?.available ||
    quote.modelName !== card.modelId ||
    quote.pricingStatus !== 'available' ||
    !quote.directoryPrice
  )
    return fallback;
  return <CatalogDirectoryPriceView value={quote.directoryPrice} variant="table" />;
}
