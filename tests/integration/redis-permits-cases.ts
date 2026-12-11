import { builtinAdapterVersionId } from "../fixtures/provider-adapters.ts";
import { expect, spyOn, test } from "bun:test";
import { registerPermitLifecycleCases } from "./redis-permit-lifecycle-cases.ts";
import { createGatewayRuntime } from "@gateway/gateway";
import { ClusterCoordinator } from "@gateway/runtime";
import {
  BATCH_ACQUIRE_LUA,
  buildBatchAcquireArgs,
  createQuotaKeyCache,
  evalPermitPrepared,
} from "../../packages/runtime/src/cluster-redis.ts";
import {
  db,
  internalCall,
  makeConfig,
  redisUrl,
  waitForRedisState,
} from "./cluster-and-media-fixture.ts";

async function expectPermitCount(redis: Bun.RedisClient, key: string, expected = 0) {
  const deadline = performance.now() + 1_000;
  let remaining: unknown;
  do {
    remaining = await redis.send("ZCARD", [key]);
    if (remaining === expected) break;
    await Bun.sleep(20);
  } while (performance.now() < deadline);
  expect(remaining).toBe(expected);
}

export function registerPermitCases() {
  test("Redis script cache eviction keeps renewals and shared admission limits intact", async () => {
    const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const namespace = `script-cache-${crypto.randomUUID()}`;
    const first = new ClusterCoordinator({ redisUrl, namespace });
    const second = new ClusterCoordinator({ redisUrl, namespace });
    const limits = { rpm: 2, tpm: 6, concurrency: 1 };
    try {
      await Promise.all([first.start(), second.start(), redis.connect()]);
      const permit = await first.acquireRateLimit("test", limits, 3, 150);
      if (!permit.ok) throw new Error(`Initial Redis permit failed: ${permit.reason}`);
      try {
        await redis.send("SCRIPT", ["FLUSH", "SYNC"]);
        await Bun.sleep(260);
        expect(permit.signal?.aborted).toBe(false);
        expect(await second.acquireRateLimit("test", limits, 3, 150)).toEqual({
          ok: false,
          reason: "concurrency",
        });
      } finally {
        permit.release();
      }
      let admitted;
      for (let attempt = 0; attempt < 10; attempt++) {
        admitted = await second.acquireRateLimit("test", limits, 3, 150);
        if (admitted.ok) break;
        await Bun.sleep(10);
      }
      if (!admitted?.ok) throw new Error("Released Redis permit continued to block admission");
      admitted.release();
      expect(await redis.send("GET", [`${namespace}:rl:rpm:test`])).toBe("2");
      expect(await redis.send("GET", [`${namespace}:rl:tpm:test`])).toBe("6");
    } finally {
      redis.close();
      await Promise.all([first.close(), second.close()]);
    }
  });

  test.each([60_000, 90])(
    "a live Redis concurrency permit with %i ms TTL remains visible to another Gateway",
    async (leaseMs) => {
      const namespace = `concurrency-${crypto.randomUUID()}`;
      const nodeA = new ClusterCoordinator({ redisUrl, namespace });
      const nodeB = new ClusterCoordinator({ redisUrl, namespace });
      const limits = { rpm: 100, tpm: 100, concurrency: 1 };
      try {
        await nodeA.start();
        await nodeB.start();
        const first = await nodeA.acquireRateLimit("active-billingAccount", limits, 1, leaseMs);
        if (!first.ok) throw new Error("First concurrency permit rejected");
        try {
          await Bun.sleep(150);
          expect(await nodeB.acquireRateLimit("active-billingAccount", limits, 1, leaseMs)).toEqual(
            {
              ok: false,
              reason: "concurrency",
            },
          );
        } finally {
          first.release();
        }
      } finally {
        await nodeB.close();
        await nodeA.close();
      }
    },
  );

  test.each([
    [5_000, 60_000],
    [60_000, 5_000],
  ])(
    "a shared Redis concurrency key expires with the last permit (%i and %i ms)",
    async (first, second) => {
      const namespace = `shared-permit-ttl-${crypto.randomUUID()}`;
      const key = `${namespace}:rl:conc:shared`;
      const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
      const node = new ClusterCoordinator({ redisUrl, namespace });
      const peer = new ClusterCoordinator({ redisUrl, namespace });
      const permits: { release: () => void }[] = [];
      const limits = { rpm: 100, tpm: 100, concurrency: 2 };
      const scores = async () => {
        const members = (await redis.send("ZRANGE", [key, "0", "-1"])) as string[];
        return Promise.all(
          members.map(async (member) => Number(await redis.send("ZSCORE", [key, member]))),
        );
      };
      try {
        await Promise.all([node.start(), peer.start(), redis.connect()]);
        for (const ttl of [first, second]) {
          const permit = await node.acquireRateLimit("shared", limits, 1, ttl);
          if (!permit.ok) throw new Error(`Permit with TTL ${ttl} failed: ${permit.reason}`);
          permits.push(permit);
        }
        const expirations = await scores();
        expect(expirations).toHaveLength(2);
        expect(await redis.send("PEXPIRETIME", [key])).toBe(expirations[1]!);
        expect(await peer.acquireRateLimit("shared", limits, 1, 60_000)).toEqual({
          ok: false,
          reason: "concurrency",
        });
        permits[first < second ? 0 : 1]!.release();
        await expectPermitCount(redis, key, 1);
        expect(await scores()).toEqual([expirations[1]!]);
        expect(await redis.send("PEXPIRETIME", [key])).toBe(expirations[1]!);
        const next = await peer.acquireRateLimit("shared", limits, 1, 60_000);
        if (!next.ok) throw new Error(`Released slot stayed unavailable: ${next.reason}`);
        permits.push(next);
      } finally {
        for (const permit of permits) permit.release();
        await Promise.all([node.close(), peer.close()]);
        redis.close();
      }
    },
  );

  test("batched Redis permits flush pending releases before dispatching new acquires", async () => {
    const redis = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const namespace = `batch-rel-acq-${crypto.randomUUID()}`;
    const coord = new ClusterCoordinator({ redisUrl, namespace });
    const holdPermits: { release: () => void }[] = [];
    try {
      await Promise.all([coord.start(), redis.connect()]);
      for (let i = 0; i < 6; i++) {
        const p = await coord.acquireRateLimit(
          `bg-${i}`,
          { rpm: 1000, tpm: 1000, concurrency: 10 },
          1,
          60_000,
        );
        if (!p.ok) throw new Error(`Background permit failed: ${p.reason}`);
        holdPermits.push(p);
      }
      const tight = { rpm: 1000, tpm: 1000, concurrency: 1 };
      for (let round = 0; round < 15; round++) {
        if (round === 5) await redis.send("SCRIPT", ["FLUSH", "SYNC"]);
        const [pA, pB] = await Promise.all([
          coord.acquireRateLimit("tight-slot-a", tight, 1, 60_000),
          coord.acquireRateLimit("tight-slot-b", tight, 1, 60_000),
        ]);
        expect(pA.ok).toBe(true);
        expect(pB.ok).toBe(true);
        if (pA.ok) pA.release();
        if (pB.ok) pB.release();
      }
    } finally {
      for (const p of holdPermits) p.release();
      redis.close();
      await coord.close();
    }
  });

  registerPermitLifecycleCases();

  test("symptom: a timed-out Redis acquire creates a leaked permit after the first cleanup", async () => {
    const admin = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const namespace = `late-acquire-${crypto.randomUUID()}`;
    const key = `${namespace}:rl:conc:late-slot`;
    const tpmKey = `${namespace}:rl:tpm:late-slot`;
    const first = new ClusterCoordinator({ redisUrl, namespace });
    const second = new ClusterCoordinator({ redisUrl, namespace });
    const limits = { rpm: 1000, tpm: 1, concurrency: 1 };
    const forward = Promise.withResolvers<void>();
    const earlyCleanup = Promise.withResolvers<unknown>();
    const executed = Promise.withResolvers<unknown>();
    const refunded = Promise.withResolvers<unknown>();
    const send = Bun.RedisClient.prototype.send;
    let intercepted = false;
    const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
      this: Bun.RedisClient,
      command,
      args,
    ) {
      if (!intercepted && command === "EVALSHA" && args.includes(key)) {
        intercepted = true;
        await forward.promise;
        const result = await send.call(this, command, args);
        executed.resolve(result);
        return result;
      }
      const result = await send.call(this, command, args);
      if (command === "ZREM" && args[0] === key) earlyCleanup.resolve(result);
      if (command === "EVAL" && args[2] === tpmKey && args.at(-1) === "-1")
        refunded.resolve(result);
      return result;
    });
    try {
      await Promise.all([first.start(), second.start(), admin.connect()]);
      expect(await first.acquireRateLimit("late-slot", limits, 1, 30_000)).toEqual({
        ok: false,
        reason: "unavailable",
      });
      expect(first.isRedisConnected()).toBe(true);
      expect(await earlyCleanup.promise).toBe(0);
      forward.resolve();
      expect(await executed.promise).toEqual([await admin.get(tpmKey + ":window")]);
      expect(await refunded.promise).toBe(1);
      expect(await admin.get(tpmKey)).toBe("0");
      await expectPermitCount(admin, key);
      const next = await second.acquireRateLimit("late-slot", limits, 1, 30_000);
      expect(next.ok).toBe(true);
      if (next.ok) next.release();
    } finally {
      forward.resolve();
      mock.mockRestore();
      admin.close();
      await Promise.all([first.close(), second.close()]);
    }
  });

  test.each([1, 16])(
    "symptom: queued Redis requests hang behind %i timed-out acquire batches",
    async (batches) => {
      const namespace = `stalled-acquire-${crypto.randomUUID()}`;
      const coordinator = new ClusterCoordinator({ redisUrl, namespace });
      const limits = { rpm: 1000, tpm: 1000, concurrency: 1 };
      const started = Array.from({ length: batches }, () => Promise.withResolvers<void>());
      const resume = Promise.withResolvers<void>();
      const failed = { ok: false, reason: "unavailable" } as const;
      const background: (() => void)[] = [];
      const send = Bun.RedisClient.prototype.send;
      let index = 0;
      const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
        this: Bun.RedisClient,
        command,
        args,
      ) {
        if (
          command === "EVALSHA" &&
          args.some((arg) => arg.startsWith(`${namespace}:rl:conc:held-`))
        ) {
          started[index++]?.resolve();
          await resume.promise;
          throw new Error("Delayed Redis command failed");
        }
        return send.call(this, command, args);
      });
      try {
        await coordinator.start();
        for (let i = 0; i < 4; i++) {
          const permit = await coordinator.acquireRateLimit(`live-${i}`, limits, 1, 30_000);
          if (!permit.ok) throw new Error(`Preflight permit failed: ${permit.reason}`);
          background.push(permit.release);
        }
        const active = [];
        for (const [position, start] of started.entries()) {
          active.push(coordinator.acquireRateLimit(`held-${position}`, limits, 1, 2_900));
          await start.promise;
        }
        const queued = coordinator.acquireRateLimit("queued", limits, 1, 30_000);
        expect(await Promise.all(active)).toEqual(started.map(() => failed));
        const later = coordinator.acquireRateLimit("later", limits, 1, 30_000);
        const results = await Promise.race([
          Promise.all([queued, later]),
          Bun.sleep(600).then(() => "acquires still pending"),
        ]);
        if (batches === 1) {
          expect(results).toMatchObject([{ ok: true }, { ok: true }]);
        } else {
          expect(results).toEqual([failed, failed]);
        }
        if (Array.isArray(results)) for (const result of results) if (result.ok) result.release();
      } finally {
        resume.resolve();
        mock.mockRestore();
        for (const release of background) release();
        await coordinator.close();
      }
    },
  );

  test("symptom: a NOSCRIPT reply after the Redis acquire deadline still starts a quota write", async () => {
    const namespace = `expired-script-${crypto.randomUUID()}`;
    const key = `${namespace}:rl:conc:target`;
    const coordinator = new ClusterCoordinator({ redisUrl, namespace });
    const deliverCacheMiss = Promise.withResolvers<void>();
    const commandClient = Promise.withResolvers<Bun.RedisClient>();
    const send = Bun.RedisClient.prototype.send;
    let fallbackStarted = false;
    const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
      this: Bun.RedisClient,
      command,
      args,
    ) {
      if (command === "EVALSHA" && args.includes(key)) {
        await deliverCacheMiss.promise;
        commandClient.resolve(this);
        throw new Error("NOSCRIPT No matching script");
      }
      if (command === "EVAL" && args.includes(key)) fallbackStarted = true;
      return send.call(this, command, args);
    });
    try {
      await coordinator.start();
      expect(
        await coordinator.acquireRateLimit(
          "target",
          {
            rpm: 1000,
            tpm: 1000,
            concurrency: 1,
          },
          1,
          30_000,
        ),
      ).toEqual({ ok: false, reason: "unavailable" });
      deliverCacheMiss.resolve();
      const client = await commandClient.promise;
      expect(await send.call(client, "PING", [])).toBe("PONG");
      expect(await send.call(client, "GET", [`${namespace}:rl:rpm:target`])).toBeNull();
      expect(fallbackStarted).toBe(false);
    } finally {
      deliverCacheMiss.resolve();
      mock.mockRestore();
      await coordinator.close();
    }
  });

  test("a failed Redis acquire batch recovers the permit release sent with it", async () => {
    const admin = new Bun.RedisClient(redisUrl, { autoReconnect: false });
    const namespace = `piggyback-release-${crypto.randomUUID()}`;
    const coordA = new ClusterCoordinator({ redisUrl, namespace });
    const coordB = new ClusterCoordinator({ redisUrl, namespace });
    const tight = { rpm: 1000, tpm: 1000, concurrency: 1 };
    const releaseKey = `${namespace}:rl:conc:piggy-slot`;
    const background: (() => void)[] = [];
    const send = Bun.RedisClient.prototype.send;
    let combinedCommand: string[] | undefined;
    const mock = spyOn(Bun.RedisClient.prototype, "send").mockImplementation(async function (
      this: Bun.RedisClient,
      command,
      args,
    ) {
      if (command === "EVALSHA" && args.includes(`${namespace}:rl:conc:batch-slot`)) {
        combinedCommand = args;
        throw new Error("Redis command reply unavailable");
      }
      return send.call(this, command, args);
    });
    try {
      await Promise.all([coordA.start(), coordB.start(), admin.connect()]);
      for (let index = 0; index < 4; index++) {
        const permit = await coordA.acquireRateLimit(`background-${index}`, tight, 1, 30_000);
        if (!permit.ok) throw new Error(`Background permit failed: ${permit.reason}`);
        background.push(permit.release);
      }
      const held = await coordA.acquireRateLimit("piggy-slot", tight, 1, 30_000);
      if (!held.ok) throw new Error(`Initial permit failed: ${held.reason}`);
      expect(await coordB.acquireRateLimit("piggy-slot", tight, 1, 30_000)).toEqual({
        ok: false,
        reason: "concurrency",
      });

      held.release();
      const batch = await Promise.all(
        Array.from({ length: 256 }, () => coordA.acquireRateLimit("batch-slot", tight, 1, 30_000)),
      );
      expect(combinedCommand).toContain(releaseKey);
      expect(batch.every((result) => !result.ok && result.reason === "unavailable")).toBe(true);
      expect(coordA.isRedisConnected()).toBe(true);
      await expectPermitCount(admin, releaseKey);
      const next = await coordB.acquireRateLimit("piggy-slot", tight, 1, 30_000);
      expect(next.ok).toBe(true);
      if (next.ok) next.release();
    } finally {
      mock.mockRestore();
      for (const release of background) release();
      admin.close();
      await Promise.all([coordA.close(), coordB.close()]);
    }
  });

  test("combined authenticated POST IP and account quota enforces IP first, flushes early errors, and fails closed on corruption or Redis pause", async () => {
    const namespace = `stg_combined_ip_${crypto.randomUUID()}`;
    let upstreamCalls = 0;
    const upstream = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        upstreamCalls++;
        return Response.json({
          id: "cmpl_combined",
          object: "chat.completion",
          model: "combined-gpt",
          choices: [
            { index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
        });
      },
    });
    const config = makeConfig({
      redisNamespace: namespace,
      trustedProxyCidrs: ["127.0.0.1/32"],
      ingressIp: {
        mode: "enforce",
        windowMs: 10_000,
        maxRequests: 2,
        nodeMaxRequests: 64,
        maxPending: 32,
        timeoutMs: 200,
      },
    });
    const runtime = createGatewayRuntime({ config, db, wasmExecutor: null });
    const control = new Bun.RedisClient(redisUrl);
    try {
      await Promise.all([runtime.start(), control.connect()]);
      await waitForRedisState(true, runtime.cluster);
      const configure = async (method: string, path: string, body: Record<string, unknown>) => {
        const res = await internalCall(runtime.internalApp, method, path, body);
        expect([200, 201], JSON.stringify(res.data)).toContain(res.status);
        return res.data;
      };
      const acct1 = await configure("PUT", "/internal/v1/billing-accounts", {
        name: "combined-ip-1",
        currency: "USD",
        rpm: 3,
        tpm: 100_000,
        concurrency: 10,
      });
      const acct2 = await configure("PUT", "/internal/v1/billing-accounts", {
        name: "combined-ip-2",
        currency: "USD",
        rpm: 1,
        tpm: 100_000,
        concurrency: 10,
      });
      const acct3 = await configure("PUT", "/internal/v1/billing-accounts", {
        name: "combined-ip-3",
        currency: "USD",
        rpm: 2,
        tpm: 100_000,
        concurrency: 10,
      });
      const keys = await Promise.all(
        [acct1, acct2, acct3].map(async (acct, idx) =>
          String(
            (
              await configure("PUT", "/internal/v1/api-keys", {
                billing_account_id: acct.id,
                name: `combined-key-${idx}`,
              })
            ).key,
          ),
        ),
      );
      const [key1, key2, key3] = keys as [string, string, string];
      for (const [idx, acct] of [acct1, acct2, acct3].entries()) {
        await configure("POST", `/internal/v1/wallets/${acct.id}/credits`, {
          currency: "USD",
          external_ref: `combined-credit-${idx}-${namespace}`,
          amount_atoms: "1000000",
          kind: "CASH",
        });
      }
      const supAcct = await configure("PUT", "/internal/v1/upstream-accounts", {
        name: `combined-sup-${namespace}`,
      });
      await configure("POST", `/internal/v1/upstream-accounts/${supAcct.id}/recharges`, {
        currency: "USD",
        external_ref: `combined-sup-credit-${namespace}`,
        amount_atoms: "1000000",
      });
      const channel = await configure("PUT", "/internal/v1/channels", {
        account_id: supAcct.id,
        name: `combined-ch-${namespace}`,
        adapter_version_id: builtinAdapterVersionId("openai"),
        base_url: `http://127.0.0.1:${upstream.port}`,
        api_key: "sk-combined",
      });
      await configure("PUT", "/internal/v1/models", {
        name: "combined-gpt",
        operations: ["chat"],
        max_output_tokens: 64,
      });
      const makePrice = (side: "CUSTOMER" | "SUPPLIER") =>
        configure("POST", "/internal/v1/prices", {
          side,
          currency: "USD",
          rates: {
            input_tokens: { numerator: "1", denominator: "1" },
            output_tokens: { numerator: "1", denominator: "1" },
          },
          ceilings: { input_tokens: "1000", output_tokens: "64" },
        });
      const [custPrice, supPrice] = await Promise.all([
        makePrice("CUSTOMER"),
        makePrice("SUPPLIER"),
      ]);
      await configure("PUT", "/internal/v1/routes", {
        model_name: "combined-gpt",
        channel_id: channel.id,
        upstream_model: "combined-gpt",
        operation_allowlist: ["chat"],
        priority: 10,
        billing_price_id: custPrice.id,
        cost_version_id: supPrice.id,
      });
      await runtime.snapshot.load();

      const validBody = JSON.stringify({
        model: "combined-gpt",
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 16,
      });
      const postChat = (apiKey: string, ip: string, body = validBody) =>
        runtime.fetchPublic(
          new Request("http://gateway.test/v1/chat/completions", {
            method: "POST",
            headers: {
              authorization: `Bearer ${apiKey}`,
              "content-type": "application/json",
              "content-length": String(Buffer.byteLength(body)),
              "x-forwarded-for": ip,
            },
            body,
          }),
          { peerAddress: "127.0.0.1" },
        );

      expect((await postChat(key1, "198.51.100.1")).status).toBe(200);
      expect((await postChat(key1, "198.51.100.1")).status).toBe(200);

      const ipDenied = await postChat(key1, "198.51.100.1");
      expect(ipDenied.status).toBe(429);
      expect(Number(ipDenied.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await ipDenied.json()).toMatchObject({ error: { code: "ip_rate_limited" } });

      const earlyBadModel = await postChat(
        key1,
        "198.51.100.1",
        JSON.stringify({ model: "missing-model", messages: [{ role: "user", content: "hi" }] }),
      );
      expect(earlyBadModel.status).toBe(429);
      expect(Number(earlyBadModel.headers.get("retry-after"))).toBeGreaterThan(0);
      expect(await earlyBadModel.json()).toMatchObject({ error: { code: "ip_rate_limited" } });

      const earlyBadJson = await postChat(key1, "198.51.100.1", "{broken");
      expect(earlyBadJson.status).toBe(429);
      expect(await earlyBadJson.json()).toMatchObject({ error: { code: "ip_rate_limited" } });

      expect((await postChat(key1, "198.51.100.2")).status).toBe(200);
      const rpmDenied = await postChat(key1, "198.51.100.2");
      expect(rpmDenied.status).toBe(429);
      expect(await rpmDenied.json()).toMatchObject({ error: { code: "rate_limit_rpm" } });

      const corruptKey = `${namespace}:ingress:ip:198.51.100.3`;
      await control.send("SET", [corruptKey, "corrupt"]);
      const corruptResp = await postChat(key2, "198.51.100.3");
      expect(corruptResp.status).toBe(503);
      expect(await corruptResp.json()).toMatchObject({
        error: { code: "ingress_quota_unavailable" },
      });
      expect(await control.send("GET", [corruptKey])).toBe("corrupt");

      expect((await postChat(key2, "198.51.100.4")).status).toBe(200);

      expect(await control.send("CLIENT", ["PAUSE", "600", "ALL"])).toBe("OK");
      const pausedResp = await postChat(key3, "198.51.100.5");
      expect(pausedResp.status).toBe(503);
      expect(await pausedResp.json()).toMatchObject({
        error: { code: "ingress_quota_unavailable" },
      });
      expect(runtime.cluster.isRedisConnected()).toBe(true);
      expect(await control.send("PING", [])).toBe("PONG");
      expect((await postChat(key3, "198.51.100.6")).status).toBe(200);
      expect(upstreamCalls).toBe(5);
    } finally {
      control.close();
      await runtime.close();
      await upstream.stop(true);
    }
  });

  test.each([
    [499, 999],
    [500, 1000],
    [501, 1001],
    [550, 1100],
  ])(
    "single-scope Redis batches enforce IP precedence across %i additions and %i releases",
    async (addCount, releaseCount) => {
      const admin = new Bun.RedisClient(redisUrl, { autoReconnect: false });
      const namespace = `large-batch-${crypto.randomUUID()}`;
      const coord = new ClusterCoordinator({ redisUrl, namespace });
      const heldPermits: { release: () => void }[] = [];
      const luaKeys = createQuotaKeyCache(namespace)("lua-chunked");
      const luaIpKey = `${namespace}:ingress:ip:198.51.100.89`;
      try {
        await Promise.all([coord.start(), admin.connect()]);
        const tight = { rpm: 520, tpm: 5_200, concurrency: 520 };
        const blockedIp = { ip: "198.51.100.77", limit: 5, windowMs: 60_000, timeoutMs: 2_000 };
        const allowedIp = { ip: "198.51.100.78", limit: 1_000, windowMs: 60_000, timeoutMs: 2_000 };

        const firstWave = await Promise.all([
          ...Array.from({ length: 20 }, () =>
            coord.acquireRateLimit("hot-acct", tight, 10, 60_000, undefined, blockedIp),
          ),
          ...Array.from({ length: 260 }, () =>
            coord.acquireRateLimit("hot-acct", tight, 10, 60_000, undefined, allowedIp),
          ),
          ...Array.from({ length: 265 }, () =>
            coord.acquireRateLimit("hot-acct", tight, 10, 60_000),
          ),
        ]);

        let okCount = 0;
        let ipDeniedCount = 0;
        let concDeniedCount = 0;
        for (const res of firstWave) {
          if (res.ok) {
            okCount++;
            heldPermits.push(res);
          } else if (res.reason === "ip_rate_limited") {
            expect(res.retryAfterMs).toBeGreaterThan(0);
            ipDeniedCount++;
          } else if (res.reason === "concurrency") {
            concDeniedCount++;
          } else {
            throw new Error(`Unexpected acquire failure reason: ${res.reason}`);
          }
        }
        expect(okCount).toBe(520);
        expect(ipDeniedCount).toBe(15);
        expect(concDeniedCount).toBe(10);
        expect(Number(await admin.send("ZCARD", [`${namespace}:rl:conc:hot-acct`]))).toBe(520);
        expect(await admin.send("GET", [`${namespace}:rl:rpm:hot-acct`])).toBe("520");
        expect(await admin.send("GET", [`${namespace}:rl:tpm:hot-acct`])).toBe("5200");
        expect(await admin.send("GET", [`${namespace}:ingress:ip:${blockedIp.ip}`])).toBe("5");

        while (heldPermits.length > 0) heldPermits.pop()!.release();
        const secondLimits = { rpm: 1_040, tpm: 10_400, concurrency: 520 };
        const secondWave = await Promise.all(
          Array.from({ length: 520 }, () =>
            coord.acquireRateLimit("hot-acct", secondLimits, 10, 60_000),
          ),
        );
        for (const res of secondWave) {
          expect(res.ok).toBe(true);
          if (res.ok) heldPermits.push(res);
        }
        expect(Number(await admin.send("ZCARD", [`${namespace}:rl:conc:hot-acct`]))).toBe(520);
        expect(await admin.send("GET", [`${namespace}:rl:rpm:hot-acct`])).toBe("1040");
        expect(await admin.send("GET", [`${namespace}:rl:tpm:hot-acct`])).toBe("10400");
        while (heldPermits.length > 0) heldPermits.pop()!.release();
        await expectPermitCount(admin, `${namespace}:rl:conc:hot-acct`);

        const makeLuaItem = (
          member: string,
          concurrency: string,
          ingressIp?: { ip: string; limit: number; windowMs: number; timeoutMs: number },
        ) => ({
          keys: luaKeys,
          rpm: "2000",
          tpm: "20000",
          concurrency,
          estimatedTokens: "2",
          leaseTtlStr: "60000",
          member,
          ...(ingressIp ? { ingressIp } : {}),
        });
        const luaBlockedIp = { ip: "198.51.100.89", limit: 2, windowMs: 60_000, timeoutMs: 2_000 };
        const firstAllowed = Array.from({ length: addCount - 2 }, (_, i) => `lb-${i}`);
        const chunkedAddItems = [
          ...Array.from({ length: 5 }, (_, i) =>
            makeLuaItem(`la-${i}`, String(addCount), luaBlockedIp),
          ),
          ...firstAllowed.map((member) => makeLuaItem(member, String(addCount))),
        ];
        const addBuilt = buildBatchAcquireArgs(
          chunkedAddItems,
          undefined,
          (ip) => `${namespace}:ingress:ip:${ip}`,
        );
        const addRes = (await evalPermitPrepared(admin, BATCH_ACQUIRE_LUA, addBuilt.shaArgs)) as (
          number | string
        )[];
        expect(addRes.length).toBe(addCount + 3);
        const windowId = String(await admin.get(luaKeys.tpmKey + ":window"));
        expect(windowId).toMatch(/^tok:/);
        expect(addRes.filter((code) => code === windowId).length).toBe(addCount);
        expect(addRes.slice(2, 5).every((code) => typeof code === "number" && code < 0)).toBe(true);
        expect(Number(await admin.send("ZCARD", [luaKeys.concKey]))).toBe(addCount);
        expect(await admin.send("GET", [luaKeys.rpmKey])).toBe(String(addCount));
        expect(await admin.send("GET", [luaKeys.tpmKey])).toBe(String(addCount * 2));
        expect(await admin.send("GET", [luaIpKey])).toBe("2");

        const secondAllowed = Array.from({ length: releaseCount - addCount }, (_, i) => `lc-${i}`);
        const secondLuaItems = secondAllowed.map((member) =>
          makeLuaItem(member, String(releaseCount)),
        );
        const secondLuaBuilt = buildBatchAcquireArgs(secondLuaItems, undefined);
        const secondLuaRes = (await evalPermitPrepared(
          admin,
          BATCH_ACQUIRE_LUA,
          secondLuaBuilt.shaArgs,
        )) as string[];
        expect(secondLuaRes).toEqual(Array(secondAllowed.length).fill(windowId));
        expect(Number(await admin.send("ZCARD", [luaKeys.concKey]))).toBe(releaseCount);

        const allLuaMembers = ["la-0", "la-1", ...firstAllowed, ...secondAllowed];
        const relGroups = new Map<string, string[]>([[luaKeys.concKey, allLuaMembers]]);
        const remBuilt = buildBatchAcquireArgs([makeLuaItem("final-slot", "1")], relGroups);
        const remRes = (await evalPermitPrepared(
          admin,
          BATCH_ACQUIRE_LUA,
          remBuilt.shaArgs,
        )) as string[];
        expect(remRes).toEqual([windowId]);
        expect(Number(await admin.send("ZCARD", [luaKeys.concKey]))).toBe(1);
        expect(await admin.send("ZSCORE", [luaKeys.concKey, "final-slot"])).not.toBeNull();
        expect(await admin.send("ZSCORE", [luaKeys.concKey, "la-0"])).toBeNull();
        expect(await admin.send("ZSCORE", [luaKeys.concKey, secondAllowed.at(-1)!])).toBeNull();
      } finally {
        while (heldPermits.length > 0) heldPermits.pop()!.release();
        await admin
          .send("DEL", [luaKeys.rpmKey, luaKeys.tpmKey, luaKeys.concKey, luaIpKey])
          .catch(() => undefined);
        admin.close();
        await coord.close();
      }
    },
  );
}
