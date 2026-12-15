import { expect, test } from 'vitest';
import { nativeBody, nativeRequest } from '../native-request';
import { operations, type UploadedReference } from '../contract';
const reference = (role: UploadedReference['role'], name: string): UploadedReference => ({
  role,
  url: `https://tempfile.redpandaai.co/${name}.png`,
  mime_type: 'image/png',
  size_bytes: 100,
  width: 2,
  height: 2,
  receipt: `receipt-${name}`,
  proof: `bff-proof-${name}`,
  expires_at: 2_000_000_000,
});
test('image edit passes ordered uploaded URLs as JSON rather than files to the KIE adapter', () => {
  const request = nativeRequest({
    expectedModelId: 'image-model',
    operation: operations.edit,
    prompt: 'Edit all',
    settings: { resolution: '1K', aspectRatio: '1:1' },
    references: [reference('reference', 'second'), reference('reference', 'first')],
  });
  expect(request.path).toBe('/pg/images/edits');
  expect(JSON.parse(request.body)).toMatchObject({
    image: [
      'https://tempfile.redpandaai.co/second.png',
      'https://tempfile.redpandaai.co/first.png',
    ],
  });
  expect(nativeBody(request.path, request.body, [])).toBe(request.body);
  expect(request.body).not.toContain('bff-proof');
});
test('video first and last roles map to distinct native URL and receipt fields with no ratio', () => {
  const request = nativeRequest({
    expectedModelId: 'video-model',
    operation: operations.animate,
    prompt: 'Motion',
    settings: { resolution: '720p', durationSeconds: 5 },
    references: [reference('last_frame', 'last'), reference('first_frame', 'first')],
  });
  expect(JSON.parse(request.body)).toEqual({
    model: 'video-model',
    prompt: 'Motion',
    resolution: '720p',
    seconds: '5',
    input_reference: 'https://tempfile.redpandaai.co/first.png',
    image_receipt: 'receipt-first',
    last_frame_reference: 'https://tempfile.redpandaai.co/last.png',
    last_frame_receipt: 'receipt-last',
  });
});
test('KIE music and Gemini speech use explicit native audio controls and do not guess model support', () => {
  expect(
    nativeRequest({
      expectedModelId: 'exact-kie',
      operation: operations.music,
      prompt: 'A mood',
      settings: {
        style: 'Jazz',
        taskPath: '/pg/tasks/kie',
        musicVersion: 'V6',
        customMode: false,
        instrumental: true,
      },
    }),
  ).toEqual({
    path: '/pg/tasks/kie',
    body: JSON.stringify({
      model: 'exact-kie',
      prompt: 'A mood',
      audio: {
        mode: 'music',
        music_version: 'V6',
        custom_mode: false,
        instrumental: true,
        style: 'Jazz',
      },
    }),
  });
  const speech = nativeRequest({
    expectedModelId: 'exact-tts',
    operation: operations.speech,
    prompt: 'Hello',
    settings: { protocol: 'task', taskPath: '/pg/tasks/kie', voice: 'Fola' },
  });
  expect(JSON.parse(speech.body)).toEqual({
    model: 'exact-tts',
    prompt: 'Hello',
    audio: { mode: 'speech', voice: 'Fola' },
  });
});
test('transcription sends a real audio multipart file and translation excludes language', () => {
  const file = new File(['audio'], 'recording.wav', { type: 'audio/wav' });
  const request = nativeRequest({
    expectedModelId: 'speech-model',
    operation: operations.transcribe,
    settings: { language: 'en' },
  });
  const body = nativeBody(request.path, request.body, [file]);
  if (typeof body === 'string') throw new Error('Expected multipart audio');
  expect(body.get('file')).toBeInstanceOf(File);
  const uploaded = body.get('file');
  if (!(uploaded instanceof File)) throw new Error('Expected uploaded audio');
  expect(uploaded.name).toBe('recording.wav');
  expect(body.get('language')).toBe('en');
  const translation = nativeRequest({
    expectedModelId: 'speech-model',
    operation: operations.translate,
    settings: { language: 'en' },
  });
  expect(JSON.parse(translation.body)).toEqual({ model: 'speech-model', response_format: 'json' });
});
