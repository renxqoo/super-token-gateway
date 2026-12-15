import type { APIResponse } from '@playwright/test';

interface ExitResponse {
  status: number;
  body: unknown;
}
interface ExitRoute {
  fetch(options: {
    maxRedirects: number;
  }): Promise<Pick<APIResponse, 'status' | 'headers' | 'body' | 'dispose'>>;
  fulfill(response: {
    status: number;
    headers: Record<string, string>;
    body: Buffer;
  }): Promise<void>;
  abort(): Promise<void>;
}
interface ExitPage {
  route(match: string, handler: (route: ExitRoute) => Promise<void>): Promise<unknown>;
  unroute(match: string, handler: (route: ExitRoute) => Promise<void>): Promise<unknown>;
}
async function readExit(route: ExitRoute) {
  const response = await route.fetch({ maxRedirects: 0 });
  try {
    return { status: response.status(), headers: response.headers(), body: await response.body() };
  } finally {
    await response.dispose();
  }
}
export async function captureRealPreviewExit(page: ExitPage, click: () => Promise<void>) {
  const captured = Promise.withResolvers<ExitResponse>();
  const match = '**/api/content-preview/exit';
  const handler = async (route: ExitRoute) => {
    try {
      const response = await readExit(route);
      await route.fulfill(response);
      captured.resolve({
        status: response.status,
        body: JSON.parse(response.body.toString('utf8')),
      });
    } catch (error) {
      captured.reject(error);
      await route.abort();
    }
  };
  await page.route(match, handler);
  try {
    const [, response] = await Promise.all([click(), captured.promise]);
    return response;
  } finally {
    await page.unroute(match, handler);
  }
}
