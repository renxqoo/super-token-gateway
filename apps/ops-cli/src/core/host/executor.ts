import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { networkError, validationError } from "../errors.ts";

export type ExecOptions = {
  cwd?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  stdin?: string;
};

export type ExecResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type HttpProbeResult = {
  ok: boolean;
  status: number;
  body: string;
  latencyMs: number;
  error?: string;
};

export interface HostExecutor {
  readonly kind: "local" | "ssh";
  readonly target: string;
  exec(command: string, args: readonly string[], options?: ExecOptions): Promise<ExecResult>;
  exists(path: string): Promise<boolean>;
  readFile(path: string): Promise<string>;
  writeFileAtomic(path: string, content: string | Uint8Array, mode?: number): Promise<void>;
  mkdir(path: string, mode?: number): Promise<void>;
  remove(path: string): Promise<void>;
  symlinkAtomic(target: string, linkPath: string): Promise<void>;
  uploadFile(localPath: string, remotePath: string): Promise<void>;
  probeHttp(
    url: string,
    options?: { method?: string; headers?: Record<string, string>; timeoutMs?: number },
  ): Promise<HttpProbeResult>;
  probeTcp(host: string, port: number, timeoutMs?: number): Promise<boolean>;
}

function shellQuote(arg: string): string {
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

export function createLocalHostExecutor(): HostExecutor {
  return {
    kind: "local",
    target: "localhost",
    async exec(command, args, options) {
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined) env[k] = v;
      }
      if (options?.env) {
        for (const [k, v] of Object.entries(options.env)) {
          if (v === undefined) delete env[k];
          else env[k] = v;
        }
      }
      const proc = Bun.spawn([command, ...args], {
        ...(options?.cwd ? { cwd: options.cwd } : {}),
        env,
        stdout: "pipe",
        stderr: "pipe",
        ...(options?.stdin !== undefined ? { stdin: Buffer.from(options.stdin, "utf8") } : {}),
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (options?.timeoutMs) {
        timer = setTimeout(() => proc.kill("SIGTERM"), options.timeoutMs);
      }
      try {
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return { exitCode, stdout, stderr };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    async exists(path) {
      return existsSync(path);
    },
    async readFile(path) {
      return readFile(path, "utf8");
    },
    async writeFileAtomic(path, content, mode = 0o644) {
      const dir = dirname(path);
      await mkdir(dir, { recursive: true });
      const tmp = join(dir, `.stg-tmp-${process.pid}-${crypto.randomUUID()}`);
      try {
        await writeFile(tmp, content, { mode });
        await chmod(tmp, mode);
        await rename(tmp, path);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
    },
    async mkdir(path, mode) {
      await mkdir(path, { recursive: true, ...(mode !== undefined ? { mode } : {}) });
      if (mode !== undefined) {
        await chmod(path, mode).catch(() => undefined);
      }
    },
    async remove(path) {
      await rm(path, { recursive: true, force: true });
    },
    async symlinkAtomic(target, linkPath) {
      const dir = dirname(linkPath);
      await mkdir(dir, { recursive: true });
      const tmpLink = join(dir, `.stg-link-${process.pid}-${crypto.randomUUID()}`);
      try {
        await symlink(target, tmpLink);
        await rename(tmpLink, linkPath);
      } catch (error) {
        await unlink(tmpLink).catch(() => undefined);
        throw error;
      }
    },
    async uploadFile(localPath, remotePath) {
      if (localPath === remotePath) return;
      const bytes = await readFile(localPath);
      const info = await stat(localPath);
      await this.writeFileAtomic(remotePath, bytes, info.mode & 0o777);
    },
    async probeHttp(url, options) {
      const started = performance.now();
      try {
        const res = await fetch(url, {
          method: options?.method ?? "GET",
          ...(options?.headers ? { headers: options.headers } : {}),
          signal: AbortSignal.timeout(options?.timeoutMs ?? 5_000),
        });
        const body = await res.text();
        return {
          ok: res.ok,
          status: res.status,
          body,
          latencyMs: Math.round(performance.now() - started),
        };
      } catch (error) {
        return {
          ok: false,
          status: 0,
          body: "",
          latencyMs: Math.round(performance.now() - started),
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
    probeTcp(hostAddr, port, timeoutMs = 1500) {
      return new Promise((resolveDone) => {
        const socket = createConnection({ host: hostAddr, port });
        const done = (open: boolean) => {
          socket.destroy();
          resolveDone(open);
        };
        socket.setTimeout(timeoutMs, () => done(false));
        socket.once("connect", () => done(true));
        socket.once("error", () => done(false));
      });
    },
  };
}

export type SshExecutorOptions = {
  host: string;
  user?: string;
  port?: number;
  identityFile?: string;
  sudo?: boolean;
};

export function validateSshHost(host: string): string {
  const trimmed = host.trim();
  if (!trimmed || trimmed.length > 255 || trimmed.startsWith("-") || /[\s"'`\\;\0]/.test(trimmed)) {
    throw validationError(
      "invalid_ssh_host",
      `Unsafe or invalid SSH host: "${host}"`,
      undefined,
      "host",
    );
  }
  const bare = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (bare.includes(":")) {
    if (!/^[0-9a-fA-F:]+$/.test(bare)) {
      throw validationError(
        "invalid_ssh_host",
        `Invalid IPv6 SSH host: "${host}"`,
        undefined,
        "host",
      );
    }
    return bare;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/.test(bare)) {
    throw validationError("invalid_ssh_host", `Invalid SSH hostname: "${host}"`, undefined, "host");
  }
  return bare;
}

export function validateSshUser(user: string): string {
  const trimmed = user.trim();
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/.test(trimmed)) {
    throw validationError(
      "invalid_ssh_user",
      `Unsafe or invalid SSH user: "${user}"`,
      undefined,
      "user",
    );
  }
  return trimmed;
}

export function validateSshIdentityFile(identityFile: string): string {
  if (!identityFile || identityFile.startsWith("-") || /[\r\n\0]/.test(identityFile)) {
    throw validationError(
      "invalid_ssh_identity",
      `Unsafe SSH identity file path: "${identityFile}"`,
      undefined,
      "identityFile",
    );
  }
  return identityFile;
}

export function createSshHostExecutor(ssh: SshExecutorOptions): HostExecutor {
  const safeHost = validateSshHost(ssh.host);
  const safeUser = ssh.user !== undefined ? validateSshUser(ssh.user) : undefined;
  const safeIdentity =
    ssh.identityFile !== undefined ? validateSshIdentityFile(ssh.identityFile) : undefined;
  if (ssh.port !== undefined && (!Number.isInteger(ssh.port) || ssh.port < 1 || ssh.port > 65535)) {
    throw validationError("invalid_ssh_port", `Invalid SSH port: ${ssh.port}`, undefined, "port");
  }
  const destination = safeUser ? `${safeUser}@${safeHost}` : safeHost;
  const scpHost = safeHost.includes(":") ? `[${safeHost}]` : safeHost;
  const scpDestination = safeUser ? `${safeUser}@${scpHost}` : scpHost;
  const baseArgs = [
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "ConnectTimeout=10",
    ...(ssh.port ? ["-p", String(ssh.port)] : []),
    ...(safeIdentity ? ["-i", safeIdentity] : []),
  ];
  const local = createLocalHostExecutor();

  async function runRemoteShell(script: string, options?: ExecOptions): Promise<ExecResult> {
    const cmd = ssh.sudo ? `sudo -n sh -c ${shellQuote(script)}` : script;
    return local.exec("ssh", [...baseArgs, "--", destination, cmd], options);
  }

  return {
    kind: "ssh",
    target: destination,
    async exec(command, args, options) {
      const envPrefix = options?.env
        ? Object.entries(options.env)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => {
              if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) {
                throw validationError("invalid_env_key", `Unsafe environment variable name: ${k}`);
              }
              return `${k}=${shellQuote(v!)}`;
            })
            .join(" ")
        : "";
      const cdPrefix = options?.cwd ? `cd ${shellQuote(options.cwd)} && ` : "";
      const joined = [command, ...args].map(shellQuote).join(" ");
      const script = `${cdPrefix}${envPrefix ? `${envPrefix} ` : ""}${joined}`;
      return runRemoteShell(script, options);
    },
    async exists(path) {
      const res = await runRemoteShell(`test -e ${shellQuote(path)}`);
      return res.exitCode === 0;
    },
    async readFile(path) {
      const res = await runRemoteShell(`cat ${shellQuote(path)}`);
      if (res.exitCode !== 0) {
        throw networkError(
          "ssh_read_failed",
          `Failed to read ${path} on ${destination}: ${res.stderr.trim()}`,
        );
      }
      return res.stdout;
    },
    async writeFileAtomic(path, content, mode = 0o644) {
      const dir = dirname(path);
      const tmp = `${path}.stg-tmp-${crypto.randomUUID()}`;
      const text = typeof content === "string" ? content : Buffer.from(content).toString("base64");
      const modeOctal = mode.toString(8).padStart(4, "0");
      const writeCmd =
        typeof content === "string"
          ? `mkdir -p ${shellQuote(dir)} && (umask 077 && cat > ${shellQuote(tmp)}) && chmod ${modeOctal} ${shellQuote(tmp)} && mv -f ${shellQuote(tmp)} ${shellQuote(path)} || { rm -f ${shellQuote(tmp)}; exit 1; }`
          : `mkdir -p ${shellQuote(dir)} && (umask 077 && base64 -d > ${shellQuote(tmp)}) && chmod ${modeOctal} ${shellQuote(tmp)} && mv -f ${shellQuote(tmp)} ${shellQuote(path)} || { rm -f ${shellQuote(tmp)}; exit 1; }`;
      const res = await runRemoteShell(writeCmd, { stdin: text });
      if (res.exitCode !== 0) {
        throw networkError(
          "ssh_write_failed",
          `Failed to write ${path} on ${destination}: ${res.stderr.trim()}`,
        );
      }
    },
    async mkdir(path, mode) {
      const modeCmd =
        mode !== undefined
          ? ` && chmod ${mode.toString(8).padStart(4, "0")} ${shellQuote(path)}`
          : "";
      const res = await runRemoteShell(`mkdir -p ${shellQuote(path)}${modeCmd}`);
      if (res.exitCode !== 0) {
        throw networkError(
          "ssh_mkdir_failed",
          `Failed to mkdir ${path} on ${destination}: ${res.stderr.trim()}`,
        );
      }
    },
    async remove(path) {
      const res = await runRemoteShell(`rm -rf ${shellQuote(path)}`);
      if (res.exitCode !== 0) {
        throw networkError(
          "ssh_remove_failed",
          `Failed to remove ${path} on ${destination}: ${res.stderr.trim()}`,
        );
      }
    },
    async symlinkAtomic(target, linkPath) {
      const dir = dirname(linkPath);
      const tmp = `${linkPath}.stg-link-${crypto.randomUUID()}`;
      const res = await runRemoteShell(
        `mkdir -p ${shellQuote(dir)} && ln -sfn ${shellQuote(target)} ${shellQuote(tmp)} && mv -Tf ${shellQuote(tmp)} ${shellQuote(linkPath)} || { rm -f ${shellQuote(tmp)}; exit 1; }`,
      );
      if (res.exitCode !== 0) {
        throw networkError(
          "ssh_symlink_failed",
          `Failed to update symlink ${linkPath}: ${res.stderr.trim()}`,
        );
      }
    },
    async uploadFile(localPath, remotePath) {
      const dir = dirname(remotePath);
      const tmp = `/tmp/stg-upload-${crypto.randomUUID()}`;
      const scpArgs = [
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "ConnectTimeout=10",
        ...(ssh.port ? ["-P", String(ssh.port)] : []),
        ...(safeIdentity ? ["-i", safeIdentity] : []),
        "--",
        localPath,
        `${scpDestination}:${tmp}`,
      ];
      const scpRes = await local.exec("scp", scpArgs, { timeoutMs: 300_000 });
      if (scpRes.exitCode !== 0) {
        throw networkError(
          "ssh_upload_failed",
          `Failed to upload ${localPath} to ${destination}:${remotePath}: ${scpRes.stderr.trim()}`,
        );
      }
      const moveRes = await runRemoteShell(
        `mkdir -p ${shellQuote(dir)} && mv -f ${shellQuote(tmp)} ${shellQuote(remotePath)}`,
      );
      if (moveRes.exitCode !== 0) {
        await runRemoteShell(`rm -f ${shellQuote(tmp)}`).catch(() => undefined);
        throw networkError(
          "ssh_upload_move_failed",
          `Failed to place uploaded file at ${remotePath}: ${moveRes.stderr.trim()}`,
        );
      }
    },
    async probeHttp(url, options) {
      const started = performance.now();
      const headerArgs = options?.headers
        ? Object.entries(options.headers).flatMap(([k, v]) => ["-H", `${k}: ${v}`])
        : [];
      const timeoutSec = Math.max(1, Math.ceil((options?.timeoutMs ?? 5_000) / 1000));
      const res = await this.exec("curl", [
        "-sS",
        "-m",
        String(timeoutSec),
        "-X",
        options?.method ?? "GET",
        ...headerArgs,
        "-w",
        "\n%{http_code}",
        url,
      ]);
      const latencyMs = Math.round(performance.now() - started);
      if (res.exitCode !== 0) {
        return {
          ok: false,
          status: 0,
          body: "",
          latencyMs,
          error: res.stderr.trim() || "curl failed",
        };
      }
      const idx = res.stdout.lastIndexOf("\n");
      const status = Number(idx >= 0 ? res.stdout.slice(idx + 1).trim() : res.stdout.trim());
      const body = idx >= 0 ? res.stdout.slice(0, idx) : "";
      return {
        ok: status >= 200 && status < 300,
        status: Number.isFinite(status) ? status : 0,
        body,
        latencyMs,
      };
    },
    async probeTcp(hostAddr, port, timeoutMs = 1500) {
      const safeTargetHost = validateSshHost(hostAddr);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
      const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000));
      const res = await runRemoteShell(
        `if command -v nc >/dev/null 2>&1; then nc -z -w ${timeoutSec} ${shellQuote(safeTargetHost)} ${port}; else timeout ${timeoutSec} bash -c ${shellQuote(`cat < /dev/null > /dev/tcp/${safeTargetHost}/${port}`)}; fi`,
        { timeoutMs: timeoutMs + 2_000 },
      );
      return res.exitCode === 0;
    },
  };
}
