import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readAuthConfig, type AuthenticatedAccess } from '../../auth/server';
import { rejectRequest } from './errors.server';

interface ProofTarget {
  purpose: string;
  target: object;
  expires: number;
}
export function signProof(access: AuthenticatedAccess, options: ProofTarget) {
  const [key] = keys();
  return `${key.id}.${options.expires}.${digest(key.bytes, { access, ...options })}`;
}
export function validateProof(
  access: AuthenticatedAccess,
  {
    purpose,
    target,
    proof,
    maximumExpiry,
  }: Omit<ProofTarget, 'expires'> & { proof: string | null; maximumExpiry?: number },
) {
  const parts = proof && /^([\w-]{1,32})\.(\d{13})\.([\w-]{43})$/.exec(proof);
  if (
    !parts ||
    Number(parts[2]) <= Date.now() ||
    (maximumExpiry !== undefined && Number(parts[2]) !== maximumExpiry)
  )
    rejectRequest(403);
  const key = keys().find(({ id }) => id === parts[1]);
  if (!key) rejectRequest(403);
  const expected = digest(key.bytes, { access, purpose, target, expires: Number(parts[2]) });
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(parts[3]))) rejectRequest(403);
}
function keys() {
  const config = readAuthConfig();
  if (!config.ok || config.data.keys.length === 0) rejectRequest(503, 'preflight');
  return config.data.keys;
}
function digest(
  key: Uint8Array,
  { access, purpose, target, expires }: ProofTarget & { access: AuthenticatedAccess },
) {
  return createHmac('sha256', key)
    .update(
      JSON.stringify({
        purpose,
        owner: access.user.id,
        issuer: access.user.issuer,
        ...target,
        expires,
      }),
    )
    .digest('base64url');
}
