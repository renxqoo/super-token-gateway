import { afterEach, vi } from 'vitest';

afterEach(() => {
  for (const frame of document.querySelectorAll('[data-checkout-fixture]')) frame.remove();
});

export function mockCheckoutTab() {
  const frame = document.createElement('iframe');
  frame.srcdoc = '<html><body></body></html>';
  frame.dataset.checkoutFixture = '';
  document.body.append(frame);
  const tab = frame.contentWindow;
  if (!tab) throw new Error('The checkout fixture requires a window');
  Object.defineProperty(tab, 'opener', { value: window, writable: true, configurable: true });
  const popup = vi.spyOn(window, 'open').mockReturnValue(tab);
  const replace = vi.spyOn(tab.location, 'replace').mockImplementation(() => {});
  const close = vi.spyOn(tab, 'close').mockImplementation(() => {});
  return { popup, replace, close, tab };
}
