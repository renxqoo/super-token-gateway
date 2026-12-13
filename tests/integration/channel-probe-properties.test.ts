import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { createGatewayRuntime } from "@gateway/gateway";
import { internalCall, makeConfig } from "./cluster-and-media-fixture.ts";
import { withLedgerDb } from "./ledger-fixture.ts";

function fragmentedBody(body: Uint8Array, fragmentBytes: number): Buffer {
  const frames: Buffer[] = [];
  for (let start = 0; start < body.length; start += fragmentBytes) {
    const fragment = body.subarray(start, start + fragmentBytes);
    frames.push(
      Buffer.from(`${fragment.length.toString(16)}\r\n`),
      Buffer.from(fragment),
      Buffer.from("\r\n"),
    );
  }
  return Buffer.concat(frames);
}

test("property: channel probes retain status and a bounded UTF-8 excerpt from an unfinished upstream body", () =>
  withLedgerDb(async (db, dbUrl) => {
    for (const { status, reachable, fragmentBytes } of [
      { status: 401, reachable: false, fragmentBytes: 2 },
      { status: 429, reachable: true, fragmentBytes: 31 },
      { status: 503, reachable: false, fragmentBytes: 64 * 1024 },
    ]) {
      const prefix = "\uFEFFa" + "语🌊".repeat(200);
      const body = new TextEncoder().encode(prefix + "x".repeat(96 * 1024));
      const fragmented = fragmentedBody(body, fragmentBytes);
      const disconnected = Promise.withResolvers<void>();
      const sockets = new Set<Socket>();
      let unexpectedSocketError: Error | undefined;
      const upstream = createServer((socket) => {
        sockets.add(socket);
        socket.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code !== "ECONNRESET" && error.code !== "EPIPE") unexpectedSocketError = error;
        });
        socket.once("close", () => {
          sockets.delete(socket);
          disconnected.resolve();
        });
        socket.once("data", () => {
          socket.write(`HTTP/1.1 ${status} Fixture\r\nTransfer-Encoding: chunked\r\n\r\n`);
          socket.write(fragmented);
        });
      });
      await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
      const address = upstream.address();
      if (!address || typeof address === "string") throw new Error("Expected TCP fixture address");
      const runtime = createGatewayRuntime({
        config: makeConfig({ databaseUrl: dbUrl, redisUrl: "" }),
        db,
        wasmExecutor: null,
      });
      try {
        await runtime.start();
        const account = await internalCall(
          runtime.internalApp,
          "PUT",
          "/internal/v1/upstream-accounts",
          {
            name: `probe-fixture-${status}`,
          },
        );
        expect(account.status).toBe(200);
        const channel = await internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", {
          state: "DRAFT",
          name: `probe-fixture-${status}`,
          account_id: account.data.id,
          adapter_version_id: builtinAdapterVersionId("openai"),
          base_url: `http://127.0.0.1:${address.port}`,
          api_key: "fixture-probe-key",
        });
        expect(channel.status).toBe(200);
        const probe = await internalCall(
          runtime.internalApp,
          "POST",
          `/internal/v1/channels/${channel.data.id}/probe`,
          {
            timeout_ms: 1000,
          },
        );
        expect(probe.status).toBe(200);
        expect(probe.data).toMatchObject({
          ok: false,
          reachable,
          http_status: status,
          probe_method: "GET",
          probe_path: "/v1/models",
          response_excerpt: "a" + "语🌊".repeat(166) + "语",
        });
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            disconnected.promise,
            new Promise<never>((_resolve, reject) => {
              timeout = setTimeout(
                () => reject(new Error("Probe completed without closing upstream")),
                1000,
              );
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
        expect(unexpectedSocketError).toBeUndefined();
      } finally {
        await runtime.close();
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => upstream.close(() => resolve()));
      }
    }
  }));

