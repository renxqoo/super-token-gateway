import type { ModelPageContent } from '../../model-content';

export function modelDocumentationDateLabels(page: ModelPageContent, locale: string) {
  const values = [
    page.updatedAt,
    page.pricing.observedAt,
    ...page.pricing.rows.map((row) => row.observedAt),
    ...page.publicSources.map((source) => source.checkedAt),
    ...page.examples.map((example) => example.provenance?.createdAt),
  ];
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  return Object.fromEntries(
    [...new Set(values)].flatMap((value) =>
      value && Number.isFinite(Date.parse(value)) ? [[value, format.format(new Date(value))]] : [],
    ),
  );
}
