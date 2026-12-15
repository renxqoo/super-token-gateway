import { z } from "zod";
import { policyError, validationError } from "../errors.ts";

export const releaseFlavors = ["aot", "standard"] as const;
export type ReleaseFlavor = (typeof releaseFlavors)[number];

export const releasePlatforms = ["linux-amd64", "linux-arm64", "darwin-arm64"] as const;
export type ReleasePlatform = (typeof releasePlatforms)[number];

export const serviceComponents = [
  "gateway",
  "worker",
  "console-api",
  "front-admin",
  "front-client",
] as const;
export type ServiceComponent = (typeof serviceComponents)[number];

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const safeAssetNameSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

export const releaseAssetSchema = z.strictObject({
  asset: safeAssetNameSchema,
  sha256: sha256Schema,
  bytes: z.number().int().nonnegative(),
});
export type ReleaseAsset = z.output<typeof releaseAssetSchema>;

const flavorAssetMapSchema = z
  .strictObject({
    aot: releaseAssetSchema.optional(),
    standard: releaseAssetSchema.optional(),
  })
  .refine((entry) => Boolean(entry.aot || entry.standard), {
    message: "Platform entry must define at least one build flavor",
  });

const platformAssetMapSchema = z
  .strictObject({
    "linux-amd64": flavorAssetMapSchema.optional(),
    "linux-arm64": flavorAssetMapSchema.optional(),
    "darwin-arm64": flavorAssetMapSchema.optional(),
  })
  .refine(
    (entry) => Boolean(entry["linux-amd64"] || entry["linux-arm64"] || entry["darwin-arm64"]),
    {
      message: "Component must publish at least one platform asset",
    },
  );

const platformComponentSchema = z.strictObject({
  content_digest: digestSchema,
  changelog: z.string(),
  platforms: platformAssetMapSchema,
});

const staticComponentSchema = z.strictObject({
  content_digest: digestSchema,
  changelog: z.string(),
  asset: safeAssetNameSchema,
  sha256: sha256Schema,
  bytes: z.number().int().nonnegative(),
});

const cliComponentSchema = z.strictObject({
  platforms: platformAssetMapSchema,
});

const migrationItemSchema = z.strictObject({
  version: z.number().int().positive(),
  summary: z.string().min(1),
  breaking: z.boolean().default(false),
});

const schemaBlockSchema = z
  .strictObject({
    version: z.number().int().positive(),
    min_compatible_app_schema: z.number().int().positive(),
    requires_stop_write: z.boolean().default(false),
    migrations_since_previous: z.array(migrationItemSchema).default([]),
  })
  .refine((block) => block.min_compatible_app_schema <= block.version, {
    message: "min_compatible_app_schema cannot exceed schema version",
  });

export const releaseManifestSchema = z.strictObject({
  manifest_version: z.literal(1),
  version: z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/),
  channel: z.enum(["stable", "prerelease"]).default("stable"),
  published_at: z.string().min(1),
  git_commit: z.string().regex(/^[a-f0-9]{7,40}$/),
  bun_version: z.string().min(1),
  default_flavor: z.enum(releaseFlavors).default("aot"),
  available_flavors: z.array(z.enum(releaseFlavors)).min(1),
  cli_min_version: z.string().min(1),
  config_schema_version: z.number().int().positive(),
  schemas: z.strictObject({
    gateway: schemaBlockSchema,
    console: schemaBlockSchema,
  }),
  contracts: z.strictObject({
    gateway_console_api_version: z.number().int().positive(),
  }),
  components: z.strictObject({
    gateway: platformComponentSchema,
    worker: platformComponentSchema,
    "console-api": platformComponentSchema,
    "front-admin": staticComponentSchema,
    "front-client": staticComponentSchema,
    cli: cliComponentSchema,
  }),
  config_changes: z.strictObject({
    added: z.array(z.string()).default([]),
    deprecated: z.array(z.string()).default([]),
    breaking: z.array(z.string()).default([]),
  }),
  signing: z.strictObject({
    algorithm: z.literal("ed25519"),
    key_id: z.string().min(1),
  }),
});

export type ReleaseManifest = z.output<typeof releaseManifestSchema>;

