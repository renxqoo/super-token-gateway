import { ContentReadError } from '../../lib/content/content-error';
import { isContentTimestamp } from '../../lib/content/content-timestamp';
import { hasControlCharacters, isRecord } from '../../lib/validation';
import type { PublicLink } from '../site';
import type { AnnouncementFeed, PublicAnnouncement } from './announcement-contract';

function invalid(): never {
  throw new ContentReadError('invalid-response');
}
function text(value: unknown, maximum = 100000) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) invalid();
  return value;
}
function time(value: unknown) {
  if (!isContentTimestamp(value) || !value.endsWith('Z')) invalid();
  return value;
}
function nullableTime(value: unknown) {
  return value === null ? null : time(value);
}
function choice<const T extends string>(value: unknown, choices: readonly T[]): T {
  const found = choices.find((candidate) => candidate === value);
  if (found === undefined) invalid();
  return found;
}
function internalPath(value: unknown) {
  const path = text(value, 2048);
  try {
    const decoded = decodeURIComponent(path);
    if (
      !path.startsWith('/') ||
      path.startsWith('//') ||
      /[\\\s]/.test(path) ||
      hasControlCharacters(path) ||
      !decoded.startsWith('/') ||
      decoded.startsWith('//') ||
      decoded.includes('\\') ||
      hasControlCharacters(decoded) ||
      (decoded.split(/[?#]/)[0] ?? '').split('/').some((part) => part === '.' || part === '..')
    )
      invalid();
  } catch {
    invalid();
  }
  return path;
}
function parseLink(value: unknown): PublicLink {
  if (!isRecord(value)) invalid();
  const kind = choice(value.kind, ['internal', 'external', 'action']);
  const label = text(value.label);
  if (kind === 'external') return { kind, label, url: externalUrl(value.url) };
  if (kind === 'action')
    return {
      kind,
      label,
      action: choice(value.action, ['console']),
      ...(value.section == null
        ? {}
        : { section: choice(value.section, ['overview', 'keys', 'usage']) }),
    };
  const path = internalPath(value.path);
  const anchor = value.anchor == null ? undefined : text(value.anchor, 120);
  if (anchor !== undefined && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(anchor)) invalid();
  return { kind, label, path, ...(anchor === undefined ? {} : { anchor }) };
}
function externalUrl(value: unknown) {
  const url = text(value, 2048);
  try {
    const parsed = new URL(url);
    if (
      !/^https:\/\//i.test(url) ||
      /[\\\s]/.test(url) ||
      hasControlCharacters(url) ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password
    )
      invalid();
  } catch {
    invalid();
  }
  return url;
}
function parseAnnouncement(value: unknown): PublicAnnouncement {
  if (!isRecord(value)) invalid();
  return {
    id: text(value.id, 120),
    versionId: text(value.versionId, 120),
    updatedAt: time(value.updatedAt),
    message: text(value.message, 300),
    icon: choice(value.icon, ['none', 'megaphone', 'gift', 'sparkles', 'info']),
    theme: choice(value.theme, ['brand', 'dark', 'light']),
    link: value.link === null ? null : parseLink(value.link),
    endsAt: nullableTime(value.endsAt),
  };
}
export function parseAnnouncementFeed(value: unknown): AnnouncementFeed {
  if (!isRecord(value) || !Array.isArray(value.announcements) || value.announcements.length > 1000)
    invalid();
  const announcements = value.announcements.map(parseAnnouncement);
  if (new Set(announcements.map((item) => item.id)).size !== announcements.length) invalid();
  return { announcements, nextChangeAt: nullableTime(value.nextChangeAt) };
}
