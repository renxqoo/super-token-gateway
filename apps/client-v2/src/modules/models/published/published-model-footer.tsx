'use client';

import { Link } from '../../../lib/navigation';
import { useTranslations } from '../../../lib/i18n';
import type { ModelFooterGroup } from '../model-footer-contract';

export function PublishedModelFooter({ groups }: { groups: ModelFooterGroup[] | null }) {
  const t = useTranslations('site');
  return (
    <nav
      aria-label={t('models')}
      className="grid min-w-0 grid-cols-1 gap-x-5 gap-y-7 text-sm leading-6 wrap-anywhere max-md:order-first max-md:col-span-full min-[360px]:grid-cols-2 lg:grid-cols-4 lg:gap-x-6"
    >
      {groups?.length ? (
        groups.map(({ category, label, models }) => (
          <section key={category} className="min-w-0">
            <h2 className="font-normal text-slate-400 dark:text-footer-muted">
              <Link
                href={`/models?category=${category}`}
                prefetch={false}
                className="transition-colors hover:text-white hover:underline focus-visible:outline-white"
              >
                {label}
              </Link>
            </h2>
            <ul className="mt-2 text-footer-foreground/85">
              {models.map(({ slug, name }) => (
                <li key={slug}>
                  <Link
                    href={`/models/${slug}`}
                    prefetch={false}
                    className="block w-fit max-w-full py-2 transition-colors hover:text-white hover:underline focus-visible:outline-white lg:py-1.5"
                  >
                    <bdi>{name}</bdi>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))
      ) : (
        <Link href="/models" prefetch={false} className="w-fit text-white hover:underline">
          {t('models')}
        </Link>
      )}
    </nav>
  );
}
