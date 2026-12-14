import { createDeadline } from '../../../lib/async';
import 'server-only';
import type { AuthResult } from '../auth-contract';
import type { AuthConfig } from './auth-server-types';
import { isRecord } from '../../../lib/validation';

interface TurnstileInput {
  token: unknown;
  action: 'login' | 'register';
  clientIp: string;
  locale?: string;
}

export async function verifyTurnstile(
  config: AuthConfig,
  { token, action, clientIp, locale }: TurnstileInput,
  fetcher: typeof fetch,
): Promise<AuthResult<null>> {
  if (!config.turnstile) return { ok: true, data: null };
  if (typeof token !== 'string' || !/^[\x21-\x7e]{1,2048}$/.test(token))
    return { ok: false, error: { kind: 'validation', field: 'turnstile' } };
  const lifetime = createDeadline(config.timeoutMs);
  try {
    const response = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(locale ? { 'Accept-Language': locale } : {}),
      },
      body: new URLSearchParams({
        secret: config.turnstile.secretKey,
        response: token,
        remoteip: clientIp,
      }).toString(),
      cache: 'no-store',
      redirect: 'error',
      signal: lifetime.signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { ok: false, error: { kind: 'network' } };
    }
    const result: unknown = await response.json();
    if (!isRecord(result) || typeof result.success !== 'boolean')
      return { ok: false, error: { kind: 'invalid-response' } };
    if (
      !result.success ||
      result.action !== action ||
      result.hostname !== new URL(config.appOrigin).hostname
    )
      return { ok: false, error: { kind: 'validation', field: 'turnstile' } };
    return { ok: true, data: null };
  } catch {
    return { ok: false, error: { kind: lifetime.signal.aborted ? 'timeout' : 'network' } };
  } finally {
    lifetime.dispose();
  }
}
