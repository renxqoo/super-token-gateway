import type { SessionAudience } from "@gateway/db";
import { sha256 } from "@gateway/runtime";
import { createConsoleRedis, type ConsoleRedis } from "./redis.ts";

export type AuthRateLimitDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: "ip_rate_limit" | "account_lockout";
      readonly retryAfterSec: number;
    };

export type AuthRateLimiterOptions = {
  readonly redis?: ConsoleRedis | null | undefined;
  readonly redisUrl?: string | undefined;
  readonly redisKeyPrefix?: string | undefined;
  readonly ipMaxAttempts?: number | undefined;
  readonly ipWindowSec?: number | undefined;
  readonly maxConsecutiveFailures?: number | undefined;
  readonly lockoutWindowSec?: number | undefined;
  readonly emailMaxConsecutiveFailures?: number | undefined;
  readonly emailLockoutWindowSec?: number | undefined;
  readonly now?: (() => number) | undefined;
};

export type AuthRateLimiterInput = {
  readonly scope: SessionAudience;
  readonly ip: string;
  readonly email: string;
};

export type IpRateLimitInput = {
  readonly scope: SessionAudience;
  readonly ip: string;
  readonly bucket?: string | undefined;
  readonly maxAttempts?: number | undefined;
  readonly windowSec?: number | undefined;
};

export type AuthRateLimiter = {
  checkAndConsumeAttempt(input: AuthRateLimiterInput): Promise<AuthRateLimitDecision>;
  checkAndConsumeIpAttempt(input: IpRateLimitInput): Promise<AuthRateLimitDecision>;
  recordFailure(input: AuthRateLimiterInput): Promise<{
    readonly locked: boolean;
    readonly failures: number;
    readonly retryAfterSec: number;
  }>;
  recordSuccess(input: AuthRateLimiterInput): Promise<void>;
  close(): Promise<void>;
};

const MAX_MEMORY_RATE_LIMIT_KEYS = 10_000;

const CHECK_AND_CONSUME_LUA =
  "local function ck(k,m,w) if k=='' or m<=0 then return nil end if tonumber(redis.call('GET',k) or '0')>=m then local t=redis.call('TTL',k); if t<0 then redis.call('EXPIRE',k,w); t=w end return t end return nil end " +
  "local t1=ck(KEYS[1],tonumber(ARGV[1]),tonumber(ARGV[2])); if t1 then return {1,t1} end " +
  "local t2=ck(KEYS[3],tonumber(ARGV[5]),tonumber(ARGV[6])); if t2 then return {1,t2} end " +
  "local c=redis.call('INCR',KEYS[2]); local w=tonumber(ARGV[4]); local t=redis.call('TTL',KEYS[2]); " +
  "if c==1 or t<0 then redis.call('EXPIRE',KEYS[2],w); t=w end " +
  "if c>tonumber(ARGV[3]) then return {2,t} end return {0,0}";

const CHECK_IP_BUCKET_LUA =
  "local function bp(k,m,w) local c=redis.call('INCR',k); local t=redis.call('TTL',k); if c==1 or t<0 then redis.call('EXPIRE',k,w); t=w end if c>m then return t end return nil end " +
  "local t1=bp(KEYS[1],tonumber(ARGV[1]),tonumber(ARGV[2])); if t1 then return {2,t1} end " +
  "if KEYS[2]~='' then local t2=bp(KEYS[2],tonumber(ARGV[3]),tonumber(ARGV[4])); if t2 then return {2,t2} end end return {0,0}";

const RECORD_FAILURE_LUA =
  "local function inc(k,m,w) local c=redis.call('INCR',k); local t=redis.call('TTL',k); if c==1 or c==m or t<0 then redis.call('EXPIRE',k,w); t=w end return c,t end " +
  "local pc,pt=inc(KEYS[1],tonumber(ARGV[1]),tonumber(ARGV[2])); local el,et=0,0; local em,ew=tonumber(ARGV[3]),tonumber(ARGV[4]); " +
  "if KEYS[2]~='' and em>0 then local ec; ec,et=inc(KEYS[2],em,ew); if ec>=em then el=1 end end " +
  "local lk=(pc>=tonumber(ARGV[1]) or el==1) and 1 or 0; local r=(el==1 and et>pt) and et or pt; return {lk,pc,r}";

type WindowEntry = { count: number; expiresAtMs: number };

