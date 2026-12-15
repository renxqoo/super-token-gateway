import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ImagePlayground } from '../image-playground';
import { VideoPlayground } from '../video-playground';

const authentication = vi.hoisted(() => ({ user: { id: '42', issuer: 'https://core.example' } }));
vi.mock('../../auth', () => ({
  useAuth: () => ({ user: authentication.user, status: 'authenticated', revision: 0 }),
  getAuthReturnTo: (value: string) => value,
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/en/models/nano',
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
const messages = {
  ...playgroundMessages('en'),
  studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
  console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
};
const model = { id: 'nano-banana-pro', slug: 'nano-banana-pro', name: 'Nano', locale: 'en' };
const imageCapabilities = {
  kind: 'image' as const,
  modelId: model.id,
  text: true,
  references: 3,
  specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
  minPrompt: 1,
  maxPrompt: 1000,
};
const close = vi.fn();
const revokeObjectURL = vi.fn();
const file = (name: string) => new File(['PNG'], name, { type: 'image/png' });
let upload: ReturnType<typeof Promise.withResolvers<Response>>;
let uploadSignal: AbortSignal | undefined;
let uploads: { name: string; role: string }[];
let posts: Record<string, unknown>[];
function reference(name: string, role = 'reference') {
  return {
    url: `https://tempfile.redpandaai.co/${name}.png`,
    mime_type: 'image/png',
    size_bytes: 100,
    width: 1,
    height: 1,
    receipt: 'receipt',
    proof: 'proof',
    expires_at: Math.floor(Date.now() / 1000) + 60,
    role,
  };
}
beforeEach(() => {
  sessionStorage.clear();
  authentication.user = { id: '42', issuer: 'https://core.example' };
  uploads = [];
  posts = [];
  upload = Promise.withResolvers<Response>();
  uploadSignal = undefined;
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 1, height: 1, close })),
  );
  let index = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, { createObjectURL: () => `blob:reference-${++index}`, revokeObjectURL }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      if (input.endsWith('/references')) {
        const form = init?.body;
        if (!(form instanceof FormData)) throw new Error('Missing reference multipart');
        const selected = form.get('reference');
        if (!(selected instanceof File)) throw new Error('Missing reference file');
        const raw = form.get('payload');
        if (typeof raw !== 'string') throw new Error('Missing reference payload');
        const payload = JSON.parse(raw);
        uploads.push({ name: selected.name, role: payload.role });
        if (uploads.length === 1) {
          uploadSignal = init?.signal ?? undefined;
          return upload.promise;
        }
        return Promise.resolve(
          Response.json({ reference: reference(selected.name.replace('.png', ''), payload.role) }),
        );
      }
      if (init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Missing generation JSON');
        posts.push(JSON.parse(init.body));
        return Promise.resolve(
          new Response('new image', { headers: { 'Content-Type': 'image/png' } }),
        );
      }
      return Promise.resolve(
        Response.json({ model: 'runway', supports_last_frame: true, audio_operations: [] }),
      );
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
function image(id = model.id) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <ImagePlayground examples={[]} model={{ ...model, id }} capabilities={imageCapabilities} />
    </NextIntlClientProvider>
  );
}
async function beginImage() {
  const view = render(image());
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Use current references' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Operation' }), {
    target: { value: 'image.edit' },
  });
  fireEvent.change(screen.getByLabelText('Reference Images', { selector: 'input' }), {
    target: { files: [file('first.png'), file('second.png')] },
  });
  await screen.findByAltText('second.png');
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await waitFor(() => expect(uploads).toHaveLength(1));
  return view;
}
async function finishOldUpload(role = 'reference') {
  await act(async () => {
    upload.resolve(Response.json({ reference: reference('old', role) }));
    await upload.promise;
  });
}

