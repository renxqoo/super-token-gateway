import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import type { ReactNode } from 'react';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ImagePlayground } from '../image-playground';
import { VideoPlayground } from '../video-playground';
import { type ImageCapabilities } from '../contract';

vi.mock('../../auth', () => ({
  useAuth: () => ({ user: null, status: 'anonymous', revision: 0 }),
  getAuthReturnTo: (value: string) => value,
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => '/en/models/model',
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
const model = { id: 'model', slug: 'model', name: 'Model', locale: 'en' };
const capabilities: ImageCapabilities = {
  kind: 'image',
  modelId: model.id,
  text: true,
  references: 0,
  minPrompt: 1,
  maxPrompt: 1000,
  specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
};
function view(children: ReactNode) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...playgroundMessages('en'),
        studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
        console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
      }}
    >
      {children}
    </NextIntlClientProvider>
  );
}
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

test('image details expose reference input before mode selection and attach a dropped file only to an edit', async () => {
  const user = userEvent.setup();
  render(
    view(
      <ImagePlayground
        model={model}
        capabilities={{ ...capabilities, references: 4 }}
        examples={[]}
      />,
    ),
  );
  const operation = screen.getByRole('combobox', { name: 'Operation' });
  expect(operation).toHaveValue('image.generate');
  const input = screen.getByRole('group', { name: 'Reference Images' });
  expect(input).toHaveTextContent('Drop up to 4 reference images');
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 4, height: 8, close: vi.fn() })),
  );
  fireEvent.drop(input, {
    dataTransfer: { files: [new File(['ok'], 'source.png', { type: 'image/png' })] },
  });
  await screen.findByAltText('source.png');
  expect(operation).toHaveValue('image.edit');
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"image.edit"/).textContent ?? '')).toMatchObject({
    files: [{ name: 'source.png' }],
  });
  expect(fetch).not.toHaveBeenCalled();
});

test('image format and alpha are local export preferences and reset without entering the model request', async () => {
  render(view(<ImagePlayground model={model} capabilities={capabilities} examples={[]} />));
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'WebP' }));
  const alpha = screen.getByRole('switch', { name: 'Transparent Background' });
  await user.click(alpha);
  expect(alpha).not.toBeChecked();
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"image.generate"/).textContent ?? '').settings).toEqual({
    resolution: '1K',
    aspectRatio: '1:1',
  });
  await user.click(screen.getByRole('button', { name: 'Form' }));
  await user.click(screen.getByRole('button', { name: 'Reset form' }));
  expect(screen.getByRole('button', { name: 'PNG' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('switch', { name: 'Transparent Background' })).toBeChecked();
});

test('published image variations switch the main artwork while output JSON remains empty', async () => {
  const user = userEvent.setup();
  render(
    view(
      <ImagePlayground
        model={model}
        capabilities={capabilities}
        examples={['Ocean', 'Forest', 'Night', 'Winter'].map((title) => ({
          key: title,
          title,
          prompt: '',
          url: `https://cms.example/${title}.png`,
        }))}
      />,
    ),
  );
  await user.click(screen.getByRole('button', { name: 'Winter · 4' }));
  expect(screen.getByRole('img', { name: 'Winter' })).toHaveAttribute(
    'src',
    'https://cms.example/Winter.png',
  );
  await user.click(screen.getByRole('button', { name: 'Output JSON' }));
  expect(screen.getByText('[]')).toBeVisible();
});

test('a published video sample is not hidden by the empty state or listed as generated output', async () => {
  const user = userEvent.setup();
  const result = render(
    view(
      <VideoPlayground
        model={model}
        examples={[
          {
            key: 'ocean',
            title: 'Waves',
            prompt: '',
            url: 'https://cms.example/waves.mp4',
            poster: 'https://cms.example/waves.webp',
          },
        ]}
      />,
    ),
  );
  expect(result.container.querySelector('video')).toHaveAttribute(
    'poster',
    'https://cms.example/waves.webp',
  );
  await user.click(screen.getByRole('button', { name: 'Output JSON' }));
  expect(screen.getByText('[]')).toBeVisible();
  expect(result.container.querySelector('video')).toBeNull();
});

test('the video Run estimate follows clip seconds and audio and disappears for an unmatched rate', async () => {
  render(
    view(
      <VideoPlayground
        model={model}
        examples={[]}
        capabilities={{
          modelId: model.id,
          kind: 'video',
          text: true,
          references: 0,
          minPrompt: 1,
          maxPrompt: 600,
          specifications: [{ resolution: '1080p', durations: [5, 8] }],
          aspectRatios: ['16:9'],
          cameraFixed: false,
          generateAudio: true,
          supportsLastFrame: false,
        }}
        rates={[
          {
            resolution: '1080p',
            unit: 'second',
            durations: [5, 8],
            generateAudio: false,
            priceMicro: '180000',
          },
          {
            resolution: '1080p',
            unit: 'second',
            durations: [8],
            generateAudio: true,
            priceMicro: '200000',
          },
        ]}
      />,
    ),
  );
  const run = screen.getByRole('button', { name: /^Generate/ });
  const user = userEvent.setup();
  expect(run).toHaveTextContent('$0.90');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Duration' }), '8');
  expect(run).toHaveTextContent('$1.44');
  await user.click(screen.getByRole('checkbox', { name: 'Generate audio' }));
  expect(run).toHaveTextContent('$1.60');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Duration' }), '5');
  expect(run).not.toHaveTextContent('Est.');
  expect(fetch).not.toHaveBeenCalled();
});
