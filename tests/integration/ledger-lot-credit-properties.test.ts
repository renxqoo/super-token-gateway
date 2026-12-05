import { expect, test } from "bun:test";
import type { SQL } from "bun";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const SEED = 20261205;
const ROUNDS = 30;
const STEPS = 45;

type Issued = { atoms: bigint; usable: boolean; cap?: bigint };
type Open = { requestId: string; attemptId: string; held: bigint };
type Charge = { id: string; refundable: bigint };
type LotState = Record<"available" | "reserved" | "spent" | "expired", bigint>;

function makeRng(seed: number) {
  let state = seed >>> 0;
  return (low: number, high: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return low + Math.floor((state / 0x100000000) * (high - low + 1));
  };
}

async function readLots(db: SQL, accountId: string): Promise<Map<string, LotState>> {
  const rows = await db<Record<"ref" | keyof LotState, string>[]>`
    SELECT l.external_ref AS ref, l.available_atoms::text AS available,
      l.reserved_atoms::text AS reserved, l.spent_atoms::text AS spent,
      l.expired_atoms::text AS expired
    FROM public.wallet_lots l JOIN public.wallets w ON w.id = l.wallet_id
    WHERE w.billing_account_id = ${accountId}
  `;
  return new Map(
    rows.map(({ ref, available, reserved, spent, expired }) => [
      ref,
      {
        available: BigInt(available),
        reserved: BigInt(reserved),
        spent: BigInt(spent),
        expired: BigInt(expired),
      },
    ]),
  );
}

async function readWallet(db: SQL, accountId: string) {
  const [row] = await db<Record<"debt" | "credit" | "available", string>[]>`
    SELECT debt_atoms::text AS debt, credit_reserved_atoms::text AS credit,
      available_atoms::text AS available
    FROM public.wallets WHERE billing_account_id = ${accountId}
  `;
  return {
    debt: BigInt(row!.debt),
    credit: BigInt(row!.credit),
    available: BigInt(row!.available),
  };
}

const total = (values: Iterable<bigint>) => [...values].reduce((sum, value) => sum + value, 0n);

