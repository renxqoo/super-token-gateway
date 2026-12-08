import { expect, test } from "bun:test";
import type { ChannelHealthEventInput, ChannelHealthStore } from "@gateway/ledger";
import { createChannelHealthCollector } from "../channel-health-collector.ts";

function capturingCollector() {
  const written: ChannelHealthEventInput[] = [];
  const store = {
    async flushMinuteRollups() {},
    async recordEvents(batch: ChannelHealthEventInput[]) {
      written.push(...batch);
    },
  } as unknown as ChannelHealthStore;
  return {
    written,
    collector: createChannelHealthCollector({ store, nodeId: "n1" }),
  };
}

test("symptom: a burst of rate-limit warnings between flushes evicted the earlier CIRCUIT_OPEN event", async () => {
  const { written, collector } = capturingCollector();
  collector.recordEvent({
    channel_id: "a",
    event_type: "CIRCUIT_OPEN",
    severity: "critical",
  });
  collector.recordEvent({
    channel_id: "b",
    event_type: "AUTH_QUARANTINE",
    severity: "critical",
  });
  for (let index = 0; index < 1_500; index++) {
    collector.recordEvent({
      channel_id: "c",
      event_type: "RATE_LIMIT_COOLDOWN",
      severity: "warn",
    });
  }
  await collector.flush();
  expect(written.filter((event) => event.severity === "critical")).toEqual([
    expect.objectContaining({ channel_id: "a", event_type: "CIRCUIT_OPEN" }),
    expect.objectContaining({ channel_id: "b", event_type: "AUTH_QUARANTINE" }),
  ]);
  expect(written).toHaveLength(1_024);
  expect(collector.metrics()).toContain("gateway_channel_health_dropped_events_total 478");
});

test("only critical events past the queue bound evict the oldest critical event", async () => {
  const { written, collector } = capturingCollector();
  for (let index = 0; index < 1_025; index++) {
    collector.recordEvent({
      channel_id: `ch-${index}`,
      event_type: "CIRCUIT_OPEN",
      severity: "critical",
    });
  }
  await collector.flush();
  expect(written).toHaveLength(1_024);
  expect(written[0]?.channel_id).toBe("ch-1");
  expect(written.at(-1)?.channel_id).toBe("ch-1024");
});

test("symptom: low-severity events evict critical events once the pending event queue is full of critical events", async () => {
  const { written, collector } = capturingCollector();
  for (let index = 0; index < 1_024; index++) {
    collector.recordEvent({
      channel_id: `crit-${index}`,
      event_type: "CIRCUIT_OPEN",
      severity: "critical",
    });
  }
  for (let index = 0; index < 200; index++) {
    collector.recordEvent({
      channel_id: `warn-${index}`,
      event_type: "RATE_LIMIT_COOLDOWN",
      severity: index % 2 === 0 ? "warn" : "info",
    });
  }
  await collector.flush();
  expect(written).toHaveLength(1_024);
  expect(written.every((event) => event.severity === "critical")).toBe(true);
  expect(collector.metrics()).toContain("gateway_channel_health_dropped_events_total 200");
});

test("property: randomized overflow streams never drop a critical event in favor of warn/info and conserve dropped counts", async () => {
  let state = 20261208;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  for (let trial = 0; trial < 40; trial++) {
    const { written, collector } = capturingCollector();
    const total = 1_100 + Math.floor(next() * 600);
    const criticalIds: string[] = [];
    for (let i = 0; i < total; i++) {
      const roll = next();
      const severity = roll < 0.45 ? "critical" : roll < 0.8 ? "warn" : "info";
      const id = `ev-${i}`;
      if (severity === "critical") criticalIds.push(id);
      collector.recordEvent({
        channel_id: id,
        event_type: severity === "critical" ? "CIRCUIT_OPEN" : "RATE_LIMIT_COOLDOWN",
        severity,
      });
    }
    await collector.flush();
    expect(written.length).toBeLessThanOrEqual(1_024);
    const retainedCritical = written
      .filter((event) => event.severity === "critical")
      .map((event) => event.channel_id);
    const expectedCritical = criticalIds.slice(-Math.min(criticalIds.length, 1_024));
    expect(retainedCritical, `trial=${trial}`).toEqual(expectedCritical);
    expect(collector.metrics()).toContain(
      `gateway_channel_health_dropped_events_total ${total - written.length}`,
    );
  }
});
