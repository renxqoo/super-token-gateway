import { z } from "zod";
import type { StgConfig } from "../config/schema.ts";
import { internalError, validationError } from "../errors.ts";
import type { HostExecutor } from "../host/executor.ts";
import { commandExists, waitForHttpReady } from "../host/probe.ts";

export const serviceTargetSchema = z.enum(["all", "gateway", "worker", "console-api", "caddy"]);
export type ServiceTarget = z.output<typeof serviceTargetSchema>;

export type SystemdUnitStatus = {
  unit: string;
  activeState: string;
  subState: string;
  pid: number | null;
  startedAt: string | null;
};

export function unitsForConfig(config: StgConfig, target: ServiceTarget = "all"): string[] {
  const units: string[] = [];
  if ((target === "all" || target === "worker") && config.worker.enabled) {
    units.push("stg-worker.service");
  }
  if ((target === "all" || target === "gateway") && config.gateway.enabled) {
    for (let i = 1; i <= config.gateway.replicas; i++) {
      units.push(`stg-gateway@${i}.service`);
    }
  }
  if ((target === "all" || target === "console-api") && config.console.enabled) {
    for (let i = 1; i <= config.console.replicas; i++) {
      units.push(`stg-console-api@${i}.service`);
    }
  }
  if ((target === "all" || target === "caddy") && config.proxy.enabled) {
    units.push("caddy.service");
  }
  return units;
}

export async function ensureSystemUsers(host: HostExecutor, config: StgConfig): Promise<string[]> {
  const users: string[] = [];
  if (config.gateway.enabled) users.push("stg-gateway");
  if (config.worker.enabled) users.push("stg-worker");
  if (config.console.enabled) users.push("stg-console");
  const created: string[] = [];
  for (const user of users) {
    const check = await host.exec("id", ["-u", user]);
    if (check.exitCode === 0) continue;
    const add = await host.exec("useradd", [
      "--system",
      "--no-create-home",
      "--shell",
      "/usr/sbin/nologin",
      user,
    ]);
    if (add.exitCode === 0) created.push(user);
  }
  return created;
}

export async function daemonReload(host: HostExecutor): Promise<void> {
  if (!(await commandExists(host, "systemctl"))) return;
  const res = await host.exec("systemctl", ["daemon-reload"]);
  if (res.exitCode !== 0) {
    throw internalError(
      "systemd_reload_failed",
      `systemctl daemon-reload failed: ${res.stderr.trim()}`,
    );
  }
}

export async function enableUnits(host: HostExecutor, units: readonly string[]): Promise<void> {
  if (units.length === 0 || !(await commandExists(host, "systemctl"))) return;
  const res = await host.exec("systemctl", ["enable", ...units]);
  if (res.exitCode !== 0) {
    throw internalError("systemd_enable_failed", `systemctl enable failed: ${res.stderr.trim()}`);
  }
}

export async function disableUnits(host: HostExecutor, units: readonly string[]): Promise<void> {
  if (units.length === 0 || !(await commandExists(host, "systemctl"))) return;
  for (const unit of units) {
    const res = await host.exec("systemctl", ["disable", unit]);
    if (res.exitCode !== 0 && !/not found|no such file|does not exist/i.test(res.stderr)) {
      throw internalError(
        "systemd_disable_failed",
        `Failed to disable ${unit}: ${res.stderr.trim()}`,
      );
    }
  }
}

export async function startUnits(host: HostExecutor, units: readonly string[]): Promise<void> {
  if (units.length === 0 || !(await commandExists(host, "systemctl"))) return;
  for (const unit of units) {
    const res = await host.exec("systemctl", ["start", unit], { timeoutMs: 30_000 });
    if (res.exitCode !== 0) {
      throw internalError("systemd_start_failed", `Failed to start ${unit}: ${res.stderr.trim()}`);
    }
  }
}

export async function requireSystemd(host: HostExecutor): Promise<void> {
  if (!(await commandExists(host, "systemctl")))
    throw internalError("systemd_missing", "systemctl is required for service management");
}

export async function requireServiceManager(host: HostExecutor, config: StgConfig): Promise<void> {
  await requireSystemd(host);
  if (config.proxy.enabled && !(await commandExists(host, "caddy")))
    throw internalError("caddy_missing", "Caddy is required when proxy management is enabled");
}

export async function stopUnits(
  host: HostExecutor,
  units: readonly string[],
  options?: { ignoreMissing?: boolean },
): Promise<void> {
  if (units.length === 0) return;
  const ignoreMissing = options?.ignoreMissing ?? true;
  if (!(await commandExists(host, "systemctl"))) {
    if (ignoreMissing) return;
    throw internalError("systemd_missing", "Cannot stop services without systemctl");
  }
  for (const unit of [...units].reverse()) {
    const res = await host.exec("systemctl", ["stop", unit], { timeoutMs: 30_000 });
    if (res.exitCode !== 0) {
      if (ignoreMissing && /not loaded|not found|does not exist/i.test(res.stderr)) {
        continue;
      }
      throw internalError(
        "systemd_stop_failed",
        `Failed to stop ${unit}: ${res.stderr.trim() || `exit ${res.exitCode}`}`,
      );
    }
  }
}

