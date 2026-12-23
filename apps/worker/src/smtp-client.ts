import { createConnection, type Socket } from "node:net";
import { connect as connectTls, type TLSSocket } from "node:tls";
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

const MAX_SMTP_LINE_BUFFER_BYTES = 65_536;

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
  if (pass && pass.startsWith("v1:") && keyring) {
    try {
      pass = decryptWithKeyring(pass, keyring, "platform_setting:smtp_pass");
    } catch {
      pass = null;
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

export async function sendViaSmtp(cfg: SmtpConfig, message: MailMessage): Promise<void> {
  const timeoutMs = 10_000;
  await new Promise<void>((resolve, reject) => {
    const socket: Socket | TLSSocket = cfg.secure
      ? connectTls({ host: cfg.host, port: cfg.port, servername: cfg.host })
      : createConnection({ host: cfg.host, port: cfg.port });
    let buffer = "";
    let settled = false;
    let waiter: { resolve: () => void; reject: (err: Error) => void } | null = null;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const pending = waiter;
      waiter = null;
      if (pending) pending.reject(err ?? new Error("smtp_closed"));
      socket.destroy();
      if (err) reject(err);
      else resolve();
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
            if (/^\d{3} /.test(line)) {
              buffer = lines.slice(i + 1).join("\r\n");
              res(line);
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

    socket.on("data", (chunk: Buffer) => {
      if (settled) return;
      buffer += chunk.toString("utf8");
      if (Buffer.byteLength(buffer, "utf8") > MAX_SMTP_LINE_BUFFER_BYTES) {
        finish(new Error("smtp_line_buffer_overflow"));
        return;
      }
      waiter?.resolve();
    });
    socket.on("end", () => finish(new Error("smtp_connection_ended")));
    socket.on("close", () => finish(new Error("smtp_connection_closed")));
    socket.on("error", (err: Error) => finish(err));

    const sendCmd = async (cmd: string, expectedPrefix: string) => {
      socket.write(`${cmd}\r\n`);
      const resp = await nextResponse();
      if (!resp.startsWith(expectedPrefix)) {
        throw new Error(`smtp_error:${resp}`);
      }
    };

    const run = async () => {
      const greeting = await nextResponse();
      if (!greeting.startsWith("220")) throw new Error(`smtp_greeting:${greeting}`);
      await sendCmd("EHLO stg.local", "250");
      if (cfg.user && cfg.pass) {
        const authPayload = Buffer.from(`\0${cfg.user}\0${cfg.pass}`, "utf8").toString("base64");
        await sendCmd(`AUTH PLAIN ${authPayload}`, "235");
      }
      const fromAddr = sanitizeHeaderValue(message.from || cfg.from);
      const toAddr = sanitizeHeaderValue(message.to);
      await sendCmd(`MAIL FROM:<${fromAddr}>`, "250");
      await sendCmd(`RCPT TO:<${toAddr}>`, "250");
      await sendCmd("DATA", "354");
      const escapedBody = message.text.replace(/\r?\n\./g, "\r\n..");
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
      socket.write("QUIT\r\n");
      finish();
    };

    socket.once(cfg.secure ? "secureConnect" : "connect", () => {
      void run().catch((err: unknown) =>
        finish(err instanceof Error ? err : new Error(String(err))),
      );
    });
  });
}
