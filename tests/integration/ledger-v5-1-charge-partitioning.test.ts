import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { appendFile, rm } from "node:fs/promises";
import {
  SCHEMA_VERSION,
  assertSchemaVersion,
  createDatabase,
  dropArchivedBillingChargesMonth,
  exportLedgerArchive,
  migrate,
  prepareLedgerMonth,
  verifyLedgerArchive,
} from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
import { applyRolesSql, asRole } from "./helpers/ledger-v5-helpers.ts";

const ZERO_DIGEST = "0".repeat(64);

function utcMonthString(offsetMonths = 0): string {
  const now = new Date();
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offsetMonths, 1));
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthPartSuffix(month: string): string {
  return month.replace("-", "");
}

async function insertRawCharge(
  tx: SQL,
  input: {
    id?: string;
    requestId?: string;
    billingAccountId: string;
    walletId: string;
    createdAt: string;
    debtAtoms?: string;
    customerAtoms?: string;
    fundedAtoms?: string;
    outcome?: string;
    supplierJournalId?: string | null;
    supplierCostAtoms?: string;
    supplierCurrency?: string | null;
  },
): Promise<{ id: string; requestId: string }> {
  const id = input.id ?? crypto.randomUUID();
  const requestId = input.requestId ?? crypto.randomUUID();
  const customerAtoms = input.customerAtoms ?? "100";
  const fundedAtoms = input.fundedAtoms ?? (input.debtAtoms ? "0" : customerAtoms);
  const debtAtoms = input.debtAtoms ?? "0";
  const outcome = input.outcome ?? (debtAtoms !== "0" ? "DEBT" : "SETTLED");
  await tx`
    INSERT INTO public.billing_charges (
      id, request_id, billing_account_id, wallet_id, model, operation, currency, usage_digest,
      customer_atoms, funded_atoms, debt_atoms, supplier_cost_atoms, supplier_currency,
      supplier_journal_id, outcome, created_at
    ) VALUES (
      ${id}::uuid, ${requestId}::uuid, ${input.billingAccountId}::uuid, ${input.walletId}::uuid,
      'gpt-4o', 'chat', 'USD', ${ZERO_DIGEST},
      ${customerAtoms}::numeric, ${fundedAtoms}::numeric, ${debtAtoms}::numeric,
      ${input.supplierCostAtoms ?? "0"}::numeric, ${input.supplierCurrency ?? null},
      ${input.supplierJournalId ?? null}::uuid, ${outcome}, ${input.createdAt}::timestamptz
    )
  `;
  return { id, requestId };
}

