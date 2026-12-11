import { expect, test } from "bun:test";
import {
  createConsoleDatabase,
  createConsoleRuntime,
  migrateConsoleDb,
} from "@gateway/console-api";
import {
  h,
  adminAccess,
  channelId,
  customerPriceId,
  supplierPriceId,
  billingAccountId,
  customerAccess,
  accountId,
} from "./console-sync-fixture.ts";

export function registerCatalogRecoveryCases() {
  test.each([
    {
      name: "ordered bounds",
      policy: { parameter_ranges: { temperature: { minimum: 1, maximum: 1 } } },
      invalidPolicy: { parameter_ranges: { temperature: { minimum: 2, maximum: 1 } } },
    },
    {
      name: "nested enumerations",
      policy: { upstream: { messages: { parameter_values: { "thinking.type": ["adaptive"] } } } },
      invalidPolicy: { upstream: { messages: { parameter_values: { "thinking.type": [] } } } },
    },
    {
      name: "wildcard paths",
      policy: { blocked_parameters: ["tools.*.function.strict"] },
      invalidPolicy: { blocked_parameters: ["tools..function.strict"] },
    },
  ])(
    "symptom: Console and Gateway accept malformed route policies for $name",
    async ({ name, policy, invalidPolicy }) => {
      const route = {
        model_name: "sync-gpt",
        channel_id: channelId,
        upstream_model: `sync-policy-${name.replaceAll(" ", "-")}`,
        operation_allowlist: ["chat"],
        billing_price_id: customerPriceId,
        cost_version_id: supplierPriceId,
        enabled: false,
      };
      const validationFailure = { status: 400, data: { error: { code: "validation_error" } } };
      const create = (request_policy: unknown) =>
        h.adminApi<{ id: string }>("POST", "/admin/v1/routes", adminAccess, {
          ...route,
          request_policy,
        });
      expect(await create(invalidPolicy)).toMatchObject(validationFailure);
      const created = await create(policy);
      expect(created.status).toBe(201);
      const id = created.data.id;
      const patch = (request_policy: unknown) =>
        h.adminApi("PATCH", `/admin/v1/routes/${id}`, adminAccess, { request_policy });
      expect(await patch(policy)).toMatchObject({
        status: 200,
        data: { requestPolicy: policy, syncStatus: "SYNCED" },
      });
      const write = (request_policy: unknown) =>
        h.gatewayInternalApi("PUT", "/internal/v1/routes", { ...route, id, request_policy });
      expect((await write(policy)).status).toBe(200);
      expect(await write(invalidPolicy)).toMatchObject(validationFailure);
      expect(await patch(invalidPolicy)).toMatchObject(validationFailure);
      const listed = await h.adminApi<{
        items: { upstreamModel: string; requestPolicy: unknown }[];
      }>("GET", "/admin/v1/routes", adminAccess);
      expect(listed.status).toBe(200);
      expect(
        listed.data.items.filter((item) => item.upstreamModel === route.upstream_model),
      ).toMatchObject([{ requestPolicy: policy }]);
      expect(
        await h.gwDb`SELECT request_policy FROM public.routes WHERE upstream_model = ${route.upstream_model}`,
      ).toEqual([{ request_policy: policy }]);
    },
  );

  test.each([
    {
      name: "rejected model edit before weight",
      initial: { upstream_model: "sync-gpt-v2" },
      success: { weight: 19 },
      rejectFirst: true,
    },
    {
      name: "rejected priority before explicit zero and false",
      initial: { enabled: true },
      success: { priority: 0, enabled: false },
      rejectFirst: true,
    },
    {
      name: "accepted retry policy before rejected replacement",
      initial: { weight: 3 },
      success: { retry_policy: { max_attempts: 1 }, priority: 43 },
      rejectFirst: false,
    },
  ])(
    "route PATCH preserves unsubmitted fields across $name",
    async ({ initial, success, rejectFirst }) => {
      const original = {
        upstream_model: "sync-gpt-v1",
        priority: 17,
        weight: 7,
        enabled: false,
        retry_policy: { max_attempts: 2 },
      };
      const route = await h.adminApi<{ id: string }>("POST", "/admin/v1/routes", adminAccess, {
        model_name: "sync-gpt",
        channel_id: channelId,
        operation_allowlist: ["chat"],
        billing_price_id: customerPriceId,
        cost_version_id: supplierPriceId,
        ...original,
      });
      expect(route.status).toBe(201);
      const id = route.data.id;
      const patch = (body: object) =>
        h.adminApi("PATCH", `/admin/v1/routes/${id}`, adminAccess, body);
      const checkRoute = async (expected: typeof original) => {
        const listed = await h.adminApi<{ items: { id: string }[] }>(
          "GET",
          "/admin/v1/routes",
          adminAccess,
        );
        expect(listed.status).toBe(200);
        expect(listed.data.items.find((item) => item.id === id)).toMatchObject({
          modelName: "sync-gpt",
          upstreamModel: expected.upstream_model,
          priority: expected.priority,
          weight: expected.weight,
          enabled: expected.enabled,
          retryPolicy: expected.retry_policy,
          syncStatus: "SYNCED",
        });
        expect(
          await h.gwDb`SELECT upstream_model, priority, weight, enabled, retry_policy
        FROM public.routes WHERE id = ${id} AND model_name = 'sync-gpt'`,
        ).toEqual([expected]);
      };
      expect(await patch({ model_name: "other-model" })).toMatchObject({
        status: 400,
        data: { error: { code: "validation_error" } },
      });
      expect((await patch(initial)).status).toBe(200);
      await checkRoute({ ...original, ...initial });

      const rejecting = {
        upstream_model: "rejected-upstream",
        priority: 97,
        retry_policy: { max_attempts: 3 },
      };
      const arrived = Promise.withResolvers<void>(),
        resume = Promise.withResolvers<void>();
      let firstWrite = true;
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/routes") {
          const body = JSON.parse(String(init.body)) as { id: string; upstream_model: string };
          if (body.id === id) {
            if (firstWrite) {
              firstWrite = false;
              arrived.resolve();
              await resume.promise;
            }
            if (body.upstream_model === rejecting.upstream_model)
              return Response.json(
                { error: { code: "validation_error", message: "fixture route rejected" } },
                { status: 400 },
              );
          }
        }
        return forward();
      });
      const first = patch(rejectFirst ? rejecting : success);
      let second: ReturnType<typeof patch> | undefined;
      try {
        await Promise.race([
          arrived.promise,
          first.then(() => {
            throw new Error("First PATCH completed before Gateway synchronization");
          }),
        ]);
        second = patch(rejectFirst ? success : rejecting);
        const deadline = performance.now() + 2000;
        let blocked = false;
        do {
          const [row] = await h.conDb`SELECT EXISTS(SELECT 1 FROM pg_locks
          WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
          AND locktype='advisory' AND objid = hashtext(${id})::oid
          AND NOT granted AND cardinality(pg_blocking_pids(pid)) > 0) AS waiting`;
          blocked = row?.waiting === true;
          if (!blocked) await Bun.sleep(5);
        } while (!blocked && performance.now() < deadline);
        expect(blocked).toBe(true);
        resume.resolve();
        const rejected = await (rejectFirst ? first : second);
        expect(rejected).toMatchObject({
          status: 400,
          data: { error: { code: "validation_error" } },
        });
        expect((await (rejectFirst ? second : first)).status).toBe(200);
        await checkRoute({ ...original, ...initial, ...success });
      } finally {
        resume.resolve();
        await Promise.allSettled([first, second]);
        h.setGatewayInterceptor(null);
      }
    },
  );

  test.each(["before_gateway_write", "after_gateway_write"])(
    "property: customer group changes and clears reconcile after %s",
    async (failurePoint) => {
      const patch = (customer_group_id: string | null) =>
        h.adminApi("PATCH", `/admin/v1/billing-accounts/${billingAccountId}`, adminAccess, {
          customer_group_id,
        });
      const [account] = await h.conDb`SELECT gateway_billing_account_id
        FROM public.billing_accounts WHERE id = ${billingAccountId}`;
      const gatewayId = String(account?.gateway_billing_account_id);
      const gatewayGroup = async () =>
        (
          await h.gwDb`SELECT customer_group_id FROM public.billing_accounts WHERE id = ${gatewayId}`
        )[0]?.customer_group_id;
      const path = `/internal/v1/billing-accounts/${gatewayId}/customer-group`;
      try {
        for (const group of ["vip-review", null]) {
          h.setGatewayInterceptor(async (url, init, forward) => {
            if (new URL(url).pathname !== path) return forward();
            if (failurePoint === "after_gateway_write") expect((await forward()).ok).toBe(true);
            throw new Error("Lost customer group confirmation");
          });
          expect((await patch(group)).status).toBe(502);
          h.setGatewayInterceptor(null);
          const [pending] = await h.conDb`SELECT sync_status, desired_revision, synced_revision
            FROM public.billing_accounts WHERE id = ${billingAccountId}`;
          expect(pending?.sync_status).toBe("FAILED");
          expect(Number(pending?.desired_revision)).toBeGreaterThan(
            Number(pending?.synced_revision),
          );
          expect(await h.consoleRuntime.sync.reconcilePending()).toMatchObject({ failed: 0 });
          expect(await gatewayGroup()).toBe(group);
          const [applied] = await h.conDb`SELECT sync_status, desired_revision, synced_revision
            FROM public.billing_accounts WHERE id = ${billingAccountId}`;
          expect(applied?.sync_status).toBe("SYNCED");
          expect(applied?.synced_revision).toBe(applied?.desired_revision);
          expect(
            await h.gatewayInternalApi("PUT", path, {
              customer_group_id: "outdated",
              source_revision: Number(applied?.desired_revision) - 1,
            }),
          ).toMatchObject({ status: 409, data: { error: { code: "stale_revision" } } });
          expect(await gatewayGroup()).toBe(group);
        }
      } finally {
        h.setGatewayInterceptor(null);
        await patch(null);
      }
    },
  );

  test("Gateway rejects stale source_revision writes without overwriting newer state", async () => {
    const upd = await h.clientApi(
      "PATCH",
      `/api/v1/billing-accounts/${billingAccountId}`,
      customerAccess,
      {
        name: "Fresh BillingAccount Name",
      },
    );
    expect(upd.status).toBe(200);

    const gwRow = await h.gwDb<{ name: string; source_revision: number }[]>`
    SELECT name, source_revision FROM public.billing_accounts WHERE id = ${billingAccountId}::uuid
  `;
    expect(gwRow[0]?.name).toBe("Fresh BillingAccount Name");
    const currentRev = gwRow[0]!.source_revision;
    expect(currentRev).toBeGreaterThanOrEqual(2);

    const staleReplay = await h.gatewayInternalApi("PUT", "/internal/v1/billing-accounts", {
      id: billingAccountId,
      name: "Stale Overwrite Attempt",
      currency: "USD",
      rpm: 100,
      tpm: 100000,
      concurrency: 10,
      enabled: true,
      source_revision: currentRev - 1,
    });
    expect(staleReplay.status).toBe(409);

    const afterRow = await h.gwDb<{ name: string; source_revision: number }[]>`
    SELECT name, source_revision FROM public.billing_accounts WHERE id = ${billingAccountId}::uuid
  `;
    expect(afterRow[0]?.name).toBe("Fresh BillingAccount Name");
    expect(afterRow[0]?.source_revision).toBe(currentRev);
  });

  test.each(["before", "after"] as const)(
    "pricing template converges when the price write fails %s commit and subsequent edits use a new UUID",
    async (when) => {
      const name = `lost-response-tpl-${when}`;
      let dropOnce = true;
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (
          dropOnce &&
          init?.method === "POST" &&
          new URL(url).pathname === "/internal/v1/prices"
        ) {
          dropOnce = false;
          if (when === "after") await (await forward()).body?.cancel();
          return new Response("gateway unavailable", { status: 503 });
        }
        return forward();
      });

      const created = await h.adminApi("POST", "/admin/v1/pricing-templates", adminAccess, {
        name,
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "15", denominator: "1" },
          output_tokens: { numerator: "30", denominator: "1" },
        },
        ceilings: { input_tokens: "10000", output_tokens: "1000" },
      });
      h.setGatewayInterceptor(null);

      expect(created.status).toBe(503);

      const beforeRecList = await h.adminApi<{
        items: {
          id: string;
          name: string;
          syncStatus: string;
          currentPriceVersionId: string | null;
          pendingPriceVersionId: string | null;
        }[];
      }>("GET", "/admin/v1/pricing-templates", adminAccess);
      const failedTpl = beforeRecList.data.items.find((t) => t.name === name);
      expect(failedTpl).toBeDefined();
      expect(failedTpl!.syncStatus).toBe("FAILED");
      expect(failedTpl!.currentPriceVersionId).toBeNull();
      const frozenUuid = failedTpl!.pendingPriceVersionId;
      expect(frozenUuid).toBeTruthy();

      const stored = () =>
        h.gwDb`SELECT rates->'input_tokens'->>'numerator' AS rate FROM public.price_versions WHERE id = ${frozenUuid}::uuid`;
      expect(await stored()).toEqual(when === "after" ? [{ rate: "15" }] : []);
      for (let attempt = 0; attempt < 2; attempt++) {
        const rec = await h.adminApi("POST", "/admin/v1/sync/reconcile", adminAccess);
        expect(rec.status).toBe(200);
        expect(await stored()).toEqual([{ rate: "15" }]);
      }

      const conflictDifferentRates = await h.gatewayInternalApi("POST", "/internal/v1/prices", {
        id: frozenUuid,
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: {
          input_tokens: { numerator: "99", denominator: "1" },
          output_tokens: { numerator: "99", denominator: "1" },
        },
        ceilings: { input_tokens: "10000", output_tokens: "1000" },
      });
      expect(conflictDifferentRates.status).toBe(409);

      const list = await h.adminApi<{
        items: { id: string; syncStatus: string; currentPriceVersionId: string | null }[];
      }>("GET", "/admin/v1/pricing-templates", adminAccess);
      const recovered = list.data.items.find((t) => t.id === failedTpl!.id);
      expect(recovered?.syncStatus).toBe("SYNCED");
      expect(recovered?.currentPriceVersionId).toBe(frozenUuid);

      const edited = await h.adminApi<{
        syncStatus: string;
        currentPriceVersionId: string;
      }>("PATCH", `/admin/v1/pricing-templates/${failedTpl!.id}`, adminAccess, {
        rates: {
          input_tokens: { numerator: "25", denominator: "1" },
          output_tokens: { numerator: "50", denominator: "1" },
        },
      });
      expect(edited.status).toBe(200);
      expect(edited.data.syncStatus).toBe("SYNCED");
      expect(edited.data.currentPriceVersionId).not.toBe(frozenUuid);
      expect(await stored()).toEqual([{ rate: "15" }]);
      expect(
        await h.gwDb`SELECT rates->'input_tokens'->>'numerator' AS rate FROM public.price_versions WHERE id = ${edited.data.currentPriceVersionId}::uuid`,
      ).toEqual([{ rate: "25" }]);
    },
  );

  test.each([
    { issue: "before", deferRevocation: false },
    { issue: "after", deferRevocation: false },
    { issue: "before", deferRevocation: true },
    { issue: "after", deferRevocation: true },
  ])(
    "two-phase API key rotation recovers from a lost response $issue issue with deferred revocation $deferRevocation",
    async ({ issue, deferRevocation }) => {
      expect(
        (
          await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
            model_name: "sync-gpt",
            channel_id: channelId,
            upstream_model: "rotation-check",
            operation_allowlist: ["chat"],
            billing_price_id: customerPriceId,
            cost_version_id: supplierPriceId,
          })
        ).status,
      ).toBe(201);
      const path = `/api/v1/billing-accounts/${billingAccountId}/api-keys`;
      const old = await h.clientApi<{ id: string; key: string }>("POST", path, customerAccess, {
        name: "rotation recovery",
      });
      expect(old.status).toBe(201);
      const rotate = () =>
        h.clientApi<{
          id: string;
          key: string;
          rotatedFromKeyId: string;
          old_key_revoke_pending: boolean;
        }>("POST", `${path}/${old.data.id}/rotate`, customerAccess);
      const chatStatus = async (token: string) => {
        const res = await fetch(`${h.gatewayPublicUrl}/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            model: "sync-gpt",
            messages: [{ role: "user", content: "rotation check" }],
            max_tokens: 50,
          }),
        });
        await res.arrayBuffer();
        return res.status;
      };
      expect(await chatStatus(old.data.key)).toBe(200);

      let abandonedId: string | undefined;
      let deferOld = deferRevocation;
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/api-keys") {
          const body = JSON.parse(String(init.body)) as {
            id: string;
            rotated_from_key_id?: string;
            enabled: boolean;
          };
          if (body.rotated_from_key_id === old.data.id && abandonedId === undefined) {
            abandonedId = body.id;
            if (issue === "after") {
              const applied = await forward();
              await applied.body?.cancel();
              expect(applied.status).toBe(200);
            }
            return new Response("temporary upstream failure", { status: 503 });
          }
          if (body.id === old.data.id && !body.enabled && deferOld) {
            deferOld = false;
            return new Response("temporary revocation failure", { status: 503 });
          }
        }
        return forward();
      });
      try {
        const failed = await rotate();
        expect(failed.status).toBe(503);
        expect(failed.data).not.toHaveProperty("key");
        expect(typeof abandonedId).toBe("string");
        const issued = await h.gwDb`SELECT id FROM public.api_keys WHERE id = ${abandonedId!}`;
        expect(issued).toEqual(issue === "after" ? [{ id: abandonedId }] : []);
        for (let pass = 0; pass < 2; pass++) {
          expect(await h.consoleRuntime.sync.reconcilePending()).toMatchObject({ failed: 0 });
          expect(await chatStatus(old.data.key)).toBe(200);
        }
        expect(
          await h.gwDb`SELECT enabled FROM public.api_keys WHERE id = ${abandonedId!}`,
        ).toEqual([{ enabled: false }]);

        const next = await rotate();
        expect(next.status).toBe(201);
        expect(next.data.rotatedFromKeyId).toBe(old.data.id);
        expect(next.data.old_key_revoke_pending).toBe(deferRevocation);
        expect(await chatStatus(next.data.key)).toBe(200);
        for (let pass = 0; pass < 2; pass++) {
          expect(await h.consoleRuntime.sync.reconcilePending()).toMatchObject({ failed: 0 });
          expect(await chatStatus(next.data.key)).toBe(200);
          expect(await chatStatus(old.data.key)).toBe(401);
        }
        const successors = await h.conDb`SELECT id, enabled FROM public.api_key_records
        WHERE rotated_from_key_id = ${old.data.id} ORDER BY enabled`;
        expect(successors).toEqual([
          { id: abandonedId, enabled: false },
          { id: next.data.id, enabled: true },
        ]);
      } finally {
        h.setGatewayInterceptor(null);
      }
    },
  );

  test("upstream account RECONCILE_REQUIRED state survives ordinary rename and requires explicit expected_state to recover", async () => {
    await h.gwDb`
    UPDATE public.upstream_accounts
    SET state = 'RECONCILE_REQUIRED'
    WHERE id = ${accountId}::uuid
  `;

    const listed = await h.adminApi<{ items: { id: string; state: string }[] }>(
      "GET",
      "/admin/v1/upstream-accounts",
      adminAccess,
    );
    expect(listed.data.items.find((a) => a.id === accountId)?.state).toBe("RECONCILE_REQUIRED");

    const renamed = await h.adminApi<{ state: string }>(
      "PATCH",
      `/admin/v1/upstream-accounts/${accountId}`,
      adminAccess,
      { name: "sync-acc-renamed" },
    );
    expect(renamed.status).toBe(200);
    expect(renamed.data.state).toBe("RECONCILE_REQUIRED");

    const gwStateAfterRename = await h.gwDb<{ state: string; name: string }[]>`
    SELECT state, name FROM public.upstream_accounts WHERE id = ${accountId}::uuid
  `;
    expect(gwStateAfterRename[0]).toEqual({
      state: "RECONCILE_REQUIRED",
      name: "sync-acc-renamed",
    });

    for (const expectedState of [undefined, "ACTIVE", "DISABLED"]) {
      const rejected = await h.adminApi(
        "PATCH",
        `/admin/v1/upstream-accounts/${accountId}`,
        adminAccess,
        { state: "ACTIVE", expected_state: expectedState },
      );
      expect(rejected).toMatchObject({
        status: 409,
        data: { error: { code: "reconcile_required_conflict" } },
      });
      const [afterRejection] = await h.gwDb<{ state: string; name: string }[]>`
        SELECT state, name FROM public.upstream_accounts WHERE id = ${accountId}::uuid
      `;
      expect(afterRejection).toEqual(gwStateAfterRename[0]);
    }

    const explicitReactivate = await h.adminApi<{ state: string }>(
      "PATCH",
      `/admin/v1/upstream-accounts/${accountId}`,
      adminAccess,
      { state: "ACTIVE", expected_state: "RECONCILE_REQUIRED" },
    );
    expect(explicitReactivate.status).toBe(200);
    expect(explicitReactivate.data.state).toBe("ACTIVE");
    const active = await h.adminApi<{ items: { id: string; state: string }[] }>(
      "GET",
      "/admin/v1/upstream-accounts",
      adminAccess,
    );
    expect(active.data.items.find((account) => account.id === accountId)?.state).toBe("ACTIVE");
    const [afterRecovery] = await h.gwDb<{ state: string }[]>`
      SELECT state FROM public.upstream_accounts WHERE id = ${accountId}::uuid
    `;
    expect(afterRecovery?.state).toBe("ACTIVE");
  });

  test.each([
    { failure: "before", reconcilePasses: 1, key: "sk-channel-retry-a101" },
    { failure: "after", reconcilePasses: 3, key: "sk-channel-retry-b209" },
  ])(
    "a channel update failing $failure Gateway commit stays pending through $reconcilePasses reconciliations until resubmission",
    async ({ failure, reconcilePasses, key }) => {
      const path = `/admin/v1/channels/${channelId}`;
      const list = async () => {
        const result = await h.adminApi<{
          items: { id: string; keyHint: string; syncStatus: string }[];
        }>("GET", "/admin/v1/channels", adminAccess);
        expect(result.status).toBe(200);
        return result.data.items.find((item) => item.id === channelId)!;
      };
      const revision = async () => {
        const [row] =
          await h.gwDb`SELECT source_revision FROM public.channels WHERE id = ${channelId}`;
        return Number(row!.source_revision);
      };
      const initial = await list();
      const before = await revision();
      const update = () => h.adminApi("PATCH", path, adminAccess, { api_key: key });
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/channels") {
          if (failure === "after") {
            const accepted = await forward();
            await accepted.body?.cancel();
            expect(accepted.status).toBe(200);
          }
          return new Response("unavailable", { status: 503 });
        }
        return forward();
      });
      try {
        expect((await update()).status).toBe(503);
      } finally {
        h.setGatewayInterceptor(null);
      }
      const interrupted = await revision();
      if (failure === "before") expect(interrupted).toBe(before);
      else expect(interrupted).toBeGreaterThan(before);
      for (let pass = 0; pass < reconcilePasses; pass++) {
        await h.consoleRuntime.sync.reconcilePending();
        expect(await list()).toMatchObject({
          keyHint: initial.keyHint,
          syncStatus: "FAILED",
          secretSyncPending: true,
        });
        expect(await revision()).toBe(interrupted);
      }
      const recovered = await update();
      expect(recovered).toMatchObject({
        status: 200,
        data: { syncStatus: "SYNCED", secretSyncPending: false },
      });
      expect((await list()).keyHint).not.toBe(initial.keyHint);
      expect(await revision()).toBeGreaterThan(interrupted);
    },
  );

  test("background reconcile recovers failed syncs, runtime timers close cleanly, and migration refuses nonempty unversioned DB", async () => {
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/billing-accounts") {
        return new Response("down", { status: 503 });
      }
      return forward();
    });

    const org = await h.seedLegacyOrganization(customerAccess, {
      name: "Recovery Org",
      slug: "recovery-org",
    });
    expect(org.status).toBe(201);
    const proj = await h.clientApi<{ id: string; syncStatus: string; gatewaySynced: boolean }>(
      "GET",
      `/api/v1/billing-accounts/${org.data.default_billing_account_id}`,
      customerAccess,
    );
    expect(proj.status).toBe(200);
    expect(proj.data.syncStatus).toBe("PENDING");
    expect(proj.data.gatewaySynced).toBe(false);

    const failAttempt = await h.consoleRuntime.sync.admission
      .ensureBillingAccountSynced(proj.data.id)
      .catch(() => null);
    expect(failAttempt).toBeNull();
    h.setGatewayInterceptor(null);

    const failedRow = await h.conDb<{ sync_status: string; gateway_synced: boolean }[]>`
    SELECT sync_status, gateway_synced FROM public.billing_accounts WHERE id = ${proj.data.id}::uuid
  `;
    expect(failedRow[0]).toEqual({ sync_status: "FAILED", gateway_synced: false });

    const timerRuntime = createConsoleRuntime({
      config: {
        ...h.consoleConfig,
        reconcileIntervalMs: 50,
        alertDeliveryIntervalMs: 50,
      },
      db: h.conDb,
      gatewayFetch: (input, init) => fetch(input, init),
    });
    await timerRuntime.start();
    await Bun.sleep(150);
    await timerRuntime.close(2000);

    const gwProj = await h.gwDb<{ id: string }[]>`
    SELECT id::text AS id FROM public.billing_accounts WHERE id = ${proj.data.id}::uuid
  `;
    expect(gwProj.length).toBe(1);

    const rogueDb = createConsoleDatabase(h.gwDbUrl, 2);
    try {
      await expect(migrateConsoleDb(rogueDb)).rejects.toThrow(/nonempty/i);
    } finally {
      await rogueDb.close();
    }
  });
}
