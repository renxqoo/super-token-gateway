'use client';

import { useState } from 'react';
import { ChevronRightIcon, Link2Icon, SearchIcon, XIcon } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Select } from '../../../components/ui/select';
import { LocalTime } from '../../../components/ui/local-time';
import { Spinner } from '../../../components/ui/spinner';
import { TablePagination } from '../../../components/data-table/table-pagination';
import { useTranslations } from '../../../lib/i18n';
import type {
  SupportPage,
  SupportReference,
  SupportReferenceOption,
  SupportReferenceQuery,
} from './support-contract';
import { useSupportReferences } from './query';
import { SupportQueryFeedback } from './support-query-feedback';
import { SupportError } from './support-error';
import { SupportCopyButton } from './support-ui';

export function SupportReferencePicker({
  value,
  hint,
  onChange,
  disabled,
  error,
}: {
  value: SupportReference | undefined;
  hint?: SupportReference;
  onChange: (value?: SupportReference) => void;
  disabled: boolean;
  error?: string;
}) {
  const t = useTranslations('support');
  const consoleKeys = useTranslations('console.keyPage');
  const [type, setType] = useState<'task' | 'request'>(() => value?.type ?? hint?.type ?? 'task');
  const [search, setSearch] = useState(hint?.id ?? '');
  const [input, setInput] = useState<SupportReferenceQuery | null>(
    hint ? { type: hint.type, page: 1, search: hint.id } : null,
  );
  const resource = useSupportReferences(input);
  const pending = resource.isFetching;
  const result = resource.data;
  function reload(page = 1, searchOverride?: string) {
    const trimmed = (searchOverride ?? search).trim();
    if (searchOverride === undefined && trimmed !== search) setSearch(trimmed);
    const next = { type, page, search: trimmed };
    if (JSON.stringify(next) === JSON.stringify(input)) void resource.refresh();
    else setInput(next);
  }
  return (
    <fieldset
      id="support-create-reference"
      tabIndex={-1}
      disabled={disabled}
      aria-invalid={Boolean(error)}
      aria-describedby={error ? 'support-reference-error' : undefined}
      className="min-w-0 space-y-3.5 rounded-xl border border-border bg-surface-subtle/30 p-4 focus:outline-none aria-invalid:border-destructive"
    >
      <legend className="px-1.5 text-sm font-medium text-foreground">
        {t('reference')}
        <span aria-hidden="true" className="ms-1 text-destructive">
          *
        </span>
      </legend>
      {value ? (
        <SelectedReferenceBar value={value} disabled={disabled} onClear={() => onChange()} />
      ) : (
        <>
          <p className="text-xs leading-5 text-muted-foreground">{t('referenceHint')}</p>
          <div className="grid gap-2.5 sm:grid-cols-[auto_1fr_auto] sm:items-end">
            <div className="space-y-1.5">
              <span className="block text-xs font-medium text-muted-foreground">
                {t('referenceType')}
              </span>
              <Select
                label={t('referenceType')}
                value={type}
                disabled={disabled || pending}
                options={['task', 'request'].map((key) => ({ value: key, label: t(key) }))}
                onValueChange={(key) => {
                  const next = key === 'task' ? 'task' : 'request';
                  setType(next);
                  setSearch('');
                  onChange();
                  setInput(null);
                }}
              />
            </div>
            <div className="relative min-w-0">
              <Input
                aria-label={t('searchReference')}
                placeholder={t('searchReference')}
                value={search}
                disabled={disabled}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  if (!pending) reload(1);
                }}
                className="min-w-0 w-full pe-8 text-sm"
              />
              {search && !disabled && (
                <button
                  type="button"
                  aria-label={consoleKeys('clearSearch')}
                  onClick={() => {
                    setSearch('');
                    if (input) reload(1, '');
                  }}
                  className="absolute end-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:text-foreground"
                >
                  <XIcon aria-hidden="true" className="size-3.5" />
                </button>
              )}
            </div>
            <Button variant="outline" disabled={disabled || pending} onClick={() => reload(1)}>
              {pending ? (
                <Spinner className="size-3.5" aria-hidden="true" />
              ) : (
                <SearchIcon aria-hidden="true" className="size-3.5" />
              )}
              {t('search')}
            </Button>
          </div>
          {resource.error && <SupportError error={resource.error} recover={false} />}
          <SupportQueryFeedback fetching={!result && pending} paused={resource.isPaused} />
          {result && (
            <ReferenceResults
              result={result}
              disabled={disabled}
              pending={pending}
              onSelect={(option) => onChange({ type: option.type, id: option.id })}
              onPage={(page) => reload(page, input?.search)}
            />
          )}
        </>
      )}
      {error && (
        <p id="support-reference-error" role="alert" className="text-xs leading-5 text-destructive">
          {t(error)}
        </p>
      )}
    </fieldset>
  );
}

function SelectedReferenceBar({
  value,
  disabled,
  onClear,
}: {
  value: SupportReference;
  disabled: boolean;
  onClear: () => void;
}) {
  const t = useTranslations('support');
  const consoleKeys = useTranslations('console.keyPage');
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <Link2Icon aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
        <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-medium text-secondary-foreground">
          {t(value.type)}
        </span>
        <SupportCopyButton value={value.id} label={t(value.type)} />
      </div>
      {!disabled && (
        <Button
          variant="ghost"
          size="icon"
          className="size-7 min-h-7 rounded-md text-muted-foreground hover:text-foreground"
          aria-label={consoleKeys('clearSearch')}
          onClick={onClear}
        >
          <XIcon aria-hidden="true" className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

function ReferenceResults({
  result,
  disabled,
  pending,
  onSelect,
  onPage,
}: {
  result: SupportPage<SupportReferenceOption>;
  disabled: boolean;
  pending: boolean;
  onSelect: (option: SupportReferenceOption) => void;
  onPage: (page: number) => void;
}) {
  const t = useTranslations('support');
  return (
    <div className="space-y-2.5">
      {result.items.length > 0 ? (
        <ul
          aria-label={t('chooseReference')}
          className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border bg-background"
        >
          {result.items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                disabled={disabled || pending}
                onClick={() => onSelect(item)}
                className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-start transition-colors hover:bg-surface-subtle focus-visible:bg-surface-subtle focus-visible:outline-none"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <code
                      dir="ltr"
                      className="truncate font-code text-xs font-medium text-foreground"
                    >
                      <bdi>{item.id}</bdi>
                    </code>
                    {item.model && (
                      <span className="max-w-44 truncate rounded bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground">
                        {item.model}
                      </span>
                    )}
                    {item.status && (
                      <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {item.status}
                      </span>
                    )}
                  </div>
                  {item.created_at && (
                    <div className="text-[11px] text-muted-foreground">
                      <LocalTime timestamp={item.created_at} />
                    </div>
                  )}
                </div>
                <ChevronRightIcon
                  aria-hidden="true"
                  className="size-4 shrink-0 text-on-surface-variant rtl:rotate-180"
                />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed border-border px-4 py-5 text-center text-xs text-muted-foreground">
          {t('noReferences')}
        </p>
      )}
      {result.total > result.size && (
        <TablePagination
          page={result.page}
          size={result.size}
          total={String(result.total)}
          maxPage={10000}
          disabled={pending}
          onPageChange={onPage}
        />
      )}
    </div>
  );
}