test("0088 live upgrade from 2026122101 partitions historical charges, decouples child FKs, preserves views and role grants, and keeps 5 indexes per partition", () =>
  withLedgerDb(
    async (db) => {
      await migrate(db, 2026122101);
      await db.unsafe(`
        DO $$
        DECLARE
          role_name text;
        BEGIN
          FOREACH role_name IN ARRAY ARRAY['stg_data', 'stg_control', 'stg_worker', 'stg_audit'] LOOP
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
              EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', role_name);
            END IF;
          END LOOP;
        END;
        $$;
        GRANT USAGE ON SCHEMA public TO stg_data, stg_control, stg_worker, stg_audit;
      `);
      const f = await seedFixture(db);
      const curMonth = utcMonthString(0);
      const nextMonth = utcMonthString(1);
      const wallet = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "USD",
        external_ref: "part-upgrade-seed",
        amount_atoms: "1000",
        kind: "CASH",
      });
      const janCharge = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: "2025-01-15T12:00:00.000Z",
      });
      const febCharge = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: "2025-02-10T08:30:00.000Z",
      });
      const curCharge = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: `${curMonth}-05T00:00:00.000Z`,
      });
      await db`
        INSERT INTO public.billing_charge_settlement_bases (charge_id, customer, supplier)
        VALUES (${janCharge.id}::uuid, 'estimated', 'observed')
      `;
      await db`
        INSERT INTO public.async_tasks (
          id, request_id, charge_id, billing_account_id, channel_id, model, operation,
          upstream_task_id, status
        ) VALUES (
          'task-upgrade-1', ${janCharge.requestId}::uuid, ${janCharge.id}::uuid,
          ${f.billingAccount.id}::uuid, ${f.channelA.id}::uuid, 'gpt-4o', 'videos',
          'up-upgrade-1', 'SUCCEEDED'
        )
      `;

      await migrate(db);
      expect(await assertSchemaVersion(db)).toBe(SCHEMA_VERSION);
      expect(SCHEMA_VERSION).toBe(2026122102);

      const [meta] = await db<{ relkind: string; legacy: string | null }[]>`
        SELECT c.relkind, to_regclass('public.billing_charges_legacy')::text AS legacy
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = 'billing_charges'
      `;
      expect(meta?.relkind).toBe("p");
      expect(meta?.legacy).toBeNull();

      const fks = await db<{ conname: string }[]>`
        SELECT conname FROM pg_constraint
        WHERE conname IN ('async_tasks_charge_id_fkey', 'billing_charge_settlement_bases_charge_id_fkey')
      `;
      expect(fks).toHaveLength(0);

      const parts = await db<{ relname: string; idx_count: number; has_req_uniq: boolean }[]>`
        SELECT c.relname,
          (SELECT count(*)::int FROM pg_index i WHERE i.indrelid = c.oid) AS idx_count,
          EXISTS (
            SELECT 1 FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid
            WHERE i.indrelid = c.oid AND i.indisunique AND ic.relname = c.relname || '_request_id_key'
          ) AS has_req_uniq
        FROM pg_inherits h JOIN pg_class c ON c.oid = h.inhrelid
        WHERE h.inhparent = 'public.billing_charges'::regclass
        ORDER BY c.relname
      `;
      const partNames = parts.map((p) => p.relname);
      expect(partNames).toEqual(
        [
          "billing_charges_202501",
          "billing_charges_202502",
          `billing_charges_${monthPartSuffix(curMonth)}`,
          `billing_charges_${monthPartSuffix(nextMonth)}`,
          "billing_charges_default",
        ].sort(),
      );
      for (const p of parts) {
        expect(p.idx_count, p.relname).toBe(5);
        expect(p.has_req_uniq, p.relname).toBe(true);
      }

      const routed = await db<{ id: string; part: string }[]>`
        SELECT id::text, tableoid::regclass::text AS part
        FROM public.billing_charges
        WHERE id = ANY(${[janCharge.id, febCharge.id, curCharge.id]}::uuid[])
        ORDER BY created_at
      `;
      expect(routed.map((r) => [r.id, r.part])).toEqual([
        [janCharge.id, "billing_charges_202501"],
        [febCharge.id, "billing_charges_202502"],
        [curCharge.id, `billing_charges_${monthPartSuffix(curMonth)}`],
      ]);

      const [basis] = await db<{ created_at: string }[]>`
        SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
        FROM public.billing_charge_settlement_bases WHERE charge_id = ${janCharge.id}::uuid
      `;
      expect(basis?.created_at).toBe("2025-01-15T12:00:00Z");

      const auditCheck = await asRole(
        db,
        "stg_audit",
        async (tx) =>
          await tx<{ cnt: number }[]>`
            SELECT (SELECT count(*)::int FROM public.billing_charges)
              + (SELECT count(*)::int FROM public.inference_risk_exposure)
              + (SELECT count(*)::int FROM public.inference_risk_audit) AS cnt
          `,
      );
      expect(auditCheck[0]!.cnt).toBeGreaterThanOrEqual(3);

      await asRole(db, "stg_data", async (tx) => {
        await insertRawCharge(tx, {
          billingAccountId: f.billingAccount.id,
          walletId: wallet.wallet_id,
          createdAt: `${curMonth}-06T00:00:00.000Z`,
        });
      });

      await asRole(db, "stg_worker", async (tx) => {
        await tx`UPDATE public.billing_charges SET outcome = 'SETTLED' WHERE id = ${curCharge.id}::uuid`;
      });
      await expect(
        asRole(
          db,
          "stg_worker",
          (tx) =>
            tx`UPDATE public.billing_charges SET customer_atoms = 1 WHERE id = ${curCharge.id}::uuid`,
        ),
      ).rejects.toMatchObject({ errno: "42501" });

      for (const deniedRole of ["stg_data", "stg_worker", "stg_audit"] as const) {
        await expect(
          asRole(
            db,
            deniedRole,
            (tx) => tx`SELECT public.drop_archived_billing_charges_month('2025-01-01'::date)`,
          ),
        ).rejects.toMatchObject({ errno: "42501" });
      }
      expect((await f.ledger.auditConservation()).ok).toBe(true);
    },
    async () => {},
  ));

