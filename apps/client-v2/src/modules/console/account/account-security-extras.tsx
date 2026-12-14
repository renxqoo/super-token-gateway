'use client';

import { useState, useTransition } from 'react';
import { useLocale } from 'next-intl';
import { Check, Laptop, Link2, Pencil, Trash2, Unlink } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Input } from '../../../components/ui/input';
import { toast } from '../../../components/ui/toast';
import { useRouter } from '../../../lib/navigation';
import type { AuthResult, AuthUser, OAuthIdentitySummary, OAuthProviderId } from '../../auth';

export interface ActiveSessionView {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

export interface ProfileExtraActions {
  updateDisplayName: (displayName: string) => Promise<AuthResult<AuthUser>>;
  startOAuthBind: (locale: string, provider: OAuthProviderId) => Promise<AuthResult<string>>;
  unbindOAuth: (provider: OAuthProviderId) => Promise<AuthResult<null>>;
  revokeSession: (sessionId: string) => Promise<AuthResult<null>>;
  setPassword?: (password: string) => Promise<AuthResult<unknown>>;
}

export function DisplayNameEditor({
  initialName,
  onSave,
}: {
  initialName: string;
  onSave: (displayName: string) => Promise<AuthResult<AuthUser>>;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(initialName);
  const [pending, startTransition] = useTransition();

  if (!editing) {
    return (
      <span className="inline-flex items-center gap-2">
        <bdi>{initialName}</bdi>
        <button
          type="button"
          onClick={() => {
            setValue(initialName);
            setEditing(true);
          }}
          className="inline-flex size-6 items-center justify-center rounded-full text-outline hover:bg-surface-low hover:text-foreground"
          aria-label="Edit display name"
        >
          <Pencil className="size-3.5" />
        </button>
      </span>
    );
  }

  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const trimmed = value.trim();
        if (!trimmed) return;
        startTransition(async () => {
          const result = await onSave(trimmed);
          if (result.ok) {
            setEditing(false);
            toast.add({ title: trimmed, type: 'success' });
            router.refresh();
          } else {
            toast.add({
              title: result.error.message ?? 'Failed to update display name',
              type: 'error',
            });
          }
        });
      }}
    >
      <Input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={120}
        className="h-8 max-w-xs"
        disabled={pending}
      />
      <Button type="submit" size="sm" disabled={pending || !value.trim()}>
        <Check className="size-3.5" />
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() => setEditing(false)}
      >
        ×
      </Button>
    </form>
  );
}

function InitialPasswordForm({
  onSetPassword,
  pending,
  startTransition,
}: {
  onSetPassword: (password: string) => Promise<AuthResult<unknown>>;
  pending: boolean;
  startTransition: ReturnType<typeof useTransition>[1];
}) {
  const router = useRouter();
  const [newPass, setNewPass] = useState('');
  return (
    <form
      className="flex flex-wrap items-end gap-3 rounded-2xl bg-surface-subtle p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (newPass.length < 8) return;
        startTransition(async () => {
          const res = await onSetPassword(newPass);
          if (res.ok) {
            setNewPass('');
            toast.add({ title: 'Password set', type: 'success' });
            router.refresh();
          } else {
            toast.add({
              title: res.error.message ?? 'Could not set password',
              type: 'error',
            });
          }
        });
      }}
    >
      <div className="min-w-52 flex-1 space-y-1">
        <label htmlFor="set-initial-pw" className="text-xs font-medium text-foreground">
          Set account password (min 8 chars)
        </label>
        <Input
          id="set-initial-pw"
          type="password"
          value={newPass}
          onChange={(e) => setNewPass(e.target.value)}
          placeholder="••••••••"
          disabled={pending}
        />
      </div>
      <Button type="submit" disabled={pending || newPass.length < 8}>
        Save Password
      </Button>
    </form>
  );
}

const KNOWN_OAUTH_PROVIDERS: readonly OAuthProviderId[] = ['github', 'google'];

