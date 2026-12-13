import { RedisClient } from "bun";
import { expect, test } from "bun:test";
import { ClusterCoordinator, SmartRouter, type SupplierFundingEvent } from "@gateway/runtime";
import { createIntelligentRoutingFixture, waitUntil } from "./intelligent-routing-fixture.ts";

const fx = createIntelligentRoutingFixture("health_replay", true);

test.each(["reset", "probe"] as const)(
  "symptom: a peer misses a %s clearance while disconnected",
  async (clearance) => {
    const namespace = crypto.randomUUID();
    const publisher = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace });
    const source = new SmartRouter({
      failureThreshold: 1,
      baseOpenMs: 30_000,
      onStateChange: (event) => publisher.publishCircuitEvent(event),
    });
    const router = new SmartRouter();
    const peer = new ClusterCoordinator({
      redisUrl: fx.redisUrl,
      namespace,
      onCircuitEvent: (event) => router.applyRemoteEvent(event),
      onActiveHealthReplay: (events) => router.applyActiveAnomalySnapshot(events),
    });
    const observer = new RedisClient(fx.redisUrl);
    const ready = Promise.withResolvers<void>();
    try {
      await publisher.start();
      await peer.start();
      source.recordCooldown("ch", "quota_quarantine", 30_000);
      if (clearance === "reset") source.recordFailure("ch", "retryable");
      await waitUntil(async () => !router.peekAvailable("ch"));
      await peer.close();
      const topic = namespace + ":circuit";
      await observer.subscribe(topic, (message) => {
        const event = JSON.parse(message);
        if (["manual_reset", "execution_probe_recovered"].includes(event.track)) ready.resolve();
      });
      if (clearance === "reset") source.resetChannel("ch");
      else source.markProbeRecovered("ch");
      await Promise.race([
        ready.promise,
        Bun.sleep(2000).then(() => {
          throw new Error("Clearance was not published");
        }),
      ]);
      expect(router.peekAvailable("ch")).toBe(false);
      await peer.start();
      expect(router.peekAvailable("ch")).toBe(true);
    } finally {
      observer.close();
      await Promise.all([peer.close(), publisher.close()]);
    }
  },
);

test.each(["manual_reset", "execution_probe_recovered"] as const)(
  "symptom: a delayed %s leaves the older long cooldown attached to a newer short one",
  async (track) => {
    const topicNamespace = crypto.randomUUID();
    const publisher = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace: topicNamespace });
    const live = new SmartRouter();
    const cold = new SmartRouter();
    const livePeer = new ClusterCoordinator({
      redisUrl: fx.redisUrl,
      namespace: topicNamespace,
      onCircuitEvent: (event) => live.applyRemoteEvent(event),
    });
    const coldPeer = new ClusterCoordinator({
      redisUrl: fx.redisUrl,
      namespace: topicNamespace,
      onActiveHealthReplay: (events) => cold.applyActiveAnomalySnapshot(events),
    });
    const redis = new RedisClient(fx.redisUrl);
    const done = Promise.withResolvers<void>();
    const issuedAt = Date.now() - 100;
    const cooldownTrack = "quota_quarantine";
    const record = (time: number, duration: number) =>
      publisher.publishCircuitEvent({
        channel_id: "ch",
        state: "HALF_OPEN",
        circuit_id: null,
        track: cooldownTrack,
        issued_at_ms: time,
        open_duration_ms: 0,
        cooldown_duration_ms: duration,
      });
    try {
      await publisher.start();
      await livePeer.start();
      await redis.subscribe(topicNamespace + ":circuit", (message) => {
        if (JSON.parse(message).track === track) done.resolve();
      });
      record(issuedAt, 300_000);
      record(issuedAt + 20, 30_000);
      await waitUntil(() => (live.snapshotChannelById("ch")?.cooldown_remaining_ms ?? 0) > 250_000);
      publisher.publishCircuitEvent({
        channel_id: "ch",
        state: "CLOSED",
        circuit_id: null,
        track,
        issued_at_ms: issuedAt + 10,
        open_duration_ms: 0,
        cooldown_duration_ms: 0,
      });
      await done.promise;
      await coldPeer.start();
      await waitUntil(() => (live.snapshotChannelById("ch")?.cooldown_remaining_ms ?? 0) < 35_000);
      for (const router of [live, cold]) {
        const state = router.snapshotChannelById("ch");
        expect(state?.cooldown_reason).toBe(cooldownTrack);
        expect(state?.cooldown_remaining_ms).toBeGreaterThan(20_000);
        expect(state?.cooldown_remaining_ms).toBeLessThanOrEqual(30_000);
      }
    } finally {
      redis.close();
      await Promise.all([coldPeer.close(), livePeer.close(), publisher.close()]);
    }
  },
);

