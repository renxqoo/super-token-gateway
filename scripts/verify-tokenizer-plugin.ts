import { deepStrictEqual } from "node:assert/strict";
import type { PluginRecord } from "@gateway/ledger";
import {
  createWasmtimeExecutor,
  invokeTokenizer,
  type TokenizerInput,
} from "@gateway/plugin-engine";
import { SSEParser, StreamTranslator, TokenizerOutputCapture } from "@gateway/protocol";
import cancellations from "../tests/fixtures/provider-billing/cancellations.json";
import minimaxCalibration from "../tests/fixtures/provider-billing/minimax-input-calibration.json";
import conversations from "../tests/fixtures/provider-billing/conversations.json";

const [deepseek, minimax] = process.argv.slice(2);
if (!deepseek || !minimax) throw new Error("Pass the DeepSeek and MiniMax WASM paths");

function captureChat(provider: string, bytes: Uint8Array) {
  const capture = new TokenizerOutputCapture("chat");
  const translator = new StreamTranslator("chat", "chat", "openai", provider);
  translator.observedOutput.capture = capture;
  for (const event of new SSEParser().feed(bytes, true)) translator.consume(event);
  return { capture, translator };
}

const executor = createWasmtimeExecutor({
  poolSize: 1,
  maxPending: 16,
  coldCompileTimeoutMs: 5000,
});
try {
  for (const { provider, path, prompt, completed, truncated, reasoning } of [
    {
      provider: "deepseek",
      path: deepseek,
      prompt: 126,
      completed: 422,
      truncated: 422,
      reasoning: 102,
    },
    {
      provider: "minimax",
      path: minimax,
      prompt: 287,
      completed: 371,
      truncated: 370,
      reasoning: 50,
    },
  ] as const) {
    const bytes = await Bun.file(path).bytes();
    deepStrictEqual(WebAssembly.Module.imports(new WebAssembly.Module(bytes)), []);
    const plugin: PluginRecord = {
      id: provider,
      name: provider,
      version: "shadow",
      capability: "TOKENIZER",
      kind: "WASM",
      digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex"),
      wasm_bytes: bytes,
      signature: null,
      signing_key_id: null,
      manifest: { fuel_budget: 50_000_000, max_memory_bytes: 64 * 1024 * 1024 },
      webhook_config: null,
      provider_config: null,
      enabled: true,
    };
    const body = await Bun.file(
      new URL(`../tests/fixtures/provider-billing/${provider}.sse`, import.meta.url),
    ).bytes();
    const { capture, translator } = captureChat(provider, body);
    translator.assertComplete();

    const request = JSON.stringify({
      ...conversations[provider].upstream_request,
      messages: conversations.messages,
    });
    const output_sequences = capture.output()!;
    const chat_finish_reasons = capture.chatFinishReasons();
    deepStrictEqual(chat_finish_reasons, [{ index: 0, reason: "stop" }]);
    const run = (input: TokenizerInput, timeout = 5000) =>
      invokeTokenizer(executor, plugin, input, {
        signingKey: undefined,
        signal: AbortSignal.timeout(timeout),
      });
    const full = { scope: "completed", request, output_sequences, chat_finish_reasons } as const;
    deepStrictEqual(await run(full), { input_tokens: prompt, output_tokens: completed });
    deepStrictEqual(await run({ scope: "completed", request }), { input_tokens: prompt });
    deepStrictEqual(
      await run({
        scope: "completed",
        output_sequences,
        chat_finish_reasons: [{ index: 0, reason: "length" }],
      }),
      { output_tokens: truncated },
    );
    deepStrictEqual(await run({ scope: "completed", output_sequences }), {
      output_tokens: truncated,
    });
    deepStrictEqual(await run({ ...full, scope: "interrupted" }), {
      input_tokens: prompt,
      output_tokens: truncated,
    });
    deepStrictEqual(
      await run({
        scope: "interrupted",
        output_sequences: output_sequences.filter(({ kind }) => kind === "reasoning"),
      }),
      { output_tokens: reasoning },
    );
    deepStrictEqual(
      await run({
        scope: "interrupted",
        request: JSON.stringify({ messages: [{ role: "user", content: [{ type: "image_url" }] }] }),
        output_sequences: [
          ...output_sequences,
          { kind: "tool_arguments", index: 0, part: 0, text: "{}" },
        ],
      }),
      {},
    );
    for (const reason of ["content_filter", "tool_calls"]) {
      deepStrictEqual(
        await run({
          scope: "completed",
          output_sequences,
          chat_finish_reasons: [{ index: 0, reason }],
        }),
        {},
      );
    }
    const recorded = await Bun.file(
      new URL(`../tests/fixtures/provider-billing/${provider}-cancelled.sse`, import.meta.url),
    ).bytes();
    const interrupted = captureChat(provider, recorded);
    deepStrictEqual(interrupted.translator.usage, undefined);
    deepStrictEqual(interrupted.capture.chatFinishReasons(), []);
    deepStrictEqual(
      await run({ scope: "interrupted", request, output_sequences: interrupted.capture.output()! }),
      {
        input_tokens: prompt,
        output_tokens: cancellations[provider].mid_output.visible_tokenizer_output,
      },
    );
    if (provider === "minimax") {
      const original = conversations.messages;
      const layouts = {
        full: original,
        no_system: original.slice(1),
        last_user: original.slice(-1),
        first_as_user: [{ ...original[0]!, role: "user" }, ...original.slice(1)],
        first_as_developer: [{ ...original[0]!, role: "developer" }, ...original.slice(1)],
      };
      for (const sample of minimaxCalibration) {
        const messages = layouts[sample.layout as keyof typeof layouts];
        const body = {
          ...conversations.minimax.upstream_request,
          messages,
          max_completion_tokens: 32,
        };
        deepStrictEqual(
          await run({
            scope: "completed",
            request: JSON.stringify({
              ...body,
              ...(sample.effort ? { reasoning_effort: sample.effort } : {}),
            }),
          }),
          { input_tokens: sample.public_template_tokens },
          sample.name,
        );
        deepStrictEqual(
          await run({
            scope: "completed",
            request: JSON.stringify({ ...body, reasoning_effort: "max" }),
          }),
          { input_tokens: sample.explicit_max_template_tokens },
          sample.name + " explicit max",
        );
      }
    }
    const durations: number[] = [];
    for (let i = 0; i < 20; i++) {
      const started = performance.now();
      deepStrictEqual(await run(full, 75), { input_tokens: prompt, output_tokens: completed });
      durations.push(performance.now() - started);
    }
    durations.sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        provider,
        wasm_bytes: bytes.length,
        input_tokens: prompt,
        output_tokens: completed,
        warm_p50_ms: Number(durations[9]!.toFixed(2)),
        warm_max_ms: Number(durations.at(-1)!.toFixed(2)),
      }),
    );
  }
} finally {
  executor.close();
}
