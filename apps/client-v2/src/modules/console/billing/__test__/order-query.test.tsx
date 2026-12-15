import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import {
  fixture,
  advance,
  fetcher,
  PaymentProbe,
  owner,
  order,
  setHidden,
} from './order-query-fixture';
test('staggered NOW consumers keep the original SSR first poll and one effective fast HTTP cycle', async () => {
  const f = fixture();
  const view = render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  expect(fetcher).not.toHaveBeenCalled();
  await advance(2000);
  view.rerender(
    <f.Provider>
      <PaymentProbe />
      <PaymentProbe name="two" />
    </f.Provider>,
  );
  await advance(3000);
  expect(fetcher).toHaveBeenCalledOnce();
  await advance(2000);
  expect(fetcher).toHaveBeenCalledOnce();
  await advance(13000);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
  expect(headers.get('X-OneAster-Owner')).toBe(owner.id);
  expect(headers.get('X-OneAster-Issuer')).toBe(owner.issuer);
  expect(headers.get('Accept-Language')).toBe('en');
});

test('NOW failures use 5/10/20/30 second spacing without a nested transport retry', async () => {
  const f = fixture();
  fetcher.mockImplementation(() =>
    Promise.resolve(Response.json({ ok: false, error: { kind: 'network' } })),
  );
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  await advance(4999);
  expect(fetcher).not.toHaveBeenCalled();
  await advance(1);
  expect(fetcher).toHaveBeenCalledOnce();
  await advance(9999);
  expect(fetcher).toHaveBeenCalledOnce();
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await advance(19999);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await advance(29999);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(screen.getByTestId('one')).toHaveTextContent('open:network');
});

test('NOW deadline survives manual refresh and cached remount and only explicit reads work after it', async () => {
  const f = fixture();
  const view = render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  await advance(119000);
  const calls = fetcher.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'one' }));
  await advance(0);
  expect(fetcher).toHaveBeenCalledTimes(calls + 1);
  view.rerender(
    <f.Provider>
      <PaymentProbe />
      <PaymentProbe name="two" />
    </f.Provider>,
  );
  await advance(121000);
  fireEvent(window, new Event('focus'));
  fireEvent(document, new Event('visibilitychange'));
  await advance(0);
  expect(fetcher).toHaveBeenCalledTimes(calls + 1);
  fireEvent.click(screen.getByRole('button', { name: 'two' }));
  await advance(0);
  expect(fetcher).toHaveBeenCalledTimes(calls + 2);
});

test.each(['paid', 'expired', 'failed'] as const)(
  'NOW %s permanently stops the periodic cycle even after a failed manual read',
  async (state) => {
    const f = fixture();
    fetcher
      .mockResolvedValueOnce(Response.json({ ok: true, data: { ...order, state } }))
      .mockImplementation(() =>
        Promise.resolve(Response.json({ ok: false, error: { kind: 'network' } })),
      );
    render(
      <f.Provider>
        <PaymentProbe />
      </f.Provider>,
    );
    await advance(5000);
    expect(fetcher).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button'));
    await advance(60000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('one')).toHaveTextContent(`${state}:network`);
  },
);

test('hidden NOW pauses periodic reads and in-flight manual reads merge without overlaps', async () => {
  const f = fixture();
  const slow = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(slow.promise);
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  setHidden(true);
  fireEvent(document, new Event('visibilitychange'));
  await advance(10000);
  expect(fetcher).not.toHaveBeenCalled();
  setHidden(false);
  fireEvent(document, new Event('visibilitychange'));
  await advance(5000);
  expect(fetcher).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button'));
  await advance(5000);
  expect(fetcher).toHaveBeenCalledOnce();
  slow.resolve(Response.json({ ok: true, data: order }));
  await advance(0);
  await advance(5000);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test.each([{ kind: 'forbidden' }, { kind: 'business', httpStatus: 404 }])(
  'NOW denial %j removes the link DTO and only successful manual recovery permits polling',
  async (failure) => {
    const f = fixture();
    fetcher
      .mockResolvedValueOnce(Response.json({ ok: false, error: failure }))
      .mockImplementation(() => Promise.resolve(Response.json({ ok: true, data: order })));
    render(
      <f.Provider>
        <PaymentProbe />
      </f.Provider>,
    );
    await advance(5001);
    expect(screen.getByTestId('one')).toHaveTextContent('empty');
    fireEvent(window, new Event('focus'));
    await advance(30000);
    expect(fetcher).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button'));
    await advance(1);
    expect(screen.getByTestId('one')).toHaveTextContent('open');
    await advance(5000);
    expect(fetcher).toHaveBeenCalledTimes(3);
  },
);

test('scope switch cancels the old HTTP request and ignores its late successful order', async () => {
  const f = fixture();
  const slow = Promise.withResolvers<Response>();
  fetcher.mockReturnValueOnce(slow.promise);
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  await advance(5000);
  const signal = fetcher.mock.calls[0][1]?.signal;
  act(() => f.change({ status: 'authenticated', owner: { ...owner, id: '43' }, revision: 1 }));
  expect(signal?.aborted).toBe(true);
  slow.resolve(Response.json({ ok: true, data: order }));
  await advance(0);
  expect(screen.getByTestId('one')).not.toHaveTextContent('open');
});

test('an old scope denial cannot revoke a newly authenticated owner order or stop its reads', async () => {
  const f = fixture();
  const old = Promise.withResolvers<Response>();
  fetcher
    .mockReturnValueOnce(old.promise)
    .mockImplementation(() =>
      Promise.resolve(
        Response.json({ ok: true, data: { ...order, userId: '43', state: 'expired' } }),
      ),
    );
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  await advance(5000);
  act(() => f.change({ status: 'authenticated', owner: { ...owner, id: '43' }, revision: 1 }));
  await advance(1);
  expect(screen.getByTestId('one')).toHaveTextContent('expired:');
  old.resolve(Response.json({ ok: false, error: { kind: 'unauthenticated' } }));
  await advance(1);
  expect(f.scope().enabled).toBe(true);
  expect(screen.getByTestId('one')).toHaveTextContent('expired:');
  fireEvent.click(screen.getByRole('button'));
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test('Origin denial retains the last real NOW DTO and leaves its account scope usable', async () => {
  const f = fixture();
  fetcher.mockImplementation(() =>
    Promise.resolve(
      Response.json({ ok: false, error: { kind: 'forbidden', upstreamCode: 'origin_denied' } }),
    ),
  );
  render(
    <f.Provider>
      <PaymentProbe />
    </f.Provider>,
  );
  fireEvent.click(screen.getByRole('button'));
  await advance(1);
  expect(screen.getByTestId('one')).toHaveTextContent('open:forbidden');
  expect(f.scope().enabled).toBe(true);
  await advance(30000);
  expect(fetcher).toHaveBeenCalledOnce();
});
