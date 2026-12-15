import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { MediaHistory } from '../media-history';
import { historyAssetPath, type GenerationDetail, type HistoryScope } from '../history-contract';

const scope: HistoryScope = {
  locale: 'en',
  modelSlug: 'nano-banana-pro',
  expectedModelId: 'nano-banana-pro',
  kind: 'audio',
  identity: { id: '42', issuer: 'https://core.example' },
};
function generation(id = 'saved_1'): GenerationDetail {
  return {
    id,
    request_id: id,
    model: scope.expectedModelId,
    kind: 'audio',
    source: 'playground',
    operation: 'audio.transcribe',
    status: 'succeeded',
    created_at: 1_800_000_000,
    updated_at: 1_800_000_010,
    task_id: null,
    prompt_excerpt: `Saved prompt ${id}`,
    input_available: true,
    artifacts: [],
    failure: null,
    input: {
      prompt: 'The full original prompt',
      settings: { language: 'en' },
      reference_assets: [],
    },
  };
}
const revokeObjectURL = vi.fn();
beforeEach(() => {
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => 'blob:history', revokeObjectURL }),
  );
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 1, height: 1, close: vi.fn() })),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
function History({
  onReuse = vi.fn(),
}: {
  onReuse?: React.ComponentProps<typeof MediaHistory>['onReuse'];
}) {
  return (
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <StrictMode>
        <MediaHistory scope={scope} onReuse={onReuse} />
      </StrictMode>
    </NextIntlClientProvider>
  );
}

test('history shows a generation created before UTC midnight on the next local calendar day', async () => {
  vi.stubEnv('TZ', 'Asia/Singapore');
  const { input: _input, ...summary } = generation();
  summary.created_at = Date.parse('2026-10-21T18:14:00Z') / 1000;
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({ items: [summary], next_cursor: null }))),
  );
  render(<History />);
  const card = await screen.findByRole('article');
  expect(card).toHaveTextContent('10/22/2026 02:14');
});

test('StrictMode audio history loads, paginates and reuses full inputs through read-only authenticated requests', async () => {
  const detail = generation();
  const requests: RequestInit[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input, init) => {
      requests.push(init);
      const url = new URL(String(input), 'https://client.example');
      if (url.pathname.endsWith('/saved_1')) return Promise.resolve(Response.json(detail));
      if (url.searchParams.has('cursor'))
        return Promise.resolve(
          Response.json({
            items: [generation('saved_2')].map(({ input: _input, ...item }) => item),
            next_cursor: null,
          }),
        );
      const { input: _input, ...summary } = detail;
      return Promise.resolve(Response.json({ items: [summary], next_cursor: 'next-page' }));
    }),
  );
  const onReuse = vi.fn();
  render(<History onReuse={onReuse} />);
  await screen.findByText('Saved prompt saved_1');
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('Saved prompt saved_2');
  fireEvent.click(screen.getAllByRole('button', { name: 'Generation details' })[0]);
  await screen.findByText('The full original prompt');
  fireEvent.click(screen.getByRole('button', { name: 'Reuse inputs' }));
  await waitFor(() => expect(onReuse).toHaveBeenCalledWith({ detail, references: [] }));
  expect(requests.every((init) => init.method === 'GET')).toBe(true);
  expect(
    requests.every((init) => new Headers(init.headers).get('X-OneAster-Owner-ID') === '42'),
  ).toBe(true);
});

test('audio history detail restores input order while expired slots require explicit replacement', async () => {
  const detail = generation();
  if (!detail.input) throw new Error('Missing fixture input');
  detail.input.reference_assets = [
    {
      key: 'reference-0',
      role: 'audio_input',
      index: 0,
      name: 'valid.mp3',
      mime_type: 'audio/mpeg',
      content_url: historyAssetPath(scope, detail.id, 'reference-0'),
      availability: 'available',
      expires_at: null,
    },
    {
      key: 'reference-1',
      role: 'audio_input',
      index: 1,
      name: 'expired.mp3',
      mime_type: 'audio/mpeg',
      content_url: null,
      availability: 'expired',
      expires_at: 1,
    },
  ];
  vi.stubGlobal(
    'fetch',
    vi.fn((input) => {
      const url = new URL(String(input), 'https://client.example');
      if (url.pathname.endsWith('/content'))
        return Promise.resolve(
          new Response('image-bytes', { headers: { 'Content-Type': 'audio/mpeg' } }),
        );
      if (url.pathname.endsWith('/saved_1')) return Promise.resolve(Response.json(detail));
      const { input: _input, ...summary } = detail;
      return Promise.resolve(Response.json({ items: [summary], next_cursor: null }));
    }),
  );
  const onReuse = vi.fn();
  render(<History onReuse={onReuse} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generation details' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Reuse inputs' }));
  await waitFor(() => expect(onReuse).toHaveBeenCalledTimes(1));
  const [[restored]] = onReuse.mock.calls;
  expect(
    restored.references.map(
      ({ reference, file }: { reference: { name: string }; file?: File }) => ({
        name: reference.name,
        selected: Boolean(file),
      }),
    ),
  ).toEqual([
    { name: 'valid.mp3', selected: true },
    { name: 'expired.mp3', selected: false },
  ]);
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([input]) =>
        (input instanceof Request ? input.url : String(input)).includes('reference-1/content'),
      ),
  ).toBe(false);
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
});

