import type { AudioCapabilities, PlaygroundModel } from './contract';
import { operations } from './contract';
import { publishedDefaults } from './settings-values';
import { validAudioInput } from './audio-input';
export interface AudioDraft {
  voice: string;
  instructions: string;
  language: string;
  style: string;
  lyrics: string;
  title: string;
  musicVersion: string;
  customMode: boolean;
  instrumental: boolean;
}
export type AudioOperation = AudioCapabilities['operations'][number];
interface DraftContext {
  capabilities?: AudioCapabilities;
  voices: readonly { label: string; value: string }[];
}
export function isAudioOperation(value: unknown): value is AudioOperation {
  return value === 'speech' || value === 'music' || value === 'transcribe' || value === 'translate';
}
export function initialAudioDraft(model: PlaygroundModel, context: DraftContext): AudioDraft {
  const defaults = publishedDefaults(model.referenceFields);
  const string = (name: keyof NonNullable<AudioCapabilities['fieldLimits']>) =>
    typeof defaults[name] === 'string'
      ? defaults[name].slice(0, context.capabilities?.fieldLimits?.[name])
      : '';
  const voice = string('voice');
  const voices = context.capabilities?.voices ?? [];
  return {
    voice: voices.length === 0 || voices.includes(voice) ? voice : '',
    instructions: string('instructions'),
    language: string('language'),
    style: string('style'),
    lyrics: string('lyrics'),
    title: string('title'),
    musicVersion: validMusicVersion(defaults.musicVersion, context)
      ? defaults.musicVersion
      : (context.capabilities?.musicVersions?.[0] ?? ''),
    customMode: defaults.customMode === true,
    instrumental: defaults.instrumental === true,
  };
}
function validMusicVersion(value: unknown, context: DraftContext): value is string {
  return typeof value === 'string' && Boolean(context.capabilities?.musicVersions?.includes(value));
}
export function audioPreset(settings: Record<string, unknown>, context: DraftContext) {
  const values: Partial<AudioDraft> = {};
  let skipped = false;
  for (const [key, value] of Object.entries(settings)) {
    if ((key === 'customMode' || key === 'instrumental') && typeof value === 'boolean')
      values[key] = value;
    else if (key === 'musicVersion' && validMusicVersion(value, context))
      values.musicVersion = value;
    else if (validTextSetting(key, value, context)) Object.assign(values, { [key]: value });
    else skipped = true;
  }
  return { values, skipped };
}
function validTextSetting(key: string, value: unknown, context: DraftContext) {
  const fields = ['voice', 'instructions', 'language', 'style', 'lyrics', 'title'];
  const limit = Object.entries(context.capabilities?.fieldLimits ?? {}).find(
    ([field]) => field === key,
  )?.[1];
  const voices = context.capabilities?.voices ?? [];
  return (
    fields.includes(key) &&
    typeof value === 'string' &&
    (limit === undefined || value.length <= limit) &&
    (key !== 'voice' || voices.length === 0 || voices.includes(value))
  );
}
export function validAudioDraft(
  operation: AudioOperation | undefined,
  draft: AudioDraft,
  file?: File,
) {
  if (operation === 'transcribe' || operation === 'translate')
    return Boolean(
      file &&
      validAudioInput(file) &&
      (operation === 'translate' || !draft.language || /^[a-z]{2,8}$/i.test(draft.language)),
    );
  return (
    operation !== 'music' ||
    Boolean(
      (draft.style.trim() || draft.lyrics.trim()) && (!draft.customMode || draft.title.trim()),
    )
  );
}
export function audioOptions(
  operation: AudioOperation,
  context: { draft: AudioDraft; file?: File; protocol?: 'task' | 'standard'; taskPath?: string },
) {
  const { draft, file, protocol, taskPath } = context;
  if (operation === 'transcribe' || operation === 'translate')
    return {
      operation: operations[operation],
      files: file ? [file] : [],
      fields: operation === 'transcribe' ? { language: draft.language.trim() || undefined } : {},
    };
  if (operation === 'music')
    return {
      operation: operations.music,
      fields: {
        musicVersion: draft.musicVersion || undefined,
        taskPath,
        customMode: draft.customMode,
        instrumental: draft.instrumental,
        style: draft.style || undefined,
        lyrics: draft.lyrics || undefined,
        title: draft.title || undefined,
      },
    };
  return {
    operation: operations.speech,
    fields: {
      protocol: protocol ?? 'standard',
      taskPath,
      voice: draft.voice || undefined,
      instructions: draft.instructions || undefined,
    },
  };
}
