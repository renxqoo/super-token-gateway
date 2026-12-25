import type { QuotaGuard } from "@gateway/billing";
import { RedisClient } from "bun";

export type ConsoleRedisClient = Pick<
  RedisClient,
  "connected" | "connect" | "close" | "send" | "onclose"
>;

export type ConsoleRedis = {
  send(cmd: string, args: readonly (string | number)[]): Promise<unknown>;
  close(): Promise<void>;
};

export type ConsoleRedisOptions = {
  readonly connectionTimeoutMs?: number | undefined;
  readonly maxRetries?: number | undefined;
  readonly createClient?: (() => ConsoleRedisClient) | undefined;
};

function teardownRedisClient(target: ConsoleRedisClient): void {
  target.onclose = null;
  try {
    target.close();
  } catch {
    void 0;
  }
}

export function createConsoleRedis(
  redisUrl: string,
  options: ConsoleRedisOptions = {},
): ConsoleRedis {
  const connectionTimeoutMs = options.connectionTimeoutMs ?? 2000;
  const maxRetries = options.maxRetries ?? 2;

  let client: ConsoleRedisClient | null = null;
  let connecting: Promise<ConsoleRedisClient> | null = null;
  let closed = false;

  const dropClient = (target: ConsoleRedisClient | null): void => {
    if (!target) return;
    if (client === target) {
      client = null;
    }
    teardownRedisClient(target);
  };

  const buildClient = (): ConsoleRedisClient => {
    if (options.createClient) {
      return options.createClient();
    }
    return new RedisClient(redisUrl, {
      connectionTimeout: connectionTimeoutMs,
      enableOfflineQueue: false,
      autoReconnect: true,
      maxRetries,
    });
  };

  const ensureClient = async (): Promise<ConsoleRedisClient> => {
    if (closed) {
      throw new Error("Console Redis client is closed");
    }
    if (client && client.connected) {
      return client;
    }
    if (connecting) {
      return connecting;
    }
    const target = client ?? buildClient();
    client = target;
    target.onclose = () => {
      if (client === target) {
        client = null;
      }
      teardownRedisClient(target);
    };
    const pending = target
      .connect()
      .then(() => {
        if (closed) {
          dropClient(target);
          throw new Error("Console Redis client is closed");
        }
        return target;
      })
      .catch((error: unknown) => {
        dropClient(target);
        throw error;
      })
      .finally(() => {
        if (connecting === pending) {
          connecting = null;
        }
      });
    connecting = pending;
    return pending;
  };

  return {
    async send(cmd, args) {
      const active = await ensureClient();
      try {
        return (await active.send(cmd, args)) as unknown;
      } catch (error) {
        if (!active.connected) {
          dropClient(active);
        }
        throw error;
      }
    },
    async close() {
      closed = true;
      connecting = null;
      const current = client;
      client = null;
      if (current) {
        teardownRedisClient(current);
      }
    },
  };
}

export type GatewayInvalidator = {
  bumpConfigEpoch(): Promise<number>;
  revokeApiKeyHashes(hashes: readonly string[]): Promise<number>;
  clearApiKeyTombstones(hashes: readonly string[]): Promise<number>;
  close(): Promise<void>;
};

export function createGatewayInvalidator(options: {
  readonly quotaGuard: QuotaGuard;
  readonly redis?: ConsoleRedis | null | undefined;
  readonly redisUrl?: string | undefined;
  readonly redisKeyPrefix: string;
}): GatewayInvalidator {
  const { quotaGuard, redisKeyPrefix } = options;
  const ownsRedis = options.redis === undefined && Boolean(options.redisUrl);
  const redis: ConsoleRedis | null =
    options.redis !== undefined
      ? options.redis
      : options.redisUrl
        ? createConsoleRedis(options.redisUrl)
        : null;
  let closed = false;

  async function publishMessage(channel: string, payload: string): Promise<void> {
    if (!redis || closed) return;
    try {
      await redis.send("PUBLISH", [channel, payload]);
    } catch {
      return;
    }
  }

  async function bumpConfigEpoch(): Promise<number> {
    const epoch = await quotaGuard.publishConfigEpoch();
    const payload = String(epoch);
    await Promise.all([
      publishMessage(`${redisKeyPrefix}:config:invalidate`, payload),
      publishMessage(`${redisKeyPrefix}:config:epoch`, payload),
    ]);
    return epoch;
  }

  return {
    bumpConfigEpoch,
    async revokeApiKeyHashes(hashes) {
      const unique = [...new Set(hashes.filter((hash) => hash.length > 0))];
      if (unique.length > 0) {
        await Promise.all(unique.map((hash) => quotaGuard.revokeKeyTombstone(hash)));
      }
      return bumpConfigEpoch();
    },
    async clearApiKeyTombstones(hashes) {
      const unique = [...new Set(hashes.filter((hash) => hash.length > 0))];
      if (unique.length > 0) {
        await Promise.all(unique.map((hash) => quotaGuard.clearKeyTombstone(hash)));
      }
      return bumpConfigEpoch();
    },
    async close() {
      closed = true;
      if (ownsRedis && redis) {
        await redis.close();
      }
    },
  };
}
