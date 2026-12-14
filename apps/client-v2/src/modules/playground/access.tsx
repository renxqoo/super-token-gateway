'use client';

import { useMessages } from 'next-intl';
import { useContext, useState, type ReactNode } from 'react';
import { Button } from '../../components/ui/button';
import { CreationStyle, MediaDialog } from './creation-style';
import { isGatewayIssuer } from '../../lib/gateway-issuer';
import { useTranslations } from '../../lib/i18n';
import { hasMessageNamespace } from '../../i18n/message-validation';
import playgroundContract from '../../i18n/message-contract/playground.json';
import { usePathname, useRouter } from '../../lib/navigation';
import { getAuthReturnTo, useAuth } from '../auth';
import type { PlaygroundIdentity } from './contract';

export interface PlaygroundAccess {
  identity: PlaygroundIdentity | null;
  restoring: boolean;
  requestSignIn: (trigger: HTMLElement | null, continuation?: () => string | undefined) => void;
}

export function PlaygroundScope({
  modelId,
  children,
}: {
  modelId: string;
  children: (access: PlaygroundAccess) => ReactNode;
}) {
  const { user, status, revision } = useAuth();
  const messages = useMessages();
  const t = useTranslations('studio');
  const identity =
    user && isGatewayIssuer(user.issuer) ? { id: user.id, issuer: user.issuer } : null;
  if (!hasMessageNamespace(messages, 'playground', playgroundContract))
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        {t('unavailable')}
      </p>
    );
  return (
    <ScopedAccess
      key={JSON.stringify([modelId, identity, revision])}
      identity={identity}
      restoring={status === 'restoring'}
    >
      {children}
    </ScopedAccess>
  );
}

function ScopedAccess({
  identity,
  restoring,
  children,
}: {
  identity: PlaygroundIdentity | null;
  restoring: boolean;
  children: (access: PlaygroundAccess) => ReactNode;
}) {
  const t = useTranslations('studio');
  const common = useTranslations('console.keyPage');
  const creation = useContext(CreationStyle);
  const router = useRouter();
  const pathname = usePathname();
  const [continuation, setContinuation] = useState<() => string | undefined>();
  const [login, setLogin] = useState(false);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  return (
    <>
      {children({
        identity,
        restoring,
        requestSignIn: (element, resume) => {
          setContinuation(() => resume);
          setTrigger(element);
          setLogin(true);
        },
      })}
      <MediaDialog
        title={t('loginTitle')}
        closeLabel={common('close')}
        open={login}
        onOpenChange={(open) => {
          if (!open) setLogin(false);
        }}
        finalFocus={() => trigger ?? true}
        size="compact"
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            className={
              creation
                ? 'min-h-11 rounded-full border-divider bg-surface-low text-foreground hover:bg-surface-container'
                : undefined
            }
            onClick={() => setLogin(false)}
          >
            {common('cancel')}
          </Button>
          <Button
            className={
              creation
                ? 'min-h-11 rounded-full bg-primary text-primary-foreground hover:bg-primary-hover'
                : undefined
            }
            onClick={() => {
              setLogin(false);
              router.push(
                `/login?next=${encodeURIComponent(getAuthReturnTo(continuation?.() ?? `${pathname}${window.location.search}#studio`))}`,
              );
            }}
          >
            {t('signIn')}
          </Button>
        </div>
      </MediaDialog>
    </>
  );
}
