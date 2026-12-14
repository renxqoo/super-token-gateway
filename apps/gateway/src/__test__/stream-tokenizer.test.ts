import { expect, test } from "bun:test";
import type { AttemptContext } from "../inference/attempt/host.ts";
import { estimateStreamTokens } from "../inference/attempt/response/stream-tokenizer.ts";

test("property: estimateStreamTokens passes identical JSON request text for string and Uint8Array bodies while skipping multipart Uint8Array", async () => {
  const payload = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hello" }] });
  const bytes = new TextEncoder().encode(payload);
  const seenRequests: (string | undefined)[] = [];
  const tokenizerPluginId = "66666666-6666-4666-8666-666666666666";
  const tokenizerBytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0);
  const tokenizerDigest = new Bun.CryptoHasher("sha256").update(tokenizerBytes).digest("hex");

  for (const [body, isMultipartOp] of [
    [payload, false],
    [bytes, false],
    [bytes, true],
  ] as const) {
    const snap = {
      revokedPlugins: new Set<string>(),
      plugins: new Map([
        [
          tokenizerPluginId,
          {
            id: tokenizerPluginId,
            name: "tok",
            version: "1",
            capability: "TOKENIZER",
            kind: "WASM",
            digest: tokenizerDigest,
            wasm_bytes: tokenizerBytes,
            webhook_config: null,
            provider_config: null,
            signature: null,
            signing_key_id: null,
            manifest: { tokenizer: { provider: "openai", upstream_model: "m", protocol: "chat" } },
            enabled: true,
            builtin: false,
          },
        ],
      ]),
    };
    const fakeExecutor = {
      compile: () => undefined,
      invoke: async (_id: string, _hook: string, inputBytes: Uint8Array) => {
        const parsed = JSON.parse(new TextDecoder().decode(inputBytes)) as { request?: string };
        seenRequests.push(parsed.request);
        return new TextEncoder().encode(JSON.stringify({ input_tokens: 7 }));
      },
    };
    const ctx = {
      request: {
        deps: {
          config: { maxBodyBytes: 1 << 20 },
          metrics: { isAccessLogEnabled: false },
          snapshot: { pluginRevisionSignal: () => new AbortController().signal },
          getTokenizerExecutor: () => fakeExecutor,
        },
        snap,
        billingAccount: { id: "acct" },
        isMultipartOp,
      },
      candidate: {
        route: {
          upstream_model: "m",
          adapter_overrides: {
            tokenizer: { plugin_id: tokenizerPluginId, mode: "estimated_fallback" },
          },
        },
      },
      prepared: {
        resolvedProvider: { name: "openai" },
        upstreamProtocol: "chat",
        ...(!isMultipartOp && { inputMeasurement: { coverage: "complete" } }),
        body,
      },
      pluginSignal: new AbortController().signal,
      telemetry: { noteTokenizer: () => undefined },
    } as unknown as AttemptContext;
    const pending = estimateStreamTokens(
      ctx,
      { asciiChars: 5, nonAsciiChars: 0, chunks: 1 },
      { usage: undefined, finalOutputUsage: false },
      false,
    );
    if (pending) await pending;
  }
  expect(seenRequests).toEqual([payload, payload]);
});
