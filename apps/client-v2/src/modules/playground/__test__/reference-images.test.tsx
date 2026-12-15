import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useState } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ReferenceField } from '../fields';
import { prepareReferenceImage } from '../reference-images';

const close = vi.fn();
const revokeObjectURL = vi.fn();
const originalGetContext = Object.getOwnPropertyDescriptor(
  HTMLCanvasElement.prototype,
  'getContext',
);
const png = (name: string) => new File(['valid decoded PNG bytes'], name, { type: 'image/png' });
beforeEach(() => {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 4, height: 3, close })),
  );
  let index = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: () => `blob:preview-${++index}`,
      revokeObjectURL,
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  if (originalGetContext)
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', originalGetContext);
});
function Field({
  onChange = vi.fn(),
  maximum = 3,
}: {
  onChange?: (files: File[]) => void;
  maximum?: number;
}) {
  const [files, setFiles] = useState<File[]>([]);
  return (
    <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
      <ReferenceField
        label="References"
        files={files}
        onChange={(next) => {
          onChange(next);
          setFiles(next);
        }}
        maximum={maximum}
        help="Model reference limits"
      />
    </NextIntlClientProvider>
  );
}

test('file selection, dropping and pasting preserve reference order; replacement and deletion send no stale file', async () => {
  const onChange = vi.fn();
  render(<Field onChange={onChange} />);
  const input = screen.getByLabelText('References', { selector: 'input' });
  fireEvent.change(input, { target: { files: [png('first.png')] } });
  await screen.findByAltText('first.png');
  fireEvent.drop(screen.getByRole('group', { name: 'References' }), {
    dataTransfer: { files: [png('second.png')] },
  });
  await screen.findByAltText('second.png');
  fireEvent.paste(screen.getByRole('group', { name: 'References' }), {
    clipboardData: { files: [png('third.png')] },
  });
  await screen.findByAltText('third.png');
  expect(onChange.mock.lastCall?.[0].map((file: File) => file.name)).toEqual([
    'first.png',
    'second.png',
    'third.png',
  ]);
  fireEvent.change(screen.getByLabelText('Replace second.png', { selector: 'input' }), {
    target: { files: [png('replacement.png')] },
  });
  await screen.findByAltText('replacement.png');
  fireEvent.click(screen.getByRole('button', { name: 'Remove first.png' }));
  expect(onChange.mock.lastCall?.[0].map((file: File) => file.name)).toEqual([
    'replacement.png',
    'third.png',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Move third.png earlier' }));
  expect(onChange.mock.lastCall?.[0].map((file: File) => file.name)).toEqual([
    'third.png',
    'replacement.png',
  ]);
  expect(screen.queryByAltText('first.png')).not.toBeInTheDocument();
});

test('one extra reference is rejected without truncating the accepted references', async () => {
  const onChange = vi.fn();
  render(<Field onChange={onChange} maximum={2} />);
  fireEvent.change(screen.getByLabelText('References', { selector: 'input' }), {
    target: { files: [png('one.png'), png('two.png')] },
  });
  await screen.findByAltText('two.png');
  fireEvent.drop(screen.getByRole('group', { name: 'References' }), {
    dataTransfer: { files: [png('three.png')] },
  });
  await screen.findByRole('alert');
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(screen.getAllByRole('img')).toHaveLength(2);
});

test('valid JPEG and WebP are decoded into PNG and rechecked after conversion', async () => {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () => ({ drawImage: vi.fn() }),
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
    callback(new Blob(['converted PNG'], { type: 'image/png' })),
  );
  for (const type of ['image/jpeg', 'image/webp']) {
    const result = await prepareReferenceImage(
      new File(['source'], 'photo.jpg', { type }),
      new AbortController().signal,
    );
    expect(result.type).toBe('image/png');
    expect(result.name).toBe('photo.png');
    expect(await result.text()).toBe('converted PNG');
  }
  await expect(
    prepareReferenceImage(
      new File(['source'], 'photo.jpg', { type: 'image/jpeg' }),
      new AbortController().signal,
      { maxBytes: 10 },
    ),
  ).rejects.toThrow('invalid');
  expect(close).toHaveBeenCalled();
});

test('a damaged image or invalid dimensions never enter the reference draft', async () => {
  vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('decode failed'));
  await expect(
    prepareReferenceImage(png('fake.png'), new AbortController().signal),
  ).rejects.toThrow('decode failed');
  vi.mocked(createImageBitmap).mockResolvedValueOnce({
    width: 8193,
    height: 1,
    close,
  });
  await expect(
    prepareReferenceImage(png('wide.png'), new AbortController().signal),
  ).rejects.toThrow('invalid');
});

test('unmount aborts image preparation and revokes every rendered preview URL', async () => {
  const onChange = vi.fn();
  const view = render(<Field onChange={onChange} />);
  fireEvent.change(screen.getByLabelText('References', { selector: 'input' }), {
    target: { files: [png('accepted.png')] },
  });
  const image = await screen.findByAltText('accepted.png');
  await waitFor(() => expect(image).toHaveAttribute('src', expect.stringMatching(/^blob:/)));
  const url = image.getAttribute('src');
  const pending = Promise.withResolvers<ImageBitmap>();
  vi.mocked(createImageBitmap).mockReturnValueOnce(pending.promise);
  fireEvent.change(screen.getByLabelText('Replace accepted.png', { selector: 'input' }), {
    target: { files: [png('late.png')] },
  });
  view.unmount();
  await act(async () => {
    pending.resolve({ width: 1, height: 1, close });
    await pending.promise;
  });
  await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
  expect(revokeObjectURL).toHaveBeenCalledWith(url);
});
