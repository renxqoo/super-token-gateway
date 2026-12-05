import { afterAll, beforeAll, expect, test } from "bun:test";
import { createCatalogRepository, createLedgerEngine } from "@gateway/ledger";
import { migrateConsoleDb } from "@gateway/console-api";
import consoleManifest from "../../apps/console-api/src/db/migrations/manifest.json";
import { withLedgerDb } from "./ledger-fixture.ts";
import { LOCK_NS } from "../../apps/console-api/src/sync-state.ts";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";
import { waitFor } from "./adversarial-billing-fixture.ts";

let h: Awaited<ReturnType<typeof createConsoleTestHarness>>;
let admin: string;
let owner: string;
beforeAll(async () => {
  h = await createConsoleTestHarness({ enableWorker: false });
  admin = (await h.bootstrapAdmin()).accessToken;
  owner = (await h.registerUser("credit-recovery@example.com")).accessToken;
});
afterAll(async () => {
  await h?.close();
});
async function account(currency: string) {
  const res = await h.seedLegacyOrganization(owner, {
    name: currency,
    slug: "credit-" + currency.toLowerCase(),
    billing_currency: currency,
  });
  expect(res.status).toBe(201);
  return res.data.default_billing_account_id;
}
function put(currency: string, limit: string, debtPolicy = "APPLY_AND_FREEZE", dryRun = false) {
  return h.adminApi("PUT", "/admin/v1/finance/credit-policy/defaults/" + currency, admin, {
    default_credit_limit_atoms: limit,
    debt_policy: debtPolicy,
    reason: "Adjust default",
    dry_run: dryRun,
  });
}
function wallet(id: string) {
  return h.adminApi("GET", "/admin/v1/finance/billing-accounts/" + id + "/wallet", admin);
}
function interceptWrite(afterCommit: boolean) {
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (init?.method !== "POST" || !url.endsWith("/credit-policy")) return forward();
    if (afterCommit) {
      const res = await forward();
      if (!res.ok) return res;
      await res.body?.cancel();
    }
    return new Response("unavailable", { status: 503 });
  });
}
test.each([
  ["CAD", true],
  ["AUD", false],
] as const)(
  "personal zero survives a lost write response and a later %s default",
  async (currency, afterCommit) => {
    const id = await account(currency);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(id);
    expect((await put(currency, "100")).status).toBe(200);
    const change = () =>
      h.adminApi("POST", "/admin/v1/finance/billing-accounts/" + id + "/credit-policy", admin, {
        expected_version: "1",
        credit_limit_mode: "CUSTOM",
        credit_limit_atoms: "0",
      });
    interceptWrite(afterCommit);
    try {
      expect((await change()).status).toBeGreaterThanOrEqual(500);
    } finally {
      h.setGatewayInterceptor(null);
    }
    const preview = await put(currency, "200", "APPLY_AND_FREEZE", true);
    expect(preview.data).toMatchObject({
      conflict_count: 0,
      items: [{ next_credit_limit_atoms: "0" }],
    });
    expect((await wallet(id)).data.credit_policy_version).toBe(afterCommit ? "2" : "1");
    if (!afterCommit) await h.consoleRuntime.sync.reconcilePending();
    expect((await change()).status).toBe(200);
    expect((await put(currency, "200")).status).toBe(200);
    expect((await wallet(id)).data).toMatchObject({
      credit_policy_version: "2",
      credit_limit_atoms: "0",
      credit_limit_mode: "CUSTOM",
      credit_sync_status: "SYNCED",
    });
  },
);
test.each([
  ["NOK", "PIN_INDEBTED_AS_CUSTOM", "APPLY_AND_FREEZE", "50", "INHERIT"],
  ["DKK", "APPLY_AND_FREEZE", "PIN_INDEBTED_AS_CUSTOM", "100", "CUSTOM"],
])(
  "queued %s defaults always use the debt rule of the applied revision",
  async (currency, first, second, limit, mode) => {
    const id = await account(currency!);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(id);
    await put(currency!, "100");
    expect(
      (
        await h.adminApi(
          "POST",
          "/admin/v1/finance/billing-accounts/" + id + "/adjustments",
          admin,
          {
            delta_atoms: "-60",
            force_debt: true,
            reason: "Outstanding credit",
            external_ref: "debt",
          },
        )
      ).status,
    ).toBe(200);
    const saves: Promise<unknown>[] = [];
    await h.conDb.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(${LOCK_NS.billingAccount},hashtext(${id}))`;
      for (const [value, rule] of [
        ["80", first],
        ["50", second],
      ]) {
        saves.push(put(currency!, value!, rule));
        await waitFor(async () => {
          const [r] =
            await h.conDb`SELECT count(*)::int AS n FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND classid=${LOCK_NS.billingAccount}::oid AND objid=hashtext(${id})::oid`;
          return r.n === saves.length;
        });
      }
    });
    await Promise.all(saves);
    expect((await wallet(id)).data).toMatchObject({
      credit_limit_atoms: limit,
      credit_limit_mode: mode,
      freeze_reason: mode === "INHERIT" ? "DEBT_EXCEEDS_CREDIT_LIMIT" : null,
    });
  },
);
test.each([
  ["SEK", "0"],
  ["PLN", "30"],
])(
  "initial %s write lost before the default changes converges to the latest limit",
  async (currency, limit) => {
    const id = await account(currency!);
    await put(currency!, "100");
    interceptWrite(true);
    try {
      await expect(
        h.consoleRuntime.sync.admission.ensureBillingAccountSynced(id),
      ).rejects.toThrow();
    } finally {
      h.setGatewayInterceptor(null);
    }
    await put(currency!, limit!);
    await h.consoleRuntime.sync.reconcilePending();
    expect((await wallet(id)).data).toMatchObject({
      synced: true,
      credit_policy_version: "2",
      credit_limit_atoms: limit,
      credit_sync_status: "SYNCED",
    });
  },
);
test.each([
  ["TWD", true],
  ["HKD", false],
] as const)(
  "enterprise migration in %s waits for acknowledged zero credit",
  async (currency, personal) => {
    const id = await account(currency);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(id);
    await put(currency, "100");
    if (personal)
      expect(
        (
          await h.adminApi(
            "POST",
            "/admin/v1/finance/billing-accounts/" + id + "/credit-policy",
            admin,
            { expected_version: "1", credit_limit_atoms: "75", policy: "CASH_FIRST" },
          )
        ).status,
      ).toBe(200);
    const [row] = await h.conDb`SELECT org_id FROM public.billing_accounts WHERE id=${id}`;
    expect(
      (await h.adminApi("PATCH", "/admin/v1/orgs/" + row.org_id, admin, { status: "SUSPENDED" }))
        .status,
    ).toBe(200);
    const path = "/admin/v1/enterprise-migrations/" + row.org_id;
    const body = { operation_id: crypto.randomUUID(), reason: "Migrate suspended organization" };
    interceptWrite(false);
    try {
      expect((await h.adminApi("POST", path, admin, body)).status).toBe(202);
      expect((await h.adminApi("GET", path, admin)).data.status).toBe("SYNCING");
      expect(
        (await h.adminApi("PATCH", "/admin/v1/orgs/" + row.org_id, admin, { status: "ACTIVE" }))
          .status,
      ).toBe(409);
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect((await h.adminApi("POST", path, admin, body)).data.status).toBe("READY");
    expect((await wallet(id)).data).toMatchObject({
      credit_limit_mode: "INHERIT",
      credit_limit_atoms: "0",
      policy: personal ? "CASH_FIRST" : "GIFT_FIRST",
    });
  },
);
test.each([
  ["JPY", "0"],
  ["SGD", "75"],
])("external %s writes are visible on fully custom wallets", async (currency, amount) => {
  const id = await account(currency!);
  const path = "/admin/v1/finance/billing-accounts/" + id;
  expect(
    (
      await h.adminApi("POST", path + "/credit-policy", admin, {
        expected_version: "0",
        credit_limit_atoms: amount,
        policy: "CASH_FIRST",
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await h.gatewayInternalApi("POST", "/internal/v1/wallets/" + id + "/credit-policy", {
        currency,
        expected_version: "1",
        credit_limit_atoms: "99",
      })
    ).status,
  ).toBe(200);
  expect((await wallet(id)).data).toMatchObject({
    credit_sync_status: "CONFLICT",
    credit_limit_atoms: "99",
  });
  const batch = await h.adminApi("POST", "/admin/v1/finance/credit-policy/batch", admin, {
    scope: "BILLING_ACCOUNTS",
    billing_account_ids: [id],
    reason: "Preview drift",
    mode: "CUSTOM",
    credit_limit_atoms: "3",
    dry_run: true,
  });
  expect(batch.data).toMatchObject({ failed_count: 1, items: [{ ok: false }] });
  expect(
    await h.adminApi("POST", path + "/credit-policy", admin, {
      expected_version: "2",
      policy: "GIFT_FIRST",
    }),
  ).toMatchObject({ status: 409, data: { error: { code: "credit_policy_version_conflict" } } });
  expect((await wallet(id)).data).toMatchObject({
    credit_policy_version: "2",
    credit_limit_atoms: "99",
  });
  expect(
    (
      await h.adminApi("POST", path + "/credit-policy/reconcile", admin, {
        resolution: "ADOPT_GATEWAY_AS_CUSTOM",
      })
    ).status,
  ).toBe(200);
  expect((await wallet(id)).data).toMatchObject({
    credit_sync_status: "SYNCED",
    credit_limit_mode: "CUSTOM",
    credit_limit_atoms: "99",
  });
});
test("reserved credit crosses the freeze boundary but never qualifies a wallet for debt pinning", async () => {
  const currency = "CHF";
  const id = await account(currency);
  await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(id);
  await put(currency, "100");
  const catalog = createCatalogRepository(h.gwDb);
  const supplier = await catalog.upsertUpstreamAccount({ name: "reserved credit" });
  const channel = await catalog.upsertChannel({
    account_id: supplier.id,
    name: "hold",
    kind: "openai",
    base_url: "https://hold.invalid",
    secret_ciphertext: "test",
    rpm: 100,
    concurrency: 10,
  });
  const ledger = createLedgerEngine(h.gwDb, { enableLeases: false });
  await ledger.rechargeSupplier({
    account_id: supplier.id,
    currency: "USD",
    external_ref: "reserve",
    amount_atoms: "100",
  });
  await ledger.creditWallet({
    billing_account_id: id,
    currency,
    external_ref: "reserve-positive-cash",
    amount_atoms: "1",
    kind: "CASH",
  });
  const request = crypto.randomUUID();
  try {
    const hold = await ledger.acquireHold({
      request_id: request,
      attempt_id: crypto.randomUUID(),
      billing_account_id: id,
      currency,
      operation: "chat",
      model: "gpt-4o",
      idempotency_key: null,
      fingerprint: "",
      customer_atoms: "81",
      supplier_account_id: supplier.id,
      supplier_channel_id: channel.id,
      supplier_currency: "USD",
      supplier_atoms: "1",
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(hold).toMatchObject({ ok: true });
    for (const limit of ["79", "80", "81"]) {
      const preview = await put(currency, limit, "PIN_INDEBTED_AS_CUSTOM", true);
      expect(preview.data).toMatchObject({
        will_freeze_count: limit === "79" ? 1 : 0,
        items: [{ will_freeze: limit === "79", pin_eligible: false }],
      });
      const batch = await h.adminApi("POST", "/admin/v1/finance/credit-policy/batch", admin, {
        scope: "BILLING_ACCOUNTS",
        reason: "Preview credit reservation",
        mode: "CUSTOM",
        credit_limit_atoms: limit,
        billing_account_ids: [id],
        dry_run: true,
      });
      expect(batch.status).toBe(200);
      expect(batch.data.items).toMatchObject([{ will_freeze: limit === "79" }]);
    }
    await put(currency, "79", "PIN_INDEBTED_AS_CUSTOM");
    expect((await wallet(id)).data).toMatchObject({
      credit_limit_mode: "INHERIT",
      freeze_reason: "CREDIT_LIMIT_EXCEEDED",
    });
  } finally {
    await ledger.releaseHold(request);
    await ledger.drain();
  }
});

test.each([
  ["MXN", "0"],
  ["BRL", "71"],
] as const)(
  "a timed-out %s write committing between the retry read and CAS is confirmed once",
  async (currency, limit) => {
    const id = await account(currency);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(id);
    let original: (() => Promise<Response>) | undefined;
    let retriedStatus: number | undefined;
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method !== "POST" || !url.endsWith("/credit-policy")) return forward();
      if (!original) {
        original = forward;
        return new Response("connection timed out", { status: 503 });
      }
      const completed = await original();
      expect(completed.status).toBe(200);
      await completed.body?.cancel();
      const retry = await forward();
      retriedStatus = retry.status;
      return retry;
    });
    const change = () =>
      h.adminApi("POST", "/admin/v1/finance/billing-accounts/" + id + "/credit-policy", admin, {
        expected_version: "0",
        credit_limit_atoms: limit,
        policy: "CASH_FIRST",
      });
    try {
      expect((await change()).status).toBe(503);
      const retry = await change();
      expect(retriedStatus).toBe(409);
      expect(retry.status).toBe(200);
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect((await wallet(id)).data).toMatchObject({
      credit_policy_version: "1",
      credit_limit_atoms: limit,
      credit_sync_status: "SYNCED",
    });
    const [audit] =
      await h.conDb`SELECT count(*)::int AS n FROM public.console_audit_logs WHERE target_id=${id} AND action='admin.finance.credit_policy'`;
    expect(audit.n).toBe(1);
  },
);

test.each([
  ["HUF", "75"],
  ["CZK", "9007199254740993"],
] as const)(
  "an outstanding personal %s write cannot restore credit after enterprise cutover",
  async (currency, amount) => {
    const id = await account(currency);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(id);
    let deliver: (() => Promise<Response>) | undefined;
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method === "POST" && url.endsWith("/credit-policy")) {
        deliver = forward;
        return new Response("disconnected", { status: 503 });
      }
      return forward();
    });
    try {
      expect(
        (
          await h.adminApi(
            "POST",
            "/admin/v1/finance/billing-accounts/" + id + "/credit-policy",
            admin,
            { expected_version: "0", credit_limit_atoms: amount },
          )
        ).status,
      ).toBe(503);
    } finally {
      h.setGatewayInterceptor(null);
    }
    const [row] = await h.conDb`SELECT org_id FROM public.billing_accounts WHERE id=${id}`;
    expect(
      (await h.adminApi("PATCH", "/admin/v1/orgs/" + row.org_id, admin, { status: "SUSPENDED" }))
        .status,
    ).toBe(200);
    const migration = await h.adminApi(
      "POST",
      "/admin/v1/enterprise-migrations/" + row.org_id,
      admin,
      { operation_id: crypto.randomUUID(), reason: "Fence outstanding personal credit" },
    );
    expect(migration.data.status).toBe("READY");
    expect(deliver).toBeDefined();
    const late = await deliver!();
    try {
      expect(late.status).toBe(409);
    } finally {
      await late.body?.cancel();
    }
    expect((await wallet(id)).data).toMatchObject({
      credit_policy_version: "1",
      credit_limit_atoms: "0",
      credit_limit_mode: "INHERIT",
    });
  },
);

test("upgrading existing migrations queues only migrated enterprises for zero credit and preserves wallet policy overrides", () =>
  withLedgerDb(
    async (db) => {
      const user = crypto.randomUUID();
      await db`INSERT INTO public.users(id,email,password_hash,display_name) VALUES (${user},'upgrade@example.test','fixture','Migration owner')`;
      const ids: string[] = [];
      for (const kind of ["migrated_custom", "migrated_missing", "legacy_custom"]) {
        const org = crypto.randomUUID();
        const id = crypto.randomUUID();
        ids.push(id);
        const managed = kind !== "legacy_custom";
        await db`INSERT INTO public.organizations(id,slug,name,kind,owner_user_id) VALUES (${org},${kind},${kind},'ENTERPRISE',${user})`;
        await db`INSERT INTO public.billing_accounts(id,org_id,gateway_billing_account_id,name,enterprise_managed) VALUES (${id},${org},${id},${kind},${managed})`;
        if (managed)
          await db`INSERT INTO public.enterprise_legacy_migrations(org_id,operation_id,billing_account_id,actor_id,reason)
        VALUES (${org},${crypto.randomUUID()},${id},${user},'Legacy cutover')`;
        if (kind !== "migrated_missing")
          await db`INSERT INTO public.billing_account_credit_policies(billing_account_id,credit_limit_mode,custom_credit_limit_atoms,wallet_policy_mode,custom_wallet_policy,desired_revision,synced_revision,sync_status)
        VALUES (${id},'CUSTOM',87,'CUSTOM','CASH_FIRST',4,4,'SYNCED')`;
      }
      await migrateConsoleDb(db);
      await migrateConsoleDb(db);
      const rows = await db<
        { billing_account_id: string }[]
      >`SELECT billing_account_id,credit_limit_mode,custom_credit_limit_atoms::text AS amount,custom_wallet_policy,desired_revision,synced_revision,enterprise_reset_pending
      FROM public.billing_account_credit_policies`;
      expect(rows).toHaveLength(3);
      expect(rows.find((row) => row.billing_account_id === ids[0])).toMatchObject({
        credit_limit_mode: "INHERIT",
        amount: null,
        custom_wallet_policy: "CASH_FIRST",
        desired_revision: 5,
        synced_revision: 4,
        enterprise_reset_pending: true,
      });
      expect(rows.find((row) => row.billing_account_id === ids[1])).toMatchObject({
        credit_limit_mode: "INHERIT",
        amount: null,
        enterprise_reset_pending: true,
      });
      expect(rows.find((row) => row.billing_account_id === ids[2])).toMatchObject({
        credit_limit_mode: "CUSTOM",
        amount: "87",
        custom_wallet_policy: "CASH_FIRST",
        desired_revision: 4,
        synced_revision: 4,
        enterprise_reset_pending: false,
      });
    },
    async (db) => {
      const root = new URL("../../apps/console-api/src/db/migrate.ts", import.meta.url);
      await db`CREATE TABLE public.console_schema_migrations(version integer PRIMARY KEY,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())`;
      for (const migration of consoleManifest.migrations.filter((m) => m.version <= 2026120503)) {
        await db.unsafe(await Bun.file(new URL(migration.path, root)).text());
        await db`INSERT INTO public.console_schema_migrations(version,checksum) VALUES (${migration.version},${migration.checksum})`;
      }
    },
  ));

test.each([
  ["NZD", true],
  ["KRW", false],
] as const)(
  "retrying a batch after lost %s acknowledgement applies the account write once",
  async (currency, afterCommit) => {
    const id = await account(currency);
    await h.consoleRuntime.sync.admission.ensureBillingAccountSynced(id);
    const request = {
      scope: "BILLING_ACCOUNTS",
      billing_account_ids: [id],
      mode: "CUSTOM",
      credit_limit_atoms: "0",
      policy: "CASH_FIRST",
      reason: "Batch credit adjustment",
    };
    const change = () =>
      h.adminApi("POST", "/admin/v1/finance/credit-policy/batch", admin, request);
    interceptWrite(afterCommit);
    try {
      expect((await change()).data).toMatchObject({ failed_count: 1 });
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect((await change()).data).toMatchObject({ failed_count: 0 });
    expect((await wallet(id)).data).toMatchObject({
      credit_policy_version: "1",
      credit_limit_mode: "CUSTOM",
      policy: "CASH_FIRST",
    });
  },
);
