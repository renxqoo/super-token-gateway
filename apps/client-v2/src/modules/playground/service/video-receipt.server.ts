import 'server-only';
import type { AuthenticatedAccess } from '../../auth/server';
import { signProof, validateProof } from './proof.server';

interface VideoReceiptTarget {
  model: string;
  operation: string;
  kind?: 'video' | 'audio';
}
export function videoReceiptSigner(
  access: AuthenticatedAccess,
  model: string,
  kind: 'video' | 'audio' = 'video',
) {
  const expires = Date.now() + 60 * 60 * 1000;
  return (operation: string) =>
    signProof(access, { purpose: 'playground-task', target: { model, operation, kind }, expires });
}
export function validateVideoReceipt(
  access: AuthenticatedAccess,
  target: VideoReceiptTarget,
  receipt: string | null,
) {
  validateProof(access, {
    purpose: 'playground-task',
    target: { model: target.model, operation: target.operation, kind: target.kind ?? 'video' },
    proof: receipt,
  });
}
