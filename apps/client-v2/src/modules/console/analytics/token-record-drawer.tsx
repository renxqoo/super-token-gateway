'use client';

import { Dialog } from '@base-ui/react/dialog';
import { useContext } from 'react';
import { Button } from '../../../components/ui/button';
import { ButtonLink } from '../../../components/ui/button-link';
import { Icon } from '../../../components/ui/icon';
import { LocalTime } from '../../../components/ui/local-time';
import { OverlayContainer } from '../../../components/ui/overlay-container';
import { toast } from '../../../components/ui/toast';
import { copyText } from '../../../lib/copy-text';
import { formatMicroCreditsPlain, formatMicroUsd } from '../../../lib/credits';
import { useLocalDateTime, useLocale, useTranslations } from '../../../lib/i18n';
import { CreditAmount } from '../index';
import type { RequestRecord } from './core-analytics-contract';
import { DiagnosticFields } from './request-diagnostics';
import { computeTotalTokens } from './core-request-table';

function buildRecordSummary(record: RequestRecord, timeLine: string): string {
  const totalTokens = computeTotalTokens(record);
  const charge =
    record.chargeMicro === null
      ? '-'
      : `${formatMicroCreditsPlain(record.chargeMicro)} Credits (${record.chargeMicro} micro)`;
  return [
    `Record ID: ${record.id}`,
    `Request ID: ${record.requestId ?? '-'}`,
    timeLine,
    `Model: ${record.model ?? '-'}`,
    `Input tokens: ${record.inputTokens ?? '-'}`,
    `Output tokens: ${record.outputTokens ?? '-'}`,
    `Total tokens: ${totalTokens ?? '-'}`,
    `Charge: ${charge}`,
    `Duration: ${record.durationMs === null ? '-' : `${record.durationMs} ms`}`,
  ].join('\n');
}

function TokenRecordDetails({
  record,
  onCopy,
}: {
  record: RequestRecord;
  onCopy: (text: string) => void;
}) {
  const t = useTranslations('analytics.core');
  const locale = useLocale();
  const format = new Intl.NumberFormat(locale);
  const formatInteger = (value: string | null) =>
    value === null ? '-' : format.format(BigInt(value));
  const totalTokens = computeTotalTokens(record);
  const requestIdValue = record.requestId;

  return (
    <div className="flex-1 space-y-4 overflow-y-auto p-6">
      <div className="rounded-2xl bg-surface-low p-4">
        <dl className="space-y-2.5 text-xs">
          <div className="flex items-start justify-between gap-4">
            <dt className="shrink-0 text-on-surface-variant">{t('recordId')}</dt>
            <dd className="font-mono-tabular text-end break-all text-foreground" dir="ltr">
              {record.id}
            </dd>
          </div>
          <div className="flex items-start justify-between gap-4">
            <dt className="shrink-0 text-on-surface-variant">{t('requestId')}</dt>
            <dd className="min-w-0 text-end">
              {requestIdValue === null ? (
                <span className="text-on-surface-variant">{'-'}</span>
              ) : (
                <button
                  type="button"
                  aria-label={`${t('requestId')}: ${requestIdValue}`}
                  onClick={() => onCopy(requestIdValue)}
                  className="font-mono-tabular inline-flex max-w-full items-center gap-1.5 rounded-full bg-card px-2.5 py-0.5 text-xs text-foreground shadow-xs transition-colors hover:bg-surface-container"
                >
                  <span className="break-all" dir="ltr">
                    {requestIdValue}
                  </span>
                  <Icon name="copy" className="shrink-0 text-on-surface-variant [&_svg]:size-3" />
                </button>
              )}
            </dd>
          </div>
          <div className="flex items-start justify-between gap-4">
            <dt className="shrink-0 text-on-surface-variant">{t('localTime')}</dt>
            <dd className="font-mono-tabular text-end text-foreground">
              {record.createdAt === null ? '-' : <LocalTime timestamp={record.createdAt} />}
            </dd>
          </div>
        </dl>
      </div>

      <div className="rounded-2xl bg-surface-low p-4">
        <dl className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-4">
            <dt className="shrink-0 text-on-surface-variant">{t('model')}</dt>
            <dd className="min-w-0 text-end">
              {record.model === null ? (
                <span className="text-on-surface-variant">{'-'}</span>
              ) : (
                <span className="font-mono-tabular inline-flex items-center rounded-full bg-card px-2.5 py-0.5 text-xs font-medium text-foreground">
                  <bdi>{record.model}</bdi>
                </span>
              )}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="shrink-0 text-on-surface-variant">{t('duration')}</dt>
            <dd className="font-mono-tabular text-end font-medium text-foreground">
              {record.durationMs === null ? '-' : `${record.durationMs} ms`}
            </dd>
          </div>
        </dl>
      </div>

      <div className="rounded-2xl bg-surface-low p-4">
        <dl className="space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-4">
            <dt className="text-on-surface-variant">{t('input')}</dt>
            <dd className="font-mono-tabular font-semibold text-brand-secondary">
              {formatInteger(record.inputTokens)}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-on-surface-variant">{t('output')}</dt>
            <dd className="font-mono-tabular font-semibold text-foreground">
              {formatInteger(record.outputTokens)}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 border-t border-surface-container pt-2.5">
            <dt className="font-semibold text-foreground">{t('totalTokens')}</dt>
            <dd className="font-mono-tabular text-sm font-bold text-foreground">
              {formatInteger(totalTokens)}
            </dd>
          </div>
        </dl>
      </div>

      <DiagnosticFields record={record} />
      <div className="rounded-2xl bg-inverse-surface p-4 text-surface-lowest">
        <dl className="space-y-1.5 text-xs">
          <dt className="font-medium text-surface-lowest/80">{t('charge')}</dt>
          <dd className="space-y-1">
            {record.chargeMicro === null ? (
              '-'
            ) : (
              <>
                <div className="font-mono-tabular text-xl font-bold">
                  <CreditAmount micro={record.chargeMicro} />
                </div>
                <p className="font-mono-tabular text-xs text-surface-lowest/80">
                  {t('usdEquivalent', {
                    amount: formatMicroUsd(record.chargeMicro, locale),
                  })}
                </p>
                <p className="font-mono-tabular text-xs text-surface-lowest/80" dir="ltr">
                  {t('rawMicro')}: {record.chargeMicro}
                </p>
              </>
            )}
          </dd>
        </dl>
      </div>
    </div>
  );
}

