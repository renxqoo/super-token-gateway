import { localConsoleTokenEnvironment } from "../../scripts/local-internal-auth.ts";
import { SQL } from "bun";
import { expect, test } from "bun:test";
import {
  GATEWAY_CONSOLE_CONTRACT_PATH,
  GATEWAY_CONSOLE_CONTRACT_REVISION,
} from "@gateway/contracts";
import {
  CONSOLE_SCHEMA_VERSION,
  assertConsoleSchemaVersion,
  createConsoleDatabase,
  createConsoleRuntime,
  migrateConsoleDb,
} from "@gateway/console-api";
import {
  h,
  billingAccountId,
  customerAccess,
  adminAccess,
  channelId,
  customerPriceId,
  supplierPriceId,
} from "./console-sync-fixture.ts";
import { registerSyncFixture } from "./console-sync-fixture.ts";
import { registerCatalogInventoryCases } from "./console-catalog-inventory-cases.ts";
import { registerChannelBindingCases } from "./console-channel-binding-cases.ts";
import { registerCatalogRecoveryCases } from "./console-catalog-recovery-cases.ts";
import { registerPricingTemplatePropagationCases } from "./console-pricing-template-propagation-cases.ts";

registerSyncFixture();

test("adaptive model settings reconcile after failure and preserve an explicit disable until reset", async () => {
  const name = "adaptive-sync-gpt";
  const policy = {
    operations: ["chat"],
    mode: "observe",
    execution_policy: "protected",
    first_content_target_ms: 1200,
    supplier_reserve_limit: { currency: "USD", atoms: "300" },
  };
  const read = async () => {
    const [result] = await h.gwDb`
      SELECT adaptive_routing AS policy, source_revision AS revision FROM public.models WHERE name = ${name}
    `;
    return result;
  };
  const create = (adaptive: object) =>
    h.adminApi("POST", "/admin/v1/models", adminAccess, {
      name,
      display_name: "Adaptive sync",
      operations: ["chat"],
      adaptive_routing: adaptive,
    });
  const update = (adaptive?: object | false | null) =>
    h.adminApi(
      "PATCH",
      "/admin/v1/models/" + name,
      adminAccess,
      adaptive !== undefined ? { adaptive_routing: adaptive } : {},
    );
  const { execution_policy: _, ...incomplete } = policy;
  const rejected = await create(incomplete);
  expect(rejected.status).toBe(400);
  expect(rejected.data.error).toMatchObject({ code: "validation_error" });
  expect(await read()).toBeUndefined();
  expect((await create(policy)).status).toBe(201);
  expect(await read()).toEqual({ policy, revision: 1 });
  expect((await update()).status).toBe(200);
  expect(await read()).toEqual({ policy, revision: 2 });
  const active = { ...policy, mode: "active", execution_policy: "route" };
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/models")
      return new Response("unavailable", { status: 503 });
    return forward();
  });
  try {
    expect((await update(active)).status).toBe(503);
    expect(await read()).toEqual({ policy, revision: 2 });
  } finally {
    h.setGatewayInterceptor(null);
  }
  expect(await h.consoleRuntime.sync.reconcilePending()).toMatchObject({ failed: 0 });
  expect(await read()).toEqual({ policy: active, revision: 3 });
  expect((await update(false)).status).toBe(200);
  expect(await read()).toEqual({ policy: false, revision: 4 });
  expect(
    await h.conDb`SELECT adaptive_routing AS policy FROM model_catalog WHERE name = ${name}`,
  ).toEqual([{ policy: false }]);
  expect((await update()).status).toBe(200);
  expect(await read()).toEqual({ policy: false, revision: 5 });
  expect((await update(null)).status).toBe(200);
  expect(await read()).toEqual({ policy: null, revision: 6 });
});

test.each([2, 3])(
  "reconcile with %i connections completes without waiting for its own connection",
  async (connections) => {
    const db = createConsoleDatabase(h.conDbUrl, connections);
    const runtime = createConsoleRuntime({ config: h.consoleConfig, db });
    const id = crypto.randomUUID();
    const name = "Small pool recovery " + connections;
    await h.conDb`
    INSERT INTO public.upstream_accounts (id, name, pending_name, sync_status)
    VALUES (${id}, ${name}, ${name}, 'PENDING')
  `;
    const work = runtime.sync.reconcilePending();
    try {
      const result = await Promise.race([work, Bun.sleep(1500).then(() => null)]);
      expect(result).toEqual({ synced: 1, failed: 0 });
      const rows = await h.gwDb`SELECT name FROM public.upstream_accounts WHERE id = ${id}`;
      expect(rows[0]?.name).toBe(name);
    } finally {
      await db.close({ timeout: 0 });
      await work.catch(() => undefined);
      await h.conDb`DELETE FROM public.upstream_accounts WHERE id = ${id}`;
    }
  },
);

