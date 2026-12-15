import { expect, it, vi } from 'vitest';
import { captureRealPreviewExit } from '../../../e2e/real/preview-exit';

type Page = Parameters<typeof captureRealPreviewExit>[0];
type Handler = Parameters<Page['route']>[1];
function fixture(status = 200) {
  let navigated = false;
  const body = Buffer.from(
    JSON.stringify(
      status === 200 ? { exited: true, revoked: true } : { error: 'revocation_unconfirmed' },
    ),
  );
  const response = {
    status: () => status,
    headers: () => ({ 'content-type': 'application/json', 'cache-control': 'no-store' }),
    body: vi.fn(() => {
      if (navigated) throw new Error('No resource with given identifier found');
      return Promise.resolve(body);
    }),
    dispose: vi.fn(() => Promise.resolve()),
  };
  let handler: Handler | undefined;
  const page = {
    route: vi.fn<Page['route']>().mockImplementation((_match, callback) => {
      handler = callback;
      return Promise.resolve(null);
    }),
    unroute: vi.fn<Page['unroute']>().mockResolvedValue(null),
  };
  const route = {
    fetch: vi.fn(() => Promise.resolve(response)),
    fulfill: vi.fn(() => {
      navigated = true;
      return Promise.resolve();
    }),
    abort: vi.fn(() => Promise.resolve()),
  };
  async function click() {
    if (!handler) throw new Error('The real exit observer must be installed before the click');
    await handler(route);
  }
  return { page, route, response, click, body };
}
it('the real exit response body is captured before client navigation discards its browser resource', async () => {
  const { page, route, response, click, body } = fixture();
  expect(await captureRealPreviewExit(page, click)).toEqual({
    status: 200,
    body: { exited: true, revoked: true },
  });
  expect(route.fetch).toHaveBeenCalledExactlyOnceWith({ maxRedirects: 0 });
  expect(route.fulfill).toHaveBeenCalledExactlyOnceWith({
    status: 200,
    headers: response.headers(),
    body,
  });
  expect(response.body).toHaveBeenCalledOnce();
  expect(response.dispose).toHaveBeenCalledOnce();
  expect(page.unroute).toHaveBeenCalledOnce();
});
it('an actual failed revocation response is preserved instead of reported as confirmed', async () => {
  const { page, click } = fixture(503);
  expect(await captureRealPreviewExit(page, click)).toEqual({
    status: 503,
    body: { error: 'revocation_unconfirmed' },
  });
  expect(page.unroute).toHaveBeenCalledOnce();
});
it('failed network capture still aborts the intercepted request and removes its observer', async () => {
  const { page, route, click } = fixture();
  route.fetch.mockRejectedValue(new Error('Connection closed'));
  await expect(captureRealPreviewExit(page, click)).rejects.toThrow('Connection closed');
  expect(route.fulfill).not.toHaveBeenCalled();
  expect(route.abort).toHaveBeenCalledOnce();
  expect(page.unroute).toHaveBeenCalledOnce();
});