test("symptom: reopening and closing a newer circuit hides the older closure from a reconnecting peer", async () => {
  const namespace = crypto.randomUUID();
  const publisher = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace });
  const router = new SmartRouter();
  const peer = new ClusterCoordinator({
    redisUrl: fx.redisUrl,
    namespace,
    onCircuitEvent: (event) => router.applyRemoteEvent(event),
    onActiveHealthReplay: (events) => router.applyActiveAnomalySnapshot(events),
  });
  const observer = new RedisClient(fx.redisUrl);
  const paused = Promise.withResolvers<void>();
  const now = Date.now() - 100;
  const report = (state: "OPEN" | "CLOSED", id: string, offset: number) =>
    publisher.publishCircuitEvent({
      channel_id: "ch",
      circuit_id: id,
      state,
      track: "circuit",
      issued_at_ms: now + offset,
      open_duration_ms: state === "OPEN" ? 30_000 : 0,
      cooldown_duration_ms: 0,
    });
  try {
    await publisher.start();
    await peer.start();
    report("OPEN", "original", 1);
    await waitUntil(() => !router.peekAvailable("ch"));
    await peer.close();
    await observer.subscribe(namespace + ":circuit", (message) => {
      const event = JSON.parse(message);
      if (event.circuit_id === "successor" && event.state === "CLOSED") paused.resolve();
    });
    report("CLOSED", "original", 2);
    report("OPEN", "successor", 3);
    report("CLOSED", "successor", 4);
    await paused.promise;
    await peer.start();
    expect(router.snapshotChannelById("ch")?.state).toBe("CLOSED");
    expect(router.peekAvailable("ch")).toBe(true);
  } finally {
    observer.close();
    await Promise.all([peer.close(), publisher.close()]);
  }
});

