import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  internalCall,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

function deliveredText(wire: string): string {
  return wire
    .split("\n")
    .filter((line) => line.startsWith("data: {"))
    .map((line) => JSON.parse(line.slice(6)).choices?.[0]?.delta?.content ?? "")
    .join("");
}

for (const { name, overlapBytes } of [
  {
    name: "symptom: a published webhook overlap does not stop a word split across windows",
    overlapBytes: 16,
  },
  {
    name: "a published webhook without an overlap keeps its separate review windows",
    overlapBytes: undefined,
  },
]) {
  test(name, async () => {
    const answer = "x".repeat(59) + "FORBIDDEN tail";
    const reviewed: string[] = [];
    const reviewer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const { text, hook } = (await request.json()) as { text: string; hook: string };
        reviewed.push(text);
        return Response.json(
          hook === "on_stream_chunk" && text.includes("FORBIDDEN")
            ? { action: "BLOCK", rule_code: "WORD" }
            : { action: "PASS" },
        );
      },
    });
    const upstream = fakeUpstream(answer);
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const plugin = await internalCall(runtime.internalApp, "PUT", "/internal/v1/plugins", {
        name: `overlap-${overlapBytes ?? "unset"}`,
        version: "1.0.0",
        kind: "WEBHOOK",
        webhook_config: {
          url: `${reviewer.url.origin}/check`,
          stream_mode: "HOLD_UNTIL_APPROVED",
          max_buffer_bytes: 64,
          ...(overlapBytes === undefined ? {} : { overlap_bytes: overlapBytes }),
        },
        manifest: { hooks: ["on_stream_chunk", "on_stream_end"] },
      });
      expect(plugin.status, JSON.stringify(plugin.data)).toBe(200);
      const release = await internalCall(
        runtime.internalApp,
        "POST",
        "/internal/v1/plugin-releases",
        {
          id: crypto.randomUUID(),
          expected_epoch: runtime.snapshot.get().epoch,
          targets: [{ plugin_id: plugin.data.id }],
          samples: { [String(plugin.data.id)]: { webhook_reply: { action: "PASS" } } },
        },
      );
      expect(release.status, JSON.stringify(release.data)).toBe(200);
      const { chat, charges, holdsByState, resolveUnknownHolds } = await setup(
        runtime,
        [upstream],
        { contentPluginId: String(plugin.data.id) },
      );
      try {
        const response = await chat(true);
        expect(response.status).toBe(200);
        const wire = await response.text();
        for (const text of reviewed) expect(Buffer.byteLength(text)).toBeLessThanOrEqual(64);
        if (overlapBytes === undefined) {
          expect(deliveredText(wire)).toBe(answer);
          expect(wire.trimEnd()).toEndWith("data: [DONE]");
        } else {
          expect(wire).toContain("WORD");
          expect(wire).not.toContain("[DONE]");
          expect("x".repeat(59).startsWith(deliveredText(wire))).toBe(true);
        }
        expect(await charges()).toEqual({ n: 1, u: 1, atoms: "15" });
        expect(await holdsByState()).toEqual({ SETTLED: 1 });
      } finally {
        await resolveUnknownHolds();
      }
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
      await reviewer.stop(true);
    }
  });
}
