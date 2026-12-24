import { describe, expect, test } from "bun:test";
import {
  createMemoryEdgeIpGuard,
  createMemoryQuotaGuard,
  evaluateSlidingWindow,
  formatRateLimitResetDuration,
  type HydratedOrgBalance,
} from "../index.ts";

const ORG_A = "00000000-0000-7000-8000-000000001001";
const KEY_1 = "00000000-0000-7000-8000-000000002001";
const KEY_2 = "00000000-0000-7000-8000-000000002002";
const MODEL_PRO = "00000000-0000-7000-8000-000000003001";

function snap(ver: bigint, avail = 1_000_000_000n): HydratedOrgBalance {
  return {
    organizationId: ORG_A,
    currency: "USD",
    cashAtoms: avail,
    grantAtoms: 0n,
    subscriptionAtoms: 0n,
    exactAvailAtoms: avail,
    balanceVersion: ver,
    hydratedAsOfMs: 60_000,
    frozenDebt: false,
    nextExpiryMs: 0,
  };
}

describe("V13-7, V13-8, V13-9 multi-dimensional sliding-window rate limits & TPM calibration", () => {
  test("V13-8a & V13-8b: exact integer sliding-window retry_after_ms and boundary pass at +0ms vs reject at -1ms", async () => {
    let now = 60_000;
    const qg = createMemoryQuotaGuard({ now: () => now, defaultGwId: "gw-1" });
    await qg.hydrateOrg(snap(1n));

    for (let i = 0; i < 10; i++) {
      const r = await qg.reserve({
        organizationId: ORG_A,
        requestId: `prev-${i}`,
        apiKeyId: KEY_1,
        maxEstAtoms: 10n,
        rpmLimit: 10,
      });
      expect(r.status).toBe("OK");
      await qg.releaseHold(ORG_A, `prev-${i}`);
    }

    const evA = evaluateSlidingWindow(10n, 4n, 1n, 10n, 120_000 + 20_000);
    expect(evA).toEqual({
      allowed: false,
      limit: 10,
      remaining: 0,
      retryAfterMs: 10_000,
      resetMs: 10_000,
      singleExceeds: false,
    });
    const evAMinus1 = evaluateSlidingWindow(10n, 4n, 1n, 10n, 120_000 + 29_999);
    expect(evAMinus1.allowed).toBe(false);
    if (!evAMinus1.allowed) expect(evAMinus1.retryAfterMs).toBe(1);
    const evAExact = evaluateSlidingWindow(10n, 4n, 1n, 10n, 120_000 + 30_000);
    expect(evAExact).toEqual({ allowed: true, limit: 10, remaining: 0, resetMs: 6_000 });

    now = 120_000 + 20_000;
    for (let i = 0; i < 3; i++) {
      const r = await qg.reserve({
        organizationId: ORG_A,
        requestId: `cur-${i}`,
        apiKeyId: KEY_1,
        maxEstAtoms: 10n,
        rpmLimit: 10,
      });
      expect(r.status).toBe("OK");
      await qg.releaseHold(ORG_A, `cur-${i}`);
    }

    const rej4 = await qg.reserve({
      organizationId: ORG_A,
      requestId: "cur-rej-4",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      rpmLimit: 10,
    });
    expect(rej4.status).toBe("REJECT");
    if (rej4.status === "REJECT") {
      expect(rej4.reason).toBe("RATE_LIMIT_RPM");
      expect(rej4.rateLimit?.retryAfterMs).toBe(4_000);
      expect(rej4.rateLimit?.requests).toEqual({ limit: 10, remaining: 0, resetMs: 4_000 });
    }

    now = 120_000 + 23_999;
    const rej4Edge = await qg.reserve({
      organizationId: ORG_A,
      requestId: "cur-rej-4-edge",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      rpmLimit: 10,
    });
    expect(rej4Edge.status).toBe("REJECT");
    if (rej4Edge.status === "REJECT") expect(rej4Edge.rateLimit?.retryAfterMs).toBe(1);

    now = 120_000 + 24_000;
    const pass4 = await qg.reserve({
      organizationId: ORG_A,
      requestId: "cur-pass-4",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      rpmLimit: 10,
    });
    expect(pass4.status).toBe("OK");
    await qg.releaseHold(ORG_A, "cur-pass-4");

    const rej5 = await qg.reserve({
      organizationId: ORG_A,
      requestId: "cur-rej-5",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      rpmLimit: 10,
    });
    expect(rej5.status).toBe("REJECT");
    if (rej5.status === "REJECT") expect(rej5.rateLimit?.retryAfterMs).toBe(6_000);

    now = 120_000 + 29_999;
    const rej5Edge = await qg.reserve({
      organizationId: ORG_A,
      requestId: "cur-rej-5-edge",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      rpmLimit: 10,
    });
    expect(rej5Edge.status).toBe("REJECT");
    if (rej5Edge.status === "REJECT") expect(rej5Edge.rateLimit?.retryAfterMs).toBe(1);

    now = 120_000 + 30_000;
    const pass5 = await qg.reserve({
      organizationId: ORG_A,
      requestId: "cur-pass-5",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      rpmLimit: 10,
    });
    expect(pass5.status).toBe("OK");
    if (pass5.status === "OK") {
      expect(pass5.rateLimit?.requests?.remaining).toBe(0);
    }
    await qg.releaseHold(ORG_A, "cur-pass-5");

    const evB = evaluateSlidingWindow(0n, 10n, 1n, 10n, 45_000);
    expect(evB).toEqual({
      allowed: false,
      limit: 10,
      remaining: 0,
      retryAfterMs: 21_000,
      resetMs: 21_000,
      singleExceeds: false,
    });
    const evBMinus1 = evaluateSlidingWindow(10n, 0n, 1n, 10n, 65_999);
    expect(evBMinus1.allowed).toBe(false);
    if (!evBMinus1.allowed) expect(evBMinus1.retryAfterMs).toBe(1);
    const evBExact = evaluateSlidingWindow(10n, 0n, 1n, 10n, 66_000);
    expect(evBExact.allowed).toBe(true);
    expect(formatRateLimitResetDuration(450)).toBe("450ms");
    expect(formatRateLimitResetDuration(10_000)).toBe("10s");
    expect(formatRateLimitResetDuration(1_500)).toBe("1.5s");
    expect(formatRateLimitResetDuration(54_135)).toBe("54.2s");
    expect(formatRateLimitResetDuration(1_001)).toBe("1.1s");
    expect(formatRateLimitResetDuration(1_901)).toBe("2s");
  });

  test("V13-8c & V13-8d: reports tightest dimension header on OK and 60000ms single-exceeds on TPM", async () => {
    const qg = createMemoryQuotaGuard({ now: () => 180_000, defaultGwId: "gw-1" });
    await qg.hydrateOrg(snap(1n));

    const ok = await qg.reserve({
      organizationId: ORG_A,
      requestId: "tight-1",
      apiKeyId: KEY_1,
      modelId: MODEL_PRO,
      maxEstAtoms: 10n,
      orgRpmLimit: 100,
      rpmLimit: 20,
      orgModelRpmLimit: 5,
    });
    expect(ok.status).toBe("OK");
    if (ok.status === "OK") {
      expect(ok.rateLimit?.requests).toEqual({ limit: 5, remaining: 4, resetMs: 60_000 });
    }
    await qg.releaseHold(ORG_A, "tight-1");

    const singleRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "single-tpm-exceed",
      apiKeyId: KEY_2,
      maxEstAtoms: 10n,
      tpmLimit: 4_000n,
      estTokens: 5_000n,
    });
    expect(singleRej.status).toBe("REJECT");
    if (singleRej.status === "REJECT") {
      expect(singleRej.reason).toBe("RATE_LIMIT_TPM");
      expect(singleRej.rateLimit?.retryAfterMs).toBe(60_000);
      expect(singleRej.rateLimit?.singleRequestExceedsLimit).toBe(true);
    }

    const afterSingle = await qg.reserve({
      organizationId: ORG_A,
      requestId: "single-tpm-clean",
      apiKeyId: KEY_2,
      maxEstAtoms: 10n,
      tpmLimit: 4_000n,
      estTokens: 4_000n,
    });
    expect(afterSingle.status).toBe("OK");
  });

  test("V13-7a, V13-7b, V13-7c: zero dirty counts on TPM/balance/concurrency reject across all dimensions", async () => {
    const qg = createMemoryQuotaGuard({ now: () => 240_000, defaultGwId: "gw-1" });
    await qg.hydrateOrg(snap(1n));

    for (let i = 0; i < 5; i++) {
      const r = await qg.reserve({
        organizationId: ORG_A,
        requestId: `dirty-tpm-${i}`,
        apiKeyId: KEY_1,
        modelId: MODEL_PRO,
        maxEstAtoms: 10n,
        orgRpmLimit: 10,
        rpmLimit: 10,
        orgModelRpmLimit: 10,
        orgModelTpmLimit: 1_000n,
        estTokens: 1_500n,
      });
      expect(r.status).toBe("REJECT");
      if (r.status === "REJECT") {
        expect(r.reason).toBe("RATE_LIMIT_TPM");
        expect(r.rateLimit?.scope).toBe("org_model");
      }
    }

    for (let i = 0; i < 10; i++) {
      const r = await qg.reserve({
        organizationId: ORG_A,
        requestId: `clean-after-tpm-${i}`,
        apiKeyId: KEY_1,
        modelId: MODEL_PRO,
        maxEstAtoms: 10n,
        orgRpmLimit: 10,
        rpmLimit: 10,
        orgModelRpmLimit: 10,
        orgModelTpmLimit: 1_000n,
        estTokens: 50n,
      });
      expect(r.status).toBe("OK");
      await qg.releaseHold(ORG_A, `clean-after-tpm-${i}`);
    }

    await qg.hydrateOrg(snap(2n, 0n));
    for (let i = 0; i < 5; i++) {
      const r = await qg.reserve({
        organizationId: ORG_A,
        requestId: `bal-zero-${i}`,
        apiKeyId: KEY_2,
        maxEstAtoms: 100n,
        rpmLimit: 2,
      });
      expect(r.status).toBe("REJECT");
      if (r.status === "REJECT") expect(r.reason).toBe("INSUFFICIENT_BALANCE");
    }
    await qg.hydrateOrg(snap(3n, 1_000_000n));
    for (let i = 0; i < 2; i++) {
      const r = await qg.reserve({
        organizationId: ORG_A,
        requestId: `bal-restored-${i}`,
        apiKeyId: KEY_2,
        maxEstAtoms: 100n,
        rpmLimit: 2,
      });
      expect(r.status).toBe("OK");
      await qg.releaseHold(ORG_A, `bal-restored-${i}`);
    }

    const rHold = await qg.reserve({
      organizationId: ORG_A,
      requestId: "km-conc-1",
      apiKeyId: KEY_2,
      modelId: MODEL_PRO,
      maxEstAtoms: 10n,
      orgMaxConcurrency: 10,
      keyModelMaxConcurrency: 1,
    });
    expect(rHold.status).toBe("OK");
    const rRej = await qg.reserve({
      organizationId: ORG_A,
      requestId: "km-conc-2",
      apiKeyId: KEY_2,
      modelId: MODEL_PRO,
      maxEstAtoms: 10n,
      orgMaxConcurrency: 10,
      keyModelMaxConcurrency: 1,
    });
    expect(rRej.status).toBe("REJECT");
    if (rRej.status === "REJECT") {
      expect(rRej.reason).toBe("KEY_MODEL_CONCURRENCY_LIMIT");
      expect(rRej.rateLimit?.scope).toBe("key_model");
    }
    await qg.releaseHold(ORG_A, "km-conc-1");
    expect((await qg.inspectOrgState(ORG_A))?.inflight).toBe(0);
  });

  test("V13-9a..d: two-phase TPM refunds unused tokens on short settlement, protects inflight, refunds on release, and adds positive delta", async () => {
    const qg = createMemoryQuotaGuard({ now: () => 300_000, defaultGwId: "gw-1" });
    let ver = 1n;
    await qg.hydrateOrg(snap(ver));

    for (let i = 0; i < 10; i++) {
      const r = await qg.reserve({
        organizationId: ORG_A,
        requestId: `short-${i}`,
        apiKeyId: KEY_1,
        maxEstAtoms: 10n,
        tpmLimit: 10_000n,
        estTokens: 8_100n,
      });
      expect(r.status).toBe("OK");
      ver += 1n;
      await qg.syncSettle({
        organizationId: ORG_A,
        requestId: `short-${i}`,
        orgBalance: snap(ver),
        actualTokens: 150n,
      });
    }

    const inFlight1 = await qg.reserve({
      organizationId: ORG_A,
      requestId: "inflight-1",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      tpmLimit: 10_000n,
      estTokens: 8_100n,
    });
    expect(inFlight1.status).toBe("OK");
    const inFlight2 = await qg.reserve({
      organizationId: ORG_A,
      requestId: "inflight-2",
      apiKeyId: KEY_1,
      maxEstAtoms: 10n,
      tpmLimit: 10_000n,
      estTokens: 8_100n,
    });
    expect(inFlight2.status).toBe("REJECT");
    await qg.releaseHold(ORG_A, "inflight-1");

    const pos = await qg.reserve({
      organizationId: ORG_A,
      requestId: "pos-delta",
      apiKeyId: KEY_2,
      maxEstAtoms: 10n,
      tpmLimit: 2_000n,
      estTokens: 500n,
    });
    expect(pos.status).toBe("OK");
    ver += 1n;
    await qg.syncSettle({
      organizationId: ORG_A,
      requestId: "pos-delta",
      orgBalance: snap(ver),
      actualTokens: 1_200n,
    });
    const checkRemaining = await qg.reserve({
      organizationId: ORG_A,
      requestId: "pos-delta-check",
      apiKeyId: KEY_2,
      maxEstAtoms: 10n,
      tpmLimit: 2_000n,
      estTokens: 800n,
    });
    expect(checkRemaining.status).toBe("OK");
    if (checkRemaining.status === "OK") {
      expect(checkRemaining.rateLimit?.tokens?.remaining).toBe(0);
    }
  });

  test("V13-4 memory L0 EdgeIpGuard blocks on N+1 after auth failures without affecting other IPs", async () => {
    let now = 60_000;
    const guard = createMemoryEdgeIpGuard({ now: () => now });
    for (let i = 0; i < 5; i++) {
      const pre = await guard.checkBeforeAuth("198.51.100.50", { ipRpmLimit: 0, nowMs: now });
      expect(pre.allowed).toBe(true);
      const rec = await guard.recordAuthFailure("198.51.100.50", {
        failLimit: 5,
        blockSec: 60,
        nowMs: now,
      });
      expect(rec.blocked).toBe(i === 4);
    }
    const blocked = await guard.checkBeforeAuth("198.51.100.50", { ipRpmLimit: 0, nowMs: now });
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.reason).toBe("ip_auth_blocked");
      expect(blocked.retryAfterMs).toBe(60_000);
    }
    const other = await guard.checkBeforeAuth("198.51.100.51", { ipRpmLimit: 0, nowMs: now });
    expect(other.allowed).toBe(true);
    now += 60_000;
    const unblocked = await guard.checkBeforeAuth("198.51.100.50", { ipRpmLimit: 0, nowMs: now });
    expect(unblocked.allowed).toBe(true);
  });
});