test.each([
  'replace',
  'remove',
  'move',
  'select-dialog',
  'drop',
  'paste',
  'reset',
  'mode',
  'prompt',
  'setting',
] as const)(
  'editing %s while reference upload ignores abort prevents the old generation POST',
  async (edit) => {
    await beginImage();
    const late = Promise.withResolvers<ImageBitmap>();
    if (edit === 'replace' || edit === 'drop' || edit === 'paste')
      vi.mocked(createImageBitmap).mockReturnValueOnce(late.promise);
    if (edit === 'replace')
      fireEvent.change(screen.getByLabelText('Replace first.png', { selector: 'input' }), {
        target: { files: [file('new.png')] },
      });
    if (edit === 'remove')
      fireEvent.click(screen.getByRole('button', { name: 'Remove first.png' }));
    if (edit === 'move')
      fireEvent.click(screen.getByRole('button', { name: 'Move second.png earlier' }));
    if (edit === 'select-dialog')
      fireEvent.click(screen.getByLabelText('Replace first.png', { selector: 'input' }));
    if (edit === 'drop')
      fireEvent.drop(screen.getByRole('group', { name: 'Reference Images' }), {
        dataTransfer: { files: [file('new.png')] },
      });
    if (edit === 'paste')
      fireEvent.paste(screen.getByRole('group', { name: 'Reference Images' }), {
        clipboardData: { files: [file('new.png')] },
      });
    if (edit === 'reset') fireEvent.click(screen.getByRole('button', { name: 'Reset form' }));
    if (edit === 'mode')
      fireEvent.change(screen.getByRole('combobox', { name: 'Operation' }), {
        target: { value: 'image.generate' },
      });
    if (edit === 'prompt')
      fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
        target: { value: 'Updated prompt' },
      });
    if (edit === 'setting')
      fireEvent.change(screen.getByRole('combobox', { name: 'Aspect Ratio' }), {
        target: { value: '1:1' },
      });
    await finishOldUpload();
    expect(posts).toEqual([]);
    expect(uploadSignal?.aborted).toBe(true);
    expect(sessionStorage.length).toBe(0);
    if (edit === 'replace' || edit === 'drop' || edit === 'paste') {
      await act(async () => {
        late.resolve({ width: 1, height: 1, close });
        await late.promise;
      });
      await screen.findByAltText('new.png');
    }
    if (edit === 'reset') {
      expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue('');
      return;
    }
    if (edit === 'mode') return;
    fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
    await waitFor(() => expect(posts).toHaveLength(1));
    let expected = ['first.png', 'second.png'];
    if (edit === 'replace') expected = ['new.png', 'second.png'];
    else if (edit === 'remove') expected = ['second.png'];
    else if (edit === 'move') expected = ['second.png', 'first.png'];
    else if (edit === 'drop' || edit === 'paste') expected.push('new.png');
    expect(uploads.slice(1).map(({ name }) => name)).toEqual(expected);
    expect(posts[0].references).toHaveLength(expected.length);
  },
);

