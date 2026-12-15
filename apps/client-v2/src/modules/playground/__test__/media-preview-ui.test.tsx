import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { StrictMode, type ReactNode } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { MediaAsset } from '../media-asset';
import { MediaHistory } from '../media-history';
import { MediaResults } from '../media-results';
import { HistoryAssetView } from '../history-asset';
import { historyAssetPath, type GenerationSummary, type HistoryScope } from '../history-contract';

const scope: HistoryScope = {
  locale: 'en',
  modelSlug: 'image-model',
  expectedModelId: 'image-model',
  kind: 'image',
  identity: { id: '42', issuer: 'https://core.example' },
};
const revoke = vi.fn();
const createURL = vi.fn(() => 'blob:preview');
let revealImmediately = true;
const visibility = new Map<Element, () => void>();

function view(children: ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      {children}
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  revealImmediately = true;
  visibility.clear();
  revoke.mockClear();
  let index = 0;
  createURL.mockClear().mockImplementation(() => `blob:preview-${++index}`);
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: createURL,
      revokeObjectURL: revoke,
    }),
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly scrollMargin = '0px';
      readonly thresholds = [0];
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        const rect = target.getBoundingClientRect();
        const reveal = () =>
          this.callback(
            [
              {
                isIntersecting: true,
                target,
                time: 0,
                rootBounds: null,
                boundingClientRect: rect,
                intersectionRect: rect,
                intersectionRatio: 1,
              },
            ],
            this,
          );
        visibility.set(target, reveal);
        if (revealImmediately) reveal();
      }
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
    },
  );
});

test('offscreen history media is not read until visible and an ignored late response cannot create a URL after unmount', async () => {
  revealImmediately = false;
  const late = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  const fetcher = vi.fn((_input: unknown, init?: RequestInit) => {
    signal = init?.signal;
    return late.promise;
  });
  vi.stubGlobal('fetch', fetcher);
  const rendered = render(
    view(
      <HistoryAssetView
        scope={scope}
        generationId="saved_1"
        asset={{
          key: 'output',
          type: 'image',
          mime_type: 'image/png',
          availability: 'available',
          expires_at: null,
          content_url: historyAssetPath(scope, 'saved_1', 'output'),
        }}
      />,
    ),
  );
  expect(fetcher).not.toHaveBeenCalled();
  const reveal = visibility.values().next().value;
  if (!reveal) throw new Error('Missing observed media');
  act(reveal);
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  rendered.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    late.resolve(new Response('png', { headers: { 'Content-Type': 'image/png' } }));
    await late.promise;
  });
  expect(createURL).not.toHaveBeenCalled();
});
afterEach(() => vi.unstubAllGlobals());

test('image results open a gallery with next, previous and bounded zoom that resets on media changes', async () => {
  render(
    view(
      <MediaResults
        input={() => ({ model: 'image', settings: {} })}
        kind="image"
        items={['First', 'Second'].map((prompt, index) => ({
          id: prompt,
          prompt,
          url: `blob:gallery-${index}`,
          type: 'image/png',
          size: 3,
        }))}
        pending={false}
        tab="generations"
        onTab={vi.fn()}
        onPrompt={vi.fn()}
        scope={null}
      />,
    ),
  );
  for (const image of screen.getAllByRole('img')) fireEvent.load(image);
  const [trigger] = screen.getAllByRole('button', { name: 'Enlarge' });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog');
  fireEvent.load(within(dialog).getByRole('img'));
  expect(within(dialog).getByText('1 / 2')).toBeVisible();
  const zoomIn = within(dialog).getByRole('button', { name: '+' });
  fireEvent.click(zoomIn);
  expect(within(dialog).getByRole('button', { name: '125%' })).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: '→' }));
  expect(within(dialog).getByRole('img', { name: 'Second' })).toHaveAttribute(
    'src',
    'blob:gallery-1',
  );
  expect(within(dialog).getByRole('button', { name: '100%' })).toBeVisible();
  expect(within(dialog).getByRole('button', { name: '→' })).toBeDisabled();
  fireEvent.load(within(dialog).getByRole('img'));
  for (let count = 0; count < 20; count++) fireEvent.click(zoomIn);
  expect(within(dialog).getByRole('button', { name: '400%' })).toBeVisible();
  expect(zoomIn).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('button', { name: '400%' }));
  const zoomOut = within(dialog).getByRole('button', { name: '−' });
  for (let count = 0; count < 20; count++) fireEvent.click(zoomOut);
  expect(within(dialog).getByRole('button', { name: '30%' })).toBeVisible();
  expect(zoomOut).toBeDisabled();
  fireEvent.click(zoomIn);
  expect(within(dialog).getByRole('button', { name: '50%' })).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: '←' }));
  expect(within(dialog).getByRole('img', { name: 'First' })).toHaveAttribute(
    'src',
    'blob:gallery-0',
  );
  expect(within(dialog).getByRole('button', { name: '←' })).toBeDisabled();
});

test('a source change restores image loading instead of showing a stale ready or failed state', () => {
  const rendered = render(view(<MediaAsset kind="image" url="blob:first" alt="First image" />));
  expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  fireEvent.load(screen.getByRole('img', { name: 'First image' }));
  expect(screen.queryByRole('status')).toBeNull();
  rendered.rerender(view(<MediaAsset kind="image" url="blob:second" alt="Second image" />));
  expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
  fireEvent.error(screen.getByRole('img', { name: 'Second image' }));
  expect(screen.getByRole('status')).not.toHaveAttribute('aria-busy', 'true');
  rendered.rerender(view(<MediaAsset kind="image" url="blob:third" alt="Third image" />));
  expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
});

