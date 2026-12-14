import { modelPricingFixture } from '../../../../../../modules/models/testing/pricing';
import { beforeEach, expect, test, vi } from 'vitest';
import { getInterfaceMessages, getLocaleMessages } from '../../../../../../i18n/server';
import { ContentReadError } from '../../../../../../lib/content/server';
import {
  readModelCatalog,
  readModelIntegrations,
  readModelPage,
} from '../../../../../../modules/models/server';
import {
  AudioPlayground,
  ImagePlayground,
  TextPlayground,
  VideoPlayground,
} from '../../../../../../modules/playground';
import { publishedModelViewFixture } from '../../../../../../modules/models/testing';
import { readPublishedTestMessages } from '../../../../../../i18n/testing/published-messages';
import { modelPageFixture } from '../../../../../../modules/model-content/testing';
import ModelPage, { generateMetadata } from '../page';
const requestMode = vi.hoisted(() => ({ rsc: false }));
vi.mock('next/headers', () => ({
  headers: () =>
    Promise.resolve(
      new Headers(requestMode.rsc ? { 'x-oneaster-request-kind': 'navigation' } : {}),
    ),
}));
vi.mock('next/root-params', () => ({ locale: () => Promise.resolve('en') }));
vi.mock('../../../../../../i18n/server', () => ({
  getPageInterface: (locale: string) => Promise.resolve({ locale }),
  getLanguagePublication: () =>
    Promise.resolve({
      locales: [
        { code: 'en', htmlLang: 'en' },
        { code: 'zh', htmlLang: 'zh' },
      ],
    }),
  getInterfaceLanguages: () => Promise.resolve({ locales: [{ code: 'en' }] }),
  getInterfaceMessages: vi.fn(() => Promise.resolve(readPublishedTestMessages('en'))),
  getLocaleMessages: vi.fn(() => Promise.resolve(readPublishedTestMessages('en'))),
}));
vi.mock('../../../../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  Link: ({ href, children, ...properties }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...properties}>
      {children}
    </a>
  ),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('../../../../../../modules/models/server', async (original) => ({
  ...(await original<object>()),
  readModelPage: vi.fn(),
  readModelCatalog: vi.fn(() => Promise.resolve({ status: 'unavailable' })),
  readModelIntegrations: vi.fn(),
}));
const props = (slug = 'demo-orion-text-v1') => ({
  params: Promise.resolve({ modelId: slug }),
  searchParams: Promise.resolve({}),
});
function publication(preview = false) {
  return {
    model: publishedModelViewFixture(),
    related: [],
    variants: [],
    comparisons: [],
    comparisonDimensions: [],
    preview,
  };
}
beforeEach(() => {
  requestMode.rsc = false;
  vi.mocked(readModelCatalog).mockReset().mockResolvedValue({ status: 'unavailable' });
  vi.mocked(readModelIntegrations)
    .mockReset()
    .mockRejectedValue(new ContentReadError('unavailable'));
  vi.mocked(readModelPage).mockReset().mockResolvedValue(publication());
  vi.mocked(getInterfaceMessages).mockReset().mockResolvedValue(readPublishedTestMessages('en'));
  vi.mocked(getLocaleMessages).mockReset().mockResolvedValue(readPublishedTestMessages('en'));
});
test('only a missing model becomes notFound for page and metadata', async () => {
  vi.mocked(readModelPage).mockRejectedValue(new ContentReadError('not-found'));
  await expect(ModelPage(props())).rejects.toThrow('NEXT_NOT_FOUND');
  await expect(generateMetadata(props())).rejects.toThrow('NEXT_NOT_FOUND');
  expect(readModelPage).toHaveBeenCalledWith('en', 'demo-orion-text-v1');
});
test.each(['rejected', 'unavailable', 'invalid-response', 'configuration'] as const)(
  '%s keeps an empty detail and noindex metadata without inventing a model',
  async (reason) => {
    vi.mocked(readModelPage).mockRejectedValue(new ContentReadError(reason));
    expect((await ModelPage(props())).props.page).toBe(true);
    expect((await generateMetadata(props())).robots).toEqual({ index: false, follow: false });
  },
);
test.each(['../private', 'UPPERCASE', 'a'.repeat(121)])(
  'unsafe slug %s is rejected before reading content',
  async (slug) => {
    await expect(ModelPage(props(slug))).rejects.toThrow('NEXT_NOT_FOUND');
    expect(readModelPage).not.toHaveBeenCalled();
  },
);
test.each([true, false])(
  'text Playground keeps unknown Core state with examples %s',
  async (withExamples) => {
    const value = publication();
    if (!withExamples) value.model.requestExamples = [];
    vi.mocked(readModelPage).mockResolvedValue(value);
    const page = await ModelPage(props());
    expect(page.props.children.type).toBe(TextPlayground);
    expect(page.props.children.props.model.availability).toBe('unknown');
    expect(page.props.model).toBe(value.model);
    expect(page.props.catalog).toEqual({ status: 'unavailable' });
    expect(getInterfaceMessages).not.toHaveBeenCalled();
  },
);
test('related cards come from the same detail aggregate without a separate catalog read', async () => {
  const value = publication();
  const related = { ...value.model, id: '00000000-0000-4000-8000-000000000002', slug: 'related' };
  vi.mocked(readModelPage).mockResolvedValue({
    ...value,
    related: [{ ...related, reason: 'Similar model' }],
  });
  const page = await ModelPage(props());
  expect(page.props.model).toBe(value.model);
  expect(page.props.related).toEqual([{ ...related, reason: 'Similar model' }]);
  expect(readModelPage).toHaveBeenCalledTimes(1);
});
test.each([false, true])(
  'integration availability does not block detail rendering or trigger preview warmup (preview=%s)',
  async (preview) => {
    const value = publication(preview);
    vi.mocked(readModelPage).mockResolvedValue(value);

    expect((await ModelPage(props())).props.model).toBe(value.model);
    expect(vi.mocked(readModelIntegrations).mock.calls).toEqual(
      preview ? [] : [[value.model.slug, 'en', { selection: {} }]],
    );
  },
);
test.each([false, true])(
  'model detail omits the removed API documentation block even when CMS supplies a reference (preview=%s)',
  async (preview) => {
    const value = publication(preview);
    value.model.documentation = modelPageFixture();
    vi.mocked(readModelPage).mockResolvedValue(value);
    const page = await ModelPage(props());
    expect(page.props).not.toHaveProperty('documentation');
    expect(page.props.model).toBe(value.model);
    expect(page.props.preview).toBe(preview);
  },
);
test('full draft preview has no public discovery signals and retains explicit preview status', async () => {
  const value = publication(true);
  vi.mocked(readModelPage).mockResolvedValue(value);
  const page = await ModelPage(props());
  const metadata = await generateMetadata(props());
  expect(page.props.model).toBe(value.model);
  expect(page.props.preview).toBe(true);
  expect(page.props.structuredData).toBeNull();
  expect(metadata.robots).toEqual({ index: false, follow: false });
  expect(metadata).not.toHaveProperty('alternates');
  expect(metadata.referrer).toBe('no-referrer');
});
test('unexpected aggregate failures remain visible instead of empty success', async () => {
  vi.mocked(readModelPage).mockRejectedValue(new Error('Unexpected defect'));
  await expect(ModelPage(props())).rejects.toThrow('Unexpected defect');
});