const ceilSec = (ms: number) => Math.max(1, Math.ceil(ms / 1000));
const posInt = (val: number | undefined, fallback: number) =>
  Math.max(1, Math.trunc(val ?? fallback));

function pruneWindowMap(map: Map<string, WindowEntry>, nowMs: number): void {
  for (const [key, entry] of map) {
    if (entry.expiresAtMs <= nowMs) map.delete(key);
  }
  while (map.size >= MAX_MEMORY_RATE_LIMIT_KEYS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function bumpMemoryEntry(
  map: Map<string, WindowEntry>,
  key: string,
  windowSec: number,
  nowMs: number,
  resetAtCount?: number,
): WindowEntry {
  const existing = map.get(key);
  if (!existing || existing.expiresAtMs <= nowMs) {
    pruneWindowMap(map, nowMs);
    const created: WindowEntry = { count: 1, expiresAtMs: nowMs + windowSec * 1000 };
    map.set(key, created);
    return created;
  }
  existing.count += 1;
  if (resetAtCount !== undefined && existing.count === resetAtCount) {
    existing.expiresAtMs = nowMs + windowSec * 1000;
  }
  return existing;
}

function consumeMemoryCounter(
  map: Map<string, WindowEntry>,
  key: string,
  maxAttempts: number,
  windowSec: number,
  nowMs: number,
): AuthRateLimitDecision {
  const entry = bumpMemoryEntry(map, key, windowSec, nowMs);
  return entry.count > maxAttempts
    ? { allowed: false, reason: "ip_rate_limit", retryAfterSec: ceilSec(entry.expiresAtMs - nowMs) }
    : { allowed: true };
}

function checkMemoryLockout(
  map: Map<string, WindowEntry>,
  key: string,
  threshold: number,
  nowMs: number,
): AuthRateLimitDecision | null {
  const entry = map.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= nowMs) {
    map.delete(key);
    return null;
  }
  return entry.count >= threshold
    ? {
        allowed: false,
        reason: "account_lockout",
        retryAfterSec: ceilSec(entry.expiresAtMs - nowMs),
      }
    : null;
}

export function createAuthRateLimiter(options: AuthRateLimiterOptions = {}): AuthRateLimiter {
  const ownsRedis = options.redis === undefined && Boolean(options.redisUrl);
  const redis: ConsoleRedis | null =
    options.redis !== undefined
      ? options.redis
      : options.redisUrl
        ? createConsoleRedis(options.redisUrl)
        : null;
  const prefix = options.redisKeyPrefix ?? "stg";
  const ipMaxAttempts = posInt(options.ipMaxAttempts, 60);
  const ipWindowSec = posInt(options.ipWindowSec, 900);
  const maxFails = posInt(options.maxConsecutiveFailures, 5);
  const lockWinSec = posInt(options.lockoutWindowSec, 900);
  const emailMaxFails = posInt(options.emailMaxConsecutiveFailures, Math.max(20, maxFails * 4));
  const emailLockSec = posInt(options.emailLockoutWindowSec, lockWinSec);
  const clock = options.now ?? (() => Date.now());

  const ipMap = new Map<string, WindowEntry>();
  const failMap = new Map<string, WindowEntry>();
  const emailFailMap = new Map<string, WindowEntry>();
  let closed = false;

  const tryRedisEval = async (
    args: readonly (string | number)[],
  ): Promise<readonly unknown[] | null> => {
    if (!redis || closed) return null;
    try {
      return (await redis.send("EVAL", args)) as readonly unknown[];
    } catch {
      return null;
    }
  };

  const authKeys = (input: AuthRateLimiterInput) => {
    const ip = input.ip.trim() || "unknown";
    const email = input.email.trim().toLowerCase();
    return {
      ipKey: `${prefix}:auth_rl:ip:${input.scope}:${sha256(ip)}`,
      failKey: `${prefix}:auth_rl:fail:${input.scope}:${sha256(`${ip}\0${email}`)}`,
      emailFailKey: email ? `${prefix}:auth_rl:email_fail:${input.scope}:${sha256(email)}` : "",
    };
  };

  const ipKeys = (input: IpRateLimitInput) => {
    const ip = input.ip.trim() || "unknown";
    const bucket = input.bucket?.trim();
    return {
      ipKey: `${prefix}:auth_rl:ip:${input.scope}:${sha256(ip)}`,
      bucketKey: bucket
        ? `${prefix}:auth_rl:bucket:${input.scope}:${sha256(`${bucket}\0${ip}`)}`
        : "",
      bucketMax: posInt(input.maxAttempts, ipMaxAttempts),
      bucketWin: posInt(input.windowSec, ipWindowSec),
    };
  };

  return {
    async checkAndConsumeAttempt(input) {
      const { ipKey, failKey, emailFailKey } = authKeys(input);
      const reply = await tryRedisEval([
        CHECK_AND_CONSUME_LUA,
        3,
        failKey,
        ipKey,
        emailFailKey,
        maxFails,
        lockWinSec,
        ipMaxAttempts,
        ipWindowSec,
        emailMaxFails,
        emailLockSec,
      ]);
      if (reply) {
        const status = Number(reply[0] ?? 0);
        const ttl = Math.max(1, Number(reply[1] ?? lockWinSec));
        if (status === 1) return { allowed: false, reason: "account_lockout", retryAfterSec: ttl };
        if (status === 2) return { allowed: false, reason: "ip_rate_limit", retryAfterSec: ttl };
        return { allowed: true };
      }
      const nowMs = clock();
      const pairLock = checkMemoryLockout(failMap, failKey, maxFails, nowMs);
      if (pairLock) return pairLock;
      if (emailFailKey) {
        const emailLock = checkMemoryLockout(emailFailMap, emailFailKey, emailMaxFails, nowMs);
        if (emailLock) return emailLock;
      }
      return consumeMemoryCounter(ipMap, ipKey, ipMaxAttempts, ipWindowSec, nowMs);
    },

    async checkAndConsumeIpAttempt(input) {
      const { ipKey, bucketKey, bucketMax, bucketWin } = ipKeys(input);
      const reply = await tryRedisEval([
        CHECK_IP_BUCKET_LUA,
        2,
        ipKey,
        bucketKey,
        ipMaxAttempts,
        ipWindowSec,
        bucketMax,
        bucketWin,
      ]);
      if (reply) {
        return Number(reply[0] ?? 0) === 2
          ? {
              allowed: false,
              reason: "ip_rate_limit",
              retryAfterSec: Math.max(1, Number(reply[1] ?? ipWindowSec)),
            }
          : { allowed: true };
      }
      const nowMs = clock();
      const ipRes = consumeMemoryCounter(ipMap, ipKey, ipMaxAttempts, ipWindowSec, nowMs);
      if (!ipRes.allowed || !bucketKey) return ipRes;
      return consumeMemoryCounter(ipMap, bucketKey, bucketMax, bucketWin, nowMs);
    },

    async recordFailure(input) {
      const { failKey, emailFailKey } = authKeys(input);
      const reply = await tryRedisEval([
        RECORD_FAILURE_LUA,
        2,
        failKey,
        emailFailKey,
        maxFails,
        lockWinSec,
        emailMaxFails,
        emailLockSec,
      ]);
      if (reply) {
        return {
          locked: Number(reply[0] ?? 0) === 1,
          failures: Number(reply[1] ?? 1),
          retryAfterSec: Math.max(1, Number(reply[2] ?? lockWinSec)),
        };
      }
      const nowMs = clock();
      const pair = bumpMemoryEntry(failMap, failKey, lockWinSec, nowMs, maxFails);
      let locked = pair.count >= maxFails;
      let retryAfterSec = ceilSec(pair.expiresAtMs - nowMs);
      if (emailFailKey) {
        const emailEntry = bumpMemoryEntry(
          emailFailMap,
          emailFailKey,
          emailLockSec,
          nowMs,
          emailMaxFails,
        );
        if (emailEntry.count >= emailMaxFails) {
          locked = true;
          retryAfterSec = Math.max(retryAfterSec, ceilSec(emailEntry.expiresAtMs - nowMs));
        }
      }
      return { locked, failures: pair.count, retryAfterSec };
    },

    async recordSuccess(input) {
      const { failKey, emailFailKey } = authKeys(input);
      failMap.delete(failKey);
      if (emailFailKey) emailFailMap.delete(emailFailKey);
      if (redis && !closed) {
        await redis
          .send("DEL", emailFailKey ? [failKey, emailFailKey] : [failKey])
          .catch(() => undefined);
      }
    },

    async close() {
      closed = true;
      ipMap.clear();
      failMap.clear();
      emailFailMap.clear();
      if (ownsRedis && redis) await redis.close();
    },
  };
}
