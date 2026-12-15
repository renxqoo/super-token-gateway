import { createPublicKey } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createTarGz,
  detectHostPlatform,
  formatChecksums,
  normalizeVersion,
  parseReleaseManifest,
  releaseFlavors,
  releasePlatforms,
  sha256Bytes,
  sha256File,
  signChecksums,
  type ReleaseAsset,
  type ReleaseFlavor,
  type ReleaseManifest,
  type ReleasePlatform,
} from "@gateway/ops-cli";
import { GATEWAY_CONSOLE_CONTRACT_REVISION } from "@gateway/contracts";
import { CONSOLE_SCHEMA_VERSION } from "@gateway/console-api";
import { SCHEMA_VERSION } from "@gateway/ledger";

type PartialPlatformOutput = {
  platform: ReleasePlatform;
  flavors: ReleaseFlavor[];
  cli: Partial<Record<ReleaseFlavor, ReleaseAsset>>;
  gateway?: { content_digest: string; assets: Partial<Record<ReleaseFlavor, ReleaseAsset>> };
  worker?: { content_digest: string; assets: Partial<Record<ReleaseFlavor, ReleaseAsset>> };
  "console-api"?: { content_digest: string; assets: Partial<Record<ReleaseFlavor, ReleaseAsset>> };
};

type PartialFrontendOutput = {
  "front-admin": { content_digest: string; asset: string; sha256: string; bytes: number };
  "front-client": { content_digest: string; asset: string; sha256: string; bytes: number };
};

function parseArgValue(argv: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === flag) return argv[i + 1];
    if (token.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
  }
  return undefined;
}

function hasFlag(argv: readonly string[], flag: string): boolean {
  return argv.includes(flag);
}

