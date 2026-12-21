import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { rm } from "node:fs/promises";
import {
  createDatabase,
  createLedgerQueries,
  dropArchivedBillingChargesMonth,
  exportLedgerArchive,
  migrate,
  pruneLedgerHotTables,
} from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";
import { applyRolesSql, asRole } from "./helpers/ledger-v5-helpers.ts";

const ZERO_DIGEST = "0".repeat(64);

function utcMonthString(offsetMonths = 0): string {
  const now = new Date();
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offsetMonths, 1));
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function insertRawCharge(
  tx: SQL,
  input: {
    id?: string;
    requestId?: string;
    billingAccountId: string;
    walletId: string;
    apiKeyId?: string | null;
    createdAt: string;
    customerAtoms?: string;
    fundedAtoms?: string;
    outcome?: string;
  },
): Promise<{ id: string; requestId: string }> {
  const id = input.id ?? crypto.randomUUID();
  const requestId = input.requestId ?? crypto.randomUUID();
  const customerAtoms = input.customerAtoms ?? "100";
  const fundedAtoms = input.fundedAtoms ?? customerAtoms;
  await tx`
    INSERT INTO public.billing_charges (
      id, request_id, billing_account_id, wallet_id, api_key_id, model, operation, currency,
      usage_digest, customer_atoms, funded_atoms, outcome, created_at
    ) VALUES (
      ${id}::uuid, ${requestId}::uuid, ${input.billingAccountId}::uuid, ${input.walletId}::uuid,
      ${input.apiKeyId ?? null}::uuid, 'gpt-4o', 'chat', 'USD', ${ZERO_DIGEST},
      ${customerAtoms}::numeric, ${fundedAtoms}::numeric, ${input.outcome ?? "SETTLED"},
      ${input.createdAt}::timestamptz
    )
  `;
  return { id, requestId };
}

