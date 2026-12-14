import { act, cleanup, render } from '@testing-library/react';
import type { AnchorHTMLAttributes } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { SiteFooter } from '../site-footer';

vi.mock('../../../lib/navigation', () => ({
  Link: ({
    href,
    onNavigate: _onNavigate,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { onNavigate?: () => void }) => (
    <a {...props} href={href} />
  ),
}));

interface RecordedObserver {
  instance: IntersectionObserver;
  callback: IntersectionObserverCallback;
  options?: IntersectionObserverInit;
  targets: Element[];
  disconnect: ReturnType<typeof vi.fn<() => void>>;
}

function createIntersectionEntry(
  target: Element,
  isIntersecting: boolean,
  intersectionRatio: number,
): IntersectionObserverEntry {
  const rect = new DOMRect();
  return {
    boundingClientRect: rect,
    intersectionRatio,
    intersectionRect: rect,
    isIntersecting,
    rootBounds: null,
    target,
    time: 0,
  };
}

function stubIntersectionObservers() {
  const observers: RecordedObserver[] = [];

  class MockIntersectionObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = '';
    readonly scrollMargin = '';
    readonly thresholds: readonly number[];
    private readonly record: RecordedObserver;

    constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      const raw = options?.threshold ?? 0;
      this.thresholds = Array.isArray(raw) ? raw : [raw];
      this.record = {
        instance: this,
        callback: cb,
        options,
        targets: [],
        disconnect: vi.fn<() => void>(),
      };
      observers.push(this.record);
    }

    observe = (target: Element) => {
      this.record.targets.push(target);
    };

    disconnect = () => {
      this.record.disconnect();
    };

    unobserve = vi.fn();
    takeRecords = vi.fn(() => []);
  }

  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
  return observers;
}

describe('SiteFooter wordmark reveal', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('reveals and resets the OneAster wordmark as the footer bottom enters and leaves the viewport', () => {
    const observers = stubIntersectionObservers();

    const { container, unmount } = render(
      <TestLocaleProvider initialLocale="en">
        <SiteFooter />
      </TestLocaleProvider>,
    );

    const wordmark = container.querySelector('#footer-wordmark');
    expect(wordmark).not.toBeNull();
    expect(wordmark).toHaveTextContent('OneAster');
    expect(wordmark).toHaveAttribute('data-revealed', 'false');

    expect(observers).toHaveLength(1);
    const [observer] = observers;
    const [target] = observer.targets;
    expect(observer.targets).toHaveLength(1);
    expect(target?.contains(wordmark)).toBe(true);
    if (!target) throw new Error('Expected observed wordmark container');

    act(() => {
      observer.callback([createIntersectionEntry(target, true, 0.05)], observer.instance);
    });
    expect(wordmark).toHaveAttribute('data-revealed', 'false');

    act(() => {
      observer.callback(
        [createIntersectionEntry(target, false, 0), createIntersectionEntry(target, true, 0.1)],
        observer.instance,
      );
    });
    expect(wordmark).toHaveAttribute('data-revealed', 'true');

    act(() => {
      observer.callback([createIntersectionEntry(target, false, 0)], observer.instance);
    });
    expect(wordmark).toHaveAttribute('data-revealed', 'false');

    unmount();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
  });

  it('animates the wordmark and ambient glow with Tailwind v4 translate and scale fade-slide transitions instead of snapping in place', () => {
    const observers = stubIntersectionObservers();

    const { container } = render(
      <TestLocaleProvider initialLocale="en">
        <SiteFooter />
      </TestLocaleProvider>,
    );

    const wordmark = container.querySelector('#footer-wordmark');
    const glow = container.querySelector('#site-footer > div[aria-hidden="true"]');
    expect(wordmark).not.toBeNull();
    expect(glow).not.toBeNull();

    expect(wordmark?.children).toHaveLength(0);
    expect(wordmark?.className).toContain('transition-[translate,opacity]');
    expect(wordmark?.className).not.toContain('transition-[transform');
    expect(wordmark?.className).not.toContain('blur-');
    expect(wordmark?.className).toContain('translate-y-[82%]');
    expect(wordmark?.className).toContain('opacity-0');
    expect(wordmark?.className).toContain('duration-0');
    expect(wordmark?.className).toContain('motion-reduce:translate-y-0');
    expect(wordmark?.className).toContain('motion-reduce:opacity-100');
    expect(wordmark?.className).toContain('motion-reduce:transition-none');

    expect(glow?.className).toContain('transition-[opacity,scale,translate]');
    expect(glow?.className).not.toContain('transition-[opacity,transform]');
    expect(glow?.className).toContain('translate-y-6');
    expect(glow?.className).toContain('scale-95');
    expect(glow?.className).toContain('opacity-0');

    const [observer] = observers;
    const [target] = observer.targets;
    if (!target) throw new Error('Expected observed wordmark container');

    act(() => {
      observer.callback([createIntersectionEntry(target, true, 0.25)], observer.instance);
    });

    expect(wordmark).toHaveAttribute('data-revealed', 'true');
    expect(wordmark?.className).toContain('translate-y-0');
    expect(wordmark?.className).toContain('opacity-100');
    expect(wordmark?.className).toContain('duration-[900ms]');

    expect(glow).toHaveAttribute('data-revealed', 'true');
    expect(glow?.className).toContain('translate-y-0');
    expect(glow?.className).toContain('scale-100');
    expect(glow?.className).toContain('opacity-100');
    expect(glow?.className).toContain('duration-[1000ms]');
  });

  it('reveals via requestAnimationFrame when IntersectionObserver is unavailable and cancels pending frames on unmount', () => {
    const previousObserver = globalThis.IntersectionObserver;
    Reflect.deleteProperty(globalThis, 'IntersectionObserver');
    let queuedFrame: FrameRequestCallback | null = null;
    const requestFrame = vi.fn((cb: FrameRequestCallback) => {
      queuedFrame = cb;
      return 42;
    });
    const cancelFrame = vi.fn();
    vi.stubGlobal('requestAnimationFrame', requestFrame);
    vi.stubGlobal('cancelAnimationFrame', cancelFrame);

    try {
      const { container, unmount } = render(
        <TestLocaleProvider initialLocale="en">
          <SiteFooter />
        </TestLocaleProvider>,
      );

      const wordmark = container.querySelector('#footer-wordmark');
      expect(wordmark).toHaveAttribute('data-revealed', 'false');
      expect(requestFrame).toHaveBeenCalledTimes(1);

      act(() => {
        queuedFrame?.(16);
      });
      expect(wordmark).toHaveAttribute('data-revealed', 'true');

      unmount();
      expect(cancelFrame).toHaveBeenCalledWith(42);
    } finally {
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        configurable: true,
        writable: true,
        value: previousObserver,
      });
    }
  });
});
