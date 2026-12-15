import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { readFileSync } from 'node:fs';
import { useRef, useState } from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest';
import { CreationWorkspace } from '../creation-workspace';
import { useCreationDraft } from '../use-creation-draft';
import { useMediaDraftCancellation } from '../media-draft';
import { showcaseModelViewFixture } from '../../models/testing';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import type { ImageCapabilities, PlaygroundExample } from '../contract';
const navigation = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('../../../lib/navigation', () => ({
  Link: 'a',
  usePathname: () => '/create',
  useRouter: () => navigation,
}));
vi.hoisted(() => vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example'));
afterAll(() => vi.unstubAllEnvs());
const publication = showcaseModelViewFixture('imageEdit');
const [item] = publication.showcase;
const model = {
  id: publication.modelId,
  slug: publication.slug,
  name: publication.name,
  locale: 'en',
  documentId: publication.id,
  versionId: publication.revision,
};
const capabilities: ImageCapabilities = {
  kind: 'image',
  modelId: model.id,
  text: true,
  references: 3,
  minPrompt: 1,
  maxPrompt: 20000,
  specifications: [{ resolution: '2K', aspectRatios: ['16:9'] }],
};
const examples: PlaygroundExample[] = ['A', 'B'].map((key) => ({
  key,
  title: `Artwork ${key}`,
  prompt: '',
  showcase: {
    ...item,
    key: key.toLowerCase(),
    title: `Artwork ${key}`,
  },
}));
const bytes = readFileSync('src/modules/models/testing/showcase/reference.png');
const configured = vi.fn();
let download: ReturnType<typeof Promise.withResolvers<Response>>;
let signal: AbortSignal | undefined;
let application: Promise<boolean> | undefined;
function imageResponse() {
  return new Response(bytes, {
    headers: { 'Content-Type': 'image/png', 'Content-Length': String(bytes.length) },
  });
}
function Harness({ available = true }: { available?: boolean }) {
  const [prompt, setPrompt] = useState('Private original prompt');
  const [tab, setTab] = useState('generations');
  const input = useRef<HTMLTextAreaElement>(null);
  const cancel = useMediaDraftCancellation(() => {});
  const draft = useCreationDraft({
    model,
    kind: 'image',
    enabled: true,
    identity: null,
    prompt,
    setPrompt,
    setPreset: () => {},
    skipped: false,
    setSkipped: () => {},
    input,
    cancel,
    onPrepared: configured,
  });
  return (
    <>
      <textarea
        ref={input}
        aria-label="Left prompt"
        value={prompt}
        onChange={(event) => {
          draft.edit();
          setPrompt(event.target.value);
        }}
      />
      {draft.undo && <button onClick={draft.restore}>Undo recipe</button>}
      <CreationWorkspace
        showExample={false}
        standalone={false}
        restoring={false}
        configuration={null}
        locked={false}
        examples={examples}
        kind="image"
        modelName="Model"
        model={model}
        capabilities={available ? capabilities : undefined}
        prompt={input}
        onApply={(example) => {
          application = draft.apply(example);
          return application;
        }}
        cancelApply={draft.cancel}
        preparing={draft.preparing}
        tab={tab}
        onTab={setTab}
        scope={null}
      >
        {null}
      </CreationWorkspace>
    </>
  );
}
beforeEach(() => {
  configured.mockClear();
  navigation.refresh.mockClear();
  download = Promise.withResolvers<Response>();
  signal = undefined;
  application = undefined;
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 16, height: 12, close: vi.fn() })),
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      if (url.startsWith('/api/creation/showcase?')) {
        const selected = examples[0].showcase;
        if (!selected) throw new Error('Missing fixture artwork');
        const { assets, ...showcase } = selected;
        return Promise.resolve(
          Response.json({
            modelId: model.id,
            modelDocumentId: model.documentId,
            modelVersionId: model.versionId,
            showcase: { ...showcase, provenance: showcase.provenance ?? {} },
            media: assets,
            capabilities,
            rates: [],
            availability: { state: 'ready', reason: null },
          }),
        );
      }
      signal = init?.signal ?? undefined;
      return download.promise;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());
