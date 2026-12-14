import 'server-only';
import type { PlaygroundField } from '../../model-content';
import { durationValues, normalizeDurations } from '../duration-values';
import type { VisualCapabilities, VideoCapabilities } from '../contract';
import type { PlaygroundPublication } from '../publication';
import { settingName } from '../settings-values';

export function visualReferenceSettings(
  publication: PlaygroundPublication,
  labels: { resolution: string; aspectRatio: string; durationInSeconds: string },
  {
    durations: coreDurations,
    capability,
  }: { durations?: readonly number[]; capability?: VisualCapabilities | null } = {},
): {
  fields: readonly PlaygroundField[];
  videoSpecifications?: VideoCapabilities['specifications'];
} {
  const visual =
    capability?.modelId === publication.modelId && capability.kind === publication.kind
      ? capability
      : undefined;
  const specifications = visual?.kind === 'video' ? visual.specifications : undefined;
  const durations = specifications
    ? normalizeDurations(specifications.flatMap((value) => value.durations))
    : coreDurations;
  const defaults = visual ? referenceChoices(visual, labels, durations) : [];
  if (!visual && durations !== undefined)
    defaults.push(choice('duration', labels.durationInSeconds, durations.map(String)));
  const fields = publication.fields.map((field) => {
    if (settingName(field.name) !== 'durationSeconds' || durations === undefined) return field;
    const explicit =
      field.options !== undefined || (field.min !== undefined && field.max !== undefined);
    const values = explicit ? durationValues(field) : durations;
    return {
      ...field,
      options: values
        .filter((value) => durations.includes(value))
        .map((value) => ({ value: String(value), label: String(value) })),
    };
  });
  const names = new Set(fields.map((field) => settingName(field.name)));
  return {
    fields: [...fields, ...defaults.filter((field) => !names.has(settingName(field.name)))],
    videoSpecifications: specifications,
  };
}

function choice(name: string, label: string, values: readonly string[]): PlaygroundField {
  return {
    name,
    label,
    type: 'select',
    required: false,
    options: values.map((value) => ({ value, label: value })),
  };
}

function referenceChoices(
  visual: VisualCapabilities,
  labels: { resolution: string; aspectRatio: string; durationInSeconds: string },
  durations?: readonly number[],
) {
  return [
    choice(
      'resolution',
      labels.resolution,
      visual.specifications.map((value) => value.resolution),
    ),
    choice(
      'aspect_ratio',
      labels.aspectRatio,
      visual.kind === 'video'
        ? visual.aspectRatios
        : [...new Set(visual.specifications.flatMap((value) => value.aspectRatios))],
    ),
    ...(visual.kind === 'video' && !visual.motionReference
      ? [choice('duration', labels.durationInSeconds, (durations ?? []).map(String))]
      : []),
  ].filter((field) => field.options?.length);
}
