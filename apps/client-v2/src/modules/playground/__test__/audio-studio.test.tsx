import { NextIntlClientProvider } from 'next-intl';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { creationMessages } from '../../../i18n/testing/creation-messages';
import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { showcaseViewFixture } from '../../models/testing';
import { AudioPlayground } from '../audio-playground';

const publication = vi.hoisted(() => ({ id: 'b958b684-7734-4164-ad8d-b25082406965' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams({ showcase: publication.id }),
}));
vi.mock('../../auth', () => ({
  useAuth: () => ({
    user: { id: '42', issuer: 'https://core.example' },
    status: 'authenticated',
    revision: 0,
  }),
  getAuthReturnTo: (value: string) => value,
}));
vi.mock('../../../lib/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/studio',
  Link: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

function screenView() {
  return render(
    <NextIntlClientProvider
      locale="en"
      messages={{
        ...playgroundMessages('en'),
        creation: creationMessages,
        studio: { unavailable: 'Unavailable', loginTitle: 'Sign in', signIn: 'Sign in' },
        console: { keyPage: { close: 'Close', cancel: 'Cancel' } },
      }}
    >
      <AudioPlayground
        model={{ id: 'speech', name: 'Voice model', slug: 'studio-speech', locale: 'en' }}
        capabilities={{
          operations: ['speech', 'transcribe'],
          maxPrompt: 5000,
          fieldLimits: { instructions: 200 },
          voices: ['first', 'second'],
        }}
        voices={[{ value: 'second', label: 'Documentary' }]}
        examples={[
          {
            key: 'other',
            title: 'Another track',
            prompt: 'Other prompt',
            url: 'https://cms.example/other.mp3',
          },
          {
            key: 'requested',
            title: 'Matching track',
            prompt: 'The chosen prompt',
            url: 'https://cms.example/chosen.mp3',
            showcase: {
              ...showcaseViewFixture({
                key: 'requested',
                title: 'Matching track',
                prompt: 'The chosen prompt',
                description: 'Published audio',
                mediaType: 'audio',
                mediaUrl: 'https://cms.example/chosen.mp3',
                settings: {},
                provenance: { kind: 'model-output', sourceLabel: 'CMS' },
              }),
              id: publication.id,
            },
          },
        ]}
        renderNavigation={(locked) => (
          <button disabled={locked} type="button">
            Select a model
          </button>
        )}
        renderHeader={(locked) => (
          <button disabled={locked} type="button">
            Change mode
          </button>
        )}
      />
    </NextIntlClientProvider>,
  );
}

test('opening an audio showcase selects its published player while seeking, looping and changing speed stay local', async () => {
  const posts: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') posts.push(init.body);
      return Promise.resolve(Response.json({ items: [], next_cursor: null }));
    }),
  );
  const view = screenView();
  const player = screen.getByLabelText<HTMLAudioElement>('Matching track');
  expect(player).toHaveAttribute('src', 'https://cms.example/chosen.mp3');
  expect(screen.queryByRole('link', { name: /Download/ })).toBeNull();
  Object.defineProperty(player, 'duration', { value: 7 });
  fireEvent.durationChange(player);
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Forward 5 seconds' }));
  expect(player.currentTime).toBe(5);
  await user.click(screen.getByRole('button', { name: 'Forward 5 seconds' }));
  expect(player.currentTime).toBe(7);
  await user.click(screen.getByRole('button', { name: 'Rewind 5 seconds' }));
  expect(player.currentTime).toBe(2);
  await user.click(screen.getByRole('button', { name: 'Loop' }));
  expect(player.loop).toBe(true);
  fireEvent.change(screen.getByRole('slider', { name: 'Playback speed' }), {
    target: { value: '15' },
  });
  expect(player.playbackRate).toBe(1.5);
  await user.click(screen.getByRole('button', { name: 'Use prompt' }));
  expect(screen.getByRole('textbox', { name: 'Text' })).toHaveValue('The chosen prompt');
  const pause = vi.spyOn(player, 'pause');
  view.unmount();
  expect(pause).toHaveBeenCalled();
  expect(posts).toEqual([]);
});

