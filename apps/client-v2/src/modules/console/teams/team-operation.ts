'use client';

import { z } from 'zod';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SERVER_ACTION_BODY_LIMIT_BYTES } from '../../../lib/config/server-action-limit';
import { useAccountQueryScope } from '../../../lib/query';
import type { AuthError } from '../../auth';
import { useConsoleErrorRecovery, useConsoleRecovery } from '../account';
import {
  hasSensitiveTeamKeyInput,
  isInvitationMutation,
  teamMutation,
  type TeamMutation,
  type TeamOperationMode,
  type TeamOperationResult,
  type TeamReceipt,
} from './team-contract';

interface TeamOwner {
  id: string;
  issuer: string;
}
export interface TeamActions {
  submit: (owner: TeamOwner, input: TeamMutation, repeat?: true) => Promise<TeamOperationResult>;
  read: (owner: TeamOwner, input: TeamMutation) => Promise<TeamOperationResult>;
}
const pendingRows = z.array(z.object({ resource: z.string(), input: teamMutation }));
const storagePrefix = 'oneaster-team-operation';
const changeEvent = 'oneaster-team-operation-change';
const emptyOperations = '[]';

function operationKey(owner: TeamOwner | undefined, resource: string) {
  return JSON.stringify([storagePrefix, owner?.issuer, owner?.id, resource]);
}

function ownerPrefix(owner: TeamOwner) {
  return `${JSON.stringify([storagePrefix, owner.issuer, owner.id]).slice(0, -1)},`;
}

export function discardOtherInvitationDrafts(owner?: TeamOwner) {
  try {
    const prefix = owner && ownerPrefix(owner);
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith(`["${storagePrefix}",`) || (prefix && key.startsWith(prefix))) continue;
      const input = loadPending(key);
      if (input && isInvitationMutation(input)) clearPending(key, input.operationId);
    }
  } catch {
    return;
  }
}

function loadPending(key: string): TeamMutation | null {
  try {
    return parsePending(sessionStorage.getItem(key));
  } catch {
    return null;
  }
}

function parsePending(stored: string | null) {
  try {
    const parsed = teamMutation.safeParse(JSON.parse(stored ?? 'null'));
    return parsed.success && !hasSensitiveTeamKeyInput(parsed.data) ? parsed.data : null;
  } catch {
    return null;
  }
}

function readPending(key: string) {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function savePending(key: string, input: TeamMutation) {
  try {
    sessionStorage.setItem(key, JSON.stringify(input));
    window.dispatchEvent(new Event(changeEvent));
  } catch {
    return;
  }
}

function clearPending(key: string, operationId: string) {
  try {
    if (loadPending(key)?.operationId !== operationId) return;
    sessionStorage.removeItem(key);
    window.dispatchEvent(new Event(changeEvent));
  } catch {
    return;
  }
}

function listenPending(onChange: () => void) {
  window.addEventListener(changeEvent, onChange);
  return () => window.removeEventListener(changeEvent, onChange);
}

function pendingSnapshot(owner: TeamOwner, teamId: string | undefined) {
  try {
    const rows: { resource: string; input: TeamMutation }[] = [];
    const scope = ownerPrefix(owner);
    for (let index = 0; index < sessionStorage.length; index++) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith(scope)) continue;
      const input = loadPending(key);
      if (!input || ('teamId' in input ? input.teamId !== teamId : teamId !== undefined)) continue;
      const resource: unknown = JSON.parse(key.slice(scope.length, -1));
      if (typeof resource === 'string') rows.push({ resource, input });
    }
    return JSON.stringify(rows);
  } catch {
    return emptyOperations;
  }
}

export function useTeamPending(teamId?: string) {
  const { owner } = useAccountQueryScope();
  const snapshot = useSyncExternalStore(
    listenPending,
    () =>
      owner?.issuer
        ? pendingSnapshot({ id: owner.id, issuer: owner.issuer }, teamId)
        : emptyOperations,
    () => emptyOperations,
  );
  const parsed = pendingRows.safeParse(JSON.parse(snapshot));
  return parsed.success ? parsed.data : [];
}

function unknownResult(error: AuthError) {
  if (error.upstreamCode === 'team_invitation_unavailable') return false;
  return (
    ['timeout', 'network', 'invalid-response', 'aborted'].includes(error.kind) ||
    error.httpStatus === 408 ||
    error.httpStatus === 502 ||
    error.httpStatus === 504
  );
}

interface Outcome {
  onDone: (receipt: TeamReceipt) => void;
  onConflict: (error: AuthError) => void;
}

function exceedsActionBodyLimit(args: readonly unknown[]) {
  const body = JSON.stringify(args, (_key, value: unknown) => {
    if (value === undefined) return '$undefined';
    return typeof value === 'string' && value.startsWith('$') ? `$${value}` : value;
  });
  return new TextEncoder().encode(body).byteLength > SERVER_ACTION_BODY_LIMIT_BYTES;
}

async function runOperation(
  actions: TeamActions,
  owner: TeamOwner,
  {
    input,
    mode,
    canReachGateway,
  }: {
    input: TeamMutation;
    mode: TeamOperationMode;
    canReachGateway: boolean;
  },
): Promise<TeamOperationResult> {
  try {
    if (mode === 'check') return await actions.read(owner, input);
    if (mode === 'repeat') return await actions.submit(owner, input, true);
    return await actions.submit(owner, input);
  } catch {
    if (!canReachGateway) {
      return { ok: false, error: { kind: 'business' }, writeAttempted: false };
    }
    return { ok: false, error: { kind: 'network' } };
  }
}

