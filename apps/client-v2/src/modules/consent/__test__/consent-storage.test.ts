import { afterEach, expect, test, vi } from 'vitest';
import { createConsentStore } from '../consent-storage';

const key = 'oneaster_privacy_consent';
const start = '2026-01-01T00:00:00.000Z';
const accepted = { version: 1, analytics: true, marketing: true, updatedAt: start };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.removeItem(key);
});

test('a saved opt-in expires after 180 days even when the page stays open', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-29T23:59:59.999Z'));
  localStorage.setItem(key, JSON.stringify(accepted));
  const store = createConsentStore(false);
  const unsubscribe = store.subscribe(vi.fn());
  try {
    expect(store.snapshot()).toMatchObject({ analytics: true, marketing: true });
    vi.advanceTimersByTime(1);
    expect(store.snapshot()).toBe('pending');
  } finally {
    unsubscribe();
  }
});

test.each([
  '{',
  'true',
  JSON.stringify({ ...accepted, version: 2 }),
  JSON.stringify({ ...accepted, analytics: 'true' }),
  JSON.stringify({ ...accepted, updatedAt: '2027-01-01T00:00:00.000Z' }),
])('invalid or future choice %s cannot authorize tracking', (raw) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(start));
  localStorage.setItem(key, raw);
  expect(createConsentStore(false).read()).toBe('pending');
});

test('a failed withdrawal write discards the old opt-in and reports storage failure', () => {
  const store = createConsentStore(false);
  expect(store.choose(true)).toBe(true);
  expect(store.read()).toMatchObject({ analytics: true });
  const storage = localStorage;
  vi.stubGlobal('localStorage', {
    getItem: storage.getItem.bind(storage),
    removeItem: storage.removeItem.bind(storage),
    setItem() {
      throw new Error('quota');
    },
  });
  expect(store.choose(false)).toBe(false);
  expect(store.snapshot()).toBe('unavailable');
  expect(createConsentStore(false).read()).toBe('pending');
});

test('a privacy signal overrides a saved grant and withdrawal outlasts the signal', () => {
  const store = createConsentStore(false);
  store.choose(true);
  const optedOut = createConsentStore(true);
  const unsubscribe = optedOut.subscribe(vi.fn());
  try {
    expect(optedOut.snapshot()).toBe('gpc');
    expect(store.read()).toMatchObject({ analytics: false, marketing: false });
  } finally {
    unsubscribe();
  }
});

test('clearing storage in another tab invalidates a grant and removes the expiry timer', () => {
  vi.useFakeTimers();
  const store = createConsentStore(false);
  const unsubscribe = store.subscribe(vi.fn());
  try {
    store.choose(true);
    expect(store.snapshot()).toMatchObject({ analytics: true });
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(store.snapshot()).toBe('pending');
    store.choose(false);
  } finally {
    unsubscribe();
  }
  expect(vi.getTimerCount()).toBe(0);
});
