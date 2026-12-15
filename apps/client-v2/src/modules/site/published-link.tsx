'use client';
import type { ComponentProps } from 'react';
import { Link } from '../../lib/navigation';
import { getConsoleEntryHref, getConsoleHref } from '../console/routes';
import { useAnonymousConsoleEntry } from './console-entry-context';
import type { PublicLink } from './site-contract';
import { matchDocumentationPath } from '../../lib/documentation';
import { usePublishedSite } from './site-publication-provider';
function publicLinkHref(link: PublicLink, docsUrl?: string) {
  if (link.kind === 'external') return link.url;
  if (link.kind === 'action')
    return getConsoleHref(link.section === 'overview' ? 'dashboard' : link.section);
  if (matchDocumentationPath(link.path)) return docsUrl;
  return link.anchor === undefined ? link.path : `${link.path.split('#')[0]}#${link.anchor}`;
}
export function PublishedLink({
  link,
  children,
  onNavigate,
  ...props
}: Omit<ComponentProps<'a'>, 'href'> & { link: PublicLink; onNavigate?: () => void }) {
  const anonymous = useAnonymousConsoleEntry();
  const target = publicLinkHref(link, usePublishedSite()?.header.docsUrl);
  if (!target) return null;
  const isConsole = link.kind !== 'external' && /^\/console(?:[/?#]|$)/.test(target);
  const href = isConsole ? getConsoleEntryHref(target, anonymous) : target;
  if (link.kind === 'external' || target.startsWith('https://'))
    return (
      <a
        {...props}
        href={href}
        onClick={(event) => {
          props.onClick?.(event);
          if (!event.defaultPrevented) onNavigate?.();
        }}
      >
        {children ?? link.label}
      </a>
    );
  return (
    <Link
      {...props}
      href={href}
      prefetch={false}
      onClick={(event) => {
        props.onClick?.(event);
        if (!event.defaultPrevented) onNavigate?.();
      }}
    >
      {children ?? link.label}
    </Link>
  );
}
