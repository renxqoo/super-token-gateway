import 'server-only';
import type { PublishedModelFacets } from '../../published-model-contract';
import { record, list, text, integer, flag, invalidModel } from './model-values.server';

export function parseModelFacets(value: unknown, locale: string): PublishedModelFacets {
  const source = record(value);
  return {
    locale,
    categories: facets(source.categories, true),
    developers: facets(source.developers),
    tasks: facets(source.tasks),
    inputModalities: facets(source.inputs),
    outputModalities: facets(source.outputs),
    capabilities: facets(source.capabilities),
  };
}

function facets(value: unknown, category = false) {
  const result = list(
    value,
    (entry) => {
      const source = record(entry);
      return {
        value: text(source.value, 1000),
        label: text(source.label, 1000),
        count: integer(source.count, category ? 0 : 1),
        ...(category && source.showInFilters !== undefined
          ? { showInFilters: flag(source.showInFilters) }
          : {}),
      };
    },
    10000,
  );
  if (new Set(result.map((entry) => entry.value)).size !== result.length) invalidModel();
  return result;
}
