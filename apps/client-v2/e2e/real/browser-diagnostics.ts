import type {
  BrowserContext,
  ConsoleMessage,
  Page,
  Request,
  Response,
  Route,
} from '@playwright/test';
import { redactRealServiceText } from '../../scripts/real-service-e2e/config';

function safePath(value: string) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) return url.protocol;
  return `${url.origin}${url.pathname}`;
}

function generationRoute(url: URL) {
  return ['/api/playground'].includes(url.pathname);
}

export async function preventRealGeneration(context: BrowserContext, diagnostics: string[]) {
  const rejectCreation = async (route: Route) => {
    if (route.request().method() === 'POST') {
      diagnostics.push('A real generation attempt was blocked before reaching the application');
      await route.abort('blockedbyclient');
    } else await route.continue();
  };
  await context.route(generationRoute, rejectCreation);
  return () => context.unroute(generationRoute, rejectCreation);
}

function hostedCheckout(url: URL) {
  return (
    url.hostname === 'checkout.stripe.com' ||
    (url.hostname === 'nowpayments.io' && url.pathname === '/payment/')
  );
}
function paymentRoute(url: URL) {
  return (
    hostedCheckout(url) ||
    /\/console\/billing\/?$/.test(url.pathname) ||
    url.pathname === '/api/user/stripe/pay' ||
    /^\/oneaster\/v1\/billing\/nowpayments\/orders(?:\/|$)/.test(url.pathname) ||
    /^\/core\/v1\/billing\/(?:nowpayments|stripe-test)\/orders(?:\/|$)/.test(url.pathname)
  );
}

interface PaymentGuardRoute {
  request(): Pick<Request, 'method' | 'url'>;
  abort: Route['abort'];
  continue: Route['continue'];
}
interface PaymentGuardContext {
  addInitScript(script: () => void): Promise<unknown>;
  route(
    match: (url: URL) => boolean,
    handler: (route: PaymentGuardRoute) => Promise<void>,
  ): Promise<unknown>;
  unroute(
    match: (url: URL) => boolean,
    handler: (route: PaymentGuardRoute) => Promise<void>,
  ): Promise<unknown>;
}
export async function preventRealPayments(context: PaymentGuardContext, diagnostics: string[]) {
  await context.addInitScript(() => {
    window.addEventListener(
      'submit',
      (event) => {
        if (/\/console\/billing\/?$/.test(window.location.pathname)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          console.error(
            'A real payment form submission was blocked before reaching the application',
          );
        }
      },
      true,
    );
  });
  const rejectPayment = async (route: PaymentGuardRoute) => {
    const request = route.request();
    if (hostedCheckout(new URL(request.url())) || !['GET', 'HEAD'].includes(request.method())) {
      diagnostics.push(
        'A real payment or checkout attempt was blocked before reaching its destination',
      );
      await route.abort('blockedbyclient');
    } else await route.continue();
  };
  await context.route(paymentRoute, rejectPayment);
  return () => context.unroute(paymentRoute, rejectPayment);
}

export function observeRealBrowser(context: BrowserContext, page: Page, diagnostics: string[]) {
  const pages: Page[] = [];
  const onError = (error: Error) =>
    diagnostics.push(redactRealServiceText(`JavaScript: ${error.message}`));
  const onConsole = (message: ConsoleMessage) => {
    if (message.type() === 'error')
      diagnostics.push(redactRealServiceText(`Console: ${message.text()}`));
  };
  const observe = (observed: Page) => {
    pages.push(observed);
    observed.on('pageerror', onError);
    observed.on('console', onConsole);
  };
  const onFailed = (request: Request) => {
    if (
      ['script', 'stylesheet', 'image', 'font', 'media'].includes(request.resourceType()) &&
      request.failure()?.errorText !== 'net::ERR_ABORTED'
    )
      diagnostics.push(`Failed resource: ${safePath(request.url())}`);
  };
  const onResponse = (response: Response) => {
    if (
      response.status() >= 400 &&
      ['document', 'script', 'stylesheet', 'image', 'font', 'media'].includes(
        response.request().resourceType(),
      )
    )
      diagnostics.push(`HTTP ${response.status()}: ${safePath(response.url())}`);
  };
  observe(page);
  context.on('page', observe);
  context.on('requestfailed', onFailed);
  context.on('response', onResponse);
  return () => {
    context.off('page', observe);
    context.off('requestfailed', onFailed);
    context.off('response', onResponse);
    for (const observed of pages) {
      observed.off('pageerror', onError);
      observed.off('console', onConsole);
    }
  };
}
