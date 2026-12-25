import { describe, expect, test } from "bun:test";
import type { RedisClient } from "bun";
import {
  configInvalidateChannel,
  createManagedRedisSubscriber,
  publishConfigEpoch,
  type RedisCommandSender,
  type RedisPubSubListener,
  type RedisSubscriberClient,
} from "../index.ts";

class FakeSubscriberClient implements RedisSubscriberClient {
  connected = false;
  onclose: RedisSubscriberClient["onclose"] = null;
  connectCalls = 0;
  closeCalls = 0;
  subscribeCalls: string[][] = [];
  private listeners: { channels: Set<string>; listener: RedisPubSubListener }[] = [];
  private readonly hooks: {
    onConnect?: () => Promise<void>;
    onSubscribe?: () => Promise<void>;
  };

  constructor(
    hooks: {
      onConnect?: () => Promise<void>;
      onSubscribe?: () => Promise<void>;
    } = {},
  ) {
    this.hooks = hooks;
  }

  async connect(): Promise<void> {
    this.connectCalls += 1;
    if (this.hooks.onConnect) await this.hooks.onConnect();
    this.connected = true;
  }

  close(): void {
    this.closeCalls += 1;
    this.connected = false;
  }

  async subscribe(channels: string[], listener: RedisPubSubListener): Promise<number> {
    this.subscribeCalls.push([...channels]);
    if (this.hooks.onSubscribe) await this.hooks.onSubscribe();
    this.listeners.push({ channels: new Set(channels), listener });
    return this.listeners.length;
  }

  emitMessage(channel: string, message: string): void {
    for (const entry of this.listeners) {
      if (entry.channels.has(channel)) {
        entry.listener(message, channel);
      }
    }
  }

  triggerClose(error: Error): void {
    this.connected = false;
    const handler = this.onclose;
    if (handler) {
      handler.call(this as unknown as RedisClient, error);
    }
  }

  get listenerCount(): number {
    return this.listeners.length;
  }
}

