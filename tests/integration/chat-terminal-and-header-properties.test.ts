import { expect, test } from "bun:test";
import { createGatewayRuntime } from "@gateway/gateway";
import {
  db,
  fakeUpstream,
  makeConfig,
  registerRoutingFixture,
  setup,
} from "./smart-routing-fixture.ts";

registerRoutingFixture();

test.each(["LF", "CRLF"] as const)(
  "symptom: tail heartbeats turn completed Chat SSE into UNKNOWN (%s framing)",
  async (layout) => {
    const eol = layout === "LF" ? "\n" : "\r\n";
    const response = JSON.stringify({
      id: "x",
      choices: [{ index: 0, delta: { content: "answer" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    const upstream = fakeUpstream("terminal-comment");
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const { chat, charges, holdsByState, resolveUnknownHolds } = await setup(runtime, [upstream]);
      try {
        let requests = 0;
        for (const count of [0, 1, 3, 8]) {
          for (const endOfLine of ["", eol]) {
            const comments = Array.from({ length: count }, (_, i) =>
              i % 2 ? ": follow-up 📍" : ": keep-alive",
            );
            upstream.set({
              streamFrames:
                [`data: ${response}`, "", "data: [DONE]", "", ""].join(eol) +
                comments.join(eol + eol) +
                endOfLine,
            });
            const result = await chat(true);
            expect(result.status).toBe(200);
            const wire = await result.text();
            expect(wire).toContain('"content":"answer"');
            expect(wire.match(/data: \[DONE\]/g)).toHaveLength(1);
            expect(wire.trimEnd()).toEndWith("data: [DONE]");
            requests++;
            expect(await charges()).toEqual({
              n: requests,
              u: requests,
              atoms: String(15 * requests),
            });
            expect(await holdsByState()).toEqual({ SETTLED: requests });
          }
        }
      } finally {
        await resolveUnknownHolds();
      }
    } finally {
      await runtime.close();
      await upstream.server.stop(true);
    }
  },
);

test.each([
  { label: "plain-channel", ascii: true },
  { label: "中文渠道", ascii: false },
  { label: "é e\u0301", ascii: false },
  { label: "Channel 🧪", ascii: false },
])(
  "symptom: the accepted channel label $label breaks Chat response headers",
  async ({ label, ascii }) => {
    const upstream = fakeUpstream(label);
    const runtime = createGatewayRuntime({ config: makeConfig(), db, wasmExecutor: null });
    try {
      await runtime.start();
      const { chat, channels, charges, holdsByState, resolveUnknownHolds } = await setup(runtime, [
        upstream,
      ]);
      try {
        for (const stream of [false, true]) {
          const response = await chat(stream);
          const body = await response.text();
          expect(response.status, body).toBe(200);
          const channel = channels[0]!;
          expect(response.headers.get("x-gateway-channel")).toBe(
            String(ascii ? channel.name : channel.id),
          );
          expect(body).toContain(label);
          if (stream) expect(body.trimEnd()).toEndWith("data: [DONE]");
        }
        expect(upstream.calls()).toBe(2);
        expect(await charges()).toEqual({ n: 2, u: 2, atoms: "30" });
        expect(await holdsByState()).toEqual({ SETTLED: 2 });
      } finally {
        await resolveUnknownHolds();
      }
    } finally {
      await upstream.server.stop(true);
      await runtime.close();
    }
  },
);
