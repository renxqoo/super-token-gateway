'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { PublishedLink, usePublishedSite } from '../../modules/site';
import { useTranslations } from '../../lib/i18n';
import { CookieSettings } from '../../modules/consent';
import { Wordmark } from './wordmark';

interface SiteFooterProps {
  modelDirectory?: ReactNode;
  legalLinks?: ReactNode;
  socialLinks?: ReactNode;
  topDivider?: boolean;
}

function useFooterWordmarkReveal() {
  const [revealed, setRevealed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const target = ref.current;
    if (!target) return () => {};
    if (typeof IntersectionObserver === 'undefined') {
      const frame = window.requestAnimationFrame(() => setRevealed(true));
      return () => window.cancelAnimationFrame(frame);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (!entry) return;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.1) {
          setRevealed(true);
        } else if (!entry.isIntersecting && entry.intersectionRatio === 0) {
          setRevealed(false);
        }
      },
      { threshold: [0, 0.1] },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  return { ref, revealed };
}

export function SiteFooter({ modelDirectory, legalLinks, socialLinks }: SiteFooterProps) {
  const t = useTranslations('site');
  const footer = useTranslations('siteFooter');
  const site = usePublishedSite();
  const [year] = useState(() => new Date().getFullYear());
  const { ref: wordmarkRef, revealed: wordmarkRevealed } = useFooterWordmarkReveal();

  return (
    <footer
      id="site-footer"
      className="relative overflow-hidden bg-[#0B0E14] pt-16 pb-0 text-slate-400 group-[.cli-mcp-page]/site:bg-[#0b0d12] dark:bg-footer-background dark:text-footer-muted dark:group-[.cli-mcp-page]/site:bg-footer-background"
    >
      <div
        aria-hidden="true"
        data-revealed={wordmarkRevealed ? 'true' : 'false'}
        className={cn(
          'pointer-events-none absolute inset-x-0 bottom-[-60px] h-[340px] group-[.cli-mcp-page]/site:hidden bg-[radial-gradient(ellipse_55%_75%_at_50%_100%,rgba(56,189,248,0.065),transparent_72%)] dark:grayscale transition-[opacity,scale,translate] ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:translate-y-0 motion-reduce:scale-100 motion-reduce:opacity-100 motion-reduce:transition-none',
          wordmarkRevealed
            ? 'translate-y-0 scale-100 opacity-100 duration-[1000ms]'
            : 'translate-y-6 scale-95 opacity-0 duration-0',
        )}
      />

      <div className="relative z-10 mx-auto max-w-[1192px] px-6 group-[.cli-mcp-page]/site:max-w-7xl lg:group-[.cli-mcp-page]/site:px-8">
        <div className="grid grid-cols-1 items-start gap-x-5 gap-y-9 border-b border-white/10 pb-14 wrap-anywhere min-[360px]:grid-cols-2 md:grid-cols-[1.1fr_2.3fr_1fr] lg:grid-cols-[1.1fr_5fr_1fr] lg:gap-x-6 group-[.cli-mcp-page]/site:pb-12">
          <div className="min-w-0 space-y-4">
            <Wordmark tone="dark" />
            <p className="max-w-[320px] text-[13.5px] leading-[1.6] text-[#94A3B8] dark:text-footer-muted">
              {t('brandLine')}
            </p>
            {socialLinks}
          </div>

          {modelDirectory}

          <div className="min-w-0 space-y-7 text-[13.5px] text-footer-muted">
            <div className="space-y-3">
              <h3 className="text-sm leading-6 font-medium text-white">{footer('legal')}</h3>
              {legalLinks}
              <CookieSettings />
            </div>

            {site?.footer.groups
              .filter((group) => group.links.length > 0)
              .map((group) => (
                <div key={group.id} className="space-y-3">
                  <h3 className="text-sm leading-6 font-medium text-white">{group.title}</h3>
                  <ul className="flex flex-col items-start gap-2.5">
                    {group.links.map((link, index) => (
                      <li key={index}>
                        <PublishedLink link={link} className="transition-colors hover:text-white" />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
          </div>
        </div>

        <div className="flex flex-col items-center justify-between gap-4 pt-7 pb-5 text-[12px] text-slate-500 sm:flex-row dark:text-text-tertiary">
          <span>
            © {year} OneAster. {t('copyright')}
          </span>
          {site?.apiBaseUrl && (
            <div className="flex max-w-full flex-wrap items-center justify-center gap-4">
              <span className="font-mono-tabular text-slate-400 dark:text-footer-muted">
                {site.apiBaseUrl.replace(/^https?:\/\//u, '')}
              </span>
            </div>
          )}
        </div>
      </div>

      <div
        ref={wordmarkRef}
        aria-hidden="true"
        className="pointer-events-none relative z-10 mx-auto w-full max-w-[1192px] overflow-hidden px-6 pt-3 select-none"
      >
        <div className="flex w-full translate-y-[18%] justify-center group-[.cli-mcp-page]/site:translate-y-0">
          <span
            id="footer-wordmark"
            dir="ltr"
            data-revealed={wordmarkRevealed ? 'true' : 'false'}
            className={cn(
              'block bg-gradient-to-b from-white/[0.21] via-white/[0.075] to-transparent bg-clip-text pe-[0.048em] font-heading text-[clamp(64px,20.3vw,258px)] leading-[0.80] font-extrabold tracking-[-0.048em] whitespace-nowrap text-transparent transition-[translate,opacity] ease-[cubic-bezier(0.16,1,0.3,1)] will-change-[translate,opacity] motion-reduce:translate-y-0 motion-reduce:opacity-100 motion-reduce:transition-none xl:text-[265px]',
              'group-[.cli-mcp-page]/site:bg-none group-[.cli-mcp-page]/site:text-[clamp(56px,15vw,192px)] group-[.cli-mcp-page]/site:text-white/[0.025]',
              wordmarkRevealed
                ? 'translate-y-0 opacity-100 duration-[900ms]'
                : 'translate-y-[82%] opacity-0 duration-0',
            )}
          >
            OneAster
          </span>
        </div>
      </div>

      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 h-16 group-[.cli-mcp-page]/site:hidden bg-gradient-to-t from-[#0B0E14] via-[#0B0E14]/65 to-transparent"
      />
    </footer>
  );
}
