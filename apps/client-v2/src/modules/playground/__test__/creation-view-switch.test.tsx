import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ImagePlayground } from '../image-playground';
import { MediaHistory } from '../media-history';
import { useGenerationConfirmation } from '../generation-confirmation';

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

const historyReads = vi.fn();
function savedCreation(id: string, prompt: string) {
  return {
    id,
    request_id: id,
    model: 'image-model',
    kind: 'image',
    source: 'playground',
    operation: 'image.generate',
    status: 'succeeded',
    created_at: 1_800_000_000,
    updated_at: 1_800_000_005,
    task_id: null,
    prompt_excerpt: prompt,
    input_available: true,
    artifacts: [],
    failure: null,
  };
}
beforeEach(() => {
  historyReads.mockClear();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 1, height: 1, close: vi.fn() })),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string) => {
      if (!input.startsWith('/api/playground/generations?'))
        return Promise.resolve(Response.json({}));
      historyReads(input);
      const more = new URL(input, 'https://client.example').searchParams.has('cursor');
      return Promise.resolve(
        Response.json({
          items: [
            more
              ? savedCreation('older', 'Older saved creation')
              : savedCreation('recent', 'Recent saved creation'),
          ],
          next_cursor: more ? null : 'older-page',
        }),
      );
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function workspace() {
  return render(
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...playgroundMessages('en'),
        creation: creationMessages,
        mediaStudio: { state: { submitting: 'Submitting', success: 'Completed' } },
        console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
        studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
      }}
    >
      <ImagePlayground
        presentation="creation"
        model={{ id: 'image-model', slug: 'image-model', name: 'Image model', locale: 'en' }}
        capabilities={{
          kind: 'image',
          modelId: 'image-model',
          text: true,
          references: 2,
          minPrompt: 1,
          maxPrompt: 20000,
          specifications: [{ resolution: '1K', aspectRatios: ['1:1', '16:9'] }],
        }}
        examples={[{ key: 'sample', title: 'Published artwork', prompt: '' }]}
      />
    </NextIntlClientProvider>,
  );
}

test('the gallery return is a dedicated tab beside My creations rather than a clickable page title', async () => {
  workspace();
  const gallery = screen.getByRole('tab', { name: creationMessages.templates });
  const history = screen.getByRole('tab', { name: creationMessages.myCreations });
  expect(screen.getByRole('heading', { level: 1, name: 'Image creation' })).toBeVisible();
  expect(gallery).toHaveAttribute('aria-selected', 'true');
  await userEvent.click(history);
  expect(history).toHaveAttribute('aria-selected', 'true');
  await userEvent.keyboard('{ArrowLeft}');
  expect(gallery).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  expect(gallery).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('button', { name: 'Published artwork' })).toBeVisible();
});

test('switching views restores each scroll position instead of carrying the previous view offset', async () => {
  workspace();
  const content = screen.getByRole('region', { name: 'Image creation' });
  content.scrollTop = 340;
  fireEvent.scroll(content);
  await userEvent.click(screen.getByRole('tab', { name: creationMessages.myCreations }));
  expect(content.scrollTop).toBe(0);
  content.scrollTop = 120;
  fireEvent.scroll(content);
  await userEvent.click(screen.getByRole('tab', { name: creationMessages.templates }));
  expect(content.scrollTop).toBe(340);
  await userEvent.click(screen.getByRole('tab', { name: creationMessages.myCreations }));
  expect(content.scrollTop).toBe(120);
});

test('returning to My creations keeps loaded pages instead of replacing them with the first page', async () => {
  workspace();
  expect(historyReads).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('tab', { name: creationMessages.myCreations }));
  await screen.findByText('Recent saved creation');
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('Older saved creation');
  await userEvent.click(screen.getByRole('tab', { name: creationMessages.templates }));
  await userEvent.click(screen.getByRole('tab', { name: creationMessages.myCreations }));
  await waitFor(() => expect(screen.getByText('Older saved creation')).toBeVisible());
  expect(screen.getByText('Recent saved creation')).toBeVisible();
  expect(historyReads).toHaveBeenCalledTimes(2);
});

test('editing the left draft in My creations keeps the active view, parameters and reference files', async () => {
  workspace();
  const prompt = screen.getByRole('textbox', { name: 'Prompt' });
  fireEvent.change(prompt, { target: { value: 'Private draft before browsing' } });
  await userEvent.click(screen.getByRole('combobox', { name: 'Aspect Ratio' }));
  await userEvent.click(screen.getByRole('option', { name: /^16:9$/ }));
  fireEvent.click(screen.getByRole('radio', { name: 'Image to image' }));
  fireEvent.change(screen.getByLabelText('Reference Images', { selector: 'input' }), {
    target: { files: [new File(['PNG'], 'private-reference.png', { type: 'image/png' })] },
  });
  await screen.findByAltText('private-reference.png');
  const history = screen.getByRole('tab', { name: creationMessages.myCreations });
  await userEvent.click(history);
  fireEvent.change(prompt, { target: { value: 'Edited while browsing my creations' } });
  expect(history).toHaveAttribute('aria-selected', 'true');
  await userEvent.click(screen.getByRole('tab', { name: creationMessages.templates }));
  expect(prompt).toHaveValue('Edited while browsing my creations');
  expect(screen.getByRole('combobox', { name: 'Aspect Ratio' })).toHaveTextContent('16:9');
  expect(screen.getByRole('radio', { name: 'Image to image' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  expect(screen.getByAltText('private-reference.png')).toBeVisible();
});

test('canceling a new-completion refresh while hidden retries on return instead of treating old history as current', async () => {
  const pending = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  vi.mocked(fetch)
    .mockImplementationOnce(() =>
      Promise.resolve(
        Response.json({
          items: [savedCreation('recent', 'Recent saved creation')],
          next_cursor: null,
        }),
      ),
    )
    .mockImplementationOnce((input, init) => {
      signal = init?.signal;
      return pending.promise;
    })
    .mockImplementationOnce(() =>
      Promise.resolve(
        Response.json({
          items: [savedCreation('newest', 'Newest completed creation')],
          next_cursor: null,
        }),
      ),
    );
  const scope = {
    identity: { id: '42', issuer: 'https://core.example' },
    locale: 'en',
    modelSlug: 'image-model',
    expectedModelId: 'image-model',
    kind: 'image' as const,
  };
  function History({ active }: { active: boolean }) {
    const confirm = useGenerationConfirmation(
      { id: scope.expectedModelId, slug: scope.modelSlug, locale: scope.locale, name: 'Image' },
      'image',
    );
    return (
      <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
        <button onClick={() => confirm(scope.identity)}>Confirm generation</button>
        <MediaHistory scope={scope} active={active} />
      </NextIntlClientProvider>
    );
  }
  const view = render(<History active />);
  await screen.findByText('Recent saved creation');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm generation' }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  view.rerender(<History active={false} />);
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    pending.resolve(Response.json({ items: [], next_cursor: null }));
    await pending.promise;
  });
  view.rerender(<History active />);
  await screen.findByText('Newest completed creation');
  expect(fetch).toHaveBeenCalledTimes(3);
});
