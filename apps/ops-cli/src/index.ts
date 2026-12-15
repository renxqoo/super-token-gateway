export { createStgRuntime, normalizeStgArgv } from "./runtime.ts";
export {
  checkForwardSchemaCompatibility,
  checkRollbackSchemaCompatibility,
  detectHostPlatform,
  normalizeVersion,
  parseReleaseManifest,
  planComponentUpdates,
  releaseFlavors,
  releasePlatforms,
  resolveComponentAsset,
  resolveEffectiveFlavor,
  type ReleaseAsset,
  type ReleaseFlavor,
  type ReleaseManifest,
  type ReleasePlatform,
  type ServiceComponent,
} from "./core/release/manifest.ts";
export {
  assertSafeArchiveEntryPath,
  createTarGz,
  extractTarGzSafely,
  formatChecksums,
  generateEd25519KeyPair,
  sha256Bytes,
  sha256File,
  signChecksums,
  verifyAssetFile,
  verifyReleaseMetadataFiles,
} from "./core/release/signing.ts";
export { createDirectGitHubSource, createOfflineBundleSource } from "./core/release/sources.ts";
export { compileDesiredState, renderCaddyfile } from "./core/config/compiler.ts";
export { createDefaultConfig, stgConfigSchema } from "./core/config/schema.ts";
export {
  generateInitialSecrets,
  loadSecrets,
  saveSecrets,
  setSecretValue,
} from "./core/config/secrets.ts";
export {
  computeConfigDiff,
  saveConfig,
  setConfigKeyOnObject,
  validateConfigObject,
} from "./core/config/manager.ts";
export {
  createLocalHostExecutor,
  createSshHostExecutor,
  type HostExecutor,
} from "./core/host/executor.ts";
export { createDeploymentStore, resolveStgPaths } from "./core/state/store.ts";
