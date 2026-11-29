import { expect, spyOn, test } from "bun:test";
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
