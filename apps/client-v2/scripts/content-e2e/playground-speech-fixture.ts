import { fixtureId, publishedModels } from './content-fixtures';

export function speechModelFixture(path: string, locale: string, british: boolean) {
  const reading = path === '/v1/public/models/media-recognition-v1';
  const slug = reading ? 'media-recognition-v1' : 'media-speech-v1';
  if (path !== `/v1/public/models/${slug}`) return null;
  const [base] = publishedModels(locale, british);
  return {
    ...base,
    id: fixtureId(960),
    versionId: fixtureId(961),
    modelId: reading ? 'playground-audio-fixture' : 'voice/model',
    slug,
    title: 'Speech fixture',
    category: { key: 'audio', name: 'audio', id: '00000000-0000-4000-8000-000000000517' },
    modelKind: 'audio' as const,
    technicalCapabilities: {
      inputs: [reading ? 'audio' : 'text'],
      outputs: [reading ? 'text' : 'audio'],
      tasks: [reading ? 'speech-recognition' : 'speech-generation'],
      features: [],
    },
    specifications: {},
    requestExamples: audioExamples(reading),
    specificationRows: [],
    integrationGuide: null,
    parameterReference: {
      fields: reading
        ? []
        : [
            {
              name: 'voice',
              label: 'Voice',
              type: 'select',
              defaultValue: 'alloy',
              options: [
                { label: 'Alloy', value: 'alloy' },
                { label: 'Ash', value: 'ash' },
              ],
            },
          ],
      scenarios: [],
    },
    seo: { ...base.seo, canonicalPath: `/${locale}/models/${slug}` },
    translations: base.translations.map((entry) => ({
      ...entry,
      slug,
      canonicalPath: `/${entry.locale}/models/${slug}`,
    })),
  };
}

function audioExamples(reading: boolean) {
  const flowKey = reading ? 'audio.transcribe' : 'audio.speech';
  return [
    {
      id: '10000000-0000-4000-8000-000000000001',
      title: 'Default',
      description: 'Audio fixture',
      flowKey,
      recipeKeys: ['core.http'],
      requestValues: {},
    },
  ];
}
