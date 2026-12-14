'use client';

import { useEffect } from 'react';
import { AlertTriangleIcon, SendIcon, PaperclipIcon } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Spinner } from '../../../components/ui/spinner';
import { useTranslations } from '../../../lib/i18n';
import { useAccountQueryScope } from '../../../lib/query';
import { composerScope } from './reply-session';
import { useConsoleAccount } from '../account';
import type { SupportMode } from './support-contract';
import { useSupportComposer, type ComposerOptions } from './use-support-composer';
import { SupportComposerFields } from './support-composer-fields';
import { SupportError } from './support-error';
import { SupportUploadField } from './support-upload-field';
import type { SupportFieldErrors } from './support-composer-validation';

type SupportComposerProps = Omit<ComposerOptions, 'owner' | 'scope' | 'disabled' | 'closed'> & {
  mode?: SupportMode;
  disabled?: boolean;
  closed?: boolean;
};

function focusFirstError(fieldErrors: SupportFieldErrors, ticketId?: string) {
  const prefix = ticketId ? 'support-reply' : 'support-create';
  let targetId: string | null = null;
  if (fieldErrors.title) targetId = `${prefix}-title`;
  else if (fieldErrors.reference) targetId = `${prefix}-reference`;
  else if (fieldErrors.content) targetId = `${prefix}-content`;
  if (!targetId) return;
  const element = document.getElementById(targetId);
  if (!element) return;
  element.focus();
  element.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
}

export function SupportComposer(props: SupportComposerProps) {
  const { epoch, revision, owner } = useAccountQueryScope();
  return (
    <SupportComposerForm
      key={`${owner?.issuer}:${owner?.id}:${revision}:${epoch}:${props.mode ?? 'user'}:${props.ticketId}`}
      {...props}
    />
  );
}
function PendingIntentBanner({ state }: { state: ReturnType<typeof useSupportComposer>['state'] }) {
  const savedAttachmentCount =
    state.intent && state.uploads.length === 0 ? state.intent.input.attachment_ids.length : 0;
  const t = useTranslations('support');
  return (
    <div
      role="status"
      className="flex flex-wrap items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs leading-5 text-warning"
    >
      <AlertTriangleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">{t('pendingIntent')}</p>
        {savedAttachmentCount > 0 && (
          <p className="inline-flex items-center gap-1 text-muted-foreground">
            <PaperclipIcon aria-hidden="true" className="size-3.5" />
            {t('screenshots')}: {savedAttachmentCount}
          </p>
        )}
      </div>
    </div>
  );
}

function SupportComposerForm({
  mode = 'user',
  disabled = false,
  closed = false,
  ...options
}: SupportComposerProps) {
  const t = useTranslations('support');
  const owner = useConsoleAccount();
  const scope = composerScope(owner, mode, options.ticketId);
  const form = useSupportComposer({ ...options, owner, scope, disabled, closed });
  const { state } = form;
  const submitLabel = options.ticketId ? 'send' : 'submit';

  useEffect(() => {
    if (!form.dirty || state.submitting) return () => {};
    function warnUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener('beforeunload', warnUnload);
    return () => window.removeEventListener('beforeunload', warnUnload);
  }, [form.dirty, state.submitting]);

  async function handleSubmit() {
    const fieldErrors = await form.submit();
    if (fieldErrors) focusFirstError(fieldErrors, options.ticketId);
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
      aria-label={t(options.ticketId ? 'content' : 'newTicket')}
      aria-busy={state.pending}
      className="min-w-0 space-y-5 p-4 sm:p-7"
    >
      {state.intent && <PendingIntentBanner state={state} />}
      {state.error && <SupportError error={state.error} />}
      <SupportComposerFields
        form={form}
        options={options}
        onShortcutSubmit={() => void handleSubmit()}
      />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <SupportUploadField
          form={form}
          capabilities={options.capabilities}
          id={options.ticketId ? 'support-reply' : 'support-create'}
        />
        <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
          {state.intent && (
            <Button
              variant="ghost"
              disabled={state.pending}
              onClick={form.startNew}
              className="rounded-full text-sm"
            >
              {t('newSubmission')}
            </Button>
          )}
          <Button
            type="submit"
            disabled={!form.canSubmit}
            className="h-11 rounded-full bg-inverse-surface px-5 text-sm font-semibold text-surface-lowest hover:opacity-90"
          >
            {state.submitting ? (
              <Spinner className="size-4" aria-hidden="true" />
            ) : (
              <SendIcon aria-hidden="true" className="size-4 rtl:-scale-x-100" />
            )}
            {t(state.intent ? 'retryIntent' : submitLabel)}
          </Button>
        </div>
      </div>
    </form>
  );
}
