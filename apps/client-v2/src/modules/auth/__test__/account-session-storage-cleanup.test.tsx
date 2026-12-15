import { render } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  accountSessionStorageScope,
  clearAccountSessionStorage,
} from '../../../lib/account-session-storage';
import { AccountSessionStorageCleanup } from '../account-session-storage-cleanup';

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock('../session', () => ({ useAuth: auth }));
const first = `${accountSessionStorageScope({ id: '1', issuer: 'core-a' })}payment-intent`;
const second = `${accountSessionStorageScope({ id: '2', issuer: 'core-a' })}payment-intent`;
beforeEach(() => {
  sessionStorage.clear();
  sessionStorage.setItem(first, 'original');
  sessionStorage.setItem(second, 'other');
});

test('verified account changes remove other account intents without touching unrelated session storage', () => {
  sessionStorage.setItem('unrelated', 'keep');
  auth.mockReturnValue({
    status: 'authenticated',
    user: { id: '2', issuer: 'core-a' },
    sessionOrigin: 'login',
  });
  render(<AccountSessionStorageCleanup />);
  expect(sessionStorage.getItem(first)).toBeNull();
  expect(sessionStorage.getItem(second)).toBe('other');
  expect(sessionStorage.getItem('unrelated')).toBe('keep');
});
test('confirmed logout removes every account intent', () => {
  auth.mockReturnValue({ status: 'anonymous', user: null, sessionOrigin: 'initial' });
  render(<AccountSessionStorageCleanup />);
  expect(sessionStorage.getItem(first)).toBeNull();
  expect(sessionStorage.getItem(second)).toBeNull();
});
test.each([
  { status: 'restoring', user: null, sessionOrigin: 'initial' },
  { status: 'anonymous', user: null, sessionOrigin: 'restoration' },
  { status: 'unavailable', user: null, sessionOrigin: 'restoration' },
  { status: 'authenticated', user: { id: '1' }, sessionOrigin: 'login' },
  { status: 'authenticated', user: { issuer: 'core-a' }, sessionOrigin: 'login' },
])('restoration and incomplete identities retain a retryable original request: %j', (value) => {
  auth.mockReturnValue(value);
  render(<AccountSessionStorageCleanup />);
  expect(sessionStorage.getItem(first)).toBe('original');
});
test('storage access restrictions cannot interrupt logout cleanup', () => {
  vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
    throw new Error('blocked');
  });
  expect(() => clearAccountSessionStorage()).not.toThrow();
});
