import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { publishedModelViewFixture } from '../../models/testing';
import { AudioPlayground } from '../audio-playground';
import { ImagePlayground } from '../image-playground';
import {
  projectPlaygroundModel,
  projectVisualPlayground,
} from '../service/model-projection.server';
import { renderWithPlaygroundQuery as render } from '../testing/query-provider';

vi.mock('../../auth', () => ({
  useAuth: () => ({ user: null, status: 'anonymous', revision: 0 }),
  getAuthReturnTo: (value: string) => value,
}));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh }),
  usePathname: () => '/models/example',
}));

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn());
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

function publication(kind: 'image' | 'audio', tasks: string[], unavailable = false) {
  const model = publishedModelViewFixture();
  model.modelKind = kind;
  model.modelId = 'provider/example';
  model.requestExamples = [];
  model.tasks = tasks;
  model.inputModalities = kind === 'image' ? ['text', 'image'] : ['text'];
  model.outputModalities = [kind];
  if (model.documentation) model.documentation.playground.fields = [];
  return projectPlaygroundModel(
    model,
    unavailable ? { status: 'unavailable' } : { status: 'available', detail: null },
    'en',
  );
}

function display(element: React.ReactNode) {
  return render(
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...playgroundMessages('en'),
        studio: { unavailable: 'Unavailable', loginTitle: 'Sign in', signIn: 'Sign in' },
        console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
      }}
    >
      {element}
    </NextIntlClientProvider>,
  );
}
function audio(task: string, failed = false) {
  const { identity } = publication('audio', [task], failed);
  display(
    <AudioPlayground
      model={{ ...identity, availability: 'unavailable' }}
      voices={[]}
      examples={[
        {
          key: 'preview',
          title: 'Published excerpt',
          description: '',
          prompt: '',
          url: 'https://cms.example/audio.mp3',
        },
      ]}
    />,
  );
}

test('a speech sample with an empty description still shows its published title under the waveform', () => {
  audio('speech-generation');
  expect(screen.getByText('Published excerpt')).toBeVisible();
});

test.each(['speech-generation', 'music-generation'])(
  'preview-only %s shows its limitation without a generation action',
  (task) => {
    audio(task);
    expect(screen.getByText(/Preview only\./)).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Generate/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play sample' })).toBeEnabled();
  },
);

test('speech without Core still supports editing the voice and instructions locally, and the sample never becomes output', async () => {
  audio('speech-generation');
  const user = userEvent.setup();
  expect(screen.getByLabelText('Published excerpt')).toHaveAttribute(
    'src',
    'https://cms.example/audio.mp3',
  );
  await user.type(screen.getByRole('textbox', { name: 'Text' }), 'Hello');
  await user.type(screen.getByRole('textbox', { name: 'Voice' }), 'Quiet');
  await user.type(screen.getByRole('textbox', { name: 'Style Instruction' }), 'Speak gently');
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"instructions":/).textContent ?? '')).toMatchObject({
    operation: 'audio.speech',
    prompt: 'Hello',
    settings: { voice: 'Quiet', instructions: 'Speak gently' },
  });
  await user.click(screen.getByRole('button', { name: 'Output JSON' }));
  expect(screen.getByText('[]')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Form' }));
  expect(screen.queryByRole('button', { name: /^Generate/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /Reset/ }));
  expect(screen.getByRole('textbox', { name: 'Voice' })).toHaveValue('');
  expect(fetch).not.toHaveBeenCalled();
});
test('music without Core retains the published task and local song fields without inventing a version', async () => {
  audio('music-generation');
  const user = userEvent.setup();
  await user.type(screen.getByRole('textbox', { name: 'Music style' }), 'Jazz');
  await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Rain');
  await user.click(screen.getByRole('switch', { name: 'Instrumental' }));
  expect(screen.queryByRole('combobox', { name: 'Music version' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  const json = JSON.parse(screen.getByText(/"instrumental":/).textContent ?? '');
  expect(json.operation).toBe('audio.music');
  expect(json.settings).toMatchObject({ style: 'Jazz', title: 'Rain', instrumental: true });
  expect(json.settings).not.toHaveProperty('musicVersion');
  expect(fetch).not.toHaveBeenCalled();
});
test('audio catalog failures expose a separate retry without unlocking submission', async () => {
  audio('speech-generation', true);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }));
  expect(refresh).toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
test('published image editing without a Core entry can stage a local file and never infers resolution options', async () => {
  const projection = publication('image', ['image-generation', 'image-editing']);
  const { capabilities, ...props } = projectVisualPlayground('image', projection, {
    resolution: 'Resolution',
    aspectRatio: 'Aspect Ratio',
    durationInSeconds: 'Duration',
  });
  expect(capabilities).toBeUndefined();
  display(<ImagePlayground {...props} />);
  const user = userEvent.setup();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Operation' }), 'image.edit');
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 4, height: 2, close: vi.fn() })),
  );
  fireEvent.change(screen.getByLabelText('Reference Images', { selector: 'input' }), {
    target: { files: [new File(['PNG'], 'detail.png', { type: 'image/png' })] },
  });
  await screen.findByAltText('detail.png');
  expect(screen.queryByRole('combobox', { name: 'Resolution' })).not.toBeInTheDocument();
  await user.type(screen.getByRole('textbox', { name: 'Prompt' }), 'A boat');
  expect(screen.getByRole('button', { name: /^Generate/ })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"files":/).textContent ?? '')).toMatchObject({
    operation: 'image.edit',
    files: [{ name: 'detail.png' }],
    settings: {},
  });
  await user.click(screen.getByRole('button', { name: 'Form' }));
  await user.click(screen.getByRole('button', { name: /Reset/ }));
  expect(screen.getByRole('combobox', { name: 'Operation' })).toHaveValue('image.generate');
  expect(screen.queryByAltText('detail.png')).not.toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

