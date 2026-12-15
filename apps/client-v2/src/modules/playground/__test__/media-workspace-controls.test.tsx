import { publishedModelViewFixture } from '../../models/testing';
import { modelPricingFixture } from '../../models/testing/pricing';
import {
  projectPlaygroundModel,
  projectVisualPlayground,
} from '../service/model-projection.server';
import type { ModelCatalogResource } from '../../models/server';
import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import type { ReactNode } from 'react';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { AudioPlayground } from '../audio-playground';
import { ImagePlayground } from '../image-playground';
import { VideoPlayground } from '../video-playground';
import { MediaWorkspace } from '../media-workspace';
import { operations, type AudioCapabilities, type ImageCapabilities } from '../contract';

vi.mock('../../auth', () => ({
  useAuth: () => ({ user: null, status: 'anonymous', revision: 0 }),
  getAuthReturnTo: (value: string) => value,
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => '/en/models/model',
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
const model = { id: 'model', slug: 'model', name: 'Model', locale: 'en' };
const capabilities: ImageCapabilities = {
  kind: 'image',
  modelId: model.id,
  text: true,
  references: 0,
  minPrompt: 1,
  maxPrompt: 1000,
  specifications: [{ resolution: '1K', aspectRatios: ['1:1'] }],
};
const referenceFields = [
  {
    name: 'quality',
    label: 'Published quality',
    type: 'select' as const,
    required: false,
    options: [{ value: 'high', label: 'High' }],
  },
];
function view(children: ReactNode) {
  return (
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...playgroundMessages('en'),
        studio: { loginTitle: 'Sign in', signIn: 'Sign in', unavailable: 'Unavailable' },
        console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
      }}
    >
      {children}
    </NextIntlClientProvider>
  );
}
beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

test.each([false, null, undefined])(
  'published detail fields remain editable when native controls render as %s',
  async (controls) => {
    const onReferenceChange = vi.fn();
    render(
      view(
        <MediaWorkspace
          kind="image"
          model={{ ...model, referenceFields }}
          capabilities={capabilities}
          examples={[]}
          controls={controls}
          options={() => ({ operation: operations.image, files: [], fields: {} })}
          access={{ identity: null, restoring: false, requestSignIn: vi.fn() }}
          onReferenceChange={onReferenceChange}
        />,
      ),
    );
    await userEvent
      .setup()
      .selectOptions(screen.getByRole('combobox', { name: 'Published quality' }), 'high');
    expect(onReferenceChange).toHaveBeenCalledWith('quality', 'high');
    expect(fetch).not.toHaveBeenCalled();
  },
);

function audio(audioCapabilities?: AudioCapabilities) {
  return view(
    <AudioPlayground
      model={{ ...model, referenceFields }}
      examples={[]}
      voices={[]}
      capabilities={audioCapabilities}
    />,
  );
}

test('input JSON and parameter details retain reference choices when audio has no native controls', async () => {
  const user = userEvent.setup();
  render(audio());
  await user.selectOptions(screen.getByRole('combobox', { name: 'Published quality' }), 'high');
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(screen.getByText(/"quality":/)).toHaveTextContent('"quality": "high"');
  await user.click(screen.getByRole('tab', { name: 'Parameter details' }));
  expect(await screen.findByText('high')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Form' }));
  await user.click(screen.getByRole('button', { name: /Reset/ }));
  expect(screen.queryByText('high')).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

test('audio detail preserves published fallback without capabilities and exposes voice controls after recovery', async () => {
  const rendered = render(audio());
  expect(screen.getByRole('combobox', { name: 'Published quality' })).toBeEnabled();
  expect(screen.queryByRole('combobox', { name: 'Voice' })).not.toBeInTheDocument();
  rendered.rerender(audio({ operations: ['speech'], voices: ['alloy', 'echo'] }));
  expect(screen.queryByRole('combobox', { name: 'Published quality' })).not.toBeInTheDocument();
  const voice = screen.getByRole('combobox', { name: 'Voice' });
  await userEvent.setup().selectOptions(voice, 'echo');
  expect(voice).toHaveValue('echo');
  expect(fetch).not.toHaveBeenCalled();
});

test.each(['image', 'video'] as const)(
  '%s model detail exposes recovered native controls before a complete generation configuration exists',
  async (kind) => {
    const detail = (ready: boolean) =>
      view(
        kind === 'image' ? (
          <ImagePlayground
            model={model}
            examples={[]}
            capabilities={ready ? capabilities : undefined}
          />
        ) : (
          <VideoPlayground
            model={model}
            examples={[]}
            capabilities={
              ready
                ? {
                    kind,
                    modelId: model.id,
                    text: true,
                    references: 0,
                    minPrompt: 1,
                    maxPrompt: 1000,
                    specifications: [{ resolution: '720p', durations: [5] }],
                    aspectRatios: ['16:9'],
                    cameraFixed: false,
                    generateAudio: false,
                  }
                : undefined
            }
          />
        ),
      );
    const rendered = render(detail(false));
    fireEvent.change(screen.getByRole('textbox', { name: 'Prompt' }), {
      target: { value: 'Keep this model detail draft' },
    });
    rendered.rerender(detail(true));
    const user = userEvent.setup();
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Resolution' }),
      kind === 'image' ? '1K' : '720p',
    );
    expect(screen.getByRole('combobox', { name: 'Aspect Ratio' })).toHaveValue('');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Aspect Ratio' }),
      kind === 'image' ? '1:1' : '16:9',
    );
    if (kind === 'video')
      await user.selectOptions(screen.getByRole('combobox', { name: 'Duration' }), '5');
    expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue(
      'Keep this model detail draft',
    );
    expect(fetch).not.toHaveBeenCalled();
  },
);

function videoPreview(catalog: ModelCatalogResource) {
  const published = publishedModelViewFixture();
  published.modelKind = 'video';
  published.modelId = 'provider/video';
  published.requestExamples = [];
  published.inputModalities = ['text', 'image'];
  published.outputModalities = ['video'];
  if (published.documentation) published.documentation.playground.fields = [];
  const { capabilities: active, ...props } = projectVisualPlayground(
    'video',
    projectPlaygroundModel(published, catalog, 'en'),
    {
      resolution: 'Resolution',
      aspectRatio: 'Aspect Ratio',
      durationInSeconds: 'Duration in seconds',
    },
  );
  if (catalog.status === 'unavailable') expect(props.model.availability).toBe('unknown');
  else if (catalog.detail?.modelName === published.modelId) {
    expect(active).toMatchObject({ modelId: 'provider/video', references: 50 });
    expect(props.model.availability).toBeUndefined();
  } else {
    expect(active).toBeUndefined();
    expect(props.model.availability).toBe('unavailable');
  }
  return view(
    <VideoPlayground {...props} capabilities={active?.kind === 'video' ? active : undefined} />,
  );
}

function referenceCatalog(modelName = 'provider/video'): ModelCatalogResource {
  return {
    status: 'available',
    detail: modelPricingFixture({
      modelName,
      kind: 'video',
      available: true,
      rows: [],
      textQuote: null,
      mediaGeneration: {
        modelId: modelName,
        kind: 'video',
        text: true,
        references: 50,
        minPrompt: 0,
        maxPrompt: 20000,
        specifications: [
          { resolution: '480p', durations: [2, 4, 45] },
          { resolution: '1080p', durations: [4, 45] },
        ],
        aspectRatios: ['16:9', '9:16'],
        cameraFixed: false,
        generateAudio: true,
        supportsLastFrame: true,
      },
    }),
  };
}

test('the exact Core model supplies video modes, duration, audio and resolution without any CMS example', async () => {
  render(videoPreview(referenceCatalog()));
  const user = userEvent.setup();
  await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'A quiet sea');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Duration' }), '45');
  await user.click(screen.getByRole('button', { name: '1080p' }));
  await user.click(screen.getByRole('button', { name: '9:16' }));
  await user.click(screen.getByRole('checkbox', { name: 'Generate audio' }));
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeEnabled();
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"durationSeconds":/).textContent ?? '')).toMatchObject({
    prompt: 'A quiet sea',
    operation: 'video.text-to-video',
    settings: {
      durationSeconds: 45,
      resolution: '1080p',
      aspectRatio: '9:16',
      generateAudio: true,
    },
  });
  await user.click(screen.getByRole('button', { name: 'Form' }));
  await user.click(screen.getByRole('button', { name: 'First & Last Frame' }));
  expect(screen.getByRole('group', { name: 'Start Image' })).toBeVisible();
  expect(screen.getByRole('group', { name: 'End Frame' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: /Reset/ }));
  expect(screen.getByRole('combobox', { name: 'Operation' })).toHaveValue('video.text-to-video');
  expect(screen.getByRole('checkbox', { name: 'Generate audio' })).not.toBeChecked();
  expect(fetch).not.toHaveBeenCalled();
});
test('a catalog read failure offers a retry without losing the prompt or using a different model', async () => {
  const user = userEvent.setup();
  const rendered = render(videoPreview({ status: 'unavailable' }));
  await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'Keep this');
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  expect(refresh).toHaveBeenCalled();
  rendered.rerender(videoPreview(referenceCatalog('other/video')));
  expect(screen.queryByRole('combobox', { name: 'Resolution' })).not.toBeInTheDocument();
  rendered.rerender(videoPreview(referenceCatalog()));
  expect(screen.getByRole('textbox', { name: 'Prompt' })).toHaveValue('Keep this');
  expect(screen.getByRole('checkbox', { name: 'Generate audio' })).toBeEnabled();
  expect(fetch).not.toHaveBeenCalled();
});

