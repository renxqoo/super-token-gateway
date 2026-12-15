import { expect, test } from "bun:test";
import { createDatabase } from "@gateway/ledger";
import { buildRoleLoginSql } from "../../apps/ops-cli/src/core/services/db.ts";
import { withLedgerDb } from "./ledger-fixture.ts";

test("provisioning another node must preserve the original database login across secret differences", async () => {
  await withLedgerDb(
    async (db, dbUrl) => {
      const name = "ops_test_" + crypto.randomUUID().replaceAll("-", "");
      const role = name + "_group";
      const original = crypto.randomUUID();
      const url = new URL(dbUrl);
      url.username = name;
      url.password = original;
      await db.unsafe(`CREATE ROLE ${role} NOLOGIN`);
      try {
        for (const candidate of [original, original, crypto.randomUUID()]) {
          await db.unsafe(buildRoleLoginSql(name, candidate, role));
          const service = createDatabase(url.toString(), 1);
          try {
            const [row] =
              await service`SELECT current_user AS login, pg_has_role(current_user,${role},'USAGE') AS member`;
            expect(row).toMatchObject({ login: name, member: true });
          } finally {
            await service.close();
          }
        }
      } finally {
        await db.unsafe(`DROP ROLE IF EXISTS ${name}, ${role}`);
      }
    },
    async () => {},
  );
});
