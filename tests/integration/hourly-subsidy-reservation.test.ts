import { expect, test } from "bun:test";
import { RedisClient } from "bun";

import { ClusterCoordinator } from "@gateway/runtime";
import { createIntelligentRoutingFixture, waitUntil } from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("subsidy_reservation", true);

test.each([false, true])(
  "an exact subsidy release preserves other requests and the next UTC bucket (shared=%s)",
  async (shared) => {
    const namespace = crypto.randomUUID();
    const cluster = new ClusterCoordinator(shared ? { redisUrl: fx.redisUrl, namespace } : {});
    const peer = shared ? new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace }) : cluster;
    const bucket = Date.UTC(2026, 11, 8, 12, 59, 59, 999);
    const reserveAtoms = 60_000_000_000_000_000_001n;
    const otherAtoms = 39_999_999_999_999_999_999n;
    const cap = reserveAtoms + otherAtoms;
    try {
      await cluster.start();
      if (shared) await peer.start();
      const scope = "test:USD";
      const receipt = await cluster.consumeHourlySubsidyBudget(
        scope,
        reserveAtoms,
        cap,
        bucket,
        crypto.randomUUID(),
      );
      expect(receipt.allowed && receipt.release).toBeFunction();
      expect(
        (await peer.consumeHourlySubsidyBudget(scope, otherAtoms, cap, bucket)).used_atoms,
      ).toBe(cap);
      await Promise.all([receipt.release!(), receipt.release!()]);
      const remainder = await peer.consumeHourlySubsidyBudget(
        scope,
        reserveAtoms + 1n,
        cap,
        bucket,
      );
      expect(remainder).toMatchObject({ allowed: false, used_atoms: otherAtoms });
      const exact = await peer.consumeHourlySubsidyBudget(scope, reserveAtoms, cap, bucket);
      expect(exact).toMatchObject({ allowed: true, used_atoms: cap });
      const next = await peer.consumeHourlySubsidyBudget(scope, cap, cap, bucket + 1);
      expect(next).toMatchObject({ allowed: true, used_atoms: cap });
      await receipt.release!();
      const stillFull = await peer.consumeHourlySubsidyBudget(scope, 1n, cap, bucket + 1);
      expect(stillFull).toMatchObject({ allowed: false, used_atoms: cap });
    } finally {
      await cluster.close();
      if (shared) await peer.close();
    }
  },
);

test("symptom: a Redis disconnect loses the refund of an unsent fallback", async () => {
  const namespace = crypto.randomUUID();
  const cluster = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace });
  const admin = new RedisClient(fx.redisUrl);
  const dayStart = Date.UTC(2026, 11, 8);
  try {
    await cluster.start();
    expect(cluster.isRedisConnected()).toBe(true);
    const receipt = await cluster.consumeHourlySubsidyBudget(
      "model:USD",
      10n,
      10n,
      dayStart,
      crypto.randomUUID(),
    );
    expect(receipt.allowed && receipt.release).toBeFunction();
    expect(
      Number(await admin.send("CLIENT", ["KILL", "TYPE", "normal", "SKIPME", "YES"])),
    ).toBeGreaterThanOrEqual(1);
    await waitUntil(() => !cluster.isRedisConnected());
    await receipt.release!();
    await waitUntil(() => cluster.isRedisConnected());
    const next = await cluster.consumeHourlySubsidyBudget("model:USD", 10n, 10n, dayStart);
    expect(next).toMatchObject({ allowed: true, used_atoms: 10n });
  } finally {
    admin.close();
    await cluster.close();
  }
});
