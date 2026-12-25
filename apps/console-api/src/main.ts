import { createConsoleApps } from "./app.ts";
import { loadConsoleConfig } from "./config.ts";

export async function startConsoleApi(): Promise<void> {
  const config = loadConsoleConfig();
  const consoleApps = createConsoleApps({ config });

  let clientServer: ReturnType<typeof Bun.serve> | null = null;
  let adminServer: ReturnType<typeof Bun.serve> | null = null;

  try {
    await consoleApps.start();

    clientServer = Bun.serve({
      hostname: config.host,
      port: config.clientPort,
      idleTimeout: 60,
      fetch: (req, srv) =>
        consoleApps.clientApp.fetch(req, { peerIp: srv.requestIP(req)?.address }),
    });

    adminServer = Bun.serve({
      hostname: config.adminHost,
      port: config.adminPort,
      idleTimeout: 60,
      fetch: (req, srv) => consoleApps.adminApp.fetch(req, { peerIp: srv.requestIP(req)?.address }),
    });
  } catch (error) {
    await Promise.allSettled([
      clientServer ? clientServer.stop() : Promise.resolve(),
      adminServer ? adminServer.stop() : Promise.resolve(),
    ]);
    await consoleApps.close();
    throw error;
  }

  let shuttingDown = false;
  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    const deadline = setTimeout(() => process.exit(1), 10_000);
    try {
      await Promise.allSettled([
        clientServer ? clientServer.stop() : Promise.resolve(),
        adminServer ? adminServer.stop() : Promise.resolve(),
      ]);
      await consoleApps.close();
    } finally {
      clearTimeout(deadline);
    }
    process.exit(0);
  }

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  console.log(
    JSON.stringify({
      service: "console-api",
      client_port: clientServer.port,
      admin_port: adminServer.port,
    }),
  );
}

if (import.meta.main) {
  await startConsoleApi();
}
