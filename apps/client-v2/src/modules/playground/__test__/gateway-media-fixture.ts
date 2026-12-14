import { access } from './gateway-fixture';
import type { UploadedReference } from '../contract';
import { referenceProof } from '../service/reference-proof.server';

export function signedReference(
  model: string,
  operation: string,
  {
    name = 'fixture',
    role = 'reference',
  }: { name?: string; role?: UploadedReference['role'] } = {},
): UploadedReference {
  const reference = {
    url: `https://tempfile.redpandaai.co/oneaster/references/${name}.png`,
    mime_type: 'image/png' as const,
    size_bytes: 70,
    width: 1,
    height: 1,
    expires_at: Math.floor(Date.now() / 1000) + 86400,
    role,
    receipt: '',
  };
  reference.receipt = `${Buffer.from(JSON.stringify({ v: 1, ...reference })).toString('base64url')}.${'a'.repeat(64)}`;
  return { ...reference, proof: referenceProof(access, { model, operation }, reference) };
}
