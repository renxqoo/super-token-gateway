import type { ServerResponse } from 'node:http';
import { respondAuthTest } from '../auth-e2e/respond-auth-test';
import type { MediaTestState } from './media-generation-state';

const held = new WeakMap<MediaTestState, Set<() => void>>();
export function holdMediaResponse(response: ServerResponse, state: MediaTestState, value: unknown) {
  const pending = held.get(state) ?? new Set<() => void>();
  held.set(state, pending);
  const timer = setTimeout(() => response.destroy(), 10000);
  function release() {
    if (!response.destroyed) respondAuthTest(response, value, 202);
  }
  pending.add(release);
  response.once('close', () => {
    clearTimeout(timer);
    pending.delete(release);
  });
}
export function releaseMediaResponses(state: MediaTestState) {
  for (const release of held.get(state) ?? []) release();
}
