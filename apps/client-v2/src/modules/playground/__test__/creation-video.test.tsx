import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { remixShowcaseFixture } from '../../models/testing';
import type { VisualCapabilities, PlaygroundExample } from '../contract';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { VideoPlayground } from '../video-playground';
const authentication = vi.hoisted(() => ({ user: { id: '42', issuer: 'https://core.example' } }));
vi.mock('../../auth', () => ({
  useAuth: () => ({ user: authentication.user, status: 'authenticated', revision: 0 }),
  getAuthReturnTo: (value: string) => value,
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/en/create',
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
const messages = {
  ...playgroundMessages('en'),
  creation: creationMessages,
  mediaStudio: { state: { submitting: 'Submitting', success: 'Completed' } },
  console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
  studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
};
const model = {
  id: 'nano-banana-pro',
  slug: 'nano-banana-pro',
  name: 'Nano',
  locale: 'en',
  documentId: '00000000-0000-4000-8000-000000000001',
  versionId: '00000000-0000-4000-8000-000000000002',
};
const imageCapabilities = {
  kind: 'image' as const,
  modelId: model.id,
  text: true,
  references: 3,
  specifications: [
    { resolution: '1K', aspectRatios: ['1:1', '16:9'] },
    { resolution: '2K', aspectRatios: ['1:1', '16:9'] },
  ],
  minPrompt: 1,
  maxPrompt: 1000,
};
const example = {
  key: 'portrait',
  title: 'Published portrait',
  prompt: 'A silver portrait',
  url: 'https://cms.example/portrait.png',
  description: 'Published description',
  settings: { resolution: '2K', aspectRatio: '16:9' },
  showcase: remixShowcaseFixture(
    {
      operation: 'image.generate',
      prompt: 'A silver portrait',
      settings: { resolution: '2K', aspectRatio: '16:9' },
      references: [],
    },
    { title: 'Published portrait' },
  ),
};
let activeExample: PlaygroundExample = example;
let activeCapabilities: VisualCapabilities = imageCapabilities;
function manifestResponse() {
  if (!activeExample.showcase) throw new Error('Missing fixture artwork');
  const { assets, ...showcase } = activeExample.showcase;
  return Response.json({
    modelDocumentId: model.documentId,
    modelVersionId: model.versionId,
    modelId: model.id,
    showcase: { ...showcase, provenance: showcase.provenance ?? {} },
    media: assets,
    capabilities: activeCapabilities,
    rates: [],
    availability: { state: 'ready', reason: null },
  });
}
function mockExecution(handler: typeof fetch) {
  vi.mocked(fetch).mockImplementation((input, init) =>
    (input instanceof Request ? input.url : input.toString()).includes('/api/creation/showcase?')
      ? Promise.resolve(manifestResponse())
      : handler(input, init),
  );
}
let posts: Record<string, unknown>[];
let uploads: string[];
let upload: ReturnType<typeof Promise.withResolvers<Response>>;
function reference(name: string) {
  return {
    url: `https://tempfile.redpandaai.co/${name}.png`,
    mime_type: 'image/png',
    size_bytes: 100,
    width: 1,
    height: 1,
    receipt: 'receipt',
    proof: 'proof',
    expires_at: Math.floor(Date.now() / 1000) + 60,
    role: 'reference',
  };
}
beforeEach(() => {
  sessionStorage.clear();
  authentication.user = { id: '42', issuer: 'https://core.example' };
  activeExample = example;
  activeCapabilities = imageCapabilities;
  posts = [];
  uploads = [];
  upload = Promise.withResolvers<Response>();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 1, height: 1, close: vi.fn() })),
  );
  let index = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: () => `blob:creation-${++index}`,
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      if (input.includes('/api/creation/showcase?')) return Promise.resolve(manifestResponse());
      if (input.endsWith('/references')) {
        const form = init?.body;
        if (!(form instanceof FormData)) throw new Error('Missing multipart');
        const selected = form.get('reference');
        if (!(selected instanceof File)) throw new Error('Missing file');
        uploads.push(selected.name);
        if (uploads.length === 1) {
          return upload.promise;
        }
        return Promise.resolve(Response.json({ reference: reference('second') }));
      }
      if (init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Missing generation JSON');
        posts.push(JSON.parse(init.body));
        return Promise.resolve(
          Response.json({
            items: ['one', 'two'].map((data) => ({
              type: 'image',
              mime_type: 'image/png',
              data: btoa(data),
            })),
          }),
        );
      }
      return Promise.resolve(Response.json({ model: model.id, supports_last_frame: true }));
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
async function previewAndApply() {
  fireEvent.click(screen.getByRole('button', { name: 'Published portrait' }));
  const preview = await screen.findByRole('dialog');
  expect(within(preview).getByText('Published description')).toBeVisible();
  fireEvent.click(within(preview).getByRole('button', { name: 'Make something like this' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}
test('video templates normalize every supported scalar setting and Undo restores the whole video configuration', async () => {
  activeCapabilities = {
    kind: 'video',
    modelId: model.id,
    text: true,
    references: 1,
    aspectRatios: ['16:9', '9:16'],
    specifications: [
      { resolution: '720p', durations: [5] },
      { resolution: '1080p', durations: [8] },
    ],
    cameraFixed: true,
    generateAudio: true,
    minPrompt: 1,
    maxPrompt: 1000,
  };
  activeExample = {
    ...example,
    showcase: remixShowcaseFixture(
      {
        operation: 'video.text-to-video',
        prompt: example.prompt,
        settings: {
          resolution: '1080p',
          durationSeconds: 8,
          aspectRatio: '9:16',
          cameraFixed: true,
          generateAudio: true,
        },
        references: [],
      },
      { title: example.title },
    ),
  };
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <VideoPlayground
        presentation="creation"
        model={model}
        capabilities={activeCapabilities}
        examples={[activeExample]}
      />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Original video' },
  });
  await previewAndApply();
  expect(screen.getByRole('combobox', { name: 'Resolution' })).toHaveValue('1080p');
  expect(screen.getByRole('combobox', { name: 'Duration' })).toHaveValue('8');
  expect(screen.getByRole('combobox', { name: 'Aspect Ratio' })).toHaveTextContent('9:16');
  expect(screen.getByRole('combobox', { name: 'Camera Movement' })).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Camera Movement' })).toHaveValue('fixed');
  expect(screen.getByRole('checkbox', { name: 'Generate audio' })).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Undo recipe' }));
  expect(screen.getByRole('combobox', { name: 'Resolution' })).toHaveValue('720p');
  expect(screen.getByRole('combobox', { name: 'Duration' })).toHaveValue('5');
  expect(screen.getByRole('checkbox', { name: 'Generate audio' })).not.toBeChecked();
  expect(posts).toHaveLength(0);
  mockExecution((_input, init) =>
    Promise.resolve(
      init?.method === 'POST'
        ? new Response('video', { headers: { 'Content-Type': 'video/mp4' } })
        : Response.json({}),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await screen.findByRole('link', { name: 'Download' });
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Next video draft' },
  });
  const video = document.querySelector('video');
  if (!video) throw new Error('Missing result video');
  fireEvent.loadedMetadata(video);
  fireEvent.click(screen.getByRole('button', { name: 'Enlarge' }));
  const result = await screen.findByRole('dialog');
  expect(within(result).getByLabelText('Original video')).toHaveAttribute(
    'src',
    video.getAttribute('src'),
  );
  expect(within(result).queryByText('Original video')).toBeNull();
  expect(screen.getByText('720p', { selector: 'dd' })).toBeVisible();
});

function chooseFrame(label: string, name: string) {
  fireEvent.change(screen.getByLabelText(label, { selector: 'input' }), {
    target: { files: [new File(['PNG'], name, { type: 'image/png' })] },
  });
}
function videoWithTail(supportsLastFrame: boolean) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <VideoPlayground
        examples={[]}
        model={{ ...model, id: 'runway', slug: 'runway' }}
        capabilities={{
          kind: 'video',
          modelId: 'runway',
          supportsLastFrame,
          text: true,
          references: 1,
          aspectRatios: ['16:9'],
          specifications: [{ resolution: '720p', durations: [5] }],
          cameraFixed: false,
          generateAudio: false,
          minPrompt: 0,
          maxPrompt: 1000,
        }}
      />
    </NextIntlClientProvider>
  );
}