test("property: live channel probes send the configured upstream conversation wire protocol", () =>
  withLedgerDb(async (db, dbUrl) => {
    const observed: { method: string; path: string; body: unknown }[] = [];
    const results: Record<string, object> = {
      "/v1/responses": {
        id: "resp_probe",
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text: "ready" }] }],
      },
      "/v1/chat/completions": {
        choices: [
          { index: 0, message: { role: "assistant", content: "ready" }, finish_reason: "stop" },
        ],
      },
      "/v1/messages": {
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "ready" }],
      },
      "/v1beta/models/probe-model:generateContent": {
        candidates: [
          { content: { role: "model", parts: [{ text: "ready" }] }, finishReason: "STOP" },
        ],
      },
      "/v1/models": { data: [{ id: "probe-model" }] },
    };
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const payload = request.method === "POST" ? await request.json() : null;
        const path = new URL(request.url).pathname;
        observed.push({
          method: request.method,
          path,
          body: payload,
        });
        return Response.json(results[path] ?? {}, { status: results[path] ? 200 : 404 });
      },
    });
    const runtime = createGatewayRuntime({
      config: makeConfig({ databaseUrl: dbUrl, redisUrl: "" }),
      db,
      wasmExecutor: null,
    });
    const text = { type: "text", text: "ping" };
    const messages = [{ role: "user", content: [text] }];
    try {
      await runtime.start();
      const account = await internalCall(
        runtime.internalApp,
        "PUT",
        "/internal/v1/upstream-accounts",
        { name: "probe protocol fixture" },
      );
      expect(account.status).toBe(200);
      for (const { kind, operation, expected } of [
        {
          kind: "openai",
          operation: "responses",
          expected: {
            method: "POST",
            path: "/v1/responses",
            body: {
              model: "probe-model",
              stream: false,
              store: false,
              max_output_tokens: 16,
              input: [
                { type: "message", role: "user", content: [{ type: "input_text", text: "ping" }] },
              ],
            },
          },
        },
        {
          kind: "openai",
          operation: "chat",
          expected: {
            method: "POST",
            path: "/v1/chat/completions",
            body: { model: "probe-model", stream: false, messages, max_completion_tokens: 16 },
          },
        },
        {
          kind: "anthropic",
          operation: "messages",
          expected: {
            method: "POST",
            path: "/v1/messages",
            body: { model: "probe-model", stream: false, messages, max_tokens: 16 },
          },
        },
        {
          kind: "anthropic",
          operation: "responses",
          expected: {
            method: "POST",
            path: "/v1/messages",
            body: { model: "probe-model", stream: false, messages, max_tokens: 16 },
          },
        },
        {
          kind: "gemini",
          operation: "gemini",
          expected: {
            method: "POST",
            path: "/v1beta/models/probe-model:generateContent",
            body: {
              contents: [{ role: "user", parts: [{ text: "ping" }] }],
              generationConfig: { maxOutputTokens: 16 },
            },
          },
        },
        {
          kind: "openai",
          operation: "images",
          expected: { method: "GET", path: "/v1/models", body: null },
        },
      ]) {
        const channel = await internalCall(runtime.internalApp, "PUT", "/internal/v1/channels", {
          state: "DRAFT",
          name: `${kind}-${operation}`,
          account_id: account.data.id,
          adapter_version_id: builtinAdapterVersionId(kind),
          base_url: `http://127.0.0.1:${upstream.port}`,
          api_key: "fixture-probe-key",
        });
        expect(channel.status).toBe(200);
        const probe = await internalCall(
          runtime.internalApp,
          "POST",
          `/internal/v1/channels/${channel.data.id}/probe`,
          {
            upstream_model: "probe-model",
            operation,
          },
        );
        expect(probe.status).toBe(200);
        expect(probe.data).toMatchObject({ ok: true, http_status: 200 });
        expect(observed.splice(0)).toEqual([expected]);
      }
    } finally {
      await runtime.close();
      await upstream.stop(true);
    }
  }));
