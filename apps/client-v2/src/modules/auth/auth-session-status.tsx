'use client';

import { Button } from '../../components/ui/button';
import { Spinner } from '../../components/ui/spinner';
import { useTranslations } from '../../lib/i18n';
import { AuthErrorMessage } from './auth-error-message';
import type { AuthView } from './session';

export function AuthSessionStatus({
  status,
  error,
  onRetry,
}: Pick<AuthView, 'status' | 'error'> & {
  onRetry: () => void;
}) {
  const t = useTranslations('auth');
  return (
    <div className="mx-auto grid max-w-sm gap-4 px-6 py-20" aria-busy={status === 'restoring'}>
      {status === 'unavailable' ? (
        <>
          {error && <AuthErrorMessage error={error} />}
          <Button variant="outline" onClick={onRetry}>
            {t('retry')}
          </Button>
        </>
      ) : (
        <Spinner aria-label={t('loadingSession')} className="size-6 justify-self-center" />
      )}
    </div>
  );
}
