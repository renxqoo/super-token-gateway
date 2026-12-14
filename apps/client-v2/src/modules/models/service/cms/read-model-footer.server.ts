import 'server-only';
import { cache } from 'react';
import { readAvailableContent } from '../../../../lib/content/server';
import type { ModelFooterGroup } from '../../model-footer-contract';
import { invalidModel } from './model-values.server';
import { getPublishedModels } from './read-published-models.server';

export const getModelFooterGroups = cache(async (locale: string): Promise<ModelFooterGroup[]> => {
  const categories = ['text', 'image', 'video', 'audio', 'embedding'] as const;
  const groups = await Promise.all(
    categories.map((category) => readAvailableContent(readGroup(locale, category))),
  );
  return groups.filter((group) => group !== null);
});

async function readGroup(locale: string, category: ModelFooterGroup['category']) {
  const readPage = (page: number) =>
    getPublishedModels(locale, { category, page, limit: 100, sort: 'order' });
  const first = await readPage(1);
  if (!first.totalDocs) return null;
  const label = first.facets.categories.find((facet) => facet.value === category)?.label;
  if (!label) invalidModel();

  const models: ModelFooterGroup['models'] = [];
  const ids = new Set<string>();
  const slugs = new Set<string>();
  for (let page = 1; page <= first.totalPages; page++) {
    const current = page === 1 ? first : await readPage(page);
    if (current.totalDocs !== first.totalDocs) invalidModel();
    for (const model of current.docs) {
      if (model.category.key !== category || ids.has(model.id) || slugs.has(model.slug))
        invalidModel();
      ids.add(model.id);
      slugs.add(model.slug);
      models.push({ slug: model.slug, name: model.name });
    }
  }
  return { category, label, models };
}
