import { RedisClient } from "bun";
import { pruneBoundedMap } from "./escrow-lease-ops.ts";

const FALLBACK_COOLDOWN_MS = 250;
const MAX_WARMTH_ENTRIES = 10_000;
const MAX_FALLBACK_COOLDOWNS = 10_000;
const MAX_REVOKED_HASHES = 50_000;
const MAX_VERIFIED_KEYS = 100_000;
const MAX_ORG_INV_GEN_ENTRIES = 10_000;

type WarmthCounter = { bucketId: number; curCount: number; prevCount: number };

export type EscrowPubSubCallbacks = {
  readonly onInvalidateAll: (releaseIdleNow: boolean) => void;
  readonly onKeyRevokedLeases: (keyHash: string) => void;
  readonly onOrgInvalidateLeases: (orgId: string) => void;
  readonly onBumpGlobalGen: () => void;
};

export type EscrowPubSubOptions = {
  readonly prefix: string;
  readonly redisUrl: string | null;
  readonly duplicateSubClient?: (() => Promise<RedisClient>) | undefined;
  readonly warmupCount: number;
  readonly connectionTimeoutMs: number;
  readonly isClosed: () => boolean;
  readonly callbacks: EscrowPubSubCallbacks;
};

export type EscrowPubSubState = {
  readonly revokedHashes: ReadonlyMap<string, number>;
  readonly verifiedKeyHashes: ReadonlySet<string>;
  isWarm(orgId: string, nowMs: number): boolean;
  recordCompleted(orgId: string, count: number, nowMs?: number): void;
  getFallbackCooldown(leaseKey: string): number | undefined;
  deleteFallbackCooldown(leaseKey: string): void;
  setFallbackCooldown(leaseKey: string, nowMs: number): void;
  clearOrgCooldowns(orgId: string): void;
  getKeyRevocationGen(): number;
  isKeyRevoked(keyHash: string): boolean;
  hasVerifiedKey(keyHash: string): boolean;
  rememberVerifiedKey(keyHash: string, startRevGen?: number): void;
  getOrgInvalidationGen(orgId: string): number;
  getLastConfigEpoch(): number;
  noteConfigEpoch(ep: number): void;
  isSubReady(): boolean;
  ensureSubReady(): Promise<boolean>;
  onKeyRevoked(keyHash: string): void;
  onKeyUnrevoked(keyHash: string): void;
  onOrgInvalidate(orgId: string): void;
  onConfigInvalidate(epoch?: number): void;
  close(): void;
};