function renderVideo(supportsLastFrame: boolean) {
  const view = render(videoWithTail(supportsLastFrame));
  fireEvent.change(screen.getByRole('combobox', { name: 'Operation' }), {
    target: { value: 'video.image-to-video' },
  });
  return view;
}

test('first-frame preparation survives selecting a last frame and editing the prompt', async () => {
  renderVideo(true);
  const first = Promise.withResolvers<ImageBitmap>();
  vi.mocked(createImageBitmap).mockReturnValueOnce(first.promise);
  chooseFrame('Start Image', 'first.png');
  chooseFrame('Last frame (optional)', 'last.png');
  await screen.findByAltText('last.png');
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Animate these two frames' },
  });
  await act(async () => {
    first.resolve({ width: 1, height: 1, close: vi.fn() });
    await first.promise;
  });
  expect(screen.getByAltText('first.png')).toBeVisible();
  expect(screen.getByAltText('last.png')).toBeVisible();
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
});

test('first-frame-only video does not ask to remove a nonexistent last frame', async () => {
  renderVideo(false);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Last frame (optional)' })).not.toBeInTheDocument();
  chooseFrame('Start Image', 'first.png');
  await screen.findByAltText('first.png');
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
});

test('losing tail support warns until the selected tail is removed', async () => {
  const view = renderVideo(true);
  chooseFrame('Start Image', 'first.png');
  chooseFrame('Last frame (optional)', 'last.png');
  await screen.findByAltText('last.png');
  view.rerender(videoWithTail(false));
  expect(screen.getByRole('alert')).toHaveTextContent(/last.frame/i);
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /Remove last.png/ }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
});

