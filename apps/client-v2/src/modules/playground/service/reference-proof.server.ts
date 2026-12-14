import 'server-only';
import type { AuthenticatedAccess } from '../../auth/server';
import type { UploadedReference } from '../contract';
import { signProof, validateProof } from './proof.server';

interface Target {
  model: string;
  operation: string;
}
export function referenceProof(
  access: AuthenticatedAccess,
  binding: Target,
  reference: Omit<UploadedReference, 'proof'>,
) {
  return signProof(access, {
    purpose: 'playground-reference',
    target: target(binding, reference),
    expires: reference.expires_at * 1000,
  });
}
export function validateUploadedReference(
  access: AuthenticatedAccess,
  binding: Target,
  reference: UploadedReference,
) {
  validateProof(access, {
    purpose: 'playground-reference',
    target: target(binding, reference),
    proof: reference.proof,
    maximumExpiry: reference.expires_at * 1000,
  });
}
function target(binding: Target, reference: Omit<UploadedReference, 'proof'>) {
  const { url, mime_type, size_bytes, width, height, receipt, expires_at, role } = reference;
  return {
    ...binding,
    ...(reference.duration_seconds === undefined
      ? {}
      : { duration_seconds: reference.duration_seconds }),
    url,
    mime_type,
    size_bytes,
    width,
    height,
    receipt,
    expires_at,
    role,
  };
}
