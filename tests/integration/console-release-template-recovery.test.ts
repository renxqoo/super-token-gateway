import { expect, test } from "bun:test";
import {
  h,
  adminAccess,
  channelId,
  supplierPriceId,
  registerSyncFixture,
} from "./console-sync-fixture.ts";

registerSyncFixture();

async function call(status: number, method: string, path: string, body?: object) {
  const result = await h.adminApi(method, "/admin/v1" + path, adminAccess, body);
  expect(result.status, JSON.stringify(result.data)).toBe(status);
  return result.data;
}

test.each(["commit", "reject", "undo"] as const)(
  "deferred customer template publication resumes after release %s",
  async (mode) => {
    const tpl = await call(201, "POST", "/pricing-templates", {
      name: "overlap-" + mode,
      side: "CUSTOMER",
      currency: "USD",
      rates: { input_tokens: { numerator: "2", denominator: "1" } },
      ceilings: { input_tokens: "10000" },
    });
    const model = "overlap-" + mode;
    await call(201, "POST", "/models", {
      name: model,
      display_name: model,
      operations: ["chat"],
      market_price_version_id: tpl.currentPriceVersionId,
    });
    const first = await call(201, "POST", "/routes", {
      model_name: model,
      channel_id: channelId,
      upstream_model: "gpt-4o",
      operation_allowlist: ["chat"],
      billing_template_id: tpl.id,
      cost_version_id: supplierPriceId,
      priority: 10,
      weight: 70,
    });
    const second = await call(201, "POST", "/routes", {
      model_name: model,
      channel_id: channelId,
      upstream_model: "gpt-4o",
      operation_allowlist: ["chat"],
      billing_template_id: tpl.id,
      cost_version_id: supplierPriceId,
      priority: 0,
      weight: 30,
    });

    const path = "/models/" + model + "/route-releases";
    const view = await call(200, "GET", "/models/" + model + "/routing");
    const refs = new Map(
      (view.routes as Array<{ id: string; source_revision: number }>).map((r) => [
        r.id,
        r.source_revision,
      ]),
    );
    let input = {
      id: crypto.randomUUID(),
      expected_epoch: view.config_epoch,
      targets: [
        {
          route_id: first.id,
          expected_revision: refs.get(first.id as string),
          priority: 0,
          weight: 30,
        },
        {
          route_id: second.id,
          expected_revision: refs.get(second.id as string),
          priority: 10,
          weight: 70,
        },
      ],
    };
    let lostPath = path;
    let submit: object = input;
    if (mode === "undo") {
      const release = await call(200, "POST", path, input);
      lostPath = path + "/" + input.id + "/rollback";
      input = { ...input, id: crypto.randomUUID(), expected_epoch: release.config_epoch };
      submit = { id: input.id, expected_epoch: input.expected_epoch };
    }
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (
        init?.method !== "POST" ||
        !new URL(url).pathname.endsWith(mode === "undo" ? "/rollback" : "/route-releases")
      )
        return forward();
      if (mode === "reject") return new Response("unavailable", { status: 503 });
      const original = await forward();
      expect(original.status).toBe(200);
      await original.text();
      throw new Error("Lost committed response");
    });
    try {
      await call(mode === "reject" ? 503 : 502, "POST", lostPath, submit);
    } finally {
      h.setGatewayInterceptor(null);
    }

    const publication = await call(200, "PATCH", "/pricing-templates/" + tpl.id, {
      rates: { input_tokens: { numerator: "7", denominator: "1" } },
    });
    const effectivePriceId = String(publication.currentPriceVersionId);
    expect(effectivePriceId).not.toBe(tpl.currentPriceVersionId);
    if (mode === "reject") {
      await call(201, "POST", "/models", {
        name: "unrelated-epoch-change",
        display_name: "epoch",
        operations: ["chat"],
      });
      await call(409, "POST", path, input);
    } else {
      const recovered = await call(200, "GET", path + "/" + input.id);
      expect(recovered.id).toBe(input.id);
    }
    const repair = await h.consoleRuntime.sync.reconcilePending();
    expect(repair.failed).toBe(0);
    const consoleRoutes = await h.conDb<{ id: string; pending: string | null; status: string }[]>`
    SELECT billing_price_id::text AS id, pending_release_id::text AS pending, sync_status AS status
    FROM public.routes WHERE model_name = ${model}
  `;
    const gatewayRoutes = await h.gwDb<{ id: string; route_id: string; priority: number }[]>`
    SELECT billing_price_id::text AS id, id::text AS route_id, priority
    FROM public.routes WHERE model_name = ${model}
  `;
    const [catalog] =
      await h.conDb`SELECT market_price_version_id::text AS price FROM public.model_catalog LEFT JOIN public.price_version_snapshots p ON p.id = market_price_version_id WHERE name = ${model}`;
    expect(catalog?.price).toBe(effectivePriceId);
    expect(consoleRoutes.map(({ pending, status }) => [pending, status])).toEqual([
      [null, "SYNCED"],
      [null, "SYNCED"],
    ]);
    expect(consoleRoutes.length).toBe(2);
    expect(gatewayRoutes.length).toBe(2);
    expect(gatewayRoutes.map((r) => r.id)).toEqual([effectivePriceId, effectivePriceId]);
    const priorities = new Map(gatewayRoutes.map(({ route_id, priority }) => [route_id, priority]));
    expect([priorities.get(String(first.id)), priorities.get(String(second.id))]).toEqual(
      mode === "commit" ? [0, 10] : [10, 0],
    );
    expect(consoleRoutes.map((r) => r.id)).toEqual([effectivePriceId, effectivePriceId]);
  },
);