test("R1 C1 & H3: concurrent same-month dup id with diff created_at, asymmetric curMonth vs prevMonth dup request_id, and REPEATABLE READ writes are rejected", () =>
  withLedgerDb(
    async (db, dbUrl) => {
      await migrate(db, 2026122101);
      const f = await seedFixture(db);
      const wallet = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "USD",
        external_ref: "r1-c1-seed",
        amount_atoms: "1000",
        kind: "CASH",
      });
      await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: "2025-05-10T00:00:00.000Z",
      });
      await migrate(db);

      const curMonth = utcMonthString(0);
      await expect(
        db.begin("ISOLATION LEVEL REPEATABLE READ", async (tx) => {
          await insertRawCharge(tx, {
            billingAccountId: f.billingAccount.id,
            walletId: wallet.wallet_id,
            createdAt: `${curMonth}-12T10:00:00.000Z`,
          });
        }),
      ).rejects.toMatchObject({ errno: "25001" });

      const dbA = createDatabase(dbUrl, 1);
      const dbB = createDatabase(dbUrl, 1);
      try {
        const sameId = crypto.randomUUID();
        const idInserted = Promise.withResolvers<void>();
        const releaseId = Promise.withResolvers<void>();
        const txIdA = dbA.begin(async (tx) => {
          await insertRawCharge(tx, {
            id: sameId,
            billingAccountId: f.billingAccount.id,
            walletId: wallet.wallet_id,
            createdAt: `${curMonth}-15T12:00:00.000Z`,
          });
          idInserted.resolve();
          await releaseId.promise;
        });
        await idInserted.promise;

        let idBSettled = false;
        const txIdB = dbB
          .begin(async (tx) => {
            await insertRawCharge(tx, {
              id: sameId,
              billingAccountId: f.billingAccount.id,
              walletId: wallet.wallet_id,
              createdAt: `${curMonth}-15T12:00:00.001Z`,
            });
          })
          .then(
            () => {
              idBSettled = true;
              return { ok: true as const };
            },
            (err: unknown) => {
              idBSettled = true;
              return { ok: false as const, err };
            },
          );
        await Bun.sleep(60);
        expect(idBSettled).toBe(false);
        releaseId.resolve();
        await txIdA;
        const idBRes = await txIdB;
        expect(idBRes.ok).toBe(false);
        if (!idBRes.ok) expect(idBRes.err).toMatchObject({ errno: "23505" });

        const asymReq = crypto.randomUUID();
        const asymInserted = Promise.withResolvers<void>();
        const releaseAsym = Promise.withResolvers<void>();
        const txAsymA = dbA.begin(async (tx) => {
          await insertRawCharge(tx, {
            requestId: asymReq,
            billingAccountId: f.billingAccount.id,
            walletId: wallet.wallet_id,
            createdAt: `${curMonth}-15T13:00:00.000Z`,
          });
          asymInserted.resolve();
          await releaseAsym.promise;
        });
        await asymInserted.promise;

        let asymBSettled = false;
        const txAsymB = dbB
          .begin(async (tx) => {
            await insertRawCharge(tx, {
              requestId: asymReq,
              billingAccountId: f.billingAccount.id,
              walletId: wallet.wallet_id,
              createdAt: "2025-05-15T13:00:00.000Z",
            });
          })
          .then(
            () => {
              asymBSettled = true;
              return { ok: true as const };
            },
            (err: unknown) => {
              asymBSettled = true;
              return { ok: false as const, err };
            },
          );

        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
          const [waiting] = await db<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_locks
              WHERE locktype = 'advisory' AND classid = 88421008 AND objid = 0 AND NOT granted
            ) AS blocked
          `;
          if (waiting?.blocked) break;
          await Bun.sleep(10);
        }
        expect(asymBSettled).toBe(false);
        releaseAsym.resolve();
        await txAsymA;
        const asymBRes = await txAsymB;
        expect(asymBRes.ok).toBe(false);
        if (!asymBRes.ok) expect(asymBRes.err).toMatchObject({ errno: "23505" });
      } finally {
        await Promise.allSettled([dbA.close(), dbB.close()]);
      }
    },
    async () => {},
  ));

test("R1 C2, H4, M1: drop guards cover unlimited LIFETIME keys, delivery confirmation, MANUAL_REVIEW tasks, pending receipts, cross-month refunds, risk backdating, MODERATION_BLOCKED, and hold pruning", () =>
  withLedgerDb(
    async (db) => {
      await migrate(db, 2026122101);
      const f = await seedFixture(db);
      const wallet = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "USD",
        external_ref: "r1-c2-seed",
        amount_atoms: "1000",
        kind: "CASH",
      });
      const unlimKeyId = crypto.randomUUID();
      await db`
        INSERT INTO public.api_keys (
          id, billing_account_id, name, verifier, prefix, spend_limit_atoms, spend_limit_window, spend_window_start
        ) VALUES (
          ${unlimKeyId}::uuid, ${f.billingAccount.id}::uuid, 'r1-unlim', 'v', 'sk-r1',
          NULL, 'LIFETIME', '2025-01-01T00:00:00Z'::timestamptz
        )
      `;
      const janCharge = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        apiKeyId: unlimKeyId,
        createdAt: "2025-01-12T00:00:00.000Z",
        customerAtoms: "200",
        fundedAtoms: "200",
      });
      const modCharge = await insertRawCharge(db, {
        billingAccountId: f.billingAccount.id,
        walletId: wallet.wallet_id,
        createdAt: "2025-01-13T00:00:00.000Z",
        customerAtoms: "0",
        fundedAtoms: "0",
        outcome: "MODERATION_BLOCKED",
      });
      await db`
        INSERT INTO public.funding_operations (
          id, side, entity_id, kind, external_ref, fingerprint, amount_atoms, currency, reason, payload, receipt
        ) VALUES (
          gen_random_uuid(), 'CUSTOMER', ${janCharge.id}::uuid, 'ADJUST', 'r1-cross-month-adj',
          ${ZERO_DIGEST}, -40, 'USD', 'post-month adjustment', '{}'::jsonb, '{"delta_atoms":"-40"}'::jsonb
        )
      `;
      await db`
        INSERT INTO public.billing_holds (
          request_id, billing_account_id, wallet_id, operation, model, fingerprint,
          held_atoms, key_reserved_atoms, state, expires_at, created_at, closed_at, delivery_confirmation_due_at
        ) VALUES
          (${janCharge.requestId}::uuid, ${f.billingAccount.id}::uuid, ${wallet.wallet_id}::uuid,
           'chat', 'gpt-4o', ${ZERO_DIGEST}, 200, 200, 'SETTLED',
           '2025-01-12T00:00:00Z'::timestamptz, '2025-01-12T00:00:00Z'::timestamptz,
           '2025-01-12T00:00:00Z'::timestamptz, '2025-01-12T00:15:00Z'::timestamptz),
          (${modCharge.requestId}::uuid, ${f.billingAccount.id}::uuid, ${wallet.wallet_id}::uuid,
           'chat', 'gpt-4o', ${ZERO_DIGEST}, 50, 0, 'SETTLED',
           '2025-01-13T00:00:00Z'::timestamptz, '2025-01-13T00:00:00Z'::timestamptz,
           '2025-01-13T00:00:00Z'::timestamptz, NULL)
      `;
      await db`
        INSERT INTO public.inference_request_logs (
          request_id, billing_account_id, started_at, duration_ms, operation, status, attempts
        ) VALUES (
          ${modCharge.requestId}::uuid, ${f.billingAccount.id}::uuid,
          '2025-01-13T00:00:00Z'::timestamptz, 10, 'chat', 500, '[]'::jsonb
        )
      `;
      await db`
        INSERT INTO public.async_tasks (
          id, request_id, charge_id, billing_account_id, channel_id, model, operation,
          upstream_task_id, status, refund_eligibility
        ) VALUES (
          'task-manual-review-1', ${janCharge.requestId}::uuid, ${janCharge.id}::uuid,
          ${f.billingAccount.id}::uuid, ${f.channelA.id}::uuid, 'gpt-4o', 'videos',
          'up-manual-1', 'FAILED', 'MANUAL_REVIEW'
        )
      `;
      await db`
        INSERT INTO public.billing_reconciliation_receipts (
          attempt_id, request_id, account_id, channel_id, currency,
          provider_request_id, evidence_ref, actor, verdict, supplier_cost_atoms, state
        ) VALUES (
          gen_random_uuid(), ${janCharge.requestId}::uuid, ${f.accountA.id}::uuid,
          ${f.channelA.id}::uuid, 'USD', 'prov-r1-1', 'ev-r1-1', 'tester', 'FINAL', 10, 'PENDING'
        )
      `;

      await migrate(db);
      await applyRolesSql(db);

      await db`
        INSERT INTO public.billing_charge_settlement_bases (charge_id, customer, supplier, created_at)
        VALUES (${janCharge.id}::uuid, 'estimated', 'observed', now())
      `;

      const archiveDir = new URL(`../../.local/archive-r1-${crypto.randomUUID()}`, import.meta.url)
        .pathname;
      try {
        const manifestPath = await exportLedgerArchive(db, "2025-01", archiveDir);

        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`UPDATE public.api_keys SET spend_window_start = '2025-02-01T00:00:00Z'::timestamptz WHERE id = ${unlimKeyId}::uuid`;
        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`UPDATE public.billing_holds SET delivery_confirmation_due_at = NULL WHERE request_id = ${janCharge.requestId}::uuid`;
        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`UPDATE public.billing_reconciliation_receipts SET state = 'APPLIED' WHERE request_id = ${janCharge.requestId}::uuid`;
        await expect(
          asRole(db, "stg_control", (tx) => dropArchivedBillingChargesMonth(tx, manifestPath)),
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`UPDATE public.async_tasks SET refund_eligibility = 'DENIED_UPSTREAM_BILLED' WHERE id = 'task-manual-review-1'`;

        await expect(
          db`
            SELECT public.drop_archived_billing_charges_month(
              '2025-01-01'::date,
              p_expected_rows => NULL,
              p_expected_customer_atoms => 999999
            )
          `,
        ).rejects.toMatchObject({ errno: "P0409" });

        const dropped = await dropArchivedBillingChargesMonth(db, manifestPath);
        expect(dropped.dropped).toBe(true);
        expect(dropped.deleted_settlement_bases).toBe(1);

        const [remainingBasis] = await db<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.billing_charge_settlement_bases
          WHERE charge_id = ${janCharge.id}::uuid
        `;
        expect(remainingBasis?.n).toBe(0);

        const queries = createLedgerQueries(db);
        const ops = await queries.listFundingOperations({
          billing_account_id: f.billingAccount.id,
          kind: "ADJUST",
        });
        expect(ops.items).toHaveLength(1);
        expect(ops.items[0]?.charge_id).toBe(janCharge.id);
        expect(ops.items[0]?.wallet_id).toBe(wallet.wallet_id);
        expect(ops.items[0]?.billing_account_id).toBe(f.billingAccount.id);

        const summary = await queries.getFinanceSummary({
          billing_account_id: f.billingAccount.id,
        });
        expect(
          summary.by_currency.find((c) => c.currency === "USD")?.customer_adjustment_net_atoms,
        ).toBe("-40");

        await expect(
          db`
            INSERT INTO public.inference_risk_limits (
              scope, scope_id, currency, mode, cost_since, max_exposure_atoms, max_request_atoms
            ) VALUES (
              'BILLING_ACCOUNT', ${f.billingAccount.id}, 'USD', 'SHADOW',
              '-infinity'::timestamptz, 100000, 10000
            )
          `,
        ).rejects.toMatchObject({ errno: "P0409" });

        await db`
          INSERT INTO public.inference_risk_limits (
            scope, scope_id, currency, mode, cost_since, max_exposure_atoms, max_request_atoms
          ) VALUES (
            'BILLING_ACCOUNT', ${f.billingAccount.id}, 'USD', 'SHADOW',
            '2025-02-01T00:00:00Z'::timestamptz, 100000, 10000
          )
        `;

        await f.ledger.processReconciliation(10);
        const [modHold] = await db<{ delivery_review: unknown }[]>`
          SELECT delivery_review FROM public.billing_holds WHERE request_id = ${modCharge.requestId}::uuid
        `;
        expect(modHold?.delivery_review).toBeNull();

        await db`DELETE FROM public.billing_reconciliation_receipts WHERE request_id = ${janCharge.requestId}::uuid`;
        const pruned = await pruneLedgerHotTables(db, {
          settledHoldCutoff: new Date(),
          outboxCutoff: null,
          requestLogCutoff: null,
          batchLimit: 100,
        });
        expect(pruned.pruned_holds).toBeGreaterThanOrEqual(1);
        const [janHoldLeft] = await db<{ n: number }[]>`
          SELECT count(*)::int AS n FROM public.billing_holds WHERE request_id = ${janCharge.requestId}::uuid
        `;
        expect(janHoldLeft?.n).toBe(0);
      } finally {
        await rm(archiveDir, { recursive: true, force: true });
      }
    },
    async () => {},
  ));
