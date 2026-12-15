import type { PublicNavigationMenu } from '../../src/modules/site';
import { creationShowcase } from './creation-fixture';
import { readPublishedTestMessages } from '../../src/i18n/testing/published-messages';
import homeEnglish from './fixtures/home.en.json';
import homeChinese from './fixtures/home.zh.json';
import homeArabic from './fixtures/home.ar.json';
import homeGerman from './fixtures/home.de.json';
import homeFrench from './fixtures/home.fr.json';
import siteEnglish from './fixtures/site.en.json';
import siteChinese from './fixtures/site.zh.json';
import siteArabic from './fixtures/site.ar.json';
import siteGerman from './fixtures/site.de.json';
import siteFrench from './fixtures/site.fr.json';
import models from './model-fixtures.json';

export const contentPublishedAt = '2026-10-23T00:00:00.000Z';
export const studioModelSlug = 'minimax-m3-1-flash';
export const studioModelId = 'MiniMax-M3.1-Flash';
export function fixtureId(id: number) {
  return `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`;
}
function locales(british: boolean) {
  return british ? ['en', 'zh', 'ar', 'de', 'fr', 'en-GB'] : ['en', 'zh', 'ar', 'de', 'fr'];
}
function translations(codes: string[], path: string) {
  return codes.map((locale) => ({
    locale,
    slug: path.split('/').at(-1) ?? '',
    canonicalPath: `/${locale}${path}`,
    updatedAt: contentPublishedAt,
    allowIndex: true,
  }));
}
export function publishedModels(locale: string, british: boolean) {
  const codes = locales(british);
  if (locale === 'cn') codes.push('cn');
  const base = locale === 'zh' ? models.orionZh : models.orionEn;
  const orion = {
    ...base,
    modelId: 'demo/orion.text-v1',
    presentation: { sortOrder: 1 },
    updatedAt: contentPublishedAt,
    contentLocales: codes,
    seo: { ...base.seo, canonicalPath: `/${locale}/models/${base.slug}` },
    summary: locale === 'en-GB' ? 'British English model publication.' : base.summary,
    translations: translations(codes, `/models/${base.slug}`),
  };
  const lyraCover = { ...models.lyraEn.logo, alt: 'CMS catalog cover' };
  const lyra = {
    ...models.lyraEn,
    showcase: publishedExampleCases(),
    cover: lyraCover,
    presentation: { sortOrder: 2 },
    updatedAt: contentPublishedAt,
    contentLocales: codes.filter((code) => code !== 'zh'),
    seo: {
      ...models.lyraEn.seo,
      image: lyraCover,
      canonicalPath: `/${locale}/models/${models.lyraEn.slug}`,
    },
    translations: translations(
      codes.filter((code) => code !== 'zh'),
      `/models/${models.lyraEn.slug}`,
    ),
  };
  return [
    ...(locale === 'zh'
      ? [minimaxModel(locale, codes), orion]
      : [minimaxModel(locale, codes), orion, lyra]),
    gptSolModel(locale, codes),
    ...mediaModels(locale, codes),
  ];
}
function publishedExampleCases() {
  return Array.from({ length: 5 }, (_, index) => ({
    id: fixtureId(720 + index),
    key: `example-${index + 1}`,
    title: `Published case ${index + 1}`,
    description: '',
    usage: 'preview',
    previewContext: {
      prompt: index === 0 ? '  Retain the leading spaces.\nSecond line.' : '',
      settings: {},
    },
    recipe: null,
    recipeHash: null,
    reuseNotice: null,
    mediaType: 'text',
    media: null,
    poster: null,
    alt: '',
    outputText: `Published output ${index + 1}`,
    provenance: {
      kind: 'model-output',
      sourceLabel: 'Published fixture',
      sourceUrl: null,
      createdAt: null,
    },
  }));
}

