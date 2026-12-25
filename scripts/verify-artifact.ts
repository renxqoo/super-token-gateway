import { access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { SCHEMA_VERSION, createDbPool } from "@gateway/db";
import { publicInferencePaths } from "@gateway/contracts";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { appendFile, cp, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type ManifestOutput = {
  readonly name: string;
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
};

type BuildFlavor = "aot" | "esm";

type BuildManifest = {
  readonly build_flavor: BuildFlavor;
  readonly target_platform: string;
  readonly bun_version: string;
  readonly schema_version: number;
  readonly built_at: string;
  readonly frontends_built: boolean;
  readonly outputs: readonly ManifestOutput[];
};

const REQUIRED_AOT_DIST_FILES = ["dist/bin/stg-server"] as const;

const REQUIRED_ESM_DIST_FILES = [
  "dist/gateway/main.js",
  "dist/worker/main.js",
  "dist/console-api/main.js",
  "dist/mock-providers/main.js",
  "dist/tools/migrate.js",
  "dist/tools/archive.js",
  "dist/tools/migrations/0001_v6_baseline.sql",
  "dist/tools/migrations/manifest.json",
] as const;

const ENCRYPTION_KEYS = "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const KEY_PEPPER = "v6-artifact-verification-pepper-0123456789";

function resolvePgBin(name: string): string {
  const dir = process.env.PG_TOOLS_DIRECTORY?.trim();
  if (dir) return join(dir, name);
  const found = Bun.which(name);
  if (found) return found;
  return join("/opt/homebrew/opt/postgresql@17/bin", name);
}

function resolveRedisBin(): string {
  const configured = process.env.DURABILITY_REDIS_SERVER?.trim();
  if (configured) return configured;
  const found = Bun.which("redis-server");
  if (found) return found;
  return "/opt/homebrew/opt/redis/bin/redis-server";
}

async function findFreePort(): Promise<number> {
  const srv = createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const addr = srv.address();
  if (!addr || typeof addr !== "object") throw new Error("Failed to allocate port");
  await new Promise<void>((done) => srv.close(() => done()));
  return addr.port;
}

async function runBin(binPath: string, args: readonly string[]): Promise<string> {
  const proc = Bun.spawn([binPath, ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
  });
  const [code, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (code !== 0) {
    throw new Error(`${binPath} ${args.join(" ")} exited ${code}: ${out}\n${err}`);
  }
  return out;
}

function runExecutableCommand(
  cwd: string,
  executable: string,
  args: readonly string[],
  env: Record<string, string>,
): Promise<void> {
  return new Promise((resolveDone, rejectDone) => {
    const proc = spawn(executable, [...args], { cwd, env, stdio: "inherit" });
    proc.once("error", rejectDone);
    proc.once("exit", (code) => {
      if (code === 0) resolveDone();
      else
        rejectDone(new Error(`Command exited with code ${code}: ${executable} ${args.join(" ")}`));
    });
  });
}

async function runExecutableCapture(
  cwd: string,
  executable: string,
  args: readonly string[],
  env: Record<string, string>,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const proc = Bun.spawn([executable, ...args], {
    cwd,
    env,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

async function waitForOkJson(url: string, timeoutMs = 20_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) {
        return (await res.json()) as Record<string, unknown>;
      }
      lastError = `HTTP ${res.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await Bun.sleep(100);
  }
  throw new Error(`Timed out waiting for ${url} (${lastError})`);
}

async function waitForShutdown(
  proc: ChildProcess,
  label: string,
  timeoutMs = 10_000,
): Promise<{
  readonly label: string;
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return { label, code: proc.exitCode, signal: proc.signalCode };
  }
  return new Promise((resolveDone, rejectDone) => {
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      rejectDone(new Error(`${label} did not exit within ${timeoutMs}ms after SIGTERM`));
    }, timeoutMs);
    proc.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolveDone({ label, code, signal });
    });
    proc.kill("SIGTERM");
  });
}

async function validateManifestAndFiles(): Promise<BuildManifest> {
  const manifestFile = Bun.file(resolve("dist/manifest.json"));
  if (!(await manifestFile.exists())) {
    throw new Error("dist/manifest.json is missing; run bun run build first");
  }
  const manifest = (await manifestFile.json()) as BuildManifest;
  if (manifest.build_flavor !== "aot" && manifest.build_flavor !== "esm") {
    throw new Error(`Unsupported manifest build_flavor: ${String(manifest.build_flavor)}`);
  }
  if (manifest.schema_version !== SCHEMA_VERSION) {
    throw new Error(
      `Manifest schema_version mismatch: expected ${SCHEMA_VERSION}, got ${manifest.schema_version}`,
    );
  }
  if (!Array.isArray(manifest.outputs) || manifest.outputs.length === 0) {
    throw new Error("Manifest outputs list is empty");
  }

  const seenFiles = new Set<string>();
  for (const output of manifest.outputs) {
    if (!output.file.startsWith("dist/")) {
      throw new Error(`Unexpected artifact path outside dist/: ${output.file}`);
    }
    const diskFile = Bun.file(resolve(output.file));
    if (!(await diskFile.exists())) {
      throw new Error(`Manifest artifact missing on disk: ${output.file}`);
    }
    const bytes = new Uint8Array(await diskFile.arrayBuffer());
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== output.bytes || sha256 !== output.sha256) {
      throw new Error(`Checksum or size mismatch for ${output.file}`);
    }
    seenFiles.add(output.file);
  }

  const requiredFiles =
    manifest.build_flavor === "aot" ? REQUIRED_AOT_DIST_FILES : REQUIRED_ESM_DIST_FILES;
  for (const required of requiredFiles) {
    if (!seenFiles.has(required)) {
      throw new Error(`Required artifact missing from manifest: ${required}`);
    }
  }
  if (manifest.build_flavor === "aot") {
    await access(resolve("dist/bin/stg-server"), fsConstants.X_OK);
  }

  for (const htmlPath of ["dist/front-client/index.html", "dist/front-admin/index.html"]) {
    const htmlFile = Bun.file(resolve(htmlPath));
    if (!(await htmlFile.exists())) {
      throw new Error(`Frontend entrypoint missing: ${htmlPath}`);
    }
    const html = await htmlFile.text();
    if (!/<html[\s>]/i.test(html)) {
      throw new Error(`Invalid HTML entrypoint: ${htmlPath}`);
    }
    if (!seenFiles.has(htmlPath)) {
      throw new Error(`Frontend entrypoint missing from manifest: ${htmlPath}`);
    }
  }

  return manifest;
}

const manifest = await validateManifestAndFiles();

const tempDir = await mkdtemp(join(tmpdir(), "stg-v6-artifact-"));
const pgDataDir = join(tempDir, "pgdata");
const distStageDir = join(tempDir, "runtime");
const archiveDir = join(tempDir, "archive");
const pgUser = "stg_art";
const dbName = "stg_artifact";

let pgStarted = false;
let redisProc: ReturnType<typeof Bun.spawn> | null = null;
const serviceProcs: { readonly label: string; readonly proc: ChildProcess }[] = [];

try {
  await cp(resolve("dist"), join(distStageDir, "dist"), { recursive: true });

  const [pgPort, redisPort, mockPort, gwPort, workerPort, clientPort, adminPort] =
    await Promise.all([
      findFreePort(),
      findFreePort(),
      findFreePort(),
      findFreePort(),
      findFreePort(),
      findFreePort(),
      findFreePort(),
    ]);

  await runBin(resolvePgBin("initdb"), [
    "-D",
    pgDataDir,
    "-U",
    pgUser,
    "-A",
    "trust",
    "--encoding=UTF8",
    "--no-locale",
  ]);
  await appendFile(
    join(pgDataDir, "postgresql.conf"),
    `\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = '${tempDir}'\nmax_connections = 96\nshared_buffers = 64MB\n`,
  );
  await runBin(resolvePgBin("pg_ctl"), [
    "-w",
    "-t",
    "15",
    "-D",
    pgDataDir,
    "-l",
    join(tempDir, "postgres.log"),
    "-o",
    `-p ${pgPort}`,
    "start",
  ]);
  pgStarted = true;

  const adminDb = createDbPool(`postgres://${pgUser}@127.0.0.1:${pgPort}/postgres`, "migration");
  try {
    await adminDb.unsafe(`CREATE DATABASE ${dbName}`);
  } finally {
    await adminDb.close({ timeout: 2 });
  }

  redisProc = Bun.spawn(
    [
      resolveRedisBin(),
      "--bind",
      "127.0.0.1",
      "--port",
      String(redisPort),
      "--save",
      "",
      "--appendonly",
      "no",
      "--dir",
      tempDir,
    ],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, LC_ALL: "C", LANG: "C" } },
  );

  const databaseUrl = `postgres://${pgUser}@127.0.0.1:${pgPort}/${dbName}`;
  const redisUrl = `redis://127.0.0.1:${redisPort}`;
  const clientOrigin = `http://127.0.0.1:${clientPort}`;
  const adminOrigin = `http://127.0.0.1:${adminPort}`;
  const gatewayOrigin = `http://127.0.0.1:${gwPort}`;
  const mockOrigin = `http://127.0.0.1:${mockPort}`;
  const baseEnv: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    TZ: "UTC",
    NODE_ENV: "production",
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    REDIS_KEY_PREFIX: "stg_art",
    ENCRYPTION_KEYS,
    KEY_PEPPER,
    ALLOW_PRIVATE_UPSTREAM: "1",
  };

  const isAot = manifest.build_flavor === "aot";
  const aotBinary = join(distStageDir, "dist/bin/stg-server");

  const runTool = async (
    subcommand: "migrate" | "archive",
    esmEntry: string,
    extraArgs: readonly string[] = [],
  ): Promise<void> => {
    if (isAot) {
      await runExecutableCommand(distStageDir, aotBinary, [subcommand, ...extraArgs], baseEnv);
    } else {
      await runExecutableCommand(distStageDir, process.execPath, [esmEntry, ...extraArgs], baseEnv);
    }
  };

  if (isAot) {
    const versionOut = await runExecutableCapture(distStageDir, aotBinary, ["--version"], baseEnv);
    if (versionOut.code !== 0) {
      throw new Error(`stg-server --version failed (${versionOut.code}): ${versionOut.stderr}`);
    }
    const versionJson = JSON.parse(versionOut.stdout) as {
      binary?: string;
      schema_version?: number;
    };
    if (versionJson.binary !== "stg-server" || versionJson.schema_version !== SCHEMA_VERSION) {
      throw new Error(`Unexpected stg-server --version output: ${versionOut.stdout}`);
    }
  }

  await runTool("migrate", "dist/tools/migrate.js");

  const launchService = (
    label: "mock-providers" | "gateway" | "worker" | "console-api",
    esmEntry: string,
    extraEnv: Record<string, string>,
  ) => {
    const proc = isAot
      ? spawn(aotBinary, [label], {
          cwd: distStageDir,
          env: { ...baseEnv, ...extraEnv },
          stdio: "inherit",
        })
      : spawn(process.execPath, [esmEntry], {
          cwd: distStageDir,
          env: { ...baseEnv, ...extraEnv },
          stdio: "inherit",
        });
    serviceProcs.push({ label, proc });
  };

  launchService("mock-providers", "dist/mock-providers/main.js", {
    MOCK_HOST: "127.0.0.1",
    MOCK_PORT: String(mockPort),
    MOCK_CONTROL_TOKEN: "artifact-mock-control",
  });
  launchService("gateway", "dist/gateway/main.js", {
    HOST: "127.0.0.1",
    PORT: String(gwPort),
  });
  launchService("worker", "dist/worker/main.js", {
    HOST: "127.0.0.1",
    PORT: String(workerPort),
  });
  launchService("console-api", "dist/console-api/main.js", {
    CONSOLE_HOST: "127.0.0.1",
    CONSOLE_ADMIN_HOST: "127.0.0.1",
    CONSOLE_CLIENT_PORT: String(clientPort),
    CONSOLE_ADMIN_PORT: String(adminPort),
    CLIENT_ORIGIN: clientOrigin,
    ADMIN_ORIGIN: adminOrigin,
    GATEWAY_BASE_URL: gatewayOrigin,
    INSECURE_LOCAL_DEV: "1",
  });

  await Promise.all([
    waitForOkJson(`${mockOrigin}/healthz`),
    waitForOkJson(`${gatewayOrigin}/readyz`),
    waitForOkJson(`http://127.0.0.1:${workerPort}/readyz`),
    waitForOkJson(`${clientOrigin}/readyz`),
    waitForOkJson(`${adminOrigin}/readyz`),
  ]);

  if (isAot) {
    const hcOk = await runExecutableCapture(
      distStageDir,
      aotBinary,
      ["healthcheck", `${gatewayOrigin}/readyz`, `${clientOrigin}/readyz`, `${adminOrigin}/readyz`],
      baseEnv,
    );
    if (hcOk.code !== 0) {
      throw new Error(`stg-server healthcheck failed on healthy endpoints: ${hcOk.stderr}`);
    }
    const hcFail = await runExecutableCapture(
      distStageDir,
      aotBinary,
      ["healthcheck", "--timeout-ms=500", `${gatewayOrigin}/nonexistent-readyz`],
      baseEnv,
    );
    if (hcFail.code === 0) {
      throw new Error("stg-server healthcheck unexpectedly succeeded on 404 endpoint");
    }
  }

  const bootstrapRes = await fetch(`${adminOrigin}/admin/v1/quickstart/bootstrap`, {
    method: "POST",
    headers: {
      origin: adminOrigin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      admin_email: "root@artifact.test",
      admin_password: "ArtifactPassword123!",
      admin_name: "Artifact Operator",
      channel_name: "artifact-openai",
      provider_preset: "openai",
      base_url: `${mockOrigin}/openai`,
      api_key: "sk-artifact-upstream-key",
      models: [
        {
          public_id: "gpt-4o-mini",
          upstream_model_id: "gpt-4o-mini",
          display_name: "GPT-4o Mini",
          supplier_rates_usd: { input: "0.15", output: "0.6" },
          customer_rates_usd: { input: "0.2", output: "0.8" },
        },
      ],
      create_demo_api_key: true,
      initial_grant_atoms: "5000000000",
    }),
  });
  if (bootstrapRes.status !== 201) {
    throw new Error(
      `Quickstart bootstrap failed: ${bootstrapRes.status} ${await bootstrapRes.text()}`,
    );
  }
  const bootstrapJson = (await bootstrapRes.json()) as {
    demo_api_key: { secret_key: string } | null;
  };
  const demoKey = bootstrapJson.demo_api_key?.secret_key;
  if (!demoKey) {
    throw new Error("Quickstart bootstrap did not return demo_api_key");
  }

  let chatRes: Response | null = null;
  const chatDeadline = Date.now() + 10_000;
  while (Date.now() < chatDeadline) {
    const attempt = await fetch(`${gatewayOrigin}${publicInferencePaths.chat}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${demoKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: "v6 artifact smoke check" }],
        max_tokens: 32,
      }),
    });
    if (attempt.status === 200) {
      chatRes = attempt;
      break;
    }
    await Bun.sleep(100);
  }
  if (!chatRes) {
    throw new Error("First inference via bundled gateway did not return 200 OK");
  }
  const chatBody = (await chatRes.json()) as { choices?: { message?: { content?: string } }[] };
  if (!chatBody.choices?.[0]?.message?.content) {
    throw new Error(`Unexpected chat completion payload: ${JSON.stringify(chatBody)}`);
  }

  const currentMonth = new Date().toISOString().slice(0, 7);
  await runTool("archive", "dist/tools/archive.js", ["export", currentMonth, archiveDir]);
  await runTool("archive", "dist/tools/archive.js", ["verify", join(archiveDir, "manifest.json")]);

  const shutdownResults = await Promise.all(
    serviceProcs.map(({ label, proc }) => waitForShutdown(proc, label)),
  );
  serviceProcs.length = 0;

  for (const item of shutdownResults) {
    if (item.code !== 0) {
      throw new Error(
        `Service ${item.label} did not exit cleanly on SIGTERM (code=${String(item.code)}, signal=${String(item.signal)})`,
      );
    }
  }

  console.log(
    JSON.stringify({
      artifact_verified: true,
      build_flavor: manifest.build_flavor,
      schema_version: manifest.schema_version,
      verified_outputs: manifest.outputs.length,
      frontends_verified: true,
      quickstart_bootstrap: 201,
      first_inference: 200,
      archive_verified: true,
      clean_sigterm_exits: shutdownResults.map((r) => ({ service: r.label, code: r.code })),
    }),
  );
} finally {
  for (const { proc } of serviceProcs) {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGKILL");
    }
  }
  if (redisProc) {
    redisProc.kill();
    await redisProc.exited.catch(() => undefined);
  }
  if (pgStarted) {
    await runBin(resolvePgBin("pg_ctl"), [
      "-w",
      "-t",
      "15",
      "-D",
      pgDataDir,
      "-m",
      "immediate",
      "stop",
    ]).catch(() => undefined);
  }
  await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
}
