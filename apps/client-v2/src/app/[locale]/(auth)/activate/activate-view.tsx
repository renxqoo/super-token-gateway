'use client';

import { useEffect, useState, useTransition } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '../../../../components/ui/button';
import { Card } from '../../../../components/ui/card';
import { Input } from '../../../../components/ui/input';
import { SiteFrame } from '../../../../components/layout/site-frame';
import { toast } from '../../../../components/ui/toast';
import { Link, useRouter } from '../../../../lib/navigation';
import { acceptUserInvitationAction, previewUserInvitationAction } from '../../../_actions/auth';

export function ActivateView() {
  const search = useSearchParams();
  const router = useRouter();
  const token = search.get('token') ?? '';
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [enterpriseName, setEnterpriseName] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    if (token) {
      void (async () => {
        const res = await previewUserInvitationAction(token);
        if (!active) return;
        if (res.ok) {
          setEmail(typeof res.data.email === 'string' ? res.data.email : '');
          setDisplayName(typeof res.data.display_name === 'string' ? res.data.display_name : '');
          setEnterpriseName(
            typeof res.data.enterprise_name === 'string' ? res.data.enterprise_name : null,
          );
          setLoaded(true);
        } else {
          setError(res.error.message ?? 'Activation link is invalid or expired');
        }
      })();
    }
    return () => {
      active = false;
    };
  }, [token]);

  return (
    <SiteFrame standalone>
      <div className="mx-auto flex w-full max-w-md flex-1 items-center px-6 py-16">
        <Card className="ambient-card w-full rounded-[24px] border-0 p-8 space-y-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">Activate Account</h1>
            <p className="mt-1.5 text-sm text-on-surface-variant">
              {enterpriseName
                ? `Complete setup to activate your account and enterprise workspace "${enterpriseName}".`
                : 'Set a password to activate your invited account.'}
            </p>
          </div>

          {!token && (
            <p className="rounded-xl bg-surface-subtle p-4 text-sm text-on-surface-variant">
              Missing activation token. Please open the activation link from your invitation email.
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive"
            >
              {error}
            </p>
          )}

          {token && loaded && (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                startTransition(async () => {
                  const res = await acceptUserInvitationAction({
                    invitationToken: token,
                    email,
                    displayName,
                    password,
                  });
                  if (res.ok) {
                    toast.add({ title: 'Account activated', type: 'success' });
                    router.replace('/console');
                  } else {
                    setError(res.error.message ?? 'Activation failed');
                  }
                });
              }}
            >
              <div className="space-y-1.5">
                <label htmlFor="act-email" className="text-xs font-semibold text-foreground">
                  Email
                </label>
                <Input id="act-email" value={email} disabled />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="act-name" className="text-xs font-semibold text-foreground">
                  Display Name
                </label>
                <Input
                  id="act-name"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  disabled={pending}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="act-pw" className="text-xs font-semibold text-foreground">
                  Password (min 8 chars)
                </label>
                <Input
                  id="act-pw"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={pending}
                />
              </div>
              <Button
                type="submit"
                disabled={pending || !displayName.trim() || password.length < 8}
                className="h-11 w-full rounded-full"
              >
                Activate & Continue
              </Button>
            </form>
          )}

          <div className="text-center text-sm">
            <Link href="/login" className="font-medium text-primary hover:underline">
              Sign In
            </Link>
          </div>
        </Card>
      </div>
    </SiteFrame>
  );
}
