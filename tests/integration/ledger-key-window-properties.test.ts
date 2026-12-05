import { expect, test } from "bun:test";
import { getApiKeySpend, resetApiKeySpend, type SpendLimitWindow } from "@gateway/ledger";
import { seedFixture, withLedgerDb } from "./ledger-fixture.ts";

const SEED = 20261201;
const ROUNDS = 40;
const STEPS = 60;
const WINDOWS = ["DAILY", "MONTHLY", "LIFETIME"] as const;

type Charge = { id: string; heldAt: number; counted: boolean; net: number; refundable: number };
type Hold = {
  requestId: string;
  attemptId: string;
  supplier: "A" | "B";
  atoms: number;
  heldAt: number;
  key: number;
};

function makeRng(seed: number) {
  let state = seed >>> 0;
  return (low: number, high: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return low + Math.floor((state / 0x100000000) * (high - low + 1));
  };
}

test(
  `property: random cap and window changes, new periods, top-ups, resets, refunds and adjustments match an independent Key window model (seed ${SEED})`,
  () =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const seen = new Map<string, number>();
      const count = (name: string) => seen.set(name, (seen.get(name) ?? 0) + 1);

      for (let round = 0; round < ROUNDS; round++) {
        const int = makeRng(SEED + round * 7919);
        const account = await f.catalog.upsertBillingAccount({
          name: `key-window-${round}`,
          currency: "PTS",
          rpm: 10000,
          tpm: 10000000,
          concurrency: 1000,
        });
        await f.ledger.creditWallet({
          billing_account_id: account.id,
          currency: "PTS",
          external_ref: `key-window-${round}`,
          amount_atoms: "1000000",
          kind: "CASH",
        });
        const fields = {
          billing_account_id: account.id,
          name: `key-window-${round}`,
          verifier: `v-key-window-${round}`,
          prefix: "stg_window",
        };
        const key = await f.catalog.upsertApiKey(fields);

        let limit: number | null = null;
        let window: SpendLimitWindow = "LIFETIME";
        let clock = 0;
        let resetAt = 0;
        let start = 0;
        let changedAt = 0;
        let today = new Date().getUTCDate();
        const opened = { DAILY: 0, MONTHLY: 0, LIFETIME: 0 };
        let operations = 0;
        const holds: Hold[] = [];
        const charges: Charge[] = [];
        const trace: string[] = [];
        const spent = (countedOnly = true) =>
          charges
            .filter((c) => (!countedOnly || c.counted) && c.heldAt >= start)
            .reduce((sum, c) => sum + c.net, 0);
        const reserved = () => holds.reduce((sum, hold) => sum + hold.key, 0);
        const roll = () => {
          if (opened[window] > Math.max(start, changedAt)) start = opened[window];
        };

        const apart = async (change: () => Promise<unknown>) => {
          await Bun.sleep(2);
          await change();
          await Bun.sleep(2);
        };
        const setLimit = async (next: number | null, nextWindow?: SpendLimitWindow) => {
          await apart(() =>
            f.catalog.upsertApiKey({
              ...fields,
              id: key.id,
              spend_limit_atoms: next === null ? null : String(next),
              ...(nextWindow ? { spend_limit_window: nextWindow } : {}),
            }),
          );
          limit = next;
          const requested = nextWindow ?? "LIFETIME";
          if (next === null || requested === window) {
            if (next === null && requested !== window) count("window-kept-without-cap");
            return;
          }
          const before = spent();
          const wider = Math.max(resetAt, opened[requested]) < start;
          start = Math.min(start, Math.max(resetAt, opened[requested]));
          changedAt = ++clock;
          if (wider && spent() > before) count(`restored-by-${requested}`);
          if (!wider && before > 0 && opened[requested] > start) count(`kept-by-${requested}`);
          window = requested;
        };

        for (let step = 0; step < STEPS; step++) {
          const now = new Date();
          if (now.getUTCDate() !== today) {
            today = now.getUTCDate();
            opened.DAILY = ++clock;
            if (today === 1) opened.MONTHLY = clock;
          }
          roll();
          clock++;
          const action = int(0, 13);
          if (action <= 2) {
            const atoms = int(1, 120);
            const requestId = crypto.randomUUID();
            const attemptId = crypto.randomUUID();
            const admitted = limit === null || spent() + reserved() + atoms <= limit;
            const result = await f.ledger.acquireHold({
              request_id: requestId,
              attempt_id: attemptId,
              billing_account_id: account.id,
              api_key_id: key.id,
              currency: "PTS",
              operation: "chat",
              model: "gpt-4o",
              idempotency_key: null,
              fingerprint: "key-window",
              customer_atoms: String(atoms),
              supplier_account_id: f.accountA.id,
              supplier_channel_id: f.channelA.id,
              supplier_currency: "USD",
              supplier_atoms: String(atoms),
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            });
            trace.push(`hold ${atoms} -> ${result.ok}`);
            if (
              result.ok !== admitted ||
              (!result.ok && result.code !== "key_spend_limit_exceeded")
            ) {
              throw new Error(
                `round ${round} step ${step}: expected admitted=${admitted}, got ${JSON.stringify(result)}\n${trace.slice(-15).join("\n")}`,
              );
            }
            if (result.ok) {
              holds.push({
                requestId,
                attemptId,
                supplier: "A",
                atoms,
                heldAt: clock,
                key: limit === null ? 0 : atoms,
              });
            }
            count(result.ok ? "admitted" : "rejected");
          } else if (action <= 4 && holds.length > 0) {
            const [hold] = holds.splice(int(0, holds.length - 1), 1);
            const atoms = int(1, hold!.atoms);
            const counted = hold!.key > 0 && hold!.heldAt >= start;
            const result = await f.ledger.commitTerminal({
              request_id: hold!.requestId,
              selected_attempt_id: hold!.attemptId,
              channel_id: hold!.supplier === "A" ? f.channelA.id : f.channelB.id,
              billing_price_id: f.flatBillingPrice.id,
              cost_version_id: f.costPrice.id,
              usage: { input_tokens: String(atoms), output_tokens: "0" },
              billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
              billing_basis: "PROVIDER_USAGE",
              supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
              supplier_currency: "USD",
            });
            if (!result.ok) throw new Error(`Settlement failed: ${result.code}`);
            charges.push({
              id: result.charge_id!,
              heldAt: hold!.heldAt,
              counted: hold!.key > 0,
              net: atoms,
              refundable: atoms,
            });
            trace.push(`settle ${atoms} counted=${counted}`);
            count(counted ? "settled-counted" : "settled-uncounted");
            if (counted && limit === null) count("settled-counted-without-cap");
            if (!hold!.key && limit !== null) count("settled-uncounted-with-cap");
          } else if (action === 5 && holds.length > 0) {
            const [hold] = holds.splice(int(0, holds.length - 1), 1);
            expect(await f.ledger.releaseHold(hold!.requestId)).toBe(true);
            trace.push(`release ${hold!.atoms}`);
            count("released");
          } else if (action === 6 && charges.some((c) => c.refundable > 0)) {
            const open = charges.filter((c) => c.refundable > 0);
            const charge = open[int(0, open.length - 1)]!;
            const atoms = int(1, charge.refundable);
            await f.ledger.refundCharge({
              charge_id: charge.id,
              external_ref: `refund-${round}-${operations++}`,
              amount_atoms: String(atoms),
              reason: "property",
            });
            charge.refundable -= atoms;
            charge.net -= atoms;
            const counted = charge.counted && charge.heldAt >= start;
            trace.push(`refund ${atoms} counted=${counted}`);
            count(counted ? "refund-counted" : "refund-uncounted");
            if (counted && limit === null) count("refund-counted-without-cap");
            if (!charge.counted && limit !== null) count("refund-uncounted-with-cap");
          } else if (action === 7 && charges.length > 0) {
            const charge = charges[int(0, charges.length - 1)]!;
            const atoms = int(1, 30);
            await f.ledger.adjustCharge({
              charge_id: charge.id,
              external_ref: `adjust-${round}-${operations++}`,
              delta_atoms: String(atoms),
              reason: "property",
            });
            charge.net += atoms;
            const counted = charge.counted && charge.heldAt >= start;
            trace.push(`adjust ${atoms} counted=${counted}`);
            count(counted ? "adjust-counted" : "adjust-uncounted");
            await f.ledger.creditWallet({
              billing_account_id: account.id,
              currency: "PTS",
              external_ref: `debt-${round}-${operations++}`,
              amount_atoms: String(atoms),
              kind: "CASH",
            });
          } else if (action === 8) {
            const next = int(0, 2) === 0 ? null : int(100, 500);
            if (limit !== null && next === null) count("cap-removed");
            if (limit === null && next !== null) {
              count(spent() > 0 ? "cap-restored" : "cap-activated");
            }
            if (limit !== null && next !== null) count("cap-changed");
            const nextWindow = int(0, 3) === 0 ? undefined : WINDOWS[int(0, 2)]!;
            await setLimit(next, nextWindow);
            trace.push(`limit ${next} ${nextWindow ?? "default"} -> ${window} since ${start}`);
          } else if (action === 9 && int(0, 1) === 0) {
            await apart(() => resetApiKeySpend(db, key.id));
            resetAt = clock;
            start = clock;
            trace.push("reset");
            count("reset");
          } else if (action === 10) {
            await db`
              UPDATE public.billing_holds SET created_at = created_at - interval '62 days'
              WHERE api_key_id = ${key.id}
            `;
            await db`
              UPDATE public.api_keys SET
                spend_window_start = spend_window_start - interval '62 days',
                spend_window_changed_at = spend_window_changed_at - interval '62 days',
                monthly_window_start = monthly_window_start - interval '62 days',
                lifetime_window_start = lifetime_window_start - interval '62 days'
              WHERE id = ${key.id}
            `;
            opened.DAILY = clock;
            opened.MONTHLY = clock;
            if (window !== "LIFETIME" && spent() > 0) count(`rolled-${window}`);
            roll();
            trace.push(`new period -> ${window} since ${start}`);
          } else if (action >= 11 && holds.length > 0) {
            const hold = holds[int(0, holds.length - 1)]!;
            const atoms = int(1, 60);
            const admitted = limit === null || spent() + reserved() + atoms <= limit;
            const supplier = hold.supplier === "A" ? "B" : "A";
            const attemptId = crypto.randomUUID();
            const result = await f.ledger.switchSupplierAttempt({
              request_id: hold.requestId,
              failed_attempt_id: hold.attemptId,
              failed_outcome: "FAILED",
              next_attempt_id: attemptId,
              next_account_id: supplier === "A" ? f.accountA.id : f.accountB.id,
              next_channel_id: supplier === "A" ? f.channelA.id : f.channelB.id,
              next_currency: "USD",
              next_supplier_atoms: String(hold.atoms + atoms),
              required_customer_atoms: String(hold.atoms + atoms),
            });
            trace.push(`top-up ${atoms} counted=${hold.key > 0} -> ${result.ok}`);
            if (
              result.ok !== admitted ||
              (!result.ok && result.code !== "key_spend_limit_exceeded")
            ) {
              throw new Error(
                `round ${round} step ${step}: expected top-up admitted=${admitted}, got ${JSON.stringify(result)}\n${trace.slice(-15).join("\n")}`,
              );
            }
            if (result.ok) {
              if (limit === null && hold.key > 0) count("top-up-counted-without-cap");
              if (limit !== null && hold.key === 0) count("top-up-starts-counting");
              if (limit !== null || hold.key > 0) hold.key += atoms;
              hold.atoms += atoms;
              hold.attemptId = attemptId;
              hold.supplier = supplier;
            } else count("top-up-rejected");
          }

          const actual = await getApiKeySpend(db, key.id);
          const expectedSpent = spent(limit !== null);
          if (
            actual?.spent_atoms !== String(expectedSpent) ||
            actual?.reserved_atoms !== String(reserved())
          ) {
            throw new Error(
              `round ${round} step ${step}: expected spent=${expectedSpent} reserved=${reserved()}, got ${JSON.stringify(actual)}\n${trace.slice(-15).join("\n")}`,
            );
          }
        }
      }

      for (const name of [
        "admitted",
        "rejected",
        "settled-counted",
        "settled-uncounted",
        "released",
        "refund-counted",
        "refund-uncounted",
        "adjust-counted",
        "adjust-uncounted",
        "settled-counted-without-cap",
        "settled-uncounted-with-cap",
        "refund-counted-without-cap",
        "refund-uncounted-with-cap",
        "top-up-counted-without-cap",
        "top-up-starts-counting",
        "top-up-rejected",
        "cap-activated",
        "cap-restored",
        "cap-changed",
        "cap-removed",
        "window-kept-without-cap",
        "rolled-DAILY",
        "rolled-MONTHLY",
        "restored-by-LIFETIME",
        "kept-by-DAILY",
        "kept-by-MONTHLY",
        "reset",
      ]) {
        expect(seen.get(name) ?? 0, name).toBeGreaterThan(0);
      }
      expect(await f.ledger.auditConservation()).toMatchObject({ ok: true });
    }),
  120_000,
);
