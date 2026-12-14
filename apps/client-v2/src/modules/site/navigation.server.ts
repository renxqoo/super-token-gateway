import 'server-only';
import type { PublicNavigationMenu } from './site-contract';
import { isContentId } from '../../lib/content/content-id';
import {
  contentRecord,
  contentText,
  contentList,
  contentChoice,
  contentTime,
  uniqueContent,
  invalidContent,
} from './service/content-values.server';
import { parsePublicLink } from './service/parse-public-content.server';

export function parseNavigationMenus(value: unknown): {
  'site-header': PublicNavigationMenu | null;
} {
  const menus = contentRecord(value);
  if (Object.keys(menus).some((key) => key !== 'site-header')) invalidContent();
  if (menus['site-header'] === null) return { 'site-header': null };
  const menu = contentRecord(menus['site-header']);
  exactKeys(menu, ['id', 'key', 'versionId', 'updatedAt', 'items']);
  if (menu.key !== 'site-header') invalidContent();
  const updatedAt = contentTime(menu.updatedAt);
  if (updatedAt === null) invalidContent();
  return {
    'site-header': {
      id: uuid(menu.id),
      key: menu.key,
      versionId: uuid(menu.versionId),
      updatedAt,
      items: uniqueContent(
        contentList(
          menu.items,
          (entry) => {
            const item = contentRecord(entry);
            exactKeys(item, ['id', 'link', 'target']);
            const link = contentRecord(item.link);
            let keys = ['kind', 'label', 'action', 'section'];
            if (link.kind === 'internal') keys = ['kind', 'label', 'path', 'anchor'];
            if (link.kind === 'external') keys = ['kind', 'label', 'url'];
            exactKeys(link, keys);
            contentText(link.label, 256);
            if (link.anchor === null || link.section === null) invalidContent();
            const parsed = parsePublicLink(link);
            if (parsed.kind === 'internal' && /\s/.test(decodeURIComponent(parsed.path)))
              invalidContent();
            if (parsed.kind === 'external' && !/^https:\/\//i.test(parsed.url)) invalidContent();
            return {
              id: uuid(item.id),
              link: parsed,
              target: contentChoice(item.target, ['_self', '_blank']),
            };
          },
          20,
        ),
        (item) => item.id,
      ),
    },
  };
}

function uuid(value: unknown) {
  if (!isContentId(value)) invalidContent();
  return value;
}

function exactKeys(value: Record<string, unknown>, keys: string[]) {
  if (Object.keys(value).some((key) => !keys.includes(key))) invalidContent();
}
