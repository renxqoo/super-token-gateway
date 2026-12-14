import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
beforeEach(() =>
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(null, { status: 404 }))),
  ),
);
afterEach(() => vi.unstubAllGlobals());
test('a removed image resolution keeps its draft and exposes controls for explicit repair instead of silently changing tier', async () => {
  const user = userEvent.setup();
  const initial: ImageCapabilities = {
    kind: 'image',
    modelId: model.id,
    text: true,
    references: 0,
    minPrompt: 1,
    maxPrompt: 1000,
    specifications: [
      { resolution: '2K', aspectRatios: ['16:9'] },
      { resolution: '1K', aspectRatios: ['1:1'] },
    ],
  };
  const view = (capabilities: ImageCapabilities) => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <ImagePlayground
        presentation="creation"
        model={model}
        examples={[]}
        capabilities={capabilities}
      />
    </NextIntlClientProvider>
  );
  const rendered = render(view(initial));
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Preserve this exact image draft' },
  });
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
  rendered.rerender(
    view({ ...initial, specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }] }),
  );
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue(
    'Preserve this exact image draft',
  );
  await user.selectOptions(screen.getByRole('combobox', { name: 'Resolution' }), '1K');
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  await user.click(screen.getByRole('combobox', { name: 'Aspect Ratio' }));
  await user.click(await screen.findByRole('option', { name: '1:1' }));
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue(
    'Preserve this exact image draft',
  );
  expect(fetch).not.toHaveBeenCalled();
});
test('a removed video resolution keeps its draft and exposes controls for explicit repair instead of silently changing tier', async () => {
  const user = userEvent.setup();
  const initial: VideoCapabilities = {
    kind: 'video',
    modelId: model.id,
    text: true,
    references: 0,
    minPrompt: 1,
    maxPrompt: 1000,
    specifications: [
      { resolution: '1080p', durations: [5] },
      { resolution: '720p', durations: [5] },
    ],
    aspectRatios: ['16:9'],
    cameraFixed: false,
    generateAudio: false,
  };
  const view = (capabilities: VideoCapabilities) => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <VideoPlayground
        presentation="creation"
        model={model}
        examples={[]}
        capabilities={capabilities}
      />
    </NextIntlClientProvider>
  );
  const rendered = render(view(initial));
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Preserve this exact video draft' },
  });
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
  rendered.rerender(view({ ...initial, specifications: [{ resolution: '720p', durations: [5] }] }));
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Resolution' }), '720p');
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Duration' }), '5');
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue(
    'Preserve this exact video draft',
  );
  expect(fetch).not.toHaveBeenCalled();
});
