import { bootstrapInitial, detailInitial, reads } from '../testing/support-fixture';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SupportDetailPage, SupportNewPage } from '../index';
import {
  actions,
  bootstrap,
  conversation,
  owner,
  Scope,
  ticketId,
  upload,
} from '../testing/support-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: () => {},
}));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  Link: (props: React.ComponentProps<'a'>) => <a {...props} />,
}));
beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const port = actions();
  const view = render(
    <Scope>
      <SupportNewPage bootstrap={bootstrapInitial({ ok: true, data: bootstrap })} actions={port} />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled());
  return { port, view };
}
function chooseFile(name = 'screenshot.png') {
  fireEvent.change(screen.getByLabelText('Screenshots', { selector: 'input' }), {
    target: { files: [new File(['image'], name, { type: 'image/png' })] },
  });
}
function uploadResponse(id = upload.id) {
  return Response.json({
    ok: true,
    data: { ...upload, id, content_url: `/oneaster/v1/support/attachments/${id}/content` },
  });
}

test('an invalid screenshot stays below the upload field without creating an operation toast', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  await setup();
  const input = screen.getByLabelText('Screenshots', { selector: 'input' });
  fireEvent.change(input, {
    target: { files: [new File(['invalid'], 'notes.txt', { type: 'text/plain' })] },
  });
  const error = screen.getByRole('alert');
  expect(input.parentElement).toContainElement(error);
  expect(input.getAttribute('aria-describedby')).toContain(error.id);
  expect(document.querySelector('[data-slot="toast"]')).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
});

test('uploading screenshots show their filename and disable duplicate upload and submission', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  await setup();
  chooseFile();
  expect(screen.getByText('screenshot.png')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeDisabled();
  expect(screen.getByLabelText('Screenshots', { selector: 'input' })).toBeDisabled();
  expect(screen.getByText('screenshot.png').closest('[aria-busy]')).toHaveAttribute(
    'aria-busy',
    'true',
  );
  await act(async () => {
    pending.resolve(uploadResponse());
    await pending.promise;
  });
  expect(await screen.findByRole('button', { name: /^View screenshot/ })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled();
  expect(fetcher.mock.calls[0][1].body).toBeInstanceOf(File);
});

test('removing an uploaded attachment is independent of its preview trigger', async () => {
  const fetcher = vi.fn().mockResolvedValue(uploadResponse());
  vi.stubGlobal('fetch', fetcher);
  const { port } = await setup();
  chooseFile();
  fireEvent.click(await screen.findByRole('button', { name: /^Remove screenshot/ }));
  await waitFor(() => expect(screen.queryByText('screenshot.png')).toBeNull());
  expect(port.removeUpload).toHaveBeenCalledExactlyOnceWith(upload.id);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('closing an attachment preview releases its private Blob URL', async () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:upload-preview');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(uploadResponse())
      .mockResolvedValueOnce(
        new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }),
      ),
  );
  await setup();
  chooseFile();
  fireEvent.click(await screen.findByRole('button', { name: /^View screenshot/ }));
  expect(await screen.findByRole('img', { name: 'Screenshots' })).toHaveAttribute(
    'src',
    'blob:upload-preview',
  );
  expect(screen.getByRole('dialog')).toHaveAccessibleName('Screenshots');
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(create).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:upload-preview');
});

test('closing a loading attachment preview aborts it and ignores a late response', async () => {
  const pending = Promise.withResolvers<Response>();
  const create = vi.spyOn(URL, 'createObjectURL');
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(uploadResponse())
    .mockReturnValueOnce(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  await setup();
  chooseFile();
  fireEvent.click(await screen.findByRole('button', { name: /^View screenshot/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Close preview' }));
  await act(async () => {
    pending.resolve(
      new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }),
    );
    await pending.promise;
  });
  expect(fetcher.mock.calls[1][1].signal.aborted).toBe(true);
  expect(create).not.toHaveBeenCalled();
});

test('leaving the composer aborts an in-progress screenshot upload', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const { view } = await setup();
  chooseFile();
  view.unmount();
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => {
    pending.resolve(uploadResponse());
    await pending.promise;
  });
});