test('swapping video frames cancels the old upload and only an explicit new generation uses current roles', async () => {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <VideoPlayground
        examples={[]}
        model={{ ...model, id: 'runway', slug: 'runway' }}
        capabilities={{
          kind: 'video',
          modelId: 'runway',
          supportsLastFrame: true,
          text: true,
          references: 1,
          aspectRatios: ['16:9'],
          specifications: [{ resolution: '720p', durations: [5] }],
          cameraFixed: false,
          generateAudio: false,
          minPrompt: 0,
          maxPrompt: 1000,
        }}
      />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Operation' }), {
    target: { value: 'video.image-to-video' },
  });
  fireEvent.change(screen.getByLabelText('Start Image', { selector: 'input' }), {
    target: { files: [file('first.png')] },
  });
  await screen.findByAltText('first.png');
  expect(screen.getByRole('button', { name: 'Swap first and last frames' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Last frame (optional)', { selector: 'input' }), {
    target: { files: [file('last.png')] },
  });
  await screen.findByAltText('last.png');
  await waitFor(() => expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await waitFor(() => expect(uploads).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Swap first and last frames' }));
  await finishOldUpload('first_frame');
  expect(posts).toHaveLength(0);
  expect(uploadSignal?.aborted).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(uploads.slice(1)).toEqual([
    { name: 'last.png', role: 'first_frame' },
    { name: 'first.png', role: 'last_frame' },
  ]);
});

test.each(['model', 'owner', 'unmount'] as const)(
  '%s change aborts upload and its ignored late response cannot POST',
  async (change) => {
    const view = await beginImage();
    if (change === 'unmount') view.unmount();
    else {
      if (change === 'owner') authentication.user = { id: '99', issuer: 'https://core.example' };
      view.rerender(image(change === 'model' ? 'another-model' : model.id));
    }
    expect(uploadSignal?.aborted).toBe(true);
    await finishOldUpload();
    expect(posts).toHaveLength(0);
    expect(sessionStorage.length).toBe(0);
  },
);

test('reset during replacement preparation closes the decoded bitmap, clears previews and cannot restore the canceled file', async () => {
  await beginImage();
  const preview = screen.getByAltText('first.png').getAttribute('src');
  const late = Promise.withResolvers<ImageBitmap>();
  vi.mocked(createImageBitmap).mockReturnValueOnce(late.promise);
  fireEvent.change(screen.getByLabelText('Replace first.png', { selector: 'input' }), {
    target: { files: [file('late.png')] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Reset form' }));
  const closeLate = vi.fn();
  await act(async () => {
    late.resolve({ width: 1, height: 1, close: closeLate });
    await late.promise;
  });
  await finishOldUpload();
  expect(screen.queryByAltText('late.png')).toBeNull();
  expect(screen.queryByAltText('first.png')).toBeNull();
  expect(closeLate).toHaveBeenCalledTimes(1);
  expect(revokeObjectURL).toHaveBeenCalledWith(preview);
  expect(posts).toHaveLength(0);
});

test('editing or resetting an accepted task stops local observation but preserves its original UUID for read-only recovery', async () => {
  const { restoreSubmission } = await import('../request-recovery');
  const late = Promise.withResolvers<Response>();
  let reads = 0;
  let intent: string | null = null;
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Missing generation JSON');
        posts.push(JSON.parse(init.body));
        intent = new Headers(init.headers).get('Idempotency-Key');
        return Promise.resolve(
          Response.json({ taskId: 'original_task', proof: 'signed-proof' }, { status: 202 }),
        );
      }
      if (input.includes('video=original_task')) {
        reads++;
        return reads === 1
          ? late.promise
          : Promise.resolve(
              new Response('original video', { headers: { 'Content-Type': 'video/mp4' } }),
            );
      }
      return Promise.resolve(Response.json({}));
    }),
  );
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <VideoPlayground
        examples={[]}
        model={{ ...model, id: 'runway', slug: 'runway' }}
        capabilities={{
          kind: 'video',
          modelId: 'runway',
          supportsLastFrame: true,
          text: true,
          references: 1,
          aspectRatios: ['16:9'],
          specifications: [{ resolution: '720p', durations: [5] }],
          cameraFixed: false,
          generateAudio: false,
          minPrompt: 0,
          maxPrompt: 1000,
        }}
      />
    </NextIntlClientProvider>,
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Original video prompt' },
  });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await waitFor(() => expect(reads).toBe(1));
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Updated draft' },
  });
  expect(restoreSubmission(authentication.user, 'runway')?.intentId).toBe(intent);
  expect(screen.getByRole('button', { name: 'Check original request' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Reset form' }));
  expect(screen.getByRole('button', { name: 'Check original request' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Check original request' }));
  await screen.findByRole('link', { name: 'Download' });
  await act(async () => {
    late.resolve(new Response('late wrong image', { headers: { 'Content-Type': 'image/png' } }));
    await late.promise;
  });
  expect(screen.getAllByRole('link', { name: 'Download' })).toHaveLength(1);
  expect(posts).toHaveLength(1);
  expect(reads).toBe(2);
  expect(restoreSubmission(authentication.user, 'runway')).toBeUndefined();
});