test(`property: grants, expiry, restricted lots and credit keep their funding rules (seed ${SEED})`, () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const int = makeRng(SEED);
    const seen = { expired: 0, credit: 0, debt: 0, refunded: 0, rejected: 0 };
    for (let round = 0; round < ROUNDS; round++) {
      const account = await f.catalog.upsertBillingAccount({
        name: `lot-credit-${round}`,
        currency: "PTS",
        rpm: 10000,
        tpm: 10000000,
        concurrency: 1000,
      });
      const issued = new Map<string, Issued>();
      const open: Open[] = [];
      const charges: Charge[] = [];
      let net = 0n;
      const credit = async () => {
        const ref = `lot-${round}-${issued.size}`;
        const atoms = BigInt(int(1, 120));
        const scope = int(0, 5);
        await f.ledger.creditWallet({
          billing_account_id: account.id,
          currency: "PTS",
          external_ref: ref,
          amount_atoms: String(atoms),
          kind: int(0, 1) ? "GRANT" : "CASH",
          priority: int(0, 2),
          expires_at: int(0, 1) ? new Date(Date.UTC(2099, 0, int(1, 28))).toISOString() : null,
          models: scope === 0 ? ["another-model"] : scope === 1 ? ["gpt-4o"] : [],
          operations: scope === 2 ? ["embeddings"] : scope === 3 ? ["chat"] : [],
        });
        issued.set(ref, { atoms, usable: scope !== 0 && scope !== 2 });
      };
      await credit();
      const limit = BigInt(int(0, 2) * 150);
      const policy = (["GIFT_FIRST", "CASH_FIRST", "EARLIEST_EXPIRY"] as const)[round % 3]!;
      const before = await f.ledger.getWallet(account.id, "PTS");
      await f.ledger.configureWalletCredit({
        billing_account_id: account.id,
        currency: "PTS",
        expected_version: before!.credit_policy_version,
        credit_limit_atoms: String(limit),
        policy,
      });
      for (let step = 0; step < STEPS; step++) {
        const action = int(0, 9);
        const label = `round ${round} (${policy}, limit ${limit}) step ${step} action ${action}`;
        const lots = await readLots(db, account.id);
        if (action <= 1) await credit();
        else if (action === 2) {
          const candidates = [...issued].filter(([, lot]) => lot.cap === undefined);
          const [ref, lot] = candidates[int(0, candidates.length - 1)] ?? [];
          if (ref && lot) {
            await db`
              UPDATE public.wallet_lots SET expires_at = clock_timestamp() - interval '1 millisecond'
              WHERE external_ref = ${ref}
            `;
            lot.cap = lots.get(ref)!.spent + lots.get(ref)!.reserved;
            seen.expired++;
          }
        } else if (action <= 5) {
          const amount = BigInt(int(1, 160));
          const wallet = await readWallet(db, account.id);
          const eligible = total(
            [...lots].flatMap(([ref, state]) => {
              const { usable, cap } = issued.get(ref)!;
              return usable && cap === undefined ? [state.available] : [];
            }),
          );
          const requiredCredit = amount > eligible ? amount - eligible : 0n;
          const shouldAdmit =
            wallet.debt === 0n &&
            (requiredCredit === 0n ||
              (eligible > 0n && wallet.credit === 0n && requiredCredit <= limit));
          const entry = { requestId: crypto.randomUUID(), attemptId: crypto.randomUUID() };
          const result = await f.ledger.acquireHold({
            request_id: entry.requestId,
            attempt_id: entry.attemptId,
            billing_account_id: account.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: "lot-credit",
            customer_atoms: String(amount),
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "200",
            expires_at: new Date(Date.now() + 600_000).toISOString(),
          });
          const after = await readWallet(db, account.id);
          expect(
            result.ok,
            `${label}, eligible ${eligible}, debt ${wallet.debt}, existing credit ${wallet.credit}, amount ${amount}`,
          ).toBe(shouldAdmit);
          if (result.ok) {
            open.push({ ...entry, held: amount });
            expect(result.credit_atoms, label).toBe(String(requiredCredit));
            expect(after.credit, label).toBe(wallet.credit + requiredCredit);
            if (requiredCredit > 0n) seen.credit++;
          } else {
            seen.rejected++;
            expect(after.credit, label).toBe(wallet.credit);
          }
        } else if (action <= 7 && open.length) {
          const [entry] = open.splice(int(0, open.length - 1), 1);
          if (action === 6) {
            expect(await f.ledger.releaseHold(entry!.requestId), label).toBe(true);
          } else {
            const tokens = String(int(0, Math.ceil(Number(entry!.held) * 1.5)));
            const result = await f.ledger.commitTerminal({
              request_id: entry!.requestId,
              selected_attempt_id: entry!.attemptId,
              channel_id: f.channelA.id,
              billing_price_id: f.flatBillingPrice.id,
              cost_version_id: f.costPrice.id,
              usage: { input_tokens: tokens, output_tokens: "0" },
              billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
              billing_basis: "PROVIDER_USAGE",
              supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
              supplier_currency: "USD",
            });
            if (!result.ok) throw new Error(`${label}: ${result.code}`);
            expect(result.customer_atoms, label).toBe(tokens);
            net += BigInt(tokens);
            if (result.debt_atoms !== "0") seen.debt++;
            charges.push({ id: result.charge_id!, refundable: BigInt(tokens) });
          }
        } else if (action === 8) {
          const refundable = charges.filter((charge) => charge.refundable > 0n);
          const charge = refundable[int(0, refundable.length - 1)];
          if (charge) {
            const amount = BigInt(int(1, Number(charge.refundable)));
            await f.ledger.refundCharge({
              charge_id: charge.id,
              external_ref: `refund-${round}-${step}`,
              amount_atoms: String(amount),
              reason: "property",
            });
            charge.refundable -= amount;
            net -= amount;
            seen.refunded++;
          }
        } else if (step % 2) await f.ledger.collectAllDebts();
        else await f.ledger.expireAllLots();

        const current = await readLots(db, account.id);
        const wallet = await readWallet(db, account.id);
        expect([...current.keys()].sort(), label).toEqual([...issued.keys()].sort());
        for (const [ref, state] of current) {
          const { atoms, usable, cap } = issued.get(ref)!;
          const previous = lots.get(ref);
          expect(total(Object.values(state)), `${label} ${ref} balance`).toBe(atoms);
          if (!usable) expect([state.reserved, state.spent], `${label} ${ref}`).toEqual([0n, 0n]);
          if (cap !== undefined && previous) {
            expect(state.available <= previous.available, `${label} ${ref} revived`).toBe(true);
            expect(state.spent + state.reserved <= cap, `${label} ${ref} overspent`).toBe(true);
          }
        }
        const states = [...current.values()];
        expect(wallet.available, label).toBe(total(states.map((state) => state.available)));
        expect(total(states.map((state) => state.spent)) + wallet.debt, label).toBe(net);
        if (!open.length) expect(wallet.credit, label).toBe(0n);
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }
    for (const [name, count] of Object.entries(seen)) {
      expect(count, `${name} was never exercised`).toBeGreaterThan(5);
    }
  }));
