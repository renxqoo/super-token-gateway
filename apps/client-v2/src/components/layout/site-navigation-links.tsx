import { Popover } from '@base-ui/react/popover';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/cn';
import { matchDocumentationPath } from '../../lib/documentation';
import { usePathname } from '../../lib/navigation';
import {
  PublishedLink,
  usePublishedNavigationMenu,
  type PublicNavigationItem,
} from '../../modules/site';
import { useHeaderLabels } from './site-header-labels';

const modelMenuHover = { openOnHover: true, delay: 120, closeDelay: 120 };

function normalizedNavPath(value: string) {
  return value.split(/[?#]/)[0]?.replace(/\/+$/, '') || '/';
}

function activeNavigationIndex(items: PublicNavigationItem[], rawPathname: string) {
  const pathname = normalizedNavPath(rawPathname);
  let activeIndex = -1;
  let activeLength = -1;
  for (const [index, item] of items.entries()) {
    if (item.link.kind !== 'internal' || matchDocumentationPath(item.link.path)) continue;
    const path = normalizedNavPath(item.link.path);
    if (
      (path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`)) &&
      path.length > activeLength
    ) {
      activeIndex = index;
      activeLength = path.length;
    }
  }
  return activeIndex;
}

function isModelsDirectory({ link }: PublicNavigationItem) {
  return link.kind === 'internal' && !link.anchor && /^\/models\/?$/.test(link.path);
}

export function SiteNavigationLinks({
  layout,
  modelsOpen = false,
  onNavigate,
}: {
  layout: 'inline' | 'menu';
  modelsOpen?: boolean;
  onNavigate?: () => void;
}) {
  const items = usePublishedNavigationMenu()?.items ?? [];
  const pathname = usePathname() ?? '/';
  const labels = useHeaderLabels();
  const activeIndex = activeNavigationIndex(
    items,
    pathname === '/creative-hub' &&
      !items.some(({ link }) => link.kind === 'internal' && link.path === pathname)
      ? '/create'
      : pathname,
  );
  const modelsIndex = items.findIndex(isModelsDirectory);
  return items.map(({ id, link, target }, index) => {
    const current = index === activeIndex;
    const props = {
      link,
      target,
      rel: target === '_blank' ? 'noopener noreferrer' : undefined,
      'aria-current': current ? ('page' as const) : undefined,
      onNavigate,
    };
    if (layout === 'menu') {
      return (
        <PublishedLink
          key={id}
          {...props}
          className="flex min-h-11 scroll-my-1.5 items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 font-medium text-foreground wrap-anywhere hover:bg-surface-low aria-[current=page]:bg-surface-low aria-[current=page]:font-semibold aria-[current=page]:text-brand-teal"
        >
          <span className="min-w-0 leading-5">{link.label}</span>
          <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
        </PublishedLink>
      );
    }
    const models = index === modelsIndex;
    const active = modelsOpen ? models : current;
    const destination = (
      <PublishedLink
        {...props}
        title={link.label}
        className={cn(
          'block max-w-52 truncate leading-[4rem] focus-visible:-outline-offset-2',
          models ? 'ps-4 xl:ps-5' : 'px-4 xl:px-5',
        )}
      />
    );
    return (
      <span
        key={id}
        className={cn(
          'relative inline-flex h-16 shrink-0 items-center text-sm font-medium transition-colors xl:text-[15px]',
          active
            ? 'text-brand-teal after:pointer-events-none after:absolute after:inset-x-4 after:bottom-0 after:h-0.5 after:bg-current xl:after:inset-x-5'
            : 'text-muted-foreground hover:text-foreground',
        )}
      >
        {models ? (
          <Popover.Trigger
            {...modelMenuHover}
            render={destination}
            nativeButton={false}
            role="link"
            onClick={(event) => event.preventBaseUIHandler()}
          />
        ) : (
          destination
        )}
        {models && (
          <Popover.Trigger
            {...modelMenuHover}
            aria-expanded={modelsOpen}
            aria-label={labels('models')}
            className="inline-flex h-full w-9 items-center justify-center hover:text-brand-teal focus-visible:-outline-offset-2"
          >
            <ChevronDown
              className={cn(
                'size-3.5 motion-safe:transition-transform',
                modelsOpen && 'rotate-180',
              )}
              aria-hidden="true"
            />
          </Popover.Trigger>
        )}
      </span>
    );
  });
}
