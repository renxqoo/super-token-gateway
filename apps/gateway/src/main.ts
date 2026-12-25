import { createDbPool } from "@gateway/db";
import { createGatewayApp } from "./app.ts";
import { loadGatewayConfig, type GatewayConfig } from "./config.ts";

export function buildWorkerSpawnArgs(
  execPath = process.execPath,
  argv: readonly string[] = process.argv,
  mainPath = Bun.main,
): string[] {
  if (mainPath.startsWith("/$bunfs/") || mainPath.includes("~BUN")) {
    return [execPath, ...argv.slice(2)];
  }
  return [execPath, ...argv.slice(1)];
}

async function runSupervisor(config: GatewayConfig): Promise<void> {
  const children: Bun.Subprocess<"inherit", "inherit", "inherit">[] = [];
  let shuttingDown = false;
  let failureExitCode = 0;

  const signalAll = (signal: NodeJS.Signals): void => {
    for (const child of children) {
      try {
        child.kill(signal);
      } catch {}
    }
  };

  for (let i = 0; i < config.gatewayWorkers; i++) {
    const child = Bun.spawn(buildWorkerSpawnArgs(), {
      env: {
        ...process.env,
        GATEWAY_WORKER_CHILD: "1",
        GATEWAY_INSTANCE_ID: `${config.instanceId}-w${i + 1}`,
      },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    children.push(child);
    void child.exited.then((code) => {
      if (!shuttingDown && code !== 0) {
        if (failureExitCode === 0) failureExitCode = code || 1;
        shuttingDown = true;
        signalAll("SIGTERM");
      }
    });
  }

  console.log(
    JSON.stringify({
      service: "gateway-supervisor",
      instance_id: config.instanceId,
      workers: config.gatewayWorkers,
      host: config.host,
      port: config.port,
    }),
  );

  const onSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    signalAll(signal);
  };

  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));

  const codes = await Promise.all(children.map((child) => child.exited));
  if (failureExitCode !== 0) {
    process.exit(failureExitCode);
  }
  const nonZero = codes.find((code) => code !== 0);
  process.exit(shuttingDown ? 0 : (nonZero ?? 0));
}

async function runWorker(config: GatewayConfig, reusePort: boolean): Promise<void> {
  const db = createDbPool(config.databaseUrl, "gateway", { max: config.dbMaxConnections });
  const gateway = createGatewayApp({ db, config });

  await gateway.start();

  const server = Bun.serve({
    hostname: config.host,
    port: config.port,
    fetch: (req, srv) => gateway.app.fetch(req, { peerIp: srv.requestIP(req)?.address }),
    idleTimeout: 255,
    ...(reusePort ? { reusePort: true } : {}),
  });

  console.log(
    JSON.stringify({
      service: "gateway",
      instance_id: config.instanceId,
      host: config.host,
      port: server.port,
      redis_enabled: Boolean(config.redisUrl),
      reuse_port: reusePort,
    }),
  );

  let shuttingDown = false;
  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    await server.stop();
    await gateway.close();
    await db.close({ timeout: 5 });
    process.exit(0);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

export async function startGateway(): Promise<void> {
  const config = loadGatewayConfig();
  const isWorkerChild = process.env.GATEWAY_WORKER_CHILD === "1";

  if (config.gatewayWorkers > 1 && !isWorkerChild) {
    await runSupervisor(config);
  } else {
    await runWorker(config, isWorkerChild);
  }
}

if (import.meta.main) {
  await startGateway();
}
