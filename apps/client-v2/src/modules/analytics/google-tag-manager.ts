import type { AnalyticsAdapter } from './events';

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

function signals(allowed: boolean) {
  const value = allowed ? 'granted' : 'denied';
  return {
    analytics_storage: value,
    ad_storage: value,
    ad_user_data: value,
    ad_personalization: value,
  };
}

function clearIdentifiers() {
  const domains = ['', `; Domain=${location.hostname}`];
  if (location.hostname.endsWith('.oneaster.ai')) domains.push('; Domain=oneaster.ai');
  for (const cookie of document.cookie.split(';')) {
    const [name] = cookie.trim().split('=');
    if (!/^(_ga(?:_[\w-]+)?|_gid|_gat(?:_[\w-]+)?|_gcl_[\w-]+)$/.test(name)) continue;
    for (const domain of domains) document.cookie = `${name}=; Path=/; Max-Age=0${domain}`;
  }
}

function initialize() {
  const layer = (window.dataLayer ??= []);
  if (document.getElementById('oneaster-gtm') && window.gtag) return;
  window.gtag = function gtag(..._args: unknown[]) {
    layer.push(arguments);
  };
  window.gtag('consent', 'default', signals(false));
  window.gtag('consent', 'update', signals(true));
  window.gtag('js', new Date());
}

export function createGoogleTagManager(marketingAllowed: () => boolean) {
  let started = false;
  let unavailable = false;
  function start() {
    if (started || unavailable || !marketingAllowed()) return;
    try {
      initialize();
      started = true;
    } catch {
      unavailable = true;
    }
  }
  function stop(withdrawn: boolean) {
    if (!started) return;
    started = false;
    try {
      window.gtag?.('consent', 'update', signals(false));
    } catch {
      unavailable = true;
    }
    try {
      if (withdrawn) clearIdentifiers();
    } finally {
      window.location.reload();
    }
  }
  const send: AnalyticsAdapter['send'] = (event) => {
    if (started && !unavailable && marketingAllowed()) window.dataLayer?.push(event);
  };
  return {
    start,
    stop,
    send,
    failed: () => {
      unavailable = true;
    },
  };
}
