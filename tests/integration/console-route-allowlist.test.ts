import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import {
  accountId,
  adminAccess,
  channelId,
  customerPriceId,
  h,
  registerSyncFixture,
  supplierPriceId,
} from "./console-sync-fixture.ts";
import { draft, onboarding, waitForCommit } from "./console-model-onboarding-fixture.ts";

registerSyncFixture();

const routes = "/admin/v1/routes";
const models = "/admin/v1/models";
const deployment = (model_name: string, channel_id = channelId) => ({
  model_name,
  channel_id,
  upstream_model: "upstream",
  billing_price_id: customerPriceId,
  cost_version_id: supplierPriceId,
});

test("model operations expand inherited routes while explicit allowlists stay fixed until cleared", async () => {
  const name = "operation-allowlist";
  expect(
    (
      await h.adminApi("POST", models, adminAccess, {
        name,
        display_name: name,
        operations: ["chat"],
      })
    ).status,
  ).toBe(201);
  const oldPayload = await h.adminApi("POST", routes, adminAccess, {
    ...deployment(name),
    operations: ["chat"],
  });
  expect(oldPayload.status).toBe(400);
  for (const invalid of [[], ["chat", "chat"], ["embeddings"]]) {
    expect(
      (
        await h.adminApi("POST", routes, adminAccess, {
          ...deployment(name),
          operation_allowlist: invalid,
        })
      ).status,
    ).toBe(400);
  }
  const inherited = await h.adminApi<{ id: string }>("POST", routes, adminAccess, deployment(name));
  const fixed = await h.adminApi<{ id: string }>("POST", routes, adminAccess, {
    ...deployment(name),
    operation_allowlist: ["chat"],
  });
  expect([inherited.status, fixed.status]).toEqual([201, 201]);
  expect(
    (
      await h.adminApi("PATCH", models + "/" + name, adminAccess, {
        operations: ["chat", "embeddings"],
      })
    ).status,
  ).toBe(200);
  const actual = () =>
    new Map(
      (h.gateway.snapshot.get().routesByModel.get(name) ?? []).map(({ id, operations }) => [
        id,
        operations,
      ]),
    );
  expect(actual().get(inherited.data.id)).toEqual(["chat", "embeddings"]);
  expect(actual().get(fixed.data.id)).toEqual(["chat"]);
  const state = await h.adminApi<{
    items: { id: string; operationAllowlist: string[] | null; effectiveOperations: string[] }[];
  }>("GET", routes + "?model_name=" + name, adminAccess);
  expect(state.data.items.find(({ id }) => id === inherited.data.id)).toMatchObject({
    operationAllowlist: null,
    effectiveOperations: ["chat", "embeddings"],
  });
  expect(state.data.items.find(({ id }) => id === fixed.data.id)).toMatchObject({
    operationAllowlist: ["chat"],
    effectiveOperations: ["chat"],
  });
  expect(
    (await h.adminApi("PATCH", routes + "/" + fixed.data.id, adminAccess, { weight: 2 })).status,
  ).toBe(200);
  expect(actual().get(fixed.data.id)).toEqual(["chat"]);
  expect(
    (
      await h.adminApi("PATCH", routes + "/" + fixed.data.id, adminAccess, {
        operation_allowlist: null,
      })
    ).status,
  ).toBe(200);
  expect(actual().get(fixed.data.id)).toEqual(["chat", "embeddings"]);
});

