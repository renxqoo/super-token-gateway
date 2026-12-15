import 'server-only';
import type { UploadedReference, VisualCapabilities } from '../contract';
import { rejectRequest } from './errors.server';

type ReferenceMetadata = Pick<
  UploadedReference,
  'role' | 'size_bytes' | 'width' | 'height' | 'duration_seconds'
>;
export function validateReferenceLimits(
  reference: ReferenceMetadata,
  capability: VisualCapabilities,
) {
  const motion =
    reference.role === 'motion_reference' && capability.kind === 'video'
      ? capability.motionReference
      : undefined;
  const maximum = motion?.maxBytes ?? capability.referenceMaxBytes;
  const dimension = motion?.maxDimension ?? capability.referenceMaxDimension;
  if (maximum !== undefined && reference.size_bytes > maximum) rejectRequest(422, 'invalid');
  if (dimension !== undefined && Math.max(reference.width, reference.height) > dimension)
    rejectRequest(422, 'invalid');
  if (motion) validateReferenceDuration(reference.duration_seconds, motion);
}

export function validateMotionReferences(
  references: readonly UploadedReference[],
  capability: VisualCapabilities,
) {
  const motion = references.filter((reference) => reference.role === 'motion_reference');
  const required = capability.kind === 'video' && Boolean(capability.motionReference);
  if (required ? motion.length !== 1 : motion.length > 0) rejectRequest(422, 'invalid');
  for (const reference of references) validateReferenceLimits(reference, capability);
}

function validateReferenceDuration(
  duration: number | undefined,
  limits: { minDuration: number; maxDuration: number },
) {
  if (duration === undefined || duration < limits.minDuration || duration > limits.maxDuration)
    rejectRequest(422, 'invalid');
}
