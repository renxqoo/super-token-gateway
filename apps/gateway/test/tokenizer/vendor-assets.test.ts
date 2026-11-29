import { expect, spyOn, test } from "bun:test";
import { SSEParser, StreamTranslator, TokenizerOutputCapture } from "@gateway/protocol";
import conversations from "../../../../tests/fixtures/provider-billing/conversations.json";
import { waitFor } from "../../../../tests/integration/adversarial-billing-fixture.ts";
import { withBuiltinProviderFixture } from "../../../../tests/integration/gateway-builtin-provider-fixture.ts";
import {
  internalCall,
  publishPlugins,
  registerGatewayFixture,
} from "../../../../tests/integration/gateway-fixture.ts";

registerGatewayFixture();

test.each([
  {
    provider: "deepseek",
    asset: process.env.STG_DEEPSEEK_TOKENIZER_WASM,
    modelRevision: "DeepSeek-V4.1-Flash-1017",
    templateSha: "95b7033a693b321ceaefb6f89ad07d1e0cf2b095305711f934a4ac649456739d",
    prompt: 126,
    uncached: "126",
    upstreamTotal: "126",
    output: 422,
    prefix: 102,
  },
  {
    provider: "minimax",
    asset: process.env.STG_MINIMAX_TOKENIZER_WASM,
    modelRevision: "MiniMax-M3.1-Flash",
    templateSha: "961e3f96b2c08d26555efdfeb3b384d5e81181bf0cfc04edbadc31c6e507b431",
    prompt: 287,
    uncached: "42",
    upstreamTotal: "298",
    output: 371,
    prefix: 50,
  },
] as const)(
  "official $provider asset runs in shadow against the captured Gateway settlement",
  async (scenario) => {
    const {
      provider,
      asset,
      modelRevision,
      templateSha,
      prompt,
      uncached,
      upstreamTotal,
      output,
      prefix,
    } = scenario;
    if (!asset) throw new Error(`A built ${provider} Tokenizer WASM path is required`);
    const fixture = conversations[provider];
    const upstreamModel = fixture.upstream_request.model;
    const raw = await Bun.file(
      new URL(`../../../../tests/fixtures/provider-billing/${provider}.sse`, import.meta.url),
    ).bytes();
    const translator = new StreamTranslator("chat", "chat", "openai", provider);
    const capture = new TokenizerOutputCapture("chat");
    translator.observedOutput.capture = capture;
    for (const frame of new SSEParser().feed(raw, true)) translator.consume(frame);
    translator.assertComplete();
    const outputSequences = capture.output()!;
    const sample = {
      request: JSON.stringify({ ...fixture.upstream_request, messages: conversations.messages }),
      input_tokens: prompt,
    };
    const seen: { request_id?: string; event?: string; tokenizer?: unknown }[] = [];
    const logs = spyOn(console, "log").mockImplementation((message: unknown) => {
      if (typeof message === "string" && message.startsWith("{")) seen.push(JSON.parse(message));
    });
    try {
      await withBuiltinProviderFixture(
        async ({ runtime, key, addModel, requests }) => {
          const wasm = await Bun.file(asset).bytes();
          const uploaded = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
            name: provider + "-metering-shadow",
            version: "1",
            capability: "TOKENIZER",
            kind: "WASM",
            wasm_bytes_base64: Buffer.from(wasm).toString("base64"),
            manifest: {
              fuel_budget: 50_000_000,
              max_memory_bytes: 64 * 1024 * 1024,
              tokenizer: {
                provider,
                protocol: "chat",
                upstream_model: upstreamModel,
                model_revision: modelRevision,
                template_sha256: templateSha,
              },
            },
          });
          expect(uploaded.status, JSON.stringify(uploaded.data)).toBe(200);
          const id = String(uploaded.data.id);
          await publishPlugins(runtime, [
            [
              id,
              {
                tokenizer: [
                  {
                    ...sample,
                    scope: "completed",
                    output_tokens: output,
                    output_sequences: outputSequences,
                    chat_finish_reasons: capture.chatFinishReasons(),
                  },
                  {
                    ...sample,
                    scope: "interrupted",
                    output_tokens: prefix,
                    output_sequences: outputSequences.filter(({ kind }) => kind === "reasoning"),
                  },
                ],
              },
            ],
          ]);
          const model = provider + "-shadow-fixture";
          await addModel(model, [
            {
              provider,
              upstreamModel,
              scenario: {},
              adapterOverrides: { tokenizer: { plugin_id: id, mode: "shadow" } },
              respond: () =>
                new Response(raw.slice() as BodyInit, {
                  headers: { "content-type": "text/event-stream" },
                }),
            },
          ]);
          const response = await runtime.fetchPublic(
            new Request("http://gateway.test/v1/chat/completions", {
              method: "POST",
              headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
              body: JSON.stringify({
                ...fixture.request,
                model,
                max_completion_tokens: 128,
                messages: conversations.messages,
              }),
            }),
          );
          expect(response.status).toBe(200);
          expect(await response.text()).toContain("[DONE]");
          const requestId = response.headers.get("x-request-id")!;
          expect(requests).toHaveLength(1);
          expect(requests[0]!.body.messages).toEqual(conversations.messages);
          expect(await runtime.queries.getRequestBilling(requestId)).toMatchObject({
            hold: { state: "SETTLED" },
            charge: {
              usage: { input_tokens: uncached, output_tokens: String(output) },
              pluginAudit: [],
            },
          });
          await waitFor(async () =>
            seen.some(
              (record) => record.event === "tokenizer_shadow" && record.request_id === requestId,
            ),
          );
          expect(
            seen.find(
              (record) => record.event === "tokenizer_shadow" && record.request_id === requestId,
            )?.tokenizer,
          ).toMatchObject({
            plugin_id: id,
            mode: "shadow",
            input_tokens: prompt,
            output_tokens: output,
            provider_total_input_tokens: upstreamTotal,
            provider_output_tokens: String(output),
          });
        },
        { maxBodyBytes: 10 * 1024 * 1024, accessLog: true },
      );
    } finally {
      logs.mockRestore();
    }
  },
);
