import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { MediaHistory } from '../media-history';
import { PlaygroundQueryTestProvider } from '../testing/query-provider';
import { scope, summary } from './history-fixture';

test('permission denial immediately hides cached history and failed manual retry cannot reveal it', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        items: [summary({ artifacts: [], prompt_excerpt: 'Private history' })],
        next_cursor: null,
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetcher);
  render(
    <PlaygroundQueryTestProvider owner={scope.identity}>
      {' '}
      <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
        <MediaHistory scope={scope} />
      </NextIntlClientProvider>
    </PlaygroundQueryTestProvider>,
  );
  await screen.findByText('Private history');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh history' }));
  await screen.findByRole('alert');
  expect(screen.queryByText('Private history')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh history' }));
  await screen.findByRole('alert');
  expect(screen.queryByText('Private history')).toBeNull();
  vi.unstubAllGlobals();
});

test('denied detail stays empty through pending and failed manual reads and only a successful read restores it', async () => {
  const { renderHook, act, waitFor } = await import('@testing-library/react');
  const { usePlaygroundGeneration } = await import('../history-query');
  const { createPlaygroundQueryHarness } = await import('../testing/query-provider');
  const { generation } = await import('./history-fixture');
  const pending = Promise.withResolvers<Response>();
  const detail = generation({ artifacts: [] });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(detail))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(Response.json(detail));
  vi.stubGlobal('fetch', fetcher);
  const f = createPlaygroundQueryHarness(scope.identity);
  const view = renderHook(() => usePlaygroundGeneration(scope, detail.id), { wrapper: f.Provider });
  await waitFor(() => expect(view.result.current.data?.id).toBe(detail.id));
  await act(async () => {
    await view.result.current.refresh();
  });
  await waitFor(() => expect(view.result.current.authorized).toBe(false));
  expect(view.result.current.data).toBeUndefined();
  let retry: ReturnType<typeof view.result.current.refresh>;
  act(() => {
    retry = view.result.current.refresh();
  });
  await waitFor(() => expect(view.result.current.isFetching).toBe(true));
  expect(view.result.current.data).toBeUndefined();
  await act(async () => {
    pending.resolve(new Response(null, { status: 502 }));
    await retry;
  });
  await waitFor(() => expect(view.result.current.isFetching).toBe(false));
  expect(view.result.current.data).toBeUndefined();
  await act(async () => {
    await view.result.current.refresh();
  });
  expect(view.result.current.data).toBeUndefined();
  await act(async () => {
    await view.result.current.refresh();
  });
  await waitFor(() => expect(view.result.current.data?.id).toBe(detail.id));
  expect(fetcher).toHaveBeenCalledTimes(5);
  vi.unstubAllGlobals();
});