test('history endpoint unavailable is an error and never an empty-success history', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        Response.json({ error: { code: 'playground_history_unavailable' } }, { status: 503 }),
      ),
    ),
  );
  render(<History />);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Generation history is not available yet',
  );
  expect(screen.queryByText('No generations yet.')).not.toBeInTheDocument();
});

test('starting history reuse cancels the draft immediately and a later edit suppresses ignored late reference content', async () => {
  const { MediaDraftEdit } = await import('../media-draft');
  const detail = generation();
  if (!detail.input) throw new Error('Missing history input');
  detail.input.reference_assets = [
    {
      key: 'reference',
      role: 'audio_input',
      index: 0,
      name: 'old.mp3',
      mime_type: 'audio/mpeg',
      content_url: historyAssetPath(scope, detail.id, 'reference'),
      availability: 'available',
      expires_at: null,
    },
  ];
  const late = Promise.withResolvers<Response>();
  let contentSignal: AbortSignal | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((input, init) => {
      const url = new URL(String(input), 'https://client.example');
      if (url.pathname.endsWith('/content')) {
        contentSignal = init?.signal ?? undefined;
        return late.promise;
      }
      if (url.pathname.endsWith('/saved_1')) return Promise.resolve(Response.json(detail));
      const { input: _input, ...summary } = detail;
      return Promise.resolve(Response.json({ items: [summary], next_cursor: null }));
    }),
  );
  const controller = new AbortController();
  const edit = vi.fn(() => controller.signal);
  const onReuse = vi.fn();
  render(
    <MediaDraftEdit.Provider value={edit}>
      <History onReuse={onReuse} />
    </MediaDraftEdit.Provider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Generation details' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Reuse inputs' }));
  expect(edit).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(contentSignal).toBeDefined());
  controller.abort();
  expect(contentSignal?.aborted).toBe(true);
  await act(async () => {
    late.resolve(new Response('late reference', { headers: { 'Content-Type': 'audio/mpeg' } }));
    await late.promise;
  });
  expect(onReuse).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Reuse inputs' })).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('detail permission denial aborts pending binary reuse and successful manual recovery starts a clean preparation', async () => {
  const detail = generation();
  if (!detail.input) throw new Error('Missing history input');
  detail.input.reference_assets = [
    {
      key: 'reference',
      role: 'audio_input',
      index: 0,
      name: 'saved.mp3',
      mime_type: 'audio/mpeg',
      content_url: historyAssetPath(scope, detail.id, 'reference'),
      availability: 'available',
      expires_at: null,
    },
  ];
  const pending = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  let denied = false;
  let contents = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation((input, init) => {
      const path = input instanceof Request ? input.url : String(input);
      if (path.includes('/content')) {
        if (++contents === 1) {
          signal = init?.signal;
          return pending.promise;
        }
        return Promise.resolve(
          new Response('audio', { headers: { 'Content-Type': 'audio/mpeg' } }),
        );
      }
      if (path.includes('/saved_1?'))
        return Promise.resolve(
          denied ? new Response(null, { status: 403 }) : Response.json(detail),
        );
      const { input: _input, ...summary } = detail;
      return Promise.resolve(Response.json({ items: [summary], next_cursor: null }));
    }),
  );
  const reuse = vi.fn();
  render(<History onReuse={reuse} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Generation details' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Reuse inputs' }));
  await waitFor(() => expect(signal).toBeDefined());
  denied = true;
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Refresh history' }),
  );
  await waitFor(() => expect(signal?.aborted).toBe(true));
  expect(screen.queryByText('The full original prompt')).toBeNull();
  await act(async () => {
    pending.resolve(new Response('late', { headers: { 'Content-Type': 'audio/mpeg' } }));
    await pending.promise;
  });
  expect(reuse).not.toHaveBeenCalled();
  denied = false;
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Refresh history' }),
  );
  const button = await screen.findByRole('button', { name: 'Reuse inputs' });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  await waitFor(() => expect(reuse).toHaveBeenCalledTimes(1));
});
