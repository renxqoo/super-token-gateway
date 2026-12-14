import type { PublicSocialLink } from './site-contract';

export function PublishedSocialLinks({ links }: { links: readonly PublicSocialLink[] }) {
  if (links.length === 0) return null;
  return (
    <ul className="flex max-w-full flex-wrap items-center gap-x-4 gap-y-1 text-[13px] leading-[22px] text-footer-muted">
      {links.map((link) => (
        <li key={link.id} className="min-w-0 max-w-full">
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-10 max-w-full items-center gap-2 rounded-sm py-1 wrap-anywhere transition-colors hover:text-footer-foreground hover:underline hover:underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            {link.icon && (
              <img
                src={link.icon.url}
                alt=""
                width={20}
                height={20}
                loading="lazy"
                className="size-5 shrink-0 object-contain"
              />
            )}
            <span>{link.label}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