test("prepareLedgerMonth prepares both billing_charges and ledger_entries, moves default-partition rows, and rejects out-of-window months", () =>
  withLedgerDb(async (db) => {
    await applyRolesSql(db);
    const f = await seedFixture(db);
    const curMonth = utcMonthString(0);
    const nextMonth = utcMonthString(1);
    const nextSuffix = monthPartSuffix(nextMonth);
    const wallet = await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "USD",
      external_ref: "prep-month-seed",
      amount_atoms: "500",
      kind: "CASH",
    });

    await expect(prepareLedgerMonth(db, "2020-01")).rejects.toMatchObject({ errno: "P0422" });
    await expect(prepareLedgerMonth(db, "2099-01")).rejects.toMatchObject({ errno: "P0422" });

    await asRole(db, "stg_worker", (tx) => prepareLedgerMonth(tx, curMonth));
    await asRole(db, "stg_worker", (tx) => prepareLedgerMonth(tx, curMonth));
    const [curEntries] = await db<{ attached: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM pg_inherits
        WHERE inhrelid = to_regclass(${`public.ledger_entries_${monthPartSuffix(curMonth)}`})
          AND inhparent = 'public.ledger_entries'::regclass
      ) AS attached
    `;
    expect(curEntries?.attached).toBe(true);

    await db.unsafe(
      `ALTER TABLE public.billing_charges DETACH PARTITION public.billing_charges_${nextSuffix};
       DROP TABLE public.billing_charges_${nextSuffix};`,
    );
    const nextTs = `${nextMonth}-02T00:00:00.000Z`;
    const movedCharge = await insertRawCharge(db, {
      billingAccountId: f.billingAccount.id,
      walletId: wallet.wallet_id,
      createdAt: nextTs,
    });
    const movedJournal = crypto.randomUUID();
    await db`
      INSERT INTO public.ledger_entries (
        journal_id, ordinal, created_at, side, entity_id, reference, kind, currency, account, atoms
      ) VALUES
        (${movedJournal}::uuid, 0, ${nextTs}::timestamptz, 'CUSTOMER', ${wallet.wallet_id}::uuid, 'prep-move', 'ADJUST', 'USD', 'system:adjustment', 10),
        (${movedJournal}::uuid, 1, ${nextTs}::timestamptz, 'CUSTOMER', ${wallet.wallet_id}::uuid, 'prep-move', 'ADJUST', 'USD', 'system:revenue', -10)
    `;

    const [beforeCharge] = await db<{ part: string }[]>`
      SELECT tableoid::regclass::text AS part FROM public.billing_charges WHERE id = ${movedCharge.id}::uuid
    `;
    expect(beforeCharge?.part).toBe("billing_charges_default");

    await asRole(db, "stg_worker", (tx) => prepareLedgerMonth(tx, nextMonth));

    const [afterCharge] = await db<{ part: string }[]>`
      SELECT tableoid::regclass::text AS part FROM public.billing_charges WHERE id = ${movedCharge.id}::uuid
    `;
    const [afterEntry] = await db<{ part: string }[]>`
      SELECT tableoid::regclass::text AS part FROM public.ledger_entries
      WHERE journal_id = ${movedJournal}::uuid AND ordinal = 0
    `;
    expect(afterCharge?.part).toBe(`billing_charges_${nextSuffix}`);
    expect(afterEntry?.part).toBe(`ledger_entries_${nextSuffix}`);
  }));

test("global billing_charges uniqueness enforces intra-month, cross-month, concurrent race, duplicate id, and safe cross-partition updates", () =>
  withLedgerDb(
    async (db, dbUrl) => {
      await migrate(db, 2026122101);
      const f = await seedFixture(db);
      const wallet = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "USD",
        external_ref: "uniq-seed",
        amount_atoms: "1000",
        kind: "CASH",
      });
      const marSeed = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: "2025-03-10T00:00:00.000Z",
      });
      const aprSeed = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: "2025-04-10T00:00:00.000Z",
      });
      await migrate(db);

      await expect(
        insertRawCharge(db, {
          requestId: marSeed.requestId,
          billingAccountId: f.billingAccount.id,
          walletId: wallet.wallet_id,
          createdAt: "2025-03-20T00:00:00.000Z",
        }),
      ).rejects.toMatchObject({ errno: "23505" });

      await expect(
        insertRawCharge(db, {
          requestId: marSeed.requestId,
          billingAccountId: f.billingAccount.id,
          walletId: wallet.wallet_id,
          createdAt: "2025-04-20T00:00:00.000Z",
        }),
      ).rejects.toMatchObject({ errno: "23505" });

      await expect(
        insertRawCharge(db, {
          requestId: marSeed.requestId,
          billingAccountId: f.billingAccount.id,
          walletId: wallet.wallet_id,
          createdAt: "2020-05-15T00:00:00.000Z",
        }),
      ).rejects.toMatchObject({ errno: "23505" });

      const batchDupReq = crypto.randomUUID();
      await expect(
        db`
          INSERT INTO public.billing_charges (
            id, request_id, billing_account_id, wallet_id, model, operation, currency, usage_digest,
            customer_atoms, funded_atoms, outcome, created_at
          ) VALUES
            (gen_random_uuid(), ${batchDupReq}::uuid, ${f.billingAccount.id}::uuid, ${wallet.wallet_id}::uuid, 'gpt-4o', 'chat', 'USD', ${ZERO_DIGEST}, 10, 10, 'SETTLED', '2025-03-11T00:00:00Z'::timestamptz),
            (gen_random_uuid(), ${batchDupReq}::uuid, ${f.billingAccount.id}::uuid, ${wallet.wallet_id}::uuid, 'gpt-4o', 'chat', 'USD', ${ZERO_DIGEST}, 10, 10, 'SETTLED', '2025-04-11T00:00:00Z'::timestamptz)
        `,
      ).rejects.toMatchObject({ errno: "23505" });

      await expect(
        insertRawCharge(db, {
          id: marSeed.id,
          billingAccountId: f.billingAccount.id,
          walletId: wallet.wallet_id,
          createdAt: "2025-03-11T00:00:00.000Z",
        }),
      ).rejects.toMatchObject({ errno: "23505" });

      await expect(
        insertRawCharge(db, {
          id: marSeed.id,
          billingAccountId: f.billingAccount.id,
          walletId: wallet.wallet_id,
          createdAt: "2025-04-11T00:00:00.000Z",
        }),
      ).rejects.toMatchObject({ errno: "23505" });

      const raceReq = crypto.randomUUID();
      const dbA = createDatabase(dbUrl, 1);
      const dbB = createDatabase(dbUrl, 1);
      const aInserted = Promise.withResolvers<void>();
      const releaseA = Promise.withResolvers<void>();
      try {
        const txA = dbA.begin(async (tx) => {
          await insertRawCharge(tx, {
            requestId: raceReq,
            billingAccountId: f.billingAccount.id,
            walletId: wallet.wallet_id,
            createdAt: "2025-03-31T23:59:59.500Z",
          });
          aInserted.resolve();
          await releaseA.promise;
        });
        await aInserted.promise;

        let bSettled = false;
        const txB = dbB
          .begin(async (tx) => {
            await insertRawCharge(tx, {
              requestId: raceReq,
              billingAccountId: f.billingAccount.id,
              walletId: wallet.wallet_id,
              createdAt: "2025-04-01T00:00:00.500Z",
            });
          })
          .then(
            () => {
              bSettled = true;
              return { ok: true as const };
            },
            (err: unknown) => {
              bSettled = true;
              return { ok: false as const, err };
            },
          );

        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const [waiting] = await db<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_locks
              WHERE locktype = 'advisory' AND classid = 88421008 AND NOT granted
            ) AS blocked
          `;
          if (waiting?.blocked) break;
          await Bun.sleep(10);
        }
        expect(bSettled).toBe(false);
        releaseA.resolve();
        await txA;
        const bOutcome = await txB;
        expect(bOutcome.ok).toBe(false);
        if (!bOutcome.ok) {
          expect(bOutcome.err).toMatchObject({ errno: "23505" });
        }
        const [raceCount] = await db<{ cnt: number }[]>`
          SELECT count(*)::int AS cnt FROM public.billing_charges WHERE request_id = ${raceReq}::uuid
        `;
        expect(raceCount?.cnt).toBe(1);
      } finally {
        releaseA.resolve();
        await Promise.allSettled([dbA.close(), dbB.close()]);
      }

      await db`UPDATE public.billing_charges SET refunded_atoms = 5 WHERE id = ${marSeed.id}::uuid`;
      await db`UPDATE public.billing_charges SET created_at = '2025-04-15T00:00:00Z'::timestamptz WHERE id = ${marSeed.id}::uuid`;
      const [moved] = await db<{ part: string }[]>`
        SELECT tableoid::regclass::text AS part FROM public.billing_charges WHERE id = ${marSeed.id}::uuid
      `;
      expect(moved?.part).toBe("billing_charges_202504");

      await expect(
        db`UPDATE public.billing_charges SET request_id = ${aprSeed.requestId}::uuid WHERE id = ${marSeed.id}::uuid`,
      ).rejects.toMatchObject({ errno: "23505" });
    },
    async () => {},
  ));

