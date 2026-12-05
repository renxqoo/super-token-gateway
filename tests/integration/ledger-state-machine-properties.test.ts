import { expect, test } from "bun:test";
import { createLedgerEngine, type CommitTerminalInput } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const SEED = 20261130;
const SUPPLIER_FUNDS = 1_000_000n + 1_000_000_000n;

type Engine = ReturnType<typeof createLedgerEngine>;
type Tokens = { input: number; output: number };
type Hold = {
  requestId: string;
  attemptId: string;
  customer: bigint;
  supplier: bigint;
  state: "HELD" | "UNKNOWN" | "SETTLED" | "RELEASED";
  charge?: { id: string; customer: bigint; supplier: bigint };
  resolution?: "SETTLE" | "RELEASE";
};
type Funds = {
  credited: bigint;
  available: bigint;
  spent: bigint;
  debt: bigint;
  overdrawn: boolean;
};

function makeRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  return {
    next,
    int: (low: number, high: number) => low + Math.floor(next() * (high - low + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!,
  };
}

const least = (a: bigint, b: bigint) => (a < b ? a : b);
const isOpen = (hold: Hold) => hold.state === "HELD" || hold.state === "UNKNOWN";
const total = (values: bigint[]) => values.reduce((sum, value) => sum + value, 0n);
const customerCost = ({ input, output }: Tokens) => BigInt(Math.ceil((input + output) / 3));
const supplierCost = ({ input, output }: Tokens) => BigInt(Math.ceil((input + output) / 7919));

test.each([
  { path: "transactional", leased: false, seeds: 20, opening: [300, 1500], overage: 2400 },
  { path: "leased", leased: true, seeds: 20, opening: [200_000, 400_000], overage: 1_300_000 },
] as const)(
  "property: random $path hold lifecycles and races match an independent funds model (seed 20261130)",
  ({ leased, seeds, opening, overage }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const engine: Engine = createLedgerEngine(db, {
        enableLeases: leased,
        batchWindowMs: 1,
        leaseIdleReleaseMs: 60_000,
      });
      const supplierPrice = await f.catalog.createPriceVersion({
        side: "SUPPLIER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: {
          input_tokens: { numerator: "1", denominator: "7919" },
          output_tokens: { numerator: "1", denominator: "7919" },
        },
      });
      await engine.rechargeSupplier({
        account_id: f.accountA.id,
        currency: "USD",
        external_ref: "state-machine-supplier",
        amount_atoms: "1000000000",
      });

      const allHolds: Hold[] = [];
      const seen = new Map<string, number>();
      const count = (name: string) => seen.set(name, (seen.get(name) ?? 0) + 1);

      for (let round = 0; round < seeds; round++) {
        const rng = makeRng(SEED + round * 7919);
        const account = await f.catalog.upsertBillingAccount({
          name: `state-machine-${round}`,
          currency: "PTS",
          rpm: 10000,
          tpm: 10000000,
          concurrency: 1000,
        });
        const funds: Funds = {
          credited: 0n,
          available: 0n,
          spent: 0n,
          debt: 0n,
          overdrawn: false,
        };
        const holds: Hold[] = [];
        const credits: { ref: string; amount: bigint }[] = [];
        const trace: string[] = [];
        let reserved = 0;
        const fail = (message: string): never => {
          throw new Error(`round ${round}: ${message}\n${trace.slice(-12).join("\n")}`);
        };
        const must = (condition: boolean, message: string) => {
          if (!condition) fail(message);
        };

        const credit = async (amount: bigint, replay?: { ref: string; amount: bigint }) => {
          const entry = replay ?? { ref: `credit-${round}-${credits.length}`, amount };
          const result = await engine.creditWallet({
            billing_account_id: account.id,
            currency: "PTS",
            external_ref: entry.ref,
            amount_atoms: entry.amount.toString(),
            kind: "CASH",
          });
          must(result.replayed === Boolean(replay), `credit replayed=${result.replayed}`);
          if (replay) return;
          credits.push(entry);
          funds.credited += amount;
          funds.available += amount;
          const collected = least(funds.available, funds.debt);
          funds.available -= collected;
          funds.spent += collected;
          funds.debt -= collected;
        };

        const commitInput = (
          hold: Hold,
          tokens: Tokens,
          attemptId = hold.attemptId,
        ): CommitTerminalInput => ({
          request_id: hold.requestId,
          selected_attempt_id: attemptId,
          channel_id: f.channelA.id,
          billing_price_id: f.billingPrice.id,
          cost_version_id: supplierPrice.id,
          usage: { input_tokens: String(tokens.input), output_tokens: String(tokens.output) },
          billing_pricing: { currency: "PTS", rates: f.billingPrice.rates },
          billing_basis: "PROVIDER_USAGE",
          supplier_pricing: { currency: "USD", rates: supplierPrice.rates },
          supplier_currency: "USD",
        });

        const applySettlement = (
          hold: Hold,
          chargeId: string | undefined,
          customer: bigint,
          supplier: bigint,
        ) => {
          const spendable = hold.customer + funds.available;
          const covered = least(customer, spendable);
          if (customer > hold.customer) funds.overdrawn = true;
          funds.available = spendable - covered;
          funds.spent += covered;
          funds.debt += customer - covered;
          hold.state = "SETTLED";
          hold.charge = { id: chargeId ?? "", customer, supplier };
        };
        const applyRelease = (hold: Hold) => {
          funds.available += hold.customer;
          hold.state = "RELEASED";
        };

        const acquireBurst = async (size: number) => {
          const before = await engine.getWallet(account.id, "PTS");
          const burst = Array.from({ length: size }, () => ({
            requestId: crypto.randomUUID(),
            attemptId: crypto.randomUUID(),
            customer: BigInt(rng.int(1, 200)),
            supplier: BigInt(rng.int(1700, 2200)),
            state: "HELD" as const,
          }));
          const results = await Promise.all(
            burst.map((hold) =>
              engine.acquireHold({
                request_id: hold.requestId,
                attempt_id: hold.attemptId,
                billing_account_id: account.id,
                currency: "PTS",
                operation: "chat",
                model: "gpt-4o",
                idempotency_key: null,
                fingerprint: "",
                customer_atoms: hold.customer.toString(),
                supplier_account_id: f.accountA.id,
                supplier_cost_version_id: supplierPrice.id,
                supplier_channel_id: f.channelA.id,
                supplier_currency: "USD",
                supplier_atoms: hold.supplier.toString(),
                expires_at: new Date(Date.now() + 600_000).toISOString(),
              }),
            ),
          );
          const frozen = Boolean(before?.freeze_reason);
          const rejected: { hold: Hold; code: string }[] = [];
          results.forEach((result, index) => {
            const hold: Hold = burst[index]!;
            if (!result.ok) {
              rejected.push({ hold, code: result.code });
              return;
            }
            must(!frozen, `frozen wallet admitted ${hold.customer}`);
            funds.available -= hold.customer;
            holds.push(hold);
            allHolds.push(hold);
            count("admitted");
          });
          const committed = total(holds.filter(isOpen).map((hold) => hold.customer));
          const billed = total(holds.map((hold) => hold.charge?.customer ?? 0n));
          if (results.some((result) => result.ok)) {
            must(committed + billed <= funds.credited, "admission exceeded the credited funds");
          }
          for (const { hold, code } of rejected) {
            must(
              code === (frozen ? "wallet_frozen" : "insufficient_balance"),
              `rejected with ${code}, frozen=${frozen}`,
            );
            if (!frozen && !leased) {
              must(hold.customer > funds.available, `rejected affordable ${hold.customer}`);
            }
            count(code);
          }
        };

        const settle = async (hold: Hold, tokens: Tokens) => {
          const prior = hold.state;
          const result = await engine.commitTerminal(commitInput(hold, tokens));
          if (prior === "RELEASED") {
            must(!result.ok && result.code === "invalid_state", "settled a released hold");
            count("settle-after-release");
          } else if (!result.ok) {
            fail(`settling ${prior} returned ${result.code}`);
          } else if (prior === "SETTLED") {
            must(result.replayed, "second settlement was not a replay");
            must(
              result.customer_atoms === String(hold.charge!.customer) &&
                result.supplier_cost_atoms === String(hold.charge!.supplier),
              `replay changed the charge to ${JSON.stringify(result)}`,
            );
            if (hold.charge!.id) must(result.charge_id === hold.charge!.id, "replay changed ID");
            count("settle-replay");
          } else {
            must(!result.replayed, "first settlement reported a replay");
            must(
              result.customer_atoms === String(customerCost(tokens)) &&
                result.supplier_cost_atoms === String(supplierCost(tokens)),
              `settlement priced ${JSON.stringify(tokens)} as ${JSON.stringify(result)}`,
            );
            applySettlement(hold, result.charge_id, customerCost(tokens), supplierCost(tokens));
            count(`settle-${prior}`);
          }
        };

        const release = async (hold: Hold) => {
          const prior = hold.state;
          const released = await engine.releaseHold(hold.requestId);
          must(released === (prior !== "SETTLED"), `release of ${prior} returned ${released}`);
          if (isOpen(hold)) applyRelease(hold);
          count(`release-${prior}`);
        };

        const markUnknown = async (hold: Hold) => {
          const marked = await engine.markUnknown(hold.requestId);
          must(marked === (hold.state === "HELD"), `markUnknown of ${hold.state} gave ${marked}`);
          if (hold.state === "HELD") hold.state = "UNKNOWN";
          count("unknown");
        };

        const resolve = async (hold: Hold, action: "SETTLE" | "RELEASE", tokens: Tokens) => {
          const cost = least(supplierCost(tokens), hold.supplier);
          const outcome = await engine
            .resolveRequest({
              request_id: hold.requestId,
              action,
              reason: "state machine",
              actor: "property",
              ...(action === "SETTLE"
                ? {
                    billing_price_id: f.billingPrice.id,
                    supplier_cost_version_id: supplierPrice.id,
                    supplier_cost_atoms: cost.toString(),
                    usage: {
                      input_tokens: String(tokens.input),
                      output_tokens: String(tokens.output),
                    },
                  }
                : {}),
            })
            .catch((error: Error) => error);
          if (hold.resolution) {
            must(!(outcome instanceof Error) && outcome.replayed, "resolution was not replayed");
            count("resolve-replay");
          } else if (hold.state === "HELD") {
            must(
              outcome instanceof Error && outcome.message.includes("Active billing hold"),
              `resolving an active hold returned ${String(outcome)}`,
            );
            count("resolve-active");
          } else if (!isOpen(hold)) {
            must(
              outcome instanceof Error && outcome.message.includes("already finalized"),
              `resolving ${hold.state} returned ${String(outcome)}`,
            );
            count("resolve-finalized");
          } else {
            if (outcome instanceof Error) return fail(`resolve failed: ${outcome.message}`);
            must(!outcome.replayed, "first resolution reported a replay");
            if (action === "SETTLE") {
              applySettlement(hold, undefined, customerCost(tokens), cost);
            } else applyRelease(hold);
            hold.resolution = action;
            count(`resolve-${action}`);
          }
        };

        const race = async (hold: Hold, kind: string, first: Tokens, second: Tokens) => {
          if (kind === "settle-settle") {
            const [a, b] = await Promise.all([
              engine.commitTerminal(commitInput(hold, first)),
              engine.commitTerminal(commitInput(hold, second)),
            ]);
            if (!a.ok || !b.ok) return fail(`concurrent settlement ${JSON.stringify([a, b])}`);
            must(a.replayed !== b.replayed, "concurrent settlements were not one plus a replay");
            must(a.charge_id === b.charge_id, "concurrent settlements created two charges");
            const tokens = a.replayed ? second : first;
            for (const result of [a, b]) {
              must(
                result.customer_atoms === String(customerCost(tokens)) &&
                  result.supplier_cost_atoms === String(supplierCost(tokens)),
                `concurrent settlements disagree: ${JSON.stringify([a, b])}`,
              );
            }
            applySettlement(hold, a.charge_id, customerCost(tokens), supplierCost(tokens));
          } else if (kind === "settle-release") {
            const [settled, released] = await Promise.all([
              engine.commitTerminal(commitInput(hold, first)),
              engine.releaseHold(hold.requestId),
            ]);
            must(settled.ok !== released, `settle=${JSON.stringify(settled)} release=${released}`);
            if (settled.ok) {
              applySettlement(hold, settled.charge_id, customerCost(first), supplierCost(first));
            } else applyRelease(hold);
          } else if (kind === "release-release") {
            const released = await Promise.all([
              engine.releaseHold(hold.requestId),
              engine.releaseHold(hold.requestId),
            ]);
            must(
              released.every((value) => value),
              `releases returned ${released.join()}`,
            );
            applyRelease(hold);
          } else if (kind === "unknown-settle") {
            const [, settled] = await Promise.all([
              engine.markUnknown(hold.requestId),
              engine.commitTerminal(commitInput(hold, first)),
            ]);
            if (!settled.ok) return fail(`settle racing unknown returned ${settled.code}`);
            applySettlement(hold, settled.charge_id, customerCost(first), supplierCost(first));
          } else {
            const [, released] = await Promise.all([
              engine.markUnknown(hold.requestId),
              engine.releaseHold(hold.requestId),
            ]);
            must(released, "release racing unknown was refused");
            applyRelease(hold);
          }
          count(`race-${kind}`);
        };

        const check = async () => {
          const wallet = (await engine.getWallet(account.id, "PTS"))!;
          const supplier = await engine.getSupplierBalance(f.accountA.id, "USD");
          const open = holds.filter(isOpen);
          const billed = total(holds.map((hold) => hold.charge?.customer ?? 0n));
          const supplierSpent = total(allHolds.map((hold) => hold.charge?.supplier ?? 0n));
          const actual = {
            available: BigInt(wallet.available_atoms),
            reserved: BigInt(wallet.reserved_atoms),
            spent: BigInt(wallet.spent_atoms),
            debt: BigInt(wallet.debt_atoms),
          };
          const label = `wallet ${JSON.stringify(wallet)}`;
          must(
            actual.available + actual.reserved + actual.spent === funds.credited,
            `funds do not add up to ${funds.credited}: ${label}`,
          );
          must(actual.spent + actual.debt === billed, `charges total ${billed}: ${label}`);
          must(actual.available >= 0n && actual.reserved >= 0n, `negative funds: ${label}`);
          must(
            supplier.balance_atoms === String(SUPPLIER_FUNDS - supplierSpent) &&
              supplier.spent_atoms === String(supplierSpent),
            `supplier spent ${supplierSpent}: ${JSON.stringify(supplier)}`,
          );
          if (!funds.overdrawn) must(actual.debt === 0n, `debt without overage: ${label}`);
          const openCustomer = total(open.map((hold) => hold.customer));
          const openSupplier = total(allHolds.filter(isOpen).map((hold) => hold.supplier));
          must(actual.reserved >= openCustomer, `open holds need ${openCustomer}: ${label}`);
          must(
            BigInt(supplier.reserved_atoms) >= openSupplier,
            `open supplier holds need ${openSupplier}: ${JSON.stringify(supplier)}`,
          );
          reserved = Number(actual.reserved);
          if (leased) return;
          must(
            actual.available === funds.available &&
              actual.reserved === openCustomer &&
              actual.spent === funds.spent &&
              actual.debt === funds.debt,
            `model ${JSON.stringify(funds, (_, v) => (typeof v === "bigint" ? `${v}` : v))}: ${label}`,
          );
          must(
            supplier.reserved_atoms === String(openSupplier),
            `supplier reserved ${supplier.reserved_atoms}`,
          );
        };

        const randomTokens = (): Tokens => {
          if (leased && rng.next() < 0.15 && reserved > 600) {
            return { input: 3 * (reserved - rng.int(0, 600)), output: 0 };
          }
          const limit = rng.next() < 0.06 ? overage : 500;
          return { input: rng.int(1, Math.floor(limit / 2)), output: rng.int(0, limit / 2) };
        };

        await credit(BigInt(rng.int(opening[0], opening[1])));
        await acquireBurst(6);
        for (let step = 0; step < 60; step++) {
          const roll = rng.next();
          const hold = holds.length ? rng.pick(holds) : undefined;
          const open = holds.filter(isOpen);
          const target = open.length ? rng.pick(open) : undefined;
          const tokens = randomTokens();
          trace.push(`${step}: roll ${roll.toFixed(3)} tokens ${JSON.stringify(tokens)}`);
          if (roll < 0.27 || !hold) await acquireBurst(rng.int(1, 6));
          else if (roll < 0.33) await credit(BigInt(rng.int(1, opening[0])));
          else if (roll < 0.36) await credit(0n, rng.pick(credits));
          else if (roll < 0.52) await settle(target && rng.next() < 0.7 ? target : hold, tokens);
          else if (roll < 0.62) await release(target && rng.next() < 0.6 ? target : hold);
          else if (roll < 0.7) await markUnknown(target ?? hold);
          else if (roll < 0.78) {
            const candidate = open.find((item) => item.state === "UNKNOWN") ?? hold;
            const action = rng.pick(["SETTLE", "RELEASE"] as const);
            await resolve(candidate, action, tokens);
            if (candidate.resolution) await resolve(candidate, action, tokens);
          } else if (target && roll < 0.82) {
            const wrong = await engine.commitTerminal(
              commitInput(target, tokens, crypto.randomUUID()),
            );
            must(!wrong.ok && wrong.code === "invalid_state", "settled an unrelated attempt");
            count("wrong-attempt");
          } else if (target) {
            const kinds = [
              "settle-settle",
              "settle-release",
              "release-release",
              "unknown-settle",
              "unknown-release",
            ];
            await race(target, rng.pick(kinds), tokens, randomTokens());
          }
          await check();
        }

        const audit = await engine.auditConservation();
        const open = allHolds.filter(isOpen);
        expect(audit, trace.slice(-12).join("\n")).toEqual({
          ok: true,
          unbalanced_journals: 0,
          broken_lots: 0,
          wallet_mismatches: 0,
          reservation_mismatches: 0,
          customer_ledger_mismatches: 0,
          supplier_ledger_mismatches: 0,
          open_holds: open.filter((hold) => hold.state === "HELD").length,
          unknown_holds: open.filter((hold) => hold.state === "UNKNOWN").length,
        });
        for (const hold of holds.filter(isOpen)) {
          if (rng.next() < 0.5) await settle(hold, { input: 1, output: rng.int(0, 2) });
          else await release(hold);
        }
        await check();
      }

      const [leasedHolds] = await db<{ n: number }[]>`
        SELECT count(*)::int AS n FROM public.billing_holds WHERE wallet_lease_id IS NOT NULL`;
      await engine.drain();
      const [leftovers] = await db<{ n: number; reserved: string }[]>`
        SELECT (SELECT count(*)::int FROM public.wallet_leases WHERE state = 'ACTIVE') AS n,
          (SELECT coalesce(sum(reserved_atoms), 0)::text FROM public.wallets) AS reserved`;
      expect(leftovers).toEqual({ n: 0, reserved: "0" });
      expect(await engine.getSupplierBalance(f.accountA.id, "USD")).toMatchObject({
        reserved_atoms: "0",
      });
      expect(await engine.auditConservation()).toMatchObject({
        ok: true,
        open_holds: 0,
        unknown_holds: 0,
      });

      const reached = Object.fromEntries([...seen].sort());
      for (const name of [
        "admitted",
        "settle-HELD",
        "settle-UNKNOWN",
        "settle-replay",
        "settle-after-release",
        "release-HELD",
        "release-UNKNOWN",
        "release-SETTLED",
        "release-RELEASED",
        "resolve-SETTLE",
        "resolve-RELEASE",
        "resolve-replay",
        "resolve-active",
        "resolve-finalized",
        "wrong-attempt",
        "wallet_frozen",
        "race-settle-settle",
        "race-settle-release",
        "race-release-release",
        "race-unknown-settle",
        "race-unknown-release",
        ...(leased ? [] : ["insufficient_balance"]),
      ]) {
        expect(reached[name] ?? 0, `${name} never ran: ${JSON.stringify(reached)}`).toBeGreaterThan(
          0,
        );
      }
      if (leased) expect(leasedHolds!.n).toBeGreaterThan(20);
      else expect(leasedHolds!.n).toBe(0);
    }),
);

