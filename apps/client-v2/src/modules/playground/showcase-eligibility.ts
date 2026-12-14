import type { ShowcaseRecipe } from '../models';
import type { ImageCapabilities, VideoCapabilities, VisualCapabilities } from './contract';

export function supportsShowcaseRecipe(
  recipe: ShowcaseRecipe,
  capabilities: VisualCapabilities | null | undefined,
) {
  if (!capabilities) return false;
  const { length } = Array.from(recipe.prompt);
  if (length < capabilities.minPrompt || length > capabilities.maxPrompt) return false;
  const text = recipe.operation === 'image.generate' || recipe.operation === 'video.text-to-video';
  if (text ? !capabilities.text : capabilities.references < 1) return false;
  if (recipe.operation === 'image.generate' || recipe.operation === 'image.edit')
    return capabilities.kind === 'image' && supportsImage(recipe, capabilities);
  return capabilities.kind === 'video' && supportsVideo(recipe, capabilities);
}
function supportsImage(
  recipe: Extract<ShowcaseRecipe, { operation: 'image.generate' | 'image.edit' }>,
  capabilities: ImageCapabilities,
) {
  const spec = capabilities.specifications.find(
    (entry) => entry.resolution === recipe.settings.resolution,
  );
  return Boolean(
    spec &&
    exactAspect(spec.aspectRatios, recipe.settings.aspectRatio) &&
    recipe.references.length <= capabilities.references,
  );
}
function supportsVideo(
  recipe: Extract<ShowcaseRecipe, { operation: 'video.text-to-video' | 'video.image-to-video' }>,
  capabilities: VideoCapabilities,
) {
  const spec = capabilities.specifications.find(
    (entry) => entry.resolution === recipe.settings.resolution,
  );
  if (!spec?.durations.includes(recipe.settings.durationSeconds)) return false;
  if (capabilities.generateAudio !== 'generateAudio' in recipe.settings) return false;
  if (recipe.operation === 'video.text-to-video') {
    if (capabilities.cameraFixed !== 'cameraFixed' in recipe.settings) return false;
    return exactAspect(capabilities.aspectRatios, recipe.settings.aspectRatio);
  }
  return (
    !recipe.references.some((item) => item.role === 'last_frame') ||
    capabilities.supportsLastFrame === true
  );
}
function exactAspect(allowed: readonly string[], value: string | undefined) {
  return allowed.length > 0 ? value !== undefined && allowed.includes(value) : value === undefined;
}
