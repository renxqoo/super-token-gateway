import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AudioCapabilities, VisualCapabilities } from '../contract';
const entries: Record<
  string,
  { version: 1; visual?: VisualCapabilities; audio?: AudioCapabilities }
> = JSON.parse(
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), 'generation-capabilities.fixture'),
    'utf8',
  ),
);

export function coreGenerationFixture(
  model: string,
  durations?: readonly number[],
  supportsLastFrame?: boolean,
) {
  const value = entries[model];
  if (!value) return null;
  const copy = structuredClone(value);
  if (copy.visual?.kind === 'video') {
    if (supportsLastFrame !== undefined) copy.visual.supportsLastFrame = supportsLastFrame;
    if (durations !== undefined)
      copy.visual.specifications = copy.visual.specifications
        .map((spec) => ({
          ...spec,
          durations: ('durations' in spec ? spec.durations : []).filter((duration: number) =>
            durations.includes(duration),
          ),
        }))
        .filter((spec) => spec.durations.length > 0);
  }
  return copy;
}
