import type { APIRequestContext } from '@playwright/test';

export const authSessionCookieName =
  process.env.ONEASTER_E2E_MODE === 'development' ? 'oneaster-session' : '__Host-oneaster-session';

export interface AuthTestCredentials {
  username: string;
  password: string;
}

export interface AuthTestSettings {
  role?: 1 | 10;
  teamWorkspaces?: 'empty' | 'member' | 'multiple';
  reset?: boolean;
  self?: 'success' | 'unauthenticated' | 'unavailable';
  logout?: 'success' | 'unauthenticated' | 'unavailable';
  malformedLogin?: boolean;
  loginExpiresInMs?: number;
  publicQuotesDelayed?: boolean;
  publicAuthStatusUnavailable?: boolean;
  readRegistrationEmail?: string;
}

export interface AuthTestMetrics {
  id: string;
  gatewayBaseURL: string;
  username: string;
  revoked: boolean;
  loginCount: number;
  refreshCount: number;
  selfCount: number;
  logoutCount: number;
  statusReadCount: number;
  registrationEmail?: string;
  registrationCode?: string;
}

function isMetrics(value: unknown): value is AuthTestMetrics {
  if (value === null || typeof value !== 'object') return false;
  const fields = Object.fromEntries(Object.entries(value));
  return (
    typeof fields.username === 'string' &&
    typeof fields.id === 'string' &&
    typeof fields.gatewayBaseURL === 'string' &&
    typeof fields.revoked === 'boolean' &&
    (fields.registrationEmail === undefined || typeof fields.registrationEmail === 'string') &&
    (fields.registrationCode === undefined || typeof fields.registrationCode === 'string') &&
    ['loginCount', 'refreshCount', 'selfCount', 'logoutCount', 'statusReadCount'].every((key) =>
      Number.isSafeInteger(fields[key]),
    )
  );
}

export async function controlAuthTest(
  request: APIRequestContext,
  credentials: AuthTestCredentials,
  settings: AuthTestSettings = {},
) {
  const result = await request.post('/__auth-control', { data: { ...credentials, ...settings } });
  if (!result.ok()) throw new Error(`Local authentication control failed: ${result.status()}`);
  const metrics: unknown = await result.json();
  if (!isMetrics(metrics)) throw new Error('Malformed local authentication metrics');
  return metrics;
}