test.each(["recharge-first", "denial-first"] as const)(
  "scoped funding replay honors the committed revision and exact atom threshold (%s)",
  async (order) => {
    const namespace = crypto.randomUUID();
    const publisher = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace });
    const barrier = Promise.withResolvers<void>();
    const live = new ClusterCoordinator({
      redisUrl: fx.redisUrl,
      namespace,
      onCircuitEvent: (event) => {
        if (event.channel_id === "after-delayed-denial") barrier.resolve();
      },
    });
    const cold = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace });
    const reconnecting = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace });
    const observing = new RedisClient(fx.redisUrl);
    const broadcasting = new RedisClient(fx.redisUrl);
    const topic = namespace + ":circuit";
    const received: SupplierFundingEvent[] = [];
    const mark = (
      kind: "denied" | "recharged",
      currency: string,
      revision: string,
      account_id = "shared",
    ) => {
      const scope = { kind, account_id, currency, revision } as const;
      publisher.supplierFunding.record(
        kind === "recharged"
          ? { ...scope, kind }
          : {
              ...scope,
              kind,
              channel_id: "origin",
              rejected_atoms: "9007199254740993",
              expires_at_epoch_ms: Date.now() + 30_000,
            },
      );
    };
    const older = "9007199254740992";
    const current = "9007199254740993";
    const equalAmount = 9007199254740993n;
    try {
      await Promise.all([publisher.start(), live.start(), reconnecting.start()]);
      await observing.subscribe(topic, (text) => {
        const event = JSON.parse(text).supplier_funding as SupplierFundingEvent | undefined;
        if (event) received.push(event);
      });
      mark("denied", "USD", older);
      mark("denied", "EUR", older, "another");
      publisher.supplierFunding.record({
        kind: "denied",
        account_id: "shared",
        currency: "EUR",
        revision: older,
        channel_id: "stale",
        rejected_atoms: "1",
        expires_at_epoch_ms: Date.now() + 3600_000,
      });
      await waitUntil(
        () => reconnecting.supplierFunding.hint("shared", "EUR", 1n)?.revision === older,
      );
      await reconnecting.close();
      if (order === "denial-first") {
        mark("denied", "EUR", current);
        mark("recharged", "EUR", current);
      } else {
        mark("recharged", "EUR", current);
        mark("denied", "EUR", current);
      }

      mark("recharged", "USD", older);
      await waitUntil(() =>
        received.some((event) => event.kind === "recharged" && event.currency === "USD"),
      );
      await broadcasting.publish(
        topic,
        JSON.stringify({
          funding_node_id: "delayed-source",
          supplier_funding: {
            kind: "denied",
            account_id: "shared",
            currency: "EUR",
            revision: older,
            channel_id: "old",
            rejected_atoms: "1",
            expires_at_epoch_ms: Date.now() + 3600_000,
          },
        }),
      );

      await broadcasting.publish(
        topic,
        JSON.stringify({
          funding_node_id: "delayed-source",
          supplier_funding: {
            kind: "denied",
            account_id: "shared",
            currency: "GBP",
            revision: current,
            channel_id: "invalid",
            rejected_atoms: "not an atom amount",
            expires_at_epoch_ms: Date.now() + 60_000,
          },
        }),
      );
      await broadcasting.publish(
        topic,
        JSON.stringify({
          node_id: "delayed-source",
          channel_id: "after-delayed-denial",
          circuit_id: null,
          state: "CLOSED",
          issued_at_ms: Date.now(),
          open_duration_ms: 0,
          cooldown_duration_ms: 0,
        }),
      );
      await barrier.promise;
      expect(live.supplierFunding.hint("shared", "GBP", equalAmount)).toBeUndefined();
      expect(live.supplierFunding.hint("shared", "EUR", equalAmount)?.revision).toBe(current);
      expect(reconnecting.supplierFunding.hint("shared", "EUR", 1n)?.revision).toBe(older);
      await Promise.all([cold.start(), reconnecting.start()]);
      for (const node of [live, cold, reconnecting]) {
        const { supplierFunding: funding } = node;
        expect(funding.hint("shared", "EUR", equalAmount - 1n)?.revision).toBeUndefined();
        expect(funding.hint("shared", "EUR", equalAmount)?.revision).toBe(current);
        expect(funding.hint("shared", "USD", equalAmount)?.revision).toBe(older);
        expect(funding.hint("another", "EUR", equalAmount)?.revision).toBe(older);
        expect(
          funding
            .activeForAccount("shared")
            .map(({ currency, minimum_atoms }) => [currency, minimum_atoms])
            .sort(),
        ).toEqual([
          ["EUR", equalAmount.toString()],
          ["USD", equalAmount.toString()],
        ]);
      }
    } finally {
      observing.close();
      broadcasting.close();
      await Promise.all([publisher.close(), live.close(), cold.close(), reconnecting.close()]);
    }
  },
);

test("scope replay keeps a cheaper short denial separate from an expensive long denial", async () => {
  const namespace = crypto.randomUUID();
  const source = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace });
  const peer = new ClusterCoordinator({ redisUrl: fx.redisUrl, namespace });
  const observer = new RedisClient(fx.redisUrl);
  const seen = Promise.withResolvers<void>();
  const now = Date.now();
  const account = "shared";
  const currency = "EUR";
  try {
    await source.start();
    await observer.subscribe(namespace + ":circuit", (text) => {
      if (JSON.parse(text).supplier_funding?.rejected_atoms === "10") seen.resolve();
    });
    for (const [atoms, expires] of [
      ["100", now + 30_000],
      ["10", now + 10_000],
    ] as const) {
      source.supplierFunding.record({
        kind: "denied",
        account_id: account,
        currency,
        revision: "1",
        channel_id: "channel",
        rejected_atoms: atoms,
        expires_at_epoch_ms: expires,
      });
    }
    await seen.promise;
    await peer.start();
    for (const { supplierFunding } of [source, peer]) {
      expect(supplierFunding.hint(account, currency, 10n, now)?.revision).toBe("1");
      expect(supplierFunding.hint(account, currency, 10n, now + 11_000)?.revision).toBeUndefined();
      expect(supplierFunding.hint(account, currency, 100n, now + 11_000)?.revision).toBe("1");
    }
  } finally {
    observer.close();
    await Promise.all([source.close(), peer.close()]);
  }
});
