import { expect, spyOn, test } from "bun:test";
import { createLedgerEngine, type CommitTerminalInput } from "@gateway/ledger";
import { withLedgerDb, seedFixture } from "./ledger-fixture.ts";

test.each([
  { retention: 300, delta: -1, active: false },
  { retention: 300, delta: 0, active: false },
  { retention: 300, delta: 1, active: false },
  { retention: 1200, delta: -1, active: false },
  { retention: 1200, delta: 0, active: false },
  { retention: 1200, delta: 1, active: false },
  { retention: 300, delta: 1, active: true },
])(
  "symptom: wallet idle retention closes or loses the wrong lease ($retention ms, offset $delta, in flight $active)",
  ({ retention, delta, active }) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const wallet = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        kind: "CASH",
        external_ref: "boundary-lease",
        amount_atoms: "100000000",
      });
      const scheduleInterval = globalThis.setInterval;
      const sweeps: (() => void)[] = [];
      const timers: ReturnType<typeof setInterval>[] = [];
      const captureInterval = (run: () => void) => {
        sweeps.push(() => run());
        const timer = scheduleInterval(() => {}, 60_000);
        timers.push(timer);
        return timer;
      };
      const scheduling = spyOn(globalThis, "setInterval").mockImplementation(
        captureInterval as typeof globalThis.setInterval,
      );
      const ledger = (() => {
        try {
          return createLedgerEngine(db, {
            walletLeaseIdleReleaseMs: retention,
            leaseIdleReleaseMs: 2500,
          });
        } finally {
          scheduling.mockRestore();
        }
      })();
      const fixed = Date.now();
      let now = fixed;
      const clock = spyOn(Date, "now").mockImplementation(() => now);
      const acquire = async () => {
        const requestId = crypto.randomUUID();
        const attemptId = crypto.randomUUID();
        expect(
          await ledger.acquireHold({
            request_id: requestId,
            attempt_id: attemptId,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: requestId,
            customer_atoms: "200",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "100",
            expires_at: new Date(now + 60_000).toISOString(),
          }),
        ).toMatchObject({ ok: true });
        return requestId;
      };
      const state = async () => {
        const [row] = await db<{ id: string; state: string }[]>`
        SELECT id, state FROM public.wallet_leases WHERE wallet_id = ${wallet.wallet_id}
      `;
        return row;
      };
      const attached = async (requestId: string) => {
        const [row] = await db<{ wallet_lease_id: string | null }[]>`
        SELECT wallet_lease_id FROM public.billing_holds WHERE request_id = ${requestId}
      `;
        return row?.wallet_lease_id;
      };
      try {
        expect(sweeps).toHaveLength(1);
        const warm = await Promise.all(Array.from({ length: 16 }, acquire));
        const warmLease = await state();
        expect(warmLease?.state).toBe("ACTIVE");
        for (const request of warm) expect(await ledger.releaseHold(request)).toBe(true);
        const inFlight = active ? await acquire() : undefined;
        if (inFlight) expect(await attached(inFlight)).toBe(warmLease!.id);
        now = fixed + retention + delta;
        sweeps[0]!();
        if (delta < 0 || active) {
          const probe = await acquire();
          expect(await attached(probe)).toBe(warmLease!.id);
          expect(await state()).toEqual(warmLease);
          expect(await ledger.releaseHold(probe)).toBe(true);
          if (inFlight) expect(await ledger.releaseHold(inFlight)).toBe(true);
        } else {
          const deadline = performance.now() + 2_000;
          while ((await state())?.state === "ACTIVE" && performance.now() < deadline)
            await Bun.sleep(10);
          expect(await state()).toEqual({ id: warmLease!.id, state: "CLOSED" });
          expect(await ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
            available_atoms: "100000000",
            reserved_atoms: "0",
            spent_atoms: "0",
          });
        }
        expect(await ledger.auditConservation()).toMatchObject({ ok: true, open_holds: 0 });
      } finally {
        clock.mockRestore();
        for (const timer of timers) clearInterval(timer);
        await ledger.drain();
      }
    }),
);