test('refreshing unsupported tail capability during decoding does not commit the pending file', async () => {
  const view = renderVideo(true);
  chooseFrame('Start Image', 'first.png');
  await screen.findByAltText('first.png');
  const tail = Promise.withResolvers<ImageBitmap>();
  vi.mocked(createImageBitmap).mockReturnValueOnce(tail.promise);
  chooseFrame('Last frame (optional)', 'last.png');
  view.rerender(videoWithTail(false));
  await act(async () => {
    tail.resolve({ width: 1, height: 1, close: vi.fn() });
    await tail.promise;
  });
  expect(screen.queryByAltText('last.png')).toBeNull();
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
});

test('an unfinished manual frame cannot cancel the newer gallery recipe', async () => {
  activeCapabilities = {
    kind: 'video',
    modelId: model.id,
    text: true,
    references: 1,
    aspectRatios: ['16:9'],
    specifications: [{ resolution: '720p', durations: [5] }],
    cameraFixed: false,
    generateAudio: false,
    minPrompt: 1,
    maxPrompt: 1000,
  };
  activeExample = {
    ...example,
    showcase: remixShowcaseFixture(
      {
        operation: 'video.text-to-video',
        prompt: example.prompt,
        settings: { resolution: '720p', durationSeconds: 5, aspectRatio: '16:9' },
        references: [],
      },
      { title: example.title },
    ),
  };
  const bitmap = Promise.withResolvers<ImageBitmap>();
  const manifest = Promise.withResolvers<Response>();
  const requested = Promise.withResolvers<void>();
  vi.mocked(createImageBitmap).mockReturnValueOnce(bitmap.promise);
  vi.mocked(fetch).mockImplementation(() => {
    requested.resolve();
    return manifest.promise;
  });
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <VideoPlayground
        presentation="creation"
        model={model}
        capabilities={activeCapabilities}
        examples={[activeExample]}
      />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('radio', { name: 'Image to video' }));
  chooseFrame('Start Image', 'pending.png');
  fireEvent.click(screen.getByRole('button', { name: 'Make something like this' }));
  await requested.promise;
  await act(async () => {
    bitmap.resolve({ width: 1, height: 1, close: vi.fn() });
    await bitmap.promise;
  });
  await act(async () => {
    manifest.resolve(manifestResponse());
    await manifest.promise;
  });
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue(example.prompt),
  );
});
