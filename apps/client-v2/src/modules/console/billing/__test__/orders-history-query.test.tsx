import { requestUrl } from './order-query-fixture';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import {
  fixture,
  advance,
  fetcher,
  HistoryProbe,
  PaymentProbe,
  order,
  history,
  setHidden,
} from './order-query-fixture';
test('staggered history consumers share the fresh SSR and fast polling cycle', async () => {
  const f = fixture();
  const view = render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  expect(fetcher).not.toHaveBeenCalled();
  await advance(2000);
  view.rerender(
    <f.Provider>
      <HistoryProbe />
      <HistoryProbe name="two" />
    </f.Provider>,
  );
  await advance(3000);
  expect(fetcher).toHaveBeenCalledOnce();
  await advance(2000);
  expect(fetcher).toHaveBeenCalledOnce();
  await advance(13000);
  expect(fetcher).toHaveBeenCalledTimes(4);
});

test('history deadline retains one focus or visibility read without restarting periodic work or adding reconnect reads', async () => {
  const f = fixture();
  render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  await advance(120000);
  const calls = fetcher.mock.calls.length;
  expect(calls).toBe(23);
  await advance(60000);
  expect(fetcher).toHaveBeenCalledTimes(calls);
  fireEvent(window, new Event('focus'));
  fireEvent(document, new Event('visibilitychange'));
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(calls + 1);
  await advance(60000);
  expect(fetcher).toHaveBeenCalledTimes(calls + 1);
  fireEvent(window, new Event('online'));
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(calls + 1);
  fireEvent.click(screen.getByRole('button', { name: 'one' }));
  await advance(60000);
  expect(fetcher).toHaveBeenCalledTimes(calls + 2);
});

