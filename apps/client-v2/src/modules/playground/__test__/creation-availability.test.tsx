import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ImagePlayground } from '../image-playground';
import { VideoPlayground } from '../video-playground';
import type { ImageCapabilities, VideoCapabilities } from '../contract';
const refresh = vi.hoisted(() => vi.fn());
vi.mock('../../auth', () => ({
  useAuth: () => ({
    user: { id: '42', issuer: 'https://core.example' },
    status: 'authenticated',
    revision: 0,
  }),
  getAuthReturnTo: (value: string) => value,
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => '/en/create',
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
const fetcher = vi.fn(() => Promise.resolve(Response.json({ items: [] })));
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('fetch', fetcher);
  fetcher.mockClear();
  refresh.mockClear();
});
afterEach(() => vi.unstubAllGlobals());
function view(
  kind: 'image' | 'video',
  availability: 'unavailable' | 'unknown' | undefined,
  capabilities?: ImageCapabilities | VideoCapabilities,
) {
  const model = {
    id: 'missing-core-model',
    slug: `published-${kind}`,
    name: `Published ${kind}`,
    locale: 'en',
    availability,
  };
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...playgroundMessages('en'),
        creation: creationMessages,
        console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
        studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
      }}
    >
      {kind === 'image' ? (
        <ImagePlayground
          presentation="creation"
          model={model}
          examples={[]}
          capabilities={capabilities?.kind === 'image' ? capabilities : undefined}
        />
      ) : (
        <VideoPlayground
          presentation="creation"
          model={model}
          examples={[]}
          capabilities={capabilities?.kind === 'video' ? capabilities : undefined}
        />
      )}
    </NextIntlClientProvider>
  );
}
function show(
  kind: 'image' | 'video',
  availability: 'unavailable' | 'unknown',
  capabilities?: ImageCapabilities | VideoCapabilities,
) {
  const rendered = render(view(kind, availability, capabilities));
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'A cat beside a sunlit window' },
  });
  return rendered;
}
test.each(['image', 'video'] as const)(
  'unavailable %s creation model explains why Generate is disabled without a spurious recipe warning',
  (kind) => {
    show(kind, 'unavailable');
    expect(screen.getByRole('alert')).toHaveTextContent('Unavailable');
    expect(screen.queryByText(creationMessages.recipeUnavailable)).not.toBeInTheDocument();
    const generate = screen.getByRole('button', { name: /^Generate/ });
    expect(generate).toBeDisabled();
    fireEvent.click(generate);
    expect(refresh).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test.each(['image', 'video'] as const)(
  'unverified %s creation model without capabilities retries availability without creating a paid task',
  (kind) => {
    show(kind, 'unknown');
    const generate = screen.getByRole('button', { name: /^Generate/ });
    expect(generate).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Model availability could not be checked. Try again in a moment.',
    );
    expect(screen.queryByText(creationMessages.recipeUnavailable)).not.toBeInTheDocument();
    fireEvent.click(generate);
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  },
);
test.each(['image', 'video'] as const)(
  'unverified %s creation model with valid generation options only retries availability',
  (kind) => {
    const common = {
      modelId: 'missing-core-model',
      text: true,
      references: 0,
      minPrompt: 1,
      maxPrompt: 1000,
    };
    show(
      kind,
      'unknown',
      kind === 'image'
        ? {
            ...common,
            kind,
            specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
          }
        : {
            ...common,
            kind,
            specifications: [{ resolution: '720p', durations: [5] }],
            aspectRatios: ['16:9'],
            cameraFixed: false,
            generateAudio: false,
          },
    );
    const generate = screen.getByRole('button', { name: /^Generate/ });
    expect(generate).toBeEnabled();
    fireEvent.click(generate);
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each(['image', 'video'] as const)(
  'recovered %s capabilities expose controls to complete the retained draft without resetting or submitting it',
  async (kind) => {
    const user = userEvent.setup();
    const rendered = show(kind, 'unknown');
    fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    const common = {
      modelId: 'missing-core-model',
      text: true,
      references: 0,
      minPrompt: 1,
      maxPrompt: 1000,
    };
    rendered.rerender(
      view(
        kind,
        undefined,
        kind === 'image'
          ? {
              ...common,
              kind,
              specifications: [{ resolution: '1K', aspectRatios: ['1:1', '16:9'] }],
            }
          : {
              ...common,
              kind,
              specifications: [{ resolution: '720p', durations: [5, 10] }],
              aspectRatios: ['16:9', '1:1'],
              cameraFixed: false,
              generateAudio: false,
            },
      ),
    );
    const generate = screen.getByRole('button', { name: /^Generate/ });
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue(
      'A cat beside a sunlit window',
    );
    expect(generate).toBeDisabled();
    const resolution = screen.getByRole('combobox', { name: 'Resolution' });
    expect(resolution).toHaveValue('');
    await user.selectOptions(resolution, kind === 'image' ? '1K' : '720p');
    expect(generate).toBeDisabled();
    await user.click(screen.getByRole('combobox', { name: 'Aspect Ratio' }));
    await user.click(await screen.findByRole('option', { name: '16:9' }));
    if (kind === 'video') {
      expect(generate).toBeDisabled();
      const duration = screen.getByRole('combobox', { name: 'Duration' });
      expect(duration).toHaveValue('');
      await user.selectOptions(duration, '10');
      expect(duration).toHaveValue('10');
    }
    expect(generate).toBeEnabled();
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue(
      'A cat beside a sunlit window',
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  },
);
