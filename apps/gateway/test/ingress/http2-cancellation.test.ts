import { expect, test } from "bun:test";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, constants } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBuiltinProviderFixture } from "../../../../tests/integration/gateway-builtin-provider-fixture.ts";
import { registerGatewayFixture } from "../../../../tests/integration/gateway-fixture.ts";
import { until, verify } from "../../../../scripts/verify-production-checks.ts";
import { chatJson, pausedChatStream } from "../fixtures/chat-upstream.ts";

registerGatewayFixture();

test("an HTTP/2 stream reset through the production Caddy policy cancels the upstream and leaves the session usable", async () => {
  await withBuiltinProviderFixture(
    async ({ runtime, key, addModel, requests }) => {
      let cancelledAt: number | undefined;
      await addModel("h2-cancel", [
        {
          provider: "openai",
          upstreamModel: "h2-cancel",
          scenario: {},
          respond: (_request, body) =>
            body.stream
              ? pausedChatStream("first HTTP/2 content", () => {
                  cancelledAt = performance.now();
                })
              : chatJson(),
        },
      ]);
      const gateway = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: runtime.publicApp.fetch,
      });
      const reservation = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => new Response(),
      });
      const address = `127.0.0.1:${reservation.port}`;
      await reservation.stop(true);
      const directory = await mkdtemp(join(tmpdir(), "stg-caddy-h2-"));
      const file = join(directory, "Caddyfile");
      let caddy: Bun.Subprocess | undefined;
      let session: ReturnType<typeof connect> | undefined;
      try {
        const template = await Bun.file(
          new URL("../../../../infra/Caddyfile", import.meta.url),
        ).text();
        const listener = template
          .replace(":443 {", `https://${address} {\n\tbind 127.0.0.1\n\ttls internal`)
          .replaceAll("127.0.0.1:8080 127.0.0.1:8082", `127.0.0.1:${gateway.port}`);
        verify(listener.includes(`https://${address}`), "Caddy ingress listener is missing");
        await Bun.write(
          file,
          `{\n\tadmin off\n\tskip_install_trust\n\tauto_https disable_redirects\n}\n${listener}`,
        );
        const log = Bun.file(join(directory, "caddy.log"));
        caddy = Bun.spawn([process.env.CADDY_BINARY ?? "caddy", "run", "--config", file], {
          env: { PATH: process.env.PATH, XDG_DATA_HOME: directory, XDG_CONFIG_HOME: directory },
          stdout: log,
          stderr: log,
        });
        const origin = `https://${address}`;
        const ca = await until(
          async () => {
            verify(caddy?.exitCode === null, "Caddy exited before creating its local CA");
            const root = Bun.file(
              join(directory, "caddy", "pki", "authorities", "local", "root.crt"),
            );
            const response = await fetch(`${origin}/readyz`, {
              signal: AbortSignal.timeout(400),
              tls: { ca: await root.text() },
            });
            const status = response.status;
            await response.body?.cancel();
            return status === 200 ? root.text() : undefined;
          },
          "Caddy proxy startup",
          5000,
        );
        session = connect(origin, { ca });
        await once(session, "connect");
        expect(session.alpnProtocol).toBe("h2");

        const post = (stream: boolean) => {
          const request = session!.request({
            ":method": "POST",
            ":path": "/v1/chat/completions",
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          });
          request.setTimeout(4000, () => request.destroy(new Error("HTTP/2 response timed out")));
          request.end(
            JSON.stringify({
              model: "h2-cancel",
              stream,
              max_tokens: 32,
              messages: [{ role: "user", content: "test streaming cancellation" }],
            }),
          );
          return request;
        };
        const stream = post(true);
        const [headers] = await once(stream, "response");
        expect(headers[":status"]).toBe(200);
        expect(headers["content-type"]).toContain("text/event-stream");
        const requestId = String(headers["x-request-id"] ?? "");
        expect(requestId).not.toBe("");
        let content = "";
        for await (const chunk of stream) {
          content += String(chunk);
          if (content.includes("first HTTP/2 content")) {
            const resetAt = performance.now();
            stream.close(constants.NGHTTP2_CANCEL);
            await until(
              async () => cancelledAt,
              "HTTP/2 client reset did not cancel the upstream",
              2000,
            );
            expect(cancelledAt!).toBeGreaterThanOrEqual(resetAt);
            expect(cancelledAt! - resetAt).toBeLessThan(2000);
            break;
          }
        }
        expect(content).toContain("first HTTP/2 content");
        expect(stream.rstCode).toBe(constants.NGHTTP2_CANCEL);
        const control = post(false);
        const [controlHeaders] = await once(control, "response");
        expect(controlHeaders[":status"]).toBe(200);
        let controlBody = "";
        for await (const chunk of control) controlBody += String(chunk);
        expect(JSON.parse(controlBody)).toMatchObject({
          usage: { completion_tokens: 5 },
        });
        await until(async () => {
          const billing = await runtime.queries.getRequestBilling(requestId);
          expect(billing.charge).toBeNull();
          return billing.hold?.state === "UNKNOWN" && runtime.lifecycle.size === 0
            ? true
            : undefined;
        }, "cancelled Gateway request to reach reconciliation");
        expect(requests.map(({ body }) => body.stream ?? false)).toEqual([true, false]);
        expect(
          await runtime.ledger.resolveRequest({
            request_id: requestId,
            action: "RELEASE",
            actor: "fixture",
            reason: "Paused upstream confirmed no completed test request",
          }),
        ).toMatchObject({ state: "RELEASED" });
        expect(await runtime.ledger.auditConservation()).toMatchObject({
          ok: true,
          open_holds: 0,
          unknown_holds: 0,
        });
      } catch (error) {
        if (caddy) console.error(await Bun.file(join(directory, "caddy.log")).text());
        throw error;
      } finally {
        session?.destroy();
        caddy?.kill("SIGTERM");
        await caddy?.exited;
        await gateway.stop(true);
        await rm(directory, { recursive: true, force: true });
      }
    },
    { streamEstimatedSettlement: false, attemptTimeoutMs: 8000 },
  );
}, 20000);