export function TokenRecordDrawer({
  record,
  onClose,
}: {
  record: RequestRecord | null;
  onClose: () => void;
}) {
  const container = useContext(OverlayContainer);
  const t = useTranslations('analytics.core');
  const consoleT = useTranslations('console');
  const formatDateTime = useLocalDateTime();

  const feedback = useTranslations('cmsModel');
  async function handleCopy(text: string, success = feedback('copied')) {
    const ok = await copyText(text);
    toast.add({ title: ok ? success : feedback('copyFailed'), type: ok ? 'success' : 'error' });
  }

  function copySummary(selected: RequestRecord) {
    const timestamp =
      selected.createdAt &&
      formatDateTime(selected.createdAt, {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZoneName: 'longOffset',
      });
    return handleCopy(
      buildRecordSummary(selected, `${t('localTime')}: ${timestamp ?? '-'}`),
      t('copiedSummary'),
    );
  }

  return (
    <Dialog.Root
      open={record !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal container={container}>
        <Dialog.Backdrop className="fixed inset-0 z-90 bg-slate-950/45 dark:bg-black/60 backdrop-blur-[4px]" />
        <Dialog.Popup
          aria-describedby={undefined}
          className="fixed inset-y-0 end-0 z-100 flex w-[min(480px,100vw)] flex-col rounded-s-[24px] bg-popover text-popover-foreground shadow-(--dialog-shadow) outline-none"
        >
          <div className="flex items-center justify-between gap-4 px-6 pt-6 pb-2">
            <Dialog.Title className="text-[18px] font-bold tracking-tight text-foreground">
              {t('recordDetailTitle')}
            </Dialog.Title>
            <Dialog.Close
              aria-label={consoleT('keyPage.close')}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-low text-on-surface-variant hover:bg-surface-container hover:text-foreground"
            >
              <Icon name="x" />
            </Dialog.Close>
          </div>
          {record && (
            <>
              <TokenRecordDetails record={record} onCopy={(text) => void handleCopy(text)} />
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-surface-container bg-surface/60 px-6 py-4">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void copySummary(record)}
                  className="h-9.5 rounded-full bg-surface-low px-4 text-xs font-semibold text-foreground hover:bg-surface-container"
                >
                  {t('copySummary')}
                </Button>
                <ButtonLink
                  href={
                    record.requestId !== null
                      ? `/console/support/new?requestId=${encodeURIComponent(record.requestId)}`
                      : '/console/support/new'
                  }
                  className="h-9.5 rounded-full bg-inverse-surface px-4 text-xs font-semibold text-surface-lowest hover:opacity-90"
                >
                  {t('openTicket')}
                </ButtonLink>
              </div>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
