import { cpus, freemem, totalmem } from "node:os";
import { networkError } from "../errors.ts";
import type { HostExecutor } from "./executor.ts";
import { detectHostPlatform, type ReleasePlatform } from "../release/manifest.ts";

export type HostEnvironmentSummary = {
  platform: ReleasePlatform;
  os: string;
  arch: string;
  cpuCount: number;
  totalMemoryMb: number;
  freeMemoryMb: number;
  hasSystemd: boolean;
  hasCaddy: boolean;
  hasPsql: boolean;
  hasPgDump: boolean;
  timezone: string;
};

export async function probeHostEnvironment(host: HostExecutor): Promise<HostEnvironmentSummary> {
  if (host.kind === "local") {
    const [hasSystemd, hasCaddy, hasPsql, hasPgDump] = await Promise.all([
      commandExists(host, "systemctl"),
      commandExists(host, "caddy"),
      commandExists(host, "psql"),
      commandExists(host, "pg_dump"),
    ]);
    return {
      platform: detectHostPlatform(),
      os: process.platform,
      arch: process.arch,
      cpuCount: cpus().length,
      totalMemoryMb: Math.round(totalmem() / (1024 * 1024)),
      freeMemoryMb: Math.round(freemem() / (1024 * 1024)),
      hasSystemd,
      hasCaddy,
      hasPsql,
      hasPgDump,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  }

  const res = await host.exec("sh", [
    "-c",
    "uname -s; uname -m; nproc 2>/dev/null || echo 1; awk '/MemTotal/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0; awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0; date +%Z",
  ]);
  if (res.exitCode !== 0) {
    throw networkError(
      "ssh_probe_failed",
      `Failed to probe remote host ${host.target}: ${res.stderr.trim() || `exit ${res.exitCode}`}`,
    );
  }
  const lines = res.stdout.trim().split(/\r?\n/);
  const rawOs = (lines[0] ?? "Linux").toLowerCase();
  const rawArch = (lines[1] ?? "x86_64").toLowerCase();
  const nodeArch = rawArch === "aarch64" || rawArch === "arm64" ? "arm64" : "x64";
  const [hasSystemd, hasCaddy, hasPsql, hasPgDump] = await Promise.all([
    commandExists(host, "systemctl"),
    commandExists(host, "caddy"),
    commandExists(host, "psql"),
    commandExists(host, "pg_dump"),
  ]);
  return {
    platform: detectHostPlatform(rawOs, nodeArch),
    os: rawOs,
    arch: nodeArch,
    cpuCount: Number(lines[2] ?? 1) || 1,
    totalMemoryMb: Number(lines[3] ?? 0) || 0,
    freeMemoryMb: Number(lines[4] ?? 0) || 0,
    hasSystemd,
    hasCaddy,
    hasPsql,
    hasPgDump,
    timezone: lines[5] ?? "UTC",
  };
}

export async function commandExists(host: HostExecutor, binary: string): Promise<boolean> {
  const res = await host.exec("sh", ["-c", `command -v ${binary} >/dev/null 2>&1`]);
  return res.exitCode === 0;
}

export function probeTcpPort(
  host: HostExecutor,
  hostAddr: string,
  port: number,
  timeoutMs = 1500,
): Promise<boolean> {
  return host.probeTcp(hostAddr, port, timeoutMs);
}

export async function waitForHttpReady(
  host: HostExecutor,
  url: string,
  options?: { timeoutMs?: number; intervalMs?: number },
): Promise<{ ready: boolean; status: number; body: string; error?: string }> {
  const deadline = Date.now() + (options?.timeoutMs ?? 30_000);
  const intervalMs = options?.intervalMs ?? 400;
  let lastStatus = 0;
  let lastBody = "";
  let lastError: string | undefined;
  while (Date.now() < deadline) {
    const probe = await host.probeHttp(url, { timeoutMs: 3_000 });
    lastStatus = probe.status;
    lastBody = probe.body;
    lastError = probe.error;
    if (probe.ok) {
      return { ready: true, status: probe.status, body: probe.body };
    }
    await Bun.sleep(intervalMs);
  }
  return {
    ready: false,
    status: lastStatus,
    body: lastBody,
    ...(lastError ? { error: lastError } : {}),
  };
}