test.each(["on", "off"])(
  "Console liveness survives read-only=%s and readiness requires writes",
  async (readOnly) => {
    const db = new SQL(h.conDbUrl, { connection: { default_transaction_read_only: readOnly } });
    try {
      const runtime = createConsoleRuntime({ config: h.consoleConfig, db });
      expect((await runtime.fetchClient(new Request("http://console.test/livez"))).status).toBe(
        200,
      );
      expect((await runtime.fetchClient(new Request("http://console.test/readyz"))).status).toBe(
        readOnly === "on" ? 503 : 200,
      );
    } finally {
      await db.close();
    }
  },
);

test.each([
  [
    "missing route",
    () => new Response("404 Not Found", { status: 404 }),
    "gateway_incompatible_api",
  ],
  ["missing revision", () => Response.json({}), "gateway_incompatible_api"],
  [
    "older revision",
    () => Response.json({ console_contract_revision: GATEWAY_CONSOLE_CONTRACT_REVISION - 1 }),
    "gateway_incompatible_api",
  ],
  [
    "newer revision",
    () => Response.json({ console_contract_revision: GATEWAY_CONSOLE_CONTRACT_REVISION + 1 }),
    "gateway_incompatible_api",
  ],
  ["unavailable", () => new Response("unavailable", { status: 503 }), "gateway_unavailable"],
] as const)(
  "symptom: Console reports ready when the Gateway contract probe returns %s",
  async (_condition, response, status) => {
    const readiness = () => h.clientApi("GET", "/readyz");
    expect(await readiness()).toMatchObject({ status: 200, data: { status: "ready" } });
    h.setGatewayInterceptor(async (url, _init, forward) =>
      new URL(url).pathname === "/internal/v1/console-contract" ? response() : forward(),
    );
    try {
      expect(await readiness()).toMatchObject({ status: 503, data: { status } });
      expect(await h.clientApi("GET", "/livez")).toMatchObject({ status: 200 });
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect(await readiness()).toMatchObject({ status: 200, data: { status: "ready" } });
  },
);

test("symptom: Console starts against a Gateway that lacks the current internal API", async () => {
  let incompatible = true;
  const runtime = createConsoleRuntime({
    config: h.consoleConfig,
    db: h.conDb,
    async gatewayFetch(input, init) {
      if (incompatible && new URL(String(input)).pathname === "/internal/v1/console-contract") {
        return new Response("404 Not Found", { status: 404 });
      }
      return fetch(input, init);
    },
  });
  try {
    await expect(runtime.start()).rejects.toMatchObject({ code: "gateway_incompatible_api" });
    incompatible = false;
    await runtime.start();
    expect((await runtime.fetchAdmin(new Request("http://console.test/readyz"))).status).toBe(200);
  } finally {
    await runtime.close();
  }
});

test("Console initializes an empty database and rejects an incompatible target", async () => {
  const databaseName = "stg_console_fresh_" + crypto.randomUUID().replaceAll("-", "");
  const url = new URL(h.conDbUrl);
  url.pathname = "/postgres";
  const manager = new SQL(url.toString(), { max: 1 });
  url.pathname = "/" + databaseName;
  const db = createConsoleDatabase(url.toString(), 2);
  try {
    await manager.unsafe("CREATE DATABASE " + databaseName);
    await db.unsafe("CREATE SCHEMA existing_data");
    await expect(migrateConsoleDb(db)).rejects.toThrow(/nonempty database/);
    expect(
      await db.unsafe("SELECT nspname FROM pg_namespace WHERE nspname = 'existing_data'"),
    ).toEqual([{ nspname: "existing_data" }]);
    await db.unsafe("DROP SCHEMA existing_data");
    expect(await migrateConsoleDb(db)).toBe(CONSOLE_SCHEMA_VERSION);
    expect(await migrateConsoleDb(db)).toBe(CONSOLE_SCHEMA_VERSION);
    expect(await assertConsoleSchemaVersion(db)).toBe(CONSOLE_SCHEMA_VERSION);
    await db`UPDATE public.console_schema_migrations SET checksum = 'tampered'
      WHERE version = ${CONSOLE_SCHEMA_VERSION}`;
    await expect(migrateConsoleDb(db)).rejects.toThrow(/checksum mismatch/);
  } finally {
    await db.close({ timeout: 0 });
    await manager.unsafe("DROP DATABASE IF EXISTS " + databaseName);
    await manager.close();
  }
});

test.each([
  ["SIGINT", "ready"],
  ["SIGTERM", "ready"],
  ["SIGTERM", "inflight"],
] as const)("Console %s shuts down cleanly at %s", async (signal, stage) => {
  if (stage === "inflight") {
    const configured = await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
      model_name: "sync-gpt",
      upstream_model: "shutdown",
      channel_id: channelId,
      operation_allowlist: ["chat"],
      billing_price_id: customerPriceId,
      cost_version_id: supplierPriceId,
    });
    expect(configured.status).toBe(201);
  }
  const started = Promise.withResolvers<string>();
  const releaseGateway = Promise.withResolvers<Response>();
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === GATEWAY_CONSOLE_CONTRACT_PATH)
        return Response.json({ console_contract_revision: GATEWAY_CONSOLE_CONTRACT_REVISION });
      started.resolve(pathname);
      return releaseGateway.promise;
    },
  });
  const child = Bun.spawn([process.execPath, "--no-env-file", "apps/console-api/src/main.ts"], {
    stdout: "pipe",
    stderr: "inherit",
    env: {
      CONSOLE_DATABASE_URL: h.conDbUrl,
      CONSOLE_HOST: "127.0.0.1",
      CONSOLE_PORT: "0",
      CONSOLE_ADMIN_PORT: "0",
      CONSOLE_RECONCILE_INTERVAL_MS: "0",
      CONSOLE_ALERT_DELIVERY_INTERVAL_MS: "0",
      GATEWAY_INTERNAL_URL: upstream.url.toString(),
      ...localConsoleTokenEnvironment(h.adminToken),
      OUTBOX_WEBHOOK_TOKEN: h.outboxToken,
    },
  });
  const reader = child.stdout.getReader();
  let pending: Promise<unknown> | undefined;
  try {
    const { value } = await reader.read();
    const { client_port } = JSON.parse(new TextDecoder().decode(value)) as { client_port: number };
    if (stage === "inflight") {
      pending = fetch(
        `http://127.0.0.1:${client_port}/api/v1/models/sync-gpt?billing_account_id=${billingAccountId}`,
        {
          headers: { authorization: `Bearer ${customerAccess}` },
        },
      )
        .then((response) => response.body?.cancel())
        .catch(() => undefined);
      const path = await Promise.race([started.promise, pending.then(() => null)]);
      if (!path) throw new Error("Console request ended before reaching Gateway");
      expect(["/internal/v1/pricing/point-quotes", "/internal/v1/pricing-overrides"]).toContain(
        path,
      );
    }
    child.kill(signal);
    expect(await Promise.race([child.exited, Bun.sleep(6500).then(() => null)])).toBe(0);
  } finally {
    releaseGateway.resolve(Response.json({ items: [] }));
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
    await pending;
    await reader.cancel();
    await upstream.stop(true);
  }
});

