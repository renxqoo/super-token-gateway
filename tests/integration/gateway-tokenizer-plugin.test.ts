import { captureProviderChat } from "../fixtures/provider-billing/capture.ts";
import { expect, test } from "bun:test";
import { resolveWasmtimeLibraryPath } from "@gateway/plugin-engine";
import { encodeSSE } from "@gateway/protocol";
import { waitFor } from "./adversarial-billing-fixture.ts";
import { withBuiltinProviderFixture } from "./gateway-builtin-provider-fixture.ts";
import { db, internalCall, publishPlugins, registerGatewayFixture } from "./gateway-fixture.ts";
import { buildRealMatchWasm } from "./gateway-wasm-fixture.ts";

registerGatewayFixture();

test.each([
  ["beta", "alpha"],
  ["alpha", "gamma"],
] as const)(
  "symptom: tokenizer publication warms unbound revisions while binding %s then %s",
  async (first, second) => {
    const bound = [first, second];
    const compiled = new Set<string>();
    await withBuiltinProviderFixture(
      async ({ runtime, addModel }) => {
        const wasm = buildRealMatchWasm(
          ["count_tokens"],
          '"request":',
          { input_tokens: 4, output_tokens: 6 },
          { output_tokens: 6 },
        );
        const sample = {
          request: '{"messages":[{"role":"user","content":"Test"}]}',
          output_sequences: [{ kind: "text", index: 0, part: 0, text: "hello" }],
          input_tokens: 4,
          output_tokens: 6,
        };
        const ids = new Map<string, string>();
        const modelFor = (name: string) => `tokenizer-warmup-${bound.join("-")}-${name}`;
        for (const name of ["alpha", "beta", "gamma"]) {
          const model = modelFor(name);
          const uploaded = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
            name: model,
            version: "1",
            capability: "TOKENIZER",
            kind: "WASM",
            wasm_bytes_base64: Buffer.from(wasm).toString("base64"),
            manifest: {
              tokenizer: {
                provider: "openai",
                upstream_model: model,
                protocol: "chat",
                model_revision: "fixture",
                template_sha256: "a".repeat(64),
              },
            },
          });
          expect(uploaded.status, JSON.stringify(uploaded.data)).toBe(200);
          ids.set(name, String(uploaded.data.id));
        }
        await publishPlugins(
          runtime,
          [...ids.values()].map((id) => [
            id,
            {
              tokenizer: [
                { ...sample, scope: "completed" },
                { ...sample, scope: "interrupted" },
              ],
            },
          ]),
        );
        const warmed = () => [...ids.keys()].filter((name) => compiled.has(ids.get(name)!));
        expect(warmed()).toEqual([]);
        const expected = new Set<string>();
        for (const name of bound) {
          const model = modelFor(name);
          await addModel(model, [
            {
              provider: "openai",
              upstreamModel: model,
              scenario: {},
              adapterOverrides: { tokenizer: { plugin_id: ids.get(name)!, mode: "billing" } },
            },
          ]);
          expected.add(name);
          expect(new Set(warmed()), name).toEqual(expected);
        }
      },
      { wasmLibPath: resolveWasmtimeLibraryPath()! },
      {
        runtimeKind: "mock",
        compile(id) {
          compiled.add(id);
        },
        async invoke() {
          throw new Error("Tokenizer warmed without inference");
        },
        close() {},
      },
    );
  },
);

