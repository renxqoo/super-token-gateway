import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { remixShowcaseFixture } from '../../models/testing';
import type { VisualCapabilities, PlaygroundExample } from '../contract';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { ImagePlayground } from '../image-playground';
const authentication = vi.hoisted(() => ({ user: { id: '42', issuer: 'https://core.example' } }));
vi.mock('../../auth', () => ({
  useAuth: () => ({ user: authentication.user, status: 'authenticated', revision: 0 }),
  getAuthReturnTo: (value: string) => value,
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/en/create',
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));
const messages = {
  ...playgroundMessages('en'),
  creation: creationMessages,
  mediaStudio: { state: { submitting: 'Submitting', success: 'Completed' } },
  console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
  studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
};
const model = {
  id: 'nano-banana-pro',
  slug: 'nano-banana-pro',
  name: 'Nano',
  locale: 'en',
  documentId: '00000000-0000-4000-8000-000000000001',
  versionId: '00000000-0000-4000-8000-000000000002',
};
const imageCapabilities = {
  kind: 'image' as const,
  modelId: model.id,
  text: true,
  references: 3,
  specifications: [
    { resolution: '1K', aspectRatios: ['1:1', '16:9'] },
    { resolution: '2K', aspectRatios: ['1:1', '16:9'] },
  ],
  minPrompt: 1,
  maxPrompt: 1000,
};
const example = {
  key: 'portrait',
  title: 'Published portrait',
  prompt: 'A silver portrait',
  url: 'https://cms.example/portrait.png',
  description: 'Published description',
  settings: { resolution: '2K', aspectRatio: '16:9' },
  showcase: remixShowcaseFixture(
    {
      operation: 'image.generate',
      prompt: 'A silver portrait',
      settings: { resolution: '2K', aspectRatio: '16:9' },
      references: [],
    },
    { title: 'Published portrait' },
  ),
};
let activeExample: PlaygroundExample = example;
let activeCapabilities: VisualCapabilities = imageCapabilities;
function manifestResponse() {
  if (!activeExample.showcase) throw new Error('Missing fixture artwork');
  const { assets, ...showcase } = activeExample.showcase;
  return Response.json({
    modelDocumentId: model.documentId,
    modelVersionId: model.versionId,
    modelId: model.id,
    showcase: { ...showcase, provenance: showcase.provenance ?? {} },
    media: assets,
    capabilities: activeCapabilities,
    rates: [],
    availability: { state: 'ready', reason: null },
  });
}
function mockExecution(handler: typeof fetch) {
  vi.mocked(fetch).mockImplementation((input, init) =>
    (input instanceof Request ? input.url : input.toString()).includes('/api/creation/showcase?')
      ? Promise.resolve(manifestResponse())
      : handler(input, init),
  );
}
let posts: Record<string, unknown>[];
let uploads: string[];
let upload: ReturnType<typeof Promise.withResolvers<Response>>;
let uploadSignal: AbortSignal | undefined;
const file = (name: string) => new File(['PNG'], name, { type: 'image/png' });
function reference(name: string) {
  return {
    url: `https://tempfile.redpandaai.co/${name}.png`,
    mime_type: 'image/png',
    size_bytes: 100,
    width: 1,
    height: 1,
    receipt: 'receipt',
    proof: 'proof',
    expires_at: Math.floor(Date.now() / 1000) + 60,
    role: 'reference',
  };
}
beforeEach(() => {
  sessionStorage.clear();
  authentication.user = { id: '42', issuer: 'https://core.example' };
  activeExample = example;
  activeCapabilities = imageCapabilities;
  posts = [];
  uploads = [];
  upload = Promise.withResolvers<Response>();
  uploadSignal = undefined;
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 1, height: 1, close: vi.fn() })),
  );
  let index = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: () => `blob:creation-${++index}`,
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string, init?: RequestInit) => {
      if (input.includes('/api/creation/showcase?')) return Promise.resolve(manifestResponse());
      if (input.endsWith('/references')) {
        const form = init?.body;
        if (!(form instanceof FormData)) throw new Error('Missing multipart');
        const selected = form.get('reference');
        if (!(selected instanceof File)) throw new Error('Missing file');
        uploads.push(selected.name);
        if (uploads.length === 1) {
          uploadSignal = init?.signal ?? undefined;
          return upload.promise;
        }
        return Promise.resolve(Response.json({ reference: reference('second') }));
      }
      if (init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Missing generation JSON');
        posts.push(JSON.parse(init.body));
        return Promise.resolve(
          Response.json({
            items: ['one', 'two'].map((data) => ({
              type: 'image',
              mime_type: 'image/png',
              data: btoa(data),
            })),
          }),
        );
      }
      return Promise.resolve(Response.json({ model: model.id, supports_last_frame: true }));
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
function image() {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <ImagePlayground
        presentation="creation"
        model={model}
        capabilities={imageCapabilities}
        examples={[example]}
        renderNavigation={(locked) => <button disabled={locked}>Change model</button>}
      />
    </NextIntlClientProvider>
  );
}
async function previewAndApply() {
  fireEvent.click(screen.getByRole('button', { name: 'Published portrait' }));
  const preview = await screen.findByRole('dialog');
  expect(within(preview).getByText('Published description')).toBeVisible();
  fireEvent.click(within(preview).getByRole('button', { name: 'Make something like this' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}
test('creation previews and applies a complete template without generating; Undo restores the previous draft and manual edits invalidate it', async () => {
  render(image());
  const prompt = screen.getByRole('textbox', { name: 'Prompt' });
  fireEvent.change(prompt, { target: { value: 'My original draft' } });
  fireEvent.click(screen.getByRole('radio', { name: 'Image to image' }));
  fireEvent.change(screen.getByLabelText('Reference Images', { selector: 'input' }), {
    target: { files: [file('first.png'), file('second.png')] },
  });
  await screen.findByAltText('second.png');
  await previewAndApply();
  expect(prompt).toHaveValue('A silver portrait');
  expect(prompt).toHaveFocus();
  expect(screen.getByRole('combobox', { name: 'Resolution' })).toHaveValue('2K');
  expect(screen.getByRole('combobox', { name: 'Aspect Ratio' })).toHaveTextContent('16:9');
  expect(
    screen.queryByText('Some example settings are unavailable for this operation.'),
  ).toBeNull();
  expect(posts).toHaveLength(0);
  expect(uploads).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Undo recipe' }));
  expect(prompt).toHaveValue('My original draft');
  expect(screen.getByRole('radio', { name: 'Image to image' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  expect(screen.getByRole('combobox', { name: 'Resolution' })).toHaveValue('1K');
  const references = screen.getAllByAltText(/first.png|second.png/);
  expect(references.map((item) => item.getAttribute('alt'))).toEqual(['first.png', 'second.png']);
  await previewAndApply();
  await userEvent.click(screen.getByRole('combobox', { name: 'Aspect Ratio' }));
  await userEvent.click(screen.getByRole('option', { name: /^1:1$/ }));
  expect(screen.queryByRole('button', { name: 'Undo recipe' })).not.toBeInTheDocument();
  await previewAndApply();
  fireEvent.click(screen.getByRole('radio', { name: 'Image to image' }));
  expect(screen.queryByRole('button', { name: 'Undo recipe' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('radio', { name: 'Text to image' }));
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await waitFor(() => expect(posts).toHaveLength(1));
  await userEvent.click(screen.getByRole('combobox', { name: 'Aspect Ratio' }));
  await userEvent.click(screen.getByRole('option', { name: /^1:1$/ }));
  const task = screen.getByRole('article', { name: 'My Generations' });
  expect(within(task).getByText('A silver portrait', { exact: true, selector: 'p' })).toBeVisible();
  expect(JSON.parse(String(posts[0].nativeBody))).toMatchObject({
    prompt: 'A silver portrait',
    aspect_ratio: '16:9',
  });
  await previewAndApply();
  fireEvent.change(prompt, { target: { value: 'My new edit' } });
  expect(screen.queryByRole('button', { name: 'Undo recipe' })).toBeNull();
});
test('creation locks before reference upload and edits the next draft without aborting or changing the original task and all outputs', async () => {
  render(image());
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Original task prompt' },
  });
  fireEvent.click(screen.getByRole('radio', { name: 'Image to image' }));
  fireEvent.change(screen.getByLabelText('Reference Images', { selector: 'input' }), {
    target: { files: [file('first.png')] },
  });
  await screen.findByAltText('first.png');
  const generate = screen.getByRole('button', { name: /^Generate/ });
  fireEvent.click(generate);
  const form = generate.closest('form');
  if (!form) throw new Error('Missing form');
  fireEvent.submit(form);
  expect(screen.getByRole('button', { name: /Submitting/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: /Submitting/ })).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByRole('button', { name: 'Change model' })).toBeDisabled();
  await waitFor(() => expect(uploads).toEqual(['first.png']));
  await previewAndApply();
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Next draft' },
  });
  expect(uploadSignal?.aborted).toBe(false);
  await act(async () => {
    upload.resolve(Response.json({ reference: reference('first') }));
    await upload.promise;
  });
  await screen.findAllByRole('link', { name: 'Download' });
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    operation: 'image.edit',
    prompt: 'Original task prompt',
    settings: { resolution: '1K', aspectRatio: '1:1' },
  });
  expect(screen.getAllByRole('link', { name: 'Download' })).toHaveLength(2);
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue('Next draft');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('button', { name: 'Change model' })).toBeEnabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'x'.repeat(1001) },
  });
  const task = screen.getByRole('article', { name: 'My Generations' });
  expect(within(task).queryByRole('alert')).toBeNull();
  const [output] = within(task).getAllByRole('img', { name: 'Original task prompt' });
  fireEvent.load(output);
  fireEvent.click(within(task).getByRole('button', { name: 'Enlarge' }));
  const preview = await screen.findByRole('dialog');
  const previewImage = within(preview).getByRole('img', { name: 'Original task prompt' });
  expect(previewImage).toHaveAttribute('src', output.getAttribute('src'));
  expect(within(preview).queryByText('Original task prompt')).toBeNull();
  expect(within(task).getByText('1K')).toBeVisible();
  expect(within(preview).queryByText('2K')).toBeNull();
});
test('creation keeps an uncertain request locked for original recovery after template edits', async () => {
  mockExecution((_input, init) =>
    init?.method === 'POST'
      ? Promise.reject(new TypeError('Lost response'))
      : Promise.resolve(new Response(null, { status: 404 })),
  );
  render(image());
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Original uncertain task' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await screen.findByRole('button', { name: 'Check original request' });
  await previewAndApply();
  expect(screen.getByRole('button', { name: 'Change model' })).toBeDisabled();
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Check original request' }));
  await screen.findAllByText(
    'The original request is not yet found. Check again; it may still be in transit.',
  );
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});
test.each(['owner', 'unmount'] as const)(
  'creation %s change clears private draft, task, Undo and ignores a late result',
  async (change) => {
    const late = Promise.withResolvers<Response>();
    let signal: AbortSignal | null | undefined;
    mockExecution((_input, init) => {
      if (init?.method === 'POST') {
        ({ signal } = init);
        return late.promise;
      }
      return Promise.resolve(Response.json({}));
    });
    const view = render(image());
    fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
      target: { value: 'Private original draft' },
    });
    await previewAndApply();
    fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
    await waitFor(() => expect(signal).toBeDefined());
    if (change === 'unmount') view.unmount();
    else {
      authentication.user = { id: '99', issuer: 'https://core.example' };
      view.rerender(image());
    }
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      late.resolve(new Response('old private image', { headers: { 'Content-Type': 'image/png' } }));
      await late.promise;
    });
    expect(screen.queryByRole('button', { name: 'Undo recipe' })).toBeNull();
    expect(screen.queryByRole('article', { name: 'My Generations' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Download' })).toBeNull();
    if (change === 'owner') expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue('');
  },
);
test('an old task field error stays in its task card and cannot mark the edited next draft as invalid', async () => {
  const response = Promise.withResolvers<Response>();
  mockExecution((_input, init) =>
    init?.method === 'POST'
      ? response.promise
      : Promise.resolve(Response.json({ model: model.id })),
  );
  render(image());
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Original failed request' },
  });
  fireEvent.click(screen.getByRole('button', { name: /^Generate/ }));
  await waitFor(() =>
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true),
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
    target: { value: 'Corrected next draft' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Resolution' }), {
    target: { value: '2K' },
  });
  await act(async () => {
    response.resolve(
      new Response(null, { status: 400, headers: { 'X-OneAster-Playground-Field': 'resolution' } }),
    );
    await response.promise;
  });
  const task = screen.getByRole('article', { name: 'My Generations' });
  expect(within(task).getByRole('alert')).toHaveTextContent('Resolution');
  expect(screen.getByRole('combobox', { name: 'Resolution' })).not.toHaveAttribute(
    'aria-invalid',
    'true',
  );
  expect(screen.getByRole('combobox', { name: 'Resolution' })).toHaveValue('2K');
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue('Corrected next draft');
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Forget this task' }));
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
});
test('preview with an empty prompt never clears the current draft', async () => {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ImagePlayground
        presentation="creation"
        model={model}
        capabilities={imageCapabilities}
        examples={[{ ...example, prompt: '', settings: {}, showcase: undefined }]}
      />
    </NextIntlClientProvider>,
  );
  const prompt = screen.getByRole('textbox', { name: 'Prompt' });
  fireEvent.change(prompt, { target: { value: 'Keep my private draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Published portrait' }));
  const dialog = await screen.findByRole('dialog');
  const action = within(dialog).queryByRole('button', { name: 'Make something like this' });
  if (action) fireEvent.click(action);
  expect(prompt).toHaveValue('Keep my private draft');
  expect(posts).toHaveLength(0);
});
