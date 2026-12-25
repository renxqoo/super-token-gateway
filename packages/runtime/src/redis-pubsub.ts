import { RedisClient } from "bun";

export type RedisCommandSender = Pick<RedisClient, "send">;

export type RedisPubSubListener = (message: string, channel: string) => void;

export type RedisSubscriberClient = Pick<
  RedisClient,
  "connected" | "connect" | "close" | "onclose"
> & {
  subscribe(channels: string[], listener: RedisPubSubListener): Promise<number>;
};

export type ManagedRedisSubscriberOptions = {
  readonly redisUrl?: string | undefined;
  readonly createClient?:
    (() => RedisSubscriberClient | Promise<RedisSubscriberClient>) | undefined;
  readonly channels: string | readonly string[];
  readonly onMessage: RedisPubSubListener;
  readonly onReady?: (() => void | Promise<void>) | undefined;
  readonly onDisconnect?: ((error?: Error) => void) | undefined;
  readonly connectionTimeoutMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly reconnectDelayMs?: number | undefined;
};

export type ManagedRedisSubscriber = {
  ensureConnected(): Promise<boolean>;
  isReady(): boolean;
  close(): void;
};

export function configInvalidateChannel(prefix: string): string {
  return `${prefix}:config:invalidate`;
}

export async function publishConfigEpoch(
  client: RedisCommandSender,
  prefix: string,
  epoch: number | bigint,
): Promise<void> {
  await client.send("PUBLISH", [configInvalidateChannel(prefix), `${epoch}`]);
}

function teardownClient(client: RedisSubscriberClient): void {
  client.onclose = null;
  try {
    client.close();
  } catch {
    void 0;
  }
}

export function createManagedRedisSubscriber(
  options: ManagedRedisSubscriberOptions,
): ManagedRedisSubscriber {
  const channels = (
    typeof options.channels === "string" ? [options.channels] : [...options.channels]
  ).filter((channel) => channel.length > 0);
  if (channels.length === 0) {
    throw new RangeError("Managed Redis subscriber requires at least one channel");
  }

  let currentClient: RedisSubscriberClient | null = null;
  let connectPromise: Promise<boolean> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let ready = false;
  let closed = false;

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const scheduleReconnect = () => {
    if (closed || reconnectTimer !== null) return;
    const delayMs = options.reconnectDelayMs;
    if (delayMs === undefined || delayMs <= 0) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!closed) void ensureConnected();
    }, delayMs);
    reconnectTimer.unref();
  };

  const handleClientClose = (target: RedisSubscriberClient, error?: Error) => {
    if (currentClient !== target) {
      teardownClient(target);
      return;
    }
    currentClient = null;
    ready = false;
    teardownClient(target);
    try {
      options.onDisconnect?.(error);
    } catch {
      void 0;
    }
    scheduleReconnect();
  };

  const buildFreshClient = async (): Promise<RedisSubscriberClient> => {
    if (options.createClient) {
      return await options.createClient();
    }
    return new RedisClient(options.redisUrl!, {
      connectionTimeout: options.connectionTimeoutMs ?? 2000,
      autoReconnect: false,
      maxRetries: options.maxRetries ?? 0,
    });
  };

  const ensureConnected = (): Promise<boolean> => {
    if (closed) return Promise.resolve(false);
    if (ready && currentClient !== null && currentClient.connected) {
      return Promise.resolve(true);
    }
    if (!options.createClient && !options.redisUrl) {
      return Promise.resolve(false);
    }
    if (connectPromise) return connectPromise;

    clearReconnectTimer();

    connectPromise = (async () => {
      let fresh: RedisSubscriberClient | null = null;
      try {
        if (currentClient !== null) {
          const stale = currentClient;
          currentClient = null;
          ready = false;
          teardownClient(stale);
        }

        fresh = await buildFreshClient();
        if (closed) {
          teardownClient(fresh);
          return false;
        }

        const bound = fresh;
        currentClient = bound;
        bound.onclose = (error) => {
          handleClientClose(bound, error);
        };

        if (!bound.connected) {
          await bound.connect();
        }
        if (closed || currentClient !== bound) {
          teardownClient(bound);
          return false;
        }

        await bound.subscribe([...channels], (message, channel) => {
          if (closed || currentClient !== bound) return;
          options.onMessage(message, channel);
        });
        if (closed || currentClient !== bound) {
          teardownClient(bound);
          return false;
        }

        if (options.onReady) {
          await options.onReady();
        }
        if (closed || currentClient !== bound || !bound.connected) {
          if (currentClient === bound) currentClient = null;
          teardownClient(bound);
          return false;
        }

        ready = true;
        return true;
      } catch {
        ready = false;
        if (fresh !== null) {
          if (currentClient === fresh) currentClient = null;
          teardownClient(fresh);
        }
        scheduleReconnect();
        return false;
      } finally {
        connectPromise = null;
      }
    })();

    return connectPromise;
  };

  return {
    ensureConnected,
    isReady() {
      return !closed && ready && currentClient !== null && currentClient.connected;
    },
    close() {
      if (closed) return;
      closed = true;
      ready = false;
      clearReconnectTimer();
      if (currentClient !== null) {
        const active = currentClient;
        currentClient = null;
        teardownClient(active);
      }
    },
  };
}
