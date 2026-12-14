import { afterEach, expect, test, vi } from 'vitest';
import * as commands from '../support';
import { runNextAuthenticatedRequest } from '../../../modules/auth/server';
import { ticket, ticketId, messageId, owner } from '../../../modules/console/support/testing';

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers({ Origin: 'https://oneaster.test' })),
}));
vi.mock('../../../modules/auth/server', () => ({ runNextAuthenticatedRequest: vi.fn() }));
const access = {
  user: { ...owner, username: 'reader', displayName: 'Reader' },
  upstreamUrl: 'https://core.example',
  timeoutMs: 1000,
  accessToken: 'private-access',
};
afterEach(() => vi.unstubAllGlobals());

test('the support Action surface only contains four write commands and preserves intent, mode and version protocols', async () => {
  vi.mocked(runNextAuthenticatedRequest).mockImplementation((operation) => operation(access));
  const fetcher = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
    let data: unknown = { ticket, message_id: messageId, reused: false };
    if (init?.method === 'DELETE') data = { deleted: true };
    if (init?.method === 'PATCH') data = ticket;
    return Promise.resolve(Response.json({ success: true, data }));
  });
  vi.stubGlobal('fetch', fetcher);
  expect(Object.keys(commands).toSorted()).toEqual([
    'changeSupportStatus',
    'createSupportTicket',
    'deleteSupportUpload',
    'replySupportTicket',
  ]);
  const key = '00000000-0000-4000-8000-000000000004';
  const creation = {
    key,
    input: {
      type: 'other' as const,
      title: 'Please inspect',
      description: 'Please inspect this original support request.',
      attachment_ids: [],
    },
  };
  const reply = { key, input: { content: 'Preserve this original reply.', attachment_ids: [] } };
  expect((await commands.createSupportTicket(owner, creation)).ok).toBe(true);
  expect((await commands.replySupportTicket({ owner, mode: 'admin' }, ticketId, reply)).ok).toBe(
    true,
  );
  expect(
    (
      await commands.changeSupportStatus({ owner, mode: 'admin' }, ticketId, {
        status: 'resolved',
        version: 4,
      })
    ).ok,
  ).toBe(true);
  expect((await commands.deleteSupportUpload(owner, ticketId)).ok).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(4);
  for (const [, init] of fetcher.mock.calls)
    expect(new Headers(init?.headers).get('Origin')).toBe('https://oneaster.test');
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    body: JSON.stringify(creation.input),
  });
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('Idempotency-Key')).toBe(key);
  const [, [replyUrl, replyInit], [, statusInit]] = fetcher.mock.calls;
  expect(replyUrl instanceof Request ? replyUrl.url : replyUrl.toString()).toContain(
    `/oneaster/v1/admin/support/tickets/${ticketId}/messages`,
  );
  expect(new Headers(replyInit?.headers).get('Idempotency-Key')).toBe(key);
  expect(statusInit).toMatchObject({
    method: 'PATCH',
    body: JSON.stringify({ status: 'resolved', version: 4 }),
  });
  for (const call of vi.mocked(runNextAuthenticatedRequest).mock.calls) expect(call[1]).toBe(true);
});