async function setupReleasePrice(model: string) {
  const customerTemplate = (name: string, numerator: string) =>
    call(201, "POST", "/pricing-templates", {
      name,
      side: "CUSTOMER",
      currency: "USD",
      rates: { input_tokens: { numerator, denominator: "1" } },
      ceilings: { input_tokens: "10000" },
    });
  const template = await customerTemplate(model, "2");
  await call(201, "POST", "/models", {
    name: model,
    display_name: model,
    operations: ["chat"],
    market_price_version_id: template.currentPriceVersionId,
  });
  const pair = await Promise.all(
    [10, 0].map((priority) =>
      call(201, "POST", "/routes", {
        model_name: model,
        channel_id: channelId,
        upstream_model: "gpt-4o",
        operation_allowlist: ["chat"],
        billing_template_id: template.id,
        cost_version_id: supplierPriceId,
        priority,
        weight: 1,
      }),
    ),
  );
  const releasePath = "/models/" + model + "/route-releases";
  const releaseInput = async () => {
    const view = await call(200, "GET", "/models/" + model + "/routing");
    return {
      id: crypto.randomUUID(),
      expected_epoch: view.config_epoch,
      targets: pair.map((route, index) => ({
        route_id: route.id,
        expected_revision: (view.routes as { id: string; source_revision: number }[]).find(
          ({ id }) => id === route.id,
        )!.source_revision,
        priority: index * 10,
        weight: 1,
      })),
    };
  };
  const publishPrice = (numerator: string) =>
    call(200, "PATCH", "/pricing-templates/" + template.id, {
      rates: { input_tokens: { numerator, denominator: "1" } },
    });
  return { template, customerTemplate, pair, releasePath, releaseInput, publishPrice };
}

async function assertSynchronizedPrice(model: string, expectedPrice: string, firstWeight: number) {
  expect((await h.consoleRuntime.sync.reconcilePending()).failed).toBe(0);
  const gatewayRoutes = await h.gwDb<
    { billing_price_id: string; priority: number; weight: number }[]
  >`
    SELECT id, billing_price_id, source_revision, priority, weight
    FROM public.routes WHERE model_name = ${model} ORDER BY priority
  `;
  const consoleRoutes = await h.conDb`
    SELECT id, billing_price_id, synced_revision AS source_revision, priority, weight
    FROM public.routes WHERE model_name = ${model}
      AND sync_status = 'SYNCED' AND desired_revision = synced_revision
    ORDER BY priority
  `;
  expect(
    gatewayRoutes.map(({ billing_price_id, priority, weight }) => [
      billing_price_id,
      priority,
      weight,
    ]),
  ).toEqual([
    [expectedPrice, 0, firstWeight],
    [expectedPrice, 10, 1],
  ]);
  expect([...consoleRoutes]).toEqual([...gatewayRoutes]);
}

test.each(["before-price", "after-price-conflict"] as const)(
  "symptom: external release projection %s leaves Gateway charging the previous template",
  async (order) => {
    const model = "external-" + order;
    const { releasePath, releaseInput, publishPrice } = await setupReleasePrice(model);
    const release = await releaseInput();
    const remote = await h.gatewayInternalApi("POST", "/internal/v1" + releasePath, release);
    expect(remote.status, JSON.stringify(remote.data)).toBe(200);
    if (order === "before-price") await call(200, "GET", releasePath + "/" + release.id);
    const price = await publishPrice("7");
    if (order === "after-price-conflict") await call(200, "GET", releasePath + "/" + release.id);
    await assertSynchronizedPrice(model, String(price.currentPriceVersionId), 1);
  },
);

