'use client';

import { useId, type ComponentProps, type ReactNode } from 'react';
import { Link, usePathname } from '../../../lib/navigation';
import { useTranslations } from '../../../lib/i18n';
import { Button } from '../../../components/ui/button';
import { Dialog } from '../../../components/ui/dialog';
import { Input } from '../../../components/ui/input';
import { useAuth, type AuthError } from '../../auth';
import type { TeamMutation, TeamReceipt } from './team-contract';
import { useTeamOperation, type TeamActions } from './team-operation';

export function TeamOperationPanel({
  operation,
}: {
  operation: ReturnType<typeof useTeamOperation>;
}) {
  const t = useTranslations('teams');
  const authText = useTranslations('auth');
  const auth = useAuth();
  const pathname = usePathname();
  const { error } = operation;
  const reauthenticate = error?.upstreamCode === 'team_key_reauthentication_required';
  let message: string | undefined;
  if (error) {
    if (operation.messageKey && t.has(operation.messageKey)) message = t(operation.messageKey);
    else if (reauthenticate) message = t('reauthenticate');
    else if (error.httpStatus === 409) message = t('conflict');
    else if (error.upstreamCode === 'team_funding_insufficient') message = t('insufficient');
    else message = authText(`errors.${error.kind}`);
  }
  return (
    <>
      {message && (
        <p role="alert" className="my-3 text-sm text-destructive">
          {message}
        </p>
      )}
      {reauthenticate && (
        <Button variant="outline" onClick={() => void auth.logout()}>
          {t('signInAgain')}
        </Button>
      )}
      {operation.pending && !operation.busy && (
        <div role="status" className="my-4 space-y-2 rounded-control border p-3">
          <p className="text-sm">{t('unknown')}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={operation.busy} onClick={() => operation.check()}>
              {t('check')}
            </Button>
            {operation.checked && (
              <Button
                variant="outline"
                disabled={operation.busy}
                onClick={() => operation.repeat()}
              >
                {t('repeat')}
              </Button>
            )}
          </div>
        </div>
      )}
      {auth.status === 'anonymous' && (
        <Link className="text-sm underline" href={`/login?next=${encodeURIComponent(pathname)}`}>
          {t('signInAgain')}
        </Link>
      )}
    </>
  );
}

export function TeamOperationDialog({
  title,
  actions,
  resource,
  fields,
  prepare,
  onClose,
  onDone,
  onConflict,
  children,
  finalFocus,
}: {
  title: string;
  actions: TeamActions;
  resource: string;
  fields?: {
    name: string;
    label: string;
    inputMode?: 'decimal';
    maxLength?: number;
    caseSensitive?: boolean;
  }[];
  prepare: (data: FormData, operationId: string) => TeamMutation | null;
  onClose: () => void;
  onDone: (receipt: TeamReceipt) => void;
  onConflict: (error: AuthError) => void;
  children?: ReactNode;
  finalFocus?: ComponentProps<typeof Dialog>['finalFocus'];
}) {
  const t = useTranslations('teams');
  const id = useId();
  const operation = useTeamOperation(actions, resource, { onDone, onConflict });
  return (
    <Dialog
      title={title}
      closeLabel={t('close')}
      open
      finalFocus={finalFocus}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="compact"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (operation.pending || operation.busy) return;
          const input = prepare(new FormData(event.currentTarget), crypto.randomUUID());
          if (input) operation.submit(input);
          else {
            const field = event.currentTarget.elements.namedItem('amount');
            if (field instanceof HTMLInputElement) {
              field.setCustomValidity(t('invalidAmount'));
              field.reportValidity();
            }
          }
        }}
      >
        {children}
        {fields?.map((field) => (
          <div key={field.name} className="mb-4 grid gap-1.5">
            <label htmlFor={`${id}-${field.name}`} className="text-sm font-medium">
              {field.label}
            </label>
            <Input
              id={`${id}-${field.name}`}
              name={field.name}
              inputMode={field.inputMode}
              maxLength={field.maxLength}
              autoCapitalize={field.caseSensitive ? 'none' : undefined}
              spellCheck={field.caseSensitive ? false : undefined}
              required
              disabled={operation.pending || operation.busy}
              onInput={(event) => event.currentTarget.setCustomValidity('')}
            />
          </div>
        ))}
        <TeamOperationPanel operation={operation} />
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            {t('close')}
          </Button>
          <Button type="submit" disabled={operation.pending || operation.busy}>
            {t('confirm')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