test.each(['success', 'failed', 'expired'] as const)(
  'history %s stops periodic reads but still reads once on return focus',
  async (status) => {
    const f = fixture();
    fetcher.mockImplementation(() =>
      Promise.resolve(
        Response.json({
          ok: true,
          data: { ...history.result.data, items: [{ ...history.result.data.items[0], status }] },
        }),
      ),
    );
    render(
      <f.Provider>
        <HistoryProbe />
      </f.Provider>,
    );
    await advance(30000);
    expect(fetcher).toHaveBeenCalledOnce();
    fireEvent(window, new Event('focus'));
    await advance(60000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test('history hidden pauses polling and resuming visibility merges one in-flight return read', async () => {
  const f = fixture();
  render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  setHidden(true);
  fireEvent(document, new Event('visibilitychange'));
  await advance(30000);
  expect(fetcher).not.toHaveBeenCalled();
  const slow = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(slow.promise);
  setHidden(false);
  fireEvent(document, new Event('visibilitychange'));
  fireEvent(window, new Event('focus'));
  await advance(5000);
  expect(fetcher).toHaveBeenCalledOnce();
  slow.resolve(Response.json({ ok: true, data: history.result.data }));
  await advance(1);
  await advance(5000);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('a history page mismatch keeps the last authorized page and retries the intended page without manufacturing a new page', async () => {
  const f = fixture();
  fetcher
    .mockResolvedValueOnce(Response.json({ ok: true, data: history.result.data }))
    .mockImplementation(() =>
      Promise.resolve(
        Response.json({
          ok: true,
          data: {
            page: 2,
            size: 20,
            total: 21,
            items: [{ ...history.result.data.items[0], id: '322' }],
          },
        }),
      ),
    );
  render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'page-one' }));
  await advance(1);
  expect(screen.getByTestId('one')).toHaveTextContent('1:321:invalid-response');
  fireEvent.click(screen.getByRole('button', { name: 'one' }));
  await advance(1);
  expect(screen.getByTestId('one')).toHaveTextContent('2:322:');
  expect(fetcher.mock.calls.map(([url]) => requestUrl(url))).toEqual([
    '/api/console/billing/orders?page=2&size=20',
    '/api/console/billing/orders?page=2&size=20',
  ]);
});

test.each([{ kind: 'forbidden' }, { kind: 'business', httpStatus: 404 }])(
  'history target page %j cannot reveal an authorized previous page through placeholder or fallback',
  async (failure) => {
    const f = fixture();
    fetcher.mockImplementation(() => Promise.resolve(Response.json({ ok: false, error: failure })));
    render(
      <f.Provider>
        <HistoryProbe />
      </f.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'page-one' }));
    await advance(1);
    expect(screen.getByTestId('one')).toHaveTextContent('empty');
    fireEvent(window, new Event('focus'));
    fireEvent(document, new Event('visibilitychange'));
    await advance(30000);
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('unmount cancels the real order body and releases all polling and scope timers', async () => {
  const f = fixture();
  const slow = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(slow.promise);
  const view = render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  await advance(5000);
  const signal = fetcher.mock.calls[0][1]?.signal;
  view.unmount();
  await advance(0);
  expect(signal?.aborted).toBe(true);
  slow.resolve(Response.json({ ok: true, data: { ...order, state: 'paid' } }));
  await advance(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('leaving a history page cancels its unneeded in-flight read while preserving the authorized prior page', async () => {
  const f = fixture();
  const slow = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(slow.promise).mockImplementation(() =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: {
          page: 2,
          size: 20,
          total: 21,
          items: [{ ...history.result.data.items[0], id: '322' }],
        },
      }),
    ),
  );
  render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  await advance(5000);
  const signal = fetcher.mock.calls[0][1]?.signal;
  fireEvent.click(screen.getByRole('button', { name: 'page-one' }));
  await advance(1);
  expect(signal?.aborted).toBe(true);
  slow.resolve(Response.json({ ok: false, error: { kind: 'forbidden' } }));
  await advance(1);
  expect(screen.getByTestId('one')).toHaveTextContent('2:322');
});

test('history switching page near the deadline keeps the original window instead of starting a fresh two minutes', async () => {
  const f = fixture();
  fetcher.mockImplementation((url) =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: requestUrl(url).includes('page=2')
          ? {
              page: 2,
              size: 20,
              total: 21,
              items: [{ ...history.result.data.items[0], id: '322' }],
            }
          : history.result.data,
      }),
    ),
  );
  render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  await advance(110000);
  fireEvent.click(screen.getByRole('button', { name: 'page-one' }));
  await advance(1);
  const calls = fetcher.mock.calls.length;
  await advance(4999);
  expect(fetcher).toHaveBeenCalledTimes(calls + 1);
  await advance(65000);
  expect(fetcher).toHaveBeenCalledTimes(calls + 1);
  fireEvent(window, new Event('focus'));
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(calls + 2);
});

test('a terminal history page stops the family period across an explicit page change', async () => {
  const f = fixture();
  fetcher.mockImplementation((url) =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: requestUrl(url).includes('page=2')
          ? {
              page: 2,
              size: 20,
              total: 21,
              items: [{ ...history.result.data.items[0], id: '322' }],
            }
          : {
              ...history.result.data,
              items: [{ ...history.result.data.items[0], status: 'success' }],
            },
      }),
    ),
  );
  render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  await advance(5001);
  fireEvent.click(screen.getByRole('button', { name: 'page-one' }));
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await advance(60000);
  expect(fetcher).toHaveBeenCalledTimes(2);
  fireEvent(window, new Event('focus'));
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test('a history family starts a new window after all its actual Query cache entries are collected', async () => {
  const f = fixture();
  const view = render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  await advance(120000);
  view.rerender(<f.Provider>{null}</f.Provider>);
  await advance(300001);
  expect(f.scope().client.getQueryCache().getAll()).toHaveLength(0);
  const calls = fetcher.mock.calls.length;
  view.rerender(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  await advance(5000);
  expect(fetcher).toHaveBeenCalledTimes(calls + 1);
});