export function AccountOAuthConnections({
  identities,
  enabledProviders,
  hasPassword,
  actions,
}: {
  identities: OAuthIdentitySummary[];
  enabledProviders: Array<{ id: OAuthProviderId; displayName: string }>;
  hasPassword: boolean;
  actions: Pick<ProfileExtraActions, 'startOAuthBind' | 'unbindOAuth' | 'setPassword'>;
}) {
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  const allProviders = KNOWN_OAUTH_PROVIDERS.map((pid) => {
    const enabled = enabledProviders.some((p) => p.id === pid);
    const linked = identities.some((i) => i.provider === pid);
    if (!enabled && !linked) return null;
    return { id: pid, displayName: pid === 'github' ? 'GitHub' : 'Google', enabled };
  }).filter((item): item is NonNullable<typeof item> => item !== null);

  if (allProviders.length === 0 && hasPassword) return null;

  return (
    <Card className="ambient-card rounded-[24px] border-0 p-6 space-y-5">
      <div>
        <h2 className="text-base font-bold tracking-tight text-foreground">
          OAuth & Sign-In Connections
        </h2>
        <p className="mt-1 text-xs text-outline">
          Link or manage third-party sign-in providers enabled by your platform administrator.
        </p>
      </div>

      {!hasPassword && actions.setPassword && (
        <InitialPasswordForm
          onSetPassword={actions.setPassword}
          pending={pending}
          startTransition={startTransition}
        />
      )}

      {allProviders.length > 0 && (
        <div className="divide-y divide-surface-container">
          {allProviders.map((provider) => {
            const linked = identities.find((i) => i.provider === provider.id);
            const canUnbind = hasPassword || identities.length > 1;
            return (
              <div
                key={provider.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0 last:pb-0"
              >
                <div>
                  <p className="text-sm font-semibold text-foreground">{provider.displayName}</p>
                  <p className="text-xs text-outline">
                    {linked
                      ? (linked.providerEmail ?? linked.providerUsername ?? 'Connected')
                      : 'Not connected'}
                  </p>
                </div>
                {linked ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={pending || !canUnbind}
                    className="gap-1.5 rounded-full bg-surface-low text-xs"
                    onClick={() =>
                      startTransition(async () => {
                        const res = await actions.unbindOAuth(provider.id);
                        if (res.ok) {
                          toast.add({ title: `${provider.displayName} unlinked`, type: 'success' });
                          router.refresh();
                        } else {
                          toast.add({
                            title: res.error.message ?? 'Cannot unlink last sign-in method',
                            type: 'error',
                          });
                        }
                      })
                    }
                  >
                    <Unlink className="size-3.5" />
                    Disconnect
                  </Button>
                ) : (
                  provider.enabled && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      className="gap-1.5 rounded-full bg-surface-low text-xs"
                      onClick={() =>
                        startTransition(async () => {
                          const res = await actions.startOAuthBind(locale, provider.id);
                          if (res.ok) window.location.assign(res.data);
                          else
                            toast.add({
                              title: res.error.message ?? 'Could not start OAuth binding',
                              type: 'error',
                            });
                        })
                      }
                    >
                      <Link2 className="size-3.5" />
                      Connect {provider.displayName}
                    </Button>
                  )
                )}
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

export function ActiveSessionsPanel({
  sessions,
  onRevoke,
}: {
  sessions: ActiveSessionView[];
  onRevoke: (sessionId: string) => Promise<AuthResult<null>>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  if (sessions.length === 0) return null;

  return (
    <Card className="ambient-card rounded-[24px] border-0 p-6 space-y-4">
      <div className="flex items-center gap-2">
        <Laptop className="size-4 text-outline" />
        <h2 className="text-base font-bold tracking-tight text-foreground">Active Sessions</h2>
      </div>
      <div className="divide-y divide-surface-container">
        {sessions.map((item) => (
          <div
            key={item.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-medium text-foreground">
                  {item.userAgent ?? 'Web session'}
                </p>
                {item.current && (
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                    Current
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-outline">
                {item.ip ?? 'Loopback'} ·{' '}
                {item.createdAt ? new Date(item.createdAt).toLocaleString() : ''}
              </p>
            </div>
            {!item.current && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={pending}
                className="gap-1.5 rounded-full bg-surface-low text-xs text-destructive"
                onClick={() =>
                  startTransition(async () => {
                    const res = await onRevoke(item.id);
                    if (res.ok) {
                      toast.add({ title: 'Session revoked', type: 'success' });
                      router.refresh();
                    } else {
                      toast.add({
                        title: res.error.message ?? 'Failed to revoke session',
                        type: 'error',
                      });
                    }
                  })
                }
              >
                <Trash2 className="size-3.5" />
                Revoke
              </Button>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}
