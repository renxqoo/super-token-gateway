'use client';

import { useRef, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Dialog } from '../../../components/ui/dialog';
import { useTranslations } from '../../../lib/i18n';
import { useRouter } from '../../../lib/navigation';
import type { AccountProfile, AuthResult, PasswordVerificationMethod } from '../../auth';
import { ConsolePageHeading, ConsoleResourceError } from '../index';
import { AccountPasswordForm, type PasswordActions } from './account-password-form';
import { AccountGitHubSection, type GitHubAccountActions } from './account-github-section';
import {
  AccountOAuthConnections,
  ActiveSessionsPanel,
  DisplayNameEditor,
  type ActiveSessionView,
  type ProfileExtraActions,
} from './account-security-extras';

function ProfileSecurityFooter({
  hasPassword,
  verification,
  actions,
  onRetry,
}: {
  hasPassword: boolean;
  verification: AccountProfile['verification'];
  actions: PasswordActions;
  onRetry: () => void;
}) {
  const t = useTranslations('console.profile');
  return (
    <div className="mt-2 border-t border-surface-container pt-5">
      {!hasPassword && <p className="text-sm text-muted-foreground">{t('passwordNotSet')}</p>}
      {verification && !verification.ok && (
        <ConsoleResourceError error={verification.error} onRetry={onRetry} timeout={0} />
      )}
      {verification?.ok &&
        (verification.data.length > 0 ? (
          <AccountPasswordDialog
            key={verification.data.join(',')}
            methods={verification.data}
            actions={actions}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{t('verificationUnavailable')}</p>
        ))}
    </div>
  );
}

export function AccountProfilePage({
  result,
  actions,
  github,
  extras,
  sessions = [],
}: {
  result: AuthResult<AccountProfile>;
  actions: PasswordActions;
  github?: { actions: GitHubAccountActions; stage?: string; hasPasswordProof: boolean };
  extras?: ProfileExtraActions;
  sessions?: ActiveSessionView[];
}) {
  const t = useTranslations('console.profile');
  const auth = useTranslations('auth');
  const teams = useTranslations('teams');
  const router = useRouter();

  if (!result.ok) {
    return (
      <div className="space-y-6">
        <ConsolePageHeading title={t('title')} />
        <ConsoleResourceError error={result.error} onRetry={() => router.refresh()} timeout={0} />
      </div>
    );
  }

  const { user, email, hasPassword, verification } = result.data;
  const displayName = user.displayName || user.username;
  const initial = Array.from(displayName.trim())[0]?.toUpperCase() || 'U';
  const details = [
    [auth('username'), user.username],
    [t('displayName'), displayName],
    [auth('email'), email || '-'],
    [teams('yourUserId'), user.id],
  ];

  return (
    <div className="max-w-4xl space-y-6">
      <ConsolePageHeading title={t('title')} />
      <Card className="ambient-card overflow-hidden rounded-[24px] border-0 p-0">
        <div className="flex flex-wrap items-center gap-4 border-b border-surface-container px-6 py-5">
          <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-[#0C0F10] dark:bg-surface-low text-base font-bold text-white">
            {initial}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-base font-bold tracking-tight text-foreground">
                <bdi>{displayName}</bdi>
              </p>
              <span className="font-mono-tabular rounded-full bg-surface-low px-2.5 py-0.5 text-[11px] font-medium text-on-surface-variant">
                usr_{user.id}
              </span>
            </div>
            <p className="mt-0.5 truncate text-xs text-outline">{email || '-'}</p>
          </div>
        </div>
        <div className="p-6">
          <dl className="divide-y divide-surface-container">
            {details.map(([label, value]) => (
              <div
                key={label}
                className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-baseline gap-x-4 py-4 first:pt-0 sm:grid-cols-[12rem_minmax(0,1fr)]"
              >
                <dt className="text-sm wrap-anywhere text-on-surface-variant">{label}</dt>
                <dd className="text-sm font-medium text-foreground wrap-anywhere">
                  {label === t('displayName') && extras ? (
                    <DisplayNameEditor
                      initialName={displayName}
                      onSave={extras.updateDisplayName}
                    />
                  ) : (
                    <bdi>{value}</bdi>
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <ProfileSecurityFooter
            hasPassword={hasPassword}
            verification={verification}
            actions={actions}
            onRetry={() => router.refresh()}
          />
        </div>
      </Card>
      {extras ? (
        <>
          <AccountOAuthConnections
            identities={result.data.oauthIdentities ?? []}
            enabledProviders={result.data.enabledOAuthProviders ?? []}
            hasPassword={hasPassword}
            actions={extras}
          />
          <ActiveSessionsPanel sessions={sessions} onRevoke={extras.revokeSession} />
        </>
      ) : (
        result.data.github &&
        github && <AccountGitHubSection options={result.data.github} {...github} />
      )}
    </div>
  );
}

function AccountPasswordDialog({
  methods,
  actions,
}: {
  methods: PasswordVerificationMethod[];
  actions: PasswordActions;
}) {
  const t = useTranslations('console');
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const title = t('profile.changePassword');

  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="h-9.5 gap-2 rounded-full bg-surface-low px-4 text-xs font-semibold text-foreground hover:bg-surface-container"
      >
        <KeyRound className="size-3.5 text-outline" aria-hidden="true" />
        {title}
      </Button>
      <Dialog
        title={title}
        closeLabel={t('keyPage.close')}
        headerBorder={false}
        open={open}
        onOpenChange={setOpen}
        finalFocus={trigger}
        size="compact"
      >
        {open && (
          <AccountPasswordForm
            methods={methods}
            actions={actions}
            onSuccess={() => setOpen(false)}
          />
        )}
      </Dialog>
    </>
  );
}
