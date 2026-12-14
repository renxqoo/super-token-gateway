import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import type { Locator, Page, Request, Response, TestInfo } from '@playwright/test';

interface RequestRecord {
  path: string;
  method: string;
  type: string;
  action: boolean;
  rsc: boolean;
  atMs: number;
  durationMs: number | null;
  responseBodyBytes: number | null;
  responseHeadersBytes: number | null;
  status: number | null;
  failed: string | null;
}

export async function installPerformanceObserver(page: Page) {
  await page.addInitScript(() => {
    Reflect.set(window, '__queryPerformanceLcp', null);
    new PerformanceObserver((entries) => {
      for (const entry of entries.getEntries())
        Reflect.set(window, '__queryPerformanceLcp', entry.startTime);
    }).observe({ type: 'largest-contentful-paint', buffered: true });
  });
}

export async function observeVisibleQuote(
  button: Locator,
  expected: { name: string; amount: string },
) {
  await button.evaluate((element, target) => {
    const observation = { name: target.name, at: null as number | null };
    const observer = new MutationObserver(check);
    function check() {
      const ids = element.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
      const visible = ids.some((id) => {
        const node = document.getElementById(id);
        return (
          node &&
          element.contains(node) &&
          node.textContent === target.amount &&
          node.getClientRects().length > 0
        );
      });
      if (!visible) return;
      observation.at = performance.now();
      observer.disconnect();
    }
    Reflect.set(window, '__queryPerformanceVisibleReady', observation);
    observer.observe(element, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    check();
  }, expected);
}

export function observeRequests(page: Page) {
  const requests: { request: Request; start: number; record: RequestRecord }[] = [];
  const pending = new Set<Promise<void>>();
  const origin = performance.now();
  function onRequest(request: Request) {
    requests.push({ request, start: performance.now(), record: requestRecord(request, origin) });
  }
  function onFinished(request: Request) {
    const found = requests.find((entry) => entry.request === request);
    if (!found) return;
    found.record.durationMs = performance.now() - found.start;
    const read = completeRequest(request, found.record);
    pending.add(read);
    void read.finally(() => pending.delete(read));
  }
  function onFailed(request: Request) {
    const found = requests.find((entry) => entry.request === request);
    if (!found) return;
    found.record.durationMs = performance.now() - found.start;
    found.record.failed = request.failure()?.errorText ?? 'unknown';
  }
  page.on('request', onRequest);
  page.on('requestfinished', onFinished);
  page.on('requestfailed', onFailed);
  return {
    mark: () => requests.length,
    now: () => performance.now() - origin,
    async snapshot(from: number) {
      await Promise.all(pending);
      return requests.slice(from).map(({ record }) => ({ ...record }));
    },
    stop() {
      page.off('request', onRequest);
      page.off('requestfinished', onFinished);
      page.off('requestfailed', onFailed);
    },
  };
}

function requestRecord(request: Request, origin: number): RequestRecord {
  const url = new URL(request.url());
  const headers = request.headers();
  return {
    path: `${url.pathname}${url.search}`,
    method: request.method(),
    type: request.resourceType(),
    action: Boolean(headers['next-action']),
    rsc: headers.rsc === '1',
    atMs: performance.now() - origin,
    durationMs: null,
    responseBodyBytes: null,
    responseHeadersBytes: null,
    status: null,
    failed: null,
  };
}

async function completeRequest(request: Request, record: RequestRecord) {
  const response = await request.response();
  record.status = response?.status() ?? null;
  try {
    const size = await request.sizes();
    record.responseBodyBytes = size.responseBodySize;
    record.responseHeadersBytes = size.responseHeadersSize;
  } catch {
    record.responseBodyBytes = null;
  }
}

interface StageOptions {
  name: string;
  action: () => Promise<Response | null | void>;
  ready: () => Promise<unknown>;
  kind: 'document' | 'interaction';
}

export async function captureStage(
  page: Page,
  observer: ReturnType<typeof observeRequests>,
  { name, action, ready, kind }: StageOptions,
) {
  const from = observer.mark();
  const stageStartedAtMs = observer.now();
  const started = performance.now();
  const resourceStart = await page.evaluate(() => performance.now());
  const response = await action();
  await ready();
  const driverReadyMs = performance.now() - started;
  await page.waitForTimeout(700);
  const timing = await page.evaluate(readPageTiming, { kind, resourceStart, name });
  const initialScripts =
    kind === 'document' && response
      ? initialDocumentScripts(await response.text(), page.url(), timing.resources)
      : null;
  const requests = await observer.snapshot(from);
  const scripts = timing.resources.filter((resource) => resource.path.endsWith('.js'));
  const applicationRequests = requests.filter(
    (request) => request.action || request.path.startsWith('/api/'),
  );
  return {
    name,
    stageStartedAtMs,
    readyMs: timing.browserVisibleReadyMs ?? driverReadyMs,
    driverReadyMs,
    initialDocumentScripts: initialScripts,
    observationWindowMs: performance.now() - started,
    scriptTransferBytes: scripts.reduce((total, entry) => total + entry.transferBytes, 0),
    scriptEncodedBodyBytes: scripts.reduce((total, entry) => total + entry.encodedBodyBytes, 0),
    scriptDecodedBodyBytes: scripts.reduce((total, entry) => total + entry.decodedBodyBytes, 0),
    browserApplicationCount: applicationRequests.length,
    browserServerActionCount: requests.filter((request) => request.action).length,
    browserApiCount: requests.filter((request) => request.path.startsWith('/api/')).length,
    requestCount: requests.length,
    ...timing,
    requests,
  };
}

function initialDocumentScripts(
  html: string,
  address: string,
  resources: {
    path: string;
    sameOrigin: boolean;
    encodedBodyBytes: number;
    transferBytes: number;
  }[],
) {
  const { origin } = new URL(address);
  const paths = [
    ...new Set(
      [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/g)].flatMap((match) => {
        const url = new URL(match[1].replaceAll('&amp;', '&'), address);
        return url.origin === origin ? [url.pathname] : [];
      }),
    ),
  ];
  const observed = resources.filter(
    (resource) => resource.sameOrigin && paths.includes(resource.path),
  );
  return {
    declaredCount: paths.length,
    observedCount: observed.length,
    declaredPaths: paths,
    encodedBodyBytes: observed.reduce((total, resource) => total + resource.encodedBodyBytes, 0),
    transferBytes: observed.reduce((total, resource) => total + resource.transferBytes, 0),
    comparableToHistorical280KiBBudget: false,
  };
}