test.each(
  (["hold", "failover"] as const).flatMap((action) =>
    [2n ** 63n - 1n, 2n ** 63n + 1n, 10n ** 38n - 3n].map(
      (initialRevision) => [action, initialRevision.toString()] as const,
    ),
  ),
)("symptom: supplier %s rejects a valid revision advancing from %s", (action, initialRevision) =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "large-cell-revision",
      amount_atoms: "500",
      kind: "CASH",
    });
    const targetAccount = action === "hold" ? f.accountA.id : f.accountB.id;
    await db`UPDATE public.supplier_cells SET revision = ${initialRevision}::numeric WHERE account_id = ${targetAccount}::uuid`;

    const requestId = crypto.randomUUID();
    const attemptId = crypto.randomUUID();
    expect(
      await f.ledger.acquireHold({
        request_id: requestId,
        attempt_id: attemptId,
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        operation: "chat",
        model: "gpt-4o",
        idempotency_key: null,
        fingerprint: "large-cell-revision",
        customer_atoms: "100",
        supplier_account_id: f.accountA.id,
        supplier_channel_id: f.channelA.id,
        supplier_currency: "USD",
        supplier_atoms: "50",
        expires_at: new Date(Date.now() + 30_000).toISOString(),
      }),
    ).toMatchObject({ ok: true });
    const lastAttempt = action === "hold" ? attemptId : crypto.randomUUID();
    const lastChannel = action === "hold" ? f.channelA.id : f.channelB.id;
    if (action === "failover") {
      expect(
        await f.ledger.switchSupplierAttempt({
          request_id: requestId,
          failed_attempt_id: attemptId,
          failed_outcome: "UNKNOWN",
          next_attempt_id: lastAttempt,
          next_account_id: targetAccount,
          next_channel_id: lastChannel,
          next_currency: "USD",
          next_supplier_atoms: "50",
        }),
      ).toMatchObject({ ok: true });
    }
    expect(await f.ledger.getSupplierBalance(targetAccount, "USD")).toMatchObject({
      reserved_atoms: "50",
    });
    expect(
      await f.ledger.commitTerminal({
        request_id: requestId,
        selected_attempt_id: lastAttempt,
        channel_id: lastChannel,
        billing_price_id: f.flatBillingPrice.id,
        cost_version_id: f.costPrice.id,
        usage: { input_tokens: "40", output_tokens: "30" },
        billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
        billing_basis: "PROVIDER_USAGE",
        supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
        supplier_currency: "USD",
      }),
    ).toMatchObject({ ok: true, customer_atoms: "70", supplier_cost_atoms: "35" });
    const [cell] = await db<{ revision: string }[]>`
        SELECT max(revision)::text AS revision FROM public.supplier_cells WHERE account_id = ${targetAccount}::uuid
      `;
    expect(cell?.revision).toBe((BigInt(initialRevision) + 2n).toString());
    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }),
);
