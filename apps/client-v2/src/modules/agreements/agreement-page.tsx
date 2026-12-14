import { ContentRichText } from '../../components/content';
import { agreementContents } from './agreement-contents';
import type { Agreement } from './agreement';
import Link from 'next/link';
import { localizedPath } from '../../lib/localized-path';

export function AgreementPage({
  agreement,
  locale,
  updatedLabel,
  contentsLabel,
  structuredData,
}: {
  agreement: Agreement;
  locale: string;
  updatedLabel: string;
  contentsLabel: string;
  structuredData?: string | null;
}) {
  const { headings, headingIds } = agreementContents(agreement.content);
  const links = (
    <ol className="space-y-2.5">
      {headings.map((heading) => (
        <li key={heading.id} className={heading.level === 3 ? 'ps-4' : undefined}>
          <a
            href={`#${heading.id}`}
            className="rounded text-xs leading-5 text-on-surface-variant transition-colors hover:text-brand-teal focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            {heading.title}
          </a>
        </li>
      ))}
    </ol>
  );
  return (
    <main id="main" className="min-h-[70vh] bg-canvas px-6 pt-28 pb-20">
      {structuredData && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
      )}
      <div className="mx-auto grid max-w-[1160px] min-w-0 gap-10 lg:grid-cols-[minmax(0,1fr)_240px] lg:gap-12">
        <article
          lang="en"
          dir="ltr"
          className="min-w-0 rounded-[28px] bg-card p-7 ambient-shadow sm:p-11"
        >
          <header className="mb-8 border-b border-divider pb-7">
            <p className="font-mono-tabular mb-2 text-xs font-semibold tracking-widest text-brand-teal uppercase">
              Legal &amp; Compliance
            </p>
            <h1 className="mb-3 font-heading text-3xl font-extrabold tracking-tight text-foreground sm:text-4xl">
              {agreement.title}
            </h1>
            <p className="font-mono-tabular text-xs text-text-tertiary">
              <time dateTime={agreement.lastUpdated}>{updatedLabel}</time>
            </p>
          </header>
          {headings.length > 0 && (
            <details className="mb-8 rounded-2xl bg-surface-low p-4 lg:hidden">
              <summary className="cursor-pointer rounded text-xs font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-ring">
                {contentsLabel}
              </summary>
              <nav aria-label={contentsLabel} className="pt-3">
                {links}
              </nav>
            </details>
          )}
          <ContentRichText
            content={agreement.content}
            headingIds={headingIds}
            renderLink={({ href, ...props }) => {
              const match = /^\/en\/legal\/([a-z0-9]+(?:-[a-z0-9]+)*)([?#].*)?$/.exec(href);
              if (!match || match[1].length > 120) return <a {...props} href={href} />;
              return (
                <Link
                  {...props}
                  href={localizedPath(locale, `/legal/${match[1]}${match[2] ?? ''}`)}
                />
              );
            }}
          />
        </article>
        {headings.length > 0 && (
          <aside lang="en" dir="ltr" className="hidden lg:block">
            <nav
              aria-label={contentsLabel}
              className="sticky top-28 max-h-[calc(100dvh-9rem)] overflow-y-auto rounded-[22px] bg-card p-5 ambient-card"
            >
              <p className="font-mono-tabular mb-4 text-[11px] font-semibold tracking-widest text-text-tertiary uppercase">
                {contentsLabel}
              </p>
              {links}
            </nav>
          </aside>
        )}
      </div>
    </main>
  );
}
