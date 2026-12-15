'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { getPathname, usePathname } from '../lib/navigation';
import { usePrepareNavigation } from '../lib/navigation-state';
import type { LanguageTargetResolver } from '../lib/i18n/locale-context';
import type { LanguagePublication } from './language-contract';

export function useLanguageNavigation({
  locale,
  publication,
  resolveTarget,
}: {
  locale: string;
  publication: LanguagePublication;
  resolveTarget?: LanguageTargetResolver;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState(false);
  const begin = useNavigationScope(pathname);
  const prepare = usePrepareNavigation();
  useLocalePreference(locale);
  return {
    pending,
    error,
    onLocaleChange(next: string) {
      if (next === locale || !publication.locales.some((entry) => entry.code === next)) return;
      const currentUrl = window.location.href;
      const href = `${pathname}${window.location.search}${window.location.hash}`;
      const isCurrent = begin();
      setError(false);
      const commit = (target: string | null) => {
        if (!isCurrent() || window.location.href !== currentUrl) return false;
        const destination = target === null ? null : getPathname({ locale: next, href: target });
        if (destination === null || !prepare(destination)) {
          setError(true);
          return false;
        }
        return destination;
      };
      if (!resolveTarget) {
        const path = commit(href);
        if (path) startTransition(() => router.replace(path, { scroll: false }));
        return;
      }
      startTransition(async () => {
        const target = await navigationTarget(resolveTarget, next, href);
        const path = commit(target);
        if (path) router.replace(path, { scroll: false });
      });
    },
  };
}

async function navigationTarget(
  resolve: LanguageTargetResolver | undefined,
  locale: string,
  href: string,
) {
  if (!resolve) return href;
  try {
    const result = await resolve(locale, href);
    return result.ok ? result.href : null;
  } catch {
    return null;
  }
}

function useLocalePreference(locale: string) {
  useEffect(() => {
    try {
      document.cookie = `oneaster.locale=${encodeURIComponent(locale)}; Path=/; Max-Age=31536000; SameSite=Lax`;
    } catch {}
  }, [locale]);
}

function useNavigationScope(pathname: string) {
  const scope = useRef({ pathname, generation: 0 });
  useEffect(() => {
    scope.current = { pathname, generation: scope.current.generation + 1 };
    return () => {
      scope.current.generation += 1;
    };
  }, [pathname]);
  return () => {
    const request = scope.current;
    const generation = ++request.generation;
    return () =>
      scope.current === request &&
      scope.current.pathname === pathname &&
      generation === request.generation;
  };
}