test("a published tokenizer fills missing output once after cancellation and falls back safely on revocation", async () => {
  const wasmLibPath = resolveWasmtimeLibraryPath();
  expect(wasmLibPath).not.toBeNull();
  await withBuiltinProviderFixture(
    async ({ runtime, key, addModel, requests }) => {
      const model = "metered-tokenizer-fixture";
      const wasm = buildRealMatchWasm(
        ["count_tokens"],
        '"request":',
        { input_tokens: 4, output_tokens: 6 },
        { output_tokens: 6 },
      );
      const revision = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: model,
        version: "1",
        capability: "TOKENIZER",
        kind: "WASM",
        wasm_bytes_base64: Buffer.from(wasm).toString("base64"),
        manifest: {
          tokenizer: {
            provider: "openai",
            upstream_model: model,
            protocol: "chat",
            model_revision: "test-v1",
            template_sha256: "a".repeat(64),
          },
        },
      });
      expect(revision.status, JSON.stringify(revision.data)).toBe(200);
      const id = String(revision.data.id);
      const sample = {
        request: '{"messages":[{"role":"user","content":"Test"}]}',
        output_sequences: [{ kind: "text", index: 0, part: 0, text: "hello" }],
        input_tokens: 4,
        output_tokens: 6,
      };
      const samples = [
        { ...sample, scope: "completed" },
        { ...sample, scope: "interrupted" },
      ];
      const invalid = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/plugin-releases/validate",
        {
          id: crypto.randomUUID(),
          expected_epoch: runtime.snapshot.get().epoch,
          targets: [{ plugin_id: id }],
          samples: { [id]: { tokenizer: [samples[0], { ...samples[1], output_tokens: 7 }] } },
        },
      );
      expect(invalid).toMatchObject({
        status: 422,
        data: { error: { code: "plugin_preflight_failed" } },
      });
      await publishPlugins(runtime, [[id, { tokenizer: samples }]]);
      const upstreamClosed = Promise.withResolvers<void>();
      let attempt = 0;
      await addModel(model, [
        {
          provider: "openai",
          upstreamModel: model,
          scenario: {},
          adapterOverrides: { tokenizer: { plugin_id: id, mode: "billing" } },
          respond: () => {
            const ordinal = attempt++;
            const completed = ordinal !== 1;
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(
                    encodeSSE({
                      choices: [{ index: 0, delta: { content: "hello" }, finish_reason: null }],
                      ...(completed ? {} : { usage: { prompt_tokens: 7, completion_tokens: 0 } }),
                    }),
                  );
                  if (!completed) return;
                  controller.enqueue(
                    encodeSSE({
                      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
                      usage: {
                        prompt_tokens: 7,
                        ...(ordinal === 0 ? { completion_tokens: 2 } : {}),
                      },
                    }),
                  );
                  controller.enqueue(encodeSSE("[DONE]"));
                  controller.close();
                },
                cancel() {
                  upstreamClosed.resolve();
                },
              }),
              { headers: { "content-type": "text/event-stream" } },
            );
          },
        },
      ]);
      const route = runtime.snapshot.get().routesByModel.get(model)![0]!;
      const wrongModel = await internalCall(runtime.internalApp, "PUT", "/internal/v1/routes", {
        id: route.id,
        model_name: route.model_name,
        upstream_model: "a-different-revision",
        channel_id: route.channel_id,
        operations: route.operations,
        adapter_overrides: route.adapter_overrides,
        billing_price_id: route.billing_price_id,
        cost_version_id: route.cost_version_id,
      });
      expect(wrongModel).toMatchObject({
        status: 400,
        data: { error: { code: "invalid_plugin_binding" } },
      });
      const listener = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (req, server) =>
          runtime.fetchPublic(req, { getPeerAddress: () => server.requestIP(req)?.address }),
      });
      const abort = new AbortController();
      const url = new URL("/v1/chat/completions", listener.url);
      const request = (idempotencyKey: string, signal?: AbortSignal) =>
        fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify({
            model,
            stream: true,
            max_tokens: 24,
            messages: [{ role: "user", content: "Test" }],
          }),
          ...(signal ? { signal } : {}),
        });
      try {
        const normal = await request(crypto.randomUUID());
        expect(normal.status).toBe(200);
        expect(await normal.text()).toContain("[DONE]");
        expect(
          await runtime.queries.getRequestBilling(normal.headers.get("x-request-id")!),
        ).toMatchObject({
          charge: {
            usage: { input_tokens: "7", output_tokens: "2" },
            pluginAudit: [],
            customerAtoms: "20",
          },
        });

        const idempotency = crypto.randomUUID();
        const partial = await request(idempotency, abort.signal);
        expect(partial.status).toBe(200);
        const requestId = partial.headers.get("x-request-id")!;
        const reader = partial.body!.getReader();
        const first = await reader.read();
        expect(Buffer.from(first.value!).toString()).toContain("hello");
        abort.abort();
        await upstreamClosed.promise;
        await waitFor(
          async () =>
            (await runtime.queries.getRequestBilling(requestId)).hold?.state === "SETTLED",
        );
        const bill = await runtime.queries.getRequestBilling(requestId);
        expect(bill.charge).toMatchObject({
          usage: { input_tokens: "7", output_tokens: "6" },
          customerAtoms: "32",
          pluginAudit: [{ plugin_id: id, hook: "count_tokens", rule_code: "tokenizer_estimate" }],
        });

        const replay = await request(idempotency);
        expect(replay.status).toBe(409);
        expect(replay.headers.get("x-request-id")).toBe(requestId);
        const [result] =
          await db`SELECT count(*)::int AS count FROM public.billing_charges WHERE request_id = ${requestId}`;
        expect(result!.count).toBe(1);
        expect(requests).toHaveLength(2);

        const revoked = await internalCall(
          runtime.internalApp,
          "POST",
          `/internal/v1/plugins/${id}/revoke`,
          { reason: "fixture replacement" },
        );
        expect(revoked.status, JSON.stringify(revoked.data)).toBe(200);
        const fallback = await request(crypto.randomUUID());
        expect(fallback.status).toBe(200);
        expect(await fallback.text()).toContain("[DONE]");
        expect(
          await runtime.queries.getRequestBilling(fallback.headers.get("x-request-id")!),
        ).toMatchObject({
          charge: {
            usage: { input_tokens: "7", output_tokens: "2" },
            customerAtoms: "20",
            pluginAudit: [],
          },
        });
        expect(requests).toHaveLength(3);
        expect(await runtime.ledger.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      } finally {
        abort.abort();
        await listener.stop(true);
      }
    },
    { wasmLibPath: wasmLibPath!, streamEstimatedSettlement: true },
  );
});

test.each(["minimax", "deepseek"] as const)(
  "official %s replay captures the same reasoning and visible sequences across Chat deltas",
  (provider) => {
    for (const deltas of [
      [{ reasoning_content: "先想" }, { content: "再答" }],
      [{ reasoning_content: "先" }, { reasoning_content: "想", content: "再" }, { content: "答" }],
      [{ reasoning_content: "先想", content: "再答" }],
    ]) {
      const frames = [
        ...deltas.map((delta) => ({ choices: [{ index: 0, delta }] })),
        { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ];
      const wire =
        frames.map((frame) => "data: " + JSON.stringify(frame) + "\n\n").join("") +
        "data: [DONE]\n\n";
      const { capture, translator } = captureProviderChat(provider, new TextEncoder().encode(wire));
      translator.assertComplete();
      expect(capture.output()).toEqual([
        { kind: "reasoning", index: 0, part: 0, text: "先想" },
        { kind: "text", index: 0, part: 0, text: "再答" },
      ]);
      expect(capture.chatFinishReasons()).toEqual([{ index: 0, reason: "stop" }]);
    }
  },
);