export async function cleanupFailedStart(
  host: HostExecutor,
  units: readonly string[],
): Promise<string[]> {
  const failures: string[] = [];
  function report(reason: unknown) {
    failures.push(String(reason));
  }
  for (const unit of [...units].reverse()) {
    await stopUnits(host, [unit]).catch(report);
    await disableUnits(host, [unit]).catch(report);
  }
  return failures;
}

export async function restartUnits(host: HostExecutor, units: readonly string[]): Promise<void> {
  if (units.length === 0 || !(await commandExists(host, "systemctl"))) return;
  for (const unit of units) {
    const res = await host.exec("systemctl", ["restart", unit], { timeoutMs: 30_000 });
    if (res.exitCode !== 0) {
      throw internalError(
        "systemd_restart_failed",
        `Failed to restart ${unit}: ${res.stderr.trim()}`,
      );
    }
  }
}

export async function rollingRestartGateways(
  host: HostExecutor,
  config: StgConfig,
  timeoutMs = 30_000,
): Promise<void> {
  if (!config.gateway.enabled || !(await commandExists(host, "systemctl"))) return;
  for (let i = 0; i < config.gateway.replicas; i++) {
    const unit = `stg-gateway@${i + 1}.service`;
    const port = config.gateway.port + i * 2;
    const res = await host.exec("systemctl", ["restart", unit], { timeoutMs });
    if (res.exitCode !== 0) {
      throw internalError(
        "gateway_restart_failed",
        `Failed to restart ${unit}: ${res.stderr.trim()}`,
      );
    }
    const ready = await waitForHttpReady(host, `http://127.0.0.1:${port}/readyz`, { timeoutMs });
    if (!ready.ready) {
      throw internalError(
        "gateway_not_ready",
        `${unit} failed readiness probe on port ${port}: HTTP ${ready.status} ${ready.error ?? ready.body}`,
      );
    }
  }
}

export async function rollingRestartConsole(
  host: HostExecutor,
  config: StgConfig,
  timeoutMs = 30_000,
): Promise<void> {
  if (!config.console.enabled || !(await commandExists(host, "systemctl"))) return;
  for (let i = 0; i < config.console.replicas; i++) {
    const unit = `stg-console-api@${i + 1}.service`;
    const port = config.console.port + i * 2;
    const res = await host.exec("systemctl", ["restart", unit], { timeoutMs });
    if (res.exitCode !== 0) {
      throw internalError(
        "console_restart_failed",
        `Failed to restart ${unit}: ${res.stderr.trim()}`,
      );
    }
    const ready = await waitForHttpReady(host, `http://127.0.0.1:${port}/readyz`, { timeoutMs });
    if (!ready.ready) {
      throw internalError(
        "console_not_ready",
        `${unit} failed readiness probe on port ${port}: HTTP ${ready.status} ${ready.error ?? ready.body}`,
      );
    }
  }
}

export async function queryUnitStatus(
  host: HostExecutor,
  unit: string,
): Promise<SystemdUnitStatus> {
  if (!(await commandExists(host, "systemctl"))) {
    return { unit, activeState: "unknown", subState: "no-systemd", pid: null, startedAt: null };
  }
  const res = await host.exec("systemctl", [
    "show",
    unit,
    "--no-pager",
    "--property=ActiveState,SubState,MainPID,ExecMainStartTimestamp",
  ]);
  const map = new Map<string, string>();
  for (const line of res.stdout.split(/\r?\n/)) {
    const eq = line.indexOf("=");
    if (eq > 0) map.set(line.slice(0, eq), line.slice(eq + 1));
  }
  const pidNum = Number(map.get("MainPID") ?? 0);
  const ts = map.get("ExecMainStartTimestamp") ?? "";
  return {
    unit,
    activeState: map.get("ActiveState") ?? "unknown",
    subState: map.get("SubState") ?? "unknown",
    pid: pidNum > 0 ? pidNum : null,
    startedAt: ts.trim() || null,
  };
}

export async function readServiceLogs(params: {
  host: HostExecutor;
  config: StgConfig;
  service: ServiceTarget;
  lines: number;
  since?: string;
  level?: string;
}): Promise<{ units: string[]; entries: string[] }> {
  const units = unitsForConfig(params.config, params.service);
  if (units.length === 0) {
    throw validationError(
      "service_not_enabled",
      `No enabled systemd units match "${params.service}"`,
    );
  }
  if (!(await commandExists(params.host, "journalctl"))) {
    return { units, entries: ["journalctl is not available on this host"] };
  }
  const args = [
    "--no-pager",
    "-n",
    String(params.lines),
    ...units.flatMap((u) => ["-u", u]),
    ...(params.since ? ["--since", params.since] : []),
    ...(params.level ? ["-p", params.level] : []),
  ];
  const res = await params.host.exec("journalctl", args, { timeoutMs: 15_000 });
  const entries = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean);
  return { units, entries };
}
