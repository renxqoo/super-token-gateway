import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { MediaPreview } from '../media-preview';
import { MediaPreviewGallery } from '../media-preview-gallery';
import type { MediaPreviewItem } from '../media-preview-types';

const item: MediaPreviewItem = {
  id: 'first',
  kind: 'image',
  src: 'blob:first',
  alt: 'First image',
};
const labels = { title: 'Media preview', close: 'Close', loading: 'Loading', error: 'Unavailable' };

function gallery(items: MediaPreviewItem[]) {
  return (
    <MediaPreviewGallery items={items} labels={labels}>
      <MediaPreview
        kind="image"
        src="blob:first"
        alt="First image"
        previewId="first"
        previewLabel="Open media"
        closeLabel="Close"
        loadingLabel="Loading"
        errorLabel="Unavailable"
      />
    </MediaPreviewGallery>
  );
}

test('a removed selected image does not reopen when it returns to the gallery', async () => {
  const rendered = render(gallery([item]));
  fireEvent.load(screen.getByRole('img'));
  fireEvent.click(screen.getByRole('button', { name: 'Open media' }));
  await screen.findByRole('dialog');
  rendered.rerender(gallery([]));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  rendered.rerender(gallery([item]));
  expect(screen.queryByRole('dialog')).toBeNull();
});
