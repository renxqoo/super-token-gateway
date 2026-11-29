import { expect, test } from "bun:test";
import { withBuiltinProviderFixture } from "../../../../tests/integration/gateway-builtin-provider-fixture.ts";
import { registerGatewayFixture } from "../../../../tests/integration/gateway-fixture.ts";
import { runSdk, verifySettlements } from "./sdk-fixture.ts";
import { chatJson, parallelWeatherResponse, pausedChatStream } from "../fixtures/chat-upstream.ts";
import { waitFor } from "../../../../tests/integration/adversarial-billing-fixture.ts";

registerGatewayFixture();

test("LiteLLM Responses sends a tool image through native, Claude, and compatible Chat routes", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
    const toolImageUrl = "https://example.invalid/forecast.png";
    const routes = [
      { provider: "openai", path: "/openai/v1/responses" },
      { provider: "anthropic", path: "/anthropic/v1/messages" },
      { provider: "minimax", path: "/minimax/v1/text/chatcompletion_v2", mode: "compat" },
      { provider: "minimax", path: "/minimax/v1/text/chatcompletion_v2", mode: "strict" },
    ] as const;
    const cases = [];
    for (const route of routes) {
      const mode = "mode" in route ? route.mode : undefined;
      const alias = `sdk-tool-image-${route.provider}-${mode ?? "native"}`;
      const output = `Received the forecast through ${route.provider}`;
      await addModel(
        alias,
        [
          {
            provider: route.provider,
            upstreamModel: alias,
            scenario: { weatherAgent: true, weatherImageUrl: toolImageUrl, output, chunkBytes: 7 },
            ...(mode ? { requestPolicy: { conversion_mode: mode } } : {}),
          },
        ],
        ["responses"],
      );
      cases.push({
        alias,
        protocol: "responses",
        output,
        tool_image_url: toolImageUrl,
        reject_image: mode === "strict",
      });
    }
    const { exchanges, report } = await runSdk(runtime, key, "agent", cases);
    expect(report).toEqual(
      cases.flatMap(({ alias, protocol }) =>
        [false, true].map((stream) => ({ alias, protocol, stream })),
      ),
    );
    expect(exchanges.map(({ status }) => status)).toEqual([
      200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 422, 200, 422,
    ]);
    expect(requests.map(({ path }) => path)).toEqual(
      routes.flatMap((route) =>
        Array.from(
          { length: "mode" in route && route.mode === "strict" ? 2 : 4 },
          () => route.path,
        ),
      ),
    );
    expect(
      exchanges.flatMap(({ droppedFields }, index) =>
        droppedFields?.split(",").includes("function_call_output.image_role") ? [index] : [],
      ),
    ).toEqual([9, 11]);
    for (const { requestId, status, errorCode } of exchanges) {
      expect(requestId).toBeTruthy();
      if (status === 422) {
        expect(errorCode).toBe("conversion_loss");
        const billing = await runtime.queries.getRequestBilling(requestId!);
        expect(billing.hold).toBeNull();
        expect(billing.charge).toBeNull();
      }
    }
    await verifySettlements(
      runtime,
      exchanges.filter(({ status }) => status === 200),
      14,
    );
  });
});

test("LiteLLM Chat preserves parallel tool IDs when streaming deltas interleave and results return out of order", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
    const providers = ["openai", "anthropic"] as const;
    const cases = [];
    for (const provider of providers) {
      const alias = `sdk-parallel-${provider}`;
      const output = "北京 17°C, 上海 23°C";
      await addModel(alias, [
        {
          provider,
          upstreamModel: alias,
          scenario: { output },
          respond: (_request, body) => parallelWeatherResponse(body, provider),
        },
      ]);
      cases.push({ alias, protocol: "chat", output, cities: ["北京", "上海"] });
    }
    const { exchanges } = await runSdk(runtime, key, "agent", cases);
    expect(requests).toHaveLength(8);
    for (const [index, provider] of providers.entries()) {
      for (let offset = 0; offset < 4; offset += 2) {
        const first = requests[index * 4 + offset]!.body;
        const second = requests[index * 4 + offset + 1]!.body;
        const messages = second.messages as {
          role: string;
          content: unknown;
          tool_call_id?: string;
        }[];
        let outputs;
        if (provider === "openai") {
          expect(first.parallel_tool_calls).toBe(true);
          outputs = messages
            .filter(({ role }) => role === "tool")
            .map(({ tool_call_id, content }) => [tool_call_id, JSON.parse(String(content))]);
        } else {
          expect(first.tool_choice).toMatchObject({ disable_parallel_tool_use: false });
          const blocks = messages.at(-1)!.content as {
            type: string;
            tool_use_id: string;
            content: string;
          }[];
          outputs = blocks
            .filter(({ type }) => type === "tool_result")
            .map(({ tool_use_id, content }) => [tool_use_id, JSON.parse(content)]);
        }
        expect(outputs).toEqual([
          ["call_shanghai", { city: "上海", temperature_c: 23 }],
          ["call_beijing", { city: "北京", temperature_c: 17 }],
        ]);
      }
    }
    await verifySettlements(runtime, exchanges, 8);
  });
});

