import childProcess from 'node:child_process';
import type { ForkOptions } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const originalFetch = globalThis.fetch;
const consumed = new Set<string>();
const appOrigin = process.env.ONEASTER_APP_ORIGIN;
if (!appOrigin) throw new Error('Missing browser fixture origin');
const { hostname } = new URL(appOrigin);

const originalFork = childProcess.fork;
childProcess.fork = forkWithFixture;

function forkWithFixture(
  modulePath: string | URL,
  argumentsOrOptions?: readonly string[] | ForkOptions,
  forkOptions?: ForkOptions,
) {
  const childArguments = isChildArguments(argumentsOrOptions) ? argumentsOrOptions : [];
  const options = isChildArguments(argumentsOrOptions) ? forkOptions : argumentsOrOptions;
  const execArgv = options?.execArgv ?? process.execArgv;
  return originalFork(modulePath, childArguments, {
    ...options,
    execArgv: /\/next\/dist\/server\/lib\/start-server(?:\.js)?$/.test(String(modulePath))
      ? [...execArgv, '--preload', fileURLToPath(import.meta.url)]
      : execArgv,
  });
}

function isChildArguments(
  value: readonly string[] | ForkOptions | undefined,
): value is readonly string[] {
  return Array.isArray(value);
}

globalThis.fetch = Object.assign(async function fetchWithVerificationFixture(
  input: Parameters<typeof fetch>[0],
  options?: RequestInit,
) {
  const url = input instanceof Request ? input.url : String(input);
  if (url !== 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
    return originalFetch(input, options);
  const body = new URLSearchParams(typeof options?.body === 'string' ? options.body : '');
  const token = body.get('response') ?? '';
  const action = /^e2e-(login|register)-[a-f0-9-]+$/.exec(token)?.[1];
  const success =
    Boolean(action) &&
    !consumed.has(token) &&
    body.get('secret') === 'isolated-browser-secret-key' &&
    body.get('remoteip') === '127.0.0.1';
  consumed.add(token);
  return Response.json({
    success,
    action,
    hostname,
  });
}, originalFetch);
