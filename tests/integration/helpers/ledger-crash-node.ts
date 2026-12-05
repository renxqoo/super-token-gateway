import type { TransactionSQL } from "bun";
import { createDatabase, createLedgerEngine, type CommitTerminalInput } from "@gateway/ledger";

export type CrashNodeInput = {
  dbUrl: string;
  billingAccountId: string;
  accountId: string;
  attempts: string[];
  terminal: CommitTerminalInput;
  boundary: "before-commit" | "after-commit";
};

async function run({
  dbUrl,
  billingAccountId,
  accountId,
  attempts,
  terminal,
  boundary,
}: CrashNodeInput) {
  const db = createDatabase(dbUrl, 8);
  const { cost_version_id, billing_price_id } = terminal;
  if (!cost_version_id || !billing_price_id) throw new Error("Missing price versions");
  const fast = !terminal.moderation_blocked;
  let armed = false;
  async function checkpoint<T>(result: T, assertFast = false): Promise<T> {
    if (assertFast && !(result as { res: { fast: boolean } }[])[0]?.res.fast)
      throw new Error("Settlement did not use the leased SQL path");
    process.send?.({ phase: "parked" });
    await Bun.sleep(60_000);
    return result;
  }
  const controlledDb = new Proxy(db, {
    apply(target, receiver, args) {
      if (!armed || !fast || !String(args[0]?.[0]).includes("public.commit_leased_batch"))
        return Reflect.apply(target, receiver, args);
      armed = false;
      return boundary === "before-commit"
        ? target.begin(async (tx) => checkpoint(await Reflect.apply(tx, tx, args), true))
        : Promise.resolve(Reflect.apply(target, target, args)).then((result) =>
            checkpoint(result, true),
          );
    },
    get(target, property, receiver) {
      if (property !== "begin") return Reflect.get(target, property, receiver);
      return (apply: (tx: TransactionSQL) => Promise<unknown>) => {
        if (!armed || fast) return target.begin(apply);
        armed = false;
        return boundary === "before-commit"
          ? target.begin(async (tx) => checkpoint(await apply(tx)))
          : target.begin(apply).then((result) => checkpoint(result));
      };
    },
  });
  const ledger = createLedgerEngine(controlledDb, {
    batchWindowMs: 2,
    maxBatchSize: 64,
    leaseIdleReleaseMs: 60_000,
    leaseTtlMs: 60_000,
  });
  async function reserve(requestId: string, attemptId: string) {
    const result = await ledger.acquireHold({
      request_id: requestId,
      attempt_id: attemptId,
      billing_account_id: billingAccountId,
      currency: "PTS",
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: requestId,
      customer_atoms: "200",
      supplier_account_id: accountId,
      supplier_channel_id: terminal.channel_id,
      supplier_currency: "USD",
      supplier_cost_version_id: cost_version_id,
      customer_price_version_id: billing_price_id,
      supplier_atoms: "100",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    if (!result.ok) throw new Error(`Acquire failed: ${result.code}`);
  }
  const warmup = Array.from({ length: 16 }, () => crypto.randomUUID());
  await Promise.all(warmup.map((requestId) => reserve(requestId, crypto.randomUUID())));
  await Promise.all(
    warmup.map(async (requestId) => {
      if (!(await ledger.releaseHold(requestId))) throw new Error("Warmup release failed");
    }),
  );
  const requestId = terminal.request_id;
  await reserve(requestId, attempts[0]!);
  for (let index = 1; index < attempts.length; index++) {
    const result = await ledger.switchSupplierAttempt({
      request_id: requestId,
      failed_attempt_id: attempts[index - 1]!,
      failed_outcome: "FAILED",
      next_attempt_id: attempts[index]!,
      next_account_id: accountId,
      next_channel_id: terminal.channel_id,
      next_currency: "USD",
      next_supplier_atoms: "100",
      next_supplier_cost_version_id: cost_version_id,
      next_customer_price_version_id: billing_price_id,
      next_customer_price_adjustment: {
        override_id: null,
        discount_numerator: null,
        discount_denominator: null,
      },
    });
    if (!result.ok) throw new Error(`Switch failed: ${result.code}`);
  }
  await ledger.rememberProviderRequestId(requestId, terminal.selected_attempt_id, requestId);
  const [saved] = await db<{ wallet_lease_id: string | null; supplier_lease_id: string | null }[]>`
    SELECT wallet_lease_id, supplier_lease_id FROM public.billing_holds WHERE request_id=${requestId}
  `;
  if (!saved?.wallet_lease_id || !saved.supplier_lease_id)
    throw new Error("The checkout must be backed by both leases");
  process.send?.({
    phase: "leased",
    walletId: saved.wallet_lease_id,
    supplierId: saved.supplier_lease_id,
  });
  armed = true;
  const commit = await ledger.commitTerminal(terminal);
  throw new Error(`Settlement returned before the checkpoint: ${JSON.stringify(commit)}`);
}

if (import.meta.main) {
  process.once("message", (input: CrashNodeInput) => {
    void run(input).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : String(error);
      process.send?.({ phase: "failed", detail });
      process.exitCode = 1;
    });
  });
}
