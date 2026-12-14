import type { PlaygroundValue } from '../model-content';
import type { VideoCapabilities, PlaygroundMediaProps } from './contract';
import { publishedDefaults, settingName, settingNumber } from './settings-values';
import type { ReferenceSlot } from './reference-field';
export interface VideoDraft {
  resolution: string;
  aspect: string;
  duration: number | null | undefined;
  fixed: boolean | undefined;
  audio: boolean | undefined;
}
const empty = {
  resolution: '',
  aspect: '',
  duration: undefined,
  fixed: undefined,
  audio: undefined,
} satisfies VideoDraft;

export function initialVideoDraft(
  model: PlaygroundMediaProps['model'],
  capabilities?: VideoCapabilities,
) {
  if (!capabilities) return empty;
  const initial = {
    ...empty,
    fixed: capabilities.cameraFixed && capabilities.text ? false : undefined,
    audio: capabilities.generateAudio ? false : undefined,
    resolution: capabilities.specifications[0]?.resolution ?? '',
    duration: capabilities.specifications[0]?.durations[0],
    aspect:
      ['16:9', 'auto'].find((value) => capabilities.aspectRatios.includes(value)) ??
      capabilities.aspectRatios[0] ??
      '',
  };
  const preset = videoPreset(
    capabilities,
    { draft: initial, isAnimating: !capabilities.text },
    publishedDefaults(model.referenceFields),
  );
  return { ...initial, ...preset.values };
}

export function videoSelection(
  capabilities: VideoCapabilities | undefined,
  draft: VideoDraft,
  animate: boolean,
) {
  const isAnimating = animate;
  const supported = Boolean(
    capabilities &&
    (animate ? capabilities.references > 0 : capabilities.text) &&
    capabilities.generateAudio === (draft.audio !== undefined) &&
    (animate || capabilities.cameraFixed === (draft.fixed !== undefined)),
  );
  const spec = capabilities?.specifications.find(
    ({ resolution }) => resolution === draft.resolution,
  );
  const seconds = selectedDuration(spec?.durations, draft.duration);
  const ratio = selectedAspect(capabilities?.aspectRatios ?? [], draft.aspect);
  return { isAnimating, spec, seconds, ratio, audio: draft.audio, supported };
}

export function videoReferenceValue(
  name: string,
  value: PlaygroundValue | undefined,
): Partial<VideoDraft> {
  switch (settingName(name)) {
    case 'resolution':
      return { resolution: typeof value === 'string' ? value : '' };
    case 'aspectRatio':
      return { aspect: typeof value === 'string' ? value : '' };
    case 'durationSeconds':
      return { duration: settingNumber(value) };
    case 'generateAudio':
      return { audio: typeof value === 'boolean' ? value : undefined };
    case 'cameraFixed':
      return { fixed: typeof value === 'boolean' ? value : undefined };
    default:
      return {};
  }
}

export function supportsFrameMode(capabilities?: VideoCapabilities) {
  return Boolean(capabilities && capabilities.references > 0 && capabilities.supportsLastFrame);
}

export function validFrames({
  first,
  last,
  isAnimating,
  lastFrameReady,
  requireLast,
  pending,
}: {
  first: ReferenceSlot[];
  last: ReferenceSlot[];
  isAnimating: boolean;
  lastFrameReady: boolean;
  requireLast: boolean;
  pending: boolean;
}) {
  return (
    !isAnimating ||
    (!pending &&
      Boolean(first[0]?.file) &&
      (!requireLast || last.length === 1) &&
      last.every(({ file }) => Boolean(file)) &&
      (last.length === 0 || lastFrameReady))
  );
}

export function canGenerateVideo({
  spec,
  seconds,
  isAnimating,
  files,
  ratio,
}: Pick<ReturnType<typeof videoSelection>, 'spec' | 'seconds' | 'isAnimating' | 'ratio'> & {
  files: File[];
}) {
  return Boolean(spec && seconds && (isAnimating ? files.length > 0 : ratio));
}

function selectedDuration(
  durations: readonly number[] | undefined,
  duration: VideoDraft['duration'],
) {
  return typeof duration === 'number' && durations?.includes(duration) ? duration : undefined;
}

function selectedAspect(aspects: readonly string[], aspect: string) {
  return aspects.includes(aspect) ? aspect : undefined;
}

export function videoPreset(
  capabilities: VideoCapabilities,
  { draft, isAnimating }: { draft: VideoDraft; isAnimating: boolean },
  settings: Record<string, PlaygroundValue>,
) {
  const current =
    capabilities.specifications.find(({ resolution }) => resolution === draft.resolution) ??
    capabilities.specifications[0];
  const { resolution, durationSeconds, ...extra } = settings;
  const spec =
    resolution === undefined
      ? current
      : capabilities.specifications.find((entry) => entry.resolution === resolution);
  const duration = settingNumber(durationSeconds);
  const validDuration = duration !== undefined && (spec ?? current).durations.includes(duration);
  const { values, skipped } = advancedPreset(capabilities, isAnimating, extra);
  if (spec && resolution !== undefined) {
    values.resolution = spec.resolution;
    const previous = selectedDuration(current.durations, draft.duration);
    values.duration = previous && spec.durations.includes(previous) ? previous : null;
  }
  if (validDuration) values.duration = duration;
  return {
    values,
    skipped:
      skipped ||
      (resolution !== undefined && !spec) ||
      (durationSeconds !== undefined && !validDuration),
  };
}

function advancedPreset(
  capabilities: VideoCapabilities,
  animate: boolean,
  settings: Record<string, PlaygroundValue>,
) {
  const values: Partial<VideoDraft> = {};
  let skipped = false;
  for (const [name, value] of Object.entries(settings)) {
    if (
      name === 'aspectRatio' &&
      typeof value === 'string' &&
      !animate &&
      capabilities.aspectRatios.includes(value)
    )
      values.aspect = value;
    else if (name === 'generateAudio' && typeof value === 'boolean' && capabilities.generateAudio)
      values.audio = value;
    else if (
      name === 'cameraFixed' &&
      typeof value === 'boolean' &&
      capabilities.cameraFixed &&
      !animate
    )
      values.fixed = value;
    else skipped = true;
  }
  return { values, skipped };
}
