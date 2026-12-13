import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  createIntelligentRoutingFixture,
  internalCall,
  seedRoutingProperty,
  startMockUpstream,
} from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("route_recovery");

test.each([401, 402, 404, 200, "stream", "account", "auto"].map((status) => ({ status })))(
  "symptom: an upstream $status rejection returns to ordinary routing without proof",
  async ({ status }) => {
    let quotaAvailable = false;
    const verificationStarted = Promise.withResolvers<void>();
    const releaseVerification = Promise.withResolvers<void>();
    let holdVerification = false;
    const inference: string[] = [];
    const providerError =
      status === 401
        ? "invalid_api_key"
        : status === 404
          ? "model_not_found"
          : "insufficient_quota";
    const gatewayError =
      status === 401
        ? "upstream_auth_error"
        : status === 404
          ? "upstream_model_unavailable"
          : "upstream_quota_depleted";
    const upstream = startMockUpstream("isolated", async (request) => {
      const path = new URL(request.url).pathname;
      if (request.method === "GET") return Response.json({ data: [{ id: "m" }] });
      const body = (await request.json()) as { model: string; stream?: boolean };
      if (body.model === "m")
        expect(
          path.endsWith(status === 404 && quotaAvailable ? "/new-route" : "/routed-health"),
        ).toBe(true);
      inference.push(body.model);
      if (body.model === "m" && !quotaAvailable) {
        const error = { error: { code: providerError } };
        if (status === "stream")
          return new Response(`event: error\ndata: ${JSON.stringify(error)}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          });
        return Response.json(error, { status: typeof status === "number" ? status : 402 });
      }
      if (holdVerification && body.model === "m") {
        verificationStarted.resolve();
        await releaseVerification.promise;
      }
      if (body.stream)
        return new Response(
          [
            'data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant","content":"verified"}}]}',
            'data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1,"total_tokens":3}}',
            "data: [DONE]",
          ].join("\n\n") + "\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      return Response.json({
        id: "probe-result",
        object: "chat.completion",
        model: body.model,
        choices: [
          { index: 0, message: { role: "assistant", content: "verified" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
      });
    });
    const runtime = createGatewayRuntime({
      config: fx.makeConfig(),
      db: fx.db,
      wasmExecutor: null,
    });
    const cold = createGatewayRuntime({ config: fx.makeConfig(), db: fx.db, wasmExecutor: null });
    let startedCold = false;
    try {
      await runtime.start();
      const fixture = await seedRoutingProperty(runtime, [
        {
          upstream,
          cost: 1,
          retryPolicy: {},
          ...(status === "auto"
            ? { channelPolicy: { health_probe: { mode: "chat_minimal" } } }
            : {}),
          adapterOverrides: {
            path_override: "/routed-health",
            ...(status === "account"
              ? {
                  error_rules: [
                    {
                      when_http_status: [402],
                      path: "error.code",
                      equals: "insufficient_quota",
                      retry_kind: "quota_depleted",
                      health_scope: "account",
                    },
                  ],
                }
              : {}),
          },
        },
      ]);
      const isolated = runtime.snapshot.get().routesByModel.get(fixture.model)![0]!;
      const sibling = fixture.model + "-sibling";
      const put = (path: string, body: object) =>
        internalCall(runtime.internalApp, "PUT", path, body);
      expect(
        (
          await put("/internal/v1/models", {
            name: sibling,
            operations: ["chat"],
            max_output_tokens: 16,
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await put("/internal/v1/routes", {
            model_name: sibling,
            channel_id: isolated.channel_id,
            upstream_model: "sibling",
            billing_price_id: isolated.billing_price_id,
            cost_version_id: isolated.cost_version_id,
            operation_allowlist: ["chat"],
          })
        ).status,
      ).toBe(200);

      const first = await fixture.request({ stream: status === "stream" }, {});
      if (status === "stream") {
        expect(first.status).toBe(200);
        expect(await first.text()).toContain("upstream_quota_depleted");
      } else {
        expect(first.status).toBe(502);
        expect(await first.json()).toMatchObject({ error: { code: gatewayError } });
      }
      const shared = status === "account" || status === 401;
      const siblingResponse = await fixture.request({ model: sibling }, {});
      expect(siblingResponse.status).toBe(shared ? 503 : 200);
      await siblingResponse.arrayBuffer();
      const sentBeforeRecovery = shared ? ["m"] : ["m", "sibling"];
      expect(inference).toEqual(sentBeforeRecovery);

      await fx.db`UPDATE public.route_quarantines SET retry_at = clock_timestamp() - interval '1 second'
      WHERE scope_id = ${isolated.id}::uuid`;
      await cold.start();
      startedCold = true;
      const request = () =>
        cold.publicApp.fetch(
          new Request("http://gateway.local/v1/chat/completions", {
            method: "POST",
            headers: {
              authorization: "Bearer " + fixture.apiKey,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              model: fixture.model,
              messages: [{ role: "user", content: "hello" }],
            }),
          }),
        );
      const path = `/internal/v1/channels/${isolated.channel_id}/probe`;
      expect(
        await internalCall(cold.internalApp, "POST", path, {
          mode: "models",
          recover_on_success: true,
        }),
      ).toMatchObject({ status: 200, data: { ok: true, recovered: false } });
      const blocked = await request();
      expect(blocked.status).toBe(503);
      expect(await blocked.json()).toMatchObject({ error: { code: "no_route" } });
      expect(inference).toEqual(sentBeforeRecovery);

      quotaAvailable = true;
      const verify = (app: typeof cold.internalApp) =>
        internalCall(app, "POST", path, {
          mode: "chat_minimal",
          route_id: isolated.id,
          operation: "chat",
          recover_on_success: true,
        });
      const assertEligibility = async (can_verify: boolean) => {
        const summary = await internalCall(
          cold.internalApp,
          "GET",
          "/internal/v1/health/channels/summary?channel_id=" +
            isolated.channel_id +
            "&model=" +
            encodeURIComponent(fixture.model),
        );
        expect(summary).toMatchObject({
          status: 200,
          data: {
            channels: [
              { route_quarantines: [{ route_id: isolated.id, operation: "chat", can_verify }] },
            ],
          },
        });
      };
      await assertEligibility(status !== 404);
      if (status === 404) {
        expect(await verify(cold.internalApp)).toMatchObject({ status: 409 });
        expect(inference).toEqual(sentBeforeRecovery);
        expect(
          (
            await put("/internal/v1/routes", {
              id: isolated.id,
              model_name: fixture.model,
              channel_id: isolated.channel_id,
              upstream_model: "m",
              billing_price_id: isolated.billing_price_id,
              cost_version_id: isolated.cost_version_id,
              operation_allowlist: ["chat"],
              adapter_overrides: { path_override: "/new-route" },
            })
          ).status,
        ).toBe(200);
        await cold.snapshot.load();
        await assertEligibility(true);
        expect(await verify(cold.internalApp)).toMatchObject({
          status: 200,
          data: { ok: true, recovered: true },
        });
      } else if (status === 402) {
        holdVerification = true;
        const attempted = verify(cold.internalApp);
        try {
          await Promise.race([
            verificationStarted.promise,
            attempted.then(({ status, data }) => {
              throw new Error(`Probe failed before dispatch: ${status} ${JSON.stringify(data)}`);
            }),
          ]);
          expect(await verify(runtime.internalApp)).toMatchObject({
            status: 409,
            data: { error: { code: "recovery_probe_unavailable" } },
          });
        } finally {
          holdVerification = false;
          releaseVerification.resolve();
        }
        expect(await attempted).toMatchObject({ status: 200, data: { ok: true, recovered: true } });
      } else if (status === 200) {
        holdVerification = true;
        const attempted = verify(cold.internalApp);
        const overridePath = `/internal/v1/channels/${isolated.channel_id}/runtime-override`;
        try {
          await Promise.race([
            verificationStarted.promise,
            attempted.then(({ status, data }) => {
              throw new Error(`Probe failed before dispatch: ${status} ${JSON.stringify(data)}`);
            }),
          ]);
          expect(
            (await internalCall(runtime.internalApp, "PUT", overridePath, { mode: "DRAINED" }))
              .status,
          ).toBe(200);
        } finally {
          holdVerification = false;
          releaseVerification.resolve();
        }
        expect(await attempted).toMatchObject({
          status: 200,
          data: { ok: true, recovered: false },
        });
        expect((await request()).status).toBe(503);
        expect(
          (await internalCall(runtime.internalApp, "PUT", overridePath, { mode: "NORMAL" })).status,
        ).toBe(200);
        await cold.snapshot.load();
        expect(await verify(cold.internalApp)).toMatchObject({
          status: 409,
          data: { error: { code: "recovery_probe_unavailable" } },
        });
        await assertEligibility(false);
        expect(inference).toEqual([...sentBeforeRecovery, "m"]);
        await fx.db`UPDATE public.route_quarantines SET retry_at = clock_timestamp() - interval '1 second'
          WHERE scope_id = ${isolated.id}::uuid`;
        expect(await verify(cold.internalApp)).toMatchObject({
          status: 200,
          data: { ok: true, recovered: true },
        });
      } else if (status === "auto") {
        expect(
          await internalCall(
            cold.internalApp,
            "POST",
            "/internal/v1/health/channels/probe-due",
            {},
          ),
        ).toMatchObject({ status: 200, data: { probed: 1 } });
      } else {
        expect(await verify(cold.internalApp)).toMatchObject({
          status: 200,
          data: { ok: true, recovered: true },
        });
      }
      expect((await request()).status).toBe(200);
      if (shared) expect((await fixture.request({ model: sibling }, {})).status).toBe(503);
      expect(inference).toEqual([
        ...sentBeforeRecovery,
        ...(status === 200 ? ["m"] : []),
        "m",
        "m",
      ]);
    } finally {
      await Promise.all([runtime.close(), upstream.stop(), startedCold ? cold.close() : undefined]);
    }
  },
);
