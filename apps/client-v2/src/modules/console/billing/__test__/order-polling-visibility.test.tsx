import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { onlineManager } from '@tanstack/react-query';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentOrderPage } from '../payment-order-page';
import {
  advance,
  fetcher,
  fixture,
  history,
  HistoryProbe,
  order,
  owner,
  PaymentProbe,
  setHidden,
} from './order-query-fixture';

test('NOW hidden across the original deadline cannot send an automatic read after becoming visible', async () => {
  const f = fixture();
  const startedAt = Date.now();
  const readTimes: number[] = [];
  fetcher.mockImplementation(() => {
    readTimes.push(Date.now() - startedAt);
    return Promise.resolve(Response.json({ ok: true, data: order }));
  });
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  setHidden(true);
  fireEvent(document, new Event('visibilitychange'));
  await advance(125000);
  expect(readTimes).toEqual([]);
  setHidden(false);
  fireEvent(document, new Event('visibilitychange'));
  await advance(5000);
  expect(readTimes).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: 'one' }));
  await advance(60000);
  expect(readTimes).toEqual([130000]);
});

test.each([
  { visibleAt: 119998, reads: [] },
  { visibleAt: 119999, reads: [] },
])(
  'NOW visible at $visibleAt only schedules a resumed tick strictly before the deadline',
  async ({ visibleAt, reads }) => {
    const f = fixture();
    const startedAt = Date.now();
    const readTimes: number[] = [];
    fetcher.mockImplementation(() => {
      readTimes.push(Date.now() - startedAt);
      return Promise.resolve(Response.json({ ok: true, data: order }));
    });
    render(
      <f.Provider>
        <PaymentProbe />
      </f.Provider>,
    );
    setHidden(true);
    fireEvent(document, new Event('visibilitychange'));
    await advance(visibleAt);
    setHidden(false);
    fireEvent(document, new Event('visibilitychange'));
    await advance(10000);
    expect(readTimes).toEqual(reads);
  },
);

test('hidden NOW failures retain the backoff and original deadline across staggered consumers', async () => {
  const f = fixture();
  const startedAt = Date.now();
  const readTimes: number[] = [];
  fetcher.mockImplementation(() => {
    readTimes.push(Date.now() - startedAt);
    return Promise.resolve(Response.json({ ok: false, error: { kind: 'network' } }));
  });
  const view = render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  await advance(5000);
  setHidden(true);
  fireEvent(document, new Event('visibilitychange'));
  await advance(2000);
  view.rerender(
    <f.Provider>
      <PaymentProbe />
      <PaymentProbe name="two" />
    </f.Provider>,
  );
  await advance(5000);
  expect(readTimes).toEqual([5000]);
  setHidden(false);
  fireEvent(document, new Event('visibilitychange'));
  await advance(130000);
  expect(readTimes).toEqual([5000, 15000, 35000, 65000, 95000]);
});

test('hidden history returning after the deadline merges active consumers into one read without restarting periodic work', async () => {
  const f = fixture();
  const startedAt = Date.now();
  const readTimes: number[] = [];
  fetcher.mockImplementation(() => {
    readTimes.push(Date.now() - startedAt);
    return Promise.resolve(Response.json({ ok: true, data: history.result.data }));
  });
  const view = render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  setHidden(true);
  fireEvent(document, new Event('visibilitychange'));
  await advance(2000);
  view.rerender(
    <f.Provider>
      <HistoryProbe />
      <HistoryProbe name="two" />
    </f.Provider>,
  );
  await advance(123000);
  expect(readTimes).toEqual([]);
  setHidden(false);
  fireEvent(document, new Event('visibilitychange'));
  fireEvent(window, new Event('focus'));
  await advance(60000);
  expect(readTimes).toEqual([125000]);
  fireEvent.click(screen.getByRole('button', { name: 'one' }));
  await advance(1);
  expect(readTimes).toEqual([125000, 185000]);
});

