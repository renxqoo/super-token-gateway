import { loadAuthTurnstile } from './load-auth-turnstile';
import type { AuthTurnstileApi } from './load-auth-turnstile';

export type AuthTurnstilePhase = 'loading' | 'verified' | 'failed';

interface WidgetOptions {
  siteKey: string;
  action: 'login' | 'register';
  language: string;
  onChange: (phase: AuthTurnstilePhase, token: string) => void;
  onRefresh: () => void;
}

export function createAuthTurnstileWidget(target: HTMLElement, options: WidgetOptions) {
  const cancellation = new AbortController();
  let dispose: (() => void) | undefined;
  function change(phase: AuthTurnstilePhase, token = '') {
    if (cancellation.signal.aborted) return;
    options.onChange(phase, token);
  }
  function refresh() {
    if (cancellation.signal.aborted) return;
    change('loading');
    options.onRefresh();
  }
  void loadAuthTurnstile(cancellation.signal)
    .then((api) => {
      if (!cancellation.signal.aborted)
        dispose = renderWidget(api, target, { options, change, refresh });
      return null;
    })
    .catch(() => change('failed'));
  return () => {
    cancellation.abort();
    dispose?.();
  };
}

function renderWidget(
  api: AuthTurnstileApi,
  target: HTMLElement,
  {
    options,
    change,
    refresh,
  }: {
    options: WidgetOptions;
    change: (phase: AuthTurnstilePhase, token?: string) => void;
    refresh: () => void;
  },
) {
  const widget = api.render(target, {
    sitekey: options.siteKey,
    action: options.action,
    language: options.language.toLowerCase(),
    size: target.getBoundingClientRect().width < 300 ? 'compact' : 'flexible',
    theme: 'auto',
    'response-field': false,
    'refresh-expired': 'manual',
    'refresh-timeout': 'manual',
    retry: 'never',
    callback: (value) => change(value ? 'verified' : 'failed', value),
    'expired-callback': refresh,
    'timeout-callback': refresh,
    'error-callback': () => change('failed'),
    'unsupported-callback': () => change('failed'),
  });
  return () => api.remove(widget);
}
