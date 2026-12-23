import { RedisClient } from "bun";
import { LUA_RL_HELPERS, RL_WINDOW_MS, evaluateSlidingWindow } from "./rate-limit-math.ts";
import { DEFAULT_KEY_PREFIX, assertNoPipe } from "./types.ts";

export type EdgeIpCheckResult =
  | {
      readonly allowed: true;
      readonly limit?: number | undefined;
      readonly remaining?: number | undefined;
      readonly resetMs?: number | undefined;
    }
  | {
      readonly allowed: false;
      readonly reason: "ip_auth_blocked" | "ip_rate_limit_exceeded";
      readonly retryAfterMs: number;
      readonly limit?: number | undefined;
      readonly remaining?: 0 | undefined;
      readonly resetMs?: number | undefined;
    };

export type EdgeIpAuthFailureResult = {
  readonly blocked: boolean;
  readonly count: number;
  readonly retryAfterMs: number;
};

export type EdgeIpGuard = {
  checkBeforeAuth(
    ip: string,
    opts: { readonly ipRpmLimit: number; readonly nowMs?: number | undefined },
  ): Promise<EdgeIpCheckResult>;
  recordAuthFailure(
    ip: string,
    opts: {
      readonly failLimit: number;
      readonly blockSec: number;
      readonly nowMs?: number | undefined;
    },
  ): Promise<EdgeIpAuthFailureResult>;
  close(): Promise<void>;
};

const MAX_MEMORY_ENTRIES = 50_000;

const EDGE_CHECK_SCRIPT = `local function fmt(n) return n == 0 and '0' or string.format('%.0f', n) end
local function now_ms() local t = redis.call('TIME'); return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000) end
${LUA_RL_HELPERS}
local bk = KEYS[1]
local p, ip, lim = ARGV[1], ARGV[2], tonumber(ARGV[3] or '0')
local pttl = redis.call('PTTL', bk)
if pttl > 0 then return {'BLOCK', 'ip_auth_blocked', fmt(pttl), '0', '0', '0'} end
if lim <= 0 then return {'OK', '', '0', '0', '0', '0'} end
local now = now_ms()
local b, elapsed = math.floor(now / 60000), now % 60000
local ck = p .. ':edge:iprpm:' .. ip .. ':' .. fmt(b)
local pk = p .. ':edge:iprpm:' .. ip .. ':' .. fmt(b - 1)
local prev = tonumber(redis.call('GET', pk) or '0')
local cur = tonumber(redis.call('GET', ck) or '0')
local ok, rem, rst = rl_eval(prev, cur, 1, lim, elapsed)
if not ok then return {'BLOCK', 'ip_rate_limit_exceeded', fmt(rst), fmt(lim), '0', fmt(rst)} end
redis.call('INCR', ck)
redis.call('EXPIRE', ck, 125)
return {'OK', '', '0', fmt(lim), fmt(rem), fmt(rst)}`;

const EDGE_AUTH_FAIL_SCRIPT = `local function fmt(n) return n == 0 and '0' or string.format('%.0f', n) end
local function now_ms() local t = redis.call('TIME'); return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000) end
local bk = KEYS[1]
local p, ip, lim, bsec = ARGV[1], ARGV[2], tonumber(ARGV[3] or '0'), tonumber(ARGV[4] or '300')
if lim <= 0 then return {0, 0, 0} end
local now = now_ms()
local b, elapsed = math.floor(now / 60000), now % 60000
local ck = p .. ':edge:authfail:' .. ip .. ':' .. fmt(b)
local pk = p .. ':edge:authfail:' .. ip .. ':' .. fmt(b - 1)
local cur = redis.call('INCR', ck)
redis.call('EXPIRE', ck, 125)
local prev = tonumber(redis.call('GET', pk) or '0')
local eff_num = prev * (60000 - elapsed) + cur * 60000
local count = math.floor(eff_num / 60000)
if eff_num >= lim * 60000 then
  redis.call('SET', bk, '1', 'EX', bsec)
  redis.call('PUBLISH', p .. ':edge:blocked', ip .. '|' .. fmt(bsec * 1000))
  return {1, count, bsec * 1000}
end
return {0, count, 0}`;

