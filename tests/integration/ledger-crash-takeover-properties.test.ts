import { expect, test } from "bun:test";
import { constants } from "node:os";
import { createLedgerEngine, createLedgerQueries, type CommitTerminalInput } from "@gateway/ledger";
import type { CrashNodeInput } from "./helpers/ledger-crash-node.ts";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

type ChildMessage =
  | { phase: "leased"; walletId: string; supplierId: string }
  | { phase: "parked" }
  | { phase: "failed"; detail: string };

const schedules = [
  ["leased", "before-commit", "takeover-first", 0],
  ["leased", "before-commit", "replay-first", 1],
  ["leased", "after-commit", "concurrent", 2],
  ["leased", "after-commit", "takeover-first", 3],
  ["direct", "before-commit", "concurrent", 2],
  ["direct", "before-commit", "takeover-first", 3],
  ["leased", "before-commit", "receipt-recovery", 2],
  ["direct", "after-commit", "replay-first", 1],
  ["direct", "after-commit", "takeover-first", 0],
] as const;

test.each(schedules)(
  "a %s settlement killed %s posts one charge across %s recovery after %i switches",
  (path, boundary, schedule, switches) =>
    withLedgerDb(async (db, dbUrl) => {
      const f = await seedFixture(db);
      const worker = createLedgerEngine(db, { enableLeases: false });
      const gateway = createLedgerEngine(db, { enableLeases: false });
      await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "crash-takeover-funds",
        amount_atoms: "100000",
        kind: "CASH",
      });
      const requestId = crypto.randomUUID();
      const attempts = Array.from({ length: switches + 1 }, () => crypto.randomUUID());
      const terminal: CommitTerminalInput = {
        request_id: requestId,
        selected_attempt_id: attempts.at(-1)!,
        channel_id: f.channelA.id,
        billing_price_id: f.flatBillingPrice.id,
        cost_version_id: f.costPrice.id,
        usage: { input_tokens: String(11 + switches), output_tokens: "9" },
        billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
        billing_basis: "PROVIDER_USAGE",
        supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
        supplier_currency: "USD",
        ...(path === "direct" ? { moderation_blocked: true } : {}),
      };
      let leases: Extract<ChildMessage, { phase: "leased" }> | undefined;
      const parked = Promise.withResolvers<void>();
      const child = Bun.spawn({
        cmd: [
          process.execPath,
          "--no-env-file",
          new URL("./helpers/ledger-crash-node.ts", import.meta.url).pathname,
        ],
        stdin: "ignore",
        stdout: "ignore",
        stderr: "inherit",
        ipc(message: ChildMessage) {
          if (message.phase === "leased") leases = message;
          else if (message.phase === "parked") parked.resolve();
          else parked.reject(new Error(message.detail));
        },
      });
      const queries = createLedgerQueries(db);
      const beforeCommit = boundary === "before-commit";
      try {
        child.send({
          dbUrl,
          billingAccountId: f.billingAccount.id,
          accountId: f.accountA.id,
          attempts,
          terminal,
          boundary,
        } satisfies CrashNodeInput);
        await Promise.race([
          parked.promise,
          child.exited.then((status) => {
            throw new Error(`Crash node exited before the checkpoint (${status})`);
          }),
          new Promise<never>((_, reject) =>
            AbortSignal.timeout(5000).addEventListener(
              "abort",
              () => reject(new Error("Settlement checkpoint was not reached")),
              { once: true },
            ),
          ),
        ]);
        if (!leases) throw new Error("Missing durable lease IDs");
        const { walletId, supplierId } = leases;
        const original = await queries.getRequestBilling(requestId);
        expect(original.hold?.state).toBe(beforeCommit ? "HELD" : "SETTLED");
        if (beforeCommit) expect(original.charge).toBeNull();
        else expect(original.charge?.id).toBeString();
        child.kill("SIGKILL");
        expect(await child.exited).toBe(128 + constants.signals.SIGKILL);

        await db.begin(async (tx) => {
          await tx`UPDATE public.wallet_leases SET expires_at=now()-interval '1 second' WHERE id=${walletId}`;
          await tx`UPDATE public.supplier_leases SET expires_at=now()-interval '1 second' WHERE id=${supplierId}`;
        });
        if (beforeCommit && switches > 0) {
          expect(
            await gateway.commitTerminal({ ...terminal, selected_attempt_id: attempts[0]! }),
          ).toMatchObject({ ok: false, code: "invalid_state" });
        }

        const replay = () =>
          Promise.all([
            gateway.commitTerminal(terminal),
            worker.commitTerminal(terminal),
            gateway.commitTerminal(terminal),
          ]);
        const customerAtoms = 20 + switches;
        const supplierAtoms = Math.ceil(customerAtoms / 2);
        let results;
        if (schedule === "receipt-recovery") {
          expect(await worker.sweepExpiredLeases()).toBe(2);
          await db`UPDATE public.billing_holds SET expires_at=now()-interval '1 second' WHERE request_id=${requestId}`;
          expect(await worker.sweepTimedOutHolds(1)).toBe(1);
          const scope = { account_id: f.accountA.id, channel_id: f.channelA.id, currency: "USD" };
          const claim = await worker.claimReconciliationPoll(scope, 60_000);
          expect(claim).toEqual({
            request_id: requestId,
            attempt_id: terminal.selected_attempt_id,
            provider_request_id: requestId,
          });
          expect(await gateway.claimReconciliationPoll(scope, 60_000)).toBeNull();
          const receipt = {
            ...scope,
            ...claim!,
            evidence_ref: "verified-" + requestId,
            actor: "finance",
            verdict: "FINAL" as const,
            supplier_cost_atoms: String(supplierAtoms),
            customer_usage: terminal.usage,
          };
          const submissions = await Promise.all([
            gateway.submitReconciliationReceipt(receipt),
            worker.submitReconciliationReceipt(receipt),
          ]);
          expect(submissions.map(({ status }) => status).sort()).toEqual(["accepted", "replayed"]);
          const processed = await Promise.all([
            gateway.processReconciliation(1),
            worker.processReconciliation(1),
          ]);
          expect(processed.map(({ receipts }) => receipts).sort()).toEqual([0, 1]);
          const [applied] =
            await db`SELECT state, result FROM public.billing_reconciliation_receipts
            WHERE attempt_id=${terminal.selected_attempt_id}`;
          expect(applied).toEqual({ state: "APPLIED", result: "settled" });
          expect((await queries.getRequestBilling(requestId)).charge?.outcome).toBe(
            "UNKNOWN_RESOLVED",
          );
          results = await replay();
        } else if (schedule === "takeover-first") {
          expect(await worker.sweepExpiredLeases()).toBe(2);
          results = await replay();
        } else if (schedule === "replay-first") {
          results = await replay();
          expect(await worker.sweepExpiredLeases()).toBe(2);
        } else {
          [results] = await Promise.all([replay(), worker.sweepExpiredLeases()]);
          await worker.sweepExpiredLeases();
        }

        expect(results.filter((result) => result.ok && !result.replayed)).toHaveLength(
          beforeCommit && schedule !== "receipt-recovery" ? 1 : 0,
        );
        const { charge, hold, entries } = await queries.getRequestBilling(requestId);
        expect(charge).toMatchObject({
          selectedAttemptId: terminal.selected_attempt_id,
          customerAtoms: String(customerAtoms),
          supplierCostAtoms: String(supplierAtoms),
          fundedAtoms: String(customerAtoms),
          debtAtoms: "0",
        });
        expect(hold?.state).toBe("SETTLED");
        if (original.charge) expect(charge?.id).toBe(original.charge.id);
        for (const result of results)
          expect(result).toMatchObject({ ok: true, charge_id: charge?.id });
        expect(
          new Set(
            entries.filter((entry) => entry.kind === "SETTLE").map((entry) => entry.journalId),
          ).size,
        ).toBe(1);
        expect(
          new Set(
            entries
              .filter((entry) => entry.kind === "SUPPLIER_COST")
              .map((entry) => entry.journalId),
          ).size,
        ).toBe(1);
        const [persisted] = await db`SELECT
          (SELECT count(*)::int FROM public.billing_charges WHERE request_id=${requestId}) AS charges,
          (SELECT count(*)::int FROM public.outbox_events WHERE request_id=${requestId} AND kind='billing.settled') AS events,
          (SELECT state FROM public.wallet_leases WHERE id=${walletId}) AS wallet_lease,
          (SELECT state FROM public.supplier_leases WHERE id=${supplierId}) AS supplier_lease`;
        expect(persisted).toEqual({
          charges: 1,
          events: 1,
          wallet_lease: "CLOSED",
          supplier_lease: "CLOSED",
        });
        expect(await gateway.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
          available_atoms: String(100000 - customerAtoms),
          reserved_atoms: "0",
          spent_atoms: String(customerAtoms),
        });
        expect(await gateway.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
          balance_atoms: String(1000000 - supplierAtoms),
          reserved_atoms: "0",
          spent_atoms: String(supplierAtoms),
        });
        expect(await gateway.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await child.exited;
        await Promise.all([worker.drain(), gateway.drain()]);
      }
    }),
);
