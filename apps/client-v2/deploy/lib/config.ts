import { isIP } from 'node:net';

export interface ProductionConfig {
  origin: string;
  hostname: string;
  port: number;
}

const allowed = new Set([
  'NODE_ENV',
  'HOSTNAME',
  'PORT',
  'NEXT_TELEMETRY_DISABLED',
  'ONEASTER_APP_ORIGIN',
  'ONEASTER_SITE_ORIGIN',
  'ONEASTER_GTM_ID',
  'ONEASTER_API_ORIGIN',
  'ONEASTER_PUBLIC_API_ORIGIN',
  'ONEASTER_SESSION_KEYS',
  'ONEASTER_AUTH_TIMEOUT_MS',
  'ONEASTER_CLIENT_IP_HEADER',
  'ONEASTER_CONTENT_ORIGIN',
  'ONEASTER_RUNTIME',
]);

function variables(text: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([A-Z_]+)=([^\s'"`$\\#]*)$/.exec(trimmed);
    if (!match || !allowed.has(match[1]) || result.has(match[1]))
      throw new Error('Production environment must contain unique supported KEY=value entries');
    result.set(match[1], match[2]);
  }
  return result;
}

function origin(value: string | undefined, key: string, gatewayBase = false): URL {
  let url: URL;
  try {
    url = new URL(value ?? '');
  } catch {
    throw new Error(`${key} must be an HTTP(S) origin`);
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    (gatewayBase
      ? !value ||
        value.length > 2048 ||
        !/^https?:\/\/[^/?#\\\s%]+(?:\/[A-Za-z0-9_-]+)*\/?$/.test(value) ||
        (url.protocol === 'http:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
      : url.pathname !== '/') ||
    url.search ||
    url.hash
  )
    throw new Error(`${key} must be a safe HTTP(S) URL without credentials`);
  return url;
}

function appOrigin(env: Map<string, string>): URL {
  const app = origin(env.get('ONEASTER_APP_ORIGIN'), 'ONEASTER_APP_ORIGIN');
  if (
    app.protocol !== 'https:' ||
    app.port ||
    isIP(app.hostname) !== 0 ||
    !/^[a-z0-9.-]+$/.test(app.hostname) ||
    !app.hostname.includes('.') ||
    app.hostname === 'example.com' ||
    app.hostname.endsWith('.example.com')
  )
    throw new Error('ONEASTER_APP_ORIGIN must use a real HTTPS DNS hostname on port 443');
  return app;
}

function sameSiteOrigin(env: Map<string, string>, app: URL) {
  const site = env.get('ONEASTER_SITE_ORIGIN');
  if (site !== undefined && origin(site, 'ONEASTER_SITE_ORIGIN').origin !== app.origin)
    throw new Error('ONEASTER_SITE_ORIGIN must match ONEASTER_APP_ORIGIN');
}

function contentOrigin(env: Map<string, string>): URL {
  const content = origin(env.get('ONEASTER_CONTENT_ORIGIN'), 'ONEASTER_CONTENT_ORIGIN');
  if (
    content.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]', 'localhost'].includes(content.hostname)
  )
    throw new Error('ONEASTER_CONTENT_ORIGIN must be a loopback HTTP origin for the CMS service');
  return content;
}

function requiredBasics(env: Map<string, string>) {
  if (env.get('NODE_ENV') !== 'production' || env.get('HOSTNAME') !== '127.0.0.1')
    throw new Error('NODE_ENV must be production and HOSTNAME must be 127.0.0.1');
  if (env.get('NEXT_TELEMETRY_DISABLED') !== '1')
    throw new Error('NEXT_TELEMETRY_DISABLED must be 1');
}

function requiredSecrets(env: Map<string, string>) {
  const sessionKeys = env.get('ONEASTER_SESSION_KEYS') ?? '';
  if (
    !/^[\w-]{1,32}:[A-Za-z0-9_-]{43}(?:,[\w-]{1,32}:[A-Za-z0-9_-]{43})*$/.test(sessionKeys) ||
    sessionKeys.includes('REPLACE_')
  )
    throw new Error('ONEASTER_SESSION_KEYS must contain id:base64url(32-byte) entries');
}

function optionalSettings(env: Map<string, string>) {
  const runtime = env.get('ONEASTER_RUNTIME');
  if (runtime !== undefined && runtime !== 'bun' && runtime !== 'node')
    throw new Error('ONEASTER_RUNTIME must be bun or node');
  const publicApi = env.get('ONEASTER_PUBLIC_API_ORIGIN');
  if (
    publicApi !== undefined &&
    (origin(publicApi, 'ONEASTER_PUBLIC_API_ORIGIN', true).protocol !== 'https:' ||
      /\/v1\/?$/.test(publicApi))
  )
    throw new Error('ONEASTER_PUBLIC_API_ORIGIN must be a safe HTTPS gateway base URL');
  const timeout = env.get('ONEASTER_AUTH_TIMEOUT_MS');
  if (timeout !== undefined && !/^\d+$/.test(timeout))
    throw new Error('ONEASTER_AUTH_TIMEOUT_MS must be a positive integer of milliseconds');
  const header = env.get('ONEASTER_CLIENT_IP_HEADER') ?? '';
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/i.test(header))
    throw new Error('ONEASTER_CLIENT_IP_HEADER must be a valid HTTP header name');
}

export function parseProductionConfig(text: string): ProductionConfig {
  const env = variables(text);
  requiredBasics(env);
  const app = appOrigin(env);
  sameSiteOrigin(env, app);
  origin(env.get('ONEASTER_API_ORIGIN'), 'ONEASTER_API_ORIGIN', true);
  contentOrigin(env);
  requiredSecrets(env);
  optionalSettings(env);
  if ((env.get('PORT') ?? '') !== '9090')
    throw new Error('Client Docker deployment requires PORT=9090');
  return { origin: app.origin, hostname: app.hostname, port: 9090 };
}