test('video preview pauses the inline player and closing unmounts and pauses the dialog player', async () => {
  const rendered = render(
    view(<MediaAsset kind="video" url="blob:video" alt="Generated video" preview />),
  );
  const inline = screen.getByLabelText<HTMLVideoElement>('Generated video');
  const inlinePause = vi.spyOn(inline, 'pause');
  fireEvent.loadedMetadata(inline);
  fireEvent.click(screen.getByRole('button', { name: 'Enlarge' }));
  expect(inlinePause).toHaveBeenCalledTimes(1);
  const dialog = await screen.findByRole('dialog');
  const player = within(dialog).getByLabelText<HTMLVideoElement>('Generated video');
  const dialogPause = vi.spyOn(player, 'pause');
  expect(player.controls).toBe(true);
  expect(player.autoplay).toBe(false);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(dialogPause).toHaveBeenCalledTimes(1);
  expect(player.isConnected).toBe(false);
  rendered.unmount();
  expect(inlinePause).toHaveBeenCalledTimes(2);
});

test('replacing a preview source closes the old image before the replacement loads', async () => {
  const rendered = render(
    view(<MediaAsset kind="image" url="blob:first" alt="First image" preview />),
  );
  fireEvent.load(screen.getByRole('img'));
  fireEvent.click(screen.getByRole('button', { name: 'Enlarge' }));
  await screen.findByRole('dialog');
  rendered.rerender(view(<MediaAsset kind="image" url="blob:second" alt="Second image" preview />));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('img', { name: 'First image' })).toBeNull();
  expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
});

test('history exposes every output without generation details and previews the loaded URL without another read', async () => {
  const summary = imageHistorySummary();
  const fetcher = vi.fn((input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    return Promise.resolve(
      url.includes('/content?')
        ? new Response('png', { headers: { 'Content-Type': 'image/png' } })
        : Response.json({ items: [summary], next_cursor: null }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const rendered = render(
    view(
      <StrictMode>
        <MediaHistory scope={scope} onReuse={vi.fn()} />
      </StrictMode>,
    ),
  );
  await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2));
  expect(screen.queryByRole('button', { name: 'Generation details' })).toBeNull();
  const [, image] = screen.getAllByRole('img');
  const url = image.getAttribute('src');
  fireEvent.load(image);
  const reads = fetcher.mock.calls.length;
  const trigger = screen.getAllByRole('button', { name: 'Enlarge' }).at(-1);
  if (!trigger) throw new Error('Missing preview trigger');
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByRole('img')).toHaveAttribute('src', url);
  expect(within(dialog).queryByText('Saved image')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(reads);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(revoke).not.toHaveBeenCalledWith(url);
  rendered.unmount();
  expect(revoke).toHaveBeenCalledWith(url);
});

test('history can select an offscreen image and closing cancels its unshared read without revoking the thumbnail', async () => {
  revealImmediately = false;
  const summary = imageHistorySummary();
  const late = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.includes('/second/content?')) {
        signal = init?.signal;
        return late.promise;
      }
      return Promise.resolve(
        url.includes('/first/content?')
          ? new Response('png', { headers: { 'Content-Type': 'image/png' } })
          : Response.json({ items: [summary], next_cursor: null }),
      );
    }),
  );
  const rendered = render(view(<MediaHistory scope={scope} />));
  await screen.findByText('Saved image');
  const reveal = visibility.values().next().value;
  if (!reveal) throw new Error('Missing history image');
  act(reveal);
  fireEvent.load(await screen.findByRole('img'));
  fireEvent.click(screen.getByRole('button', { name: 'Enlarge' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(within(dialog).getByRole('button', { name: '→' }));
  await waitFor(() => expect(signal).toBeDefined());
  expect(within(dialog).getByText('2 / 2')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    late.resolve(new Response('png', { headers: { 'Content-Type': 'image/png' } }));
    await late.promise;
  });
  expect(createURL).toHaveBeenCalledTimes(1);
  expect(revoke).not.toHaveBeenCalledWith('blob:preview-1');
  rendered.unmount();
  expect(revoke).toHaveBeenCalledWith('blob:preview-1');
});

function imageHistorySummary(): GenerationSummary {
  return {
    id: 'saved_1',
    request_id: 'saved_1',
    model: scope.expectedModelId,
    kind: 'image',
    source: 'playground',
    operation: 'image.generate',
    status: 'succeeded',
    created_at: 1_800_000_000,
    updated_at: 1_800_000_001,
    task_id: null,
    prompt_excerpt: 'Saved image',
    input_available: true,
    failure: null,
    artifacts: ['first', 'second'].map((key) => ({
      key,
      type: 'image',
      mime_type: 'image/png',
      content_url: historyAssetPath(scope, 'saved_1', key),
      availability: 'available',
      expires_at: null,
    })),
  };
}

test('refreshing history recovers a transient media read failure even when its metadata is unchanged', async () => {
  const summary = imageHistorySummary();
  summary.artifacts = summary.artifacts.slice(0, 1);
  let reads = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (!url.includes('/content?'))
        return Promise.resolve(Response.json({ items: [summary], next_cursor: null }));
      reads++;
      return Promise.resolve(
        reads === 1
          ? new Response(null, { status: 503 })
          : new Response('png', { headers: { 'Content-Type': 'image/png' } }),
      );
    }),
  );
  render(view(<MediaHistory scope={scope} />));
  await screen.findByText('This asset is unavailable.');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh history' }));
  expect(await screen.findByRole('img')).toHaveAttribute('src', 'blob:preview-1');
  expect(reads).toBe(2);
});
