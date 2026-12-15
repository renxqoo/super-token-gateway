import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleRecoveryProvider } from '../../account';
import { useUsageExport } from '../use-usage-export';

const url =
  '/api/console/requests/export?owner=42&from=2026-10-01T00%3A00%3A00Z&to=2026-10-02T00%3A00%3A00Z';
const csv = '\ufeffid,charge_micro\naccount-request,1\n';
const fetcher = vi.fn<typeof fetch>();

beforeEach(() => {
  window.history.replaceState(null, '', '/en/console/usage');
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllGlobals());

function fileResponse() {
  return new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
}

test.each([
  { status: 401, kind: 'unauthenticated' },
  { status: 403, kind: 'session-changed' },
  { status: 413, kind: 'business' },
  { status: 429, kind: 'rate-limited' },
])(
  'export HTTP$status shows an error and leaves the usage page instead of navigating to JSON',
  async ({ status, kind }) => {
    const create = vi.spyOn(URL, 'createObjectURL');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    fetcher.mockResolvedValue(
      Response.json({ ok: false, error: { kind, message: 'Narrow the export range' } }, { status }),
    );
    const { result } = renderHook(() => useUsageExport());
    await act(() => result.current.download(url));
    expect(result.current.pending).toBe(false);
    expect(result.current.error).toMatchObject({ kind });
    expect(window.location.pathname).toBe('/en/console/usage');
    expect(create).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  },
);

test('HTTP429 keeps the Retry-After evidence already preserved by the file BFF', async () => {
  fetcher.mockResolvedValue(
    Response.json(
      { ok: false, error: { kind: 'rate-limited', retryAfterSeconds: 60 } },
      { status: 429, headers: { 'Retry-After': '60' } },
    ),
  );
  const { result } = renderHook(() => useUsageExport());
  await act(() => result.current.download(url));
  expect(result.current.error).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: 60 });
});

test.each(['timeout', 'network', 'invalid-response', 'configuration'] as const)(
  'export %s errors are not disguised as a generic business failure',
  async (kind) => {
    fetcher.mockResolvedValue(
      Response.json(
        { ok: false, error: { kind, message: 'private upstream detail' } },
        { status: 502 },
      ),
    );
    const { result } = renderHook(() => useUsageExport());
    await act(() => result.current.download(url));
    expect(result.current.error).toEqual({ kind });
    expect(result.current.pending).toBe(false);
  },
);

test('an export permission denial is not mistaken for an account change', async () => {
  const recover = vi.fn(() => Promise.resolve());
  fetcher.mockResolvedValue(
    Response.json({ ok: false, error: { kind: 'forbidden' } }, { status: 403 }),
  );
  const { result } = renderHook(() => useUsageExport(), {
    wrapper: ({ children }) => (
      <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>
    ),
  });
  await act(() => result.current.download(url));
  expect(result.current.error).toEqual({ kind: 'forbidden' });
  expect(recover).not.toHaveBeenCalled();
});

test.each([
  { header: '0', seconds: 0 },
  { header: '86401', seconds: 86400 },
  { header: '99999999999999999999999999999999999999999999', seconds: 86400 },
])('rate-limit wait remains bounded for Retry-After $header', async ({ header, seconds }) => {
  fetcher.mockResolvedValue(
    new Response('{', {
      status: 429,
      headers: { 'Retry-After': header, 'Content-Type': 'application/json' },
    }),
  );
  const { result } = renderHook(() => useUsageExport());
  await act(() => result.current.download(url));
  expect(result.current.error).toEqual({ kind: 'rate-limited', retryAfterSeconds: seconds });
});

test.each([null, '-1', '1.5', 'NaN', 'Infinity', '60, 120'])(
  'invalid Retry-After does not create an invalid countdown: %s',
  async (header) => {
    fetcher.mockResolvedValue(
      Response.json(
        { ok: false, error: { kind: 'rate-limited' } },
        {
          status: 429,
          headers: header === null ? {} : { 'Retry-After': header },
        },
      ),
    );
    const { result } = renderHook(() => useUsageExport());
    await act(() => result.current.download(url));
    expect(result.current.error).toEqual({ kind: 'rate-limited' });
  },
);

test('a successful download releases its object URL and temporary anchor', async () => {
  fetcher.mockResolvedValue(fileResponse());
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:live-export');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    expect(this.download).toBe('oneaster-requests.csv');
    expect(this.href).toBe('blob:live-export');
    expect(this.isConnected).toBe(true);
  });
  const { result } = renderHook(() => useUsageExport());
  await act(() => result.current.download(url));
  expect(result.current.error).toBeNull();
  expect(result.current.pending).toBe(false);
  expect(click).toHaveBeenCalledOnce();
  expect(create).toHaveBeenCalledWith(expect.any(Blob));
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:live-export');
  expect(document.querySelector('a[download]')).toBeNull();
  expect(window.location.pathname).toBe('/en/console/usage');
});

