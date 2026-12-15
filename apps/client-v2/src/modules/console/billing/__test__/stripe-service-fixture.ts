import { vi } from 'vitest';
import { createConsoleRequest } from '../../service/server';
import { createStripeService } from '../server';

export const info = { enable_stripe_topup: true, stripe_min_topup: 1 };
export function setup(response: () => Response, capabilities: unknown = info) {
  const fetcher = vi.fn<typeof fetch>((input) =>
    Promise.resolve(
      input instanceof URL && input.pathname.endsWith('/api/user/topup/info')
        ? Response.json({ success: true, data: capabilities })
        : response(),
    ),
  );
  const api = createStripeService(
    createConsoleRequest(
      {
        accessToken: 'private-test-session',
        upstreamUrl: 'https://api.example/safe-prefix',
        timeoutMs: 100,
        origin: 'https://oneaster.ai',
      },
      fetcher,
    ),
  );
  return { api, fetcher };
}
