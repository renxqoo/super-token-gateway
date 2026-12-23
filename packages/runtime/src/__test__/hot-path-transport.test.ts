import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { verifier } from "../crypto.ts";
import { resolveHttpPoolConfig } from "../dial-scheduler.ts";
import { createTransport } from "../network.ts";

describe("RT-1 high-concurrency transport, backpressure, DNS cache, and native HMAC", () => {
  test("resolveHttpPoolConfig scales defaults above 1024 connections and honors explicit overrides", () => {
    const standard = resolveHttpPoolConfig(1024);
    expect(standard.maxIdle).toBe(512);
    expect(standard.maxQueued).toBe(1024);
    expect(standard.maxQueueBytes).toBe(64 * 1024 * 1024);
    expect(standard.dialMaxQueued).toBe(1024);
    expect(standard.dialLimits.concurrency).toBe(16);
    expect(standard.dialLimits.startsPerSecond).toBe(2000);

    const high = resolveHttpPoolConfig(8192);
    expect(high.maxIdle).toBe(4096);
    expect(high.maxQueued).toBe(8192);
    expect(high.maxQueueBytes).toBe(128 * 1024 * 1024);
    expect(high.dialMaxQueued).toBe(8192);
    expect(high.dialLimits.concurrency).toBe(256);
    expect(high.dialLimits.startsPerSecond).toBe(20_000);

    const huge = resolveHttpPoolConfig(65535);
    expect(huge.maxQueueBytes).toBe(512 * 1024 * 1024);

    const custom = resolveHttpPoolConfig(512, {
      maxIdle: 128,
      maxQueued: 2048,
      maxQueueBytes: 96 * 1024 * 1024,
      dialConcurrency: 64,
      dialRatePerSec: 12_000,
      dialMaxQueued: 1536,
    });
    expect(custom.maxIdle).toBe(128);
    expect(custom.maxQueued).toBe(2048);
    expect(custom.maxQueueBytes).toBe(96 * 1024 * 1024);
    expect(custom.dialMaxQueued).toBe(1536);
    expect(custom.dialLimits.concurrency).toBe(64);
    expect(custom.dialLimits.startsPerSecond).toBe(12_000);
  });

  test("high-concurrency transport allows more than 16 simultaneous handshakes without blocking", async () => {
    const sockets = new Set<Socket>();
    const reached24 = Promise.withResolvers<void>();
    const server = createServer((socket) => {
      sockets.add(socket);
      if (sockets.size === 24) reached24.resolve();
    });
    await once(server.listen(0, "127.0.0.1"), "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind");

    const transport = createTransport(2048);
    const aborters = Array.from({ length: 24 }, () => new AbortController());
    const attempts = aborters.map((aborter) =>
      transport
        .fetchFast(new URL(`https://127.0.0.1:${address.port}/`), { signal: aborter.signal }, true)
        .catch(() => undefined),
    );
    try {
      await Promise.race([
        reached24.promise,
        Bun.sleep(2000).then(() => {
          throw new Error(`Expected 24 concurrent dials, observed ${sockets.size}`);
        }),
      ]);
      expect(sockets.size).toBe(24);
    } finally {
      for (const aborter of aborters) aborter.abort();
      await Promise.all(attempts);
      transport.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("bun HTTP/1.1 streaming response pauses upstream socket on slow consumer and preserves keep-alive reuse", async () => {
    const totalPayloadBytes = 8 * 1024 * 1024;
    const block = Buffer.alloc(64 * 1024, 97);
    let serverBackpressured = false;
    let bytesWrittenBeforeResume = 0;
    let connections = 0;
    let reqCount = 0;

    const server = createServer((socket) => {
      connections++;
      let reqBuf = "";
      socket.on("data", (chunk) => {
        reqBuf += chunk.toString("latin1");
        if (!reqBuf.includes("\r\n\r\n")) return;
        reqBuf = "";
        reqCount++;
        if (reqCount === 1) {
          socket.write(
            `HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: ${totalPayloadBytes}\r\nConnection: keep-alive\r\n\r\n`,
          );
          let sent = 0;
          const pump = () => {
            while (sent < totalPayloadBytes && !socket.destroyed) {
              const remaining = totalPayloadBytes - sent;
              const slice = remaining >= block.byteLength ? block : block.subarray(0, remaining);
              sent += slice.byteLength;
              if (!socket.write(slice)) {
                serverBackpressured = true;
                bytesWrittenBeforeResume = sent;
                return;
              }
            }
          };
          socket.on("drain", pump);
          pump();
        } else {
          socket.write("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: keep-alive\r\n\r\nok");
        }
      });
    });

    await once(server.listen(0, "127.0.0.1"), "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind");

    const transport = createTransport(2);
    const url = new URL(`http://127.0.0.1:${address.port}/stream`);
    try {
      const response = await transport.fetch(url, { signal: AbortSignal.timeout(10_000) }, true);
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const first = await reader.read();
      expect(first.done).toBe(false);
      let received = first.value!.byteLength;

      await Bun.sleep(100);
      expect(serverBackpressured).toBe(true);
      expect(bytesWrittenBeforeResume).toBeLessThan(totalPayloadBytes);

      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        received += next.value.byteLength;
      }
      expect(received).toBe(totalPayloadBytes);

      const followUp = await transport.fetch(url, { signal: AbortSignal.timeout(2000) }, true);
      expect(followUp.status).toBe(200);
      expect(await followUp.text()).toBe("ok");
      expect(connections).toBe(1);
    } finally {
      transport.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("DNS cache fast hit serves cached entries and evicts oldest entry when full", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response("ok"),
    });
    let lookups = 0;
    const transport = createTransport(4, {
      dnsCacheTtlMs: 5_000,
      dnsCacheMaxEntries: 4,
      dnsLookup: async () => {
        lookups++;
        return [{ address: "127.0.0.1", family: 4 }];
      },
    });
    try {
      const urlA = new URL(`http://a.example:${server.port}/`);
      const urlB = new URL(`http://b.example:${server.port}/`);
      const urlC = new URL(`http://c.example:${server.port}/`);
      const urlD = new URL(`http://d.example:${server.port}/`);
      const urlE = new URL(`http://e.example:${server.port}/`);

      await transport.fetchFast(urlA, {}, true);
      await transport.fetchFast(urlA, {}, true);
      expect(lookups).toBe(1);

      await transport.fetchFast(urlB, {}, true);
      await transport.fetchFast(urlC, {}, true);
      await transport.fetchFast(urlA, {}, true);
      await transport.fetchFast(urlD, {}, true);
      await transport.fetchFast(urlE, {}, true);
      expect(lookups).toBe(5);

      await transport.fetchFast(urlA, {}, true);
      expect(lookups).toBe(5);

      await transport.fetchFast(urlB, {}, true);
      expect(lookups).toBe(6);
    } finally {
      transport.close();
      await server.stop(true);
    }
  });

  test("verifier native Bun.CryptoHasher matches node:crypto createHmac byte-for-byte", () => {
    const pairs: [string, string][] = [
      ["sk_live_test_token_1234567890", "pepper-secret"],
      ["", "pepper"],
      ["secret-value", ""],
      ["", ""],
      ["token", "k".repeat(64)],
      ["token", "k".repeat(128)],
      ["utf8-密钥-🚀", "pepper-胡椒-🔑"],
    ];
    for (const [secret, pepper] of pairs) {
      const expected = createHmac("sha256", pepper).update(secret).digest("hex");
      expect(verifier(secret, pepper), `${secret}:${pepper.length}`).toBe(expected);
    }
  });
});
