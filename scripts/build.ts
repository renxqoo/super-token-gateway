import { cp, mkdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { SCHEMA_VERSION } from "@gateway/db";

export type BuildFlavor = "aot" | "esm";

type AotReport =
  "text" | "json" | "guards" | "guards-json" | "trim" | "allocations" | "forms" | "statistics";

const VALID_EXPLAIN_REPORTS = new Set<AotReport>([
  "text",
  "json",
  "guards",
  "guards-json",
  "trim",
  "allocations",
  "forms",
  "statistics",
]);

export type BuildOptions = {
  readonly flavor: BuildFlavor;
  readonly backendOnly: boolean;
  readonly explain: AotReport | false;
  readonly aotOrder: string | null;
  readonly aotRecordOrder: boolean;
};

type ManifestOutput = {
  readonly name: string;
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
};

type BuildManifest = {
  readonly build_flavor: BuildFlavor;
  readonly target_platform: string;
  readonly bun_version: string;
  readonly schema_version: number;
  readonly built_at: string;
  readonly frontends_built: boolean;
  readonly outputs: readonly ManifestOutput[];
};

const distDir = "dist";

export const AOT_SERVER_ENTRY = "scripts/server-entry.ts";
export const AOT_SERVER_OUTFILE = "dist/bin/stg-server";

export const ESM_TARGETS = [
  { entry: "apps/gateway/src/main.ts", outdir: "dist/gateway", name: "gateway" },
  { entry: "apps/worker/src/main.ts", outdir: "dist/worker", name: "worker" },
  { entry: "apps/console-api/src/main.ts", outdir: "dist/console-api", name: "console-api" },
  {
    entry: "apps/mock-providers/src/main.ts",
    outdir: "dist/mock-providers",
    name: "mock-providers",
  },
  { entry: "scripts/migrate.ts", outdir: "dist/tools", name: "migrate" },
  { entry: "scripts/archive.ts", outdir: "dist/tools", name: "archive" },
] as const;

export function parseBuildArgs(argv: readonly string[]): BuildOptions {
  let flavor: BuildFlavor = "aot";
  let backendOnly = false;
  let explain: AotReport | false = false;
  let aotOrder: string | null = null;
  let aotRecordOrder = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--backend-only") {
      backendOnly = true;
      continue;
    }
    if (arg === "--aot-record-order") {
      aotRecordOrder = true;
      continue;
    }
    if (arg.startsWith("--flavor=")) {
      const value = arg.slice("--flavor=".length);
      if (value !== "aot" && value !== "esm") {
        throw new Error(`Unsupported --flavor value: ${value} (expected "aot" or "esm")`);
      }
      flavor = value;
      continue;
    }
    if (arg === "--flavor") {
      const value = argv[++i];
      if (value !== "aot" && value !== "esm") {
        throw new Error(`Unsupported --flavor value: ${String(value)} (expected "aot" or "esm")`);
      }
      flavor = value;
      continue;
    }
    if (arg === "--explain") {
      explain = "text";
      continue;
    }
    if (arg.startsWith("--explain=")) {
      const value = arg.slice("--explain=".length) as AotReport;
      if (!VALID_EXPLAIN_REPORTS.has(value)) {
        throw new Error(`Unsupported --explain report: ${value}`);
      }
      explain = value;
      continue;
    }
    if (arg.startsWith("--aot-order=")) {
      const value = arg.slice("--aot-order=".length).trim();
      if (!value) {
        throw new Error("--aot-order requires a file path");
      }
      aotOrder = value;
      continue;
    }
    throw new Error(`Unknown build argument: ${arg}`);
  }

  return { flavor, backendOnly, explain, aotOrder, aotRecordOrder };
}

function normalizeRelPath(filePath: string): string {
  const rel = filePath.startsWith(process.cwd()) ? relative(process.cwd(), filePath) : filePath;
  return rel.replaceAll("\\", "/");
}

async function recordFileOutput(
  outputs: ManifestOutput[],
  name: string,
  filePath: string,
): Promise<void> {
  const bytes = new Uint8Array(await Bun.file(filePath).arrayBuffer());
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  outputs.push({
    name,
    file: normalizeRelPath(filePath),
    sha256,
    bytes: bytes.byteLength,
  });
}

