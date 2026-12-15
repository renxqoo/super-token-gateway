import type { PlaygroundValue } from '../model-content';
import type { ImageCapabilities, PlaygroundMediaProps } from './contract';
import { publishedDefaults } from './settings-values';
type ImageSpec = ImageCapabilities['specifications'][number];
export function initialImageDraft(
  model: PlaygroundMediaProps['model'],
  capabilities?: ImageCapabilities,
): { resolution: string; aspect: string | null } {
  const values = publishedDefaults(model.referenceFields);
  const specs = capabilities?.specifications ?? [];
  const preset = imagePreset(values, specs, specs[0]);
  const resolution = preset.resolution ?? specs[0]?.resolution ?? '';
  const aspects = specs.find((spec) => spec.resolution === resolution)?.aspectRatios ?? [];
  const aspect =
    preset.aspectRatio ??
    ['auto', '1:1'].find((value) => aspects.includes(value)) ??
    aspects[0] ??
    null;
  return { resolution, aspect };
}

export function imageSelection(
  capabilities: ImageCapabilities | undefined,
  {
    resolution,
    aspect,
    editing,
  }: {
    resolution: string;
    aspect: string | null;
    editing: boolean;
  },
) {
  const specs = capabilities?.specifications ?? [];
  const spec = specs.find((entry) => entry.resolution === resolution);
  const ratio = imageAspect(spec?.aspectRatios ?? [], aspect);
  const supported = Boolean(
    capabilities && (editing ? capabilities.references > 0 : capabilities.text),
  );
  return { specs, spec, ratio, edit: editing, supported };
}

function imageAspect(aspects: readonly string[], value: string | null) {
  return value !== null && aspects.includes(value) ? value : undefined;
}

export function imagePreset(
  values: Record<string, PlaygroundValue>,
  specs: readonly ImageSpec[],
  current?: ImageSpec,
) {
  const { resolution, aspectRatio, ...unused } = values;
  const next =
    resolution === undefined ? current : specs.find((entry) => entry.resolution === resolution);
  const aspect =
    typeof aspectRatio === 'string' && next?.aspectRatios.includes(aspectRatio)
      ? aspectRatio
      : undefined;
  return {
    resolution: resolution === undefined ? undefined : next?.resolution,
    aspectRatio: aspect,
    skipped:
      (resolution !== undefined && !next) ||
      (aspectRatio !== undefined && !aspect) ||
      Object.keys(unused).length > 0,
  };
}

export function imagePresetDraft(
  preset: ReturnType<typeof imagePreset>,
  specs: readonly ImageSpec[],
  current: string | undefined,
) {
  if (preset.aspectRatio)
    return {
      ...(preset.resolution && { resolution: preset.resolution }),
      aspect: preset.aspectRatio,
    };
  if (!preset.resolution) return {};
  const spec = specs.find(({ resolution }) => resolution === preset.resolution);
  return {
    resolution: preset.resolution,
    aspect: current && spec?.aspectRatios.includes(current) ? current : null,
  };
}
