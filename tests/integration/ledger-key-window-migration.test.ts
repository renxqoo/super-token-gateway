import { expect, test } from "bun:test";
import {
  assertSchemaVersion,
  createCatalogRepository,
  getApiKeySpend,
  migrate,
  SCHEMA_VERSION,
  type SpendLimitWindow,
} from "@gateway/ledger";
import manifest from "../../packages/ledger/src/migrations/manifest.json";
import { withLedgerDb } from "./ledger-fixture.ts";

const KEYS = [
  {
    name: "lifetime",
    window: "LIFETIME",
    limit: "1000",
    start: "now() - interval '62 days'",
    spent: "500",
    migrated: "500",
    changed: { to: "DAILY", spent: "500" },
  },
  {
    name: "uncapped",
    window: "LIFETIME",
    limit: null,
    start: "now() - interval '62 days'",
    spent: "70",
    migrated: "70",
    changed: { to: "MONTHLY", spent: "70" },
  },
  {
    name: "current day",
    window: "DAILY",
    limit: "1000",
    start: "date_trunc('day', now(), 'UTC')",
    spent: "30",
    migrated: "30",
    changed: { to: "LIFETIME", spent: "30" },
  },
  {
    name: "earlier day",
    window: "DAILY",
    limit: "1000",
    start: "date_trunc('day', now(), 'UTC') - interval '1 day'",
    spent: "300",
    migrated: "0",
    changed: { to: "LIFETIME", spent: "300" },
  },
  {
    name: "current month",
    window: "MONTHLY",
    limit: "1000",
    start: "date_trunc('month', now(), 'UTC')",
    spent: "40",
    migrated: "40",
    changed: { to: "DAILY", spent: "40" },
  },
  {
    name: "earlier month",
    window: "MONTHLY",
    limit: "1000",
    start: "date_trunc('month', now() - interval '62 days', 'UTC')",
    spent: "400",
    migrated: "0",
    changed: { to: "LIFETIME", spent: "400" },
  },
] as const satisfies readonly {
  name: string;
  window: SpendLimitWindow;
  limit: string | null;
  start: string;
  spent: string;
  migrated: string;
  changed: { to: SpendLimitWindow; spent: string };
}[];

test("property: upgrading existing Keys keeps the amount used, and a later window change never lowers it", () =>
  withLedgerDb(
    async (db) => {
      const catalog = createCatalogRepository(db);
      const accountId = crypto.randomUUID();
      await db`
        INSERT INTO public.billing_accounts (id, name, currency, rpm, tpm, concurrency, enabled)
        VALUES (${accountId}, 'key-window-upgrade', 'PTS', 100, 100000, 10, true)
      `;
      const account = { id: accountId };
      const ids = new Map<string, string>();
      for (const key of KEYS) {
        const id = crypto.randomUUID();
        ids.set(key.name, id);
        await db`
          INSERT INTO public.api_keys (id, billing_account_id, name, verifier, prefix,
            spend_limit_atoms, spend_limit_window, spend_window_start, spent_atoms)
          VALUES (${id}, ${account.id}, ${key.name}, ${`v-${key.name}`}, 'stg_upgrade',
            ${key.limit}::numeric, ${key.window}, ${db.unsafe(key.start)}, ${key.spent}::numeric)
        `;
      }

      await migrate(db);
      expect(await assertSchemaVersion(db)).toBe(SCHEMA_VERSION);

      for (const key of KEYS) {
        const id = ids.get(key.name)!;
        expect(await getApiKeySpend(db, id), key.name).toMatchObject({
          spend_limit_window: key.window,
          spent_atoms: key.migrated,
        });
        await catalog.upsertApiKey({
          id,
          billing_account_id: account.id,
          name: key.name,
          verifier: `v-${key.name}`,
          prefix: "stg_upgrade",
          spend_limit_atoms: "1000",
          spend_limit_window: key.changed.to,
        });
        expect(await getApiKeySpend(db, id), `${key.name} to ${key.changed.to}`).toMatchObject({
          spend_limit_window: key.changed.to,
          spent_atoms: key.changed.spent,
        });
      }
    },
    async (db) => {
      const root = new URL("../../packages/ledger/src/database.ts", import.meta.url);
      await db.begin(async (tx) => {
        for (const migration of manifest.migrations.filter(({ version }) => version < 2026113001)) {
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