test("O(1) archive drop verifies manifest integrity and close time, enforces debt/risk/review/task guards, drops cold partition, and preserves conservation", () =>
  withLedgerDb(
    async (db) => {
      await migrate(db, 2026122101);
      const f = await seedFixture(db);
      const wallet = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "USD",
        external_ref: "drop-lifecycle-seed",
        amount_atoms: "1000",
        kind: "CASH",
      });
      const curMonth = utcMonthString(0);
      const nextMonth = utcMonthString(1);
      const supJournalId = crypto.randomUUID();
      const janMain = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: "2025-01-15T10:00:00.000Z",
        debtAtoms: "25",
        customerAtoms: "100",
        fundedAtoms: "75",
        supplierJournalId: supJournalId,
        supplierCostAtoms: "10",
        supplierCurrency: "USD",
      });
      const janTaskCharge = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: "2025-01-01T00:00:00.500Z",
      });
      const curCharge = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: `${curMonth}-05T00:00:00.000Z`,
      });
      await db`
        INSERT INTO public.billing_charge_settlement_bases (charge_id, customer, supplier)
        VALUES
          (${janMain.id}::uuid, 'estimated', 'observed'),
          (${curCharge.id}::uuid, 'estimated', 'observed')
      `;
      await db`
        INSERT INTO public.billing_holds (
          request_id, billing_account_id, wallet_id, operation, model, fingerprint,
          held_atoms, state, expires_at, created_at, closed_at, delivery_review
        ) VALUES (
          ${janTaskCharge.requestId}::uuid, ${f.billingAccount.id}::uuid, ${wallet.wallet_id}::uuid,
          'chat', 'gpt-4o', ${ZERO_DIGEST}, 100, 'SETTLED',
          '2024-12-31T23:59:59.900Z'::timestamptz, '2024-12-31T23:59:59.900Z'::timestamptz,
          '2025-01-01T00:00:00.500Z'::timestamptz,
          '{"reason":"UNCONFIRMED"}'::jsonb
        )
      `;
      await db`
        INSERT INTO public.async_tasks (
          id, request_id, charge_id, billing_account_id, channel_id, model, operation,
          upstream_task_id, status, created_at
        ) VALUES (
          'task-drop-guard-1', ${janTaskCharge.requestId}::uuid, ${janTaskCharge.id}::uuid,
          ${f.billingAccount.id}::uuid, ${f.channelA.id}::uuid, 'gpt-4o', 'videos',
          'up-drop-1', 'PROCESSING', '2025-01-01T00:00:01.000Z'::timestamptz
        )
      `;
      await db`
        INSERT INTO public.inference_risk_limits (
          scope, scope_id, currency, mode, cost_since, max_exposure_atoms, max_request_atoms
        ) VALUES (
          'PLATFORM', '*', 'USD', 'SHADOW', '2025-01-01T00:00:00Z'::timestamptz, 100000, 10000
        )
      `;

      await migrate(db);
      await applyRolesSql(db);

      const archiveDir = new URL(
        `../../.local/archive-drop-${crypto.randomUUID()}`,
        import.meta.url,
      ).pathname;
      try {
        const manifestPath = await exportLedgerArchive(db, "2025-01", archiveDir);
        const originalManifest = await verifyLedgerArchive(manifestPath);

        await expect(
          db`SELECT public.drop_archived_billing_charges_month(${`${curMonth}-01`}::date)`,
        ).rejects.toMatchObject({ errno: "P0422" });
        await expect(
          db`SELECT public.drop_archived_billing_charges_month(${`${nextMonth}-01`}::date)`,
        ).rejects.toMatchObject({ errno: "P0422" });
        await expect(
          db`SELECT public.drop_archived_billing_charges_month('2025-01-15'::date)`,
        ).rejects.toMatchObject({ errno: "P0422" });

        await Bun.write(
          manifestPath,
          JSON.stringify({ ...originalManifest, exported_at: "2025-01-20T00:00:00.000Z" }),
        );
        await expect(dropArchivedBillingChargesMonth(db, manifestPath)).rejects.toThrow(
          "before the UTC month closed",
        );

        await Bun.write(manifestPath, JSON.stringify(originalManifest));
        const chargesFile = originalManifest.files.find((entry) => entry.kind === "charges")!.file;
        const originalBytes = await Bun.file(`${archiveDir}/${chargesFile}`).bytes();
        await appendFile(`${archiveDir}/${chargesFile}`, "corrupt");
        await expect(dropArchivedBillingChargesMonth(db, manifestPath)).rejects.toThrow("checksum");
        await Bun.write(`${archiveDir}/${chargesFile}`, originalBytes);

        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`UPDATE public.billing_charges SET debt_atoms = 0, funded_atoms = 100, outcome = 'SETTLED' WHERE id = ${janMain.id}::uuid`;
        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`UPDATE public.inference_risk_limits SET cost_since = '2025-02-01T00:00:00Z'::timestamptz WHERE scope = 'PLATFORM'`;
        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`
          UPDATE public.billing_holds
          SET delivery_review = jsonb_set(delivery_review, '{decision}', '"CONFIRM_CHARGE"'::jsonb)
          WHERE request_id = ${janTaskCharge.requestId}::uuid
        `;
        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`UPDATE public.async_tasks SET status = 'SUCCEEDED', refund_eligibility = 'NOT_APPLICABLE', completed_at = now() WHERE id = 'task-drop-guard-1'`;

        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        const freshManifestPath = await exportLedgerArchive(db, "2025-01", archiveDir);
        const freshManifest = await verifyLedgerArchive(freshManifestPath);
        await Bun.write(
          freshManifestPath,
          JSON.stringify({ ...freshManifest, database: "wrong_database_name" }),
        );
        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, freshManifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });
        await Bun.write(freshManifestPath, JSON.stringify(freshManifest));

        const dropped = await asRole(db, "stg_control", (tx) =>
          dropArchivedBillingChargesMonth(tx, freshManifestPath),
        );
        expect(dropped).toEqual({
          dropped: true,
          partition: "billing_charges_202501",
          month: "2025-01",
          charge_rows: 2,
          deleted_settlement_bases: 1,
        });

        const [afterDrop] = await db<
          {
            part_oid: string | null;
            jan_basis: number;
            cur_basis: number;
            task_kept: number;
            cur_kept: number;
            archived_logged: number;
          }[]
        >`
          SELECT
            to_regclass('public.billing_charges_202501')::text AS part_oid,
            (SELECT count(*)::int FROM public.billing_charge_settlement_bases WHERE charge_id = ${janMain.id}::uuid) AS jan_basis,
            (SELECT count(*)::int FROM public.billing_charge_settlement_bases WHERE charge_id = ${curCharge.id}::uuid) AS cur_basis,
            (SELECT count(*)::int FROM public.async_tasks WHERE id = 'task-drop-guard-1') AS task_kept,
            (SELECT count(*)::int FROM public.billing_charges WHERE id = ${curCharge.id}::uuid) AS cur_kept,
            (SELECT count(*)::int FROM public.billing_charges_archived_months WHERE month = '2025-01-01'::date AND charge_rows = 2) AS archived_logged
        `;
        expect(afterDrop).toEqual({
          part_oid: null,
          jan_basis: 0,
          cur_basis: 1,
          task_kept: 1,
          cur_kept: 1,
          archived_logged: 1,
        });

        const secondDrop = await asRole(db, "stg_control", (tx) =>
          dropArchivedBillingChargesMonth(tx, freshManifestPath),
        );
        expect(secondDrop).toEqual({
          dropped: false,
          partition: "billing_charges_202501",
          month: "2025-01",
          reason: "partition_not_attached",
        });

        await insertRawCharge(db, {
          billingAccountId: f.billingAccount.id,
          walletId: wallet.wallet_id,
          createdAt: "2020-05-10T00:00:00.000Z",
        });
        const [defaultRes] = await asRole(
          db,
          "stg_control",
          (tx) =>
            tx<{ result: Record<string, unknown> }[]>`
              SELECT public.drop_archived_billing_charges_month('2020-05-01'::date) AS result
            `,
        );
        expect(defaultRes?.result).toEqual({
          dropped: false,
          partition: "billing_charges_202005",
          month: "2020-05",
          reason: "rows_in_default_partition",
        });

        expect((await f.ledger.auditConservation()).ok).toBe(true);
      } finally {
        await rm(archiveDir, { recursive: true, force: true });
      }
    },
    async () => {},
  ));
