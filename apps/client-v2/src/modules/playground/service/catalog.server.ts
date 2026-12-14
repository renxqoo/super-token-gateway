import 'server-only';
import { generationCapabilitySchema } from '../capability-schema';
import type { AudioCapabilities, VisualCapabilities } from '../contract';

export function supportsEndpoint(model: Record<string, unknown>, endpoint: string) {
  return (
    Array.isArray(model.enable_groups) &&
    model.enable_groups.some((value) => typeof value === 'string' && value.length > 0) &&
    Array.isArray(model.supported_endpoint_types) &&
    model.supported_endpoint_types.includes(endpoint)
  );
}

export function projectAudioCapabilities(
  model: Record<string, unknown>,
): AudioCapabilities | undefined {
  const parsed = generationCapabilitySchema.safeParse(model.generation_capabilities);
  return parsed.success &&
    parsed.data.audio &&
    Array.isArray(model.enable_groups) &&
    model.enable_groups.some((value) => typeof value === 'string' && value.length > 0)
    ? parsed.data.audio
    : undefined;
}

export function supportsSpeech(model: Record<string, unknown>) {
  return projectAudioCapabilities(model)?.operations.includes('speech') ?? false;
}

export function projectVisualCapabilities(
  model: Record<string, unknown>,
  modelId: string,
  kind: VisualCapabilities['kind'],
): VisualCapabilities | null {
  if (
    model.model_name !== modelId ||
    !supportsEndpoint(model, kind === 'image' ? 'image-generation' : 'openai-video')
  )
    return null;
  const parsed = generationCapabilitySchema.safeParse(model.generation_capabilities);
  const visual = parsed.success ? parsed.data.visual : undefined;
  return visual?.kind === kind ? { ...visual, modelId } : null;
}
