import { expect, test } from "bun:test";
import { assertSchemaVersion, migrate, SCHEMA_VERSION } from "@gateway/ledger";
import manifest from "../../packages/ledger/src/migrations/manifest.json";
import {
  seedFixture,
  withLedgerDb,
  getAsyncTaskFixture,
  insertAsyncTaskFixture,
  prepareLegacyLedgerFixture,
} from "./ledger-fixture.ts";

test("refund migration recovers committed receipts and sends unconfirmed video refunds to review", () =>
  withLedgerDb(
    async (db) => {
      const restoreLegacySchema = await prepareLegacyLedgerFixture(db);
      const { ledger, billingAccount, accountA, channelA, billingPrice, costPrice } =
        await seedFixture(db);
      try {
        await ledger.creditWallet({
          billing_account_id: billingAccount.id,
          currency: "PTS",
          external_ref: "refund-migration-funding",
          amount_atoms: "1000",
          kind: "CASH",
        });
        const recordOldClaim = async (name: string) => {
          const requestId = crypto.randomUUID();
          const attemptId = crypto.randomUUID();
          const hold = await ledger.acquireHold({
            request_id: requestId,
            attempt_id: attemptId,
            billing_account_id: billingAccount.id,
            currency: "PTS",
            operation: "videos",
            model: "fixture-video",
            idempotency_key: null,
            fingerprint: name,
            customer_atoms: "30",
            supplier_account_id: accountA.id,
            supplier_channel_id: channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "30",
            expires_at: new Date(Date.now() + 30_000).toISOString(),
          });
          expect(hold.ok).toBe(true);
          const charge = await ledger.commitTerminal({
            request_id: requestId,
            selected_attempt_id: attemptId,
            channel_id: channelA.id,
            billing_price_id: billingPrice.id,
            cost_version_id: costPrice.id,
            usage: { input_tokens: "15", output_tokens: "15" },
            billing_pricing: { currency: "PTS", rates: billingPrice.rates },
            billing_basis: "PROVIDER_USAGE",
            supplier_pricing: { currency: "USD", rates: costPrice.rates },
            supplier_currency: "USD",
          });
          if (!charge.ok) throw new Error(charge.message);
          const task = await insertAsyncTaskFixture(db, {
            id: name,
            request_id: requestId,
            charge_id: charge.charge_id,
            billing_account_id: billingAccount.id,
            api_key_id: null,
            channel_id: channelA.id,
            model: "fixture-video",
            operation: "videos",
            upstream_task_id: name,
            status: "FAILED",
          });
          await db`UPDATE public.async_tasks SET refund_eligibility = 'AUTO_REFUNDED', completed_at = now()
          WHERE id = ${task.id}`;
          return { taskId: task.id, chargeId: charge.charge_id };
        };
        const committed = await recordOldClaim("vid_refund_committed");
        const missing = await recordOldClaim("vid_refund_missing");
        const manual = await recordOldClaim("vid_refund_manual");
        const wrongReason = await recordOldClaim("vid_refund_wrong_reason");
        const wrongReference = await recordOldClaim("vid_refund_wrong_reference");
        const wrongCharge = await recordOldClaim("vid_refund_wrong_charge");
        const foreign = await recordOldClaim("vid_refund_foreign");
        const corroborated = await recordOldClaim("vid_refund_corroborated");
        const verifiedReason = "Verified upstream system failure (5001)";
        const receipt = await ledger.refundCharge({
          charge_id: committed.chargeId,
          external_ref: `auto-refund:async-task:${committed.taskId}`,
          amount_atoms: "10",
          reason: verifiedReason,
        });
        await ledger.refundCharge({
          charge_id: manual.chargeId,
          external_ref: `auto-refund:async-task:${manual.taskId}`,
          amount_atoms: "5",
          reason: verifiedReason,
        });
        await ledger.refundCharge({
          charge_id: manual.chargeId,
          external_ref: "follow-up-manual-refund",
          amount_atoms: "5",
          reason: "Manual refund",
        });
        for (const item of [
          {
            charge_id: wrongReason.chargeId,
            external_ref: `auto-refund:async-task:${wrongReason.taskId}`,
            reason: "Manual refund",
          },
          {
            charge_id: wrongReference.chargeId,
            external_ref: `auto-refund:async-task:${wrongReference.taskId}-different`,
            reason: verifiedReason,
          },
          {
            charge_id: foreign.chargeId,
            external_ref: `auto-refund:async-task:${wrongCharge.taskId}`,
            reason: verifiedReason,
          },
          {
            charge_id: wrongCharge.chargeId,
            external_ref: `auto-refund:async-task:${corroborated.taskId}`,
            reason: verifiedReason,
          },
        ])
          await ledger.refundCharge({ ...item, amount_atoms: "10" });
        const corroboratedReceipt = await ledger.refundCharge({
          charge_id: corroborated.chargeId,
          external_ref: `auto-refund:async-task:${corroborated.taskId}`,
          amount_atoms: "10",
          reason: verifiedReason,
        });

        await restoreLegacySchema();
        await migrate(db);
        await migrate(db);
        expect(await assertSchemaVersion(db)).toBe(SCHEMA_VERSION);
        expect(await getAsyncTaskFixture(db, committed.taskId)).toMatchObject({
          refund_eligibility: "AUTO_REFUNDED",
          refund_id: receipt.operation_id,
        });
        expect(await getAsyncTaskFixture(db, corroborated.taskId)).toMatchObject({
          refund_eligibility: "AUTO_REFUNDED",
          refund_id: corroboratedReceipt.operation_id,
        });
        for (const { taskId } of [
          missing,
          manual,
          wrongReason,
          wrongReference,
          wrongCharge,
          foreign,
        ]) {
          expect(await getAsyncTaskFixture(db, taskId), taskId).toMatchObject({
            refund_eligibility: "MANUAL_REVIEW",
            refund_id: null,
          });
        }
        expect(await ledger.getWallet(billingAccount.id, "PTS")).toMatchObject({
          available_atoms: "990",
        });
        expect((await ledger.auditConservation()).ok).toBe(true);
        await expect(db`UPDATE public.async_tasks SET refund_eligibility = 'AUTO_REFUNDED'
        WHERE id = ${missing.taskId}`).rejects.toThrow(/async_tasks_auto_refund_receipt_check/);
      } finally {
        await ledger.drain();
      }
    },
    async (db) => {
      const root = new URL("../../packages/ledger/src/database.ts", import.meta.url);
      await db.begin(async (tx) => {
        for (const migration of manifest.migrations.filter(
          ({ version }) => version <= 2026112901,
        )) {
          for (const { path } of migration.files) {
            await tx.unsafe(await Bun.file(new URL(path, root)).text());
          }
          const checksum = new Bun.CryptoHasher("sha256")
            .update(JSON.stringify(migration))
            .digest("hex");
          await tx`INSERT INTO public.schema_migrations(version, checksum, manifest)
          VALUES (${migration.version}, ${checksum}, ${migration}::jsonb)`;
        }
      });
    },
  ));
