import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { ImagePlayground } from '../image-playground';
import { VideoPlayground } from '../video-playground';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import type { ImageCapabilities, VideoCapabilities } from '../contract';
vi.mock('../../auth', () => ({
  useAuth: () => ({
    user: { id: '42', issuer: 'https://core.example' },
    status: 'authenticated',
    revision: 0,
  }),
  getAuthReturnTo: (value: string) => value,
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/en/create',
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
const model = { id: 'model', slug: 'model', locale: 'en', name: 'Model' };
const messages = {
  ...playgroundMessages('en'),
  creation: creationMessages,
  mediaStudio: { state: { submitting: 'Submitting', success: 'Completed' } },
  console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
  studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
};
const image: ImageCapabilities = {
  kind: 'image',
  modelId: model.id,
  text: true,
  references: 1,
  minPrompt: 1,
  maxPrompt: 1000,
  specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
};
const video: VideoCapabilities = {
  kind: 'video',
  modelId: model.id,
  text: true,
  references: 1,
  minPrompt: 1,
  maxPrompt: 1000,
  specifications: [{ resolution: '720p', durations: [5] }],
  aspectRatios: ['16:9'],
  cameraFixed: true,
  generateAudio: true,
};
const frame = new File(['original'], 'original-first.png', { type: 'image/png' });
function view(capabilities: ImageCapabilities | VideoCapabilities) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      {capabilities.kind === 'image' ? (
        <ImagePlayground
          presentation="creation"
          model={model}
          examples={[]}
          capabilities={capabilities}
        />
      ) : (
        <VideoPlayground
          presentation="creation"
          model={model}
          examples={[]}
          capabilities={capabilities}
        />
      )}
    </NextIntlClientProvider>
  );
}
async function uploadFirstFrame() {
  fireEvent.change(screen.getByLabelText('Start Image', { selector: 'input' }), {
    target: { files: [frame] },
  });
  await screen.findByAltText('original-first.png');
}
function prompt() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Keep my exact draft' },
  });
}
const generate = () => screen.getByRole('button', { name: /^Generate/ });
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(null, { status: 404 }))),
  );
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 1, height: 1, close: vi.fn() })),
  );
});
afterEach(() => vi.unstubAllGlobals());
test.each(['image', 'video'] as const)(
  'removed %s text support blocks the selected text operation without activating retained references',
  async (kind) => {
    const caps = kind === 'image' ? image : video;
    const rendered = render(view(caps));
    if (kind === 'video') {
      fireEvent.click(screen.getByRole('radio', { name: 'Image to video' }));
      await uploadFirstFrame();
      fireEvent.click(screen.getByRole('radio', { name: 'Text to video' }));
    }
    prompt();
    expect(generate()).toBeEnabled();
    rendered.rerender(view({ ...caps, text: false }));
    expect(generate()).toBeDisabled();
    expect(
      screen.getByRole('radio', { name: kind === 'image' ? 'Text to image' : 'Text to video' }),
    ).toBeChecked();
    expect(
      screen.queryByRole('group', { name: kind === 'image' ? 'Reference Images' : 'Start Image' }),
    ).toBeNull();
    expect(screen.getByText(creationMessages.recipeUnavailable)).toBeVisible();
    fireEvent.click(generate());
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(
      0,
    );
    rendered.rerender(view(caps));
    expect(generate()).toBeEnabled();
  },
);
test.each(['image', 'video'] as const)(
  'removed %s reference support keeps the selected reference operation and blocks generation until restored',
  async (kind) => {
    const caps = kind === 'image' ? image : video;
    const rendered = render(view(caps));
    fireEvent.click(
      screen.getByRole('radio', { name: kind === 'image' ? 'Image to image' : 'Image to video' }),
    );
    if (kind === 'video') await uploadFirstFrame();
    prompt();
    rendered.rerender(view({ ...caps, references: 0 }));
    expect(generate()).toBeDisabled();
    expect(
      screen.getByRole('radio', { name: kind === 'image' ? 'Image to image' : 'Image to video' }),
    ).toBeChecked();
    expect(
      screen.getByRole('group', { name: kind === 'image' ? 'Reference Images' : 'Start Image' }),
    ).toBeInTheDocument();
    if (kind === 'video') expect(rendered.container).toHaveTextContent('original-first.png');
    rendered.rerender(view(caps));
    expect(generate()).toHaveProperty('disabled', kind === 'image');
  },
);
test.each([true, false])(
  'removed video booleans preserve the chosen %s values and block a parameter subset',
  async (value) => {
    const rendered = render(view(video));
    prompt();
    expect(screen.getByRole('combobox', { name: 'Camera Movement' })).toBeVisible();
    if (value) {
      fireEvent.click(screen.getByRole('checkbox'));
      const camera = screen.getByRole('combobox', { name: 'Camera Movement' });
      fireEvent.change(camera, { target: { value: 'fixed' } });
    }
    expect(generate()).toBeEnabled();
    rendered.rerender(view({ ...video, generateAudio: false, cameraFixed: false }));
    expect(generate()).toBeDisabled();
    expect(screen.getByText(creationMessages.recipeUnavailable)).toBeVisible();
    fireEvent.click(generate());
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(
      0,
    );
    rendered.rerender(view(video));
    expect(generate()).toBeEnabled();
    expect(screen.getByRole('checkbox')).toHaveProperty('checked', value);
    expect(screen.getByRole('combobox', { name: 'Camera Movement' })).toHaveValue(
      value ? 'fixed' : 'auto',
    );
    fireEvent.click(generate());
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(([url, init]) => url === '/api/playground' && init?.method === 'POST'),
      ).toBe(true),
    );
    const post = vi
      .mocked(fetch)
      .mock.calls.find(([url, init]) => url === '/api/playground' && init?.method === 'POST');
    const body = post?.[1]?.body;
    if (typeof body !== 'string') throw new Error('Missing generation POST');
    expect(JSON.parse(body)).toMatchObject({
      operation: 'video.text-to-video',
      settings: { cameraFixed: value, generateAudio: value },
    });
  },
);
test.each(['image', 'video'] as const)(
  'a reference-only %s model initially selects its supported operation',
  async (kind) => {
    render(view({ ...(kind === 'image' ? image : video), text: false }));
    prompt();
    expect(
      screen.getByRole('group', { name: kind === 'image' ? 'Reference Images' : 'Start Image' }),
    ).toBeInTheDocument();
    expect(generate()).toBeDisabled();
    if (kind === 'video') {
      await uploadFirstFrame();
      expect(generate()).toBeEnabled();
    }
  },
);
test('newly supported video boolean controls do not silently add false values to a draft that omitted them', () => {
  const initial = { ...video, cameraFixed: false, generateAudio: false };
  const rendered = render(view(initial));
  prompt();
  expect(generate()).toBeEnabled();
  rendered.rerender(view(video));
  expect(generate()).toBeDisabled();
  expect(screen.getByText(creationMessages.recipeUnavailable)).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Camera Movement' })).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Camera Movement' })).toHaveValue('');
  rendered.rerender(view(initial));
  expect(generate()).toBeEnabled();
});