test.each([
  {
    kind: 'image',
    slug: 'nano-banana-2-1',
    modelId: 'gemini-nano-banana-2.1',
    component: ImagePlayground,
  },
  { kind: 'video', slug: 'wan-3-0', modelId: 'wan3.0', component: VideoPlayground },
] as const)(
  'a Core outage leaves the $kind trial unknown without inventing capabilities',
  async ({ kind, slug, modelId, component }) => {
    const value = publication();
    value.model.modelKind = kind;
    value.model.modelId = modelId;
    value.model.requestExamples = [];
    vi.mocked(readModelPage).mockResolvedValue(value);

    const { props: detail } = await ModelPage(props(slug));
    const trial = await detail.children;
    expect(trial.type).toBe(component);
    expect(trial.props.model).toMatchObject({
      id: value.model.modelId,
      availability: 'unknown',
      referenceFields: [],
    });
    expect(trial.props.model.referenceVideoSpecifications).toBeUndefined();
    expect(trial.props.capabilities).toBeUndefined();
  },
);

test.each([true, false])(
  'reference video settings use Core durations only for the exact model (matching=%s)',
  async (matching) => {
    const value = publication();
    value.model.modelKind = 'video';
    value.model.modelId = 'provider/custom-video';
    value.model.requestExamples = [];
    vi.mocked(readModelPage).mockResolvedValue(value);
    vi.mocked(readModelCatalog).mockResolvedValue({
      status: 'available',
      detail: modelPricingFixture({
        kind: 'video',
        modelName: matching ? value.model.modelId : 'other-video',
        available: true,
        rows: [],
        textQuote: null,
        videoDurations: [4, 7, 15],
      }),
    });
    const { props: detail } = await ModelPage(props('custom-video'));
    const trial = await detail.children;
    const duration = trial.props.model.referenceFields.find(
      (field: { name: string }) => field.name === 'duration',
    );
    if (matching)
      expect(duration.options.map((option: { value: string }) => option.value)).toEqual([
        '4',
        '7',
        '15',
      ]);
    else expect(duration).toBeUndefined();
    expect(trial.props.model.availability).toBe('unavailable');
    expect(trial.props.capabilities).toBeUndefined();
  },
);