function useOperationLifetime(key: string) {
  const lifetime = useRef({ current: key, active: false });
  useEffect(() => {
    lifetime.current = { current: key, active: true };
    return () => {
      lifetime.current.active = false;
    };
  }, [key]);
  return lifetime;
}

function canRetryOperation(mode: TeamOperationMode, error: AuthError) {
  return mode === 'check' && (error.httpStatus === 404 || unknownResult(error));
}

function retainInvitationRetry(input: TeamMutation, mode: TeamOperationMode, error: AuthError) {
  return (
    mode === 'repeat' &&
    isInvitationMutation(input) &&
    (error.kind === 'forbidden' ||
      error.httpStatus === 429 ||
      error.upstreamCode === 'team_invitation_unavailable')
  );
}

function invitationError(input: TeamMutation, mode: TeamOperationMode, error: AuthError) {
  if (!isInvitationMutation(input)) return null;
  if (error.upstreamCode === 'team_invitation_unavailable') return 'unavailable';
  if (error.upstreamCode === 'team_invitation_not_found')
    return input.kind === 'invite' && mode !== 'check'
      ? 'inviteeUnavailable'
      : 'invitationRecordUnavailable';
  return null;
}

function lostInvitationIdentity(input: TeamMutation, error: AuthError) {
  return (
    isInvitationMutation(input) &&
    (error.kind === 'unauthenticated' || error.kind === 'session-changed')
  );
}

function refreshAfterFailure(input: TeamMutation, error: AuthError) {
  return (
    error.httpStatus === 409 ||
    (isInvitationMutation(input) &&
      (error.upstreamCode === 'permission_denied' ||
        (error.httpStatus === 404 && input.kind !== 'invite')))
  );
}

function useOperationFailure(key: string, onConflict: Outcome['onConflict']) {
  const [failure, setFailure] = useState<{ error: AuthError; messageKey?: string | null } | null>(
    null,
  );
  const [checked, setChecked] = useState('');
  const [retained, retain] = useState<TeamMutation | null>(null);
  const recover = useConsoleRecovery();
  useConsoleErrorRecovery(failure?.error);
  function discardUnwritable(
    input: TeamMutation,
    result: TeamOperationResult,
    current: () => boolean,
  ) {
    if (result.ok) return;
    const identityLost = lostInvitationIdentity(input, result.error);
    if (identityLost || result.writeAttempted === false) clearPending(key, input.operationId);
    if (identityLost && current()) void recover?.(result.error);
  }
  function resolve(
    input: TeamMutation,
    mode: TeamOperationMode,
    result: Extract<TeamOperationResult, { ok: false }>,
  ) {
    const { error } = result;
    if (
      !lostInvitationIdentity(input, error) &&
      (mode === 'check' ||
        (result.writeAttempted !== false && unknownResult(error)) ||
        retainInvitationRetry(input, mode, error))
    ) {
      retain(input);
      if (mode === 'check') setChecked(canRetryOperation(mode, error) ? input.operationId : '');
    } else {
      clearPending(key, input.operationId);
      retain(null);
    }
    if (refreshAfterFailure(input, error)) onConflict(error);
    setFailure({ error, messageKey: invitationError(input, mode, error) });
  }
  return { discardUnwritable, resolve, failure, checked, retained, retain, setFailure };
}

function useOperationRequest(actions: TeamActions, key: string, outcome: Outcome) {
  const scope = useAccountQueryScope();
  const lifetime = useOperationLifetime(key);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const failure = useOperationFailure(key, outcome.onConflict);
  async function execute(input: TeamMutation, mode: TeamOperationMode) {
    const { owner } = scope;
    const current = scope.capture();
    if (inFlight.current || !owner?.issuer || !current()) return;
    inFlight.current = true;
    setBusy(true);
    failure.setFailure(null);
    const requestOwner = { id: owner.id, issuer: owner.issuer };
    const canReachGateway =
      mode === 'check' ||
      input.kind !== 'createKey' ||
      (!hasSensitiveTeamKeyInput(input) &&
        !exceedsActionBodyLimit(
          mode === 'repeat' ? [requestOwner, input, true] : [requestOwner, input],
        ));
    if (mode === 'new' && canReachGateway) savePending(key, input);
    const result = await runOperation(actions, requestOwner, { input, mode, canReachGateway });
    inFlight.current = false;
    failure.discardUnwritable(input, result, current);
    if (!lifetime.current.active || lifetime.current.current !== key || !current()) return;
    setBusy(false);
    if (result.ok) {
      clearPending(key, input.operationId);
      failure.retain(null);
      outcome.onDone(result.data);
    } else failure.resolve(input, mode, result);
  }
  return { execute, busy, ...failure };
}

export function useTeamOperation(actions: TeamActions, resource: string, outcome: Outcome) {
  const { owner } = useAccountQueryScope();
  const key = operationKey(
    owner?.issuer ? { id: owner.id, issuer: owner.issuer } : undefined,
    resource,
  );
  const stored = useSyncExternalStore(
    listenPending,
    () => readPending(key),
    () => null,
  );
  const request = useOperationRequest(actions, key, outcome);
  const pending = request.retained ?? parsePending(stored);
  const checked = pending !== null && request.checked === pending.operationId;
  return {
    busy: request.busy,
    error: request.failure?.error,
    messageKey: request.failure?.messageKey,
    pending: pending !== null,
    checked,
    submit(input: TeamMutation) {
      if (pending) return;
      const parsed = teamMutation.safeParse(input);
      if (!parsed.success) {
        request.setFailure({ error: { kind: 'validation' } });
        return;
      }
      void request.execute(parsed.data, 'new');
    },
    check() {
      if (pending) void request.execute(pending, 'check');
    },
    repeat() {
      if (checked) void request.execute(pending, 'repeat');
    },
  };
}
