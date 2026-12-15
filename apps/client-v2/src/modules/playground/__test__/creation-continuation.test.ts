import { afterEach, expect, test, vi } from 'vitest';
import { createContinuationMemory } from '../creation-continuation';
import type { CreationDraft } from '../creation-continuation';
const owner = { id: 'A', issuer: 'https://core.example' };
const file = new File(['private bytes'], 'private.png', { type: 'image/png' });
const draft: CreationDraft = {
  model: { id: 'image', slug: 'image', locale: 'en' },
  prompt: 'Private prompt',
  configuration: {
    kind: 'image',
    resolution: '1K',
    aspect: null,
    editing: true,
    slots: [{ name: file.name, file }],
  },
};
afterEach(() => vi.restoreAllMocks());
test('an explicit anonymous login handoff binds once to the first account and restores complete file references without persistence', () => {
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const memory = createContinuationMemory();
  const nonce = memory.begin(draft, null, 'login') ?? '';
  memory.identity(null, owner);
  const restored = memory.restore(nonce, draft.model, owner);
  expect(restored?.prompt).toBe('Private prompt');
  expect(restored?.configuration).toMatchObject({ aspect: null, editing: true });
  expect(restored?.configuration.kind === 'image' && restored.configuration.slots[0].file).toBe(
    file,
  );
  expect(memory.restore(nonce, draft.model, { ...owner, id: 'B' })).toBeNull();
  expect(storage).not.toHaveBeenCalled();
  memory.consume(nonce);
  expect(memory.restore(nonce, draft.model, owner)).toBeNull();
});
test.each(['logout', 'account', 'issuer'] as const)(
  '%s clears a retained billing draft before another identity can see it',
  (change) => {
    const memory = createContinuationMemory();
    memory.begin(draft, owner, 'billing');
    const next =
      change === 'account' ? { ...owner, id: 'B' } : { ...owner, issuer: 'https://other.example' };
    memory.identity(owner, change === 'logout' ? null : next);
    expect(memory.current()).toBeUndefined();
  },
);
test('nonce, model, locale, timeout, and a new tab all prevent private draft recovery', () => {
  let now = 0;
  const memory = createContinuationMemory(() => now);
  const nonce = memory.begin(draft, owner, 'billing') ?? '';
  expect(memory.restore('another-nonce', draft.model, owner)).toBeNull();
  expect(memory.restore(nonce, { ...draft.model, locale: 'ar' }, owner)).toBeNull();
  expect(createContinuationMemory().restore(nonce, draft.model, owner)).toBeNull();
  now = 30 * 60 * 1000;
  expect(memory.restore(nonce, draft.model, owner)).toBeNull();
  expect(memory.current()).toBeUndefined();
});
