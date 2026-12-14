import { useAccountQueryScope } from '../../../lib/query';
import { useConsoleErrorRecovery } from '../account';
import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../../../components/ui/dialog';
import { Button } from '../../../components/ui/button';
import { useTranslations } from '../../../lib/i18n';
import { ConsoleResourceError } from '../index';
import type { AuthResult } from '../../auth';
import type { CoreKey, KeysActions } from './core-keys-contract';

export function CoreRevokeKeyDialog({
  apiKey,
  actions,
  onClose,
  onRevoked,
}: {
  apiKey: CoreKey;
  actions: KeysActions;
  onClose: () => void;
  onRevoked: () => void;
}) {
  const scope = useAccountQueryScope();
  const t = useTranslations('console.keyPage');
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<AuthResult<null> | null>(null);
  useConsoleErrorRecovery(result && !result.ok ? result.error : null);
  const lifetime = useRef({ active: false, pending: false });
  useEffect(() => {
    const { current } = lifetime;
    current.active = true;
    return () => {
      current.active = false;
    };
  }, []);
  function close() {
    lifetime.current.active = false;
    onClose();
  }
  async function revoke() {
    if (lifetime.current.pending || !lifetime.current.active) return;
    const current = scope.capture();
    if (!current()) return;
    lifetime.current.pending = true;
    setPending(true);
    setResult(null);
    let response: AuthResult<null>;
    try {
      response = await actions.revoke(apiKey.id);
    } catch {
      response = { ok: false, error: { kind: 'network' } };
    }
    lifetime.current.pending = false;
    if (!lifetime.current.active || !current()) return;
    setPending(false);
    if (response.ok) onRevoked();
    else setResult(response);
  }
  return (
    <Dialog
      title={t('revokeTitle')}
      closeLabel={t('close')}
      size="compact"
      headerBorder={false}
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <p className="text-sm leading-relaxed text-on-surface-variant">
        {t('liveRevokeDescription', { name: apiKey.name })}
      </p>
      {result && !result.ok && (
        <ConsoleResourceError error={result.error} onRetry={() => void revoke()} />
      )}
      <div
        className="mt-6 flex justify-end gap-2.5 border-t border-outline-variant/20 pt-5"
        aria-busy={pending}
      >
        <Button
          type="button"
          variant="ghost"
          onClick={close}
          className="h-10 rounded-full px-4 text-sm font-medium text-on-surface-variant hover:bg-surface-low hover:text-foreground"
        >
          {t('cancel')}
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={pending}
          onClick={() => void revoke()}
          className="h-10 rounded-full px-5 text-sm font-semibold"
        >
          {t(pending ? 'revoking' : 'confirmRevoke')}
        </Button>
      </div>
    </Dialog>
  );
}
