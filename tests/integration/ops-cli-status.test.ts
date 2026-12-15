import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultConfig, createStgRuntime, loadSecrets, saveConfig } from "@gateway/ops-cli";
import { createMemoryIo } from "../fixtures/ops-cli-io.ts";
test("queries real HTTP status, Prometheus metrics, and Gateway private billing conservation endpoints", async () => {
  const root = await mkdtemp(join(tmpdir(), "stg-cli-obs-"));
  const stg = createStgRuntime({
    version: "1.2.3",
    paths: {
      optDir: join(root, "opt"),
      etcDir: join(root, "etc"),
      varDir: join(root, "var"),
      systemdDir: join(root, "systemd"),
      caddyConfigPath: join(root, "caddy", "Caddyfile"),
    },
    skipServiceManagement: true,
    skipDatabaseOperations: true,
  });

  const initRes = await stg.runtime.invoke({
    tool: "init",
    input: { profile: "evaluation", redisMode: "disabled" },
  });
  expect(initRes.ok).toBe(true);
  const secrets = await loadSecrets(stg.paths.etcDir);

  const publicGw = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/readyz") {
        return Response.json({
          status: "ready",
          epoch: 7,
          redis_connected: true,
          wasm_runtime: "wasmtime",
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  let conservationBalanced = true;
  let lastHoldsQuery = "";
  const internalGw = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      if (path === "/metrics") {
        return new Response(
          [
            "gateway_in_flight 42",
            "gateway_requests_total 1000",
            'gateway_http_requests_total{operation="chat",status_class="2xx",channel="c1"} 980',
            'gateway_http_requests_total{operation="chat",status_class="5xx",channel="c1"} 20',
          ].join("\n") + "\n",
        );
      }
      if (req.headers.get("authorization") !== `Bearer ${secrets.gateway_cli_token}`) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      if (path === "/internal/v1/audit/conservation") {
        return conservationBalanced
          ? Response.json({ ok: true, balanced: true, imbalance_atoms: "0" }, { status: 200 })
          : Response.json({ ok: false, balanced: false, imbalance_atoms: "42" }, { status: 500 });
      }
      if (path === "/internal/v1/holds") {
        lastHoldsQuery = url.search;
        return Response.json({
          items: [{ id: "h1" }, { id: "h2" }, { id: "h3" }],
          total: 17,
          limit: 100,
          offset: 0,
        });
      }
      if (path === "/internal/v1/finance/summary") {
        return Response.json({ total_charges: 120 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  const workerSrv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/readyz") {
        return Response.json({ status: "ready", leader: true });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  const consoleSrv = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname === "/readyz") {
        return Response.json({ status: "ready" });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  try {
    const cfg = createDefaultConfig({ profile: "evaluation", redisMode: "disabled" });
    cfg.gateway.port = publicGw.port!;
    cfg.gateway.internal_port = internalGw.port!;
    cfg.worker.health_port = workerSrv.port!;
    cfg.console.port = consoleSrv.port!;
    cfg.console.admin_port = consoleSrv.port! + 1;
    await saveConfig(stg.deps.host, stg.paths.etcDir, cfg);

    const statusIo = createMemoryIo();
    expect(await stg.cli.execute(["status", "--json"], statusIo.io)).toBe(0);
    const report = JSON.parse(statusIo.stdout()).data as {
      services: Array<{ name: string; status: string }>;
      metrics: {
        inFlight: number;
        errorRatePercent: number;
        pendingHolds: number;
        conservationOk: boolean;
      };
    };
    expect(report.services.find((s) => s.name === "Gateway")?.status).toBe("Running");
    expect(report.services.find((s) => s.name === "Worker")?.status).toBe("Leader");
    expect(report.services.find((s) => s.name === "Console API")?.status).toBe("Running");
    expect(report.metrics.inFlight).toBe(42);
    expect(report.metrics.errorRatePercent).toBe(2);
    expect(report.metrics.pendingHolds).toBe(17);
    expect(lastHoldsQuery).toContain("state=HELD");
    expect(report.metrics.conservationOk).toBe(true);

    const billingIo = createMemoryIo();
    expect(await stg.cli.execute(["billing", "check", "--json"], billingIo.io)).toBe(0);
    expect(JSON.parse(billingIo.stdout()).data.balanced).toBe(true);

    conservationBalanced = false;
    const mismatchStatusIo = createMemoryIo();
    expect(await stg.cli.execute(["status", "--json"], mismatchStatusIo.io)).toBe(0);
    expect(JSON.parse(mismatchStatusIo.stdout()).data.metrics.conservationOk).toBe(false);

    const mismatchHumanIo = createMemoryIo(true);
    expect(await stg.cli.execute(["status"], mismatchHumanIo.io)).toBe(0);
    expect(mismatchHumanIo.stdout()).toContain("Conservation: MISMATCH");

    const mismatchBillingIo = createMemoryIo();
    expect(await stg.cli.execute(["billing", "check", "--json"], mismatchBillingIo.io)).toBe(0);
    expect(JSON.parse(mismatchBillingIo.stdout()).data.ok).toBe(false);
    expect(JSON.parse(mismatchBillingIo.stdout()).data.imbalance_atoms).toBe("42");
  } finally {
    await Promise.all([
      publicGw.stop(true),
      internalGw.stop(true),
      workerSrv.stop(true),
      consoleSrv.stop(true),
    ]);
    stg.close();
    await rm(root, { recursive: true, force: true });
  }
});