test.each([
  [120, 800, 4],
  [380, 1_200, 8],
  [800, 1_500, 16],
] as const)(
  "symptom: a wallet lease is recreated for a %i ms gap inside %i ms retention (%i requests)",
  (gap, retention, secondWave) =>
    withLedgerDb(async (db) => {
      const f = await seedFixture(db);
      const ledger = createLedgerEngine(db, { walletLeaseIdleReleaseMs: retention });
      const wallet = await f.ledger.creditWallet({
        billing_account_id: f.billingAccount.id,
        currency: "PTS",
        external_ref: "retained-wallet-funding",
        amount_atoms: "100000000",
        kind: "CASH",
      });
      const hold = async () => {
        const requestId = crypto.randomUUID();
        const attemptId = crypto.randomUUID();
        expect(
          await ledger.acquireHold({
            request_id: requestId,
            attempt_id: attemptId,
            billing_account_id: f.billingAccount.id,
            currency: "PTS",
            operation: "chat",
            model: "gpt-4o",
            idempotency_key: null,
            fingerprint: "",
            customer_atoms: "200",
            supplier_account_id: f.accountA.id,
            supplier_channel_id: f.channelA.id,
            supplier_currency: "USD",
            supplier_atoms: "100",
            expires_at: new Date(Date.now() + 30000).toISOString(),
          }),
        ).toMatchObject({ ok: true, held_atoms: "200" });
        return {
          request_id: requestId,
          selected_attempt_id: attemptId,
          billing_account_id: f.billingAccount.id,
          channel_id: f.channelA.id,
          billing_price_id: f.flatBillingPrice.id,
          cost_version_id: f.costPrice.id,
          usage: { input_tokens: "60", output_tokens: "40" },
          billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
          billing_basis: "PROVIDER_USAGE",
          supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
          supplier_currency: "USD",
        } satisfies CommitTerminalInput;
      };
      const settle = async (input: CommitTerminalInput) => {
        expect(await ledger.commitTerminal(input)).toMatchObject({
          ok: true,
          customer_atoms: "100",
          supplier_cost_atoms: "50",
        });
      };
      const walletLeaseRows = () => db<{ id: string; state: string }[]>`
      SELECT id, state FROM public.wallet_leases WHERE wallet_id = ${wallet.wallet_id}
    `;
      try {
        await Promise.all((await Promise.all(Array.from({ length: 16 }, hold))).map(settle));
        const original = await walletLeaseRows();
        expect(original).toHaveLength(1);
        expect(original[0]?.state).toBe("ACTIVE");
        await Bun.sleep(gap);
        expect(await walletLeaseRows()).toEqual(original);
        await Promise.all(
          (await Promise.all(Array.from({ length: secondWave }, hold))).map(settle),
        );
        expect(await walletLeaseRows()).toEqual(original);
      } finally {
        await ledger.drain();
        await f.ledger.drain();
      }
      expect((await walletLeaseRows()).map((row) => row.state)).toEqual(["CLOSED"]);
      const count = 16 + secondWave;
      expect(await f.ledger.getWallet(f.billingAccount.id, "PTS")).toMatchObject({
        available_atoms: String(100000000 - 100 * count),
        reserved_atoms: "0",
        spent_atoms: String(100 * count),
      });
      expect((await f.ledger.getSupplierBalance(f.accountA.id, "USD")).spent_atoms).toBe(
        String(50 * count),
      );
      expect((await ledger.auditConservation()).ok).toBe(true);
    }),
);