const EDGE_CHECK_SHA = new Bun.CryptoHasher("sha1").update(EDGE_CHECK_SCRIPT).digest("hex");
const EDGE_FAIL_SHA = new Bun.CryptoHasher("sha1").update(EDGE_AUTH_FAIL_SCRIPT).digest("hex");

export function createMemoryEdgeIpGuard(options?: {
  readonly now?: (() => number) | undefined;
}): EdgeIpGuard {
  const clock = options?.now ?? (() => Date.now());
  const blockedUntil = new Map<string, number>();
  const authFails = new Map<string, number>();
  const ipRpm = new Map<string, number>();
  let ops = 0;

  const prune = (nowMs: number) => {
    const minB = Math.floor(nowMs / RL_WINDOW_MS) - 1;
    for (const [k, exp] of blockedUntil) {
      if (exp <= nowMs) blockedUntil.delete(k);
    }
    for (const k of authFails.keys()) {
      if (Number(k.slice(k.lastIndexOf(":") + 1)) < minB) authFails.delete(k);
    }
    for (const k of ipRpm.keys()) {
      if (Number(k.slice(k.lastIndexOf(":") + 1)) < minB) ipRpm.delete(k);
    }
    if (blockedUntil.size > MAX_MEMORY_ENTRIES) blockedUntil.clear();
    if (authFails.size > MAX_MEMORY_ENTRIES) authFails.clear();
    if (ipRpm.size > MAX_MEMORY_ENTRIES) ipRpm.clear();
  };

  return {
    async checkBeforeAuth(ip, opts) {
      const nowMs = Math.trunc(opts.nowMs ?? clock());
      if ((++ops & 255) === 0) prune(nowMs);
      const exp = blockedUntil.get(ip);
      if (exp !== undefined) {
        if (exp > nowMs) {
          return {
            allowed: false,
            reason: "ip_auth_blocked",
            retryAfterMs: exp - nowMs,
          };
        }
        blockedUntil.delete(ip);
      }
      const lim = Math.trunc(opts.ipRpmLimit);
      if (lim <= 0) return { allowed: true };
      const b = Math.floor(nowMs / RL_WINDOW_MS);
      const ck = `${ip}:${b}`;
      const pk = `${ip}:${b - 1}`;
      const ev = evaluateSlidingWindow(
        BigInt(ipRpm.get(pk) ?? 0),
        BigInt(ipRpm.get(ck) ?? 0),
        1n,
        BigInt(lim),
        nowMs,
      );
      if (!ev.allowed) {
        return {
          allowed: false,
          reason: "ip_rate_limit_exceeded",
          retryAfterMs: ev.retryAfterMs,
          limit: ev.limit,
          remaining: 0,
          resetMs: ev.resetMs,
        };
      }
      ipRpm.set(ck, (ipRpm.get(ck) ?? 0) + 1);
      return { allowed: true, limit: ev.limit, remaining: ev.remaining, resetMs: ev.resetMs };
    },

    async recordAuthFailure(ip, opts) {
      const failLimit = Math.trunc(opts.failLimit);
      const blockSec = Math.max(10, Math.trunc(opts.blockSec));
      if (failLimit <= 0) return { blocked: false, count: 0, retryAfterMs: 0 };
      const nowMs = Math.trunc(opts.nowMs ?? clock());
      if ((++ops & 255) === 0) prune(nowMs);
      const b = Math.floor(nowMs / RL_WINDOW_MS);
      const elapsed = ((nowMs % RL_WINDOW_MS) + RL_WINDOW_MS) % RL_WINDOW_MS;
      const ck = `${ip}:${b}`;
      const pk = `${ip}:${b - 1}`;
      const cur = (authFails.get(ck) ?? 0) + 1;
      authFails.set(ck, cur);
      const prev = authFails.get(pk) ?? 0;
      const effNum = prev * (RL_WINDOW_MS - elapsed) + cur * RL_WINDOW_MS;
      const count = Math.floor(effNum / RL_WINDOW_MS);
      if (effNum >= failLimit * RL_WINDOW_MS) {
        const ms = blockSec * 1_000;
        blockedUntil.set(ip, nowMs + ms);
        return { blocked: true, count, retryAfterMs: ms };
      }
      return { blocked: false, count, retryAfterMs: 0 };
    },

    async close() {
      blockedUntil.clear();
      authFails.clear();
      ipRpm.clear();
    },
  };
}

