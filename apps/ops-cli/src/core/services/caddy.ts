import { renderCaddyfile } from "../config/compiler.ts";
import type { StgConfig } from "../config/schema.ts";
import { internalError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";
import { commandExists } from "../host/probe.ts";
import type { StgPaths } from "../state/store.ts";

export async function validateCaddyfile(host: HostExecutor, caddyfilePath: string): Promise<void> {
  if (!(await commandExists(host, "caddy"))) return;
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
  if (!(await commandExists(host, "caddy"))) return;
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
  const content = renderCaddyfile(config, paths, enabled);
  await host.writeFileAtomic(paths.caddyConfigPath, content, 0o644);
  await reloadCaddy(host, paths.caddyConfigPath);
}
