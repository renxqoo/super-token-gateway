'use client';

import { ArrowUpRight, Eraser, LoaderCircle, Sparkles, Square } from 'lucide-react';
import { type RefObject } from 'react';
import { useWorkspaceLabels } from './workspace-labels';
import { cn } from '../../lib/cn';
import type { MediaKind } from './contract';
import { formatMicroCreditsPlain, formatQuoteUsd, isDecimalInteger } from '../../lib/credits';
import { useFormattingLocale, useTranslations } from '../../lib/i18n';
import { Link } from '../../lib/navigation';

interface MediaActionState {
  pending: boolean;
  stop: () => void;
  restoring?: boolean;
}

function MediaActionMessages({
  notice,
  error,
  errorId,
  creation,
}: {
  notice?: string | false;
  error?: string | null;
  errorId: string;
  creation: boolean;
}) {
  return (
    <>
      {notice && (
        <p
          role="status"
          className={`text-xs ${creation ? 'text-muted-foreground' : 'text-on-surface-variant'}`}
        >
          {notice}
        </p>
      )}
      {error && (
        <p
          id={errorId}
          role="alert"
          className={`text-xs leading-4 ${creation ? 'text-destructive' : 'text-destructive'}`}
        >
          {error}
        </p>
      )}
    </>
  );
}

export function MediaActionBar({
  error,
  errorId,
  notice,
  request,
  amount,
  canSubmit,
  checking,
  submit,
  onReset,
  onResume,
  onDiscard,
  showTopUp,
  onTopUp,
  creation = false,
  submitting = false,
  detail,
  status,
}: {
  status?: React.ReactNode;
  error?: string | null;
  errorId: string;
  notice?: string | false;
  request: MediaActionState;
  amount: string | null;
  canSubmit: boolean;
  checking: boolean;
  submit: RefObject<HTMLButtonElement | null>;
  onReset: () => void;
  onResume: (() => void) | null;
  onDiscard: () => void;
  showTopUp: boolean;
  onTopUp?: () => void;
  creation?: boolean;
  submitting?: boolean;
  detail?: SubmitProps['detail'];
}) {
  const t = useTranslations('playground');
  return (
    <div
      className={`grid shrink-0 ${creation ? 'gap-3 border-t border-divider pt-4' : 'gap-2.5 pt-2'}`}
    >
      <MediaActionMessages notice={notice} error={error} errorId={errorId} creation={creation} />
      <MediaActionButtons
        {...{
          request,
          creation,
          submit,
          canSubmit,
          checking,
          submitting,
          amount,
          onReset,
          detail,
          status,
        }}
      />
      {onResume && !request.pending && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onResume}
            className={`text-xs underline focus-visible:outline-2 text-brand-secondary`}
          >
            {t('recoverOriginal')}
          </button>
          <button
            type="button"
            onClick={onDiscard}
            className={`text-xs underline focus-visible:outline-2 ${creation ? 'text-muted-foreground' : 'text-on-surface-variant'}`}
          >
            {t('discardVideo')}
          </button>
        </div>
      )}
      {creation && showTopUp && (
        <Link
          href="/console/billing"
          onClick={
            onTopUp
              ? (event) => {
                  event.preventDefault();
                  onTopUp();
                }
              : undefined
          }
          className={`justify-self-end text-xs hover:underline focus-visible:outline-2 text-brand-secondary`}
        >
          {t('topUp')}
        </Link>
      )}
    </div>
  );
}

interface SubmitProps {
  status?: React.ReactNode;
  detail?: { kind: MediaKind; priceMicro?: string; speech: boolean; previewOnly: boolean };
  request: MediaActionState;
  creation: boolean;
  submit: RefObject<HTMLButtonElement | null>;
  canSubmit: boolean;
  checking: boolean;
  submitting: boolean;
  amount: string | null;
}

