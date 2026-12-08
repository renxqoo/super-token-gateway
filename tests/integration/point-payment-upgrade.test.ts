import { expect, test } from "bun:test";
import { CONSOLE_SCHEMA_VERSION, migrateConsoleDb } from "@gateway/console-api";
import manifest from "../../apps/console-api/src/db/migrations/manifest.json";
import { withLedgerDb } from "./ledger-fixture.ts";

test("points upgrade restores original payment time without changing issued bonus expiry or inventing receipt precision", () =>
  withLedgerDb(
    async (db) => {
      const owner = crypto.randomUUID();
      const org = crypto.randomUUID();
      const account = crypto.randomUUID();
      const pack = crypto.randomUUID();
      const order = crypto.randomUUID();
      const recorded = "2026-11-01T05:36:33.456Z";
      const payment = {
        payment_ref: "checkout:legacy",
        payment_currency: "CNY",
        payment_minor: "5",
        paid_at: recorded,
      };
      await db`INSERT INTO public.users (id, email, display_name, password_hash) VALUES (${owner}, 'legacy-points@example.test', 'Owner', 'fixture')`;
      await db`INSERT INTO public.organizations (id, slug, name, kind, owner_user_id) VALUES (${org}, 'legacy-points', 'Legacy points', 'PERSONAL', ${owner})`;
      await db`INSERT INTO public.billing_accounts (id, org_id, gateway_billing_account_id, name, currency) VALUES (${account}, ${org}, ${account}, 'Legacy points', 'POINTS')`;
      await db`INSERT INTO public.currencies (code, name, minor_digits) VALUES ('QAT', 'Fixture currency', 3)`;
      await db`INSERT INTO public.point_packages (id, name, payment_currency, amount_mode, payment_minor, bonus_points_atoms, bonus_valid_days, enabled)
        VALUES (${pack}, 'Legacy points', 'CNY', 'FIXED', 5, 10, 3, true)`;
      await db`
        INSERT INTO public.point_orders (id, billing_account_id, package_id, package_name, payment_currency,
          payment_minor_digits, payment_minor, points_atoms, bonus_points_atoms, bonus_valid_days,
          anchor_fx_id, anchor_numerator, anchor_denominator, created_at, expires_at, payment_ref, payment_receipt, paid_at)
        VALUES (${order}, ${account}, ${pack}, 'Legacy points', 'CNY', 2, 5, 50, 10, 3,
          ${crypto.randomUUID()}, 1, 1, '2026-11-01T05:30:00.123456Z', '2026-11-01T05:45:00.123456Z',
          ${payment.payment_ref}, ${payment}::jsonb, '2026-11-01T05:32:33.456789Z')
      `;
      for (const currency of ["CNY", "QAT", "QBT"]) {
        const receipt = {
          ...payment,
          payment_ref: `checkout:legacy-${currency}`,
          payment_currency: currency,
        };
        await db`INSERT INTO public.point_payment_exceptions (payment_ref, order_id, receipt, reason)
          VALUES (${receipt.payment_ref}, ${order}, ${receipt}::jsonb, 'payment_amount_mismatch')`;
      }
      for (const _ of [1, 2]) {
        expect(await migrateConsoleDb(db)).toBe(CONSOLE_SCHEMA_VERSION);
        const [stored] = await db<{ paid_at: Date; bonus_expires_at: Date }[]>`
          SELECT paid_at, bonus_expires_at FROM public.point_orders WHERE id = ${order}
        `;
        expect(stored?.paid_at.toISOString()).toBe(recorded);
        expect(stored?.bonus_expires_at.toISOString()).toBe("2026-11-04T05:32:33.456Z");
        const exceptions = await db`
          SELECT receipt->>'payment_currency' AS currency, minor_digits FROM public.point_payment_exceptions
          WHERE order_id = ${order} ORDER BY currency
        `;
        expect(exceptions).toEqual([
          { currency: "CNY", minor_digits: 2 },
          { currency: "QAT", minor_digits: null },
          { currency: "QBT", minor_digits: null },
        ]);
      }
    },
    async (db) => {
      await db.begin(async (tx) => {
        await tx`CREATE TABLE public.console_schema_migrations (version integer PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
        const root = new URL("../../apps/console-api/src/db/migrate.ts", import.meta.url);
        for (const migration of manifest.migrations.filter(
          ({ version }) => version <= 2026120802,
        )) {
          await tx.unsafe(await Bun.file(new URL(migration.path, root)).text());
          await tx`INSERT INTO public.console_schema_migrations (version, checksum) VALUES (${migration.version}, ${migration.checksum})`;
        }
      });
    },
  ));