async function recordDirectoryOutputs(
  outputs: ManifestOutput[],
  name: string,
  directory: string,
): Promise<void> {
  const files = (
    await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: directory, onlyFiles: true }))
  ).sort((a, b) => a.localeCompare(b));
  for (const rel of files) {
    await recordFileOutput(outputs, name, join(directory, rel));
  }
}

async function buildFrontend(
  outputs: ManifestOutput[],
  appName: "front-client" | "front-admin",
): Promise<void> {
  const proc = Bun.spawn([process.execPath, "run", "--cwd", `apps/${appName}`, "build"], {
    stdout: "inherit",
    stderr: "inherit",
    env: process.env,
  });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`Frontend build failed for apps/${appName} with exit code ${code}`);
  }
  const dest = join(distDir, appName);
  await cp(join("apps", appName, "dist"), dest, { recursive: true });
  await recordDirectoryOutputs(outputs, appName, dest);
}

async function buildAotBackend(outputs: ManifestOutput[], options: BuildOptions): Promise<void> {
  await mkdir(join(distDir, "bin"), { recursive: true });
  const res = await Bun.build({
    entrypoints: [AOT_SERVER_ENTRY],
    compile: {
      outfile: AOT_SERVER_OUTFILE,
      aot: true,
      runtime: true,
      trim: true,
      functionSource: false,
      disallowCodeGenerationFromStrings: "strict",
      autoloadDotenv: false,
      autoloadBunfig: false,
      autoloadTsconfig: false,
      autoloadPackageJson: false,
      ...(options.explain ? { explain: options.explain } : {}),
      ...(options.aotOrder ? { aotOrder: options.aotOrder } : {}),
      ...(options.aotRecordOrder ? { aotRecordOrder: true } : {}),
    },
    minify: false,
    sourcemap: "none",
  });
  if (!res.success) {
    for (const log of res.logs) console.error(log);
    throw new Error(`AOT build failed for ${AOT_SERVER_ENTRY}`);
  }
  if (options.explain) {
    for (const log of res.logs) {
      if (log.message) console.error(log.message);
    }
  }
  await recordFileOutput(outputs, "stg-server", AOT_SERVER_OUTFILE);
}

async function buildEsmBackend(outputs: ManifestOutput[]): Promise<void> {
  for (const target of ESM_TARGETS) {
    const res = await Bun.build({
      entrypoints: [target.entry],
      outdir: target.outdir,
      target: "bun",
      format: "esm",
      minify: false,
      sourcemap: "none",
    });
    if (!res.success) {
      for (const log of res.logs) console.error(log);
      throw new Error(`Build failed for ${target.entry}`);
    }
    for (const artifact of res.outputs) {
      const bytes = new Uint8Array(await artifact.arrayBuffer());
      const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      outputs.push({
        name: target.name,
        file: normalizeRelPath(artifact.path),
        sha256,
        bytes: bytes.byteLength,
      });
    }
  }

  const migrationsDest = join(distDir, "tools/migrations");
  await cp("packages/db/src/migrations", migrationsDest, { recursive: true });
  await recordDirectoryOutputs(outputs, "migrations", migrationsDest);
}

export async function runBuild(options: BuildOptions): Promise<BuildManifest> {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });

  const outputs: ManifestOutput[] = [];
  if (options.flavor === "aot") {
    await buildAotBackend(outputs, options);
  } else {
    await buildEsmBackend(outputs);
  }

  if (!options.backendOnly) {
    await Promise.all([
      buildFrontend(outputs, "front-client"),
      buildFrontend(outputs, "front-admin"),
    ]);
  }

  outputs.sort((a, b) => a.file.localeCompare(b.file));

  const manifest: BuildManifest = {
    build_flavor: options.flavor,
    target_platform: `${process.platform}-${process.arch}`,
    bun_version: Bun.version,
    schema_version: SCHEMA_VERSION,
    built_at: new Date().toISOString(),
    frontends_built: !options.backendOnly,
    outputs,
  };

  await Bun.write(join(distDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

if (import.meta.main) {
  const options = parseBuildArgs(Bun.argv.slice(2));
  const manifest = await runBuild(options);
  console.log(
    JSON.stringify({
      built: true,
      build_flavor: manifest.build_flavor,
      target_platform: manifest.target_platform,
      artifacts: manifest.outputs.length,
      schema_version: manifest.schema_version,
      frontends_built: manifest.frontends_built,
    }),
  );
}