test("symptom: default retention expires between bursts or short retention repeatedly creates wallet leases", () =>
  withLedgerDb(async (db) => {
    const f = await seedFixture(db);
    const defaultLedger = createLedgerEngine(db);
    const shortLedger = createLedgerEngine(db, { walletLeaseIdleReleaseMs: 300 });
    const shortAccount = await f.catalog.upsertBillingAccount({
      name: "short-retention-acct",
      currency: "PTS",
      rpm: 1000,
      tpm: 100000,
      concurrency: 64,
    });
    const defaultWallet = await f.ledger.creditWallet({
      billing_account_id: f.billingAccount.id,
      currency: "PTS",
      external_ref: "default-retention-seed",
      amount_atoms: "100000000",
      kind: "CASH",
    });
    const shortWallet = await f.ledger.creditWallet({
      billing_account_id: shortAccount.id,
      currency: "PTS",
      external_ref: "short-retention-seed",
      amount_atoms: "100000000",
      kind: "CASH",
    });
    const acquireAndSettle = async (
      engine: ReturnType<typeof createLedgerEngine>,
      billingAccountId: string,
      count: number,
    ) => {
      const items = await Promise.all(
        Array.from({ length: count }, async () => {
          const requestId = crypto.randomUUID();
          const attemptId = crypto.randomUUID();
          expect(
            await engine.acquireHold({
              request_id: requestId,
              attempt_id: attemptId,
              billing_account_id: billingAccountId,
              currency: "PTS",
              operation: "chat",
              model: "gpt-4o",
              idempotency_key: null,
              fingerprint: "",
              customer_atoms: "200",
              supplier_account_id: f.accountA.id,
              supplier_channel_id: f.channelA.id,
              supplier_currency: "USD",
              supplier_atoms: "100",
              expires_at: new Date(Date.now() + 30000).toISOString(),
            }),
          ).toMatchObject({ ok: true, held_atoms: "200" });
          return {
            request_id: requestId,
            selected_attempt_id: attemptId,
            billing_account_id: billingAccountId,
            channel_id: f.channelA.id,
            billing_price_id: f.flatBillingPrice.id,
            cost_version_id: f.costPrice.id,
            usage: { input_tokens: "60", output_tokens: "40" },
            billing_pricing: { currency: "PTS", rates: f.flatBillingPrice.rates },
            billing_basis: "PROVIDER_USAGE" as const,
            supplier_pricing: { currency: "USD", rates: f.costPrice.rates },
            supplier_currency: "USD",
          };
        }),
      );
      expect(
        (await Promise.all(items.map((item) => engine.commitTerminal(item)))).every((r) => r.ok),
      ).toBe(true);
    };
    const walletRows = (walletId: string) =>
      db<
        { id: string; state: string }[]
      >`SELECT id, state FROM public.wallet_leases WHERE wallet_id = ${walletId}`;
    const supplierRows = () =>
      db<
        { id: string; state: string }[]
      >`SELECT id, state FROM public.supplier_leases WHERE account_id = ${f.accountA.id}`;
    try {
      await acquireAndSettle(defaultLedger, f.billingAccount.id, 16);
      const initialWalletLeases = await walletRows(defaultWallet.wallet_id);
      const initialSupplierLeases = await supplierRows();
      expect(initialWalletLeases).toHaveLength(1);
      expect(initialWalletLeases[0]?.state).toBe("ACTIVE");
      expect(initialSupplierLeases).toHaveLength(1);
      expect(initialSupplierLeases[0]?.state).toBe("ACTIVE");
      for (const gap of [170, 900]) {
        await Bun.sleep(gap);
        expect(await walletRows(defaultWallet.wallet_id)).toEqual(initialWalletLeases);
        expect(await supplierRows()).toEqual(initialSupplierLeases);
        await acquireAndSettle(defaultLedger, f.billingAccount.id, 4);
        expect(await walletRows(defaultWallet.wallet_id)).toEqual(initialWalletLeases);
      }
      await acquireAndSettle(shortLedger, shortAccount.id, 3);
      for (const gap of [280, 290, 305, 290, 320]) {
        await Bun.sleep(gap);
        await acquireAndSettle(shortLedger, shortAccount.id, 3);
        expect(await walletRows(shortWallet.wallet_id)).toHaveLength(0);
      }
    } finally {
      await defaultLedger.drain();
      await shortLedger.drain();
      await f.ledger.drain();
    }
    expect((await f.ledger.auditConservation()).ok).toBe(true);
  }));
