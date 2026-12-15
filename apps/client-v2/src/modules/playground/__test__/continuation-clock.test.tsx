import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import {
  CreationContinuationProvider,
  useCreationContinuation,
  type CreationDraft,
} from '../creation-continuation';

vi.mock('../../auth', () => ({
  useAuth: () => ({ status: 'authenticated', user: { id: 'A', issuer: 'https://core.example' } }),
}));

const owner = { id: 'A', issuer: 'https://core.example' };
const draft: CreationDraft = {
  model: { id: 'image', slug: 'image', locale: 'en' },
  prompt: 'Private draft',
  configuration: { kind: 'image', resolution: '1K', aspect: null, editing: false, slots: [] },
};
beforeEach(() => vi.useFakeTimers());

function display() {
  return renderHook(useCreationContinuation, {
    wrapper: CreationContinuationProvider,
    reactStrictMode: true,
  });
}

test('regression: the global continuation provider does not poll without a retained draft', () => {
  const view = display();
  expect(vi.getTimerCount()).toBe(0);
  const nonce = view.result.current?.begin(draft, owner, 'billing') ?? '';
  expect(vi.getTimerCount()).toBe(1);
  view.result.current?.consume(nonce);
  expect(vi.getTimerCount()).toBe(0);
});

test('regression: a draft expires at its own deadline without waiting for the next minute tick', async () => {
  const view = display();
  await act(() => vi.advanceTimersByTimeAsync(15000));
  const nonce = view.result.current?.begin(draft, owner, 'billing') ?? '';
  await act(() => vi.advanceTimersByTimeAsync(30 * 60 * 1000));
  expect(vi.getTimerCount()).toBe(0);
  expect(view.result.current?.restore(nonce, draft.model, owner)).toBeNull();
  expect(view.result.current?.expired(nonce)).toBe(true);
});

test('replacing a draft cancels its previous expiration and unmount releases the retained files', async () => {
  const view = display();
  const memory = view.result.current;
  memory?.begin(draft, owner, 'billing');
  await act(() => vi.advanceTimersByTimeAsync(60000));
  const nonce = memory?.begin({ ...draft, prompt: 'Replacement' }, owner, 'billing') ?? '';
  expect(vi.getTimerCount()).toBe(1);
  await act(() => vi.advanceTimersByTimeAsync(29 * 60 * 1000));
  expect(memory?.restore(nonce, draft.model, owner)?.prompt).toBe('Replacement');
  view.unmount();
  expect(memory?.current()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

test('identity changes cancel the draft expiration and prevent another owner from restoring it', () => {
  const view = display();
  const memory = view.result.current;
  const nonce = memory?.begin(draft, owner, 'billing') ?? '';
  const next = { ...owner, id: 'B' };
  memory?.identity(owner, next);
  expect(vi.getTimerCount()).toBe(0);
  expect(memory?.restore(nonce, draft.model, next)).toBeNull();
});
