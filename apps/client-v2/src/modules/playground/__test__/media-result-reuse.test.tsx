import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { MediaDraftEdit } from '../media-draft';
import { MediaResults } from '../media-results';

afterEach(() => vi.unstubAllGlobals());

test('image reference reuse immediately invalidates the old draft and canceled decoding never applies a late file', async () => {
  const controller = new AbortController();
  const edit = vi.fn(() => controller.signal);
  const onUseImage = vi.fn();
  const close = vi.fn();
  const decoding = Promise.withResolvers<ImageBitmap>();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => decoding.promise),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(new Response('png bytes', { headers: { 'Content-Type': 'image/png' } })),
    ),
  );
  render(
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <MediaDraftEdit.Provider value={edit}>
        <MediaResults
          input={() => ({ model: 'image', settings: {} })}
          kind="image"
          items={[
            {
              id: 'output',
              prompt: 'Original prompt',
              url: 'blob:result',
              type: 'image/png',
              size: 9,
            },
          ]}
          pending={false}
          tab="generations"
          onTab={vi.fn()}
          onPrompt={vi.fn()}
          scope={null}
          onReuse={vi.fn()}
          onUseImage={onUseImage}
        />
      </MediaDraftEdit.Provider>
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Use as image reference' }));
  expect(edit).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(createImageBitmap).toHaveBeenCalledTimes(1));
  controller.abort();
  await act(async () => {
    decoding.resolve({ width: 1, height: 1, close });
    await decoding.promise;
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(onUseImage).not.toHaveBeenCalled();
  expect(screen.queryByRole('alert')).toBeNull();
});
