import { expect, test } from "bun:test";
import type { PluginRecord } from "@gateway/ledger";
import { PluginPipelineEngine, WebhookPluginExecutor } from "../index.ts";

type Mode = "HOLD_UNTIL_APPROVED" | "STREAM_AND_CUTOFF";

function reviewer(name: string, mode: Mode, maxBuffer: number): PluginRecord {
  return {
    id: name,
    name,
    version: "1",
    kind: "WEBHOOK",
    capability: "CONTENT",
    provider_config: null,
    digest: "",
    wasm_bytes: null,
    webhook_config: {
      url: "https://review.invalid/" + name,
      stream_mode: mode,
      max_buffer_bytes: maxBuffer,
      window_chars: 256,
      window_ms: 60_000,
    },
    signature: null,
    signing_key_id: null,
    manifest: { hooks: ["on_stream_chunk", "on_stream_end"] },
    enabled: true,
  };
}

test.each(["HOLD_UNTIL_APPROVED", "STREAM_AND_CUTOFF"] as const)(
  "%s sends the full transformed text to the next reviewer in valid bounded UTF-8 fragments",
  async (mode) => {
    for (const byteLimit of [64, 96]) {
      for (const width of [1, 17, 65, 130]) {
        for (const tail of ["", "."]) {
          const units = [...("ab界🌱".repeat(27) + tail)];
          const visited: string[] = [];
          const plugins = [reviewer("rewrite", mode, 192), reviewer("record", mode, byteLimit)];
          const rewrite = (text: string) => text.replaceAll("a", "枝枝").replaceAll("b", "🌻");
          const engine = new PluginPipelineEngine({
            webhookExecutor: new WebhookPluginExecutor({
              fetchImpl: async (url, init) => {
                const { text } = JSON.parse(String(init?.body)) as { text: string };
                if (new URL(url).pathname === "/rewrite")
                  return Response.json({ action: "TRANSFORM", text: rewrite(text) });
                visited.push(text);
                return Response.json({ action: "PASS" });
              },
            }),
          });
          const session = engine.createStreamSession(
            plugins.map((plugin, priority) => ({ plugin_id: plugin.id, priority })),
            new Map(plugins.map((plugin) => [plugin.id, plugin])),
            {
              request_id: "width-" + width,
              billing_account_id: "test",
              model: "m",
              operation: "chat",
            },
            () => undefined,
          );
          const label = "limit=" + byteLimit + " width=" + width + " tail=" + tail;
          const output: string[] = [];
          try {
            for (let at = 0; at < units.length; at += width) {
              output.push((await session.push(units.slice(at, at + width).join(""))).emit);
            }
            const result = await session.finalize();
            expect(result.blocked, label).toBe(false);
            output.push(result.emit);
            const original = units.join("");
            expect(output.join(""), label).toBe(
              mode === "HOLD_UNTIL_APPROVED" ? rewrite(original) : original,
            );
            expect(visited.join(""), label).toBe(rewrite(original));
            expect(visited.length, label).toBeGreaterThan(1);
            for (const fragment of visited) {
              expect(fragment.isWellFormed(), label).toBe(true);
              expect(Buffer.byteLength(fragment), label).toBeLessThanOrEqual(byteLimit);
            }
          } finally {
            await session.cancelPending();
          }
        }
      }
    }
  },
);
