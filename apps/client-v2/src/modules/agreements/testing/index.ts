import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { parsePublicRichText } from '../../../components/content';
const source = z
  .record(
    z.string(),
    z.object({
      slug: z.string(),
      title: z.string(),
      lastUpdated: z.string(),
      contentLocales: z.array(z.string()),
      content: z.unknown(),
    }),
  )
  .parse(
    JSON.parse(
      readFileSync(
        resolve(
          dirname(fileURLToPath(import.meta.url)),
          '../../../../docs/contracts/agreements.en.json',
        ),
        'utf8',
      ),
    ),
  );
const contentPublishedAt = '2026-10-23T00:00:00.000Z';
function fixtureId(id: number) {
  return `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
}

export function publishedAgreements() {
  return Object.entries(source).map(([slug, data], index) => {
    const content = parsePublicRichText(data.content);
    if (!content) throw new Error('Missing agreement content');
    return {
      ...structuredClone(data),
      content,
      id: fixtureId(900 + index * 2),
      versionId: fixtureId(901 + index * 2),
      updatedAt: contentPublishedAt,
      seo: {
        title: data.title,
        description: '',
        canonicalPath: `/en/legal/${slug}`,
        allowIndex: true,
        image: null,
      },
      translations: [
        {
          locale: 'en',
          slug,
          canonicalPath: `/en/legal/${slug}`,
          updatedAt: contentPublishedAt,
          allowIndex: true,
        },
      ],
    };
  });
}