test('audio studio locks model selection during speech synthesis and exposes the returned recording rather than the example', async () => {
  const response = Promise.withResolvers<Response>();
  const posts: { nativeBody: string }[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new TypeError('Expected JSON body');
        posts.push(JSON.parse(init.body));
        return response.promise;
      }
      return Promise.resolve(Response.json({ items: [], next_cursor: null }));
    }),
  );
  const view = screenView();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Documentary/ }));
  await user.click(screen.getByRole('button', { name: 'Warm' }));
  await user.type(screen.getByRole('textbox', { name: 'Text' }), 'My own script');
  await user.click(screen.getByRole('button', { name: /Synthesize audio/ }));
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(screen.getByRole('button', { name: 'Select a model' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Change mode' })).toBeDisabled();
  response.resolve(
    Response.json({ items: [{ type: 'audio', mime_type: 'audio/mpeg', data: 'SUQz' }] }),
  );
  expect(await screen.findByRole('link', { name: 'Download' })).toHaveAttribute(
    'download',
    'oneaster-audio.mp3',
  );
  expect(screen.getByRole('button', { name: 'Select a model' })).toBeEnabled();
  expect(screen.queryByLabelText('Matching track')).toBeNull();
  expect(JSON.parse(posts[0].nativeBody)).toEqual({
    model: 'speech',
    input: 'My own script',
    voice: 'second',
    instructions: 'Warm',
    response_format: 'mp3',
  });
  expect(posts[0]).toMatchObject({
    operation: 'audio.speech',
    modelSlug: 'studio-speech',
    expectedModelId: 'speech',
    prompt: 'My own script',
  });
  view.unmount();
});

test('switching to transcription requires a recording and displays the downloadable text without a playback control', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) =>
      Promise.resolve(
        Response.json(
          init?.method === 'POST'
            ? { items: [{ type: 'text', mime_type: 'text/plain', text: 'Transcribed words' }] }
            : { items: [], next_cursor: null },
        ),
      ),
    ),
  );
  const view = screenView();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Transcription' }));
  expect(screen.queryByRole('textbox', { name: 'Text' })).toBeNull();
  const submit = screen.getByRole('button', { name: 'Generate' });
  expect(submit).toBeDisabled();
  await user.upload(
    screen.getByLabelText('Audio file'),
    new File(['ID3'], 'sound.mp3', { type: 'audio/mpeg' }),
  );
  expect(submit).toBeEnabled();
  await user.click(submit);
  expect(await screen.findByText('Transcribed words')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute(
    'download',
    'oneaster-audio.txt',
  );
  expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
  view.unmount();
});

test('audio history filters saved generations by operation, then restores the full speech input without submitting', async () => {
  const speech = {
    id: 'my_speech',
    request_id: 'my_speech',
    model: 'speech',
    kind: 'audio',
    source: 'playground',
    operation: 'audio.speech',
    status: 'succeeded',
    created_at: 1800000000,
    updated_at: 1800000001,
    task_id: null,
    prompt_excerpt: 'Saved speech',
    input_available: true,
    artifacts: [],
    failure: null,
  };
  const transcription = {
    ...speech,
    id: 'my_text',
    request_id: 'my_text',
    operation: 'audio.transcribe',
    prompt_excerpt: 'Saved transcript',
  };
  const methods: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init?: RequestInit) => {
      methods.push(init?.method ?? 'GET');
      return Promise.resolve(
        Response.json(
          url.includes('/my_speech')
            ? {
                ...speech,
                input: {
                  prompt: 'Saved speech with the full sentence.',
                  settings: { voice: 'second' },
                  reference_assets: [],
                },
              }
            : { items: [speech, transcription], next_cursor: null },
        ),
      );
    }),
  );
  const view = screenView();
  const user = userEvent.setup();
  const history = within(screen.getByRole('region', { name: 'Generation history' }));
  expect(await history.findByText('Saved transcript')).toBeVisible();
  await user.click(history.getByRole('button', { name: 'Text to Speech' }));
  expect(history.queryByText('Saved transcript')).toBeNull();
  await user.click(history.getByRole('button', { name: /Generation details.*Saved speech/ }));
  await user.click(await screen.findByRole('button', { name: 'Reuse inputs' }));
  await waitFor(() =>
    expect(screen.getByRole('textbox', { name: 'Text' })).toHaveValue(
      'Saved speech with the full sentence.',
    ),
  );
  expect(screen.getByRole('button', { name: /Documentary/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(methods.every((method) => method === 'GET')).toBe(true);
  view.unmount();
});
