import { expect, test } from "bun:test";
import { observePlaintext, TokenizerOutputCapture } from "@gateway/ai";
import type { AttemptContext, StreamUsageEvidence } from "../inference/attempt/host.ts";
import { settleInterruptedStream } from "../inference/attempt/response/stream-settlement.ts";

test.each(["before", "during", "after"] as const)(
  "symptom: a shared permit revoked %s tokenization applies the wrong interrupted settlement",
  async (when) => {
    const wasInvoked = Promise.withResolvers<void>();
    const finishTokenizer = Promise.withResolvers<Uint8Array>();
    const bytes = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    const plugin = {
      id: "tokenizer",
      capability: "TOKENIZER",
      kind: "WASM",
      enabled: true,
      digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      wasm_bytes: bytes,
      manifest: { tokenizer: { provider: "fixture", upstream_model: "example", protocol: "chat" } },
      version: "1",
    };
    const signal = new AbortController().signal;
    const stats = {
      asciiChars: 0,
      nonAsciiChars: 0,
      chunks: 0,
      capture: new TokenizerOutputCapture(),
    };
    observePlaintext(stats, "visible output");
    let permitRevoked = when === "before";
    let invocations = 0;
    let charged = 0;
    const context = {
      resources: { serverInterrupted: () => permitRevoked },
      accounting: { isSettled: false, heldLimits: { customerAtoms: 1000n, supplierAtoms: 1000n } },
      telemetry: { observeAttempt() {}, noteTokenizer() {}, noteEstimatedUsage() {} },
      pluginSignal: signal,
      preRequestAudit: [],
      pricing: {
        estimatedStreamUsage: (evidence: StreamUsageEvidence) => ({
          usage: {
            ...evidence.observedUsage,
            output_tokens: String(evidence.tokenizerEstimate?.output_tokens ?? 0),
          },
          estimated: true,
        }),
      },
      prepared: {
        resolvedProvider: { name: "fixture" },
        upstreamProtocol: "chat",
        body: "{}",
      },
      candidate: {
        route: {
          upstream_model: "example",
          adapter_overrides: { tokenizer: { plugin_id: plugin.id, mode: "billing" } },
        },
      },
      request: {
        operation: "chat",
        snap: { plugins: new Map([[plugin.id, plugin]]), revokedPlugins: new Set() },
        billingAccount: { id: "tenant" },
        deps: {
          config: { streamEstimatedSettlement: true },
          snapshot: { pluginRevisionSignal: () => signal },
          getTokenizerExecutor: () => ({
            compile() {},
            invoke() {
              invocations++;
              wasInvoked.resolve();
              return finishTokenizer.promise;
            },
          }),
        },
      },
      async settle() {
        charged++;
        if (when === "after") permitRevoked = true;
      },
    } as unknown as AttemptContext;
    const settling = settleInterruptedStream(
      context,
      () => ({
        usage: { input_tokens: "7" },
        finalOutputUsage: false,
      }),
      stats,
    );
    if (when !== "before") {
      await Promise.race([
        wasInvoked.promise,
        settling.then(() => {
          throw new Error("Tokenizer did not start");
        }),
      ]);
      permitRevoked = when === "during";
      finishTokenizer.resolve(new TextEncoder().encode('{"output_tokens":4}'));
    }
    expect(await settling).toBe(when === "after");
    expect(invocations).toBe(when === "before" ? 0 : 1);
    expect(charged).toBe(when === "after" ? 1 : 0);
  },
);