function MediaActionButtons({ onReset, ...props }: SubmitProps & { onReset: () => void }) {
  const kind = props.detail?.kind;
  const t = useTranslations('playground');
  const labels = useWorkspaceLabels();
  const messages = useTranslations();
  if (props.creation) {
    return (
      <>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-on-surface-variant">
          <span>{messages('creation.estimatedCost')}</span>
          <bdi className="font-mono-tabular font-bold text-foreground">
            {props.amount ?? t('estimateUnavailable')}
          </bdi>
        </div>
        <div className="flex min-h-12 min-w-0 overflow-hidden rounded-full bg-primary text-primary-foreground shadow-button">
          <button
            type="button"
            aria-label={t('reset')}
            title={t('reset')}
            className="grid w-11 shrink-0 place-items-center border-e border-current/15 hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 dark:hover:bg-black/10 dark:focus-visible:outline-current"
            onClick={onReset}
          >
            <Eraser aria-hidden className="size-4" />
          </button>
          <MediaSubmitButton {...props} />
        </div>
      </>
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
      <button
        type="button"
        aria-label={t('reset')}
        title={t('reset')}
        className={cn(
          'inline-flex min-h-9 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold text-on-surface-variant transition-colors hover:bg-surface-low hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring',
          kind === 'image' && 'bg-surface-container',
          kind === 'audio' && 'ps-0',
        )}
        onClick={onReset}
      >
        <span>{props.detail ? labels('reset') : t('reset')}</span>
      </button>
      {props.status}
      {(!props.detail?.previewOnly || props.request.pending) && (
        <div
          className={cn(
            'min-w-0 max-w-full overflow-hidden rounded-full bg-primary text-primary-foreground dark:shadow-button!',
            kind === 'image' && 'send-halo',
            kind === 'audio' && 'shadow-[0_8px_22px_#00597c55]',
            kind === 'video' && 'shadow-[0_0_0_4px_#00597c22,0_8px_22px_#0c0f1033]',
          )}
        >
          <MediaSubmitButton {...props} />
        </div>
      )}
    </div>
  );
}

const primaryAction =
  'flex min-h-10 min-w-0 flex-1 flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 px-5 py-2.5 text-sm leading-5 font-semibold enabled:hover:opacity-95 focus-visible:outline-2 focus-visible:-outline-offset-2 dark:focus-visible:outline-current disabled:opacity-50';

function SubmittingLabel() {
  const t = useTranslations('mediaStudio');
  return t('state.submitting');
}

function MediaSubmitButton({
  request,
  creation,
  submit,
  canSubmit,
  checking,
  submitting,
  amount,
  detail,
}: SubmitProps) {
  const t = useTranslations('playground');
  const pending = request.pending && !request.restoring;
  return request.pending && !creation ? (
    <button
      type="button"
      className={primaryAction}
      onClick={(event) => {
        event.preventDefault();
        request.stop();
      }}
    >
      <Square className="size-4 shrink-0" aria-hidden />
      {t('stopObserving')}
    </button>
  ) : (
    <button
      ref={submit}
      type="submit"
      disabled={!canSubmit || checking || request.pending}
      aria-busy={pending || checking}
      className={cn(
        primaryAction,
        detail && 'px-6 disabled:opacity-100',
        detail && detail.kind !== 'image' && 'min-h-11',
        detail?.kind === 'image' && 'text-xs',
      )}
    >
      {detail && !pending && !checking ? (
        <RunLabel {...detail} amount={amount} />
      ) : (
        <MediaSubmitContent {...{ pending, checking, submitting, amount, creation }} />
      )}
    </button>
  );
}

function MediaSubmitContent({
  creation,
  pending,
  checking,
  submitting,
  amount,
}: Pick<SubmitProps, 'checking' | 'submitting' | 'amount' | 'creation'> & { pending: boolean }) {
  const t = useTranslations('playground');
  const loading = pending || checking;
  let label;
  if (pending && submitting) label = <SubmittingLabel />;
  else if (pending) label = t('generating');
  else label = t(checking ? 'checking' : 'generate');
  return (
    <>
      {loading ? (
        <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />
      ) : (
        creation && (
          <Sparkles
            className="size-4 shrink-0 text-brand-amber dark:text-primary-foreground"
            aria-hidden
          />
        )
      )}
      {label}{' '}
      {amount !== null && (
        <bdi
          className={`font-mono-tabular max-w-full min-w-0 wrap-anywhere ${amount ? '' : 'text-xs font-medium opacity-80'}`}
          title={amount ? t('estimate', { amount }) : t('estimateUnavailable')}
        >
          {amount}
        </bdi>
      )}
      {!creation && !loading && (
        <ArrowUpRight className="size-4 shrink-0 rtl:-scale-x-100" aria-hidden />
      )}
    </>
  );
}

function RunLabel({
  speech,
  priceMicro,
  amount,
}: NonNullable<SubmitProps['detail']> & { amount: string | null }) {
  const t = useTranslations('playground');
  const locale = useFormattingLocale();
  const labels = useWorkspaceLabels();
  const cost = isDecimalInteger(priceMicro)
    ? formatQuoteUsd(formatMicroCreditsPlain(priceMicro), locale)
    : null;
  return (
    <>
      <span className="sr-only">{t('generate')} </span>
      <span>
        {labels(speech ? 'synthesize' : 'run')}
        {cost && (
          <>
            {' '}
            · {labels('est')}{' '}
            <bdi title={amount ?? undefined} className="font-mono-tabular">
              {cost}
            </bdi>
          </>
        )}
      </span>
      <ArrowUpRight aria-hidden className="size-3.5 rtl:-scale-x-100" />
    </>
  );
}
