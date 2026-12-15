import { request as httpsRequest } from 'node:https';
import { createAuthTestState } from '../../auth-e2e/create-auth-test-state';
import { readAuthTestTls } from '../../auth-e2e/read-auth-test-tls';
import { startAuthTestProxy } from '../../auth-e2e/start-auth-test-proxy';
import { startAuthTestUpstream } from '../../auth-e2e/start-auth-test-upstream';
import { closeAuthTestServer } from '../../auth-e2e/listen-auth-test-server';
import { disposeStripeFixtures, type inspectStripeFixture } from '../stripe-fixture-state';
import { createConsoleRequest } from '../../../src/modules/console/service/create-console-request.server';
import {
  createBillingService,
  createStripeService,
  createTopupPreviewService,
} from '../../../src/modules/console/billing/server';
import type { AuthTestAccount } from '../../auth-e2e/auth-test-types';
import { isRecord } from '../../../src/lib/validation';

const { options: tls } = readAuthTestTls();

export const stripeFixtureHttpRequest: typeof fetch = async (input, init) => {
  const web = new Request(input, init);
  const body = web.body ? Buffer.from(await web.arrayBuffer()) : undefined;
  return new Promise((resolve, reject) => {
    const connection = httpsRequest(
      web.url,
      {
        method: web.method,
        headers: Object.fromEntries(new Headers(init?.headers ?? web.headers)),
        ca: tls.cert,
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: unknown) => {
          if (Buffer.isBuffer(chunk)) chunks.push(chunk);
        });
        incoming.once('error', reject);
        incoming.once('end', () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(incoming.headers))
            if (value !== undefined)
              headers.set(key, Array.isArray(value) ? value.join(', ') : value);
          resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode, headers }));
        });
      },
    );
    const abort = () =>
      connection.destroy(new DOMException('Stripe fixture aborted', 'AbortError'));
    init?.signal?.addEventListener('abort', abort, { once: true });
    connection.once('close', () => init?.signal?.removeEventListener('abort', abort));
    connection.once('error', reject);
    if (init?.signal?.aborted) abort();
    else connection.end(body);
  });
};

export async function startStripeHttpFixture() {
  const state = createAuthTestState();
  const proxy = await startAuthTestProxy({ port: 0, nextPort: 0, state, tls });
  try {
    const upstream = await startAuthTestUpstream(state, tls, proxy.origin);
    let closing: Promise<void> | undefined;
    let proxyClosing: Promise<void> | undefined;
    const closeProxy = () => (proxyClosing ??= proxy.close());
    return {
      state,
      origin: `${upstream.origin}/gateway-test`,
      appOrigin: proxy.origin,
      closeProxy,
      close: () =>
        (closing ??= (async () => {
          try {
            await closeProxy();
          } finally {
            disposeStripeFixtures(state.accounts.values());
            await closeAuthTestServer(upstream.server);
          }
        })()),
    };
  } catch (error) {
    await proxy.close();
    throw error;
  }
}

export type StripeHttpFixture = Awaited<ReturnType<typeof startStripeHttpFixture>>;
export type StripeSnapshot = ReturnType<typeof inspectStripeFixture>;

export function stripeServices(fixture: StripeHttpFixture, account: AuthTestAccount) {
  const request = createConsoleRequest(
    {
      upstreamUrl: fixture.origin,
      origin: fixture.appOrigin,
      accessToken: account.token,
      timeoutMs: 3000,
    },
    stripeFixtureHttpRequest,
  );
  return {
    stripe: {
      ...createStripeService(request),
      async preview(amountUsdCents: string) {
        const result = await createTopupPreviewService(request).preview({
          amountUsdCents,
          payCurrency: 'usdttrc20',
          providers: ['stripe'],
        });
        return result.ok
          ? (result.data.methods.stripe ?? {
              ok: false as const,
              error: { kind: 'invalid-response' as const },
            })
          : result;
      },
    },
    billing: createBillingService(request),
    request,
  };
}

export function stripeControl(
  fixture: StripeHttpFixture,
  account: AuthTestAccount,
  body: Record<string, unknown> = { action: 'inspect' },
) {
  return stripeFixtureHttpRequest(`${fixture.appOrigin}/__stripe-control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: account.username, password: account.password, ...body }),
  });
}

export async function stripeSnapshot(fixture: StripeHttpFixture, account: AuthTestAccount) {
  const response = await stripeControl(fixture, account);
  if (response.status !== 200) throw new Error('Stripe control rejected inspection');
  const snapshot: unknown = await response.json();
  if (!isStripeSnapshot(snapshot)) throw new Error('Stripe control returned invalid inspection');
  return snapshot;
}

function isStripeSnapshot(value: unknown): value is StripeSnapshot {
  return (
    isRecord(value) &&
    typeof value.username === 'string' &&
    typeof value.ownerId === 'string' &&
    typeof value.creditedMicro === 'string' &&
    isRecord(value.settings) &&
    isRecord(value.metrics) &&
    isRecord(value.held) &&
    Array.isArray(value.payBodies) &&
    Array.isArray(value.orders)
  );
}
