import 'server-only';

import { readAvailableContent, ContentReadError } from '../../lib/content/server';
import { readModelIntegrations } from '../models/server';
import type { PublishedModelCard } from '../models/home';
import { homeMedia } from './home-showcase-contract';
import type { HomeApiExample } from './home-api-contract';
import type { PublicHome } from './published-home-contract';

export async function readHomeApi(
  locale: string,
  home: PublicHome,
  models: readonly PublishedModelCard[],
) {
  const examples = await Promise.all(
    homeMedia.map(async (medium): Promise<HomeApiExample> => {
      const selected = home.apiExamples.items.find((item) => item.kind === medium);
      const model = selected ? models.find((item) => item.id === selected.model) : undefined;
      const base = {
        medium,
        name: model?.name ?? null,
      };
      if (!model) return { ...base, state: 'empty', examples: [] };
      if (model.modelKind !== medium) return { ...base, state: 'unavailable', examples: [] };
      const data = await readAvailableContent(
        readModelIntegrations(model.slug, locale, { selection: {} }).catch((error: unknown) => {
          if (error instanceof ContentReadError && error.reason === 'not-found') return;
          throw error;
        }),
      );
      if (data === undefined) return { ...base, state: 'empty', examples: [] };
      if (!data || data.modelId !== model.modelId)
        return { ...base, state: 'unavailable', examples: [] };
      return {
        ...base,
        state: data.examples.length > 0 ? 'ready' : 'empty',
        modelId: data.modelId,
        examples: data.examples,
      };
    }),
  );
  return { examples };
}
