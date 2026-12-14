'use client';

import type { ReactNode } from 'react';
import { Link } from '../../lib/navigation';
import { cn } from '../../lib/cn';
import { useTranslations } from '../../lib/i18n';
import { AuthForm } from './auth-form';
import { AuthShowcase, type AuthShowcaseRate } from './auth-showcase';
import type { AuthFormProps, AuthMode } from './auth-form';
import type { AuthResult, AuthSiteStatus } from './auth-contract';

export interface AuthPageProps extends Omit<AuthFormProps, 'siteStatus'> {
  siteStatus: AuthResult<AuthSiteStatus>;
  switchHref?: string;
  showcaseRates?: readonly AuthShowcaseRate[];
  onNavigate?: () => void;
  alternateForm?: ReactNode;
  loginOption?: ReactNode;
}

export function AuthPage({
  mode,
  siteStatus,
  switchHref,
  showcaseRates,
  onNavigate,
  alternateForm,
  loginOption,
  ...formProps
}: AuthPageProps) {
  const t = useTranslations('auth');
  const p = useTranslations('authPage');
  const resolvedSwitchHref = switchHref ?? (mode === 'login' ? '/register' : '/login');
  const isLogin = mode === 'login';
  return (
    <main id="main" className="grid min-h-0 flex-1 grid-cols-1 bg-card lg:grid-cols-[52%_48%]">
      <section className="flex min-h-0 min-w-0 flex-col justify-between bg-card px-8 py-9 sm:px-14">
        <div
          className={cn(
            'mx-auto my-auto flex w-full flex-col py-8',
            isLogin ? 'max-w-[480px]' : 'max-w-[490px]',
          )}
        >
          <AuthModeSwitch mode={mode} switchHref={resolvedSwitchHref} onNavigate={onNavigate} />

          <div className="mb-7">
            <h1 className="font-heading text-[34px] leading-[1.15] font-bold tracking-[-0.03em] text-foreground">
              {t(`${mode}.title`)}
            </h1>
            <p
              className={cn(
                'text-[15px] text-on-surface-variant',
                isLogin ? 'mt-2.5 leading-[1.55]' : 'mt-2 leading-relaxed',
              )}
            >
              {isLogin ? p('loginSubtitle') : p('registerSubtitle')}
            </p>
          </div>

          {!alternateForm && loginOption}

          {alternateForm ?? (
            <AuthForm
              key={mode}
              mode={mode}
              siteStatus={siteStatus.ok ? siteStatus.data : undefined}
              {...formProps}
            />
          )}

          {alternateForm && loginOption}

          <AuthSwitchPrompt mode={mode} switchHref={resolvedSwitchHref} onNavigate={onNavigate} />
        </div>

        <footer className="flex w-full flex-wrap items-center justify-between gap-3 pt-4 text-[12.5px] text-outline">
          <span>{t('footer')}</span>
          <div className="flex items-center gap-2">
            <Link
              href="/legal/terms"
              onNavigate={onNavigate}
              className="transition-colors hover:text-foreground"
            >
              {p('terms')}
            </Link>
            <span aria-hidden="true">·</span>
            <Link
              href="/legal/privacy"
              onNavigate={onNavigate}
              className="transition-colors hover:text-foreground"
            >
              {p('privacy')}
            </Link>
          </div>
        </footer>
      </section>
      <AuthShowcase mode={mode} rates={showcaseRates} />
    </main>
  );
}

function AuthModeSwitch({
  mode,
  switchHref,
  onNavigate,
}: {
  mode: AuthMode;
  switchHref: string;
  onNavigate?: () => void;
}) {
  const t = useTranslations('auth');
  const isLogin = mode === 'login';
  return (
    <div
      className={cn(
        'inline-flex w-fit items-center rounded-full bg-surface-low p-1',
        isLogin ? 'mb-7' : 'mb-6',
      )}
    >
      {isLogin ? (
        <span className="rounded-full bg-card px-4 py-1.5 text-[13.5px] font-semibold text-foreground shadow-sm">
          {t('login.submit')}
        </span>
      ) : (
        <Link
          href={switchHref}
          prefetch={false}
          onNavigate={onNavigate}
          className="rounded-full px-4 py-1.5 text-[13px] font-medium text-on-surface-variant transition-colors hover:text-foreground"
        >
          {t('login.submit')}
        </Link>
      )}
      {mode === 'register' ? (
        <span className="rounded-full bg-card px-4 py-1.5 text-[13px] font-bold text-foreground shadow-sm">
          {t('register.submit')}
        </span>
      ) : (
        <Link
          href={switchHref}
          prefetch={false}
          onNavigate={onNavigate}
          className="rounded-full px-4 py-1.5 text-[13.5px] font-medium text-on-surface-variant transition-colors hover:text-foreground"
        >
          {t('register.submit')}
        </Link>
      )}
    </div>
  );
}

function AuthSwitchPrompt({
  mode,
  switchHref,
  onNavigate,
}: {
  mode: AuthMode;
  switchHref: string;
  onNavigate?: () => void;
}) {
  const t = useTranslations('auth');
  const p = useTranslations('authPage');
  if (mode === 'login') {
    return (
      <p className="mt-6 text-center text-[14px] text-on-surface-variant">
        {t('login.switchPrompt')}{' '}
        <Link
          href={switchHref}
          prefetch={false}
          onNavigate={onNavigate}
          className="ms-0.5 font-semibold text-brand-secondary transition-colors hover:text-brand-secondary-dim hover:underline"
        >
          {t('login.switchLink')}
        </Link>
      </p>
    );
  }
  const legal = createLegalRenderers(onNavigate);
  return (
    <p className="mt-5 text-center text-[13px] leading-relaxed text-on-surface-variant">
      {p.rich('registerLegal', legal)} {t('register.switchPrompt')}{' '}
      <Link
        href={switchHref}
        prefetch={false}
        onNavigate={onNavigate}
        className="font-semibold text-brand-secondary transition-colors hover:text-brand-secondary-dim hover:underline"
      >
        {t('register.switchLink')}
      </Link>
    </p>
  );
}

function createLegalRenderers(onNavigate?: () => void) {
  return {
    terms: (chunks: ReactNode) => (
      <Link
        href="/legal/terms"
        onNavigate={onNavigate}
        className="font-medium text-brand-secondary hover:underline"
      >
        {chunks}
      </Link>
    ),
    privacy: (chunks: ReactNode) => (
      <Link
        href="/legal/privacy"
        onNavigate={onNavigate}
        className="font-medium text-brand-secondary hover:underline"
      >
        {chunks}
      </Link>
    ),
  };
}
