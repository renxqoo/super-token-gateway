import { expect, test, vi } from 'vitest';
import { createSupportService } from '../server';
import type { ConsoleRequest } from '../../service/server';
import { ticketId } from '../testing/support-fixture';

test.each([
  { account: { ok: false as const, error: { kind: 'forbidden' as const } }, kind: 'forbidden' },
  {
    account: { ok: false as const, error: { kind: 'unauthenticated' as const } },
    kind: 'unauthenticated',
  },
  { account: { ok: true as const, data: { id: '6', role: 1, status: 0 } }, kind: 'forbidden' },
])(
  'a capability network failure cannot mask a known $kind account rejection',
  async ({ account, kind }) => {
    const request = vi
      .fn<ConsoleRequest>()
      .mockImplementation(({ path }) =>
        Promise.resolve(
          path.endsWith('/capabilities') ? { ok: false, error: { kind: 'network' } } : account,
        ),
      );
    expect(await createSupportService(request).bootstrap()).toMatchObject({
      ok: false,
      error: { kind },
    });
  },
);

test.each([
  {
    metadata: { kind: 'network' as const },
    contents: { kind: 'forbidden' as const, httpStatus: 403 },
  },
  {
    metadata: { kind: 'network' as const },
    contents: { kind: 'business' as const, httpStatus: 404 },
  },
  {
    metadata: { kind: 'forbidden' as const, httpStatus: 403 },
    contents: { kind: 'unauthenticated' as const, httpStatus: 401 },
  },
])(
  'a known message rejection $contents.kind takes precedence over metadata $metadata.kind failure',
  async ({ metadata, contents }) => {
    const request = vi
      .fn<ConsoleRequest>()
      .mockImplementation(({ path }) =>
        Promise.resolve({ ok: false, error: path.endsWith('/messages') ? contents : metadata }),
      );
    expect(await createSupportService(request, 'admin').read(ticketId)).toEqual({
      ok: false,
      error: contents,
    });
  },
);
