import { isUuid } from '../../lib/validation';

const paths = new Set([
  '/create',
  '/studio',
  '/console',
  '/console/keys',
  '/console/teams',
  '/console/profile',
  '/console/usage',
  '/console/billing',
  '/console/support',
  '/console/support/new',
  '/console/support/manage',
  '/console/billing/ledger',
]);

export function getAuthReturnTo(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    !value.startsWith('/') ||
    value.startsWith('//')
  )
    return '/console';
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 32 || code === 127 || character === '\\') return '/console';
  }
  try {
    const url = new URL(value, 'https://oneaster.invalid');
    if (url.origin !== 'https://oneaster.invalid' || !isKnownReturnPath(url.pathname))
      return '/console';
    if (['/create', '/studio'].includes(url.pathname) && !validCreationQuery(url.searchParams))
      return '/console';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/console';
  }
}

function isPaymentOrderPath(path: string) {
  const prefix = '/console/recharges/';
  return path.startsWith(prefix) && isUuid(path.slice(prefix.length));
}

function isTeamWorkspacePath(path: string) {
  const prefix = '/console/teams/';
  if (!path.startsWith(prefix)) return false;
  const parts = path.slice(prefix.length).split('/');
  const [teamId, section] = parts;
  if (!teamId || !isUuid(teamId)) return false;
  if (parts.length === 1) return true;
  if (parts.length !== 2) return false;
  return (
    section === 'usage' || section === 'keys' || section === 'billing' || section === 'members'
  );
}

function isKnownReturnPath(path: string) {
  return (
    paths.has(path) ||
    isPaymentOrderPath(path) ||
    isTeamWorkspacePath(path) ||
    /^\/console\/support\/(?:manage\/)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(path) ||
    /^\/models\/[a-z0-9-]{1,120}$/.test(path)
  );
}

function validCreationQuery(params: URLSearchParams) {
  const rules: Record<string, (value: string) => boolean> = {
    model: (value) => value.length <= 120 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value),
    kind: (value) => ['image', 'video', 'audio', 'text'].includes(value),
    page: (value) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger((Number(value) - 1) * 20),
    continuation: isUuid,
    showcase: isUuid,
  };
  return [...params.keys()].every(
    (key) =>
      Object.hasOwn(rules, key) &&
      params.getAll(key).length === 1 &&
      rules[key]?.(params.get(key) ?? ''),
  );
}
