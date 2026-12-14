'use client';

import { useEffect, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { TablePagination } from '../../../components/data-table/table-pagination';
import { Button } from '../../../components/ui/button';
import { Card } from '../../../components/ui/card';
import { Spinner } from '../../../components/ui/spinner';
import { Icon } from '../../../components/ui/icon';
import { toast } from '../../../components/ui/toast';
import { CoreApiConnection } from './core-api-connection';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { getDocumentationHref } from '../../../lib/documentation';
import { ConsolePageHeading, ConsoleResourceError } from '../index';
import { useConsoleErrorRecovery } from '../account';
import type { AuthError, AuthResult } from '../../auth';
import type { CoreKey, KeysActions, KeysQuery } from './core-keys-contract';
import { CoreCreateKeyDialog, type CreatedKeySummary } from './core-create-key-dialog';
import { CoreKeyFilters, type KeyStatusFilter } from './core-key-filters';
import { CoreKeyList } from './core-key-list';
import { CoreRevokeKeyDialog } from './core-revoke-key-dialog';
import { NewKeySecret } from './new-key-secret';
import { invalidateKeys, keysQueryKey, useKeysQuery, type KeysInitial } from './query';
import { accountQueryKey, useAccountQueryScope } from '../../../lib/query';
import { keysParameters } from './keys-query-contract';

interface KeysPageProps {
  initial: KeysInitial;
  initialCreateOpen?: boolean;
  actions: KeysActions;
  apiOrigin: string | null;
}

interface ToggleFailure {
  apiKey: CoreKey;
  enabled: boolean;
  error: AuthError;
}

function useKeyEnableToggle(setEnabled: KeysActions['setEnabled'], onToggled: () => void) {
  const t = useTranslations('console.keyPage');
  const scope = useAccountQueryScope();
  const [togglingIds, setTogglingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [failure, setFailure] = useState<ToggleFailure | null>(null);
  useConsoleErrorRecovery(failure?.error ?? null);
  const lifetime = useRef({ active: false, pending: new Set<string>() });
  useEffect(() => {
    const { current } = lifetime;
    current.active = true;
    return () => {
      current.active = false;
    };
  }, []);
  async function toggle(apiKey: CoreKey, enabled: boolean) {
    if (!lifetime.current.active || lifetime.current.pending.has(apiKey.id)) return;
    const current = scope.capture();
    if (!current()) return;
    lifetime.current.pending.add(apiKey.id);
    setTogglingIds(new Set(lifetime.current.pending));
    setFailure(null);
    let response: AuthResult<CoreKey>;
    try {
      response = await setEnabled(apiKey.id, enabled);
    } catch {
      response = { ok: false, error: { kind: 'network' } };
    }
    lifetime.current.pending.delete(apiKey.id);
    if (!lifetime.current.active || !current()) return;
    setTogglingIds(new Set(lifetime.current.pending));
    if (response.ok) {
      toast.add({ title: t(enabled ? 'enabledNotice' : 'disabledNotice'), type: 'success' });
      onToggled();
    } else {
      setFailure({ apiKey, enabled, error: response.error });
    }
  }
  return { togglingIds, failure, toggle };
}

function KeySecurityStrip() {
  const t = useTranslations('console.keyPage');
  const locale = useLocale();
  return (
    <section className="flex flex-col justify-between gap-4 px-1 py-2 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3.5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary-container/60 text-brand-secondary">
          <ShieldCheck className="size-5" aria-hidden="true" />
        </span>
        <p className="min-w-0 text-[13px] leading-snug text-on-surface-variant">
          <strong className="me-1.5 font-semibold text-foreground">{t('securityTitle')}</strong>
          <span>{t('securityDescription')}</span>
        </p>
      </div>
      <a
        href={getDocumentationHref(locale)}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex shrink-0 items-center gap-1 text-[13px] font-semibold whitespace-nowrap text-brand-secondary transition-colors hover:opacity-80"
      >
        <span>{t('readDocs')}</span>
        <Icon name="arrow-up-right" className="[&_svg]:size-3.5" />
      </a>
    </section>
  );
}

function summarizeKeyCounts(items: readonly CoreKey[]) {
  return {
    all: items.length,
    active: items.filter((item) => item.status === 'active').length,
    disabled: items.filter((item) => item.status === 'disabled').length,
    revoked: items.filter((item) => item.status === 'revoked').length,
    expired: items.filter((item) => item.status === 'expired').length,
    exhausted: items.filter((item) => item.status === 'exhausted').length,
  };
}

function KeysTableCard({
  data,
  visibleItems,
  pending,
  error,
  enableToggle,
  onPageChange,
  onRefresh,
  onEdit,
  onRevoke,
}: {
  data: ReturnType<typeof useKeysQuery>['data'];
  visibleItems: CoreKey[];
  pending: boolean;
  error: ReturnType<typeof useKeysQuery>['error'];
  enableToggle: ReturnType<typeof useKeyEnableToggle>;
  onPageChange: (page: number) => void;
  onRefresh: () => void;
  onEdit: (key: CoreKey) => void;
  onRevoke: (key: CoreKey) => void;
}) {
  const t = useTranslations('console.keyPage');
  const pagination = useTranslations('console.pagination');
  return (
    <Card className="overflow-hidden rounded-2xl border border-border p-3 shadow-xs sm:p-5">
      {!data && !error && pending && (
        <div className="flex justify-center p-10">
          <Spinner aria-label={t('loading')} />
        </div>
      )}
      {data && (
        <>
          <CoreKeyList
            items={visibleItems}
            pending={pending}
            togglingIds={enableToggle.togglingIds}
            onToggleEnabled={(apiKey, enabled) => void enableToggle.toggle(apiKey, enabled)}
            onEdit={onEdit}
            onRevoke={onRevoke}
          />
          {data.page > 1 && BigInt(data.total) <= BigInt(data.size) && (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => onPageChange(1)}
            >
              <Icon name="chevron-left" className="rtl:rotate-180" />
              {pagination('previous')}
            </Button>
          )}
          {BigInt(data.total) > BigInt(data.size) && (
            <TablePagination
              page={data.page}
              size={data.size}
              total={data.total}
              maxPage={1000000}
              disabled={pending}
              onPageChange={onPageChange}
            />
          )}
        </>
      )}
      {error && <ConsoleResourceError error={error} onRetry={onRefresh} />}
      {enableToggle.failure && (
        <ConsoleResourceError
          error={enableToggle.failure.error}
          onRetry={() => {
            if (enableToggle.failure) {
              void enableToggle.toggle(enableToggle.failure.apiKey, enableToggle.failure.enabled);
            }
          }}
        />
      )}
    </Card>
  );
}

function KeysPage({ initial, actions, apiOrigin, initialCreateOpen = false }: KeysPageProps) {
  const t = useTranslations('console.keyPage');
  const scope = useAccountQueryScope();
  const [query, setQuery] = useState<KeysQuery>({
    page: initial.result.ok ? initial.result.data.page : 1,
    size: initial.result.ok ? initial.result.data.size : 20,
  });
  const { data, error, isFetching: pending, refresh } = useKeysQuery(query, initial);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<KeyStatusFilter>('all');
  const [creating, setCreating] = useState(initialCreateOpen);
  const [editing, setEditing] = useState<CoreKey | null>(null);
  const [createdSecret, setCreatedSecret] = useState<{
    secret: string;
    summary?: CreatedKeySummary;
  } | null>(null);
  const [revoking, setRevoking] = useState<CoreKey | null>(null);

  function load(next: KeysQuery) {
    if (!scope.capture()() || !scope.owner) return;
    if (JSON.stringify(keysParameters(next)) === JSON.stringify(keysParameters(query))) {
      void refresh();
      return;
    }
    void scope.client.invalidateQueries({
      queryKey: accountQueryKey(scope.epoch, keysQueryKey(scope.owner, next)),
      exact: true,
      refetchType: 'none',
    });
    setQuery(next);
  }

  function changed(resetFilters = false) {
    void invalidateKeys(scope);
    if (resetFilters) setStatusFilter('all');
    load(resetFilters ? { page: 1, size: query.size } : { ...query, page: 1 });
  }

  const enableToggle = useKeyEnableToggle(actions.setEnabled, () => {
    void invalidateKeys(scope);
    load(query);
  });

  const allItems = data?.items ?? [];
  const counts = summarizeKeyCounts(allItems);
  const visibleItems =
    statusFilter === 'all' ? allItems : allItems.filter((item) => item.status === statusFilter);

  return (
    <div className="space-y-5">
      <ConsolePageHeading title={t('title')}>
        <Button
          onClick={() => setCreating(true)}
          className="h-10 min-h-10 rounded-xl bg-inverse-surface px-4 text-[13px] font-semibold text-surface-lowest hover:opacity-90"
        >
          <Icon name="plus" />
          {t('create')}
        </Button>
      </ConsolePageHeading>

      <CoreKeyFilters
        search={search}
        total={data?.total}
        statusFilter={statusFilter}
        counts={counts}
        pending={pending}
        onChange={setSearch}
        onStatusFilterChange={setStatusFilter}
        onApply={() => load({ page: 1, size: query.size, search: search.trim() })}
        onClear={() => {
          setSearch('');
          if (query.search) load({ page: 1, size: query.size });
        }}
        onRefresh={() => load(query)}
      />

      <KeysTableCard
        data={data}
        visibleItems={visibleItems}
        pending={pending}
        error={error}
        enableToggle={enableToggle}
        onPageChange={(page) => load({ ...query, page })}
        onRefresh={() => void refresh()}
        onEdit={setEditing}
        onRevoke={setRevoking}
      />

      <CoreApiConnection origin={apiOrigin} />
      <KeySecurityStrip />

      {creating && (
        <CoreCreateKeyDialog
          actions={actions}
          onClose={() => setCreating(false)}
          onCreated={(key, summary) => {
            setCreating(false);
            setCreatedSecret({ secret: key.secret, summary });
            setSearch('');
            changed(true);
          }}
        />
      )}
      {editing && (
        <CoreCreateKeyDialog
          key={editing.id}
          actions={actions}
          editingKey={editing}
          onClose={() => setEditing(null)}
          onUpdated={() => {
            setEditing(null);
            toast.add({ title: t('updatedNotice'), type: 'success' });
            void invalidateKeys(scope);
            load(query);
          }}
        />
      )}
      {createdSecret && (
        <NewKeySecret
          secret={createdSecret.secret}
          metadata={createdSecret.summary}
          onClose={() => setCreatedSecret(null)}
        />
      )}
      {revoking && (
        <CoreRevokeKeyDialog
          apiKey={revoking}
          actions={actions}
          onClose={() => setRevoking(null)}
          onRevoked={() => {
            setRevoking(null);
            toast.add({ title: t('revokedNotice'), type: 'success' });
            changed();
          }}
        />
      )}
    </div>
  );
}

export function CoreKeysPage(props: KeysPageProps) {
  const scope = useAccountQueryScope();
  if (!scope.enabled || !scope.owner) return null;
  return (
    <KeysPage
      key={`${scope.epoch}:${scope.revision}:${scope.owner.issuer ?? ''}:${scope.owner.id}`}
      {...props}
    />
  );
}