export function createEscrowPubSub(opts: EscrowPubSubOptions): EscrowPubSubState {
  const revokedCh = `${opts.prefix}:key:revoked`;
  const unrevokedCh = `${opts.prefix}:key:unrevoked`;
  const cfgInvCh = `${opts.prefix}:config:invalidate`;
  const orgInvCh = `${opts.prefix}:org:invalidate`;

  const warmth = new Map<string, WarmthCounter>();
  const fallbackCooldowns = new Map<string, number>();
  const revokedHashes = new Map<string, number>();
  const keyRevocationGenByHash = new Map<string, number>();
  const verifiedKeyHashes = new Set<string>();
  const orgInvalidationGen = new Map<string, number>();

  let keyRevocationGen = 0;
  let lastConfigEpoch = 0;
  let closing = false;
  let subClient: RedisClient | null = null;
  let subConnectP: Promise<boolean> | null = null;
  let subReady = opts.redisUrl === null && !opts.duplicateSubClient;

  const discardSubClient = (client: RedisClient | null): void => {
    if (!client) return;
    client.onclose = null;
    if (subClient === client) subClient = null;
    try {
      client.close();
    } catch {}
  };

  const isWarm = (orgId: string, nowMs: number): boolean => {
    const c = warmth.get(orgId);
    if (!c) return false;
    const b = Math.floor(nowMs / 1000);
    if (c.bucketId === b) return c.curCount + c.prevCount >= opts.warmupCount;
    return c.bucketId === b - 1 && c.curCount >= opts.warmupCount;
  };

  const recordCompleted = (orgId: string, count: number, nowMs = Date.now()): void => {
    if (count <= 0) return;
    const b = Math.floor(nowMs / 1000);
    const c = warmth.get(orgId);
    if (!c) {
      pruneBoundedMap(warmth, MAX_WARMTH_ENTRIES, (v) => v.bucketId < b - 1);
      warmth.set(orgId, { bucketId: b, curCount: count, prevCount: 0 });
      return;
    }
    if (c.bucketId === b) c.curCount += count;
    else if (c.bucketId === b - 1) {
      c.prevCount = c.curCount;
      c.curCount = count;
      c.bucketId = b;
    } else {
      c.prevCount = 0;
      c.curCount = count;
      c.bucketId = b;
    }
  };

  const setFallbackCooldown = (leaseKey: string, nowMs: number): void => {
    if (fallbackCooldowns.has(leaseKey)) fallbackCooldowns.delete(leaseKey);
    else pruneBoundedMap(fallbackCooldowns, MAX_FALLBACK_COOLDOWNS, (exp) => exp <= nowMs);
    fallbackCooldowns.set(leaseKey, nowMs + FALLBACK_COOLDOWN_MS);
  };

  const clearOrgCooldowns = (orgId: string): void => {
    for (const key of fallbackCooldowns.keys()) {
      if (key.startsWith(`${orgId}\0`)) fallbackCooldowns.delete(key);
    }
  };

  const rememberVerifiedKey = (keyHash: string, startRevGen?: number): void => {
    if (!keyHash || !subReady) return;
    if (revokedHashes.has(keyHash)) return;
    if (startRevGen !== undefined && keyRevocationGen !== startRevGen) return;
    const keyGen = keyRevocationGenByHash.get(keyHash);
    if (keyGen !== undefined && (startRevGen === undefined || keyGen > startRevGen)) return;
    if (verifiedKeyHashes.size >= MAX_VERIFIED_KEYS) verifiedKeyHashes.clear();
    verifiedKeyHashes.add(keyHash);
  };

  const onKeyRevoked = (keyHash: string): void => {
    if (!keyHash) return;
    keyRevocationGen += 1;
    if (!revokedHashes.has(keyHash) && revokedHashes.size >= MAX_REVOKED_HASHES) {
      revokedHashes.clear();
      keyRevocationGenByHash.clear();
      verifiedKeyHashes.clear();
      opts.callbacks.onInvalidateAll(true);
    }
    if (!keyRevocationGenByHash.has(keyHash) && keyRevocationGenByHash.size >= MAX_REVOKED_HASHES) {
      for (const k of keyRevocationGenByHash.keys()) {
        if (!revokedHashes.has(k)) keyRevocationGenByHash.delete(k);
        if (keyRevocationGenByHash.size < MAX_REVOKED_HASHES) break;
      }
      if (keyRevocationGenByHash.size >= MAX_REVOKED_HASHES) {
        keyRevocationGenByHash.clear();
        verifiedKeyHashes.clear();
      }
    }
    revokedHashes.set(keyHash, keyRevocationGen);
    keyRevocationGenByHash.set(keyHash, keyRevocationGen);
    verifiedKeyHashes.delete(keyHash);
    opts.callbacks.onKeyRevokedLeases(keyHash);
  };

  const onKeyUnrevoked = (keyHash: string): void => {
    if (keyHash) revokedHashes.delete(keyHash);
  };

  const onOrgInvalidate = (orgId: string): void => {
    if (!orgId) return;
    if (!orgInvalidationGen.has(orgId) && orgInvalidationGen.size >= MAX_ORG_INV_GEN_ENTRIES) {
      opts.callbacks.onBumpGlobalGen();
      orgInvalidationGen.clear();
    }
    orgInvalidationGen.set(orgId, (orgInvalidationGen.get(orgId) ?? 0) + 1);
    clearOrgCooldowns(orgId);
    opts.callbacks.onOrgInvalidateLeases(orgId);
  };

  const onConfigInvalidate = (epoch?: number): void => {
    if (epoch !== undefined && epoch > lastConfigEpoch) lastConfigEpoch = epoch;
    opts.callbacks.onInvalidateAll(true);
  };

  const onPubSubMessage = (message: string, channel: string): void => {
    if (channel === revokedCh) onKeyRevoked(message);
    else if (channel === unrevokedCh) onKeyUnrevoked(message);
    else if (channel === orgInvCh) onOrgInvalidate(message);
    else if (channel === cfgInvCh) {
      const parsed = Number(message);
      onConfigInvalidate(Number.isFinite(parsed) && parsed > 0 ? parsed : undefined);
    }
  };

  const ensureSubReady = async (): Promise<boolean> => {
    if (closing || opts.isClosed()) return false;
    if (subReady) return true;
    if (!opts.redisUrl && !opts.duplicateSubClient) return true;
    if (subConnectP) return subConnectP;
    subConnectP = (async () => {
      let client: RedisClient | null = null;
      try {
        if (subClient) discardSubClient(subClient);
        client = opts.redisUrl
          ? new RedisClient(opts.redisUrl, {
              connectionTimeout: opts.connectionTimeoutMs,
              autoReconnect: false,
            })
          : await opts.duplicateSubClient!();
        const activeClient = client;
        activeClient.onclose = () => {
          discardSubClient(activeClient);
          subReady = false;
          verifiedKeyHashes.clear();
          opts.callbacks.onInvalidateAll(false);
        };
        subClient = activeClient;
        if (!activeClient.connected) await activeClient.connect();
        await activeClient.subscribe([revokedCh, unrevokedCh, cfgInvCh, orgInvCh], onPubSubMessage);
        if (subClient === activeClient && !closing && !opts.isClosed()) {
          subReady = true;
          return true;
        }
        discardSubClient(activeClient);
        return false;
      } catch {
        subReady = false;
        discardSubClient(client ?? subClient);
        return false;
      } finally {
        subConnectP = null;
      }
    })();
    return subConnectP;
  };

  return {
    revokedHashes,
    verifiedKeyHashes,
    isWarm,
    recordCompleted,
    getFallbackCooldown: (leaseKey) => fallbackCooldowns.get(leaseKey),
    deleteFallbackCooldown: (leaseKey) => {
      fallbackCooldowns.delete(leaseKey);
    },
    setFallbackCooldown,
    clearOrgCooldowns,
    getKeyRevocationGen: () => keyRevocationGen,
    isKeyRevoked: (keyHash) => revokedHashes.has(keyHash),
    hasVerifiedKey: (keyHash) => verifiedKeyHashes.has(keyHash),
    rememberVerifiedKey,
    getOrgInvalidationGen: (orgId) => orgInvalidationGen.get(orgId) ?? 0,
    getLastConfigEpoch: () => lastConfigEpoch,
    noteConfigEpoch: (ep) => {
      if (ep > lastConfigEpoch) lastConfigEpoch = ep;
    },
    isSubReady: () => subReady,
    ensureSubReady,
    onKeyRevoked,
    onKeyUnrevoked,
    onOrgInvalidate,
    onConfigInvalidate,
    close() {
      closing = true;
      subReady = false;
      discardSubClient(subClient);
    },
  };
}
