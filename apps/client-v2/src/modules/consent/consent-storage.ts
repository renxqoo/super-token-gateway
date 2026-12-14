import { isRecord } from '../../lib/validation';

const key = 'oneaster_privacy_consent';
const lifetime = 180 * 24 * 60 * 60 * 1000;

export interface ConsentChoice {
  analytics: boolean;
  marketing: boolean;
  expires: number;
}

export type ConsentState = ConsentChoice | 'pending' | 'gpc' | 'unavailable' | 'disabled';

function parseChoice(raw: string | null): ConsentChoice | 'pending' {
  if (!raw) return 'pending';
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return 'pending';
  }
  if (
    !isRecord(data) ||
    data.version !== 1 ||
    typeof data.analytics !== 'boolean' ||
    typeof data.marketing !== 'boolean' ||
    typeof data.updatedAt !== 'string'
  )
    return 'pending';
  const now = Date.now();
  const time = Date.parse(data.updatedAt);
  if (
    !Number.isFinite(time) ||
    time > now ||
    time + lifetime <= now ||
    new Date(time).toISOString() !== data.updatedAt
  )
    return 'pending';
  return { analytics: data.analytics, marketing: data.marketing, expires: time + lifetime };
}

function writeChoice(allow: boolean) {
  const raw = JSON.stringify({
    version: 1,
    analytics: allow,
    marketing: allow,
    updatedAt: new Date().toISOString(),
  });
  try {
    localStorage.setItem(key, raw);
    return localStorage.getItem(key) === raw;
  } catch {
    return false;
  }
}

function browserOptOut() {
  return Reflect.get(navigator, 'globalPrivacyControl') === true;
}

function save(allow: boolean) {
  if (writeChoice(allow)) return true;
  try {
    localStorage.removeItem(key);
  } catch {
    return false;
  }
  return false;
}

function unchanged(current: ConsentState, next: ConsentState) {
  if (typeof current !== 'object' || typeof next !== 'object') return current === next;
  return (
    current.expires === next.expires &&
    current.analytics === next.analytics &&
    current.marketing === next.marketing
  );
}

export function createConsentStore(serverOptOut: boolean) {
  let current: ConsentState = 'disabled';
  let failed = false;
  const listeners = new Set<() => void>();
  let timer: number | undefined;
  let unwatch: (() => void) | undefined;

  function read(): ConsentState {
    if (serverOptOut || browserOptOut()) return 'gpc';
    if (failed) return 'unavailable';
    try {
      return parseChoice(localStorage.getItem(key));
    } catch {
      return 'unavailable';
    }
  }

  function refresh() {
    window.clearTimeout(timer);
    const next = read();
    if (next === 'gpc') persistOptOut();
    if (typeof next === 'object' && listeners.size > 0) {
      timer = window.setTimeout(refresh, Math.min(2_147_483_647, next.expires - Date.now()));
    }
    if (unchanged(current, next)) return;
    current = next;
    for (const listener of listeners) listener();
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    unwatch ??= watchStorage(refresh);
    refresh();
    return () => {
      listeners.delete(listener);
      if (listeners.size > 0) return;
      unwatch?.();
      unwatch = undefined;
      window.clearTimeout(timer);
    };
  }

  function choose(allow: boolean) {
    failed = !save(allow && !serverOptOut && !browserOptOut());
    refresh();
    return !failed;
  }

  return { subscribe, snapshot: () => current, read, choose };
}

function persistOptOut() {
  try {
    const choice = parseChoice(localStorage.getItem(key));
    if (typeof choice === 'object' && (choice.analytics || choice.marketing)) save(false);
  } catch {
    return;
  }
}

function watchStorage(refresh: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === key || event.key === null) refresh();
  }
  window.addEventListener('storage', onStorage);
  window.addEventListener('pageshow', refresh);
  window.addEventListener('focus', refresh);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('pageshow', refresh);
    window.removeEventListener('focus', refresh);
  };
}
