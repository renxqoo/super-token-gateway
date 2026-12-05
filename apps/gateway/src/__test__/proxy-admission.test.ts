import { expect, spyOn, test } from "bun:test";
import { createConnection } from "node:net";
import { createKey } from "@gateway/runtime";
import { authenticateRequest } from "../inference/auth.ts";
import { handleInferenceRequest } from "../proxy.ts";
import { ProxyRuntimeState } from "../proxy-state.ts";
import { createBodyBufferBudget } from "../public-ingress.ts";
import {
  makeBillingAccount,
  makeSnapshot,
  makeApiKey,
  makeConfig,
  makeFakeDeps,
  TEST_PEPPER,
} from "./proxy-fixture.ts";

function sendSlowChunkedUpload(
  port: number,
  apiKey: string,
  initialChunk: string,
): { response: Promise<string>; close: () => void } {
  const socket = createConnection({ host: "127.0.0.1", port });
  const chunks: Buffer[] = [];
  const response = new Promise<string>((resolve) => {
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("error", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
  socket.on("connect", () => {
    const hexLen = Buffer.byteLength(initialChunk, "utf8").toString(16);
    socket.write(
      `POST /v1/chat/completions HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Authorization: Bearer ${apiKey}\r\n` +
        `Content-Type: application/json\r\n` +
        `Transfer-Encoding: chunked\r\n` +
        `Connection: close\r\n\r\n` +
        `${hexLen}\r\n${initialChunk}\r\n`,
    );
  });
  return {
    response,
    close: () => socket.destroy(),
  };
}

function sendSlowJsonUpload(
  port: number,
  apiKey: string,
  contentLength: number,
  initialBody: string,
): { response: Promise<string>; close: () => void } {
  const socket = createConnection({ host: "127.0.0.1", port });
  const chunks: Buffer[] = [];
  const response = new Promise<string>((resolve) => {
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("error", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
  socket.on("connect", () => {
    socket.write(
      `POST /v1/chat/completions HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        `Authorization: Bearer ${apiKey}\r\n` +
        `Content-Type: application/json\r\n` +
        `Content-Length: ${contentLength}\r\n` +
        `Connection: close\r\n\r\n` +
        initialBody,
    );
  });
  return {
    response,
    close: () => socket.destroy(),
  };
}

test.each([
  ["content-length", 60],
  ["content-length", 120],
  ["chunked", 60],
  ["chunked", 120],
] as const)(
  "F1 symptom: stalled %s JSON upload exceeds its %i ms deadline and retains admission",
  async (framing, bodyReadTimeoutMs) => {
    const proj = makeBillingAccount("11111111-1111-4111-8111-111111111111", 4);
    const rawKey = createKey();
    const snap = makeSnapshot(1, [proj], [makeApiKey(rawKey, proj.id)]);
    const config = makeConfig({
      maxInFlight: 4,
      attemptTimeoutMs: 500,
      bodyReadTimeoutMs,
    });
    const deps = makeFakeDeps(snap, config);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        return handleInferenceRequest(
          {
            req: { raw: req, query: () => undefined },
            json(data, status, headers) {
              return new Response(JSON.stringify(data), {
                status: status ?? 200,
                headers: { "content-type": "application/json", ...headers },
              });
            },
          },
          deps,
          "chat",
        );
      },
    });
    const partial = '{"model":"gpt"';
    const conn =
      framing === "chunked"
        ? sendSlowChunkedUpload(server.port!, rawKey, partial)
        : sendSlowJsonUpload(server.port!, rawKey, 200, partial);
    try {
      const raw = await Promise.race([
        conn.response,
        Bun.sleep(1000).then(() => "TIMED_OUT_WAITING_FOR_RESPONSE"),
      ]);
      expect(raw).toContain("408");
      expect(raw).toContain("request_timeout");
      const deadline = performance.now() + 500;
      while (deps.lifecycle.size && performance.now() < deadline) await Bun.sleep(5);
      expect(deps.lifecycle.size).toBe(0);
      const complete = await fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${rawKey}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "not-registered" }),
      });
      expect(complete.status).toBe(404);
    } finally {
      conn.close();
      deps.state?.close();
      deps.transport.close();
      await server.stop(true);
    }
  },
);

test.each([1, 2, 4])(
  "F1 symptom: a tenant with %i stalled uploads can bypass its concurrency cap",
  async (limit) => {
    const projA = makeBillingAccount("11111111-1111-4111-8111-111111111111", limit);
    const projB = makeBillingAccount("22222222-2222-4222-8222-222222222222", 2);
    const keyA = createKey();
    const keyB = createKey();
    const snap = makeSnapshot(
      1,
      [projA, projB],
      [makeApiKey(keyA, projA.id), makeApiKey(keyB, projB.id)],
    );
    const config = makeConfig({
      maxInFlight: limit + 2,
      attemptTimeoutMs: 2_000,
      bodyReadTimeoutMs: 1_500,
    });
    const deps = makeFakeDeps(snap, config);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        return handleInferenceRequest(
          {
            req: { raw: req, query: () => undefined },
            json(data, status, headers) {
              return new Response(JSON.stringify(data), {
                status: status ?? 200,
                headers: { "content-type": "application/json", ...headers },
              });
            },
          },
          deps,
          "chat",
        );
      },
    });
    const stalled = Array.from({ length: limit }, () =>
      sendSlowJsonUpload(server.port!, keyA, 200, "{"),
    );
    try {
      const deadline = Date.now() + 1000;
      while (deps.lifecycle.size < limit && Date.now() < deadline) await Bun.sleep(5);
      expect(deps.lifecycle.size).toBe(limit);

      const thirdA = sendSlowJsonUpload(server.port!, keyA, 200, "{");
      const thirdARaw = await Promise.race([
        thirdA.response,
        Bun.sleep(600).then(() => "THIRD_A_BLOCKED_ON_BODY_READ"),
      ]);
      thirdA.close();
      expect(thirdARaw).toContain("429");
      expect(thirdARaw).toContain("rate_limit_concurrency");

      const resB = await fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${keyB}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "missing-model" }),
      });
      expect(resB.status).toBe(404);
    } finally {
      for (const connection of stalled) connection.close();
      deps.state?.close();
      deps.transport.close();
      await server.stop(true);
    }
  },
);

test.each(["ABC", "ACB", "BAC", "BCA", "CAB", "CBA"])(
  "F8 symptom: independent runtime auth caches share one Key identity (%s warm-up order)",
  (order) => {
    const rawKey = createKey();
    const config = makeConfig();
    const instances = new Map(
      [...order].map((label) => {
        const account = makeBillingAccount(crypto.randomUUID(), 10);
        const snapshot = makeSnapshot(1, [account], [makeApiKey(rawKey, account.id)]);
        return [label, { account, snapshot, runtime: new ProxyRuntimeState(2) }] as const;
      }),
    );
    const context = () => ({
      req: {
        raw: new Request("http://127.0.0.1/v1/chat/completions", {
          headers: { authorization: `Bearer ${rawKey}` },
        }),
        query: () => undefined,
      },
      json: (d: unknown, s?: number) => Response.json(d, { status: s ?? 200 }),
    });

    try {
      for (const label of order + [...order].reverse().join("") + order) {
        const { account, snapshot, runtime } = instances.get(label)!;
        expect(
          authenticateRequest(context(), snapshot, config, "chat", undefined, runtime)
            .billingAccount.id,
          label,
        ).toBe(account.id);
        expect(
          authenticateRequest(context(), snapshot, config, "chat").billingAccount.id,
          label + " uncached",
        ).toBe(account.id);
      }
    } finally {
      for (const { runtime } of instances.values()) runtime.close();
    }
  },
);

test.each([0, 1, 2, 4, 5, 8])(
  "valid keys reuse the last %i distinct verifications through warm-up and eviction",
  (capacity) => {
    const account = makeBillingAccount("tenant", 10);
    const rawKeys = Array.from({ length: Math.max(2, capacity + 1) }, () => createKey());
    const records = rawKeys.map((key) => makeApiKey(key, account.id));
    const snap = makeSnapshot(1, [account], records);
    const reads = spyOn(snap.keysByVerifier, "get");
    const state = new ProxyRuntimeState(capacity);
    try {
      const indices = rawKeys.map((_, index) => index);
      const trace = [0, 1, 0, ...indices.slice(2), 0, ...indices.toReversed(), ...indices];
      for (const [step, index] of trace.entries()) {
        const prefix = trace.slice(0, step);
        const previous = prefix.lastIndexOf(index);
        const reuseDistance = new Set(prefix.slice(previous + 1)).size;
        const cached = previous >= 0 && reuseDistance < capacity;
        const before = reads.mock.calls.length;
        expect(state.lookupVerifiedKey(rawKeys[index]!, snap, TEST_PEPPER)?.id).toBe(
          records[index]!.id,
        );
        expect(reads.mock.calls.length === before, `step=${step} key=${index}`).toBe(cached);
      }
    } finally {
      reads.mockRestore();
      state.close();
    }
  },
);

test.each(["content-length", "chunked"] as const)(
  "symptom: native HTTP drain leaves a stalled %s keep-alive socket open",
  async (framing) => {
    const proj = makeBillingAccount("11111111-1111-4111-8111-111111111111", 4);
    const rawKey = createKey();
    const snap = makeSnapshot(1, [proj], [makeApiKey(rawKey, proj.id)]);
    const config = makeConfig({
      maxInFlight: 4,
      maxBodyBytes: 4096,
      attemptTimeoutMs: 5_000,
      bodyReadTimeoutMs: 5_000,
      ingressBodyBufferBytes: 4096,
    });
    const deps = makeFakeDeps(snap, config);
    const bodyBudget = createBodyBufferBudget(4096);
    deps.bodyBufferBudget = bodyBudget;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        return handleInferenceRequest(
          {
            req: { raw: req, query: () => undefined },
            json(data, status, headers) {
              return new Response(JSON.stringify(data), {
                status: status ?? 200,
                headers: { "content-type": "application/json", ...headers },
              });
            },
          },
          deps,
          "chat",
        );
      },
    });
    const socket = createConnection({ host: "127.0.0.1", port: server.port! });
    const chunks: Buffer[] = [];
    let clientSawClose = false;
    const closed = new Promise<string>((resolve) => {
      socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      socket.on("end", () => {
        clientSawClose = true;
        resolve(Buffer.concat(chunks).toString("utf8"));
      });
      socket.on("close", () => {
        clientSawClose = true;
        resolve(Buffer.concat(chunks).toString("utf8"));
      });
      socket.on("error", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
    socket.on("connect", () => {
      const partial = '{"model":"gpt"';
      const chunk = `${Buffer.byteLength(partial).toString(16)}\r\n${partial}\r\n`;
      socket.write(
        `POST /v1/chat/completions HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${server.port}\r\n` +
          `Authorization: Bearer ${rawKey}\r\n` +
          `Content-Type: application/json\r\n` +
          (framing === "chunked" ? "Transfer-Encoding: chunked\r\n" : "Content-Length: 200\r\n") +
          `Connection: keep-alive\r\n\r\n` +
          (framing === "chunked" ? chunk : partial),
      );
    });
    try {
      const deadline = Date.now() + 1000;
      while (deps.lifecycle.size < 1 && Date.now() < deadline) await Bun.sleep(5);
      expect(deps.lifecycle.size).toBe(1);
      const draining = deps.lifecycle.drain(500);
      const raw = await Promise.race([
        closed,
        Bun.sleep(1000).then(() => "STALLED_KEEPALIVE_NOT_CLOSED"),
      ]);
      expect(raw).toContain("503");
      expect(raw).toContain("overloaded");
      expect(raw.toLowerCase()).toContain("connection: close");
      expect(clientSawClose).toBe(true);
      await draining;
      expect(deps.lifecycle.size).toBe(0);
      expect(bodyBudget.metrics()).toContain("gateway_ingress_body_buffer_reserved_bytes 0");
    } finally {
      socket.destroy();
      deps.state?.close();
      deps.transport.close();
      await server.stop(true);
    }
  },
);

test("unauthorized and rate-limited POST requests with partial large bodies reject immediately before body completion", async () => {
  const proj = makeBillingAccount("11111111-1111-4111-8111-111111111177", 1);
  const validKey = createKey();
  const disabledKey = createKey();
  const unknownKey = createKey();
  const disabledRec = { ...makeApiKey(disabledKey, proj.id), enabled: false };
  const snap = makeSnapshot(1, [proj], [makeApiKey(validKey, proj.id), disabledRec]);
  const config = makeConfig({
    maxInFlight: 8,
    maxBodyBytes: 1024 * 1024,
    attemptTimeoutMs: 5_000,
    bodyReadTimeoutMs: 5_000,
  });
  const deps = makeFakeDeps(snap, config);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      return handleInferenceRequest(
        {
          req: { raw: req, query: () => undefined },
          json(data, status, headers) {
            return new Response(JSON.stringify(data), {
              status: status ?? 200,
              headers: { "content-type": "application/json", ...headers },
            });
          },
        },
        deps,
        "chat",
      );
    },
  });
  const partialPrefix = `{"model":"gpt-4o","messages":[{"role":"user","content":"${"a".repeat(960)}`;
  const declaredLen = 512 * 1024;
  const openConns: Array<{ close: () => void }> = [];
  try {
    for (const badKey of [unknownKey, disabledKey]) {
      const conn = sendSlowJsonUpload(server.port!, badKey, declaredLen, partialPrefix);
      openConns.push(conn);
      const t0 = performance.now();
      const raw = await Promise.race([
        conn.response,
        Bun.sleep(800).then(() => "TIMED_OUT_WAITING_FOR_401"),
      ]);
      const elapsed = performance.now() - t0;
      conn.close();
      expect(raw).toContain("401");
      expect(raw).toContain("unauthorized");
      expect(elapsed).toBeLessThan(800);
    }

    const blocker = sendSlowJsonUpload(server.port!, validKey, declaredLen, partialPrefix);
    openConns.push(blocker);
    const deadline = Date.now() + 1000;
    while (deps.lifecycle.size < 1 && Date.now() < deadline) await Bun.sleep(5);
    expect(deps.lifecycle.size).toBe(1);

    const limited = sendSlowJsonUpload(server.port!, validKey, declaredLen, partialPrefix);
    openConns.push(limited);
    const t0 = performance.now();
    const limitedRaw = await Promise.race([
      limited.response,
      Bun.sleep(800).then(() => "TIMED_OUT_WAITING_FOR_429"),
    ]);
    const elapsed = performance.now() - t0;
    limited.close();
    expect(limitedRaw).toContain("429");
    expect(limitedRaw).toContain("rate_limit_concurrency");
    expect(elapsed).toBeLessThan(800);

    blocker.close();
    const drainDeadline = Date.now() + 1000;
    while (deps.lifecycle.size > 0 && Date.now() < drainDeadline) await Bun.sleep(5);
    expect(deps.lifecycle.size).toBe(0);

    const control = await fetch(`http://127.0.0.1:${server.port}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${validKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "not-configured",
        messages: [{ role: "user", content: "ok" }],
      }),
    });
    expect(control.status).toBe(404);
  } finally {
    for (const conn of openConns) conn.close();
    deps.state?.close();
    deps.transport.close();
    await server.stop(true);
  }
});
