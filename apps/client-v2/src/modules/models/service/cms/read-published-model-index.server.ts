import 'server-only';
import { parseCategory } from './parse-model-card.server';
import { cache } from 'react';
import { ContentReadError, readContentExport } from '../../../../lib/content/server';
import { isContentId } from '../../../../lib/content/content-id';
import {
  contentRecord as record,
  contentText as text,
  contentId as id,
  uniqueContent,
  invalidContent as invalid,
} from '../../../site/server';
import type { PublishedModelIndex } from '../../model-index-contract';

export const getPublishedModelIndex = cache(
  async (locale: string): Promise<PublishedModelIndex> => {
    try {
      const models = uniqueContent(
        (await readContentExport('/v1/public/index', { kind: 'model-guides', locale })).map(
          (entry) => {
            const source = record(entry);
            if (
              !isContentId(source.id) ||
              Object.keys(source).some(
                (key) =>
                  !['id', 'slug', 'title', 'summary', 'modelId', 'category', 'modelKind'].includes(
                    key,
                  ),
              )
            )
              invalid();
            return {
              id: source.id,
              slug: id(source.slug),
              name: text(source.title, 256),
              summary: text(source.summary, 2000),
              modelId: text(source.modelId, 200),
              ...parseCategory(source),
            };
          },
        ),
        (model) => model.id,
      );
      if (new Set(models.map((model) => model.slug)).size !== models.length) invalid();
      return { status: 'available', models };
    } catch (error) {
      if (!(error instanceof ContentReadError)) throw error;
      return { status: 'unavailable', models: [] };
    }
  },
);