test.each(["ordinary-edit", "price-edit"] as const)(
  "symptom: a lost %s reply traps the next published template behind an obsolete revision",
  async (lost) => {
    const model = "lost-" + lost;
    const { pair, releasePath, releaseInput, publishPrice } = await setupReleasePrice(model);
    await call(200, "POST", releasePath, await releaseInput());
    const firstRoute = pair[0]!.id;
    let lostReplies = 0;
    h.setGatewayInterceptor(async (url, init, forward) => {
      const result = await forward();
      if (
        init?.method === "PUT" &&
        new URL(url).pathname === "/internal/v1/routes" &&
        JSON.parse(String(init.body)).id === firstRoute
      ) {
        expect(result.status).toBe(200);
        await result.text();
        lostReplies++;
        throw new Error("Gateway committed the route before the reply disappeared");
      }
      return result;
    });
    try {
      if (lost === "ordinary-edit")
        await call(502, "PATCH", "/routes/" + firstRoute, { weight: 42 });
      else await publishPrice("5");
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect(lostReplies).toBe(1);
    const price = await publishPrice("7");
    await assertSynchronizedPrice(
      model,
      String(price.currentPriceVersionId),
      lost === "ordinary-edit" ? 42 : 1,
    );
  },
);

test.each(["same-template", "different-template"] as const)(
  "symptom: a rejected model edit with %s restores an obsolete marketplace price",
  async (binding) => {
    const model = "rejected-" + binding;
    const { template, customerTemplate, publishPrice } = await setupReleasePrice(model);
    const requested =
      binding === "same-template" ? template : await customerTemplate(model + "-other", "41");
    let effectivePrice: unknown;
    h.setGatewayInterceptor(async (url, init, forward) => {
      if (init?.method !== "PUT" || new URL(url).pathname !== "/internal/v1/models")
        return forward();
      effectivePrice = (await publishPrice("7")).currentPriceVersionId;
      return Response.json(
        {
          error: {
            code: "model_onboarding_conflict",
            message: "Model requires its current accepted version",
          },
        },
        { status: 409 },
      );
    });
    try {
      await call(409, "PATCH", "/models/" + model, {
        display_name: "Rejected",
        market_price_version_id: requested.currentPriceVersionId,
      });
    } finally {
      h.setGatewayInterceptor(null);
    }
    const [row] = await h.conDb`
      SELECT market_price_version_id, (p.rates #>> '{}')::jsonb->'input_tokens'->>'numerator' AS numerator, sync_status, display_name
      FROM public.model_catalog LEFT JOIN public.price_version_snapshots p ON p.id = market_price_version_id WHERE name = ${model}
    `;
    expect(row).toEqual({
      market_price_version_id: effectivePrice,
      numerator: "7",
      sync_status: "SYNCED",
      display_name: model,
    });
    const market = await h.clientApi("GET", "/api/v1/models/" + model);
    expect(market.status).toBe(200);
    expect(market.data.pricing).toMatchObject({
      effective_rates: { input_tokens: { numerator: "7", denominator: "1" } },
    });
  },
);

test.each([false, true])(
  "symptom: a release cannot confirm lost price replies when a later external release exists (%s)",
  async (superseded) => {
    const model = "price-before-external-" + superseded;
    const { releasePath, releaseInput, publishPrice } = await setupReleasePrice(model);
    const first = await releaseInput();
    await call(200, "POST", releasePath, first);
    let lostReplies = 0;
    h.setGatewayInterceptor(async (url, init, forward) => {
      const result = await forward();
      if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/routes") {
        expect(result.status).toBe(200);
        await result.text();
        lostReplies++;
        throw new Error("Lost response after the price write committed");
      }
      return result;
    });
    let price: Awaited<ReturnType<typeof publishPrice>>;
    try {
      price = await publishPrice("7");
    } finally {
      h.setGatewayInterceptor(null);
    }
    expect(lostReplies).toBe(2);
    const external = await releaseInput();
    const commit = await h.gatewayInternalApi("POST", "/internal/v1" + releasePath, external);
    expect(commit.status, JSON.stringify(commit.data)).toBe(200);
    let later: string | undefined;
    if (superseded) {
      const input = await releaseInput();
      input.targets[0]!.weight = 42;
      const next = await h.gatewayInternalApi("POST", "/internal/v1" + releasePath, input);
      expect(next.status, JSON.stringify(next.data)).toBe(200);
      later = input.id;
    }
    await call(200, "GET", releasePath + "/" + external.id);
    if (later) await call(200, "GET", releasePath + "/" + later);
    await assertSynchronizedPrice(model, String(price.currentPriceVersionId), superseded ? 42 : 1);
  },
);
