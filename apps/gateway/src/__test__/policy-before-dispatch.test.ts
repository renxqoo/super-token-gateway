import { expect, test } from "bun:test";
import { GatewayError } from "@gateway/contracts";
import { invokeInference, jsonBody } from "./proxy-response-harness.ts";

test.each([
  { deniedAt: 1, status: 503, dispatches: 0, holds: 0, terminal: [] },
  { deniedAt: 2, status: 503, dispatches: 0, holds: 1, terminal: ["RELEASED"] },
  { deniedAt: 3, status: 503, dispatches: 1, holds: 1, terminal: ["RELEASED"] },
  { deniedAt: Infinity, status: 200, dispatches: 2, holds: 1, terminal: ["SETTLED"] },
])(
  "changing admission at check $deniedAt prevents the next upstream dispatch",
  async ({ deniedAt, status, dispatches, holds, terminal }) => {
    let checks = 0;
    const sent: string[] = [];
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const { model } = (await request.json()) as { model: string };
        sent.push(model);
        if (model === "test-chat") {
          return Response.json({ error: { message: "overloaded" } }, { status: 503 });
        }
        return Response.json(JSON.parse(jsonBody));
      },
    });
    try {
      const result = await invokeInference(jsonBody, {
        upstreamServer: { baseUrl: upstream.url.origin, secret: "fixture-only" },
        backupRequestPolicy: {},
        maxAttempts: 2,
        checkConsoleAdmission() {
          if (++checks === deniedAt) {
            return Promise.reject(
              new GatewayError(503, "config_unavailable", "API key policy changed"),
            );
          }
          return Promise.resolve();
        },
      });
      expect(result.status, result.wire).toBe(status);
      if (status === 503) {
        expect(JSON.parse(result.wire)).toMatchObject({ error: { code: "config_unavailable" } });
      }
      expect(sent).toEqual(["test-chat", "backup-model"].slice(0, dispatches));
      expect(result.holds).toBe(holds);
      expect(result.finalized).toEqual([...terminal]);
    } finally {
      await upstream.stop(true);
    }
  },
);