function gallery(available = true) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{ ...playgroundMessages('en'), creation: creationMessages }}
    >
      <Harness available={available} />
    </NextIntlClientProvider>
  );
}
function renderGallery() {
  return render(gallery());
}
async function begin() {
  fireEvent.click(screen.getAllByRole('button', { name: creationMessages.useTemplate })[0]);
  await waitFor(() => expect(signal).toBeDefined());
}
test('switching to preview B cancels A preparation and its late IO cannot change the draft, close B or steal focus', async () => {
  renderGallery();
  await begin();
  fireEvent.click(screen.getByRole('button', { name: 'Artwork B' }));
  const dialog = screen.getByRole('dialog', { name: 'Artwork B' });
  const close = within(dialog).getByRole('button', { name: 'Close' });
  close.focus();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    download.resolve(imageResponse());
    await application;
  });
  expect(configured).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Left prompt', hidden: true })).toHaveValue(
    'Private original prompt',
  );
  expect(screen.getByRole('dialog', { name: 'Artwork B' })).toBe(dialog);
  expect(close).toHaveFocus();
  expect(screen.queryByRole('button', { name: 'Undo recipe', hidden: true })).toBeNull();
});
test('closing a switched preview does not let a canceled card application steal focus from B', async () => {
  renderGallery();
  await begin();
  const trigger = screen.getByRole('button', { name: 'Artwork B' });
  fireEvent.click(trigger);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(trigger).toHaveFocus());
  await act(async () => {
    download.resolve(imageResponse());
    await application;
  });
  expect(trigger).toHaveFocus();
  expect(configured).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Left prompt' })).toHaveValue(
    'Private original prompt',
  );
});
test('a normal application still focuses the new draft, supports undo and can apply again after close', async () => {
  const rendered = renderGallery();
  const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
  fireEvent.click(screen.getByRole('button', { name: 'Artwork A' }));
  fireEvent.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: creationMessages.useTemplate }),
  );
  await waitFor(() => expect(signal).toBeDefined());
  rendered.rerender(gallery());
  expect(signal).toMatchObject({ aborted: false });
  await act(async () => {
    download.resolve(imageResponse());
    await application;
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const input = screen.getByRole('textbox', { name: 'Left prompt' });
  expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
  expect(input).toHaveValue(item.recipe?.prompt);
  expect(input).toHaveFocus();
  expect(configured).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Undo recipe' }));
  expect(input).toHaveValue('Private original prompt');
  fireEvent.click(screen.getByRole('button', { name: 'Artwork B' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
  download = Promise.withResolvers<Response>();
  signal = undefined;
  await begin();
  await act(async () => {
    download.resolve(imageResponse());
    await application;
  });
  await waitFor(() => expect(configured).toHaveBeenCalledTimes(2));
  expect(input).toHaveValue(item.recipe?.prompt);
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method !== 'POST')).toBe(true);
});

test('an explicit refresh cancels preparing IO and late completion leaves the private draft intact', async () => {
  const rendered = renderGallery();
  await begin();
  fireEvent.click(screen.getByRole('button', { name: 'Artwork B' }));
  rendered.rerender(gallery(false));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Try again' }));
  expect(navigation.refresh).toHaveBeenCalledOnce();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    download.resolve(imageResponse());
    await application;
  });
  expect(configured).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Left prompt' })).toHaveValue(
    'Private original prompt',
  );
  expect(screen.queryByRole('dialog')).toBeNull();
  rendered.rerender(gallery());
  download = Promise.withResolvers<Response>();
  signal = undefined;
  await begin();
  expect(signal).toMatchObject({ aborted: false });
  await act(async () => {
    download.resolve(imageResponse());
    await application;
  });
  expect(configured).toHaveBeenCalledOnce();
  expect(screen.getByRole('textbox', { name: 'Left prompt' })).toHaveValue(item.recipe?.prompt);
});

test('switching to private history aborts gallery preparation and late IO cannot replace the private draft', async () => {
  renderGallery();
  await begin();
  fireEvent.click(screen.getByRole('tab', { name: creationMessages.myCreations }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Artwork A' })).toBeNull());
  expect.soft(signal?.aborted).toBe(true);
  await act(async () => {
    download.resolve(imageResponse());
    await application;
  });
  expect.soft(configured).not.toHaveBeenCalled();
  expect
    .soft(screen.getByRole('textbox', { name: 'Left prompt' }))
    .toHaveValue('Private original prompt');
  expect(screen.queryByRole('button', { name: 'Undo recipe' })).toBeNull();
});

test('editing the private draft prevents canceled card application from stealing focus to an old preview', async () => {
  renderGallery();
  const trigger = screen.getByRole('button', { name: 'Artwork B' });
  fireEvent.click(trigger);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(trigger).toHaveFocus());
  await begin();
  const input = screen.getByRole('textbox', { name: 'Left prompt' });
  input.focus();
  fireEvent.change(input, { target: { value: 'My newer private prompt' } });
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    download.resolve(imageResponse());
    await application;
  });
  expect(input).toHaveFocus();
  expect(input).toHaveValue('My newer private prompt');
  expect(configured).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Undo recipe' })).toBeNull();
});
