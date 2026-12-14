import { beforeEach, expect, test, vi } from 'vitest';
import { readSupportAttachment, uploadSupportAttachment } from '../support-binary.server';

const access = { upstreamUrl: 'https://core.test', accessToken: 'test-token', timeoutMs: 10 };

beforeEach(() => vi.useFakeTimers());

test.each([
  ['download', 'timeout'],
  ['download', 'caller'],
  ['upload', 'timeout'],
  ['upload', 'caller'],
] as const)(
  'regression: %s interrupted during its response body retains %s classification',
  async (operation, cause) => {
    const caller = new AbortController();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(body, {
        headers: { 'Content-Type': operation === 'download' ? 'image/png' : 'application/json' },
      }),
    );
    const result =
      operation === 'download'
        ? readSupportAttachment(
            access,
            { id: '00000000-0000-0000-0000-000000000001', signal: caller.signal },
            fetcher,
          )
        : uploadSupportAttachment(
            access,
            { bytes: new Uint8Array([1]), mime: 'image/png', signal: caller.signal },
            fetcher,
          );
    await vi.advanceTimersByTimeAsync(0);
    expect(body.locked).toBe(true);
    if (cause === 'caller') caller.abort();
    else await vi.advanceTimersByTimeAsync(10);
    expect(await result).toEqual({
      ok: false,
      error: { kind: cause === 'caller' ? 'aborted' : 'timeout' },
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  },
);