function readPageTiming({
  kind,
  resourceStart,
  name,
}: {
  kind: string;
  resourceStart: number;
  name: string;
}) {
  const visibleReady: unknown = Reflect.get(window, '__queryPerformanceVisibleReady');
  const browserVisibleReadyMs =
    visibleReady &&
    typeof visibleReady === 'object' &&
    Reflect.get(visibleReady, 'name') === name &&
    typeof Reflect.get(visibleReady, 'at') === 'number'
      ? Number(Reflect.get(visibleReady, 'at')) - resourceStart
      : null;
  const navigation = performance
    .getEntriesByType('navigation')
    .find((entry) => entry instanceof PerformanceNavigationTiming);
  const resources = performance
    .getEntriesByType('resource')
    .filter((entry) => entry instanceof PerformanceResourceTiming)
    .filter((entry) => kind === 'document' || entry.startTime >= resourceStart)
    .map((entry) => ({
      path: new URL(entry.name).pathname,
      sameOrigin: new URL(entry.name).origin === location.origin,
      initiatorType: entry.initiatorType,
      durationMs: entry.duration,
      transferBytes: entry.transferSize,
      encodedBodyBytes: entry.encodedBodySize,
      decodedBodyBytes: entry.decodedBodySize,
    }));
  return {
    browserVisibleReadyMs,
    documentTtfbMs:
      kind === 'document' && navigation ? navigation.responseStart - navigation.requestStart : null,
    documentLcpMs: kind === 'document' ? Reflect.get(window, '__queryPerformanceLcp') : null,
    resources,
    media: [...document.querySelectorAll('video')].map((video) => ({
      path: video.currentSrc ? new URL(video.currentSrc).pathname : null,
      readyState: video.readyState,
      width: video.videoWidth,
      height: video.videoHeight,
    })),
  };
}

export async function savePerformanceSample(info: TestInfo, scenario: string, data: unknown) {
  const label = process.env.ONEASTER_PERF_LABEL ?? 'baseline';
  if (!/^[a-zA-Z0-9_-]+$/.test(label)) throw new Error('Invalid performance report label');
  const directory = resolve('output/query-performance', label);
  await mkdir(directory, { recursive: true });
  const file = resolve(directory, `${scenario}.json`);
  const report = {
    schemaVersion: 1,
    at: new Date().toISOString(),
    label,
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    browser: info.project.use.browserName ?? 'chromium',
    viewport: info.project.use.viewport,
    mode: process.env.ONEASTER_E2E_MODE ?? 'production',
    network: 'unthrottled loopback fixture',
    settlementWaitMs: 700,
    coreWalletAndNowpaymentsCounts: null,
    data,
  };
  const body = JSON.stringify(report, null, 2);
  await writeFile(file, `${body}\n`);
  await info.attach(`${scenario}.json`, { body, contentType: 'application/json' });
}