test("a model cannot add an operation its inherited adapter cannot serve or orphan a disabled route allowlist", async () => {
  const name = "ineligible-route-expansion";
  const channel = await h.createActiveChannel<{ id: string }>(adminAccess, {
    account_id: accountId,
    name,
    adapter_version_id: builtinAdapterVersionId("anthropic"),
    base_url: h.mockUrl,
    api_key: "test-secret",
  });
  expect(channel.status).toBe(201);
  expect(
    (
      await h.adminApi("POST", models, adminAccess, {
        name,
        display_name: name,
        operations: ["chat"],
      })
    ).status,
  ).toBe(201);
  const inherited = await h.adminApi(
    "POST",
    routes,
    adminAccess,
    deployment(name, channel.data.id),
  );
  expect(inherited.status).toBe(201);
  const fixed = await h.adminApi("POST", routes, adminAccess, {
    ...deployment(name),
    operation_allowlist: ["chat"],
    enabled: false,
  });
  expect(fixed.status).toBe(201);
  expect((await h.adminApi("POST", routes, adminAccess, deployment(name))).status).toBe(201);
  expect(
    (
      await h.adminApi("PATCH", "/admin/v1/channels/" + channel.data.id, adminAccess, {
        state: "PAUSED",
      })
    ).status,
  ).toBe(200);
  for (const operations of [["chat", "embeddings"], ["messages"]]) {
    expect(
      await h.adminApi("PATCH", models + "/" + name, adminAccess, { operations }),
    ).toMatchObject({
      status: 400,
      data: { error: { code: "invalid_route_operations" } },
    });
    expect(h.gateway.snapshot.get().models.get(name)?.operations).toEqual(["chat"]);
    expect(await h.conDb`SELECT operations FROM public.model_catalog WHERE name = ${name}`).toEqual(
      [{ operations: ["chat"] }],
    );
  }
});

test("the Gateway cannot validate an existing route against another model's operations", async () => {
  const initial = await h.gatewayInternalApi<{ id: string }>("PUT", "/internal/v1/routes", {
    ...deployment("sync-gpt"),
    operation_allowlist: ["chat"],
  });
  expect(initial.status).toBe(200);
  expect(
    (
      await h.gatewayInternalApi("PUT", "/internal/v1/models", {
        name: "embedding-target",
        operations: ["embeddings"],
      })
    ).status,
  ).toBe(200);
  expect(
    await h.gatewayInternalApi("PUT", "/internal/v1/routes", {
      ...deployment("embedding-target"),
      id: initial.data.id,
      operation_allowlist: ["embeddings"],
    }),
  ).toMatchObject({ status: 409, data: { error: { code: "route_release_conflict" } } });
  expect(
    await h.gwDb`SELECT model_name, operation_allowlist FROM public.routes WHERE id = ${initial.data.id}`,
  ).toEqual([{ model_name: "sync-gpt", operation_allowlist: ["chat"] }]);
});

test("a contending model writer validates routes created by the winning transaction", async () => {
  const name = "concurrent-model-allowlist";
  const route = crypto.randomUUID();
  const response = Promise.withResolvers<Awaited<ReturnType<typeof h.gatewayInternalApi>>>();
  await h.gwDb.begin(async (tx) => {
    const [connection] = await tx`SELECT pg_backend_pid() AS pid`;
    await tx`INSERT INTO public.models (name, operations, max_output_tokens)
      VALUES (${name}, ARRAY['chat'], 100)`;
    await tx`INSERT INTO public.routes
      (id, model_name, channel_id, upstream_model, operation_allowlist, billing_price_id, cost_version_id)
      VALUES (${route}, ${name}, ${channelId}, 'upstream', ARRAY['chat'], ${customerPriceId}, ${supplierPriceId})`;
    void h
      .gatewayInternalApi("PUT", "/internal/v1/models", {
        name,
        operations: ["embeddings"],
        max_output_tokens: 100,
      })
      .then(response.resolve, response.reject);
    const deadline = performance.now() + 3000;
    for (;;) {
      const [waiting] = await h.gwDb`SELECT EXISTS(
        SELECT 1 FROM pg_locks WHERE NOT granted AND ${connection!.pid} = ANY(pg_blocking_pids(pid))
      ) AS blocked`;
      if (waiting?.blocked) break;
      if (performance.now() >= deadline)
        throw new Error("Competing writer did not reach the insert");
      await Bun.sleep(5);
    }
  });
  expect(await response.promise).toMatchObject({
    status: 400,
    data: { error: { code: "invalid_route_operations" } },
  });
  expect(await h.gwDb`SELECT operations FROM public.models WHERE name = ${name}`).toEqual([
    { operations: ["chat"] },
  ]);
});

