import type { SQL } from "bun";
type AccountingScope = { account_id: string; channel_id: string };
type SupplierAccountingWrite = AccountingScope & {
  expected_revision: number;
  active: boolean;
  balance?: Record<string, unknown> | undefined;
  webhook?: Record<string, unknown> | undefined;
  poll?: (Record<string, unknown> & { currency: string }) | undefined;
  import_currency?: string | undefined;
};
type SupplierAccountingConnection = Omit<SupplierAccountingWrite, "expected_revision"> & {
  id: string;
  revision: number;
};

export function createSupplierAccountingRepository(db: SQL) {
  return {
    list(accountId: string) {
      return db<
        (SupplierAccountingConnection & {
          receipts_pending: number;
          receipts_review: number;
          receipts_archived: number;
        })[]
      >`
        SELECT connection.id, account_id, channel_id, connection.revision, active, settings->'balance' AS balance,
               settings->'webhook' AS webhook, settings->'poll' AS poll, settings->>'import_currency' AS import_currency,
               poll_status.status AS poll_status, poll_status.error_code AS poll_error,
               poll_status.attempted_at AS poll_attempted_at, poll_status.succeeded_at AS poll_succeeded_at,
               pending::int AS receipts_pending, review::int AS receipts_review, archived::int AS receipts_archived
        FROM public.supplier_accounting_current connection
        LEFT JOIN public.supplier_accounting_poll_status poll_status
          ON poll_status.source = connection.id AND poll_status.revision = connection.revision
        CROSS JOIN LATERAL (
          SELECT count(*) FILTER (WHERE status = 'PENDING') AS pending,
                 count(*) FILTER (WHERE status = 'REVIEW') AS review,
                 count(*) FILTER (WHERE status = 'ARCHIVED') AS archived
          FROM public.supplier_receipt_inbox WHERE source = connection.id AND status <> 'MATCHED'
        ) receipts
        WHERE account_id = ${accountId} ORDER BY connection.id
      `;
    },

    reviewReceipts(
      accountId: string,
      source: string,
      offset: number,
      limit: number,
      status: "REVIEW" | "ARCHIVED" = "REVIEW",
    ) {
      return db<
        {
          evidence_ref: string;
          provider_request_id: string;
          currency: string;
          supplier_cost_atoms: string | null;
          status: typeof status;
          review_reason: string | null;
          review_revision: number;
          conflicting_receipt: unknown;
          review_history: unknown[];
          received_at: string;
        }[]
      >`
        SELECT evidence_ref, provider_request_id, currency, supplier_cost_atoms::text,
          status, review_reason, review_revision, conflicting_receipt, review_history, received_at
        FROM public.supplier_receipt_inbox
        WHERE account_id = ${accountId} AND source = ${source} AND status = ${status}
        ORDER BY received_at DESC, evidence_ref LIMIT ${limit} OFFSET ${offset}
      `;
    },

    async balance(accountId: string, channelId: string) {
      const [row] = await db<
        {
          id: string;
          revision: number;
          balance: NonNullable<SupplierAccountingConnection["balance"]>;
        }[]
      >`
        SELECT id, revision, settings->'balance' AS balance FROM public.supplier_accounting_current
        WHERE active AND account_id = ${accountId} AND channel_id = ${channelId} AND settings ? 'balance'
          AND EXISTS (SELECT 1 FROM public.channels WHERE id = ${channelId} AND account_id = ${accountId})
      `;
      return row;
    },

    async webhook(id: string) {
      const [row] = await db<SupplierAccountingConnection[]>`
        SELECT id, account_id, channel_id, revision, active, settings->'webhook' AS webhook
        FROM public.supplier_accounting_current WHERE active AND id = ${id} AND settings ? 'webhook'
      `;
      return row;
    },

    polls() {
      return db<SupplierAccountingConnection[]>`
        SELECT id, account_id, channel_id, revision, active, settings->'poll' AS poll
        FROM public.supplier_accounting_current WHERE active AND settings ? 'poll' ORDER BY id
      `;
    },

    async claimPollPage(source: string, revision: number, intervalMs: number) {
      const [row] = await db<
        { cursor: string | null }[]
      >`INSERT INTO public.supplier_accounting_poll_status
        (source, revision, next_at) VALUES (${source}, ${revision}, now() + ${intervalMs} * interval '1 millisecond')
        ON CONFLICT (source, revision) DO UPDATE SET next_at = EXCLUDED.next_at
        WHERE supplier_accounting_poll_status.next_at <= now() RETURNING cursor`;
      return row;
    },

    async recordPoll(
      source: string,
      revision: number,
      status: "READY" | "OK" | "FAILED",
      error: string | null,
    ) {
      await db`INSERT INTO public.supplier_accounting_poll_status
        (source, revision, status, error_code, attempted_at, succeeded_at)
        VALUES (${source}, ${revision}, ${status}, ${error}, now(), CASE WHEN ${status} = 'OK' THEN now() END)
        ON CONFLICT (source, revision) DO UPDATE SET status = EXCLUDED.status, error_code = EXCLUDED.error_code,
          attempted_at = EXCLUDED.attempted_at, succeeded_at = COALESCE(EXCLUDED.succeeded_at, supplier_accounting_poll_status.succeeded_at)
        WHERE EXCLUDED.status = 'OK' OR EXCLUDED.status IS DISTINCT FROM supplier_accounting_poll_status.status
          OR EXCLUDED.error_code IS DISTINCT FROM supplier_accounting_poll_status.error_code
          OR supplier_accounting_poll_status.attempted_at < now() - interval '1 minute'`;
    },

    async recordBalance(
      source: string,
      revision: number,
      connectionRevision: number,
      result: { amount: string; unit: string; observed_at: string } | { error_code: string },
      attemptedAt: string,
    ) {
      const balance = "amount" in result ? result : undefined;
      await db`INSERT INTO public.supplier_balance_observations
        (source, revision, connection_revision, amount, unit, observed_at, attempted_at, error_code)
        VALUES (${source}, ${revision}, ${connectionRevision}, ${balance?.amount ?? null}, ${balance?.unit ?? null},
          ${balance?.observed_at ?? null}, ${attemptedAt}, ${"error_code" in result ? result.error_code : null})
        ON CONFLICT (source, revision) DO UPDATE SET
          connection_revision = EXCLUDED.connection_revision,
          amount = CASE WHEN EXCLUDED.connection_revision = supplier_balance_observations.connection_revision THEN COALESCE(EXCLUDED.amount, supplier_balance_observations.amount) ELSE EXCLUDED.amount END,
          unit = CASE WHEN EXCLUDED.connection_revision = supplier_balance_observations.connection_revision THEN COALESCE(EXCLUDED.unit, supplier_balance_observations.unit) ELSE EXCLUDED.unit END,
          observed_at = CASE WHEN EXCLUDED.connection_revision = supplier_balance_observations.connection_revision THEN COALESCE(EXCLUDED.observed_at, supplier_balance_observations.observed_at) ELSE EXCLUDED.observed_at END,
          attempted_at = EXCLUDED.attempted_at, error_code = EXCLUDED.error_code
        WHERE EXCLUDED.connection_revision > supplier_balance_observations.connection_revision OR
          (EXCLUDED.connection_revision = supplier_balance_observations.connection_revision
            AND EXCLUDED.attempted_at >= supplier_balance_observations.attempted_at)`;
    },

    claimBalanceObservations(limit: number) {
      return db<
        {
          source: string;
          revision: number;
          account_id: string;
          channel_id: string;
          attempted_at: Date;
        }[]
      >`
        WITH due AS (
          SELECT cfg.id AS source, cfg.revision, cfg.account_id, cfg.channel_id, ch.connection_revision
          FROM public.supplier_accounting_current cfg
          JOIN public.channels ch ON ch.id = cfg.channel_id AND ch.account_id = cfg.account_id AND ch.state = 'ACTIVE'
          JOIN public.upstream_accounts a ON a.id = cfg.account_id AND a.state = 'ACTIVE'
          LEFT JOIN public.supplier_balance_observations sample ON sample.source = cfg.id AND sample.revision = cfg.revision
          WHERE cfg.active AND cfg.settings ? 'balance'
            AND (sample.attempted_at IS NULL OR sample.attempted_at <= now() - interval '15 minutes'
              OR sample.connection_revision < ch.connection_revision)
          ORDER BY sample.attempted_at NULLS FIRST, cfg.id LIMIT ${limit}
        ), claimed AS (
          INSERT INTO public.supplier_balance_observations (source, revision, connection_revision, attempted_at)
          SELECT source, revision, connection_revision, now() FROM due
          ON CONFLICT (source, revision) DO UPDATE SET
            attempted_at = EXCLUDED.attempted_at,
            connection_revision = EXCLUDED.connection_revision,
            amount = CASE WHEN EXCLUDED.connection_revision = supplier_balance_observations.connection_revision THEN supplier_balance_observations.amount END,
            unit = CASE WHEN EXCLUDED.connection_revision = supplier_balance_observations.connection_revision THEN supplier_balance_observations.unit END,
            observed_at = CASE WHEN EXCLUDED.connection_revision = supplier_balance_observations.connection_revision THEN supplier_balance_observations.observed_at END,
            error_code = CASE WHEN EXCLUDED.connection_revision = supplier_balance_observations.connection_revision THEN supplier_balance_observations.error_code END
          WHERE supplier_balance_observations.attempted_at <= now() - interval '15 minutes'
            OR supplier_balance_observations.connection_revision < EXCLUDED.connection_revision
          RETURNING source, revision, attempted_at
        ) SELECT claimed.*, due.account_id, due.channel_id FROM claimed JOIN due USING (source, revision)
      `;
    },

    summaries(accountIds: string[]) {
      return db<
        {
          account_id: string;
          receipts_pending: number;
          receipts_review: number;
          observations: unknown[];
        }[]
      >`
        SELECT account.id AS account_id, items.pending AS receipts_pending, items.review AS receipts_review,
          COALESCE(observations.views, '[]'::jsonb) AS observations
        FROM public.upstream_accounts account
        CROSS JOIN LATERAL (
          SELECT count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
            count(*) FILTER (WHERE status = 'REVIEW')::int AS review
          FROM public.supplier_receipt_inbox inbox WHERE inbox.account_id = account.id AND status IN ('PENDING', 'REVIEW')
        ) items
        CROSS JOIN LATERAL (
          SELECT jsonb_agg(jsonb_build_object('channel_id', ch.id, 'amount', sample.amount, 'unit', sample.unit,
            'observed_at', sample.observed_at, 'attempted_at', sample.attempted_at, 'error_code', sample.error_code,
            'stale', COALESCE(sample.observed_at < now() - interval '1 hour', true)) ORDER BY ch.id) AS views
          FROM public.supplier_accounting_current cfg
          JOIN public.channels ch ON ch.id = cfg.channel_id AND ch.account_id = account.id
          JOIN public.supplier_balance_observations sample
            ON sample.source = cfg.id AND sample.revision = cfg.revision AND sample.connection_revision = ch.connection_revision
          WHERE cfg.account_id = account.id AND cfg.active AND cfg.settings ? 'balance'
        ) observations
        WHERE account.id = ANY(${accountIds}::uuid[])`;
    },

    publish(id: string, body: SupplierAccountingWrite, actor: string) {
      return db.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(88421112, hashtext(${id}))`;
        const [channel] = await tx<{ account_id: string }[]>`SELECT account_id FROM public.channels
          WHERE id = ${body.channel_id} FOR NO KEY UPDATE`;
        if (!channel) return { status: "invalid_scope" as const };
        const [existing] = await tx<SupplierAccountingConnection[]>`
          SELECT id, account_id, channel_id, revision FROM public.supplier_accounting_connection_versions
          WHERE id = ${id} ORDER BY revision DESC LIMIT 1
        `;
        if (
          existing
            ? existing.account_id !== body.account_id || existing.channel_id !== body.channel_id
            : channel.account_id !== body.account_id
        )
          return { status: "invalid_scope" as const };
        const updated = (existing?.revision ?? 0) + 1;
        if (body.expected_revision !== updated - 1) return { status: "revision_changed" as const };

        const [conflict] = await tx`
          SELECT id FROM public.supplier_accounting_current
          WHERE active AND id <> ${id} AND account_id = ${body.account_id} AND channel_id = ${body.channel_id} AND
            ((${!!body.balance} AND settings ? 'balance') OR
             (${body.poll?.currency ?? null}::text IS NOT NULL AND settings->'poll'->>'currency' = ${body.poll?.currency ?? null}))
        `;
        if (body.active && conflict) return { status: "scope_conflict" as const };

        const { account_id, channel_id, active, expected_revision: _, ...settings } = body;
        await tx`
          INSERT INTO public.supplier_accounting_connection_versions
            (id, revision, account_id, channel_id, active, settings, actor)
          VALUES (${id}, ${updated}, ${account_id}, ${channel_id}, ${active}, ${JSON.stringify(settings)}::text::jsonb, ${actor})
        `;
        return { status: "published" as const, revision: updated };
      });
    },
  };
}