export function parseReleaseManifest(raw: unknown): ReleaseManifest {
  const parsed = releaseManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw validationError(
      "invalid_manifest",
      `Invalid release manifest: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  }
  const manifest = parsed.data;
  if (new Set(manifest.available_flavors).size !== manifest.available_flavors.length) {
    throw validationError(
      "invalid_manifest",
      "Manifest available_flavors cannot contain duplicate entries",
    );
  }
  if (!manifest.available_flavors.includes(manifest.default_flavor)) {
    throw validationError(
      "invalid_manifest",
      `Manifest default_flavor "${manifest.default_flavor}" is not listed in available_flavors`,
    );
  }
  return manifest;
}

export function checkManifestRuntimeCompatibility(
  manifest: ReleaseManifest,
  context: {
    cliVersion: string;
    configSchemaVersion: number;
    peerGatewayConsoleApiVersion?: number;
  },
): void {
  if (compareVersions(context.cliVersion, manifest.cli_min_version) < 0) {
    throw policyError(
      "cli_upgrade_required",
      `Release v${manifest.version} requires stg >= v${manifest.cli_min_version} (current: v${normalizeVersion(context.cliVersion)})`,
      "Run `stg self update` first before upgrading cluster services",
    );
  }
  if (manifest.config_schema_version !== context.configSchemaVersion) {
    throw policyError(
      "config_schema_incompatible",
      `Release v${manifest.version} requires config schema v${manifest.config_schema_version} (current config.yaml is v${context.configSchemaVersion})`,
    );
  }
  if (
    context.peerGatewayConsoleApiVersion !== undefined &&
    manifest.contracts.gateway_console_api_version !== context.peerGatewayConsoleApiVersion
  ) {
    throw policyError(
      "component_contract_incompatible",
      `Release v${manifest.version} gateway/console API contract v${manifest.contracts.gateway_console_api_version} is incompatible with peer component contract v${context.peerGatewayConsoleApiVersion}`,
      "Run a full `stg update` to upgrade Gateway and Console API together",
    );
  }
}

export function detectHostPlatform(
  platform: string = process.platform,
  arch: string = process.arch,
): ReleasePlatform {
  if (platform === "linux" && arch === "x64") return "linux-amd64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  throw validationError(
    "unsupported_platform",
    `Unsupported platform/arch: ${platform}/${arch}`,
    "Supported targets are linux-amd64, linux-arm64, and darwin-arm64",
  );
}

export function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/, "");
}

export function tagForVersion(version: string): string {
  return `v${normalizeVersion(version)}`;
}

export function compareVersions(a: string, b: string): number {
  return Bun.semver.order(normalizeVersion(a), normalizeVersion(b));
}

export function resolveEffectiveFlavor(
  manifest: ReleaseManifest,
  requested?: ReleaseFlavor,
): ReleaseFlavor {
  const chosen = requested ?? manifest.default_flavor;
  if (!manifest.available_flavors.includes(chosen)) {
    throw policyError(
      "flavor_unavailable",
      `Release v${manifest.version} does not publish flavor "${chosen}" (available: ${manifest.available_flavors.join(", ")})`,
      `Use one of: ${manifest.available_flavors.join(", ")}`,
    );
  }
  return chosen;
}

export function resolveComponentAsset(
  manifest: ReleaseManifest,
  component: ServiceComponent,
  platform: ReleasePlatform,
  flavor: ReleaseFlavor,
): ReleaseAsset {
  if (component === "front-admin" || component === "front-client") {
    const entry = manifest.components[component];
    return {
      asset: entry.asset,
      sha256: entry.sha256,
      bytes: entry.bytes,
    };
  }
  const byPlatform = manifest.components[component].platforms[platform];
  const asset = byPlatform?.[flavor];
  if (!asset) {
    throw policyError(
      "asset_unavailable",
      `Component "${component}" has no asset for ${platform} (${flavor}) in v${manifest.version}`,
    );
  }
  return asset;
}

export function resolveCliAsset(
  manifest: ReleaseManifest,
  platform: ReleasePlatform,
  flavor: ReleaseFlavor,
): ReleaseAsset {
  const byPlatform = manifest.components.cli.platforms[platform];
  const asset = byPlatform?.[flavor];
  if (!asset) {
    throw policyError(
      "asset_unavailable",
      `CLI has no asset for ${platform} (${flavor}) in v${manifest.version}`,
    );
  }
  return asset;
}

export type SchemaCompatibilityResult = {
  compatible: boolean;
  requiresMigration: boolean;
  requiresStopWrite: boolean;
  gatewayDelta: number;
  consoleDelta: number;
  reason?: string;
};

export function checkForwardSchemaCompatibility(
  current: { gatewaySchema: number; consoleSchema: number },
  target: ReleaseManifest,
  options: { includeGateway: boolean; includeConsole: boolean },
): SchemaCompatibilityResult {
  const gatewayTarget = target.schemas.gateway.version;
  const consoleTarget = target.schemas.console.version;
  if (options.includeGateway && current.gatewaySchema > gatewayTarget) {
    return {
      compatible: false,
      requiresMigration: false,
      requiresStopWrite: false,
      gatewayDelta: gatewayTarget - current.gatewaySchema,
      consoleDelta: consoleTarget - current.consoleSchema,
      reason: `Ledger DB schema (${current.gatewaySchema}) is newer than target v${target.version} (${gatewayTarget})`,
    };
  }
  if (options.includeConsole && current.consoleSchema > consoleTarget) {
    return {
      compatible: false,
      requiresMigration: false,
      requiresStopWrite: false,
      gatewayDelta: gatewayTarget - current.gatewaySchema,
      consoleDelta: consoleTarget - current.consoleSchema,
      reason: `Console DB schema (${current.consoleSchema}) is newer than target v${target.version} (${consoleTarget})`,
    };
  }
  const gatewayNeedsMigration = options.includeGateway && current.gatewaySchema < gatewayTarget;
  const consoleNeedsMigration = options.includeConsole && current.consoleSchema < consoleTarget;
  const requiresMigration = gatewayNeedsMigration || consoleNeedsMigration;
  const requiresStopWrite =
    (gatewayNeedsMigration && target.schemas.gateway.requires_stop_write) ||
    (consoleNeedsMigration && target.schemas.console.requires_stop_write);
  return {
    compatible: true,
    requiresMigration,
    requiresStopWrite,
    gatewayDelta: gatewayNeedsMigration
      ? target.schemas.gateway.migrations_since_previous.length || 1
      : 0,
    consoleDelta: consoleNeedsMigration
      ? target.schemas.console.migrations_since_previous.length || 1
      : 0,
  };
}

export function checkRollbackSchemaCompatibility(
  liveDb: { gatewaySchema: number; consoleSchema: number },
  target: ReleaseManifest,
  options: { includeGateway: boolean; includeConsole: boolean },
): { compatible: boolean; reason?: string } {
  if (options.includeGateway) {
    const gw = target.schemas.gateway;
    if (liveDb.gatewaySchema < gw.min_compatible_app_schema || liveDb.gatewaySchema > gw.version) {
      return {
        compatible: false,
        reason: `Live Gateway DB schema ${liveDb.gatewaySchema} is incompatible with v${target.version} (supported: ${gw.min_compatible_app_schema}..${gw.version}); ledger schema cannot be downgraded automatically`,
      };
    }
  }
  if (options.includeConsole) {
    const con = target.schemas.console;
    if (
      liveDb.consoleSchema < con.min_compatible_app_schema ||
      liveDb.consoleSchema > con.version
    ) {
      return {
        compatible: false,
        reason: `Live Console DB schema ${liveDb.consoleSchema} is incompatible with v${target.version} (supported: ${con.min_compatible_app_schema}..${con.version})`,
      };
    }
  }
  return { compatible: true };
}

export type ComponentDiffItem = {
  component: ServiceComponent;
  changed: boolean;
  changelog: string;
  asset: ReleaseAsset;
  previousDigest?: string;
  targetDigest: string;
};

export function planComponentUpdates(params: {
  manifest: ReleaseManifest;
  platform: ReleasePlatform;
  flavor: ReleaseFlavor;
  enabledComponents: readonly ServiceComponent[];
  installedDigests: Partial<Record<ServiceComponent, string>>;
  installedFlavors?: Partial<Record<ServiceComponent, ReleaseFlavor>>;
  installedFlavor?: ReleaseFlavor;
  onlyComponent?: ServiceComponent;
}): { items: ComponentDiffItem[]; totalDownloadBytes: number } {
  const targetList = params.onlyComponent ? [params.onlyComponent] : [...params.enabledComponents];
  const items: ComponentDiffItem[] = [];
  let totalDownloadBytes = 0;

  for (const component of targetList) {
    const asset = resolveComponentAsset(params.manifest, component, params.platform, params.flavor);
    const targetDigest = params.manifest.components[component].content_digest;
    const previousDigest = params.installedDigests[component];
    const previousFlavor = params.installedFlavors?.[component] ?? params.installedFlavor;
    const isBinary = component !== "front-admin" && component !== "front-client";
    const componentFlavorChanged =
      isBinary && previousFlavor !== undefined && previousFlavor !== params.flavor;
    const changed =
      previousDigest !== targetDigest || componentFlavorChanged || previousDigest === undefined;
    if (changed) totalDownloadBytes += asset.bytes;
    items.push({
      component,
      changed,
      changelog: params.manifest.components[component].changelog,
      asset,
      ...(previousDigest !== undefined ? { previousDigest } : {}),
      targetDigest,
    });
  }

  return { items, totalDownloadBytes };
}
