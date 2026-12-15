import type { PlaygroundField, PlaygroundValue } from '../model-content';

export function isSettingField({ name }: PlaygroundField) {
  return !['prompt', 'text', 'messages'].includes(name);
}

export function settingName(name: string) {
  switch (name) {
    case 'music_version':
      return 'musicVersion';
    case 'custom_mode':
      return 'customMode';
    case 'aspect_ratio':
      return 'aspectRatio';
    case 'duration':
    case 'seconds':
      return 'durationSeconds';
    case 'generate_audio':
      return 'generateAudio';
    case 'camera_fixed':
      return 'cameraFixed';
    case 'max_tokens':
    case 'max_completion_tokens':
    case 'max_output_tokens':
      return 'maxOutputTokens';
    case 'reasoning_effort':
      return 'reasoningEffort';
    default:
      return name;
  }
}

export function settingValues(values: Record<string, PlaygroundValue> | undefined) {
  return Object.fromEntries(
    Object.entries(values ?? {})
      .filter(([name]) => !['prompt', 'messages', 'text'].includes(name))
      .map(([name, value]) => [settingName(name), value]),
  );
}

export function settingNumber(value: PlaygroundValue | undefined) {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : undefined;
}

export function publishedDefaults(fields: readonly PlaygroundField[] = []) {
  return Object.fromEntries(
    fields.flatMap(({ name, defaultValue }) =>
      defaultValue === undefined ? [] : [[settingName(name), defaultValue]],
    ),
  );
}