test('switching from the waveform preview to JSON stops the sample, and playback speed stays local', async () => {
  audio('speech-generation');
  const user = userEvent.setup();
  const sample = screen.getByLabelText<HTMLAudioElement>('Published excerpt');
  const pause = vi.spyOn(sample, 'pause');
  await user.selectOptions(screen.getByRole('combobox', { name: 'Playback speed' }), '1.5');
  expect(sample.playbackRate).toBe(1.5);
  Object.defineProperty(sample, 'duration', { value: 8 });
  fireEvent.durationChange(sample);
  fireEvent.change(screen.getByRole('slider', { name: 'Playback position' }), {
    target: { value: '4' },
  });
  expect(sample.currentTime).toBe(4);
  fireEvent.play(sample);
  expect(screen.getByRole('button', { name: 'Pause sample' })).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(screen.getByText(/"audio.speech"/).textContent).not.toContain('1.5');
  await user.click(screen.getByRole('button', { name: 'Output JSON' }));
  expect(pause).toHaveBeenCalled();
  expect(screen.getByText('[]')).toBeVisible();
});

test('audio metadata loaded before hydration must not leave the seek control disabled at zero', () => {
  const loaded = vi.spyOn(HTMLMediaElement.prototype, 'duration', 'get').mockReturnValue(8);
  try {
    audio('speech-generation');
    const position = screen.getByRole('slider', { name: 'Playback position' });
    expect(position).toBeEnabled();
    expect(position).toHaveAttribute('max', '8');
  } finally {
    loaded.mockRestore();
  }
});

test('music drafts describe a track instead of asking for speech text', async () => {
  audio('music-generation');
  const user = userEvent.setup();
  const prompt = screen.getByRole('textbox', { name: 'Prompt' });
  expect(prompt).toHaveAttribute('placeholder', 'Describe the music you want to create…');
  await user.type(prompt, 'Strings under a quiet piano');
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"audio.music"/).textContent ?? '').prompt).toBe(
    'Strings under a quiet piano',
  );
});
test.each(['transcribe', 'translate'] as const)(
  '%s offers a recording without asking for unused speech text',
  (operation) => {
    const { identity } = publication('audio', ['speech-recognition']);
    display(
      <AudioPlayground
        model={identity}
        voices={[]}
        capabilities={{ operations: [operation] }}
        examples={[]}
      />,
    );
    expect(screen.getByLabelText('Audio file')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Text' })).not.toBeInTheDocument();
  },
);

test('speech details show emotion controls that populate the editable style instruction, without adding unsupported fields', async () => {
  audio('speech-generation');
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Calm' }));
  expect(screen.getByRole('textbox', { name: 'Style Instruction' })).toHaveValue('Calm');
  await user.click(screen.getByRole('button', { name: 'Input JSON' }));
  expect(JSON.parse(screen.getByText(/"audio.speech"/).textContent ?? '').settings).toMatchObject({
    instructions: 'Calm',
  });
  expect(fetch).not.toHaveBeenCalled();
});
