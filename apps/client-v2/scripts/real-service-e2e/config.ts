import { lstatSync, readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';

export function realServiceLocales() {
  const locales = (process.env.ONEASTER_REAL_LOCALES ?? 'en').split(',');
  if (
    locales.length === 0 ||
    locales.some((locale) => !/^[a-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(locale)) ||
    new Set(locales).size !== locales.length
  )
    throw new Error('ONEASTER_REAL_LOCALES must contain unique locale codes');
  return locales;
}

function readOrigin(name: string) {
  return parseOrigin(process.env[name], name);
}

function parseOrigin(value: string | undefined, name: string) {
  if (!value) throw new Error(`${name} is required for real service acceptance`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid service origin`);
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new Error(`${name} must be an HTTP or HTTPS origin without credentials`);
  return url.origin;
}

export function realServiceTestIgnore(locale: string, viewport: string) {
  const preview = process.env.ONEASTER_REAL_PREVIEW === 'true';
  if (
    (preview || process.env.ONEASTER_REAL_CMS_HA === 'true') &&
    !realServiceLocales().includes('en')
  )
    throw new Error('Real preview or CMS HA acceptance requires the en locale');
  const desktop = locale === 'en' && viewport === 'desktop';
  return [
    ...(desktop ? [] : ['**/documentation.real.ts']),
    ...(desktop && preview ? [] : ['**/preview.real.ts']),
    ...(desktop && process.env.ONEASTER_REAL_CMS_HA === 'true' ? [] : ['**/cms-ha.real.ts']),
  ];
}

function readPrivateCmsFile() {
  const path = process.env.ONEASTER_REAL_CMS_ACCESS_FILE;
  if (!path) throw new Error('ONEASTER_REAL_CMS_ACCESS_FILE is required for real CMS acceptance');
  try {
    const info = lstatSync(path);
    if (
      !info.isFile() ||
      (info.mode & 0o777) !== 0o600 ||
      info.size > 8192 ||
      (process.getuid && info.uid !== process.getuid())
    )
      throw new Error('Invalid private file');
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
  } catch {
    throw new Error('The CMS access file must be a readable owned regular file with mode 0600');
  }
}
function privateValue(value: string) {
  const [quote] = value;
  if (quote === '"' || quote === "'") {
    if (value.length < 2 || value.at(-1) !== quote) throw new Error('Invalid CMS access quoting');
    return value.slice(1, -1);
  }
  if (value.endsWith('"') || value.endsWith("'")) throw new Error('Invalid CMS access quoting');
  return value;
}
export function readRealCmsAccess() {
  const values = new Map<string, string>();
  for (const raw of readPrivateCmsFile().split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const entry =
      /^(?:export\s+)?(ONEASTER_CONTENT_ORIGIN|CMS_EMAIL|CMS_PASSWORD|CMS_EXPIRED_PREVIEW_GRANT)\s*=\s*(.*)$/.exec(
        line,
      );
    if (!entry || values.has(entry[1]))
      throw new Error('The CMS access file must define each supported key once');
    values.set(entry[1], privateValue(entry[2]));
  }
  const email = values.get('CMS_EMAIL') ?? '';
  const password = values.get('CMS_PASSWORD') ?? '';
  if (!email || !password)
    throw new Error('The CMS access file requires nonempty CMS_EMAIL and CMS_PASSWORD');
  const cmsOrigin = parseOrigin(
    values.get('ONEASTER_CONTENT_ORIGIN'),
    'ONEASTER_CONTENT_ORIGIN in CMS access file',
  );
  const cms = new URL(cmsOrigin);
  if (cms.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(cms.hostname))
    throw new Error('The CMS API requires HTTPS or loopback HTTP');
  return {
    cmsOrigin,
    email,
    password,
    expiredGrant: values.get('CMS_EXPIRED_PREVIEW_GRANT') ?? '',
  };
}
export function registerRealServiceSecret(value: string) {
  if (value && privateSecrets.size < 128) privateSecrets.add(value);
}
const privateSecrets = new Set<string>();

export function readRealPreviewConfig() {
  const access = readRealCmsAccess();
  if (!/^[A-Za-z0-9_-]{43,1024}$/.test(access.expiredGrant))
    throw new Error('CMS_EXPIRED_PREVIEW_GRANT must be a real expired opaque grant');
  const slug = process.env.ONEASTER_REAL_PREVIEW_SLUG ?? '';
  if (slug.length > 120 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))
    throw new Error('ONEASTER_REAL_PREVIEW_SLUG is required and must name the preview model');
  const locale = process.env.ONEASTER_REAL_PREVIEW_LOCALE ?? 'en';
  if (!/^[a-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/.test(locale))
    throw new Error('ONEASTER_REAL_PREVIEW_LOCALE must be a valid published locale');
  const draftText = process.env.ONEASTER_REAL_PREVIEW_DRAFT_TEXT?.trim() ?? '';
  if (!draftText || draftText.length > 2000)
    throw new Error('ONEASTER_REAL_PREVIEW_DRAFT_TEXT is required for real draft acceptance');
  return { ...access, slug, locale, draftText };
}

export function realServiceConfig() {
  return {
    appOrigin: readOrigin('ONEASTER_REAL_APP_ORIGIN'),
    contentOrigin: readOrigin('ONEASTER_REAL_CONTENT_ORIGIN'),
    coreOrigin: readOrigin('ONEASTER_REAL_CORE_ORIGIN'),
    modelSlug: process.env.ONEASTER_REAL_MODEL_SLUG,
  };
}

export function readRealHaConfig() {
  const access = readRealCmsAccess();
  const peerOrigin = readOrigin('ONEASTER_REAL_CMS_PEER_ORIGIN');
  const peer = new URL(peerOrigin);
  if (peer.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(peer.hostname))
    throw new Error('The CMS peer requires HTTPS or loopback HTTP');
  if (peerOrigin === access.cmsOrigin)
    throw new Error('CMS HA acceptance requires two distinct process origins');
  if (access.cmsOrigin !== readOrigin('ONEASTER_REAL_CONTENT_ORIGIN'))
    throw new Error('CMS HA and client acceptance must target the same CMS deployment');
  return { ...access, peerOrigin };
}

export function readRealAccount() {
  const path = process.env.ONEASTER_REAL_ACCOUNT_FILE;
  if (!path) throw new Error('ONEASTER_REAL_ACCOUNT_FILE is required for real authentication');
  let account: unknown;
  try {
    account = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch {
    throw new Error('The real account file must be readable JSON');
  }
  if (
    typeof account !== 'object' ||
    account === null ||
    !('username' in account) ||
    !('password' in account) ||
    typeof account.username !== 'string' ||
    typeof account.password !== 'string' ||
    account.username.length === 0 ||
    account.password.length === 0
  )
    throw new Error('The real account file requires nonempty username and password fields');
  return { username: account.username, password: account.password };
}

export function redactRealServiceText(value: string) {
  let text = value;
  if (process.env.ONEASTER_REAL_CMS_ACCESS_FILE) {
    try {
      const access = readRealCmsAccess();
      for (const secret of [access.email, access.password, access.expiredGrant])
        if (secret) text = text.replaceAll(secret, '[CMS credential redacted]');
    } catch {
      return '[diagnostic redacted: CMS access requires a readable mode 0600 file]';
    }
  }
  if (process.env.ONEASTER_REAL_ACCOUNT_FILE) {
    try {
      const account = readRealAccount();
      for (const secret of [account.username, account.password])
        text = text.replaceAll(secret, '[redacted]');
    } catch {
      return '[diagnostic redacted: account file unavailable]';
    }
  }
  for (const secret of privateSecrets) text = text.replaceAll(secret, '[credential redacted]');
  return stripVTControlCharacters(text)
    .replace(/oneaster\.content-preview\s*=\s*[^;\s"'<>]+/gi, '[preview cookie redacted]')
    .replace(/\bgrant[=:]\s*[A-Za-z0-9_-]{43,1024}/gi, '[preview grant redacted]')
    .replace(/https?:\/\/[^\s"'<>]+/g, (address) => {
      try {
        const url = new URL(address);
        return `${url.origin}${url.pathname}`;
      } catch {
        return '[url redacted]';
      }
    })
    .replace(/\b(?:Bearer\s+|sk-)[A-Za-z0-9_.-]+/gi, '[credential redacted]');
}
