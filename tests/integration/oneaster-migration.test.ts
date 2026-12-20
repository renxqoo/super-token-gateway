import { randomBytes } from "node:crypto";
import { expect, test } from "bun:test";
import { createCatalogRepository, createLedgerEngine } from "@gateway/ledger";
import { migrateAccountsAndKeys } from "../../scripts/oneaster-migration/accounts.ts";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

test("zero-balance admin with historical consumption loses personal billing and deleted key", async () => {
  const h = await createConsoleTestHarness({ enableWorker: false });
  try {
    const humanUsers = [true, false].map((has_usage_history, i) => ({
      id: i + 1,
      username: "legacy" + i,
      password: "!locked",
      display_name: null,
      role: 10,
      status: 1,
      quota: "0",
      used_quota: "0",
      has_usage_history,
      created_at: null,
      deleted_at: null,
    }));
    const result = await migrateAccountsAndKeys({
      ledgerDb: h.gwDb,
      consoleDb: h.conDb,
      catalog: createCatalogRepository(h.gwDb),
      ledger: createLedgerEngine(h.gwDb),
      keyPepper: randomBytes(32).toString("hex"),
      allowBalanceDrift: false,
      humanUsers,
      userById: new Map(humanUsers.map((user) => [user.id, user])),
      allTeams: [],
      allTeamMembers: [],
      allTeamKeys: [],
      allTokens: [
        {
          id: 11,
          user_id: 1,
          key: randomBytes(24).toString("hex"),
          status: 1,
          name: "old",
          created_time: "1700000000",
          expired_time: "-1",
          remain_quota: "0",
          unlimited_quota: true,
          model_limits_enabled: false,
          model_limits: null,
          used_quota: "0",
          deleted_at: new Date(),
        },
      ],
    });
    expect([...result.personalBaBySourceUserId.keys()]).toEqual([1]);
    expect([...result.personalOrgBySourceUserId.keys()]).toEqual([1]);
    const key = result.personalKeyIdByTokenId.get(11);
    expect(key).toBeDefined();
    const [row] = await h.gwDb`SELECT enabled FROM public.api_keys WHERE id=${key!}::uuid`;
    expect(row?.enabled).toBe(false);
    const users =
      await h.conDb`SELECT username, is_platform_admin FROM public.users WHERE username IN ('legacy0','legacy1') ORDER BY username`;
    expect([...users]).toEqual([
      { username: "legacy0", is_platform_admin: false },
      { username: "legacy1", is_platform_admin: true },
    ]);
    expect(result.adminLogins).toHaveLength(2);
  } finally {
    await h.close();
  }
});
