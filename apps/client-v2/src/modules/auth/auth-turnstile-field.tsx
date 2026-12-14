import { useTranslations } from '../../lib/i18n';
import { Button } from '../../components/ui/button';
import type { useAuthTurnstile } from './use-auth-turnstile';

export function AuthTurnstileField({
  containerRef,
  phase,
  reset,
  disabled,
}: {
  disabled: boolean;
} & Pick<ReturnType<typeof useAuthTurnstile>, 'containerRef' | 'phase' | 'reset'>) {
  const t = useTranslations('auth');
  return (
    <div
      role="group"
      aria-label={t('turnstileLabel')}
      aria-busy={phase === 'loading'}
      className="grid min-w-0 gap-2 rounded-xl bg-surface-low/70 px-4 py-3"
      inert={disabled}
    >
      <span className="text-xs font-semibold text-foreground">{t('turnstileLabel')}</span>
      <div ref={containerRef} className="min-h-[65px] w-full" />
      {phase === 'failed' && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-xs font-medium text-destructive">
            {t('turnstileFailed')}
          </p>
          <Button variant="outline" size="sm" onClick={reset} disabled={disabled}>
            {t('retry')}
          </Button>
        </div>
      )}
    </div>
  );
}
