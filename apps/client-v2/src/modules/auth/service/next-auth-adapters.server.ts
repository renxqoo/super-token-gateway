import 'server-only';
import { Buffer } from 'node:buffer';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import type {
  AuthResult,
  AuthSiteStatusSnapshot,
  AuthSnapshot,
  OAuthProviderId,
} from '../auth-contract';
import type { AuthCookieJar, AuthService, AuthenticatedAccess } from './auth-server-types';
import { createAuthService } from './create-auth-service.server';
import { readAuthConfig } from './read-auth-config.server';
import { gitHubLoginPage } from '../github-login-contract';

interface AuthActionContext {
  jar: AuthCookieJar;
  service: AuthService;
}

const readNextAuthConfiguration = cache(() => {
  const configuration = readAuthConfig();
  if (!configuration.ok)
    console.error('Invalid OneAster authentication configuration', {
      fields: configuration.invalidFields,
    });
  return configuration;
});

export const readNextAuthSnapshot = cache(async (): Promise<AuthSnapshot> => {
  const [cookiesJar, requestHeaders] = await Promise.all([cookies(), headers()]);
  const jar = createNextAuthCookieJar(cookiesJar, requestHeaders.get('cookie'));
  try {
    return await createAuthService(readNextAuthConfiguration(), { requestHeaders }).getSnapshot(
      jar,
    );
  } catch {
    return { status: 'unavailable', error: { kind: 'network' } };
  }
});

export const readNextAuthStatus = cache(async (): Promise<AuthSiteStatusSnapshot> => {
  const requestHeaders = await headers();
  try {
    const result = await createAuthService(readNextAuthConfiguration(), {
      requestHeaders,
    }).getStatus();
    return { result, dataUpdatedAt: Date.now() };
  } catch {
    return { result: { ok: false, error: { kind: 'network' } }, dataUpdatedAt: Date.now() };
  }
});

export async function readNextAccountProfile(githubEnabled = false) {
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  try {
    return await createAuthService(readNextAuthConfiguration(), {
      requestHeaders,
    }).getAccountProfile(createNextAuthCookieJar(jar, requestHeaders.get('cookie')), githubEnabled);
  } catch {
    return { ok: false as const, error: { kind: 'network' as const } };
  }
}

export async function runNextAuthAction<T>(
  operation: (context: AuthActionContext) => Promise<AuthResult<T>>,
): Promise<AuthResult<T>> {
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  const configuration = readNextAuthConfiguration();
  if (!configuration.ok) return { ok: false, error: configuration.error };
  if (requestHeaders.get('origin') !== configuration.data.appOrigin)
    return { ok: false, error: { kind: 'forbidden' } };
  try {
    return await operation({
      jar: createNextAuthCookieJar(jar, requestHeaders.get('cookie')),
      service: createAuthService(configuration, { requestHeaders }),
    });
  } catch {
    return { ok: false, error: { kind: 'network' } };
  }
}

export function createNextAuthCookieJar(jar: AuthCookieJar, raw: string | null): AuthCookieJar {
  return {
    getAll: (name) => {
      const matches = (raw ?? '').split(';').filter((part) => {
        const pair = part.trim();
        return pair === name || pair.startsWith(`${name}=`);
      });
      return matches.length > 1 ? matches.map(() => ({ name, value: '' })) : jar.getAll(name);
    },
    set: (name, value, options) => jar.set(name, value, options),
  };
}

export async function runNextAuthenticatedRequest<T>(
  operation: (access: AuthenticatedAccess) => Promise<AuthResult<T>>,
  mutation = false,
): Promise<AuthResult<T>> {
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  const configuration = readNextAuthConfiguration();
  if (!configuration.ok) return { ok: false, error: configuration.error };
  if (mutation && requestHeaders.get('origin') !== configuration.data.appOrigin)
    return { ok: false, error: { kind: 'forbidden' } };
  try {
    const access = await createAuthService(configuration, { requestHeaders }).authenticate(
      createNextAuthCookieJar(jar, requestHeaders.get('cookie')),
    );
    return access.ok ? await operation(access.data) : access;
  } catch {
    return { ok: false, error: { kind: 'network' } };
  }
}

export async function readNextActiveSessions() {
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  try {
    return await createAuthService(readNextAuthConfiguration(), {
      requestHeaders,
    }).listSessions(createNextAuthCookieJar(jar, requestHeaders.get('cookie')));
  } catch {
    return { ok: false as const, error: { kind: 'network' as const } };
  }
}

export async function stageNextOAuthCallback(request: Request, provider: OAuthProviderId) {
  const configuration = readNextAuthConfiguration();
  if (!configuration.ok) return gitHubLoginPage(null, null, 'failed');
  try {
    const jar = createNextAuthCookieJar(await cookies(), request.headers.get('cookie'));
    return await createAuthService(configuration, {
      requestHeaders: request.headers,
    }).github.stage(jar, readGitHubCallbackQuery(request), provider);
  } catch {
    return gitHubLoginPage(null, null, 'failed');
  }
}

export async function stageNextGitHubCallback(request: Request) {
  return stageNextOAuthCallback(request, 'github');
}

function readGitHubCallbackQuery(request: Request) {
  const query = request.headers.get('x-oneaster-dev-github-callback');
  if (process.env.NODE_ENV === 'development' && query && /^[\w-]{1,7334}$/.test(query)) {
    return new URLSearchParams(Buffer.from(query, 'base64url').toString('utf8'));
  }
  return new URL(request.url).searchParams;
}

export async function readNextGitHubLoginChallenge() {
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  return createAuthService(readNextAuthConfiguration(), { requestHeaders }).github.readChallenge(
    createNextAuthCookieJar(jar, requestHeaders.get('cookie')),
  );
}

export async function hasNextGitHubPasswordProof() {
  const [jar, requestHeaders] = await Promise.all([cookies(), headers()]);
  return createAuthService(readNextAuthConfiguration(), { requestHeaders }).github.hasPasswordProof(
    createNextAuthCookieJar(jar, requestHeaders.get('cookie')),
  );
}