function selectSource<T>(locale: string, sources: Record<string, T>) {
  let language = locale;
  if (locale === 'en-GB') language = 'en';
  if (locale === 'cn') language = 'zh';
  const source = sources[language];
  if (!source) throw new Error('Unpublished test locale');
  return structuredClone(source);
}
function record(
  data: unknown,
  { british, seo, id, locale }: { british: boolean; seo: object; id: number; locale: string },
) {
  return {
    id: fixtureId(id),
    versionId: fixtureId(id + 1),
    publishedAt: contentPublishedAt,
    updatedAt: contentPublishedAt,
    data,
    seo,
    translations: translations([...new Set([...locales(british), locale])], ''),
    media: {},
    relations: {},
  };
}
function publishedSocialLinks(options: {
  socialLinksEmpty?: boolean;
  socialLinksMalformed?: boolean;
  socialLinksExpanded?: boolean;
}) {
  if (options.socialLinksMalformed) return null;
  if (options.socialLinksEmpty) return [];
  const labels = options.socialLinksExpanded
    ? Array.from(
        { length: 20 },
        (_, index) => `OneAster official developer platform community channel ${index + 1}`,
      )
    : ['GitHub', 'Discord', 'X', 'Community'];
  return labels.map((label, index) => ({
    id: fixtureId(550 + index),
    label,
    url: `https://community.example.test/${encodeURIComponent(label.toLowerCase())}`,
    icon: null,
  }));
}

function publishedQuickMenu() {
  return {
    shortcuts: [
      {
        id: fixtureId(521),
        icon: 'sparkles',
        link: { kind: 'internal', label: 'Published creation', path: '/create' },
      },
    ],
  };
}

export function publishedSite(
  locale: string,
  british: boolean,
  options: {
    creationShortcutEnabled?: boolean;
    socialLinksEmpty?: boolean;
    socialLinksMalformed?: boolean;
    socialLinksExpanded?: boolean;
  } = {},
) {
  const source = selectSource(locale, {
    en: siteEnglish,
    zh: siteChinese,
    ar: siteArabic,
    de: siteGerman,
    fr: siteFrench,
  });
  const data = {
    ...source,
    locale,
    header: options.creationShortcutEnabled
      ? { ...source.header, quickMenu: publishedQuickMenu() }
      : source.header,
    brand: {
      ...source.brand,
      tagline: locale === 'en-GB' ? 'OneAster British English publication' : source.brand.tagline,
    },
    footer: {
      ...source.footer,
      groups: [
        ...source.footer.groups,
        {
          id: fixtureId(520),
          title: 'OneAster',
          links: [
            { kind: 'internal', path: '/about', label: locale === 'zh' ? '关于我们' : 'About us' },
          ],
        },
      ],
      disclaimer: null,
      socialLinks: publishedSocialLinks(options),
    },
  };
  return record(data, {
    british,
    seo: { ...source.seo, canonicalPath: `/${locale}`, image: null },
    id: 501,
    locale,
  });
}
export function publishedNavigation(
  locale: string,
  creationEnabled = false,
  expanded = false,
): PublicNavigationMenu {
  let code = locale;
  if (code === 'en-GB') code = 'en';
  if (code === 'cn') code = 'zh';
  if (code !== 'en' && code !== 'zh' && code !== 'ar' && code !== 'de' && code !== 'fr')
    throw new Error('Unpublished test locale');
  const messages = readPublishedTestMessages(code);
  const items: PublicNavigationMenu['items'] = [
    {
      id: fixtureId(601),
      link: { kind: 'internal', label: messages.cmsModel.home, path: '/' },
      target: '_self',
    },
    {
      id: fixtureId(602),
      link: { kind: 'internal', label: messages.site.mainNavigation.models, path: '/models' },
      target: '_self',
    },
    {
      id: fixtureId(603),
      link: { kind: 'internal', label: messages.cmsModel.pricing, path: '/pricing' },
      target: '_self',
    },
    {
      id: fixtureId(604),
      link: { kind: 'internal', label: messages.site.mainNavigation.docs, path: '/docs' },
      target: '_self',
    },
  ];
  if (creationEnabled)
    items.splice(1, 0, {
      id: fixtureId(605),
      link: { kind: 'internal', label: 'Published creation', path: '/create' },
      target: '_self',
    });
  return {
    id: fixtureId(600),
    key: 'site-header',
    versionId: fixtureId(creationEnabled ? 607 : 606),
    updatedAt: contentPublishedAt,
    items: expanded ? overflowNavigationItems(locale) : items,
  };
}

function overflowNavigationItems(locale: string): PublicNavigationMenu['items'] {
  return Array.from({ length: 20 }, (_, index) => ({
    id: fixtureId(700 + index),
    link: {
      kind: 'internal',
      label: String(index + 1).padEnd(256, locale === 'ar' ? 'م' : 'W'),
      path: `/models?menu=${index + 1}`,
    },
    target: '_self',
  }));
}

