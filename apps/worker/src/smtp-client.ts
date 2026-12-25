import { createConnection, isIP, type Socket } from "node:net";
import { connect as connectTls, type ConnectionOptions, type TLSSocket } from "node:tls";
import type { MailJobTemplate } from "@gateway/db";
import { decryptWithKeyring, type EncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";

export type MailMessage = {
  readonly id: string;
  readonly to: string;
  readonly from: string;
  readonly subject: string;
  readonly text: string;
  readonly template: MailJobTemplate;
  readonly payload: Record<string, unknown>;
};

export type MailSender = (message: MailMessage) => Promise<void>;

export type SmtpConfig = {
  readonly enabled: boolean;
  readonly host: string;
  readonly port: number;
  readonly user: string | null;
  readonly pass: string | null;
  readonly from: string;
  readonly secure: boolean;
};

export type SmtpTlsOptions = {
  readonly ca?: string | Buffer | readonly (string | Buffer)[] | undefined;
};

const MAX_SMTP_LINE_BUFFER_BYTES = 65_536;
const SMTP_QUIT_WAIT_MS = 500;
const STARTTLS_CAPABILITY_RE = /^250[- ]STARTTLS\b/im;

function parseSettingScalar(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function normalizeHostLiteral(host: string): string {
  return host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
}

function isLoopbackHost(host: string): boolean {
  const normalized = normalizeHostLiteral(host);
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
}

function validateSmtpAddress(raw: string, field: "from" | "to"): string {
  if (/[\r\n\0]/.test(raw)) {
    throw new Error(`smtp_invalid_${field}_address`);
  }
  const addr = raw.trim();
  if (addr.length === 0 || addr.length > 254 || /[<> \t\r\n\0]/.test(addr) || !addr.includes("@")) {
    throw new Error(`smtp_invalid_${field}_address`);
  }
  const atIndex = addr.indexOf("@");
  if (atIndex <= 0 || atIndex !== addr.lastIndexOf("@") || atIndex === addr.length - 1) {
    throw new Error(`smtp_invalid_${field}_address`);
  }
  return addr;
}

function responseFinalLine(response: string): string {
  const lines = response.split("\r\n");
  return lines[lines.length - 1] ?? response;
}

export async function loadSmtpConfig(
  db: SQL,
  keyring: EncryptionKeyring | null | undefined,
): Promise<SmtpConfig | null> {
  const rows = await db<{ key: string; value: unknown }[]>`
    SELECT key, value
    FROM public.platform_settings
    WHERE key IN (
      'smtp_enabled',
      'smtp_host',
      'smtp_port',
      'smtp_user',
      'smtp_pass',
      'smtp_from',
      'smtp_secure'
    )
  `;
  const map = new Map(rows.map((r) => [r.key, parseSettingScalar(r.value)]));
  const envEnabled = process.env.SMTP_HOST?.trim() ? true : false;
  const rawEnabled = map.get("smtp_enabled");
  const enabled = typeof rawEnabled === "boolean" ? rawEnabled : envEnabled;
  const host =
    (typeof map.get("smtp_host") === "string" ? String(map.get("smtp_host")).trim() : "") ||
    process.env.SMTP_HOST?.trim() ||
    "";
  if (!enabled || !host) return null;
  const rawPort = map.get("smtp_port") ?? process.env.SMTP_PORT;
  const port = Number.isInteger(Number(rawPort)) && Number(rawPort) > 0 ? Number(rawPort) : 587;
  const user =
    (typeof map.get("smtp_user") === "string" ? String(map.get("smtp_user")).trim() : "") ||
    process.env.SMTP_USER?.trim() ||
    null;
  let pass: string | null =
    (typeof map.get("smtp_pass") === "string" ? String(map.get("smtp_pass")) : "") ||
    process.env.SMTP_PASS ||
    null;
  if (pass && pass.startsWith("v1:")) {
    if (!keyring) {
      pass = null;
    } else {
      try {
        pass = decryptWithKeyring(pass, keyring, "platform_setting:smtp_pass");
      } catch {
        pass = null;
      }
    }
  }
  const from =
    (typeof map.get("smtp_from") === "string" ? String(map.get("smtp_from")).trim() : "") ||
    process.env.SMTP_FROM?.trim() ||
    "noreply@supertokengateway.local";
  const rawSecure = map.get("smtp_secure");
  const secure = typeof rawSecure === "boolean" ? rawSecure : port === 465;
  return { enabled: true, host, port, user, pass, from, secure };
}

export async function sendViaSmtp(
  cfg: SmtpConfig,
  message: MailMessage,
  tlsOptions?: SmtpTlsOptions,
): Promise<void> {
  const fromAddr = validateSmtpAddress(message.from || cfg.from, "from");
  const toAddr = validateSmtpAddress(message.to, "to");
  const timeoutMs = 10_000;
  const normalizedHost = normalizeHostLiteral(cfg.host);
  const caOption: ConnectionOptions =
    tlsOptions?.ca !== undefined
      ? {
          ca: Array.isArray(tlsOptions.ca)
            ? [...tlsOptions.ca]
            : (tlsOptions.ca as string | Buffer),
        }
      : {};
  const directTlsOptions: ConnectionOptions = {
    host: cfg.host,
    port: cfg.port,
    ...(isIP(normalizedHost) === 0 ? { servername: cfg.host } : {}),
    ...caOption,
  };

  await new Promise<void>((resolve, reject) => {
    let socket: Socket | TLSSocket = cfg.secure
      ? connectTls(directTlsOptions)
      : createConnection({ host: cfg.host, port: cfg.port });
    let isTls = cfg.secure;
    let buffer = "";
    let settled = false;
    let quitting = false;
    let waiter: { resolve: () => void; reject: (err: Error) => void } | null = null;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const pending = waiter;
      waiter = null;
      if (pending) pending.reject(err ?? new Error("smtp_closed"));
      if (err) {
        socket.destroy();
        reject(err);
      } else {
        socket.end();
        resolve();
      }
    };

    const timer = setTimeout(() => finish(new Error("smtp_timeout")), timeoutMs);
    timer.unref();

    const nextResponse = (): Promise<string> =>
      new Promise((res, rej) => {
        if (settled) {
          rej(new Error("smtp_closed"));
          return;
        }
        const tryDrain = () => {
          const lines = buffer.split("\r\n");
          for (let i = 0; i < lines.length - 1; i++) {
            const line = lines[i]!;
            if (/^\d{3}(?: |$)/.test(line)) {
              const fullResponse = lines.slice(0, i + 1).join("\r\n");
              buffer = lines.slice(i + 1).join("\r\n");
              res(fullResponse);
              return true;
            }
          }
          return false;
        };
        if (!tryDrain()) {
          waiter = {
            resolve: () => {
              if (tryDrain()) waiter = null;
            },
            reject: rej,
          };
        }
      });

    const onData = (chunk: Buffer) => {
      if (settled) return;
      buffer += chunk.toString("utf8");
      if (Buffer.byteLength(buffer, "utf8") > MAX_SMTP_LINE_BUFFER_BYTES) {
        finish(new Error("smtp_line_buffer_overflow"));
        return;
      }
      waiter?.resolve();
    };
    const onEnd = () => {
      if (quitting) finish();
      else finish(new Error("smtp_connection_ended"));
    };
    const onClose = () => {
      if (quitting) finish();
      else finish(new Error("smtp_connection_closed"));
    };
    const onError = (err: Error) => finish(err);

    const attachListeners = (target: Socket | TLSSocket) => {
      target.on("data", onData);
      target.on("end", onEnd);
      target.on("close", onClose);
      target.on("error", onError);
    };
    const detachListeners = (target: Socket | TLSSocket) => {
      target.off("data", onData);
      target.off("end", onEnd);
      target.off("close", onClose);
      target.off("error", onError);
    };

    attachListeners(socket);

    const upgradeToTls = async (): Promise<void> => {
      const rawSocket = socket;
      detachListeners(rawSocket);
      buffer = "";
      const upgradeOptions: ConnectionOptions = {
        socket: rawSocket,
        ...(isIP(normalizedHost) === 0 ? { servername: cfg.host } : { host: cfg.host }),
        ...caOption,
      };
      const tlsSocket = connectTls(upgradeOptions);
      socket = tlsSocket;
      await new Promise<void>((res, rej) => {
        const cleanup = () => {
          tlsSocket.off("secureConnect", onSecure);
          tlsSocket.off("error", onTlsErr);
          tlsSocket.off("close", onTlsClose);
        };
        const onSecure = () => {
          cleanup();
          isTls = true;
          attachListeners(tlsSocket);
          res();
        };
        const onTlsErr = (err: Error) => {
          cleanup();
          rej(err);
        };
        const onTlsClose = () => {
          cleanup();
          rej(new Error("smtp_tls_closed"));
        };
        tlsSocket.once("secureConnect", onSecure);
        tlsSocket.once("error", onTlsErr);
        tlsSocket.once("close", onTlsClose);
      });
    };

    const sendCmd = async (cmd: string, expectedPrefix: string): Promise<string> => {
      socket.write(`${cmd}\r\n`);
      const resp = await nextResponse();
      if (!responseFinalLine(resp).startsWith(expectedPrefix)) {
        throw new Error(`smtp_error:${resp}`);
      }
      return resp;
    };

    const run = async () => {
      const greeting = await nextResponse();
      if (!responseFinalLine(greeting).startsWith("220")) {
        throw new Error(`smtp_greeting:${greeting}`);
      }
      const ehloResp = await sendCmd("EHLO stg.local", "250");
      if (!isTls && STARTTLS_CAPABILITY_RE.test(ehloResp)) {
        await sendCmd("STARTTLS", "220");
        await upgradeToTls();
        await sendCmd("EHLO stg.local", "250");
      }
      if (cfg.user && cfg.pass) {
        if (!isTls && !isLoopbackHost(cfg.host)) {
          throw new Error("smtp_starttls_required");
        }
        const authPayload = Buffer.from(`\0${cfg.user}\0${cfg.pass}`, "utf8").toString("base64");
        await sendCmd(`AUTH PLAIN ${authPayload}`, "235");
      }
      await sendCmd(`MAIL FROM:<${fromAddr}>`, "250");
      await sendCmd(`RCPT TO:<${toAddr}>`, "250");
      await sendCmd("DATA", "354");
      const normalizedBody = message.text.replace(/\r\n|\r|\n/g, "\r\n");
      const escapedBody = normalizedBody.replace(/(^|\r\n)\./g, "$1..");
      const rawMsg = [
        `From: ${fromAddr}`,
        `To: ${toAddr}`,
        `Subject: ${sanitizeHeaderValue(message.subject)}`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        escapedBody,
        ".",
      ].join("\r\n");
      await sendCmd(rawMsg, "250");
      quitting = true;
      socket.write("QUIT\r\n");
      await new Promise<void>((res) => {
        const quitTimer = setTimeout(() => {
          waiter = null;
          res();
        }, SMTP_QUIT_WAIT_MS);
        quitTimer.unref();
        void nextResponse()
          .catch(() => undefined)
          .finally(() => {
            clearTimeout(quitTimer);
            res();
          });
      });
      finish();
    };

    socket.once(cfg.secure ? "secureConnect" : "connect", () => {
      void run().catch((err: unknown) =>
        finish(err instanceof Error ? err : new Error(String(err))),
      );
    });
  });
}