test.each([
  ["visible with estimate", true, true],
  ["visible without estimate", true, false],
  ["before visible output", false, true],
] as const)(
  "closing a real HTTP stream after dispatch releases resources (%s)",
  async (_name, visibleText, estimatedSettlement) => {
    await withBuiltinProviderFixture(
      async ({ runtime, key, addModel, requests }) => {
        const alias = `sdk-cancel-${visibleText}-${estimatedSettlement}`;
        const text = visibleText ? "partial forecast" : "";
        const checkReplay = visibleText && !estimatedSettlement;
        const shouldCharge = visibleText && estimatedSettlement;
        let upstreamCancelled = false;
        await addModel(alias, [
          {
            provider: "openai",
            upstreamModel: `${alias}-primary`,
            scenario: {},
            respond: () =>
              pausedChatStream(text, () => {
                upstreamCancelled = true;
              }),
          },
          {
            provider: "anthropic",
            upstreamModel: `${alias}-backup`,
            priority: 5,
            scenario: { output: "Unexpected backup" },
          },
        ]);
        const { report, exchanges } = await runSdk(runtime, key, "boundaries", [
          {
            alias,
            cancel: true,
            check_replay: checkReplay,
            close_before_text: !visibleText,
            headers: { "Idempotency-Key": crypto.randomUUID() },
          },
        ]);
        expect(report).toEqual({ text, replay_statuses: checkReplay ? [409, 409] : [] });
        expect(exchanges.map(({ status, errorCode }) => [status, errorCode])).toEqual(
          checkReplay
            ? [
                [200, undefined],
                [409, "idempotency_in_progress"],
                [409, "idempotency_conflict"],
              ]
            : [[200, undefined]],
        );
        const requestId = exchanges[0]!.requestId;
        expect(requestId).toBeTruthy();
        if (checkReplay) {
          expect(exchanges[1]!.requestId).toBe(requestId);
          const conflictRequestId = exchanges[2]!.requestId;
          expect(conflictRequestId).toBeTruthy();
          expect(conflictRequestId).not.toBe(requestId);
          expect(await runtime.queries.getRequestBilling(conflictRequestId!)).toMatchObject({
            hold: null,
            charge: null,
          });
        }
        const state = shouldCharge ? "SETTLED" : "UNKNOWN";
        await waitFor(
          async () =>
            upstreamCancelled &&
            runtime.lifecycle.size === 0 &&
            (await runtime.queries.getRequestBilling(requestId!)).hold?.state === state,
        );
        expect(requests.map(({ body }) => body.model)).toEqual([`${alias}-primary`]);
        const { hold, charge } = await runtime.queries.getRequestBilling(requestId!);
        if (shouldCharge) {
          expect(charge?.outcome).toBe("SETTLED");
          expect(BigInt(charge!.customerAtoms)).toBeGreaterThan(0n);
          expect(BigInt(charge!.customerAtoms)).toBeLessThanOrEqual(BigInt(hold!.heldAtoms));
          expect(BigInt(charge!.usage.output_tokens!)).toBeGreaterThan(0n);
        } else {
          expect(charge).toBeNull();
          expect(
            await runtime.ledger.resolveRequest({
              request_id: requestId!,
              action: "RELEASE",
              actor: "fixture",
              reason: "Cancelled mock request with no confirmed upstream completion",
            }),
          ).toMatchObject({ state: "RELEASED" });
        }
        expect(await runtime.ledger.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      },
      { streamEstimatedSettlement: estimatedSettlement },
    );
  },
);

test("LiteLLM respects key scope and trusted peer boundaries, then a valid request still settles", async () => {
  await withBuiltinProviderFixture(
    async ({ runtime, key, addKey, addModel, requests }) => {
      const alias = "sdk-ingress";
      await addModel(alias, [
        { provider: "openai", upstreamModel: "ingress-upstream", scenario: { output: "accepted" } },
      ]);
      const [operatorOnly, otherModel, networkOnly, valid] = await Promise.all([
        addKey({ operations: ["responses"] }),
        addKey({ models: ["a-different-model"] }),
        addKey({ allowed_cidrs: ["203.0.113.0/24"] }),
        addKey({ models: [alias], operations: ["chat"], allowed_cidrs: ["127.0.0.0/8"] }),
      ]);
      const marker = "oversize-fixture-marker";
      const { report, exchanges } = await runSdk(runtime, key, "boundaries", [
        { alias, key: operatorOnly },
        { alias, key: otherModel },
        { alias, key: networkOnly, headers: { "x-forwarded-for": "203.0.113.77" } },
        { alias, wire: "malformed" },
        { alias, wire: "invalid_utf8" },
        { alias, wire: "chunked" },
        { alias, key: valid, message: marker.repeat(200) },
        { alias, key: valid },
      ]);
      expect(report).toEqual([403, 403, 403, 400, 400, 413, 413, "accepted"]);
      expect(exchanges.map(({ status, errorCode }) => [status, errorCode])).toEqual([
        [403, "operation_not_allowed"],
        [403, "model_not_allowed"],
        [403, "ip_not_allowed"],
        [400, "invalid_request"],
        [400, "invalid_request"],
        [413, "body_too_large"],
        [413, "body_too_large"],
        [200, undefined],
      ]);
      expect(exchanges[6]!.errorBody).not.toContain(marker);
      expect(requests.map(({ body }) => body.model)).toEqual(["ingress-upstream"]);
      for (const { requestId } of exchanges.slice(0, -1)) {
        expect(requestId).toBeTruthy();
        expect(await runtime.queries.getRequestBilling(requestId!)).toMatchObject({
          hold: null,
          charge: null,
        });
      }
      await verifySettlements(runtime, exchanges.slice(-1), 1);
    },
    { maxBodyBytes: 2048 },
  );
});

test("LiteLLM surfaces upstream framing, encoding and usage failures without charging", async () => {
  await withBuiltinProviderFixture(async ({ runtime, key, addModel, requests }) => {
    let unexpectedStreamCancelled = false;
    const cases = [
      {
        alias: "sdk-json-on-stream",
        stream: true,
        code: "invalid_upstream",
        state: "UNKNOWN",
        respond: chatJson,
      },
      {
        alias: "sdk-sse-on-json",
        stream: false,
        code: "invalid_upstream",
        state: "UNKNOWN",
        respond: () =>
          pausedChatStream("Unexpected SSE", () => {
            unexpectedStreamCancelled = true;
          }),
      },
      {
        alias: "sdk-invalid-upstream-utf8",
        stream: false,
        code: "invalid_upstream_json",
        state: "UNKNOWN",
        respond: () =>
          new Response(Uint8Array.of(123, 255, 125), {
            headers: { "content-type": "application/json" },
          }),
      },
      {
        alias: "sdk-upstream-without-usage",
        stream: false,
        code: "invalid_upstream_usage",
        state: "UNKNOWN",
        scenario: { omitUsage: true },
      },
      {
        alias: "sdk-rejected-upstream-key",
        stream: false,
        code: "upstream_auth_error",
        state: "RELEASED",
        scenario: { status: 401 },
      },
    ] as const;
    for (const item of cases) {
      await addModel(item.alias, [
        {
          provider: "openai",
          upstreamModel: item.alias,
          scenario: "scenario" in item ? item.scenario : {},
          ...("respond" in item ? { respond: item.respond } : {}),
        },
      ]);
    }
    const { report, exchanges } = await runSdk(
      runtime,
      key,
      "boundaries",
      cases.map(({ alias, stream }) => ({ alias, stream })),
    );
    expect(report).toEqual([502, 502, 502, 502, 502]);
    expect(exchanges.map(({ errorCode }) => errorCode)).toEqual(cases.map(({ code }) => code));
    expect(exchanges[4]!.errorBody).not.toContain("mock-secret-error-must-not-persist");
    expect(requests.map(({ body }) => body.model)).toEqual(cases.map(({ alias }) => alias));
    await waitFor(async () => unexpectedStreamCancelled && runtime.lifecycle.size === 0);
    for (const [index, { requestId }] of exchanges.entries()) {
      expect(requestId).toBeTruthy();
      const state = cases[index]!.state;
      expect(await runtime.queries.getRequestBilling(requestId!)).toMatchObject({
        hold: { state },
        charge: null,
      });
      if (state === "UNKNOWN") {
        expect(
          await runtime.ledger.resolveRequest({
            request_id: requestId!,
            action: "RELEASE",
            actor: "fixture",
            reason: "Mock returned no verified usage",
          }),
        ).toMatchObject({ state: "RELEASED" });
      }
    }
    expect(await runtime.ledger.auditConservation()).toMatchObject({
      ok: true,
      open_holds: 0,
      unknown_holds: 0,
    });
  });
});
