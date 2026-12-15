import type { BrowserContext, Page, Request, Response } from '@playwright/test';

interface StylesheetFailure {
  url: string;
  failure: string;
}

export function observeStylesheets(context: BrowserContext) {
  const failures: StylesheetFailure[] = [];
  const pages = new Set<Page>();
  function failed(request: Request) {
    if (request.resourceType() !== 'stylesheet') return;
    const failure = request.failure()?.errorText ?? 'Unknown stylesheet transport failure';
    if (failure === 'net::ERR_ABORTED') return;
    failures.push({ url: request.url(), failure });
  }
  function received(response: Response) {
    if (response.request().resourceType() !== 'stylesheet' || response.status() < 400) return;
    failures.push({ url: response.url(), failure: `HTTP ${response.status()}` });
  }
  function attach(page: Page) {
    pages.add(page);
    page.on('requestfailed', failed);
    page.on('response', received);
  }
  context.pages().forEach(attach);
  context.on('page', attach);
  return {
    failures,
    stop() {
      context.off('page', attach);
      for (const page of pages) {
        page.off('requestfailed', failed);
        page.off('response', received);
      }
      pages.clear();
    },
  };
}
