import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { HeroVideoBackdrop } from '../home-hero-backdrop';

function stubMatchMedia(reducedMotion: boolean) {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? reducedMotion : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function stubConnection(value?: { saveData?: boolean; effectiveType?: string }) {
  Object.defineProperty(navigator, 'connection', {
    configurable: true,
    value,
  });
}

describe('HeroVideoBackdrop', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubMatchMedia(false);
    stubConnection();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    stubConnection();
  });

  it('keeps only the cover image mounted when reduced motion is enabled', () => {
    stubMatchMedia(true);
    const { container } = render(
      <HeroVideoBackdrop src="/published/hero.mp4" poster="/published/poster.webp" />,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(container.querySelectorAll('video')).toHaveLength(0);
    expect(container.innerHTML).toContain('/published/poster.webp');
  });

  it('keeps only the cover image mounted when Save-Data or slow-2g network is active', () => {
    stubConnection({ saveData: true, effectiveType: '4g' });
    const { container, unmount } = render(
      <HeroVideoBackdrop src="/published/hero.mp4" poster="/published/poster.webp" />,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(container.querySelectorAll('video')).toHaveLength(0);
    unmount();

    stubConnection({ saveData: false, effectiveType: '2g' });
    const slow = render(
      <HeroVideoBackdrop src="/published/hero.mp4" poster="/published/poster.webp" />,
    );
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(slow.container.querySelectorAll('video')).toHaveLength(0);
  });

  it('defers video loading until idle, fetches only deck A first, and arms deck B on canplaythrough', () => {
    const { container } = render(
      <HeroVideoBackdrop src="/published/hero.mp4" poster="/published/poster.webp" />,
    );
    expect(container.querySelectorAll('video')).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(200);
    });

    const videos = container.querySelectorAll('video');
    expect(videos).toHaveLength(2);
    const [deckA, deckB] = videos;
    expect(deckA.getAttribute('src')).toBe('/published/hero.mp4');
    expect(deckA.getAttribute('preload')).toBe('auto');
    expect(deckA.getAttribute('poster')).toBe('/published/poster.webp');
    expect(deckB.getAttribute('src')).toBeNull();
    expect(deckB.getAttribute('preload')).toBe('none');

    fireEvent(deckA, new Event('canplaythrough'));
    expect(deckB.getAttribute('src')).toBe('/published/hero.mp4');
    expect(deckB.getAttribute('preload')).toBe('auto');
  });

  it('keeps the cover image visible when the primary video emits an error', () => {
    const { container } = render(
      <HeroVideoBackdrop src="/published/hero.mp4" poster="/published/poster.webp" />,
    );
    act(() => {
      vi.advanceTimersByTime(200);
    });

    const [deckA, deckB] = container.querySelectorAll('video');
    deckA.style.opacity = '1';
    fireEvent(deckA, new Event('error'));
    expect(deckA.style.opacity).toBe('0');
    expect(deckB.style.opacity).toBe('0');
  });
});