export function publishedAbout(locale: string, british: boolean) {
  const title = locale === 'zh' ? '关于我们' : 'About us at OneAster';
  const description = locale === 'zh' ? '认识我们的团队' : 'Meet the OneAster team';
  const data = {
    body: {
      version: 1,
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'text', text: locale === 'zh' ? '我们的故事' : 'Our published story' },
          ],
        },
      ],
    },
  };
  return {
    ...record(data, {
      british,
      seo: { title, description, canonicalPath: `/${locale}/about`, allowIndex: true, image: null },
      id: 508,
      locale,
    }),
    translations: translations(locales(british), '/about'),
  };
}

export function publishedHome(locale: string, british: boolean) {
  const source = selectSource(locale, {
    en: homeEnglish,
    zh: homeChinese,
    ar: homeArabic,
    de: homeGerman,
    fr: homeFrench,
  });
  const { seo, ...data } = source;
  return record(data, {
    british,
    seo: { ...seo, canonicalPath: `/${locale}`, image: null },
    id: 503,
    locale,
  });
}
type PublishedModels = ReturnType<typeof publishedModels>;

export function publishedModelFacets(
  publication: PublishedModels,
  categoryPublication: PublishedModels,
  locale = 'en',
) {
  function counts(values: (model: PublishedModels[number]) => string[], matches = publication) {
    const result = new Map<string, number>();
    for (const model of matches)
      for (const value of new Set(values(model))) result.set(value, (result.get(value) ?? 0) + 1);
    return [...result]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([value, count]) => ({ value, label: value, count }));
  }
  const language = (['zh', 'ar', 'de', 'fr'] as const).find((value) => value === locale) ?? 'en';
  const categoryLabels = readPublishedTestMessages(language).catalog.publishedCategories;
  return {
    categories: (['text', 'image', 'video', 'audio', 'embedding'] as const).map((value) => ({
      value,
      label: categoryLabels[value],
      count: categoryPublication.filter((model) => model.category.key === value).length,
      showInFilters: value !== 'embedding',
    })),
    developers: counts((model) => [model.developer.id]).map((facet) => ({
      ...facet,
      label:
        publication.find((model) => model.developer.id === facet.value)?.developer.title ??
        facet.value,
    })),
    tasks: counts((model) => model.technicalCapabilities.tasks),
    inputs: counts((model) => model.technicalCapabilities.inputs),
    outputs: counts((model) => model.technicalCapabilities.outputs),
    capabilities: counts((model) => model.technicalCapabilities.features),
  };
}
function minimaxModel(locale: string, codes: string[]) {
  const base = locale === 'zh' ? models.orionZh : models.orionEn;
  return {
    ...base,
    technicalCapabilities: { ...base.technicalCapabilities, features: [] },
    id: fixtureId(10),
    versionId: fixtureId(110),
    modelId: studioModelId,
    slug: studioModelSlug,
    title: 'MiniMax M3.1 Flash',
    developer: { ...base.developer, id: fixtureId(202), title: 'MiniMax' },
    presentation: { sortOrder: 0 },
    updatedAt: contentPublishedAt,
    contentLocales: codes,
    summary:
      locale === 'zh'
        ? '通过已发布内容接口获取的文本模型。'
        : 'Text model from the published content API.',
    specifications: { text: { ...base.specifications.text, contextWindowTokens: 1_000_000 } },
    seo: {
      ...base.seo,
      title: 'MiniMax M3.1 Flash | OneAster',
      description:
        locale === 'zh'
          ? '通过已发布内容接口获取的文本模型。'
          : 'Text model from the published content API.',
      canonicalPath: `/${locale}/models/${studioModelSlug}`,
    },
    translations: translations(codes, `/models/${studioModelSlug}`),
  };
}
function gptSolModel(locale: string, codes: string[]) {
  const base = minimaxModel(locale, codes);
  const slug = 'gpt-6-sol';
  return {
    ...base,
    id: fixtureId(17),
    versionId: fixtureId(117),
    modelId: 'gpt-6-sol',
    slug,
    title: 'GPT-6 Sol',
    developer: { ...base.developer, id: fixtureId(203), title: 'OpenAI' },
    presentation: { sortOrder: 3 },
    summary: 'Published coding model fixture for the home preview.',
    seo: {
      ...base.seo,
      title: 'GPT-6 Sol | OneAster',
      canonicalPath: `/${locale}/models/${slug}`,
    },
    translations: translations(codes, `/models/${slug}`),
  };
}
const mediaDefinitions = [
  {
    id: 16,
    kind: 'seedance25',
    category: 'video',
    profileKey: 'core.video-tasks',
    flowKey: 'video.seedance-25-text',
    title: 'Seedance2.5',
    input: 'text',
    output: 'video',
    task: 'video-generation',
  },
  {
    id: 11,
    kind: 'image',
    category: 'image',
    profileKey: 'core.image-tasks',
    flowKey: 'image.generate',
    title: 'Image',
    input: 'text',
    output: 'image',
    task: 'image-generation',
  },
  {
    id: 12,
    kind: 'video',
    category: 'video',
    profileKey: 'core.video-tasks',
    flowKey: 'video.seedance-text',
    title: 'Video',
    input: 'text',
    output: 'video',
    task: 'video-generation',
  },
  {
    id: 13,
    kind: 'music',
    category: 'audio',
    profileKey: 'core.music-tasks',
    flowKey: 'music.generate',
    title: 'Music',
    input: 'text',
    output: 'audio',
    task: 'music-generation',
  },
  {
    id: 14,
    kind: 'asr',
    category: 'audio',
    profileKey: 'core.transcriptions',
    flowKey: 'audio.transcribe',
    title: 'ASR',
    input: 'audio',
    output: 'text',
    task: 'speech-recognition',
  },
  {
    id: 15,
    kind: 'h3',
    category: 'video',
    profileKey: 'core.video-tasks',
    flowKey: 'video.minimax-h3',
    title: 'H3',
    input: 'text',
    output: 'video',
    task: 'video-generation',
  },
];
function mediaModels(locale: string, codes: string[]) {
  return mediaDefinitions.map((definition, index) =>
    mediaModel(definition, { locale, codes, index }),
  );
}
type MediaDefinition = (typeof mediaDefinitions)[number];
function mediaModel(
  { id, kind, category, title, input, output, task }: MediaDefinition,
  { locale, codes, index }: { locale: string; codes: string[]; index: number },
) {
  const slug = `media-${kind}-v1`;
  const base = minimaxModel(locale, codes);
  return {
    ...base,
    id: fixtureId(id),
    versionId: fixtureId(100 + id),
    modelId: gatewayMediaModelId(kind),
    slug,
    title: `${title} task fixture`,
    developer: {
      ...base.developer,
      id: fixtureId(204),
      title: 'Media fixture provider',
      logo: null,
    },
    logo: null,
    summary:
      locale === 'zh'
        ? '用于浏览器回归的媒体历史接口测试内容。'
        : 'Media task history HTTP browser fixture.',
    category: { key: category, name: category, id: '00000000-0000-4000-8000-000000000517' },
    modelKind: category,
    ...mediaParameters({ kind, input, output, task }),
    ...creationShowcase(kind),
    specifications: {},
    presentation: { sortOrder: 10 + index },
    requestExamples: [mediaExample(kind)],
    specificationRows: [],
    integrationGuide: null,
    content: emptyMediaContent(),
    seo: {
      ...base.seo,
      title: `${kind} task fixture`,
      canonicalPath: `/${locale}/models/${slug}`,
      allowIndex: false,
    },
    translations: translations(codes, `/models/${slug}`).map((entry) => ({
      ...entry,
      allowIndex: false,
    })),
  };
}
function mediaParameters({
  kind,
  input,
  output,
  task,
}: Pick<MediaDefinition, 'kind' | 'input' | 'output' | 'task'>) {
  return {
    technicalCapabilities: {
      inputs: kind === 'image' || kind === 'video' ? [input, 'image'] : [input],
      outputs: [output],
      tasks: kind === 'image' ? [task, 'image-editing'] : [task],
      features: [],
    },
    ...(kind === 'h3' && {
      parameterReference: {
        fields: [
          {
            name: 'duration',
            label: 'Reference duration',
            type: 'number',
            min: 2,
            max: 10,
            defaultValue: 5,
          },
        ],
        scenarios: [],
      },
    }),
  };
}
function mediaExample(kind: string) {
  const definition = mediaDefinitions.find((entry) => entry.kind === kind);
  if (!definition) throw new Error('Unknown media fixture');
  return {
    id: '10000000-0000-4000-8000-000000000001',
    title: 'Default',
    description: 'HTTP fixture',
    recipeKeys: ['core.http'],
    flowKey: definition.flowKey,
    requestValues: {},
  };
}
function emptyMediaContent() {
  return {
    overview: null,
    strengths: null,
    limitations: null,
    useCases: [],
    selectionAdvice: null,

    faq: [],
    sources: [],
  };
}

function gatewayMediaModelId(kind: string) {
  if (kind === 'image') return 'nano-banana-pro';
  if (kind === 'video') return 'runway';
  return `media-fixture/${kind}-v1`;
}