test('an image reference draft follows the resolution whitelist without exposing generation', async () => {
  const preview = {
    ...capabilities,
    specifications: [
      { resolution: '1K', aspectRatios: ['1:1'] },
      { resolution: '2K', aspectRatios: ['9:16'] },
    ],
  };
  render(
    view(
      <ImagePlayground
        model={{ ...model, availability: 'unavailable', referenceVisual: preview }}
        examples={[]}
      />,
    ),
  );
  const user = userEvent.setup();
  await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'A red kite');
  await user.click(screen.getByRole('button', { name: '2K' }));
  const aspect = screen.getByRole('combobox', { name: 'Aspect Ratio' });
  expect(aspect).toHaveValue('');
  await user.selectOptions(aspect, '9:16');
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"aspectRatio":/).textContent ?? '').settings).toEqual({
    resolution: '2K',
    aspectRatio: '9:16',
  });
  expect(fetch).not.toHaveBeenCalled();
});

test('video details show frame drop targets before switching modes and a staged start frame changes the draft to image-to-video', async () => {
  render(videoPreview(referenceCatalog()));
  const user = userEvent.setup();
  const target = screen.getByRole('group', { name: 'Start Image' });
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 4, height: 8, close: vi.fn() })),
  );
  fireEvent.drop(target, {
    dataTransfer: { files: [new File(['ok'], 'frame.png', { type: 'image/png' })] },
  });
  await screen.findByAltText('frame.png');
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"video.image-to-video"/).textContent ?? '')).toMatchObject({
    files: [{ name: 'frame.png' }],
  });
  expect(fetch).not.toHaveBeenCalled();
});
