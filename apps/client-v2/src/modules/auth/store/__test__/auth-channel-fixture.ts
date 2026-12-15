import { vi } from 'vitest';

export function authChannelFixture() {
  const channel = Object.assign(new EventTarget(), { postMessage: vi.fn(), close: vi.fn() });
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function createChannel() {
      return channel;
    }),
  );
  const changed = (marker: string | null = null) =>
    channel.dispatchEvent(new MessageEvent('message', { data: { type: 'changed', marker } }));
  return { channel, changed };
}