export function createRedisEdgeIpGuard(
  redisUrlOrClient: string | RedisClient,
  options?: {
    readonly keyPrefix?: string | undefined;
    readonly connectionTimeoutMs?: number | undefined;
  },
): EdgeIpGuard {
  const prefix = options?.keyPrefix ?? DEFAULT_KEY_PREFIX;
  assertNoPipe(prefix, "keyPrefix");
  const owns = typeof redisUrlOrClient === "string";
  const redisUrl = typeof redisUrlOrClient === "string" ? redisUrlOrClient : null;
  const blockedCh = `${prefix}:edge:blocked`;
  const blockKeyPrefix = `${prefix}:edge:authblock:`;
  const client =
    redisUrl !== null
      ? new RedisClient(redisUrl, {
          connectionTimeout: options?.connectionTimeoutMs ?? 2000,
          enableOfflineQueue: false,
          enableAutoPipelining: true,
          autoReconnect: true,
          maxRetries: 2,
        })
      : (redisUrlOrClient as RedisClient);
  const blockedUntil = new Map<string, number>();
  let closed = false;
  let connP: Promise<void> | null = null;
  let subClient: RedisClient | null = null;
  let subConnectP: Promise<boolean> | null = null;
  let subReady = false;
  let ops = 0;

  const rememberBlock = (ip: string, ttlMs: number) => {
    if (!ip || ttlMs <= 0) return;
    const nowMs = Date.now();
    if (blockedUntil.size >= MAX_MEMORY_ENTRIES) {
      for (const [k, exp] of blockedUntil) {
        if (exp <= nowMs) blockedUntil.delete(k);
      }
      if (blockedUntil.size >= MAX_MEMORY_ENTRIES) blockedUntil.clear();
    }
    const nextExp = nowMs + ttlMs;
    const prev = blockedUntil.get(ip) ?? 0;
    if (nextExp > prev) blockedUntil.set(ip, nextExp);
  };

  const ensureConnected = async (): Promise<void> => {
    if (closed) return;
    if (!client.connected) {
      if (!connP) {
        connP = client.connect().finally(() => {
          connP = null;
        });
      }
      await connP;
    }
  };

  const hydrateActiveBlocks = async (): Promise<void> => {
    await ensureConnected();
    if (closed) return;
    let cursor = "0";
    for (let page = 0; page < 50 && !closed; page++) {
      const reply = (await client.send("SCAN", [
        cursor,
        "MATCH",
        `${blockKeyPrefix}*`,
        "COUNT",
        "200",
      ])) as [string, string[]] | null;
      if (!Array.isArray(reply) || reply.length < 2) break;
      cursor = String(reply[0] ?? "0");
      const keys = Array.isArray(reply[1]) ? reply[1] : [];
      for (const key of keys) {
        if (!key.startsWith(blockKeyPrefix)) continue;
        const ip = key.slice(blockKeyPrefix.length);
        const pttl = Number((await client.send("PTTL", [key])) ?? 0);
        if (pttl > 0) rememberBlock(ip, pttl);
      }
      if (cursor === "0") break;
    }
  };

  const ensureSubReady = (): Promise<boolean> => {
    if (closed || redisUrl === null) return Promise.resolve(false);
    if (subReady) return Promise.resolve(true);
    if (subConnectP) return subConnectP;
    subConnectP = (async () => {
      try {
        let sub = subClient;
        if (!sub) {
          sub = new RedisClient(redisUrl, {
            connectionTimeout: options?.connectionTimeoutMs ?? 2000,
            autoReconnect: true,
            maxRetries: 5,
          });
          sub.onclose = () => {
            subReady = false;
            blockedUntil.clear();
          };
          subClient = sub;
        }
        if (!sub.connected) await sub.connect();
        await sub.subscribe(blockedCh, (message) => {
          const sep = message.lastIndexOf("|");
          if (sep <= 0) return;
          const ip = message.slice(0, sep);
          const ttlMs = Number(message.slice(sep + 1));
          if (Number.isFinite(ttlMs) && ttlMs > 0) rememberBlock(ip, ttlMs);
        });
        await hydrateActiveBlocks();
        if (closed) {
          sub.close();
          return false;
        }
        subReady = true;
        return true;
      } catch {
        subReady = false;
        if (subClient && !subClient.connected) {
          const dead = subClient;
          subClient = null;
          dead.close();
        }
        return false;
      } finally {
        subConnectP = null;
      }
    })();
    return subConnectP;
  };

  const evalLua = async (
    sha: string,
    src: string,
    keys: readonly string[],
    args: readonly string[],
  ): Promise<unknown> => {
    if (closed) return null;
    await ensureConnected();
    if (closed) return null;
    try {
      return (await client.send("EVALSHA", [sha, keys.length, ...keys, ...args])) as unknown;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      if (!msg.includes("NOSCRIPT")) throw e;
      return (await client.send("EVAL", [src, keys.length, ...keys, ...args])) as unknown;
    }
  };

  return {
    async checkBeforeAuth(ip, opts) {
      const lim = Math.max(0, Math.trunc(opts.ipRpmLimit));
      const nowMs = Date.now();
      if ((++ops & 255) === 0 && blockedUntil.size > 0) {
        for (const [k, exp] of blockedUntil) {
          if (exp <= nowMs) blockedUntil.delete(k);
        }
      }
      const localExp = blockedUntil.get(ip);
      if (localExp !== undefined) {
        if (localExp > nowMs) {
          return {
            allowed: false,
            reason: "ip_auth_blocked",
            retryAfterMs: localExp - nowMs,
          };
        }
        blockedUntil.delete(ip);
      }
      if (lim === 0) {
        if (subReady) return { allowed: true };
        void ensureSubReady();
        const bk = `${blockKeyPrefix}${ip}`;
        try {
          await ensureConnected();
          if (closed) return { allowed: true };
          const pttl = Number((await client.send("PTTL", [bk])) ?? 0);
          if (pttl > 0) {
            rememberBlock(ip, pttl);
            return { allowed: false, reason: "ip_auth_blocked", retryAfterMs: pttl };
          }
          return { allowed: true };
        } catch {
          return { allowed: true };
        }
      }
      const bk = `${blockKeyPrefix}${ip}`;
      try {
        const raw = await evalLua(EDGE_CHECK_SHA, EDGE_CHECK_SCRIPT, [bk], [prefix, ip, `${lim}`]);
        if (!Array.isArray(raw) || raw.length < 6) return { allowed: true };
        const st = String(raw[0]);
        if (st === "OK") {
          const rLim = Number(raw[3]);
          return rLim > 0
            ? { allowed: true, limit: rLim, remaining: Number(raw[4]), resetMs: Number(raw[5]) }
            : { allowed: true };
        }
        const reason =
          String(raw[1]) === "ip_rate_limit_exceeded"
            ? ("ip_rate_limit_exceeded" as const)
            : ("ip_auth_blocked" as const);
        const retryAfterMs = Math.max(1, Number(raw[2]));
        if (reason === "ip_auth_blocked") rememberBlock(ip, retryAfterMs);
        const rLim = Number(raw[3]);
        return {
          allowed: false,
          reason,
          retryAfterMs,
          ...(rLim > 0 ? { limit: rLim, remaining: 0 as const, resetMs: Number(raw[5]) } : {}),
        };
      } catch {
        return { allowed: true };
      }
    },

    async recordAuthFailure(ip, opts) {
      const failLimit = Math.trunc(opts.failLimit);
      const blockSec = Math.max(10, Math.trunc(opts.blockSec));
      if (failLimit <= 0) return { blocked: false, count: 0, retryAfterMs: 0 };
      const bk = `${blockKeyPrefix}${ip}`;
      try {
        const raw = await evalLua(
          EDGE_FAIL_SHA,
          EDGE_AUTH_FAIL_SCRIPT,
          [bk],
          [prefix, ip, `${failLimit}`, `${blockSec}`],
        );
        if (!Array.isArray(raw) || raw.length < 3) {
          return { blocked: false, count: 0, retryAfterMs: 0 };
        }
        const blocked = Number(raw[0]) === 1;
        const retryAfterMs = Number(raw[2]);
        if (blocked && retryAfterMs > 0) rememberBlock(ip, retryAfterMs);
        return {
          blocked,
          count: Number(raw[1]),
          retryAfterMs,
        };
      } catch {
        return { blocked: false, count: 0, retryAfterMs: 0 };
      }
    },

    async close() {
      closed = true;
      subReady = false;
      blockedUntil.clear();
      if (subClient) {
        const sub = subClient;
        subClient = null;
        sub.close();
      }
      if (owns) client.close();
    },
  };
}