describe("redis-pubsub helpers", () => {
  test("publishConfigEpoch publishes canonical numeric and bigint epochs to <prefix>:config:invalidate", async () => {
    const sent: { command: string; args: readonly unknown[] }[] = [];
    const client: RedisCommandSender = {
      async send(command, args) {
        sent.push({ command, args: [...args] });
        return 1;
      },
    };

    expect(configInvalidateChannel("stg")).toBe("stg:config:invalidate");
    await publishConfigEpoch(client, "stg", 42);
    await publishConfigEpoch(client, "prod", 9007199254740993n);

    expect(sent).toEqual([
      { command: "PUBLISH", args: ["stg:config:invalidate", "42"] },
      { command: "PUBLISH", args: ["prod:config:invalidate", "9007199254740993"] },
    ]);
  });

  test("createManagedRedisSubscriber destroys old client on onclose and creates fresh client with zero duplicate callbacks", async () => {
    const clients: FakeSubscriberClient[] = [];
    const received: { channel: string; message: string }[] = [];
    let readyCount = 0;
    const disconnects: (Error | undefined)[] = [];

    const subscriber = createManagedRedisSubscriber({
      createClient: () => {
        const client = new FakeSubscriberClient();
        clients.push(client);
        return client;
      },
      channels: ["stg:config:invalidate", "stg:key:revoked"],
      onMessage(message, channel) {
        received.push({ channel, message });
      },
      onReady() {
        readyCount += 1;
      },
      onDisconnect(error) {
        disconnects.push(error);
      },
    });

    expect(subscriber.isReady()).toBe(false);
    const [first, coalesced] = await Promise.all([
      subscriber.ensureConnected(),
      subscriber.ensureConnected(),
    ]);
    expect(first).toBe(true);
    expect(coalesced).toBe(true);
    expect(subscriber.isReady()).toBe(true);
    expect(clients).toHaveLength(1);
    expect(readyCount).toBe(1);

    clients[0]!.emitMessage("stg:config:invalidate", "1");
    expect(received).toEqual([{ channel: "stg:config:invalidate", message: "1" }]);

    for (let cycle = 0; cycle < 3; cycle++) {
      const previous = clients.at(-1)!;
      const err = new Error(`disconnect-${cycle}`);
      previous.triggerClose(err);

      expect(previous.closeCalls).toBe(1);
      expect(previous.onclose).toBeNull();
      expect(subscriber.isReady()).toBe(false);
      expect(disconnects.at(-1)).toBe(err);

      previous.emitMessage("stg:config:invalidate", `stale-${cycle}`);

      const reconnected = await subscriber.ensureConnected();
      expect(reconnected).toBe(true);
      expect(subscriber.isReady()).toBe(true);
      expect(clients).toHaveLength(cycle + 2);
      const current = clients.at(-1)!;
      expect(current).not.toBe(previous);
      expect(current.listenerCount).toBe(1);

      received.length = 0;
      current.emitMessage("stg:config:invalidate", `epoch-${cycle + 2}`);
      expect(received).toEqual([
        { channel: "stg:config:invalidate", message: `epoch-${cycle + 2}` },
      ]);
    }

    expect(readyCount).toBe(4);
    subscriber.close();
    expect(subscriber.isReady()).toBe(false);
    expect(clients.at(-1)!.closeCalls).toBe(1);
    expect(await subscriber.ensureConnected()).toBe(false);
  });

  test("createManagedRedisSubscriber handles disconnect mid-onReady and connection errors cleanly", async () => {
    const clients: FakeSubscriberClient[] = [];
    let failConnect = true;
    const readyGate = Promise.withResolvers<void>();
    let readyStep = 0;

    const subscriber = createManagedRedisSubscriber({
      createClient: () => {
        const client = new FakeSubscriberClient({
          onConnect: async () => {
            if (failConnect) throw new Error("redis unavailable");
          },
        });
        clients.push(client);
        return client;
      },
      channels: "stg:config:invalidate",
      onMessage: () => undefined,
      async onReady() {
        readyStep += 1;
        if (readyStep === 1) {
          await readyGate.promise;
        }
      },
    });

    expect(await subscriber.ensureConnected()).toBe(false);
    expect(subscriber.isReady()).toBe(false);
    expect(clients).toHaveLength(1);
    expect(clients[0]!.closeCalls).toBe(1);

    failConnect = false;
    const midReadyAttempt = subscriber.ensureConnected();
    while (clients.length < 2 || !clients[1]!.connected) await Bun.sleep(1);
    clients[1]!.triggerClose(new Error("dropped during rehydration"));
    readyGate.resolve();

    expect(await midReadyAttempt).toBe(false);
    expect(subscriber.isReady()).toBe(false);

    expect(await subscriber.ensureConnected()).toBe(true);
    expect(subscriber.isReady()).toBe(true);
    expect(clients).toHaveLength(3);

    subscriber.close();
  });

  test("createManagedRedisSubscriber supports automatic fresh reconnect with reconnectDelayMs and stops after close", async () => {
    const clients: FakeSubscriberClient[] = [];
    const received: string[] = [];

    const subscriber = createManagedRedisSubscriber({
      createClient: () => {
        const client = new FakeSubscriberClient();
        clients.push(client);
        return client;
      },
      channels: ["stg:config:invalidate"],
      onMessage(message) {
        received.push(message);
      },
      reconnectDelayMs: 15,
    });

    try {
      expect(await subscriber.ensureConnected()).toBe(true);
      expect(clients).toHaveLength(1);

      clients[0]!.triggerClose(new Error("socket reset"));
      expect(subscriber.isReady()).toBe(false);

      const deadline = Date.now() + 300;
      while (!subscriber.isReady() && Date.now() < deadline) await Bun.sleep(5);
      expect(subscriber.isReady()).toBe(true);
      expect(clients).toHaveLength(2);
      expect(clients[1]!.listenerCount).toBe(1);

      clients[1]!.emitMessage("stg:config:invalidate", "99");
      expect(received).toEqual(["99"]);
    } finally {
      subscriber.close();
    }

    const countAfterClose = clients.length;
    await Bun.sleep(40);
    expect(clients).toHaveLength(countAfterClose);
  });

  test("createManagedRedisSubscriber validates channels and returns false when unconfigured", async () => {
    expect(() =>
      createManagedRedisSubscriber({
        channels: [],
        onMessage: () => undefined,
      }),
    ).toThrow(RangeError);

    const unconfigured = createManagedRedisSubscriber({
      channels: ["stg:config:invalidate"],
      onMessage: () => undefined,
    });
    expect(await unconfigured.ensureConnected()).toBe(false);
    expect(unconfigured.isReady()).toBe(false);
    unconfigured.close();
  });
});
