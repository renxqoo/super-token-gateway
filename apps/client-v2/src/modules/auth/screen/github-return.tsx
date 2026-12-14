'use client';

import { useEffect, useEffectEvent, useRef } from 'react';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { Spinner } from '../../../components/ui/spinner';
import type { AuthResult } from '../auth-contract';
import { gitHubLoginPage } from '../github-login-contract';
import { runGitHubBrowserMutation } from './github-browser-mutation';

export function GitHubReturn({
  finish,
  receipt,
}: {
  finish: (receipt: string) => Promise<AuthResult<string>>;
  receipt: string;
}) {
  const t = useTranslations('auth');
  const locale = useLocale();
  const operation = useRef<Promise<AuthResult<string>> | null>(null);
  const complete = useEffectEvent(() => {
    operation.current ??= runGitHubBrowserMutation(() => finish(receipt));
    return operation.current;
  });
  const navigate = useEffectEvent((result: AuthResult<string>) => {
    window.location.replace(result.ok ? result.data : gitHubLoginPage(locale, null, 'failed'));
  });
  useEffect(() => {
    let active = true;
    async function follow() {
      const result = await complete();
      if (active) navigate(result);
    }
    void follow();
    return () => {
      active = false;
    };
  }, []);
  return (
    <main
      id="main"
      role="status"
      className="flex min-h-svh flex-col items-center justify-center gap-3 bg-background px-6 text-center text-sm text-muted-foreground"
    >
      <Spinner className="size-6 text-foreground" />
      <span>{t('loadingSession')}</span>
    </main>
  );
}
