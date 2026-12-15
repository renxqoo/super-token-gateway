import { join } from "node:path";
import { loadAppliedConfig } from "../config/manager.ts";
import { renderCaddyfile } from "../config/compiler.ts";
import type { StgConfig } from "../config/schema.ts";
import { internalError, policyError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";
import { commandExists } from "../host/probe.ts";
import type { StgPaths } from "../state/store.ts";

export async function ownsCaddyfile(host: HostExecutor, paths: StgPaths): Promise<boolean> {
  if (!(await host.exists(paths.caddyConfigPath))) return false;
  const applied = await loadAppliedConfig(paths.etcDir);
  if (!applied?.proxy.enabled) return false;
  const rendered = join(paths.etcDir, "rendered", "Caddyfile");
  const live = await host.readFile(paths.caddyConfigPath);
  return (
    ((await host.exists(rendered)) && live === (await host.readFile(rendered))) ||
    live === renderCaddyfile(applied, paths, true)
  );
}

export async function assertManagedCaddyfile(host: HostExecutor, paths: StgPaths): Promise<void> {
  if ((await host.exists(paths.caddyConfigPath)) && !(await ownsCaddyfile(host, paths))) {
    throw policyError(
      "caddy_config_unmanaged",
      `Refusing to replace unmanaged Caddyfile at ${paths.caddyConfigPath}`,
      "Back up and move the existing Caddyfile or disable STG proxy management",
    );
  }
}

export async function validateCaddyfile(host: HostExecutor, caddyfilePath: string): Promise<void> {
  if (!(await commandExists(host, "caddy")))
    throw internalError("caddy_missing", "Caddy is required when proxy management is enabled");
  const res = await host.exec("caddy", [
    "validate",
    "--config",
    caddyfilePath,
    "--adapter",
    "caddyfile",
  ]);
  if (res.exitCode !== 0) {
    throw internalError(
      "caddy_validate_failed",
      `Caddyfile validation failed: ${res.stderr.trim() || res.stdout.trim()}`,
    );
  }
}

export async function reloadCaddy(host: HostExecutor, caddyfilePath: string): Promise<void> {
  await validateCaddyfile(host, caddyfilePath);
  if (await commandExists(host, "systemctl")) {
    const active = await host.exec("systemctl", ["is-active", "caddy.service"]);
    if (active.exitCode === 0) {
      const reload = await host.exec("systemctl", ["reload", "caddy.service"]);
      if (reload.exitCode === 0) return;
    } else {
      const start = await host.exec("systemctl", ["start", "caddy.service"]);
      if (start.exitCode === 0) return;
    }
  }
  const direct = await host.exec("caddy", [
    "reload",
    "--config",
    caddyfilePath,
    "--adapter",
    "caddyfile",
  ]);
  if (direct.exitCode !== 0) {
    throw internalError("caddy_reload_failed", `Failed to reload Caddy: ${direct.stderr.trim()}`);
  }
}

export async function setCaddyMaintenanceMode(
  host: HostExecutor,
  config: StgConfig,
  paths: StgPaths,
  enabled: boolean,
): Promise<void> {
  if (!config.proxy.enabled) return;
  await assertManagedCaddyfile(host, paths);
  const previous = (await host.exists(paths.caddyConfigPath))
    ? await host.readFile(paths.caddyConfigPath)
    : null;
  const content = renderCaddyfile(config, paths, enabled);
  await host.writeFileAtomic(paths.caddyConfigPath, content, 0o644);
  try {
    await reloadCaddy(host, paths.caddyConfigPath);
  } catch (error) {
    if (previous !== null) await host.writeFileAtomic(paths.caddyConfigPath, previous, 0o644);
    else await host.remove(paths.caddyConfigPath);
    throw error;
  }
}
