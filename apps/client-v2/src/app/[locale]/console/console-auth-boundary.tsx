'use client';

import { Fragment, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { usePathname, useRouter } from '../../../lib/navigation';
import {
  ConsoleRecoveryProvider,
  useConsoleRecovery,
  type ConsoleRecoveryPort,
} from '../../../modules/console/account';
import { getAuthReturnTo, useAuth, type AuthSession } from '../../../modules/auth';
import { ConsolePageSkeleton, ConsoleShell, ConsoleResourceError } from '../../../modules/console';
import { discardOtherInvitationDrafts } from '../../../modules/console/teams/shell';

export function ConsoleAuthBoundary({
  children,
  ownerId,
  ownerIssuer,
  recoveryKey,
  shell = false,
}: {
  children?: ReactNode;
  ownerId?: string;
  ownerIssuer?: string;
  recoveryKey?: string;
  shell?: boolean;
}) {
  const { status, isLogin, user, error, revision, restore } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const parentRecovery = useConsoleRecovery();
  const reconciled = useRef(false);
  const refreshed = useRef<string | null>(null);
  const issuerMissing = isLogin && ownerIssuer !== undefined && user?.issuer === undefined;
  const ownerMatches = isLogin && matchesOwner(user, ownerId, ownerIssuer);
  const target = getAuthReturnTo(`${pathname}${search.size > 0 ? `?${search}` : ''}`);
  const login = `/login?next=${encodeURIComponent(target)}`;
  const retry = useCallback(async () => {
    const result = await restore(false);
    if (
      result.ok &&
      result.data &&
      (ownerId === undefined || matchesOwner(result.data.user, ownerId, ownerIssuer))
    )
      router.refresh();
  }, [restore, router, ownerId, ownerIssuer]);
  const recover = useRecoveryOperation(retry);
  const recoveryPort = parentRecovery ?? recover;
  useConsoleInvitationDrafts(shell, status, user);
  useEffect(() => {
    if (status === 'anonymous') router.replace(login);
    else if (issuerMissing) void recoveryPort(`issuer:${ownerIssuer}:${ownerId}`);
    else if (isLogin && !ownerMatches && ownerId !== undefined) {
      const signature = `${ownerIssuer ?? ''}:${ownerId}:${user?.issuer ?? ''}:${user?.id}`;
      if (refreshed.current !== signature) {
        refreshed.current = signature;
        if (parentRecovery) void parentRecovery(`owner:${signature}`);
        else router.refresh();
      }
    } else if (ownerMatches) refreshed.current = null;
  }, [
    status,
    isLogin,
    ownerMatches,
    ownerId,
    ownerIssuer,
    issuerMissing,
    user?.id,
    user?.issuer,
    router,
    login,
    recoveryPort,
    parentRecovery,
  ]);
  useEffect(() => {
    if (ownerId !== undefined || status === 'anonymous') reconciled.current = false;
    else if (!reconciled.current && (status === 'restoring' || isLogin)) {
      reconciled.current = true;
      if (parentRecovery) void parentRecovery(recoveryKey ?? 'missing-owner');
      else void retry();
    }
  }, [ownerId, status, isLogin, retry, parentRecovery, recoveryKey]);
  if (!ownerMatches) {
    const content =
      status === 'unavailable' && !isLogin ? (
        <ConsoleResourceError error={error} onRetry={() => void retry()} timeout={0} />
      ) : (
        <ConsolePageSkeleton pathname={pathname} session />
      );
    return shell ? <ConsoleShell restoring>{content}</ConsoleShell> : content;
  }
  return (
    <ConsoleRecoveryProvider recover={recoveryPort}>
      <Fragment key={`${ownerIssuer ?? ''}:${ownerId}:${revision}`}>{children}</Fragment>
    </ConsoleRecoveryProvider>
  );
}

function useConsoleInvitationDrafts(
  shell: boolean,
  status: ReturnType<typeof useAuth>['status'],
  user: AuthSession['user'] | null,
) {
  const id = user?.id;
  const issuer = user?.issuer;
  useEffect(() => {
    if (!shell) return;
    if (status === 'anonymous') discardOtherInvitationDrafts();
    else if (status === 'authenticated' && id && issuer)
      discardOtherInvitationDrafts({ id, issuer });
  }, [shell, status, id, issuer]);
}

function matchesOwner(user: AuthSession['user'] | null, ownerId?: string, ownerIssuer?: string) {
  return (
    user !== null &&
    user.id === ownerId &&
    (ownerIssuer === undefined || user.issuer === ownerIssuer)
  );
}

function useRecoveryOperation(retry: () => Promise<void>): ConsoleRecoveryPort {
  const handled = useRef(new WeakSet<object>());
  const fallback = useRef<string | null>(null);
  const pending = useRef<Promise<void> | null>(null);
  return useCallback(
    (reason) => {
      if (typeof reason === 'string') {
        if (fallback.current === reason) return pending.current ?? Promise.resolve();
        fallback.current = reason;
      } else {
        if (handled.current.has(reason)) return pending.current ?? Promise.resolve();
        handled.current.add(reason);
      }
      if (pending.current) return pending.current;
      const operation = retry().finally(() => {
        if (pending.current === operation) pending.current = null;
      });
      pending.current = operation;
      return operation;
    },
    [retry],
  );
}