test('a blocked browser download still releases its object URL and reports failure', async () => {
  fetcher.mockResolvedValue(fileResponse());
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:blocked-export');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
    throw new Error('Private browser failure');
  });
  const { result } = renderHook(() => useUsageExport());
  await act(() => result.current.download(url));
  expect(result.current.error).toEqual({ kind: 'network' });
  expect(result.current.pending).toBe(false);
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:blocked-export');
  expect(document.querySelector('a[download]')).toBeNull();
});

test('duplicate clicks cannot start a second export while its response is pending', async () => {
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValue(pending.promise);
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:single-export');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const { result } = renderHook(() => useUsageExport());
  let download: Promise<void>;
  act(() => {
    download = result.current.download(url);
  });
  expect(result.current.pending).toBe(true);
  await act(() => result.current.download(url));
  expect(fetcher).toHaveBeenCalledOnce();
  await act(() => {
    pending.resolve(fileResponse());
    return download;
  });
  expect(result.current.pending).toBe(false);
});

test('leaving the page aborts an in-flight export and ignores a late response', async () => {
  const pending = Promise.withResolvers<Response>();
  fetcher.mockReturnValue(pending.promise);
  const create = vi.spyOn(URL, 'createObjectURL');
  const { result, unmount } = renderHook(() => useUsageExport());
  let download: Promise<void>;
  act(() => {
    download = result.current.download(url);
  });
  const signal = fetcher.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(() => {
    pending.resolve(fileResponse());
    return download;
  });
  expect(create).not.toHaveBeenCalled();
  expect(document.querySelector('a[download]')).toBeNull();
});

test('unmounting while CSV bytes are still loading cannot create a later download', async () => {
  const body = Promise.withResolvers<Blob>();
  const response = fileResponse();
  vi.spyOn(response, 'blob').mockReturnValue(body.promise);
  fetcher.mockResolvedValue(response);
  const create = vi.spyOn(URL, 'createObjectURL');
  const { result, unmount } = renderHook(() => useUsageExport());
  let download: Promise<void>;
  await act(() => {
    download = result.current.download(url);
    return Promise.resolve();
  });
  expect(result.current.pending).toBe(true);
  unmount();
  await act(() => {
    body.resolve(new Blob([csv]));
    return download;
  });
  expect(create).not.toHaveBeenCalled();
});

test('JSON masquerading as a successful file never downloads or navigates away', async () => {
  fetcher.mockResolvedValue(Response.json({ ok: true, data: [] }));
  const create = vi.spyOn(URL, 'createObjectURL');
  const { result } = renderHook(() => useUsageExport());
  await act(() => result.current.download(url));
  expect(result.current.error).toEqual({ kind: 'invalid-response' });
  expect(result.current.pending).toBe(false);
  expect(create).not.toHaveBeenCalled();
  expect(window.location.pathname).toBe('/en/console/usage');
});

test.each([401, 403])(
  'terminal export HTTP%s enters the shared console recovery port',
  async (status) => {
    const recover = vi.fn(() => Promise.resolve());
    fetcher.mockResolvedValue(Response.json({ ok: false }, { status }));
    const { result } = renderHook(() => useUsageExport(), {
      wrapper: ({ children }) => (
        <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>
      ),
    });
    await act(() => result.current.download(url));
    expect(recover).toHaveBeenCalledExactlyOnceWith({
      kind: status === 401 ? 'unauthenticated' : 'session-changed',
    });
  },
);

test('an oversized export keeps its visible error without starting authentication recovery', async () => {
  const recover = vi.fn(() => Promise.resolve());
  fetcher.mockResolvedValue(
    Response.json({ ok: false, error: { message: 'Narrow the range' } }, { status: 413 }),
  );
  const { result } = renderHook(() => useUsageExport(), {
    wrapper: ({ children }) => (
      <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>
    ),
  });
  await act(() => result.current.download(url));
  expect(result.current.error).toEqual({ kind: 'business', message: 'Narrow the range' });
  expect(recover).not.toHaveBeenCalled();
});

test('a custom filename and onSuccess callback are applied only on successful CSV download', async () => {
  fetcher.mockResolvedValueOnce(fileResponse());
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:custom-export');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  let actualDownload = '';
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    actualDownload = this.download;
  });
  const onSuccess = vi.fn();
  const { result } = renderHook(() => useUsageExport());
  await act(() =>
    result.current.download(
      url,
      'oneaster_personal_token-records_20261001-20261002_utc.csv',
      onSuccess,
    ),
  );
  expect(actualDownload).toBe('oneaster_personal_token-records_20261001-20261002_utc.csv');
  expect(onSuccess).toHaveBeenCalledOnce();
});
