import { readRealAccount, registerRealServiceSecret } from '../../scripts/real-service-e2e/config';
import { realJsonBody, realRecord, realRequest, realString } from './content-http';

export async function readRealPaymentCapabilities(origin: string) {
  const login = await realJsonBody(
    await realRequest(origin, '/core/v1/auth/login', {
      method: 'POST',
      body: readRealAccount(),
    }),
  );
  if (login.success !== true) throw new Error('The read-only Core session could not be opened');
  const session = realRecord(login.data);
  const token = realString(session.access_token, 'Core session');
  if (!/^oas_[A-Za-z0-9_-]{43}$/.test(token))
    throw new Error('The read-only Core session returned an invalid token');
  registerRealServiceSecret(token);
  const headers = { Authorization: `Bearer ${token}` };
  const result = await readCapabilities(origin, headers, session.expires_at).then(
    (data) => ({ ok: true as const, data }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const cleanup = await closeSession(origin, headers).then(
    () => null,
    (error: unknown) => error,
  );
  if (!result.ok) {
    if (cleanup)
      throw new AggregateError(
        [result.error, cleanup],
        'The read-only Core session did not close',
        { cause: result.error },
      );
    throw result.error;
  }
  if (cleanup) throw cleanup;
  return result.data;
}

async function readCapabilities(
  origin: string,
  headers: Record<string, string>,
  expiresAt: unknown,
) {
  if (
    typeof expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= Date.now()
  )
    throw new Error('The read-only Core session has expired');
  const result = await realJsonBody(
    await realRequest(origin, '/core/v1/billing/nowpayments', { headers }),
  );
  if (result.success !== true) throw new Error('The provider capability request failed');
  return parseCapabilities(realRecord(result.data));
}
function parseCapabilities(value: Record<string, unknown>) {
  if (
    typeof value.enabled !== 'boolean' ||
    value.currency !== 'usd' ||
    value.micro_per_usd_cent !== '10000' ||
    typeof value.min_amount_usd_cents !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(value.min_amount_usd_cents) ||
    typeof value.max_amount_usd_cents !== 'string' ||
    !/^[1-9]\d{0,15}$/.test(value.max_amount_usd_cents) ||
    BigInt(value.min_amount_usd_cents) > BigInt(value.max_amount_usd_cents)
  )
    throw new Error('The provider capability response is invalid');
  return {
    enabled: value.enabled,
    minAmountUsdCents: value.min_amount_usd_cents,
    maxAmountUsdCents: value.max_amount_usd_cents,
  };
}
async function closeSession(origin: string, headers: Record<string, string>) {
  const logout = await realJsonBody(
    await realRequest(origin, '/core/v1/auth/logout', { method: 'POST', headers }),
  );
  if (logout.success !== true || logout.data !== null)
    throw new Error('The read-only Core session was not revoked');
}

export function readRealPaymentLabels(publication: unknown) {
  const messages = realRecord(publication);
  return {
    amount: realString(messages.amount, 'custom amount'),
    method: realString(messages.method, 'payment methods'),
    selectNetwork: realString(messages.selectNetwork, 'network selection dialog'),
    presets: realString(messages.presets, 'payment amount group'),
    orders: realString(messages.orders, 'payment orders heading'),
    empty: realString(messages.empty, 'payment orders empty state'),
  };
}
