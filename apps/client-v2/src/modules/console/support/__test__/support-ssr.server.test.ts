import { afterEach, expect, test, vi } from 'vitest';
import { readSupportBootstrap, readSupportDetail, readSupportList } from '../server';
import { runNextAuthenticatedRequest } from '../../../auth/server';
import {
  bootstrap,
  capabilities,
  conversation,
  owner,
  ticket,
  ticketId,
} from '../testing/support-fixture';

vi.mock('next/headers', () => ({ headers: () => Promise.resolve(new Headers()) }));
vi.mock('../../../auth/server', () => ({ runNextAuthenticatedRequest: vi.fn() }));
const access = {
  user: { ...owner, username: 'reader', displayName: 'Reader' },
  upstreamUrl: 'https://core.example',
  timeoutMs: 1000,
  accessToken: 'private-access',
};
afterEach(() => vi.unstubAllGlobals());
test('support SSR directly reads services and carries the verified owner, actual parameters and completion timestamp', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  const fetcher = vi.fn<typeof fetch>().mockImplementation((input) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    let data: unknown = capabilities;
    if (url.pathname.endsWith('/account')) data = { id: owner.id, status: 1, role: 1 };
    else if (url.pathname.endsWith('/messages')) data = { ...conversation.messages, page: 2 };
    else if (url.pathname.endsWith(ticketId)) data = ticket;
    else if (url.pathname.endsWith('/tickets'))
      data = { items: [ticket], total: 11, page: 2, size: 10 };
    return Promise.resolve(Response.json({ success: true, data }));
  });
  vi.stubGlobal('fetch', fetcher);
  const started = Date.now();
  const boot = await readSupportBootstrap(owner);
  const list = await readSupportList(owner, 'admin', {
    page: 2,
    size: 10,
    status: 'open',
    user_id: '6',
  });
  const detail = await readSupportDetail(owner, 'admin', { id: ticketId, page: 2 });
  expect(boot).toMatchObject({ owner, result: { ok: true, data: bootstrap } });
  expect(list).toMatchObject({
    owner,
    mode: 'admin',
    query: { page: 2, size: 10, status: 'open', user_id: '6' },
    result: { ok: true, data: { page: 2, size: 10 } },
  });
  expect(detail).toMatchObject({
    owner,
    mode: 'admin',
    id: ticketId,
    page: 2,
    result: { ok: true, data: { ticket, messages: { page: 2 } } },
  });
  for (const result of [boot, list, detail]) {
    expect(result.dataUpdatedAt).toBeGreaterThanOrEqual(started);
    expect(result.dataUpdatedAt).toBeLessThanOrEqual(Date.now());
  }
  expect(fetcher).toHaveBeenCalledTimes(5);
  for (const [input] of fetcher.mock.calls)
    expect(new URL(input instanceof Request ? input.url : input.toString()).origin).toBe(
      'https://core.example',
    );
});
test('a changed SSR Cookie identity cannot execute private support reads under a stale owner', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) =>
    operation({ ...access, user: { ...access.user, id: '99' } }),
  );
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  for (const result of [
    await readSupportBootstrap(owner),
    await readSupportList(owner, 'user', { page: 1, size: 20 }),
    await readSupportDetail(owner, 'user', { id: ticketId }),
  ])
    expect(result).toMatchObject({
      owner,
      result: { ok: false, error: { kind: 'session-changed' } },
    });
  expect(fetcher).not.toHaveBeenCalled();
});
