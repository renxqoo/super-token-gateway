import { createHash, randomBytes } from "node:crypto";
import { GatewayError } from "@gateway/contracts";
import type { OAuthProvider } from "@gateway/db";
import { createConsoleRedis, type ConsoleRedis } from "./redis.ts";

const MAX_MEMORY_OAUTH_STATES = 10_000;

export type StoredOAuthState = {
  readonly provider: OAuthProvider;
  readonly codeVerifier: string;
  readonly cookieNonceHash: string;
  readonly googleNonce: string;
  readonly returnTo: string;
  readonly referralCode: string | null;
  readonly redirectUri: string;
};

export type OAuthStateStore = {
  set(state: string, payload: StoredOAuthState, ttlSec: number): Promise<void>;
  consume(state: string): Promise<StoredOAuthState | null>;
  close(): Promise<void>;
};

export type CreateOAuthStateStoreOptions = {
  readonly redis?: ConsoleRedis | null | undefined;
  readonly redisUrl?: string | undefined;
  readonly redisKeyPrefix: string;
};

export function createOAuthStateStore(options: CreateOAuthStateStoreOptions): OAuthStateStore {
  const ownsRedis = options.redis === undefined && Boolean(options.redisUrl);
  const redis: ConsoleRedis | null =
    options.redis !== undefined
      ? options.redis
      : options.redisUrl
        ? createConsoleRedis(options.redisUrl)
        : null;

  if (!redis) {
    const entries = new Map<string, { payload: StoredOAuthState; expiresAtMs: number }>();
    return {
      async set(state, payload, ttlSec) {
        const now = Date.now();
        for (const [k, v] of entries) {
          if (v.expiresAtMs <= now) entries.delete(k);
        }
        while (entries.size >= MAX_MEMORY_OAUTH_STATES) {
          const oldest = entries.keys().next().value;
          if (oldest === undefined) break;
          entries.delete(oldest);
        }
        entries.set(state, { payload, expiresAtMs: now + ttlSec * 1000 });
      },
      async consume(state) {
        const hit = entries.get(state);
        if (!hit) return null;
        entries.delete(state);
        if (hit.expiresAtMs <= Date.now()) return null;
        return hit.payload;
      },
      async close() {
        entries.clear();
      },
    };
  }

  let closed = false;
  const keyFor = (state: string) => `${options.redisKeyPrefix}:oauth_state:${state}`;

  return {
    async set(state, payload, ttlSec) {
      if (closed) {
        throw new GatewayError(503, "oauth_state_unavailable", "OAuth state store closed");
      }
      await redis.send("SET", [
        keyFor(state),
        JSON.stringify(payload),
        "EX",
        Math.max(1, Math.trunc(ttlSec)),
      ]);
    },
    async consume(state) {
      if (closed) {
        throw new GatewayError(503, "oauth_state_unavailable", "OAuth state store closed");
      }
      const raw = await redis.send("GETDEL", [keyFor(state)]);
      if (typeof raw !== "string" || raw.length === 0) return null;
      try {
        return JSON.parse(raw) as StoredOAuthState;
      } catch {
        return null;
      }
    },
    async close() {
      closed = true;
      if (ownsRedis) {
        await redis.close();
      }
    },
  };
}

export function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}
