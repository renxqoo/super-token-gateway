import { expect, test } from "bun:test";
import { draft, onboarding, waitForCommit } from "./console-model-onboarding-fixture.ts";
import {
  adminAccess,
  channelId,
  customerPriceId,
  h,
  registerSyncFixture,
  supplierPriceId,
} from "./console-sync-fixture.ts";

registerSyncFixture();

test("the market derives multiple capabilities from distinct API operations and rejects stored categories", async () => {
  const input = await draft("onboarding/public-capabilities");
  input.model.operations = ["responses", "embeddings", "chat"];
  const obsolete = await h.adminApi("POST", onboarding + "/validate", adminAccess, {
    ...input,
    model: { ...input.model, category: "chat" },
  });
  expect(obsolete.status).toBe(400);

  const published = await h.adminApi("POST", onboarding, adminAccess, input);
  expect([200, 202]).toContain(published.status);
  await waitForCommit(input);

  const market = "/api/v1/models";
  const name = input.model.name;
  const detail = await h.clientApi("GET", market + "/" + encodeURIComponent(name));
  expect(detail).toMatchObject({
    status: 200,
    data: { operations: input.model.operations, capabilities: ["text", "embedding"] },
  });
  expect(detail.data).not.toHaveProperty("category");

  for (const [capability, included] of [
    ["text", true],
    ["embedding", true],
    ["image", false],
  ] as const) {
    const listing = await h.clientApi<{ items: { name: string }[] }>(
      "GET",
      `${market}?capability=${capability}`,
    );
    expect(listing.status).toBe(200);
    expect(listing.data.items.some((item) => item.name === name)).toBe(included);
  }
  expect((await h.clientApi("GET", market + "?category=chat")).status).toBe(400);
  expect((await h.clientApi("GET", market + "?capability=chat")).status).toBe(400);
});

test("creating a model cannot overwrite an existing Gateway model or turn an edit into a creation", async () => {
  const name = "onboarding/existing-gateway-model";
  const existing = { name, operations: ["chat"], max_output_tokens: 1536 };
  const body = { ...existing, display_name: "New model", max_output_tokens: 3072 };

  let competingWrite = false;
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (
      init?.method === "PUT" &&
      new URL(url).pathname === "/internal/v1/models" &&
      !competingWrite
    ) {
      competingWrite = true;
      const gateway = await h.gatewayInternalApi("PUT", "/internal/v1/models", existing);
      expect(gateway.status).toBe(200);
    }
    return forward();
  });
  try {
    const collision = await h.adminApi("POST", "/admin/v1/models", adminAccess, body);
    expect(competingWrite).toBe(true);
    expect(collision).toMatchObject({
      status: 409,
      data: { error: { code: "model_already_exists" } },
    });
  } finally {
    h.setGatewayInterceptor(null);
  }
  expect(h.gateway.snapshot.get().models.get(name)).toMatchObject(existing);
  expect(await h.conDb`SELECT name FROM public.model_catalog WHERE name = ${name}`).toEqual([]);

  const update = await h.adminApi("PATCH", "/admin/v1/models/no-record-to-edit", adminAccess, {
    display_name: "Replacement",
  });
  expect(update.status).toBe(404);
  expect(h.gateway.snapshot.get().models.get(name)).toMatchObject(existing);
});

test("a model creation whose Gateway reply was lost is confirmed by replaying its creation identity", async () => {
  const name = "onboarding/lost-model-creation";
  let committedEpoch: number | undefined;
  h.setGatewayInterceptor(async (url, init, forward) => {
    const response = await forward();
    if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/models") {
      expect(response.status).toBe(200);
      committedEpoch = (await response.json()).config_epoch;
      throw new Error("Model creation reply lost after commit");
    }
    return response;
  });
  try {
    const create = await h.adminApi("POST", "/admin/v1/models", adminAccess, {
      name,
      display_name: "Reply lost",
      operations: ["chat"],
    });
    expect(create.status).toBe(502);
    expect(committedEpoch).toBeDefined();
  } finally {
    h.setGatewayInterceptor(null);
  }
  expect(await h.consoleRuntime.sync.reconcilePending()).toMatchObject({ failed: 0 });
  const [model] =
    await h.conDb`SELECT synced_revision, sync_status FROM public.model_catalog WHERE name = ${name}`;
  expect(model).toEqual({ synced_revision: 1, sync_status: "SYNCED" });
  const [epoch] = await h.gwDb`SELECT version::integer FROM public.config_epoch WHERE id = 1`;
  expect(epoch?.version).toBe(committedEpoch!);
});

test("a creation refused during replay clears its pending model and cannot acquire a deployment", async () => {
  const name = "onboarding/competing-model-after-outage";
  h.setGatewayInterceptor(async (url, init, forward) => {
    if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/models")
      return new Response("unavailable", { status: 503 });
    return forward();
  });
  try {
    const create = await h.adminApi("POST", "/admin/v1/models", adminAccess, {
      name,
      display_name: "New model",
      operations: ["chat"],
    });
    expect(create.status).toBe(503);
  } finally {
    h.setGatewayInterceptor(null);
  }
  const external = await h.gatewayInternalApi("PUT", "/internal/v1/models", {
    name,
    operations: ["chat"],
    max_output_tokens: 2048,
  });
  expect(external.status).toBe(200);

  const deployment = await h.adminApi("POST", "/admin/v1/routes", adminAccess, {
    model_name: name,
    channel_id: channelId,
    upstream_model: "gpt-4o",
    operation_allowlist: ["chat"],
    billing_price_id: customerPriceId,
    cost_version_id: supplierPriceId,
  });
  expect(deployment).toMatchObject({
    status: 409,
    data: { error: { code: "model_onboarding_conflict" } },
  });
  await h.consoleRuntime.sync.reconcilePending();
  expect(await h.conDb`SELECT name FROM public.model_catalog WHERE name = ${name}`).toEqual([]);
  expect(await h.consoleRuntime.sync.reconcilePending()).toMatchObject({ synced: 0, failed: 0 });
  expect(h.gateway.snapshot.get().models.get(name)).toMatchObject({ max_output_tokens: 2048 });
});
