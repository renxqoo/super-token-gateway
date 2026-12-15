'use client';

import { useEffect, useState, useTransition } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '../../../../components/ui/button';
import { Card } from '../../../../components/ui/card';
import { SiteFrame } from '../../../../components/layout/site-frame';
import { toast } from '../../../../components/ui/toast';
import { Link, useRouter } from '../../../../lib/navigation';
import { acceptJoinTokenAction, previewJoinTokenAction } from '../../../_actions/teams';

export function JoinTeamView() {
  const search = useSearchParams();
  const router = useRouter();
  const token = search.get('token') ?? '';
  const [info, setInfo] = useState<{
    org_name?: string;
    role?: string;
    email?: string;
    expires_at?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let active = true;
    if (token) {
      void (async () => {
        const res = await previewJoinTokenAction(token);
        if (!active) return;
        if (res.ok) setInfo(res.data);
        else setError(res.error.message ?? 'Invitation link is invalid or expired');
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
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              Enterprise Workspace Invitation
            </h1>
            <p className="mt-1.5 text-sm text-on-surface-variant">
              {info?.org_name
                ? `You have been invited to join "${info.org_name}" as ${info.role ?? 'MEMBER'}.`
                : 'Review and accept your organization workspace invitation.'}
            </p>
          </div>

          {!token && (
            <p className="rounded-xl bg-surface-subtle p-4 text-sm text-on-surface-variant">
              Missing invitation token in link.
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

          {token && info && (
            <div className="space-y-4">
              <div className="rounded-xl bg-surface-subtle p-4 text-sm space-y-1">
                <div>
                  <span className="text-outline">Organization: </span>
                  <span className="font-semibold text-foreground">{info.org_name}</span>
                </div>
                {info.email && (
                  <div>
                    <span className="text-outline">Invited email: </span>
                    <span className="font-medium text-foreground">{info.email}</span>
                  </div>
                )}
                {info.role && (
                  <div>
                    <span className="text-outline">Role: </span>
                    <span className="font-medium text-foreground">{info.role}</span>
                  </div>
                )}
              </div>
              <Button
                type="button"
                disabled={pending}
                className="h-11 w-full rounded-full"
                onClick={() => {
                  setError(null);
                  startTransition(async () => {
                    const res = await acceptJoinTokenAction(token);
                    if (res.ok) {
                      toast.add({ title: 'Joined enterprise workspace', type: 'success' });
                      router.replace(
                        res.data.org_id ? `/console/teams/${res.data.org_id}` : '/console/teams',
                      );
                    } else if (res.error.kind === 'unauthenticated') {
                      router.push(`/login?next=${encodeURIComponent(`/join?token=${token}`)}`);
                    } else {
                      setError(res.error.message ?? 'Could not accept invitation');
                    }
                  });
                }}
              >
                Accept Invitation
              </Button>
            </div>
          )}

          <div className="text-center text-sm">
            <Link href="/console/teams" className="font-medium text-primary hover:underline">
              Go to Workspaces
            </Link>
          </div>
        </Card>
      </div>
    </SiteFrame>
  );
}
