import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createTarGz,
  detectHostPlatform,
  formatChecksums,
  parseReleaseManifest,
  sha256Bytes,
  sha256File,
  signChecksums,
  type ReleaseFlavor,
} from "../index.ts";

export async function buildSignedRelease(params: {
  root: string;
  version: string;
  gatewaySchema: number;
  consoleSchema: number;
  gatewayMinSchema?: number;
  consoleMinSchema?: number;
  cliMinVersion?: string;
  flavor?: ReleaseFlavor;
  keys: { publicKeyPem: string; privateKeyPem: string };
}): Promise<string> {
  const platform = detectHostPlatform();
  const flavor = params.flavor ?? "aot";
  const suffix = flavor === "aot" ? "" : `-${flavor}`;
  const out = join(
    params.root,
    `rel-${params.version}-${flavor}-${crypto.randomUUID().slice(0, 6)}`,
  );
  const stage = join(out, "_stage");
  await mkdir(out, { recursive: true });

  const gwDir = join(stage, "gateway");
  await mkdir(join(gwDir, "bin"), { recursive: true });
  await mkdir(join(gwDir, "native"), { recursive: true });
  await writeFile(join(gwDir, "bin", "stg-gateway"), `#!/bin/sh\necho gw-${params.version}\n`);
  await chmod(join(gwDir, "bin", "stg-gateway"), 0o755);
  await writeFile(join(gwDir, "native", "libstg_plugin_wasmtime.so"), "native-so");
  await writeFile(join(gwDir, "roles.sql"), "SELECT 1;");
  const gwAsset = `gateway-${platform}${suffix}.tar.gz`;
  const gwPack = await createTarGz(gwDir, join(out, gwAsset));

  const wkDir = join(stage, "worker");
  await mkdir(join(wkDir, "bin"), { recursive: true });
  await writeFile(join(wkDir, "bin", "stg-worker"), `#!/bin/sh\necho wk-${params.version}\n`);
  await chmod(join(wkDir, "bin", "stg-worker"), 0o755);
  const wkAsset = `worker-${platform}${suffix}.tar.gz`;
  const wkPack = await createTarGz(wkDir, join(out, wkAsset));

  const conDir = join(stage, "console-api");
  await mkdir(join(conDir, "bin"), { recursive: true });
  await writeFile(
    join(conDir, "bin", "stg-console-api"),
    `#!/bin/sh\necho con-${params.version}\n`,
  );
  await chmod(join(conDir, "bin", "stg-console-api"), 0o755);
  await writeFile(join(conDir, "console-roles.sql"), "SELECT 1;");
  const conAsset = `console-api-${platform}${suffix}.tar.gz`;
  const conPack = await createTarGz(conDir, join(out, conAsset));

  const faDir = join(stage, "front-admin");
  await mkdir(faDir, { recursive: true });
  await writeFile(join(faDir, "index.html"), `<h1>admin-${params.version}</h1>`);
  const faPack = await createTarGz(faDir, join(out, "front-admin.tar.gz"));

  const fcDir = join(stage, "front-client");
  await mkdir(fcDir, { recursive: true });
  await writeFile(join(fcDir, "index.html"), `<h1>client-${params.version}</h1>`);
  const fcPack = await createTarGz(fcDir, join(out, "front-client.tar.gz"));

  const cliAsset = `stg-${platform}${suffix}`;
  await writeFile(join(out, cliAsset), `#!/bin/sh\necho stg/${params.version}\n`);
  await chmod(join(out, cliAsset), 0o755);
  const cliPack = await sha256File(join(out, cliAsset));

  await rm(stage, { recursive: true, force: true });

  const manifest = parseReleaseManifest({
    manifest_version: 1,
    version: params.version,
    channel: "stable",
    published_at: "2026-12-15T00:00:00Z",
    git_commit: "1234567",
    bun_version: "1.5.0",
    default_flavor: flavor,
    available_flavors: [flavor],
    cli_min_version: params.cliMinVersion ?? "0.1.0",
    config_schema_version: 1,
    schemas: {
      gateway: {
        version: params.gatewaySchema,
        min_compatible_app_schema: params.gatewayMinSchema ?? params.gatewaySchema,
        requires_stop_write: true,
        migrations_since_previous: [],
      },
      console: {
        version: params.consoleSchema,
        min_compatible_app_schema: params.consoleMinSchema ?? params.consoleSchema,
        requires_stop_write: false,
        migrations_since_previous: [],
      },
    },
    contracts: { gateway_console_api_version: 1 },
    components: {
      gateway: {
        content_digest: `sha256:${sha256Bytes(`gw-${params.version}`)}`,
        changelog: "gw",
        platforms: {
          [platform]: { [flavor]: { asset: gwAsset, sha256: gwPack.sha256, bytes: gwPack.bytes } },
        },
      },
      worker: {
        content_digest: `sha256:${sha256Bytes(`wk-${params.version}`)}`,
        changelog: "wk",
        platforms: {
          [platform]: { [flavor]: { asset: wkAsset, sha256: wkPack.sha256, bytes: wkPack.bytes } },
        },
      },
      "console-api": {
        content_digest: `sha256:${sha256Bytes(`con-${params.version}`)}`,
        changelog: "con",
        platforms: {
          [platform]: {
            [flavor]: { asset: conAsset, sha256: conPack.sha256, bytes: conPack.bytes },
          },
        },
      },
      "front-admin": {
        content_digest: `sha256:${sha256Bytes(`fa-${params.version}`)}`,
        changelog: "fa",
        asset: "front-admin.tar.gz",
        sha256: faPack.sha256,
        bytes: faPack.bytes,
      },
      "front-client": {
        content_digest: `sha256:${sha256Bytes(`fc-${params.version}`)}`,
        changelog: "fc",
        asset: "front-client.tar.gz",
        sha256: fcPack.sha256,
        bytes: fcPack.bytes,
      },
      cli: {
        platforms: {
          [platform]: {
            [flavor]: { asset: cliAsset, sha256: cliPack.sha256, bytes: cliPack.bytes },
          },
        },
      },
    },
    config_changes: { added: [], deprecated: [], breaking: [] },
    signing: { algorithm: "ed25519", key_id: "stg-test-key" },
  });

  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  await writeFile(join(out, "manifest.json"), manifestText);
  const checksums = formatChecksums([
    { filename: "manifest.json", sha256: sha256Bytes(manifestText) },
    { filename: gwAsset, sha256: gwPack.sha256 },
    { filename: wkAsset, sha256: wkPack.sha256 },
    { filename: conAsset, sha256: conPack.sha256 },
    { filename: "front-admin.tar.gz", sha256: faPack.sha256 },
    { filename: "front-client.tar.gz", sha256: fcPack.sha256 },
    { filename: cliAsset, sha256: cliPack.sha256 },
  ]);
  await writeFile(join(out, "checksums.txt"), checksums);
  await writeFile(
    join(out, "checksums.sig"),
    signChecksums(checksums, params.keys.privateKeyPem, "stg-test-key"),
  );
  return out;
}