test.each([
  'available',
  'no editorial tasks',
  'preview',
  'wrong model',
  'wrong modalities',
  'wrong category',
  'no chat endpoint',
  'disabled',
] as const)(
  'the text Playground only submits with the implemented text operation and verified Core availability: %s',
  async (scenario) => {
    const value = publication(scenario === 'preview');
    if (scenario === 'wrong category') value.model.modelKind = 'audio';
    value.model.requestExamples = [];
    if (scenario === 'no editorial tasks') value.model.tasks = [];
    if (scenario === 'wrong modalities') value.model.outputModalities = ['vector'];
    vi.mocked(readModelPage).mockResolvedValue(value);
    vi.mocked(readModelCatalog).mockResolvedValue({
      status: 'available',
      detail: modelPricingFixture({
        kind: 'text',
        modelName: scenario === 'wrong model' ? 'other-model' : value.model.modelId,
        available: scenario !== 'disabled',
        supportsChat: scenario !== 'no chat endpoint',
        rows: [],
        textQuote: null,
      }),
    });
    const { props: detail } = await ModelPage(props());
    const trial = await detail.children;
    if (scenario === 'preview' || scenario === 'wrong category') {
      expect(trial).toBeNull();
    } else {
      expect(trial.type).toBe(TextPlayground);
      expect(trial.props.model.id).toBe(value.model.modelId);
      expect(trial.props.model.availability).toBe(
        ['available', 'no editorial tasks', 'wrong modalities'].includes(scenario)
          ? undefined
          : 'unavailable',
      );
    }
  },
);

test.each([true, false])(
  'speech trial requires the published Core endpoint: %s',
  async (supportsSpeech) => {
    const value = publication();
    value.model.modelKind = 'audio';
    value.model.tasks = ['speech-generation'];
    value.model.outputModalities = ['audio'];
    vi.mocked(readModelPage).mockResolvedValue(value);
    vi.mocked(readModelCatalog).mockResolvedValue({
      status: 'available',
      detail: modelPricingFixture({
        kind: 'text',
        modelName: value.model.modelId,
        available: true,
        supportsSpeech,
        audioCapabilities: supportsSpeech
          ? { operations: ['speech'] as const, speechProtocol: 'standard' as const }
          : undefined,
        rows: [],
        textQuote: null,
      }),
    });
    const { props: detail } = await ModelPage(props());
    const trial = await detail.children;
    expect(trial.type).toBe(AudioPlayground);
    expect(trial.props.model.availability).toBe(supportsSpeech ? undefined : 'unavailable');
  },
);

test.each(['music', 'transcribe', 'translate'] as const)(
  'audio route exposes the verified %s operation only when the publication also allows it',
  async (operation) => {
    const value = publication();
    value.model.modelKind = 'audio';
    value.model.tasks = [operation === 'music' ? 'music-generation' : 'speech-recognition'];
    value.model.inputModalities = operation === 'music' ? ['text'] : ['audio'];
    value.model.outputModalities = operation === 'music' ? ['audio'] : ['text'];
    vi.mocked(readModelPage).mockResolvedValue(value);
    vi.mocked(readModelCatalog).mockResolvedValue({
      status: 'available',
      detail: modelPricingFixture({
        kind: 'text',
        modelName: value.model.modelId,
        available: true,
        rows: [],
        textQuote: null,
        audioCapabilities: { operations: [operation] },
      }),
    });
    const page = await ModelPage(props());
    const trial = await page.props.children;
    expect(trial.type).toBe(AudioPlayground);
    expect(trial.props.capabilities.operations).toEqual([operation]);
    expect(trial.props.model.availability).toBeUndefined();
  },
);

test.each(['image', 'video'] as const)(
  'regression: a CMS message outage omits the %s trial without rejecting the model page',
  async (kind) => {
    const value = publication();
    value.model.modelKind = kind;
    vi.mocked(readModelPage).mockResolvedValue(value);
    vi.mocked(getLocaleMessages).mockRejectedValue(new ContentReadError('unavailable'));
    const page = await ModelPage(props());
    expect(page.props.model).toBe(value.model);
    await expect(page.props.children).resolves.toBeNull();
  },
);

test('regression: RSC navigation returns published model identity before a stalled Core catalog', async () => {
  requestMode.rsc = true;
  const held = Promise.withResolvers<Awaited<ReturnType<typeof readModelCatalog>>>();
  vi.mocked(readModelCatalog).mockReturnValue(held.promise);
  const rendering = ModelPage(props());
  try {
    await vi.waitFor(() => expect(rendering).resolves.toBeDefined());
    const page = await rendering;
    expect(page.props.fallback.props.model.name).toBe(publication().model.name);
  } finally {
    held.resolve({ status: 'unavailable' });
  }
});

test('document requests retain a complete catalog before returning server HTML', async () => {
  const held = Promise.withResolvers<Awaited<ReturnType<typeof readModelCatalog>>>();
  vi.mocked(readModelCatalog).mockReturnValue(held.promise);
  let complete = false;
  const rendering = ModelPage(props()).then((page) => {
    complete = true;
    return page;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(complete).toBe(false);
  held.resolve({ status: 'available', detail: null });
  expect((await rendering).props.catalog).toEqual({ status: 'available', detail: null });
});
