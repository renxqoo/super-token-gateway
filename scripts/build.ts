import { existsSync } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { SCHEMA_VERSION } from "@gateway/ledger";
import { CONSOLE_SCHEMA_VERSION } from "@gateway/console-api";

const distDir = "dist";
await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

const targets = [
  { entry: "apps/gateway/src/main.ts", outdir: "dist/gateway", name: "gateway" },
  { entry: "apps/gateway/src/trace-writer.ts", outdir: "dist/gateway", name: "trace-writer" },
  {
    entry: "packages/plugin-engine/src/wasmtime-worker.ts",
    outdir: "dist/gateway",
    name: "wasmtime-worker",
  },
  { entry: "apps/worker/src/main.ts", outdir: "dist/worker", name: "worker" },
  { entry: "apps/console-api/src/main.ts", outdir: "dist/console-api", name: "console-api" },
  {
    entry: "apps/mock-providers/src/main.ts",
    outdir: "dist/mock-providers",
    name: "mock-providers",
  },
  { entry: "scripts/migrate.ts", outdir: "dist/tools", name: "migrate" },
  { entry: "scripts/trace-db.ts", outdir: "dist/tools", name: "trace-db" },
  { entry: "scripts/console-migrate.ts", outdir: "dist/tools", name: "console-migrate" },
  {
    entry: "scripts/verify-console-deployment.ts",
    outdir: "dist/tools",
    name: "verify-console-deployment",
  },
  { entry: "scripts/archive.ts", outdir: "dist/tools", name: "archive" },
];

const outputs: { name: string; file: string; sha256: string; bytes: number }[] = [];

for (const target of targets) {
  const res = await Bun.build({
    entrypoints: [target.entry],
    outdir: target.outdir,
    target: "bun",
    format: "esm",
    minify: false,
    sourcemap: "none",
    define: { "process.env.NODE_ENV": "globalThis.process.env.NODE_ENV" },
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
      file: artifact.path.replace(`${process.cwd()}/`, ""),
      sha256,
      bytes: bytes.byteLength,
    });
  }
}

await cp("packages/ledger/src/migrations", join(distDir, "tools/migrations"), { recursive: true });
await cp("infra/postgres/trace-schema.sql", join(distDir, "tools/trace-schema.sql"));
await cp("apps/console-api/src/db/migrations", join(distDir, "tools/console-migrations"), {
  recursive: true,
});

let bundledNative = false;
for (const nativeName of ["libstg_plugin_wasmtime.dylib", "libstg_plugin_wasmtime.so"]) {
  const srcPath = join("native/plugin-wasmtime/target/release", nativeName);
  if (existsSync(srcPath)) {
    const nativeDir = join(distDir, "native");
    await mkdir(nativeDir, { recursive: true });
    const destPath = join(nativeDir, nativeName);
    await cp(srcPath, destPath);
    const bytes = new Uint8Array(await Bun.file(destPath).arrayBuffer());
    const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
    outputs.push({
      name: "plugin-wasmtime",
      file: destPath,
      sha256,
      bytes: bytes.byteLength,
    });
    bundledNative = true;
  }
}
if (!bundledNative) {
  throw new Error("Native Wasmtime library missing; run bun run build:wasmtime first");
}

const manifest = {
  bun_version: Bun.version,
  schema_version: SCHEMA_VERSION,
  console_schema_version: CONSOLE_SCHEMA_VERSION,
  built_at: new Date().toISOString(),
  outputs,
};
await Bun.write(join(distDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(
  JSON.stringify({
    built: true,
    artifacts: outputs.length,
    schema_version: SCHEMA_VERSION,
    console_schema_version: CONSOLE_SCHEMA_VERSION,
  }),
);