async function execOrThrow(
  command: string,
  args: readonly string[],
  cwd?: string,
): Promise<string> {
  const proc = Bun.spawn([command, ...args], {
    ...(cwd ? { cwd } : {}),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${code}): ${stderr.trim() || stdout.trim()}`,
    );
  }
  return stdout.trim();
}

async function gitCommitSha(): Promise<string> {
  try {
    return await execOrThrow("git", ["rev-parse", "HEAD"]);
  } catch {
    return "0000000";
  }
}

async function compileExecutable(params: {
  entrypoints: readonly string[];
  outfile: string;
  flavor: ReleaseFlavor;
  defineVersion?: string;
  embeddedPublicKeyPem?: string;
  embeddedKeyId?: string;
}): Promise<void> {
  await mkdir(resolve(params.outfile, ".."), { recursive: true });
  const args = [
    "--no-env-file",
    "build",
    "--compile",
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    "--no-compile-autoload-tsconfig",
    "--no-compile-autoload-package-json",
    ...(params.flavor === "aot" ? ["--aot", "--trim", "--no-compile-function-source"] : []),
    ...(params.defineVersion
      ? ["--define", `process.env.STG_CLI_VERSION=${JSON.stringify(params.defineVersion)}`]
      : []),
    ...(params.embeddedPublicKeyPem
      ? [
          "--define",
          `process.env.STG_EMBEDDED_RELEASE_PUBLIC_KEY_PEM=${JSON.stringify(params.embeddedPublicKeyPem)}`,
          "--define",
          `process.env.STG_EMBEDDED_RELEASE_KEY_ID=${JSON.stringify(params.embeddedKeyId ?? "stg-release-2026-01")}`,
        ]
      : []),
    "--outfile",
    params.outfile,
    ...params.entrypoints,
  ];
  await execOrThrow(process.execPath, args);
  await chmod(params.outfile, 0o755);
}

function assetSuffixForFlavor(flavor: ReleaseFlavor): string {
  return flavor === "aot" ? "" : `-${flavor}`;
}

function resolveNativeWasmtimeLibrary(): { srcPath: string; filename: string } {
  for (const name of ["libstg_plugin_wasmtime.so", "libstg_plugin_wasmtime.dylib"]) {
    const candidate = resolve("native/plugin-wasmtime/target/release", name);
    if (existsSync(candidate)) return { srcPath: candidate, filename: name };
  }
  throw new Error(
    "Native Wasmtime library missing under native/plugin-wasmtime/target/release; build plugin-wasmtime first",
  );
}

async function hashDirectoryContent(dir: string): Promise<string> {
  const glob = new Bun.Glob("**/*");
  const files = (await Array.fromAsync(glob.scan({ cwd: dir, onlyFiles: true }))).sort();
  const lines: string[] = [];
  for (const rel of files) {
    const { sha256 } = await sha256File(join(dir, rel));
    lines.push(`${sha256}  ${rel}`);
  }
  return `sha256:${sha256Bytes(lines.join("\n"))}`;
}

async function resolveWorkspacePackageDirs(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const pattern of ["packages/*/package.json", "apps/*/package.json"]) {
    const glob = new Bun.Glob(pattern);
    for await (const rel of glob.scan({ cwd: ".", onlyFiles: true })) {
      const pkg = JSON.parse(await readFile(resolve(rel), "utf8")) as { name?: string };
      if (pkg.name) {
        map.set(pkg.name, rel.replace(/\/package\.json$/, ""));
      }
    }
  }
  return map;
}

async function collectTransitiveWorkspaceInputs(
  rootDir: string,
  extraPaths: readonly string[],
): Promise<string[]> {
  const pkgDirs = await resolveWorkspacePackageDirs();
  const visited = new Set<string>();
  const queue = [rootDir];
  const inputs = new Set<string>(extraPaths);

  while (queue.length > 0) {
    const dir = queue.shift()!;
    if (visited.has(dir)) continue;
    visited.add(dir);
    inputs.add(`${dir}/package.json`);
    if (existsSync(resolve(dir, "src"))) {
      inputs.add(`${dir}/src`);
    }
    const pkg = JSON.parse(await readFile(resolve(dir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    for (const [depName, depVer] of Object.entries(pkg.dependencies ?? {})) {
      if (!depVer.startsWith("workspace:")) continue;
      const depDir = pkgDirs.get(depName);
      if (depDir && !visited.has(depDir)) {
        queue.push(depDir);
      }
    }
  }
  return [...inputs].sort();
}

async function hashComponentInputs(paths: readonly string[]): Promise<string> {
  const entries = [`bun ${Bun.version} ${Bun.revision}`];
  for (const rawPath of [...paths].sort()) {
    const full = resolve(rawPath);
    if (!existsSync(full)) {
      throw new Error(`Missing release digest input path: ${rawPath}`);
    }
    const info = await stat(full);
    if (info.isDirectory()) {
      const glob = new Bun.Glob("**/*");
      const files = (await Array.fromAsync(glob.scan({ cwd: full, onlyFiles: true })))
        .filter((rel) => !rel.includes("__test__/") && !rel.endsWith(".test.ts"))
        .sort();
      for (const rel of files) {
        const { sha256 } = await sha256File(join(full, rel));
        entries.push(`${sha256}  ${rawPath}/${rel}`);
      }
    } else {
      const { sha256 } = await sha256File(full);
      entries.push(`${sha256}  ${rawPath}`);
    }
  }
  return `sha256:${sha256Bytes(entries.join("\n"))}`;
}

async function buildFrontends(outDir: string): Promise<PartialFrontendOutput> {
  await mkdir(outDir, { recursive: true });
  await execOrThrow(process.execPath, ["run", "--cwd", "apps/front-admin", "build"]);
  await execOrThrow(process.execPath, ["run", "--cwd", "apps/front-client", "build"]);

  const adminArchive = join(outDir, "front-admin.tar.gz");
  const clientArchive = join(outDir, "front-client.tar.gz");
  const [adminPack, clientPack, adminDigest, clientDigest] = await Promise.all([
    createTarGz(resolve("apps/front-admin/dist"), adminArchive),
    createTarGz(resolve("apps/front-client/dist"), clientArchive),
    hashDirectoryContent(resolve("apps/front-admin/dist")),
    hashDirectoryContent(resolve("apps/front-client/dist")),
  ]);

  const result: PartialFrontendOutput = {
    "front-admin": {
      content_digest: adminDigest,
      asset: "front-admin.tar.gz",
      sha256: adminPack.sha256,
      bytes: adminPack.bytes,
    },
    "front-client": {
      content_digest: clientDigest,
      asset: "front-client.tar.gz",
      sha256: clientPack.sha256,
      bytes: clientPack.bytes,
    },
  };
  await writeFile(join(outDir, "partial-frontends.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

async function buildPlatformArtifacts(params: {
  version: string;
  platform: ReleasePlatform;
  flavors: readonly ReleaseFlavor[];
  outDir: string;
  onlyCli: boolean;
  embeddedPublicKeyPem?: string;
  embeddedKeyId?: string;
}): Promise<PartialPlatformOutput> {
  await mkdir(params.outDir, { recursive: true });
  const partial: PartialPlatformOutput = {
    platform: params.platform,
    flavors: [...params.flavors],
    cli: {},
  };

  for (const flavor of params.flavors) {
    const suffix = assetSuffixForFlavor(flavor);
    const cliAssetName = `stg-${params.platform}${suffix}`;
    const cliPath = join(params.outDir, cliAssetName);
    await compileExecutable({
      entrypoints: ["apps/ops-cli/src/main.ts"],
      outfile: cliPath,
      flavor,
      defineVersion: params.version,
      ...(params.embeddedPublicKeyPem
        ? {
            embeddedPublicKeyPem: params.embeddedPublicKeyPem,
            embeddedKeyId: params.embeddedKeyId,
          }
        : {}),
    });
    const cliStat = await sha256File(cliPath);
    partial.cli[flavor] = {
      asset: cliAssetName,
      sha256: cliStat.sha256,
      bytes: cliStat.bytes,
    };
  }

  if (params.onlyCli) {
    await writeFile(
      join(params.outDir, `partial-${params.platform}.json`),
      `${JSON.stringify(partial, null, 2)}\n`,
    );
    return partial;
  }

  const nativeLib = resolveNativeWasmtimeLibrary();
  const [gwInputs, workerInputs, consoleInputs] = await Promise.all([
    collectTransitiveWorkspaceInputs("apps/gateway", [
      "native/plugin-wasmtime/src",
      "native/plugin-wasmtime/Cargo.toml",
      "native/plugin-wasmtime/Cargo.lock",
      "infra/postgres/roles.sql",
      "infra/postgres/trace-schema.sql",
      "package.json",
      "bun.lock",
    ]),
    collectTransitiveWorkspaceInputs("apps/worker", ["package.json", "bun.lock"]),
    collectTransitiveWorkspaceInputs("apps/console-api", [
      "infra/postgres/console-roles.sql",
      "package.json",
      "bun.lock",
    ]),
  ]);
  const [gwDigest, workerDigest, consoleDigest] = await Promise.all([
    hashComponentInputs(gwInputs),
    hashComponentInputs(workerInputs),
    hashComponentInputs(consoleInputs),
  ]);

  partial.gateway = { content_digest: gwDigest, assets: {} };
  partial.worker = { content_digest: workerDigest, assets: {} };
  partial["console-api"] = { content_digest: consoleDigest, assets: {} };

  for (const flavor of params.flavors) {
    const suffix = assetSuffixForFlavor(flavor);
    const staging = await mkdtemp(join(tmpdir(), `stg-rel-${params.platform}-${flavor}-`));
    try {
      const gwStage = join(staging, "gateway");
      await mkdir(join(gwStage, "bin"), { recursive: true });
      await mkdir(join(gwStage, "native"), { recursive: true });
      await compileExecutable({
        entrypoints: [
          "apps/gateway/src/main.ts",
          "packages/plugin-engine/src/wasmtime-worker.ts",
          "apps/gateway/src/trace-writer.ts",
        ],
        outfile: join(gwStage, "bin", "stg-gateway"),
        flavor,
      });
      await copyFile(nativeLib.srcPath, join(gwStage, "native", nativeLib.filename));
      await cp("packages/ledger/src/migrations", join(gwStage, "migrations"), { recursive: true });
      await copyFile("infra/postgres/roles.sql", join(gwStage, "roles.sql"));
      await copyFile("infra/postgres/trace-schema.sql", join(gwStage, "trace-schema.sql"));
      const gwAssetName = `gateway-${params.platform}${suffix}.tar.gz`;
      const gwPacked = await createTarGz(gwStage, join(params.outDir, gwAssetName));
      partial.gateway.assets[flavor] = {
        asset: gwAssetName,
        sha256: gwPacked.sha256,
        bytes: gwPacked.bytes,
      };

      const workerStage = join(staging, "worker");
      await mkdir(join(workerStage, "bin"), { recursive: true });
      await compileExecutable({
        entrypoints: ["apps/worker/src/main.ts"],
        outfile: join(workerStage, "bin", "stg-worker"),
        flavor,
      });
      const workerAssetName = `worker-${params.platform}${suffix}.tar.gz`;
      const workerPacked = await createTarGz(workerStage, join(params.outDir, workerAssetName));
      partial.worker.assets[flavor] = {
        asset: workerAssetName,
        sha256: workerPacked.sha256,
        bytes: workerPacked.bytes,
      };

      const conStage = join(staging, "console-api");
      await mkdir(join(conStage, "bin"), { recursive: true });
      await compileExecutable({
        entrypoints: ["apps/console-api/src/main.ts"],
        outfile: join(conStage, "bin", "stg-console-api"),
        flavor,
      });
      await cp("apps/console-api/src/db/migrations", join(conStage, "console-migrations"), {
        recursive: true,
      });
      await copyFile("infra/postgres/console-roles.sql", join(conStage, "console-roles.sql"));
      const conAssetName = `console-api-${params.platform}${suffix}.tar.gz`;
      const conPacked = await createTarGz(conStage, join(params.outDir, conAssetName));
      partial["console-api"].assets[flavor] = {
        asset: conAssetName,
        sha256: conPacked.sha256,
        bytes: conPacked.bytes,
      };
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  await writeFile(
    join(params.outDir, `partial-${params.platform}.json`),
    `${JSON.stringify(partial, null, 2)}\n`,
  );
  return partial;
}

function assertConsistentDigest(
  component: string,
  current: string,
  incoming: string,
  platform: string,
): string {
  if (!current) return incoming;
  if (current !== incoming) {
    throw new Error(
      `Cross-platform content_digest mismatch for ${component} on ${platform}: expected ${current}, got ${incoming}`,
    );
  }
  return current;
}

export async function assembleRelease(params: {
  version: string;
  outDir: string;
  inputDirs: readonly string[];
  keyId: string;
  privateKeyPem?: string;
  requireSignature?: boolean;
}): Promise<ReleaseManifest> {
  await mkdir(params.outDir, { recursive: true });
  const inputs = new Map<string, string>();
  const platformPartials: PartialPlatformOutput[] = [];
  let frontendPartial: PartialFrontendOutput | null = null;

  for (const dir of params.inputDirs) {
    const glob = new Bun.Glob("*");
    for await (const name of glob.scan({ cwd: dir, onlyFiles: true })) {
      const full = join(dir, name);
      if (name === "partial-frontends.json") {
        frontendPartial = JSON.parse(await readFile(full, "utf8")) as PartialFrontendOutput;
      } else if (name.startsWith("partial-") && name.endsWith(".json")) {
        platformPartials.push(JSON.parse(await readFile(full, "utf8")) as PartialPlatformOutput);
      } else {
        if (inputs.has(name)) throw new Error(`Duplicate release asset: ${name}`);
        inputs.set(name, full);
      }
    }
  }

  if (platformPartials.length === 0) {
    throw new Error("No partial platform build outputs found for release assembly");
  }
  if (!frontendPartial) {
    throw new Error("partial-frontends.json is missing for release assembly");
  }

  const availableFlavors = new Set<ReleaseFlavor>();
  const cliPlatforms: Record<string, Partial<Record<ReleaseFlavor, ReleaseAsset>>> = {};
  const gwPlatforms: Record<string, Partial<Record<ReleaseFlavor, ReleaseAsset>>> = {};
  const workerPlatforms: Record<string, Partial<Record<ReleaseFlavor, ReleaseAsset>>> = {};
  const conPlatforms: Record<string, Partial<Record<ReleaseFlavor, ReleaseAsset>>> = {};
  let gwDigest = "";
  let workerDigest = "";
  let conDigest = "";

  for (const p of platformPartials) {
    if (cliPlatforms[p.platform]) throw new Error(`Duplicate platform: ${p.platform}`);
    for (const f of p.flavors) availableFlavors.add(f);
    cliPlatforms[p.platform] = p.cli;
    if (p.gateway) {
      gwDigest = assertConsistentDigest("gateway", gwDigest, p.gateway.content_digest, p.platform);
      gwPlatforms[p.platform] = p.gateway.assets;
    }
    if (p.worker) {
      workerDigest = assertConsistentDigest(
        "worker",
        workerDigest,
        p.worker.content_digest,
        p.platform,
      );
      workerPlatforms[p.platform] = p.worker.assets;
    }
    if (p["console-api"]) {
      conDigest = assertConsistentDigest(
        "console-api",
        conDigest,
        p["console-api"].content_digest,
        p.platform,
      );
      conPlatforms[p.platform] = p["console-api"].assets;
    }
  }

  const flavorOrder: ReleaseFlavor[] = releaseFlavors.filter((f) => availableFlavors.has(f));
  const defaultFlavor: ReleaseFlavor = flavorOrder.includes("aot") ? "aot" : flavorOrder[0]!;
  for (const partial of platformPartials) {
    for (const flavor of flavorOrder) {
      const cliOnly =
        partial.platform === "darwin-arm64" &&
        !partial.gateway &&
        !partial.worker &&
        !partial["console-api"];
      if (
        !partial.cli[flavor] ||
        (!cliOnly &&
          (!partial.gateway?.assets[flavor] ||
            !partial.worker?.assets[flavor] ||
            !partial["console-api"]?.assets[flavor]))
      ) {
        throw new Error(`Incomplete release for ${partial.platform} (${flavor})`);
      }
    }
  }
  const commit = await gitCommitSha();
  const isPrerelease = params.version.includes("-");

  const manifest = parseReleaseManifest({
    manifest_version: 1,
    version: params.version,
    channel: isPrerelease ? "prerelease" : "stable",
    published_at: new Date().toISOString(),
    git_commit: commit,
    bun_version: Bun.version,
    default_flavor: defaultFlavor,
    available_flavors: flavorOrder,
    cli_min_version: "0.1.0",
    config_schema_version: 1,
    schemas: {
      gateway: {
        version: SCHEMA_VERSION,
        min_compatible_app_schema: SCHEMA_VERSION,
        requires_stop_write: true,
        migrations_since_previous: [],
      },
      console: {
        version: CONSOLE_SCHEMA_VERSION,
        min_compatible_app_schema: CONSOLE_SCHEMA_VERSION,
        requires_stop_write: false,
        migrations_since_previous: [],
      },
    },
    contracts: {
      gateway_console_api_version: GATEWAY_CONSOLE_CONTRACT_REVISION,
    },
    components: {
      gateway: {
        content_digest: gwDigest,
        changelog: "Gateway release update",
        platforms: gwPlatforms,
      },
      worker: {
        content_digest: workerDigest,
        changelog: "Worker release update",
        platforms: workerPlatforms,
      },
      "console-api": {
        content_digest: conDigest,
        changelog: "Console API release update",
        platforms: conPlatforms,
      },
      "front-admin": {
        content_digest: frontendPartial["front-admin"].content_digest,
        changelog: "Admin portal release update",
        asset: frontendPartial["front-admin"].asset,
        sha256: frontendPartial["front-admin"].sha256,
        bytes: frontendPartial["front-admin"].bytes,
      },
      "front-client": {
        content_digest: frontendPartial["front-client"].content_digest,
        changelog: "Client portal release update",
        asset: frontendPartial["front-client"].asset,
        sha256: frontendPartial["front-client"].sha256,
        bytes: frontendPartial["front-client"].bytes,
      },
      cli: {
        platforms: cliPlatforms,
      },
    },
    config_changes: {
      added: [],
      deprecated: [],
      breaking: [],
    },
    signing: {
      algorithm: "ed25519",
      key_id: params.keyId,
    },
  });

  const manifestPath = join(params.outDir, "manifest.json");
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const assets: ReleaseAsset[] = [
    manifest.components["front-admin"],
    manifest.components["front-client"],
  ];
  for (const component of ["gateway", "worker", "console-api", "cli"] as const) {
    for (const variants of Object.values(manifest.components[component].platforms)) {
      if (variants) for (const asset of Object.values(variants)) if (asset) assets.push(asset);
    }
  }
  const checksumEntries = [{ filename: "manifest.json", sha256: sha256Bytes(manifestText) }];
  for (const asset of assets) {
    const source = inputs.get(asset.asset);
    if (!source) throw new Error(`Missing or duplicated release asset: ${asset.asset}`);
    inputs.delete(asset.asset);
    const destination = join(params.outDir, asset.asset);
    if (resolve(source) !== resolve(destination)) await copyFile(source, destination);
    const actual = await sha256File(destination);
    if (actual.bytes !== asset.bytes || actual.sha256 !== asset.sha256)
      throw new Error(`Release asset checksum or size mismatch: ${asset.asset}`);
    checksumEntries.push({ filename: asset.asset, sha256: actual.sha256 });
  }
  await writeFile(manifestPath, manifestText);
  const checksumsText = formatChecksums(checksumEntries);
  const checksumsPath = join(params.outDir, "checksums.txt");
  await writeFile(checksumsPath, checksumsText);

  const trimmedKey = params.privateKeyPem?.trim();
  if (params.requireSignature && !trimmedKey) {
    throw new Error(
      "Release signing private key is required (--require-signature); set STG_RELEASE_SIGNING_PRIVATE_KEY_PEM or pass --sign-key-file",
    );
  }
  if (trimmedKey) {
    const sig = signChecksums(checksumsText, trimmedKey, params.keyId);
    await writeFile(join(params.outDir, "checksums.sig"), sig);
  }

  for (const name of await Array.fromAsync(
    new Bun.Glob("partial-*.json").scan({ cwd: params.outDir }),
  )) {
    await rm(join(params.outDir, name), { force: true });
  }

  return manifest;
}

export function parseValidatedPlatform(raw: string | undefined): ReleasePlatform {
  if (!raw) return detectHostPlatform();
  if (!(releasePlatforms as readonly string[]).includes(raw)) {
    throw new Error(`Unsupported --platform '${raw}' (expected: ${releasePlatforms.join(", ")})`);
  }
  return raw as ReleasePlatform;
}

export function parseValidatedFlavors(raw: string | undefined): ReleaseFlavor[] {
  const items = (raw ?? "aot,standard")
    .split(",")
    .map((f) => f.trim())
    .filter(Boolean);
  if (items.length === 0) {
    throw new Error(`--flavors must specify at least one flavor (${releaseFlavors.join(", ")})`);
  }
  const unique: ReleaseFlavor[] = [];
  for (const item of items) {
    if (!(releaseFlavors as readonly string[]).includes(item)) {
      throw new Error(`Unsupported flavor '${item}' (expected: ${releaseFlavors.join(", ")})`);
    }
    if (!unique.includes(item as ReleaseFlavor)) {
      unique.push(item as ReleaseFlavor);
    }
  }
  return unique;
}

async function resolveEmbeddedPublicKeyPem(
  publicKeyFile: string | undefined,
  privateKeyPem: string | undefined,
): Promise<string | undefined> {
  const explicitRaw = publicKeyFile
    ? await readFile(publicKeyFile, "utf8")
    : process.env.STG_RELEASE_PUBLIC_KEY_PEM;
  const trimmedExplicit = explicitRaw?.trim();
  if (trimmedExplicit) {
    return trimmedExplicit.includes("\\n")
      ? trimmedExplicit.replaceAll("\\n", "\n")
      : trimmedExplicit;
  }
  if (privateKeyPem) {
    return createPublicKey(privateKeyPem).export({ type: "spki", format: "pem" }).toString();
  }
  return undefined;
}

async function main(): Promise<void> {
  const argv = Bun.argv.slice(2);
  const version = normalizeVersion(
    parseArgValue(argv, "--version") ?? process.env.RELEASE_VERSION ?? "0.1.0",
  );
  const outDir = resolve(parseArgValue(argv, "--outdir") ?? "dist/release");
  const keyId =
    parseArgValue(argv, "--key-id") ?? process.env.STG_RELEASE_KEY_ID ?? "stg-release-2026-01";
  const signKeyFile = parseArgValue(argv, "--sign-key-file");
  const publicKeyFile = parseArgValue(argv, "--public-key-file");
  const requireSignature = hasFlag(argv, "--require-signature");
  const rawPrivateKey = signKeyFile
    ? await readFile(signKeyFile, "utf8")
    : process.env.STG_RELEASE_SIGNING_PRIVATE_KEY_PEM;
  const privateKeyPem = rawPrivateKey?.trim() || undefined;
  const embeddedPublicKeyPem = await resolveEmbeddedPublicKeyPem(publicKeyFile, privateKeyPem);

  const assembleDirsRaw = parseArgValue(argv, "--assemble");
  if (assembleDirsRaw) {
    const inputDirs = assembleDirsRaw
      .split(",")
      .map((d) => resolve(d.trim()))
      .filter(Boolean);
    const manifest = await assembleRelease({
      version,
      outDir,
      inputDirs,
      keyId,
      ...(privateKeyPem ? { privateKeyPem } : {}),
      requireSignature,
    });
    console.log(
      JSON.stringify({
        assembled: true,
        version: manifest.version,
        default_flavor: manifest.default_flavor,
        available_flavors: manifest.available_flavors,
        signed: Boolean(privateKeyPem),
        outdir: outDir,
      }),
    );
    return;
  }

  if (hasFlag(argv, "--only-frontends")) {
    const frontends = await buildFrontends(outDir);
    console.log(JSON.stringify({ built: "frontends", ...frontends }));
    return;
  }

  const platform = parseValidatedPlatform(parseArgValue(argv, "--platform"));
  const rawFlavors = parseValidatedFlavors(parseArgValue(argv, "--flavors"));
  const onlyCli = hasFlag(argv, "--only-cli");
  const skipFrontends = hasFlag(argv, "--skip-frontends") || onlyCli;
  const skipAssemble = hasFlag(argv, "--no-assemble") || onlyCli;

  const platformPartial = await buildPlatformArtifacts({
    version,
    platform,
    flavors: rawFlavors,
    outDir,
    onlyCli,
    ...(embeddedPublicKeyPem ? { embeddedPublicKeyPem, embeddedKeyId: keyId } : {}),
  });

  if (!skipFrontends) {
    await buildFrontends(outDir);
  }

  if (!skipAssemble && !skipFrontends) {
    const manifest = await assembleRelease({
      version,
      outDir,
      inputDirs: [outDir],
      keyId,
      ...(privateKeyPem ? { privateKeyPem } : {}),
      requireSignature,
    });
    console.log(
      JSON.stringify({
        built: true,
        version: manifest.version,
        platform,
        default_flavor: manifest.default_flavor,
        available_flavors: manifest.available_flavors,
        signed: Boolean(privateKeyPem),
        embeddedPublicKey: Boolean(embeddedPublicKeyPem),
        outdir: outDir,
      }),
    );
    return;
  }

  console.log(
    JSON.stringify({
      built: "platform-partial",
      version,
      platform: platformPartial.platform,
      flavors: platformPartial.flavors,
      onlyCli,
      embeddedPublicKey: Boolean(embeddedPublicKeyPem),
      outdir: outDir,
    }),
  );
}

if (import.meta.main) {
  await main();
}