test("reconcile retains a disabled account and retries an explicit state update after Gateway recovers", async () => {
  const blockAccountWrites = () =>
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/upstream-accounts") {
        return new Response("unavailable", { status: 503 });
      }
      return forward();
    });
  blockAccountWrites();
  try {
    const create = await h.adminApi("POST", "/admin/v1/upstream-accounts", adminAccess, {
      name: "Recover Disabled Account",
      state: "DISABLED",
    });
    expect(create.status).toBe(503);
  } finally {
    h.setGatewayInterceptor(null);
  }
  await h.consoleRuntime.sync.reconcilePending();
  const [remote] =
    await h.gwDb`SELECT id, state FROM public.upstream_accounts WHERE name = 'Recover Disabled Account'`;
  expect(remote?.state).toBe("DISABLED");

  blockAccountWrites();
  try {
    const patch = await h.adminApi(
      "PATCH",
      `/admin/v1/upstream-accounts/${remote!.id}`,
      adminAccess,
      {
        state: "ACTIVE",
        expected_state: "DISABLED",
      },
    );
    expect(patch.status).toBe(503);
  } finally {
    h.setGatewayInterceptor(null);
  }
  await h.consoleRuntime.sync.reconcilePending();
  const [restored] =
    await h.gwDb`SELECT state FROM public.upstream_accounts WHERE id = ${remote!.id}`;
  expect(restored?.state).toBe("ACTIVE");
});

test("API key expires_at serializes UTC ISO cleanly across create, patch, and revoke", async () => {
  const created = await h.clientApi<{ id: string; expiresAt: string; syncStatus: string }>(
    "POST",
    `/api/v1/billing-accounts/${billingAccountId}/api-keys`,
    customerAccess,
    {
      name: "expiring-key",
      expires_at: "2030-06-15T12:30:00+08:00",
    },
  );
  expect(created.status).toBe(201);
  expect(created.data.syncStatus).toBe("SYNCED");
  expect(created.data.expiresAt).toBe("2030-06-15T04:30:00.000Z");

  const updated = await h.clientApi<{ expiresAt: string; syncStatus: string }>(
    "PATCH",
    `/api/v1/billing-accounts/${billingAccountId}/api-keys/${created.data.id}`,
    customerAccess,
    { expires_at: "2031-01-01T00:00:00.000Z" },
  );
  expect(updated.status).toBe(200);
  expect(updated.data.syncStatus).toBe("SYNCED");
  expect(updated.data.expiresAt).toBe("2031-01-01T00:00:00.000Z");

  const revoked = await h.clientApi(
    "DELETE",
    `/api/v1/billing-accounts/${billingAccountId}/api-keys/${created.data.id}`,
    customerAccess,
  );
  expect(revoked.status).toBe(200);
});

