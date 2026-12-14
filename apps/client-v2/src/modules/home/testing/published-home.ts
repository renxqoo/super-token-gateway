import type { PublishedModelCard } from '../../models';
import sample from './home.generated';
import { parsePublishedHome } from '../service/read-published-home.server';
export const connectionState = {
  title: 'Account activity stays in your console.',
  description:
    'Public pages do not display personal API keys, usage, balances or charges. Sign in to view your account data.',
};
export function publishedHomeFixture(locale: 'en' | 'zh' = 'en') {
  const source = structuredClone(sample);
  const home = parsePublishedHome(source, { locale: 'en' });
  if (locale === 'zh') {
    home.locale = 'zh';
    home.hero.title = '一个 API，接入主流 AI 模型。';
    home.discovery.title = '热门模型';
  }

  return home;
}

export function publishedHomeModelsFixture(): PublishedModelCard[] {
  const { groups } = publishedHomeFixture().discovery;
  return ['orion', 'lyra', 'vega', 'delta', 'echo', 'luna', 'io', 'titan'].map((name, index) => ({
    id: groups.flatMap((row) => row.models)[index],
    category: { key: 'text', name: 'Text', id: '00000000-0000-4000-8000-000000000517' },
    modelKind: groups[Math.floor(index / 2)].kind,
    developerId: null,
    preview: null,
    modelId: `published-${name}`,
    slug: `${name}-v1`,
    name: `${name[0]?.toUpperCase()}${name.slice(1)} v1`,
    developer: 'Published developer',
    tags: [],
    summary: 'A published model.',
    tasks: ['chat'],
    inputModalities: ['text'],
    outputModalities: ['text'],
    capabilities: [],
    specifications: {
      maxImagesPerRequest: null,
      videoMaxResolution: null,
      videoMaxDurationSeconds: null,
      dimensions: null,
      maxInputTokens: null,
      sampleRateHz: null,
      audioMaxDurationSeconds: null,
      languages: [],
      contextWindowTokens: 128000,
      maxOutputTokens: null,
      parameterCountBillions: null,
      licenseName: null,
      licenseUrl: null,
    },
    logo: null,
    cover: null,
    developerLogo: null,

    contentUpdatedAt: '2026-10-23T00:00:00.000Z',
    revision: 'published-r1',
  }));
}
