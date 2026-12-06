import { expect, spyOn, test } from "bun:test";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { createDialScheduler } from "../dial-scheduler.ts";
import { createTransport } from "../network.ts";

test.each(["sync", "async"] as const)(
  "property: %s prepared dispatch consumes its reservation once under send, release and invalid-body sequences",
  async (mode) => {
    const received: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        received.push(await request.text());
        return new Response("accepted");
      },
    });
    const transport = createTransport(1);
    const actions = ["send", "release", "stream"] as const;
    try {
      for (const first of actions) {
        for (const second of actions) {
          for (const third of actions) {
            const sequence = [first, second, third];
            const label = sequence.join("/");
            if (mode === "sync") {
              const warmup = await transport.fetchFast(server.url, {}, true);
              expect(warmup, label).toMatchObject({ fast: true, status: 200 });
            }
            const priorCount = received.length;
            const dispatch =
              mode === "sync"
                ? transport.tryPrepareDispatchSync(server.url, true)
                : await transport.prepareDispatch(server.url, label.length, {}, true);
            expect(dispatch, label).not.toBeNull();
            try {
              for (let index = 0; index < sequence.length; index++) {
                const action = sequence[index]!;
                if (action === "release") {
                  dispatch!.release();
                  continue;
                }
                const body = action === "stream" ? new Blob([label]).stream() : label;
                const request = dispatch!.fetchFast({ method: "POST", body });
                if (index !== 0) {
                  await expect(request, label).rejects.toMatchObject({
                    code: "upstream_not_dispatched",
                  });
                } else if (action === "stream") {
                  await expect(request, label).rejects.toBeInstanceOf(TypeError);
                } else {
                  const response = await request;
                  if (response.fast) {
                    expect(response.status, label).toBe(200);
                    expect(new TextDecoder().decode(response.body), label).toBe("accepted");
                  } else {
                    expect(response.response.status, label).toBe(200);
                    expect(await response.response.text(), label).toBe("accepted");
                  }
                }
              }
              expect(received.slice(priorCount), label).toEqual(first === "send" ? [label] : []);
            } finally {
              dispatch?.release();
            }
          }
        }
      }
    } finally {
      transport.close();
      await server.stop(true);
    }
  },
);

const caps = [
  { configured: undefined, capacity: 16 },
  { configured: 1, capacity: 1 },
  { configured: 2, capacity: 2 },
  { configured: 4, capacity: 4 },
];

for (const { configured, capacity } of caps) {
  test(`property: dial reservations saturate at ${capacity} and repeated release transfers one slot`, async () => {
    const scheduler = createDialScheduler(
      8,
      configured === undefined ? {} : { concurrency: configured },
    );
    const aborter = new AbortController();
    try {
      const permits = Array.from({ length: capacity }, () => scheduler.acquire("origin-a", 1));
      for (const permit of permits) expect(permit).not.toBeInstanceOf(Promise);
      const waiting = scheduler.acquire("origin-a", 1, aborter.signal);
      expect(waiting).toBeInstanceOf(Promise);
      const independent = scheduler.acquire("origin-b", 1);
      expect(independent).not.toBeInstanceOf(Promise);
      (await independent).release();

      const released = await permits[0]!;
      released.release();
      released.release();
      const replacement = await waiting;
      const afterDuplicateRelease = scheduler.acquire("origin-a", 1, aborter.signal);
      expect(afterDuplicateRelease).toBeInstanceOf(Promise);
      aborter.abort();
      await expect(afterDuplicateRelease).rejects.toMatchObject({
        code: "upstream_not_dispatched",
      });
      replacement.release();
      for (const permit of permits) (await permit).release();
    } finally {
      scheduler.close();
    }
  });
}

test.each([17, 20])(
  "property: default dial slots isolate two physical targets with %i concurrent TLS handshakes",
  async (requests) => {
    const saturated = new Set<Socket>();
    const independent = new Set<Socket>();
    const reachedLimit = Promise.withResolvers<void>();
    const reachedReplacement = Promise.withResolvers<void>();
    const reachedIndependent = Promise.withResolvers<void>();
    let arrivals = 0;
    const primary = createServer((socket) => {
      saturated.add(socket);
      if (++arrivals === 16) reachedLimit.resolve();
      if (arrivals === 17) reachedReplacement.resolve();
    });
    const secondary = createServer((socket) => {
      independent.add(socket);
      reachedIndependent.resolve();
    });
    const transport = createTransport();
    const aborters = Array.from({ length: requests }, () => new AbortController());
    const otherAborter = new AbortController();
    const attempts: Promise<unknown>[] = [];
    const deadline = AbortSignal.timeout(2000);
    try {
      await Promise.all([
        once(primary.listen(0, "127.0.0.1"), "listening"),
        once(secondary.listen(0, "127.0.0.1"), "listening"),
      ]);
      function fetchThrough(server: typeof primary, aborter: AbortController) {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("TLS fixture did not bind");
        return transport
          .fetchFast(
            new URL(`https://127.0.0.1:${address.port}/`),
            { signal: aborter.signal },
            true,
          )
          .catch((error: unknown) => error);
      }
      async function observe(event: Promise<void>, phase: string) {
        await Promise.race([
          event,
          once(deadline, "abort").then(() => {
            throw new Error(`Timed out at ${phase}; accepted ${arrivals} primary connections`);
          }),
        ]);
      }
      attempts.push(...aborters.map((aborter) => fetchThrough(primary, aborter)));
      await observe(reachedLimit.promise, "initial saturation");
      attempts.push(fetchThrough(secondary, otherAborter));
      await observe(reachedIndependent.promise, "independent target");
      expect(saturated.size).toBe(16);
      expect(independent.size).toBe(1);
      aborters[0]!.abort();
      expect(await attempts[0]).toMatchObject({ code: "upstream_not_dispatched" });
      await observe(reachedReplacement.promise, "replacement connection");
      expect(arrivals).toBe(17);
    } finally {
      for (const aborter of [...aborters, otherAborter]) aborter.abort();
      await Promise.all(attempts);
      transport.close();
      for (const socket of [...saturated, ...independent]) socket.destroy();
      await Promise.all(
        [primary, secondary].map(
          (server) => new Promise<void>((done) => server.close(() => done())),
        ),
      );
    }
  },
);

test.each([19_999, 20_000, 20_001, 29_999])(
  "property: an idle HTTP/1 socket is reusable exactly below the 20-second horizon (%i ms)",
  async (idleMs) => {
    let monotonicTime = 50_000;
    const now = spyOn(performance, "now").mockImplementation(() => monotonicTime);
    const ports: number[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, instance) {
        ports.push(instance.requestIP(request)!.port);
        return new Response("ok");
      },
    });
    const transport = createTransport(4);
    try {
      for (let request = 0; request < 2; request++) {
        const response = await transport.fetchFast(server.url, {}, true);
        expect(response).toMatchObject({ fast: true, status: 200 });
        monotonicTime += idleMs;
      }
      expect(ports).toHaveLength(2);
      expect(ports[0] === ports[1]).toBe(idleMs < 20_000);
    } finally {
      transport.close();
      await server.stop(true);
      now.mockRestore();
    }
  },
);
