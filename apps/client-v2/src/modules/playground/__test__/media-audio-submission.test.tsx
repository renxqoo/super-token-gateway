import { renderWithPlaygroundQuery as render } from '../testing/query-provider';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { playgroundMessages } from '../../../i18n/testing/playground-messages';
import { operations } from '../contract';
import { useMediaRequest } from '../media-request';
import { MediaResults } from '../media-results';
import { executePlayground } from '../service/execute.server';
import { readPlaygroundInput } from '../service/input.server';
import { access, mp3, stubReceiptConfig } from './gateway-fixture';

const model = { id: 'whisper-1', slug: 'whisper-1', name: 'Whisper', locale: 'en' };
const identity = { id: access.user.id, issuer: access.upstreamUrl };
const transcript = 'Original words\nA second line.';
const copy = vi.fn(() => Promise.resolve());
beforeEach(() => {
  stubReceiptConfig();
  sessionStorage.clear();
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: () => 'blob:transcript',
      revokeObjectURL: vi.fn(),
    }),
  );
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function AudioSubmission({
  operation,
}: {
  operation: typeof operations.transcribe | typeof operations.translate;
}) {
  const request = useMediaRequest('audio', model, { owner: identity });
  return (
    <>
      <button
        onClick={() =>
          void request.run(identity, 'A visible draft that is not an ASR field', {
            operation,
            fields: operation === operations.transcribe ? { language: 'en' } : {},
            files: [new File([mp3], 'recording.mp3', { type: 'audio/mpeg' })],
          })
        }
      >
        Submit audio
      </button>
      <output>{request.error}</output>
      <MediaResults
        input={() => ({ model: model.id, operation, settings: {} })}
        kind="audio"
        items={request.items}
        pending={request.pending}
        tab="generations"
        onTab={vi.fn()}
        onPrompt={vi.fn()}
        scope={null}
        onReuse={vi.fn()}
      />
    </>
  );
}

test.each([operations.transcribe, operations.translate])(
  '%s UI payload reaches strict BFF and Core multipart without an unsupported prompt and displays copyable downloadable text',
  async (operation) => {
    const posts: string[] = [];
    const bffErrors: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init: RequestInit = {}) => {
        if (String(input) === '/api/playground') {
          const request = new Request('https://oneaster.example/api/playground', init);
          try {
            const parsed = await readPlaygroundInput(request.clone());
            expect(parsed.input.operation).toBe(operation);
            expect(parsed.references[0].name).toBe('recording.mp3');
            return await executePlayground(request, access, {
              headers: new Headers(),
              readPublication: () =>
                Promise.resolve({
                  modelId: model.id,
                  kind: 'audio',
                  tasks: ['speech-recognition'],
                  inputModalities: ['audio'],
                  outputModalities: ['text'],
                  fields: [],
                }),
            });
          } catch (error) {
            bffErrors.push(error);
            return new Response(null, { status: 400 });
          }
        }
        const url = new URL(String(input), 'https://oneaster.example');
        if (url.searchParams.has('wallet')) return Response.json({});
        if (url.pathname.endsWith('/model-catalog/detail'))
          return Response.json({
            data: {
              model: {
                model_name: model.id,
                generation_capabilities: {
                  version: 1,
                  audio: {
                    operations: [operation === operations.transcribe ? 'transcribe' : 'translate'],
                    maxPrompt: 65536,
                  },
                },
                enable_groups: ['default'],
                supported_endpoint_types: ['audio'],
              },
              supported_endpoint: {
                audio: {
                  path:
                    operation === operations.transcribe
                      ? '/v1/audio/transcriptions'
                      : '/v1/audio/translations',
                  method: 'POST',
                },
              },
            },
          });
        posts.push(url.pathname);
        expect(new Headers(init.headers).get('Authorization')).toBe(
          'Bearer private-wallet-session',
        );
        expect(new Headers(init.headers).has('X-OneAster-Inference-Key')).toBe(false);
        expect(new Headers(init.headers).get('Idempotency-Key')).toMatch(/^[\da-f-]{36}$/);
        if (!(init.body instanceof FormData)) throw new Error('Expected real multipart');
        expect(init.body.get('model')).toBe(model.id);
        expect(init.body.get('language')).toBe(operation === operations.transcribe ? 'en' : null);
        const file = init.body.get('file');
        if (!(file instanceof File)) throw new Error('Missing uploaded audio');
        expect(file.name).toBe('recording.mp3');
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(mp3);
        return Response.json({ text: transcript, provider_secret: 'private' });
      }),
    );
    render(
      <NextIntlClientProvider locale="en" messages={playgroundMessages('en')}>
        <AudioSubmission operation={operation} />
      </NextIntlClientProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Submit audio' }));
      await Promise.resolve();
    });
    expect(bffErrors).toEqual([]);
    expect(posts).toEqual([
      operation === operations.transcribe
        ? '/gateway-test/pg/audio/transcriptions'
        : '/gateway-test/pg/audio/translations',
    ]);
    expect(await screen.findByText(/Original words/)).toHaveTextContent('A second line.');
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(transcript));
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute(
      'download',
      'oneaster-audio.txt',
    );
    expect(document.querySelector('audio')).toBeNull();
  },
);