test("property: the market keeps the entire confirmed model while an inherited expansion awaits Gateway", async () => {
  const name = "visible-model-operations";
  const replacement = await h.adminApi<{ currentPriceVersionId: string }>(
    "POST",
    "/admin/v1/pricing-templates",
    adminAccess,
    {
      name: "confirmed model replacement",
      side: "CUSTOMER",
      currency: "USD",
      rates: { input_tokens: { numerator: "37", denominator: "1" } },
      ceilings: { input_tokens: "10000" },
    },
  );
  expect(replacement.status).toBe(201);
  expect(
    (
      await h.adminApi("POST", models, adminAccess, {
        name,
        display_name: name,
        operations: ["chat"],
        market_price_version_id: customerPriceId,
      })
    ).status,
  ).toBe(201);
  expect((await h.adminApi("POST", routes, adminAccess, deployment(name))).status).toBe(201);
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/models") {
      started.resolve();
      await resume.promise;
    }
    return forward();
  });
  const edit = h.adminApi("PATCH", models + "/" + name, adminAccess, {
    display_name: "Confirmed expanded model",
    description: "Expanded model description",
    market_price_version_id: replacement.data.currentPriceVersionId,
    operations: ["chat", "embeddings"],
  });
  const enabledForEmbeddings = async () => {
    const result = await h.clientApi<{ items: { name: string }[] }>(
      "GET",
      "/api/v1/models?operation=embeddings",
    );
    expect(result.status).toBe(200);
    return result.data.items.some((row) => row.name === name);
  };
  try {
    await Promise.race([
      started.promise,
      edit.then(() => {
        throw new Error("Model edit completed before reaching Gateway");
      }),
    ]);
    const current = await h.clientApi("GET", "/api/v1/models/" + name);
    expect(current).toMatchObject({
      status: 200,
      data: {
        display_name: name,
        description: "",
        operations: ["chat"],
        capabilities: ["text"],
        pricing_by_operation: {
          chat: { list_rates: { input_tokens: { numerator: "10", denominator: "1" } } },
        },
      },
    });
    expect(await enabledForEmbeddings()).toBe(false);
  } finally {
    resume.resolve();
    await edit.catch(() => undefined);
    h.setGatewayInterceptor(null);
  }
  expect((await edit).status).toBe(200);
  expect(await enabledForEmbeddings()).toBe(true);
  expect(await h.clientApi("GET", "/api/v1/models/" + name)).toMatchObject({
    status: 200,
    data: {
      display_name: "Confirmed expanded model",
      description: "Expanded model description",
      pricing_by_operation: {
        chat: { list_rates: { input_tokens: { numerator: "37", denominator: "1" } } },
        embeddings: { list_rates: { input_tokens: { numerator: "37", denominator: "1" } } },
      },
    },
  });
  expect(
    await h.conDb`SELECT operations, pending_configuration FROM public.model_catalog WHERE name = ${name}`,
  ).toEqual([{ operations: ["chat", "embeddings"], pending_configuration: null }]);
});

test("atomic onboarding requires deployments to cover every model operation and stores each allowlist", async () => {
  const input = await draft("onboarding/split-operations");
  input.model.operations = ["chat", "embeddings"];
  const [primary, backup] = input.deployments;
  const release = {
    ...input,
    deployments: [
      { ...primary!, operation_allowlist: ["chat"] },
      { ...backup!, operation_allowlist: ["embeddings"] },
    ],
  };
  const incomplete = { ...release, deployments: [release.deployments[0]] };
  expect((await h.adminApi("POST", onboarding, adminAccess, incomplete)).status).toBe(400);
  expect(h.gateway.snapshot.get().models.has(input.model.name)).toBe(false);
  expect([200, 202]).toContain((await h.adminApi("POST", onboarding, adminAccess, release)).status);
  expect((await waitForCommit(release)).current_configuration).toBe("ACTIVE");
  const deployed = h.gateway.snapshot.get().routesByModel.get(input.model.name)!;
  const byId = new Map(deployed.map(({ id, operations }) => [id, operations]));
  expect(byId.get(primary!.id)).toEqual(["chat"]);
  expect(byId.get(backup!.id)).toEqual(["embeddings"]);
});