test('payment expiry after the polling deadline reads authority once without restarting the cycle', async () => {
  const f = fixture();
  const expiresAt = new Date(Date.now() + 150000).toISOString();
  const dataUpdatedAt = Date.now();
  const current = { ...order, creditMicro: '0', expiresAt };
  fetcher.mockImplementation(() =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: { ...current, paymentWindowExpired: Date.now() >= Date.parse(expiresAt) },
      }),
    ),
  );
  render(
    <ConsoleTestProvider>
      <f.Provider>
        <PaymentOrderPage
          id={current.id}
          initial={{ owner, result: { ok: true, data: current }, dataUpdatedAt }}
          initialWallet={{
            owner,
            result: { ok: true, data: { userId: owner.id, balanceMicro: '0' } },
            dataUpdatedAt,
          }}
          capabilities={{
            owner,
            result: { ok: false, error: { kind: 'forbidden' } },
            dataUpdatedAt,
          }}
        />
      </f.Provider>
    </ConsoleTestProvider>,
  );
  await advance(120000);
  expect(fetcher).toHaveBeenCalledTimes(23);
  await advance(29999);
  expect(fetcher).toHaveBeenCalledTimes(23);
  await advance(2);
  expect(fetcher).toHaveBeenCalledTimes(24);
  await advance(60000);
  expect(fetcher).toHaveBeenCalledTimes(24);
});

test('a delayed visible NOW tick cannot read past the original deadline or expose a cancellation error', async () => {
  const f = fixture();
  const startedAt = Date.now();
  const readTimes: number[] = [];
  fetcher.mockImplementation(() => {
    readTimes.push(Date.now() - startedAt);
    return Promise.resolve(Response.json({ ok: true, data: order }));
  });
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  const [resource] = f.scope().client.getQueryCache().getAll();
  const updatedAt = resource.state.dataUpdatedAt;
  act(() => {
    vi.setSystemTime(startedAt + 125000);
  });
  await advance(5000);
  expect(readTimes).toEqual([]);
  expect(resource.state).toMatchObject({
    dataUpdatedAt: updatedAt,
    error: null,
    fetchStatus: 'idle',
  });
  expect(screen.getByTestId('one')).toHaveTextContent('open:');
  fireEvent.click(screen.getByRole('button', { name: 'one' }));
  await advance(60000);
  expect(readTimes).toEqual([130000]);
});

test('a delayed visible history tick stops while explicit focus and manual reads remain available', async () => {
  const f = fixture();
  const startedAt = Date.now();
  const readTimes: number[] = [];
  fetcher.mockImplementation(() => {
    readTimes.push(Date.now() - startedAt);
    return Promise.resolve(Response.json({ ok: true, data: history.result.data }));
  });
  render(
    <f.Provider>
      <HistoryProbe />
    </f.Provider>,
  );
  act(() => {
    vi.setSystemTime(startedAt + 125000);
  });
  await advance(5000);
  expect(readTimes).toEqual([]);
  expect(screen.getByTestId('one')).toHaveTextContent('1:321:');
  fireEvent(window, new Event('focus'));
  await advance(60000);
  expect(readTimes).toEqual([130000]);
  fireEvent.click(screen.getByRole('button', { name: 'one' }));
  await advance(60000);
  expect(readTimes).toEqual([130000, 190000]);
});

test('an explicit NOW refresh paused offline after the deadline still reads once when it resumes', async () => {
  const f = fixture();
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  await advance(120000);
  const calls = fetcher.mock.calls.length;
  act(() => onlineManager.setOnline(false));
  try {
    fireEvent.click(screen.getByRole('button', { name: 'one' }));
    await advance(1000);
    expect(fetcher).toHaveBeenCalledTimes(calls);
    act(() => onlineManager.setOnline(true));
    await advance(60000);
    expect(fetcher).toHaveBeenCalledTimes(calls + 1);
  } finally {
    act(() => onlineManager.setOnline(true));
  }
});

test('cancelling a paused manual NOW refresh cannot authorize a later expired periodic tick', async () => {
  const f = fixture();
  const startedAt = Date.now();
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  act(() => onlineManager.setOnline(false));
  try {
    fireEvent.click(screen.getByRole('button', { name: 'one' }));
    await advance(1000);
    await act(async () => {
      await f.scope().client.cancelQueries();
    });
    act(() => {
      vi.setSystemTime(startedAt + 125000);
    });
    act(() => onlineManager.setOnline(true));
    await advance(10000);
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.getByTestId('one')).toHaveTextContent('open:');
    fireEvent.click(screen.getByRole('button', { name: 'one' }));
    await advance(1);
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    act(() => onlineManager.setOnline(true));
  }
});
