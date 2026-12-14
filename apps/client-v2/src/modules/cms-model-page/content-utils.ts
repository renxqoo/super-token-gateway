import {
  getModelContentHref,
  isModelContentSlug,
  type ModelPageContent,
  type ModelExample,
} from '../model-content';

export function safeContentUrl(value?: string) {
  if (
    !value ||
    value.split('').some((character) => character.charCodeAt(0) <= 32 || character === '\\')
  )
    return null;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.protocol === 'https:') return value;
    if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      return value;
  } catch {
    return null;
  }
  return null;
}

function pricingAsText(page: ModelPageContent) {
  const rows = page.pricing.kind === 'unconfirmed' ? [] : page.pricing.rows;
  const sourceUrl = safeContentUrl(page.pricing.sourceUrl);
  return [
    `[${page.pricing.kind}]`,
    page.pricing.note,
    ...rows.flatMap((row) => {
      const variant = page.variants.find((item) => item.key === row.variantKey);
      return [
        `${row.label}: ${row.amount} ${row.currency} / ${row.unitQuantity} ${row.unitCode}`,
        row.listAmount === undefined
          ? ''
          : `List: ${row.listAmount} ${row.currency}; discount: ${page.pricing.discountPercent ?? 0}%`,
        row.variantKey ? `${variant?.label ?? row.variantKey} [${row.variantKey}]` : '',
        row.conditions,
        row.sourceUrl ? `${row.sourceLabel ?? ''}: ${safeContentUrl(row.sourceUrl) ?? ''}` : '',
        row.observedAt,
      ];
    }),
    sourceUrl ? `${page.pricing.sourceLabel ?? ''}: ${sourceUrl}` : '',
    page.pricing.observedAt,
  ];
}

export function contentAsText(page: ModelPageContent) {
  return [
    page.hero.title,
    page.hero.summary,
    ...page.hero.badges.map((badge) => badge.label),
    page.statusNote,
    page.overview.title,
    page.overview.body,
    ...page.specifications.map((item) => `${item.label}: ${item.value}`),
    ...page.highlights.flatMap((item) => [item.title, item.body]),
    ...page.useCases.flatMap((item) => [item.title, item.body]),
    ...page.limitations.flatMap((item) => [item.title, item.body]),
    ...page.variants.flatMap((variant) => [
      `${variant.label} [${variant.key}]: ${variant.modelId}`,
      variant.description,
    ]),
    ...page.examples.flatMap(exampleAsText),
    ...pricingAsText(page),
    page.integration.title,
    page.integration.body,
    ...page.integration.steps.flatMap((step) => [step.title, step.body]),
    safeContentUrl(page.integration.docsUrl),
    ...page.faq.flatMap((item) => [item.question, item.answer]),
    ...page.relatedModels
      .filter((model) => isModelContentSlug(model.slug))
      .flatMap((model) => [
        `${model.label}: ${getModelContentHref(model.slug, page.locale)}`,
        model.description,
      ]),
    ...page.publicSources
      .filter((source) => safeContentUrl(source.url))
      .flatMap((source) => [`${source.label}: ${source.url}`, source.checkedAt]),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function exampleAsText(example: ModelExample) {
  const { provenance } = example;
  return [
    `${example.title} [${example.key}]`,
    example.description,
    example.prompt,
    JSON.stringify(example.settings, null, 2),
    safeContentUrl(example.mediaUrl),
    safeContentUrl(example.posterUrl),
    example.alt,
    example.outputText,
    example.variantKey,
    provenance
      ? JSON.stringify({
          kind: provenance.kind,
          sourceLabel: provenance.sourceLabel,
          sourceUrl: safeContentUrl(provenance.sourceUrl) ?? undefined,
          createdAt: provenance.createdAt,
        })
      : '',
  ];
}