test('three uploaded screenshots prevent a fourth and removing one re-enables upload', async () => {
  const fetcher = vi.fn();
  for (let index = 1; index <= 3; index++)
    fetcher.mockResolvedValueOnce(uploadResponse(`00000000-0000-4000-8000-00000000000${index}`));
  vi.stubGlobal('fetch', fetcher);
  await setup();
  for (let index = 1; index <= 3; index++) {
    chooseFile(`${index}.png`);
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /^Remove screenshot/ })).toHaveLength(index),
    );
  }
  expect(screen.getByLabelText('Screenshots', { selector: 'input' })).toBeDisabled();
  fireEvent.click(screen.getAllByRole('button', { name: /^Remove screenshot/ })[0]);
  await waitFor(() =>
    expect(screen.getByLabelText('Screenshots', { selector: 'input' })).toBeEnabled(),
  );
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test('a failed screenshot upload shows a toast and allows a new upload', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(uploadResponse()),
  );
  await setup();
  chooseFile();
  const error = await screen.findByRole('alert');
  expect(error).toHaveAttribute('data-slot', 'toast');
  expect(screen.getByLabelText('Screenshots').parentElement).not.toContainElement(error);
  expect(screen.getByLabelText('Screenshots')).toBeEnabled();
  chooseFile();
  await screen.findByRole('button', { name: /^Remove screenshot/ });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('a successful text-only reply clears an earlier screenshot upload failure', async () => {
  const port = actions();
  reads();
  render(
    <Scope>
      <SupportDetailPage
        bootstrap={bootstrapInitial({ ok: true, data: bootstrap })}
        initial={detailInitial({ ok: true, data: conversation })}
        actions={port}
        id={ticketId}
      />
    </Scope>,
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send reply' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Screenshots', { selector: 'input' }), {
    target: { files: [new File(['invalid'], 'invalid.txt', { type: 'text/plain' })] },
  });
  await screen.findByRole('alert');
  fireEvent.change(screen.getByRole('textbox', { name: 'Reply' }), {
    target: { value: 'Please check this issue without a screenshot.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));
  await screen.findByText('Reply sent.');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('changing a private screenshot identity releases its old Blob URL before another preview can appear', async () => {
  const { SupportScreenshot } = await import('../support-screenshot');
  const { attachment } = await import('../testing/support-fixture');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:old-private');
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <Scope>
      <SupportScreenshot attachment={attachment} />
    </Scope>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'View screenshot' }));
  await screen.findByRole('img');
  view.rerender(
    <Scope>
      <SupportScreenshot attachment={{ ...attachment, id: ticketId }} />
    </Scope>,
  );
  expect(screen.queryByRole('img')).toBeNull();
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:old-private');
  expect(fetcher).toHaveBeenCalledOnce();
});

test('clicking the dropzone notice area opens the file picker and dropping a file uploads it', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(uploadResponse());
  vi.stubGlobal('fetch', fetcher);
  await setup();
  const input = screen.getByLabelText('Screenshots', { selector: 'input' });
  const clickSpy = vi.spyOn(input, 'click');
  const dropzone = screen.getByRole('button', {
    name: 'Up to 3 PNG, JPEG or WebP images, 5 MiB each.',
  });
  fireEvent.click(dropzone);
  expect(clickSpy).toHaveBeenCalledOnce();
  const dropped = new File(['png'], 'dropped.png', { type: 'image/png' });
  fireEvent.drop(dropzone, { dataTransfer: { files: [dropped] } });
  expect(
    await screen.findByRole('button', { name: 'Remove screenshot: dropped.png' }),
  ).toBeEnabled();
  expect(screen.getByText('dropped.png')).toBeVisible();
  expect(fetcher).toHaveBeenCalledOnce();
});

test.each([true, false])(
  'when navigating during screenshot removal, the deleted file stays removed on return (early return %s)',
  async (early) => {
    const remote = reads();
    vi.mocked(fetch).mockResolvedValueOnce(uploadResponse());
    const { port } = await setup();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof port.removeUpload>>>();
    vi.mocked(port.removeUpload).mockReturnValueOnce(pending.promise);
    chooseFile();
    fireEvent.click(await screen.findByRole('button', { name: /^Remove screenshot/ }));
    expect(port.removeUpload).toHaveBeenCalledWith(upload.id);
    fireEvent.click(screen.getByRole('link', { name: 'Back to tickets' }));
    await waitFor(() => expect(remote.list).toHaveBeenCalled());
    const createLink = screen.getByRole('link', { name: 'New ticket' });
    if (early) fireEvent.click(createLink);
    await act(async () => {
      pending.resolve({ ok: true, data: { deleted: true } });
      await pending.promise;
    });
    if (!early) fireEvent.click(createLink);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Submit ticket' })).toBeEnabled(),
    );
    expect(screen.queryByText('screenshot.png')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove screenshot/ })).toBeNull();
  },
);
