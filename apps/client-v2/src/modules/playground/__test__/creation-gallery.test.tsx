import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CreationTemplates } from '../creation-templates';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import type { PlaygroundExample } from '../contract';

vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/create',
}));
const observations = new Set<object>();
const play = vi.fn(() => Promise.resolve());
const pause = vi.fn();
beforeEach(() => {
  observations.clear();
  play.mockClear();
  pause.mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      callback: (entries: { isIntersecting: boolean }[]) => void;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        this.callback = callback;
      }
      observe() {
        observations.add(this);
        this.callback([{ isIntersecting: true }]);
      }
      disconnect() {
        observations.delete(this);
      }
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
afterEach(() => vi.unstubAllGlobals());
function gallery(examples: PlaygroundExample[], kind: 'image' | 'video' = 'image') {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{ ...playgroundMessages('en'), creation: creationMessages }}
    >
      <CreationTemplates
        examples={examples}
        kind={kind}
        modelName="Published model"
        model={{ id: 'model', slug: 'model', locale: 'en', name: 'Model' }}
        prompt={{ current: null }}
        onApply={vi.fn()}
        cancelApply={vi.fn()}
      />
    </NextIntlClientProvider>
  );
}
function example(index: number): PlaygroundExample {
  return {
    key: String(index),
    title: `Artwork ${index}`,
    prompt: '',
    url: `https://cms.example/${index}.png`,
    width: index % 2 ? 600 : 900,
    height: index % 2 ? 900 : 600,
  };
}
test('one artwork stays a single card and one hundred mixed proportions retain publication and keyboard order', () => {
  const view = render(gallery([example(0)]));
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  view.rerender(gallery(Array.from({ length: 100 }, (_, index) => example(index))));
  const cards = screen.getAllByRole('listitem');
  expect(cards).toHaveLength(100);
  expect(cards.map((card) => card.querySelector('button')?.getAttribute('aria-label'))).toEqual(
    Array.from({ length: 100 }, (_, index) => `Artwork ${index}`),
  );
  expect(cards[0].querySelector('button > div')).toHaveStyle({ aspectRatio: '900 / 600' });
  expect(cards[1].querySelector('button > div')).toHaveStyle({ aspectRatio: '600 / 900' });
  expect(cards.every((card) => !card.querySelector('button button'))).toBe(true);
  view.unmount();
  expect(observations.size).toBe(0);
});
test('only one muted gallery video previews and leaving the gallery, page hiding, and unmount pause its media', async () => {
  const examples = [example(0), example(1)].map((item) => ({
    ...item,
    url: 'https://cms.example/video.mp4',
    poster: 'https://cms.example/poster.png',
  }));
  const view = render(gallery(examples, 'video'));
  const list = screen.getByRole('list');
  expect(list.querySelectorAll('video')).toHaveLength(0);
  fireEvent.mouseEnter(screen.getByRole('button', { name: 'Artwork 0' }));
  await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
  const first = list.querySelector('video');
  expect(first?.muted).toBe(true);
  fireEvent.mouseEnter(screen.getByRole('button', { name: 'Artwork 1' }));
  await waitFor(() => expect(play).toHaveBeenCalledTimes(2));
  expect(list.querySelectorAll('video')).toHaveLength(1);
  expect(first?.isConnected).toBe(false);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  const before = pause.mock.calls.length;
  view.unmount();
  expect(pause.mock.calls.length).toBeGreaterThan(before);
});