test.each(["inherit", "explicit"] as const)(
  "property: an active Anthropic adapter cannot publish unsupported embeddings through %s operations",
  async (selection) => {
    const model = `unsupported-routing-${selection}`;
    const channel = await h.createActiveChannel<{ id: string }>(adminAccess, {
      account_id: accountId,
      name: model,
      adapter_version_id: builtinAdapterVersionId("anthropic"),
      base_url: h.mockUrl,
      api_key: "fixture",
    });
    expect(channel.status).toBe(201);
    expect(
      await h.adminApi("POST", models, adminAccess, {
        name: model,
        display_name: model,
        operations: ["embeddings"],
      }),
    ).toMatchObject({ status: 201 });
    expect(
      await h.adminApi("POST", routes, adminAccess, {
        ...deployment(model, channel.data.id),
        ...(selection === "explicit" && { operation_allowlist: ["embeddings"] }),
      }),
    ).toMatchObject({ status: 400, data: { error: { code: "invalid_route_operations" } } });
    expect(await h.gwDb`SELECT id FROM public.routes WHERE model_name = ${model}`).toEqual([]);
  },
);

test.each(["narrow", "disable"] as const)(
  "property: a route mutation cannot %s the only deployment serving an advertised operation",
  async (edit) => {
    const name = `partial-route-prevention-${edit}`;
    expect(
      await h.adminApi("POST", models, adminAccess, {
        name,
        display_name: name,
        operations: ["chat", "embeddings"],
      }),
    ).toMatchObject({ status: 201 });
    const route = await h.adminApi<{ id: string }>("POST", routes, adminAccess, deployment(name));
    expect(route.status).toBe(201);
    expect(
      await h.adminApi(
        "PATCH",
        `${routes}/${route.data.id}`,
        adminAccess,
        edit === "narrow" ? { operation_allowlist: ["chat"] } : { enabled: false },
      ),
    ).toMatchObject({ status: 400, data: { error: { code: "invalid_route_operations" } } });
    expect(h.gateway.snapshot.get().routesByModel.get(name)).toEqual([
      expect.objectContaining({
        id: route.data.id,
        operations: ["chat", "embeddings"],
        enabled: true,
      }),
    ]);
  },
);

test.each([2, 3])(
  "property: concurrent removals leave the last of %i serving routes enabled",
  async (count) => {
    const name = `route-coverage-after-${count}-parallel-edits`;
    expect(
      await h.adminApi("POST", models, adminAccess, {
        name,
        display_name: name,
        operations: ["chat"],
      }),
    ).toMatchObject({ status: 201 });
    const created: string[] = [];
    for (let i = 0; i < count; i++) {
      const route = await h.adminApi<{ id: string }>("POST", routes, adminAccess, deployment(name));
      expect(route.status).toBe(201);
      created.push(route.data.id);
    }
    const updates = await Promise.all(
      created.map((id) => h.adminApi("PATCH", `${routes}/${id}`, adminAccess, { enabled: false })),
    );
    expect(updates.map(({ status }) => status).sort()).toEqual([
      ...Array.from({ length: count - 1 }, () => 200),
      400,
    ]);
    expect(updates.find(({ status }) => status === 400)?.data).toMatchObject({
      error: { code: "invalid_route_operations" },
    });
    expect(
      await h.gwDb`SELECT count(*)::integer AS active FROM public.routes WHERE model_name = ${name} AND enabled`,
    ).toEqual([{ active: 1 }]);
  },
);

test.each(["chat", "embeddings"] as const)(
  "property: partial deployment only advertises live market operations when %s lands first",
  async (first) => {
    const name = `market-staged-deploy-${first}`;
    const second = first === "chat" ? "embeddings" : "chat";
    expect(
      await h.adminApi("POST", models, adminAccess, {
        name,
        display_name: name,
        operations: ["chat", "embeddings"],
      }),
    ).toMatchObject({ status: 201 });
    const createRoute = (operation: string) =>
      h.adminApi("POST", routes, adminAccess, {
        ...deployment(name),
        operation_allowlist: [operation],
      });
    const findMarketModel = async () => {
      const result = await h.clientApi<{ items: { name: string; operations: string[] }[] }>(
        "GET",
        "/api/v1/models?search=" + name,
      );
      expect(result.status).toBe(200);
      return result.data.items.find((model) => model.name === name);
    };
    expect(await createRoute(first)).toMatchObject({ status: 201 });
    expect(await findMarketModel()).toMatchObject({ operations: [first] });
    expect(await h.clientApi("GET", "/api/v1/models/" + name)).toMatchObject({
      status: 200,
      data: { operations: [first] },
    });
    expect(await createRoute(second)).toMatchObject({ status: 201 });
    expect(await findMarketModel()).toMatchObject({ operations: ["chat", "embeddings"] });
  },
);
