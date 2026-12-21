import { cp, mkdir, rm } from "node:fs/promises";
import { join, relative } from "node:path";
import { SCHEMA_VERSION } from "@gateway/db";

type ManifestOutput = {
  readonly name: string;
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
};

type BuildManifest = {
  readonly bun_version: string;
  readonly schema_version: number;
  readonly built_at: string;
  readonly frontends_built: boolean;
  readonly outputs: readonly ManifestOutput[];
};

const distDir = "dist";
const backendOnly = Bun.argv.includes("--backend-only");

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

const targets = [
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

const outputs: ManifestOutput[] = [];

function normalizeRelPath(filePath: string): string {
  const rel = filePath.startsWith(process.cwd()) ? relative(process.cwd(), filePath) : filePath;
  return rel.replaceAll("\\", "/");
}

async function recordDirectoryOutputs(name: string, directory: string): Promise<void> {
  const files = (
    await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: directory, onlyFiles: true }))
  ).sort((a, b) => a.localeCompare(b));
  for (const rel of files) {
    const fullPath = join(directory, rel);
    const bytes = new Uint8Array(await Bun.file(fullPath).arrayBuffer());
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    outputs.push({
      name,
      file: normalizeRelPath(fullPath),
      sha256,
      bytes: bytes.byteLength,
    });
  }
}

async function buildFrontend(appName: "front-client" | "front-admin"): Promise<void> {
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
  await recordDirectoryOutputs(appName, dest);
}

for (const target of targets) {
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
await recordDirectoryOutputs("migrations", migrationsDest);

if (!backendOnly) {
  await Promise.all([buildFrontend("front-client"), buildFrontend("front-admin")]);
}

outputs.sort((a, b) => a.file.localeCompare(b.file));

const manifest: BuildManifest = {
  bun_version: Bun.version,
  schema_version: SCHEMA_VERSION,
  built_at: new Date().toISOString(),
  frontends_built: !backendOnly,
  outputs,
};

await Bun.write(join(distDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  JSON.stringify({
    built: true,
    artifacts: outputs.length,
    schema_version: SCHEMA_VERSION,
    frontends_built: !backendOnly,
  }),
);
