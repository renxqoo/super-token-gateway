import { expect, test, vi } from 'vitest';
import {
  createSupportService,
  readSupportReferences,
  uploadSupportAttachment,
  readSupportAttachment,
} from '../server';
import { createConsoleRequest, readLimitedBody } from '../../service/server';
import type { ConsoleRequest } from '../../service/server';
import {
  attachmentId,
  capabilities,
  key,
  messageId,
  mutation,
  ticket,
  ticketId,
  upload,
} from '../testing/support-fixture';

const access = {
  accessToken: 'native-session-secret',
  upstreamUrl: 'https://api.oneaster.test',
  timeoutMs: 1000,
  origin: 'https://oneaster.test',
};
function json(data: unknown, status = 200) {
  return Response.json({ data }, { status });
}
function port(data: unknown) {
  return vi.fn<ConsoleRequest>().mockResolvedValue({ ok: true, data });
}
const input = {
  type: 'other',
  title: 'Billing question',
  description: 'Please check this support question.',
  attachment_ids: [],
};

test('disabled capabilities without limits hide submission while account role is read independently', async () => {
  const request = vi.fn<ConsoleRequest>().mockImplementation(({ path }) =>
    Promise.resolve({
      ok: true,
      data: path.endsWith('capabilities') ? { enabled: false } : { id: '6', role: 10, status: 1 },
    }),
  );
  expect(await createSupportService(request).bootstrap()).toEqual({
    ok: true,
    data: { capabilities: { enabled: false }, canManage: true },
  });
});
test.each([9, 10])('fresh account role %i controls the management projection', async (role) => {
  const request = vi.fn<ConsoleRequest>().mockImplementation(({ path }) =>
    Promise.resolve({
      ok: true,
      data: path.endsWith('capabilities') ? capabilities : { id: '6', role, status: 1 },
    }),
  );
  expect(await createSupportService(request).bootstrap()).toMatchObject({
    ok: true,
    data: { canManage: role >= 10 },
  });
});
test('missing enabled limits and account failures never become an enabled or empty success', async () => {
  expect((await createSupportService(port({ enabled: true })).bootstrap()).ok).toBe(false);
  const request = vi
    .fn<ConsoleRequest>()
    .mockImplementation(({ path }) =>
      Promise.resolve(
        path.endsWith('capabilities')
          ? { ok: true, data: capabilities }
          : { ok: false, error: { kind: 'unauthenticated' } },
      ),
    );
  expect(await createSupportService(request).bootstrap()).toEqual({
    ok: false,
    error: { kind: 'unauthenticated' },
  });
});
test('creating a ticket sends a stable idempotency key, native Bearer, actual Origin and plain JSON', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(mutation, 201));
  const service = createSupportService(createConsoleRequest(access, fetcher));
  expect(await service.create({ key, input })).toEqual({ ok: true, data: mutation });
  const [[url, request]] = fetcher.mock.calls;
  expect(requestUrl(url)).toBe('https://api.oneaster.test/oneaster/v1/support/tickets');
  expect(request).toMatchObject({
    method: 'POST',
    cache: 'no-store',
    redirect: 'manual',
    headers: {
      Authorization: 'Bearer native-session-secret',
      Origin: 'https://oneaster.test',
      'Idempotency-Key': key,
    },
  });
  if (typeof request?.body !== 'string') throw new Error('Expected JSON request body');
  expect(JSON.parse(request.body)).toEqual(input);
});
test('support reads preserve actual Origin and never manufacture one for requests without it', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(json({ items: [], total: 0, page: 1, size: 20 })));
  await createSupportService(createConsoleRequest(access, fetcher)).list({ page: 1, size: 20 });
  expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ Origin: access.origin });
  await createSupportService(createConsoleRequest({ ...access, origin: undefined }, fetcher)).list({
    page: 1,
    size: 20,
  });
  expect(fetcher.mock.calls[1][1]?.headers).not.toHaveProperty('Origin');
});
test.each([
  { page: 0, size: 20 },
  { page: 10001, size: 20 },
  { page: 1, size: 101 },
  { page: 1, size: 20, user_id: '6' },
  { page: 1, size: 20, owner: '6' },
  { page: 1, size: 20, status: ['open'] },
])('invalid user list filters do not reach upstream: %j', async (query) => {
  const request = port(null);
  expect((await createSupportService(request).list(query)).ok).toBe(false);
  expect(request).not.toHaveBeenCalled();
});
test('administrator lists use the administrator endpoint with exact filters', async () => {
  const request = port({ items: [ticket], total: 1, page: 2, size: 20 });
  expect(
    (
      await createSupportService(request, 'admin').list({
        page: 2,
        size: 20,
        status: 'resolved',
        type: 'billing',
        user_id: '6',
      })
    ).ok,
  ).toBe(true);
  expect(request).toHaveBeenCalledWith({
    path: '/oneaster/v1/admin/support/tickets',
    query: { page: '2', size: '20', status: 'resolved', type: 'billing', user_id: '6' },
  });
});
test.each([
  { ...input, title: '🙂'.repeat(81) },
  { ...input, description: 'x'.repeat(19) },
  { ...input, description: 'x'.repeat(2001) },
  { ...input, type: 'generation' },
  { ...input, attachment_ids: [attachmentId, attachmentId] },
  { ...input, owner: '99' },
])('invalid create fields fail before side effects: %j', async (value) => {
  const request = port(mutation);
  expect((await createSupportService(request).create({ key, input: value })).ok).toBe(false);
  expect(request).not.toHaveBeenCalled();
});
test('80 Unicode characters and a real generation reference survive input normalization', async () => {
  const request = port(mutation);
  await createSupportService(request).create({
    key,
    input: {
      ...input,
      type: 'generation',
      title: `  ${'🙂'.repeat(80)}  `,
      description: '🙂'.repeat(20),
      reference: { type: 'request', id: 'native-request-123' },
    },
  });
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      body: expect.objectContaining({
        title: '🙂'.repeat(80),
        reference: { type: 'request', id: 'native-request-123' },
      }),
    }),
  );
});
test('complete API keys are rejected without sending credentials upstream', async () => {
  const request = port(mutation);
  expect(
    await createSupportService(request).create({
      key,
      input: { ...input, description: `API key: sk-${'a'.repeat(30)}` },
    }),
  ).toMatchObject({ ok: false, error: { upstreamCode: 'support_sensitive_content' } });
  expect(request).not.toHaveBeenCalled();
});
test('users cannot set resolved while administrator status uses the current version', async () => {
  const request = port(ticket);
  expect(
    (await createSupportService(request).status(ticketId, { status: 'resolved', version: 4 })).ok,
  ).toBe(false);
  expect(request).not.toHaveBeenCalled();
  expect(
    (
      await createSupportService(request, 'admin').status(ticketId, {
        status: 'resolved',
        version: 4,
      })
    ).ok,
  ).toBe(true);
  expect(request).toHaveBeenCalledWith({
    path: `/oneaster/v1/admin/support/tickets/${ticketId}/status`,
    method: 'PATCH',
    body: { status: 'resolved', version: 4 },
  });
});
test('version conflict preserves status and upstream error code for the caller to refresh', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      Response.json(
        { error: { code: 'support_version_conflict', message: 'Ticket changed' } },
        { status: 409 },
      ),
    );
  expect(
    await createSupportService(createConsoleRequest(access, fetcher)).status(ticketId, {
      status: 'closed',
      version: 4,
    }),
  ).toMatchObject({
    ok: false,
    error: { httpStatus: 409, upstreamCode: 'support_version_conflict' },
  });
});
test('detail reads metadata and paginated plain text independently and validates page identity', async () => {
  const request = vi.fn<ConsoleRequest>().mockImplementation(({ path }) =>
    Promise.resolve({
      ok: true,
      data: path.endsWith('messages')
        ? {
            items: [
              {
                id: messageId,
                author_id: '6',
                author_role: 'user',
                content: '<script>never run</script>',
                created_at: ticket.created_at,
                attachments: [],
              },
            ],
            events: [],
            total: 21,
            page: 2,
            size: 20,
          }
        : ticket,
    }),
  );
  expect(await createSupportService(request).read(ticketId, 2)).toMatchObject({
    ok: true,
    data: {
      ticket: { version: 4 },
      messages: { page: 2, items: [{ content: '<script>never run</script>' }] },
    },
  });
  expect((await createSupportService(request).read(ticketId, 1)).ok).toBe(false);
});
test('native page_size request responses load real request_id references instead of failing as invalid', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      success: true,
      data: {
        items: [{ id: 72, request_id: 'native-request-123', private_data: 'not exposed' }],
        total: 1,
        page: 1,
        page_size: 20,
      },
    }),
  );
  expect(
    await readSupportReferences(createConsoleRequest(access, fetcher), {
      type: 'request',
      page: 1,
      search: 'native-request-123',
    }),
  ).toEqual({
    ok: true,
    data: { items: [{ type: 'request', id: 'native-request-123' }], total: 1, page: 1, size: 20 },
  });
  expect(requestUrl(fetcher.mock.calls[0][0])).toBe(
    'https://api.oneaster.test/api/log/self?p=1&page_size=20&request_id=native-request-123',
  );
});
test('native page_size task responses load task_id references and preserve authentication failures', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        success: true,
        data: {
          items: [{ task_id: 'task_native', upstream_task_id: 'provider-secret' }],
          total: 1,
          page: 1,
          page_size: 20,
        },
      }),
    )
    .mockResolvedValueOnce(Response.json({}, { status: 401 }));
  expect(
    await readSupportReferences(createConsoleRequest(access, fetcher), {
      type: 'task',
      page: 1,
      search: '',
    }),
  ).toMatchObject({ ok: true, data: { items: [{ type: 'task', id: 'task_native' }] } });
  expect(
    await readSupportReferences(createConsoleRequest(access, fetcher), {
      type: 'task',
      page: 1,
      search: '',
    }),
  ).toMatchObject({ ok: false, error: { kind: 'unauthenticated' } });
});
test('screenshots use raw bytes and reject an attacker-controlled content URL', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(upload, 201));
  const bytes = new Uint8Array([137, 80, 78, 71]);
  expect(
    (
      await uploadSupportAttachment(
        access,
        { bytes, mime: 'image/png', signal: new AbortController().signal },
        fetcher,
      )
    ).ok,
  ).toBe(true);
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    body: bytes,
  });
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('content-type')).toBe('image/png');
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('origin')).toBe(access.origin);
  fetcher.mockResolvedValue(json({ ...upload, content_url: 'https://attacker.invalid/private' }));
  expect(
    (
      await uploadSupportAttachment(
        access,
        { bytes, mime: 'image/png', signal: new AbortController().signal },
        fetcher,
      )
    ).ok,
  ).toBe(false);
});
test('screenshot download is bounded and rejects redirects and incorrect MIME', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/png' } }),
    )
    .mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'https://other.invalid' } }),
    )
    .mockResolvedValueOnce(new Response('not PNG', { headers: { 'Content-Type': 'text/html' } }));
  expect(
    await readSupportAttachment(
      access,
      { id: attachmentId, signal: new AbortController().signal },
      fetcher,
    ),
  ).toEqual({ ok: true, data: new Uint8Array([1, 2]) });
  expect(
    (
      await readSupportAttachment(
        access,
        { id: attachmentId, signal: new AbortController().signal },
        fetcher,
      )
    ).ok,
  ).toBe(false);
  expect(
    (
      await readSupportAttachment(
        access,
        { id: attachmentId, signal: new AbortController().signal },
        fetcher,
      )
    ).ok,
  ).toBe(false);
});
test('cancelled and oversized streams stop consuming request bytes', async () => {
  const cancel = vi.fn();
  const controller = new AbortController();
  const pending = readLimitedBody(
    new Response(new ReadableStream({ cancel })),
    10,
    controller.signal,
  );
  controller.abort();
  expect(await pending).toBeNull();
  expect(cancel).toHaveBeenCalled();
  expect(await readLimitedBody(new Response(new Uint8Array(11)), 10)).toBeNull();
});

function requestUrl(value: RequestInfo | URL) {
  if (value instanceof URL) return value.href;
  return typeof value === 'string' ? value : value.url;
}