test.each([
  { enabled: false, callers: 2 },
  { enabled: true, callers: 2 },
  { enabled: false, callers: 3 },
  { enabled: true, callers: 3 },
])(
  "$callers concurrent API key rotations preserve enabled=$enabled on the only surviving successor",
  async ({ enabled, callers }) => {
    const path = `/api/v1/billing-accounts/${billingAccountId}/api-keys`;
    const created = await h.clientApi<{ id: string }>("POST", path, customerAccess, {
      name: "Rotation once",
    });
    expect(created.status).toBe(201);
    const original = `${path}/${created.data.id}`;
    expect((await h.clientApi("PATCH", original, customerAccess, { enabled })).status).toBe(200);
    const results = await Promise.all(
      Array.from({ length: callers }, () =>
        h.clientApi("POST", `${original}/rotate`, customerAccess),
      ),
    );
    const accepted = results.filter((result) => result.status === 201);
    expect(accepted).toHaveLength(1);
    for (const rejected of results.filter((result) => result.status !== 201)) {
      expect(rejected.status).toBe(409);
      expect(["key_revoked", "key_changed"]).toContain(
        (rejected.data.error as { code: string }).code,
      );
    }
    const issued = accepted[0]!.data;
    expect(issued).toMatchObject({ enabled, rotated_from: created.data.id });
    await h.consoleRuntime.sync.reconcilePending();
    expect(
      await h.conDb`SELECT id, enabled FROM public.api_key_records
    WHERE rotated_from_key_id = ${created.data.id} AND revoked_at IS NULL`,
    ).toEqual([{ id: issued.id, enabled }]);
    expect(
      await h.gwDb`SELECT enabled FROM public.api_keys WHERE id = ${String(issued.id)}`,
    ).toEqual([{ enabled }]);
  },
);

test("a rejected key update preserves a concurrent revocation for reconciliation", async () => {
  const keys = `/api/v1/billing-accounts/${billingAccountId}/api-keys`;
  const key = await h.clientApi<{ id: string }>("POST", keys, customerAccess, {
    name: "Revocation recovery",
  });
  expect(key.status).toBe(201);
  const path = `${keys}/${key.data.id}`;
  const patchStarted = Promise.withResolvers<void>();
  const releasePatch = Promise.withResolvers<Response>();
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/api-keys") {
      const body = JSON.parse(String(init.body)) as { id: string; enabled: boolean };
      if (body.id === key.data.id && body.enabled === false)
        return new Response("unavailable", { status: 503 });
      if (body.id === key.data.id) {
        patchStarted.resolve();
        return releasePatch.promise;
      }
    }
    return forward();
  });
  const update = h.clientApi("PATCH", path, customerAccess, { name: "Rejected rename" });
  let revoke: ReturnType<typeof h.clientApi> | undefined;
  try {
    await patchStarted.promise;
    revoke = h.clientApi("DELETE", path, customerAccess);
    let pendingRevision = 0;
    for (let check = 0; check < 100; check++) {
      const [row] =
        await h.conDb`SELECT desired_revision FROM public.api_key_records WHERE id = ${key.data.id} AND revoked_at IS NOT NULL`;
      if (row) {
        pendingRevision = row.desired_revision;
        break;
      }
      await Bun.sleep(10);
    }
    expect(pendingRevision).toBe(3);
    releasePatch.resolve(new Response("invalid", { status: 400 }));
    expect((await update).status).toBe(400);
    expect((await revoke).status).toBe(503);
    const [record] =
      await h.conDb`SELECT desired_revision, enabled FROM public.api_key_records WHERE id = ${key.data.id}`;
    expect(record).toEqual({ desired_revision: pendingRevision, enabled: false });
  } finally {
    releasePatch.resolve(new Response("invalid", { status: 400 }));
    await Promise.allSettled([update, revoke]);
    h.setGatewayInterceptor(null);
  }
  await h.consoleRuntime.sync.reconcilePending();
  const [remote] = await h.gwDb`SELECT enabled FROM public.api_keys WHERE id = ${key.data.id}`;
  expect(remote?.enabled).toBe(false);
});

registerCatalogRecoveryCases();
registerPricingTemplatePropagationCases();
registerChannelBindingCases();
registerCatalogInventoryCases();
