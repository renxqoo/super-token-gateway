import { expect, test } from "bun:test";
import {
  h,
  adminAccess,
  channelId,
  customerPriceId,
  supplierPriceId,
} from "./console-sync-fixture.ts";

export function registerPricingTemplatePropagationCases() {
  const templates = "/admin/v1/pricing-templates";
  const imagePrice = {
    side: "CUSTOMER",
    currency: "POINTS",
    rates: { images: { numerator: "2", denominator: "1" } },
    ceilings: { images: "5" },
  };
  const imageSpec = {
    matrix: [
      { match: { image_size_tier: "2K" }, rates: { images: { numerator: "3", denominator: "1" } } },
      { match: { image_size_tier: "4K" }, rates: { images: { numerator: "8", denominator: "1" } } },
    ],
  };

  test("symptom: creating an image pricing spec returns 500 instead of publishing its size tiers", async () => {
    const name = "image-size-template";
    const created = await h.adminApi("POST", templates, adminAccess, {
      ...imagePrice,
      name,
      pricing_spec: imageSpec,
    });
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({ syncStatus: "SYNCED", pricingSpec: imageSpec });
    const published = await h.adminApi(
      "GET",
      `${templates}/versions/${created.data.currentPriceVersionId}`,
      adminAccess,
    );
    expect(published).toMatchObject({
      status: 200,
      data: { templateName: name, rates: imagePrice.rates, pricing_spec: imageSpec },
    });
    const listed = await h.adminApi("GET", `${templates}?search=${name}`, adminAccess);
    expect(listed).toMatchObject({
      status: 200,
      data: { items: [{ name, pricingSpec: imageSpec }] },
    });
  });

  test("symptom: an invalid pricing spec returns 500 or leaves a template that blocks a corrected retry", async () => {
    const body = { ...imagePrice, name: "invalid-image-tiers" };
    const rejected = await h.adminApi("POST", templates, adminAccess, {
      ...body,
      pricing_spec: { matrix: [] },
    });
    expect(rejected).toMatchObject({ status: 400, data: { error: { code: "validation_error" } } });
    const listed = await h.adminApi("GET", `${templates}?search=${body.name}`, adminAccess);
    expect(listed).toMatchObject({ status: 200, data: { items: [], total: 0 } });
    const corrected = await h.adminApi("POST", templates, adminAccess, {
      ...body,
      pricing_spec: imageSpec,
    });
    expect(corrected).toMatchObject({ status: 201, data: { syncStatus: "SYNCED" } });
  });

  test("symptom: editing a flat template to add a context pricing spec fails or rewrites earlier versions", async () => {
    const rates = { input_tokens: { numerator: "2", denominator: "1" } };
    const spec = {
      cliff: {
        driver: ["input_tokens"],
        tiers: [
          { min_driver: "0", rates },
          { min_driver: "513", rates: { input_tokens: { numerator: "7", denominator: "1" } } },
        ],
      },
    };
    const flat = await h.adminApi("POST", templates, adminAccess, {
      name: "context-tier-template",
      side: "CUSTOMER",
      currency: "USD",
      rates,
      ceilings: { input_tokens: "1024" },
    });
    expect(flat.status).toBe(201);
    const patch = (body: object) =>
      h.adminApi("PATCH", `${templates}/${flat.data.id}`, adminAccess, body);
    const tiered = await patch({ pricing_spec: spec });
    expect(tiered).toMatchObject({
      status: 200,
      data: { pricingSpec: spec, syncStatus: "SYNCED" },
    });
    const version = tiered.data.currentPriceVersionId;
    expect(version).not.toBe(flat.data.currentPriceVersionId);
    expect(await patch({ ceilings: { input_tokens: "2048" } })).toMatchObject({
      status: 200,
      data: { pricingSpec: spec },
    });
    const cleared = await patch({ pricing_spec: null });
    expect(cleared).toMatchObject({
      status: 200,
      data: { pricingSpec: null, syncStatus: "SYNCED" },
    });
    const current = await h.adminApi(
      "GET",
      `${templates}/versions/${cleared.data.currentPriceVersionId}`,
      adminAccess,
    );
    expect(current.status).toBe(200);
    expect(current.data.pricing_spec).toBeUndefined();
    const previous = await h.adminApi("GET", `${templates}/versions/${version}`, adminAccess);
    expect(previous).toMatchObject({
      status: 200,
      data: { pricing_spec: spec, ceilings: { input_tokens: "1024" } },
    });
  });

  test("symptom: binding an existing gateway pricing spec to a model fails while saving its snapshot", async () => {
    const price = await h.gatewayInternalApi<{ id: string }>("POST", "/internal/v1/prices", {
      ...imagePrice,
      pricing_spec: imageSpec,
    });
    expect(price.status).toBe(201);
    const model = await h.adminApi("POST", "/admin/v1/models", adminAccess, {
      name: "existing-tier-image",
      display_name: "Tiered image",
      operations: ["images"],
      market_price_version_id: price.data.id,
    });
    expect(model.status).toBe(201);
    const snapshots =
      await h.conDb`SELECT pricing_spec FROM public.price_version_snapshots WHERE id = ${price.data.id}::uuid`;
    expect(snapshots).toEqual([{ pricing_spec: imageSpec }]);
  });

  test("symptom: a model binding delayed by its advisory lock can permanently publish a stale market price", async () => {
    const template = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
      "POST",
      "/admin/v1/pricing-templates",
      adminAccess,
      {
        name: "market-stale-price",
        side: "CUSTOMER",
        currency: "USD",
        rates: { input_tokens: { numerator: "2", denominator: "1" } },
        ceilings: { input_tokens: "10000" },
      },
    );
    expect(template.status).toBe(201);
    const model = "market-stale-price";
    const listing = () =>
      h.adminApi("POST", "/admin/v1/models", adminAccess, {
        name: model,
        display_name: model,
        operations: ["chat"],
        market_price_version_id: template.data.currentPriceVersionId,
      });
    let linking: ReturnType<typeof listing> | undefined;
    let publication: string | undefined;
    try {
      await h.conDb.begin(async (tx) => {
        const [conn] = await tx<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid, pg_advisory_xact_lock(88421106, hashtext(${model}))
        `;
        linking = listing();
        const deadline = performance.now() + 3000;
        while (performance.now() < deadline) {
          const [result] = await h.conDb<{ is_waiting: boolean }[]>`
            SELECT EXISTS(
              SELECT 1 FROM pg_locks
              WHERE locktype = 'advisory' AND NOT granted AND ${conn!.pid} = ANY(pg_blocking_pids(pid))
            ) AS is_waiting
          `;
          if (result?.is_waiting) break;
          await Bun.sleep(5);
        }
        const [waiting] = await h.conDb<{ count: number }[]>`
          SELECT count(*)::int AS count FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND ${conn!.pid} = ANY(pg_blocking_pids(pid))
        `;
        expect(waiting?.count).toBe(1);
        const published = await h.adminApi<{ currentPriceVersionId: string }>(
          "PATCH",
          "/admin/v1/pricing-templates/" + template.data.id,
          adminAccess,
          { rates: { input_tokens: { numerator: "7", denominator: "1" } } },
        );
        expect(published.status).toBe(200);
        publication = published.data.currentPriceVersionId;
        expect(publication).not.toBe(template.data.currentPriceVersionId);
      });
      expect((await linking)?.status).toBe(201);
      const [market] =
        await h.conDb`SELECT market_price_version_id::text AS id, (p.rates #>> '{}')::jsonb->'input_tokens'->>'numerator' AS numerator FROM public.model_catalog LEFT JOIN public.price_version_snapshots p ON p.id = market_price_version_id WHERE name = ${model}`;
      expect(market).toMatchObject({ id: publication, numerator: "7" });
    } finally {
      await Promise.allSettled([linking]);
    }
  });

  test.each(["previous", "requested"] as const)(
    "symptom: publishing the %s template during a rejected route edit strands the prior binding",
    async (publishedSide) => {
      const model = `rollback-${crypto.randomUUID()}`;
      const check = async (status: number, method: string, path: string, body: object) => {
        const reply = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
          method,
          `/admin/v1/${path}`,
          adminAccess,
          body,
        );
        expect(reply.status, JSON.stringify(reply.data)).toBe(status);
        return reply.data;
      };
      const createTemplate = (suffix: string) =>
        check(201, "POST", "pricing-templates", {
          name: model + suffix,
          side: "CUSTOMER",
          currency: "USD",
          rates: { input_tokens: { numerator: "2", denominator: "1" } },
          ceilings: { input_tokens: "100" },
        });
      const previous = await createTemplate("-previous");
      const requested = await createTemplate("-requested");
      await check(201, "POST", "models", {
        name: model,
        display_name: model,
        operations: ["chat"],
      });
      const route = await check(201, "POST", "routes", {
        model_name: model,
        channel_id: channelId,
        upstream_model: model,
        operation_allowlist: ["chat"],
        billing_template_id: previous.id,
        cost_version_id: supplierPriceId,
        retry_policy: { max_attempts: 1 },
      });
      const paused = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (init?.method === "PUT" && new URL(url).pathname === "/internal/v1/routes") {
          const command = JSON.parse(String(init.body));
          if (command.id === route.id && command.retry_policy.max_attempts === 3) {
            paused.resolve();
            await resume.promise;
            return Response.json(
              { error: { code: "invalid_route", message: "Route rejected" } },
              { status: 400 },
            );
          }
        }
        return forward();
      });
      const edit = check(400, "PATCH", `routes/${route.id}`, {
        billing_template_id: requested.id,
        retry_policy: { max_attempts: 3 },
      });
      let publish: ReturnType<typeof check> | undefined;
      try {
        await Promise.race([
          paused.promise,
          edit.then(() => {
            throw new Error("The rejected route edit did not reach Gateway");
          }),
        ]);
        const template = publishedSide === "previous" ? previous : requested;
        publish = check(200, "PATCH", `pricing-templates/${template.id}`, {
          rates: { input_tokens: { numerator: "7", denominator: "1" } },
        });
        const deadline = performance.now() + 3000;
        let publicationReachedBinding = false;
        do {
          const [wait] = await h.conDb`SELECT (EXISTS (
            SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
            AND objid = hashtext(${template.id})::oid AND cardinality(pg_blocking_pids(pid)) > 0
          ) OR EXISTS (
            SELECT 1 FROM public.pricing_templates WHERE id = ${template.id}::uuid
            AND current_price_version_id <> ${template.currentPriceVersionId}::uuid
          )) AS reached_binding`;
          publicationReachedBinding = wait?.reached_binding === true;
          if (!publicationReachedBinding) await Bun.sleep(5);
        } while (!publicationReachedBinding && performance.now() < deadline);
        expect(publicationReachedBinding).toBe(true);
        resume.resolve();
        const [, publication] = await Promise.all([edit, publish]);
        const expectedPrice =
          publishedSide === "previous"
            ? publication.currentPriceVersionId
            : previous.currentPriceVersionId;
        const expected = { billing_price_id: expectedPrice, max_attempts: "1" };
        const [consoleRoute] = await h.conDb`
          SELECT billing_price_id::text, (retry_policy #>> '{}')::jsonb->>'max_attempts' AS max_attempts, sync_status
          FROM public.routes WHERE id = ${route.id}::uuid`;
        const [gatewayRoute] = await h.gwDb`
          SELECT billing_price_id::text, retry_policy->>'max_attempts' AS max_attempts
          FROM public.routes WHERE id = ${route.id}::uuid`;
        expect(consoleRoute).toMatchObject({ ...expected, sync_status: "SYNCED" });
        expect(gatewayRoute).toMatchObject(expected);
      } finally {
        resume.resolve();
        await Promise.allSettled([edit, publish]);
        h.setGatewayInterceptor(null);
      }
    },
  );

  test.each([
    ["POST", "CUSTOMER"],
    ["POST", "SUPPLIER"],
    ["PATCH", "CUSTOMER"],
    ["PATCH", "SUPPLIER"],
  ] as const)(
    "symptom: %s binding a %s price template can persist the old price during publication",
    async (method, side) => {
      const model = `binding-${crypto.randomUUID()}`;
      const oldRates = { input_tokens: { numerator: "2", denominator: "1" } };
      const newRates = { input_tokens: { numerator: "7", denominator: "1" } };
      const ceilings = { input_tokens: "100" };
      const tpl = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
        "POST",
        "/admin/v1/pricing-templates",
        adminAccess,
        {
          name: model,
          side,
          currency: "USD",
          rates: oldRates,
          ceilings,
        },
      );
      expect(tpl.status).toBe(201);
      const modelResult = await h.adminApi("POST", "/admin/v1/models", adminAccess, {
        name: model,
        display_name: model,
        operations: ["chat"],
      });
      expect(modelResult.status, JSON.stringify(modelResult.data)).toBe(201);
      const newRoute = {
        model_name: model,
        channel_id: channelId,
        upstream_model: model,
        operation_allowlist: ["chat"],
      };
      const explicit = { billing_price_id: customerPriceId, cost_version_id: supplierPriceId };
      const templateId = method === "PATCH" ? tpl.data.id.toUpperCase() : tpl.data.id;
      const bound =
        side === "CUSTOMER"
          ? { billing_template_id: templateId }
          : { cost_template_id: templateId };
      const pricing =
        side === "CUSTOMER"
          ? { ...bound, cost_version_id: supplierPriceId }
          : { ...bound, billing_price_id: customerPriceId };
      let existingId: string | undefined;
      if (method === "PATCH") {
        const created = await h.adminApi<{ id: string }>("POST", "/admin/v1/routes", adminAccess, {
          ...newRoute,
          ...explicit,
        });
        expect(created.status).toBe(201);
        existingId = created.data.id;
      }

      const edit = () =>
        existingId
          ? h.adminApi<{ id: string }>(
              "PATCH",
              `/admin/v1/routes/${existingId}`,
              adminAccess,
              bound,
            )
          : h.adminApi<{ id: string }>("POST", "/admin/v1/routes", adminAccess, {
              ...newRoute,
              ...pricing,
            });
      const publish = () =>
        h.adminApi<{ currentPriceVersionId: string }>(
          "PATCH",
          `/admin/v1/pricing-templates/${tpl.data.id}`,
          adminAccess,
          { rates: newRates },
        );
      let editing: ReturnType<typeof edit> | undefined;
      let publishing: ReturnType<typeof publish> | undefined;
      try {
        await h.conDb.begin(async (tx) => {
          const [connection] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          if (existingId)
            await tx`SELECT id FROM public.routes WHERE id = ${existingId}::uuid FOR UPDATE`;
          else await tx`SELECT name FROM public.model_catalog WHERE name = ${model} FOR UPDATE`;
          editing = edit();
          const waitForBlockedCall = async (blocker: number, completed: () => boolean) => {
            const deadline = performance.now() + 3000;
            while (!completed() && performance.now() < deadline) {
              const [waiting] = await h.conDb<{ pid: number }[]>`
                SELECT pid FROM pg_stat_activity WHERE datname = current_database()
                AND ${blocker} = ANY(pg_blocking_pids(pid))
              `;
              if (waiting) return waiting.pid;
              await Bun.sleep(5);
            }
            if (!completed()) throw new Error(`No pricing operation blocked on ${blocker}`);
          };
          let editFinished = false;
          void editing.then(
            () => {
              editFinished = true;
            },
            () => {
              editFinished = true;
            },
          );
          const editingPid = await waitForBlockedCall(connection!.pid, () => editFinished);
          if (editingPid === undefined) {
            throw new Error(
              `Route binding finished before acquiring the row lock: ${JSON.stringify(await editing)}`,
            );
          }
          let publishFinished = false;
          publishing = publish();
          void publishing.then(
            () => {
              publishFinished = true;
            },
            () => {
              publishFinished = true;
            },
          );
          await waitForBlockedCall(editingPid, () => publishFinished);
        });
        const [route, template] = await Promise.all([editing!, publishing!]);
        expect(route.status, JSON.stringify(route.data)).toBe(method === "POST" ? 201 : 200);
        expect(template.status, JSON.stringify(template.data)).toBe(200);
        const newPrice = template.data.currentPriceVersionId;
        expect(newPrice).not.toBe(tpl.data.currentPriceVersionId);
        const expected = {
          billing_price_id: side === "CUSTOMER" ? newPrice : customerPriceId,
          cost_version_id: side === "SUPPLIER" ? newPrice : supplierPriceId,
        };
        const consoleRoute = await h.conDb`
          SELECT billing_price_id::text, cost_version_id::text, sync_status
          FROM public.routes WHERE id = ${route.data.id}::uuid`;
        expect([...consoleRoute]).toEqual([{ ...expected, sync_status: "SYNCED" }]);
        const gatewayRoute = await h.gwDb`
          SELECT billing_price_id::text, cost_version_id::text FROM public.routes WHERE id = ${route.data.id}::uuid`;
        expect([...gatewayRoute]).toEqual([expected]);
      } finally {
        await Promise.allSettled([editing, publishing]);
      }
    },
  );

  test("symptom: updating a pricing template leaves existing routes pinned to old price versions", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const custTpl = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
      "POST",
      "/admin/v1/pricing-templates",
      adminAccess,
      {
        name: `Auto Propagate Customer ${suffix}`,
        side: "CUSTOMER",
        currency: "USD",
        rates: {
          input_tokens: { numerator: "4000000000000000000", denominator: "1000000" },
          output_tokens: { numerator: "16000000000000000000", denominator: "1000000" },
        },
        ceilings: {},
      },
    );
    expect(custTpl.status).toBe(201);
    const custV1 = custTpl.data.currentPriceVersionId;

    const supTpl = await h.adminApi<{ id: string; currentPriceVersionId: string }>(
      "POST",
      "/admin/v1/pricing-templates",
      adminAccess,
      {
        name: `Auto Propagate Supplier ${suffix}`,
        side: "SUPPLIER",
        currency: "CNY",
        rates: {
          input_tokens: { numerator: "5000000000000000000", denominator: "1000000" },
          output_tokens: { numerator: "20000000000000000000", denominator: "1000000" },
        },
        ceilings: {},
      },
    );
    expect(supTpl.status).toBe(201);
    const supV1 = supTpl.data.currentPriceVersionId;

    const modelName = `propagate-${suffix}`;
    const model = await h.adminApi("POST", "/admin/v1/models", adminAccess, {
      name: modelName,
      display_name: `Propagate ${suffix}`,
      operations: ["chat"],
      market_price_version_id: custTpl.data.currentPriceVersionId,
    });
    expect(model.status).toBe(201);

    const boundRoute = await h.adminApi<{ id: string }>("POST", "/admin/v1/routes", adminAccess, {
      model_name: modelName,
      channel_id: channelId,
      upstream_model: `bound-${suffix}`,
      operation_allowlist: ["chat"],
      billing_template_id: custTpl.data.id,
      cost_template_id: supTpl.data.id,
    });
    expect(boundRoute.status).toBe(201);

    const unrelatedRoute = await h.adminApi<{ id: string }>(
      "POST",
      "/admin/v1/routes",
      adminAccess,
      {
        model_name: modelName,
        channel_id: channelId,
        upstream_model: `unrelated-${suffix}`,
        operation_allowlist: ["chat"],
        billing_price_id: customerPriceId,
        cost_version_id: supplierPriceId,
      },
    );
    expect(unrelatedRoute.status).toBe(201);

    const lockedRoute = await h.adminApi<{ id: string }>("POST", "/admin/v1/routes", adminAccess, {
      model_name: modelName,
      channel_id: channelId,
      upstream_model: `locked-${suffix}`,
      operation_allowlist: ["chat"],
      billing_template_id: custTpl.data.id,
      cost_template_id: supTpl.data.id,
    });
    expect(lockedRoute.status).toBe(201);

    const pendingReleaseId = crypto.randomUUID();
    await h.conDb`
      INSERT INTO public.route_release_requests (id, model_name, actor_user_id, actor_email, digest, intent, state)
      VALUES (${pendingReleaseId}::uuid, ${modelName}, ${crypto.randomUUID()}::uuid, 'admin@example.com', 'digest', '{}'::jsonb, 'PENDING')
    `;
    await h.conDb`
      UPDATE public.routes SET pending_release_id = ${pendingReleaseId}::uuid WHERE id = ${lockedRoute.data.id}::uuid
    `;

    try {
      const custUpdated = await h.adminApi<{
        syncStatus: string;
        currentPriceVersionId: string;
      }>("PATCH", `/admin/v1/pricing-templates/${custTpl.data.id}`, adminAccess, {
        rates: {
          input_tokens: { numerator: "2000000000000000000", denominator: "1000000" },
          output_tokens: { numerator: "8000000000000000000", denominator: "1000000" },
        },
        ceilings: { input_tokens: "200000", output_tokens: "32768" },
      });
      expect(custUpdated.status).toBe(200);
      expect(custUpdated.data.syncStatus).toBe("SYNCED");
      const custV2 = custUpdated.data.currentPriceVersionId;
      expect(custV2).not.toBe(custV1);

      const gwBoundAfterCust = await h.gwDb<
        { billing_price_id: string; cost_version_id: string }[]
      >`
        SELECT billing_price_id::text, cost_version_id::text FROM public.routes WHERE id = ${boundRoute.data.id}::uuid
      `;
      expect([...gwBoundAfterCust]).toEqual([{ billing_price_id: custV2, cost_version_id: supV1 }]);

      const conBoundAfterCust = await h.conDb<
        { billing_price_id: string; cost_version_id: string; sync_status: string }[]
      >`
        SELECT billing_price_id::text, cost_version_id::text, sync_status FROM public.routes WHERE id = ${boundRoute.data.id}::uuid
      `;
      expect([...conBoundAfterCust]).toEqual([
        { billing_price_id: custV2, cost_version_id: supV1, sync_status: "SYNCED" },
      ]);

      const modelsRes = await h.adminApi<{
        items: {
          name: string;
          marketPriceVersionId: string | null;
          marketPrice: { rates: { input_tokens?: { numerator: string; denominator: string } } };
        }[];
      }>("GET", "/admin/v1/models", adminAccess);
      expect(modelsRes.status).toBe(200);
      const updatedModel = modelsRes.data.items.find((item) => item.name === modelName);
      expect(updatedModel).toMatchObject({
        name: modelName,
        marketPriceVersionId: custV2,
        marketPrice: {
          rates: {
            input_tokens: { numerator: "2000000000000000000", denominator: "1000000" },
          },
        },
      });

      const gwUnrelated = await h.gwDb<{ billing_price_id: string; cost_version_id: string }[]>`
        SELECT billing_price_id::text, cost_version_id::text FROM public.routes WHERE id = ${unrelatedRoute.data.id}::uuid
      `;
      expect([...gwUnrelated]).toEqual([
        { billing_price_id: customerPriceId, cost_version_id: supplierPriceId },
      ]);

      const gwLockedAfterCust = await h.gwDb<
        { billing_price_id: string; cost_version_id: string }[]
      >`
        SELECT billing_price_id::text, cost_version_id::text FROM public.routes WHERE id = ${lockedRoute.data.id}::uuid
      `;
      expect([...gwLockedAfterCust]).toEqual([
        { billing_price_id: custV1, cost_version_id: supV1 },
      ]);

      const supUpdated = await h.adminApi<{
        syncStatus: string;
        currentPriceVersionId: string;
      }>("PATCH", `/admin/v1/pricing-templates/${supTpl.data.id}`, adminAccess, {
        ceilings: { input_tokens: "200000", output_tokens: "32768" },
      });
      expect(supUpdated.status).toBe(200);
      expect(supUpdated.data.syncStatus).toBe("SYNCED");
      const supV2 = supUpdated.data.currentPriceVersionId;
      expect(supV2).not.toBe(supV1);

      const gwBoundAfterSup = await h.gwDb<{ billing_price_id: string; cost_version_id: string }[]>`
        SELECT billing_price_id::text, cost_version_id::text FROM public.routes WHERE id = ${boundRoute.data.id}::uuid
      `;
      expect([...gwBoundAfterSup]).toEqual([{ billing_price_id: custV2, cost_version_id: supV2 }]);

      const gwLockedAfterSup = await h.gwDb<
        { billing_price_id: string; cost_version_id: string }[]
      >`
        SELECT billing_price_id::text, cost_version_id::text FROM public.routes WHERE id = ${lockedRoute.data.id}::uuid
      `;
      expect([...gwLockedAfterSup]).toEqual([{ billing_price_id: custV1, cost_version_id: supV1 }]);

      let dropRouteOnce = true;
      h.setGatewayInterceptor(async (url, init, forward) => {
        if (
          dropRouteOnce &&
          init?.method === "PUT" &&
          new URL(url).pathname === "/internal/v1/routes"
        ) {
          dropRouteOnce = false;
          return new Response("route sync unavailable", { status: 503 });
        }
        return forward();
      });

      const custUpdated3 = await h.adminApi<{
        syncStatus: string;
        currentPriceVersionId: string;
      }>("PATCH", `/admin/v1/pricing-templates/${custTpl.data.id}`, adminAccess, {
        ceilings: { input_tokens: "200000", output_tokens: "65536" },
      });
      h.setGatewayInterceptor(null);

      expect(dropRouteOnce).toBe(false);
      expect(custUpdated3.status).toBe(200);
      expect(custUpdated3.data.syncStatus).toBe("SYNCED");
      const custV3 = custUpdated3.data.currentPriceVersionId;
      expect(custV3).not.toBe(custV2);

      const conBoundFailed = await h.conDb<{ billing_price_id: string; sync_status: string }[]>`
        SELECT billing_price_id::text, sync_status FROM public.routes WHERE id = ${boundRoute.data.id}::uuid
      `;
      expect([...conBoundFailed]).toEqual([{ billing_price_id: custV3, sync_status: "FAILED" }]);

      const rec = await h.adminApi("POST", "/admin/v1/sync/reconcile", adminAccess);
      expect(rec.status).toBe(200);

      const gwBoundRecovered = await h.gwDb<
        { billing_price_id: string; cost_version_id: string }[]
      >`
        SELECT billing_price_id::text, cost_version_id::text FROM public.routes WHERE id = ${boundRoute.data.id}::uuid
      `;
      expect([...gwBoundRecovered]).toEqual([{ billing_price_id: custV3, cost_version_id: supV2 }]);

      const conBoundRecovered = await h.conDb<{ billing_price_id: string; sync_status: string }[]>`
        SELECT billing_price_id::text, sync_status FROM public.routes WHERE id = ${boundRoute.data.id}::uuid
      `;
      expect([...conBoundRecovered]).toEqual([{ billing_price_id: custV3, sync_status: "SYNCED" }]);

      const immutableV1 = await h.gwDb<{ id: string }[]>`
        SELECT id::text FROM public.price_versions WHERE id = ${custV1}::uuid
      `;
      expect([...immutableV1]).toEqual([{ id: custV1 }]);
    } finally {
      h.setGatewayInterceptor(null);
      await h.conDb`UPDATE public.routes SET pending_release_id = NULL WHERE id = ${lockedRoute.data.id}::uuid`;
      await h.conDb`DELETE FROM public.route_release_requests WHERE id = ${pendingReleaseId}::uuid`;
    }
  });
}
