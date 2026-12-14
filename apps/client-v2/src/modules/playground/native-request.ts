import type { CreationSource } from './creation-source';
import {
  chatPath,
  defaultMaxOutputTokens,
  operations,
  type PlaygroundOperation,
  type UploadedReference,
} from './contract';

export interface NativeInput {
  creationSource?: CreationSource;
  expectedModelId: string;
  operation: PlaygroundOperation;
  prompt?: string;
  systemPrompt?: string;
  messages?: { role: string; content: string }[];
  settings: Record<string, string | number | boolean | undefined>;
  references?: UploadedReference[];
}
export function nativeRequest(input: NativeInput) {
  switch (input.operation) {
    case operations.chat:
      return chatRequest(input);
    case operations.image:
    case operations.edit:
      return imageRequest(input);
    case operations.video:
    case operations.animate:
      return videoRequest(input);
    case operations.speech:
    case operations.music:
      return audioRequest(input);
    case operations.transcribe:
    case operations.translate:
      return {
        path:
          input.operation === operations.transcribe
            ? '/pg/audio/transcriptions'
            : '/pg/audio/translations',
        body: JSON.stringify({
          model: input.expectedModelId,
          ...(input.operation === operations.transcribe
            ? { language: input.settings.language }
            : {}),
          response_format: 'json',
        }),
      };
    default:
      throw new Error('Unsupported Playground protocol');
  }
}
function chatRequest(input: NativeInput) {
  const { settings } = input;
  return {
    path: chatPath,
    body: JSON.stringify({
      model: input.expectedModelId,
      messages: [
        ...(input.systemPrompt ? [{ role: 'system', content: input.systemPrompt }] : []),
        ...(input.messages ?? []),
      ],
      stream: true,
      max_tokens: settings.maxOutputTokens ?? defaultMaxOutputTokens,
      temperature: settings.temperature,
      reasoning_effort: settings.reasoningEffort,
    }),
  };
}
function imageRequest(input: NativeInput) {
  const { settings, references = [] } = input;
  return {
    path: input.operation === operations.edit ? '/pg/images/edits' : '/pg/images/generations',
    body: JSON.stringify({
      model: input.expectedModelId,
      prompt: input.prompt,
      n: 1,
      resolution: settings.resolution,
      aspect_ratio: settings.aspectRatio,
      response_format: 'b64_json',
      ...(references.length > 0 ? { image: references.map((reference) => reference.url) } : {}),
    }),
  };
}
function videoRequest(input: NativeInput) {
  const { settings, references = [] } = input;
  const first = references.find((reference) => reference.role === 'first_frame');
  const last = references.find((reference) => reference.role === 'last_frame');
  const motion = references.find((reference) => reference.role === 'motion_reference');
  return {
    path: '/pg/videos',
    body: JSON.stringify({
      model: input.expectedModelId,
      prompt: input.prompt,
      resolution: settings.resolution,
      seconds: String(
        motion?.duration_seconds === undefined
          ? settings.durationSeconds
          : Math.ceil(motion.duration_seconds - 0.000001),
      ),
      aspect_ratio: settings.aspectRatio,
      generate_audio: settings.generateAudio,
      ...(settings.cameraFixed === undefined
        ? {}
        : { metadata: { camera_fixed: settings.cameraFixed } }),
      ...(motion ? { video_url: motion.url, video_receipt: motion.receipt } : {}),
      ...(first
        ? { input_reference: first.url, image_receipt: motion || last ? first.receipt : undefined }
        : {}),
      ...(last ? { last_frame_reference: last.url, last_frame_receipt: last.receipt } : {}),
    }),
  };
}
function audioRequest(input: NativeInput) {
  const { settings, expectedModelId: model, prompt } = input;
  if (input.operation === operations.music)
    return {
      path: taskPath(input.settings.taskPath),
      body: JSON.stringify({
        model,
        prompt,
        audio: {
          mode: 'music',
          music_version: settings.musicVersion,
          custom_mode: settings.customMode,
          instrumental: settings.instrumental,
          style: settings.style,
          lyrics: settings.lyrics,
          title: settings.title,
        },
      }),
    };
  if (settings.protocol === 'task')
    return {
      path: taskPath(input.settings.taskPath),
      body: JSON.stringify({
        model,
        prompt,
        audio: { mode: 'speech', voice: settings.voice, instructions: settings.instructions },
      }),
    };
  return {
    path: '/pg/audio/speech',
    body: JSON.stringify({
      model,
      input: prompt,
      voice: settings.voice,
      instructions: settings.instructions,
      response_format: 'mp3',
    }),
  };
}
export function nativeBody(path: string, body: string, files: File[]) {
  if (files.length === 0) return body;
  const form = new FormData();
  const fields: Record<string, unknown> = JSON.parse(body);
  for (const [key, value] of Object.entries(fields))
    form.append(key, typeof value === 'string' ? value : JSON.stringify(value));
  const name = nativeFileField(path);
  for (const file of files) form.append(name, file, file.name);
  return form;
}
function nativeFileField(path: string) {
  if (path.startsWith('/pg/audio/')) return 'file';
  return path === '/pg/videos' ? 'input_reference' : 'image';
}

function taskPath(value: unknown) {
  if (typeof value !== 'string' || !/^\/pg\/tasks\/[a-zA-Z0-9_-]{1,30}$/.test(value))
    throw new Error('Invalid task transport');
  return value;
}
