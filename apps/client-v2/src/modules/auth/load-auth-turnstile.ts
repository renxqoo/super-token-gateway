import { createDeadline } from '../../lib/async';

export interface AuthTurnstileOptions {
  sitekey: string;
  action: 'login' | 'register';
  language: string;
  size: 'flexible' | 'compact';
  theme: 'auto';
  'response-field': false;
  'refresh-expired': 'manual';
  'refresh-timeout': 'manual';
  retry: 'never';
  callback: (token: string) => void;
  'expired-callback': () => void;
  'timeout-callback': () => void;
  'error-callback': () => void;
  'unsupported-callback': () => void;
}

export interface AuthTurnstileApi {
  render: (container: HTMLElement, options: AuthTurnstileOptions) => string;
  remove: (widget: string) => void;
}

declare global {
  interface Window {
    turnstile?: AuthTurnstileApi;
  }
}

interface PendingLoad {
  subscribers: Set<(api: AuthTurnstileApi | null) => void>;
  cancel: () => void;
}

const pendingLoads = new WeakMap<HTMLScriptElement, PendingLoad>();

export function loadAuthTurnstile(signal: AbortSignal): Promise<AuthTurnstileApi> {
  if (signal.aborted) return Promise.reject(new Error('aborted'));
  if (window.turnstile) return Promise.resolve(window.turnstile);
  const existing = document.querySelector<HTMLScriptElement>('script[data-auth-turnstile]');
  const script = existing ?? document.createElement('script');
  const pending = pendingLoads.get(script) ?? createPendingLoad(script);
  return new Promise((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener('abort', aborted);
      pending.subscribers.delete(complete);
    }
    function complete(api: AuthTurnstileApi | null) {
      cleanup();
      if (api) resolve(api);
      else reject(new Error('turnstile-unavailable'));
    }
    function aborted() {
      cleanup();
      if (pending.subscribers.size === 0) pending.cancel();
      reject(new Error('aborted'));
    }
    pending.subscribers.add(complete);
    signal.addEventListener('abort', aborted, { once: true });
    if (!existing) {
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      script.async = true;
      script.dataset.authTurnstile = '';
      try {
        document.head.append(script);
      } catch {
        pending.cancel();
      }
    }
  });
}

function createPendingLoad(script: HTMLScriptElement): PendingLoad {
  const pending: PendingLoad = { subscribers: new Set(), cancel: fail };
  const deadline = createDeadline(15000);
  function finish(api: AuthTurnstileApi | null) {
    if (pendingLoads.get(script) !== pending) return;
    deadline.signal.removeEventListener('abort', fail);
    deadline.dispose();
    script.removeEventListener('load', loaded);
    script.removeEventListener('error', fail);
    pendingLoads.delete(script);
    if (!api) script.remove();
    for (const subscriber of pending.subscribers) subscriber(api);
  }
  function loaded() {
    finish(window.turnstile ?? null);
  }
  function fail() {
    finish(null);
  }
  script.addEventListener('load', loaded);
  script.addEventListener('error', fail);
  deadline.signal.addEventListener('abort', fail, { once: true });
  pendingLoads.set(script, pending);
  return pending;
}
