import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";
import { encryptWithKeyring, parseEncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { loadSmtpConfig, sendViaSmtp, type MailMessage, type SmtpConfig } from "../smtp-client.ts";

function generateLocalhostTlsMaterial(): {
  readonly dir: string;
  readonly caCert: string;
  readonly serverKey: string;
  readonly serverCert: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "stg-smtp-tls-"));
  const extPath = join(dir, "server.ext");
  writeFileSync(extPath, "subjectAltName=DNS:localhost,IP:127.0.0.1\n");

  const run = (args: string[]) => {
    const out = spawnSync("openssl", args, { encoding: "utf8" });
    if (out.status !== 0) {
      throw new Error(`openssl failed: ${out.stderr}`);
    }
  };

  run([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    join(dir, "ca.key"),
    "-out",
    join(dir, "ca.crt"),
    "-days",
    "1",
    "-subj",
    "/CN=StgSmtpTestCA",
  ]);
  run([
    "req",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    join(dir, "server.key"),
    "-out",
    join(dir, "server.csr"),
    "-subj",
    "/CN=localhost",
  ]);
  run([
    "x509",
    "-req",
    "-in",
    join(dir, "server.csr"),
    "-CA",
    join(dir, "ca.crt"),
    "-CAkey",
    join(dir, "ca.key"),
    "-CAcreateserial",
    "-out",
    join(dir, "server.crt"),
    "-days",
    "1",
    "-extfile",
    extPath,
  ]);

  return {
    dir,
    caCert: readFileSync(join(dir, "ca.crt"), "utf8"),
    serverKey: readFileSync(join(dir, "server.key"), "utf8"),
    serverCert: readFileSync(join(dir, "server.crt"), "utf8"),
  };
}

function baseMessage(overrides?: Partial<MailMessage>): MailMessage {
  return {
    id: "mail-test-1",
    from: "noreply@example.test",
    to: "ops@example.test",
    subject: "SMTP test",
    text: "Hello world",
    template: "ALERT",
    payload: {},
    ...overrides,
  };
}

describe("SMTP client hardening", () => {
  test("loadSmtpConfig fails closed to pass=null when smtp_pass is v1 ciphertext without keyring", async () => {
    const keyring = parseEncryptionKeyring(
      "v1:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    );
    const ciphertext = encryptWithKeyring(
      "super-secret-pass",
      keyring,
      "platform_setting:smtp_pass",
    );

    const mockDb = (async () => [
      { key: "smtp_enabled", value: true },
      { key: "smtp_host", value: "smtp.example.test" },
      { key: "smtp_port", value: 587 },
      { key: "smtp_user", value: "mailer" },
      { key: "smtp_pass", value: ciphertext },
      { key: "smtp_from", value: "noreply@example.test" },
      { key: "smtp_secure", value: false },
    ]) as unknown as SQL;

    const withoutKeyring = await loadSmtpConfig(mockDb, null);
    expect(withoutKeyring).not.toBeNull();
    expect(withoutKeyring?.pass).toBeNull();

    const withKeyring = await loadSmtpConfig(mockDb, keyring);
    expect(withKeyring?.pass).toBe("super-secret-pass");
  });

  test("sendViaSmtp upgrades via STARTTLS, re-sends EHLO, authenticates over TLS, stuffs line-1 dots, and ends cleanly on QUIT", async () => {
    const tlsMat = generateLocalhostTlsMaterial();
    const preTlsCommands: string[] = [];
    const postTlsCommands: string[] = [];
    let capturedData = "";
    let serverObservedGracefulEnd = false;
    let serverObservedResetError = false;

    const server = createServer((rawSocket: Socket) => {
      let inData = false;
      let upgraded = false;
      let buf = "";

      const attachStream = (sock: Socket | TLSSocket) => {
        sock.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          while (true) {
            if (inData) {
              const endIdx = buf.indexOf("\r\n.\r\n");
              if (endIdx < 0) return;
              capturedData = buf.slice(0, endIdx);
              buf = buf.slice(endIdx + 5);
              inData = false;
              sock.write("250 2.0.0 queued\r\n");
              continue;
            }
            const nl = buf.indexOf("\r\n");
            if (nl < 0) return;
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 2);
            (upgraded ? postTlsCommands : preTlsCommands).push(line);

            if (line.startsWith("EHLO ")) {
              if (!upgraded) {
                sock.write("250-localhost\r\n250-STARTTLS\r\n250 SIZE 10485760\r\n");
              } else {
                sock.write("250-localhost\r\n250 AUTH PLAIN\r\n");
              }
            } else if (line === "STARTTLS") {
              sock.write("220 Ready to start TLS\r\n");
              sock.removeAllListeners("data");
              upgraded = true;
              const tlsSock = new TLSSocket(rawSocket, {
                isServer: true,
                key: tlsMat.serverKey,
                cert: tlsMat.serverCert,
              });
              tlsSock.on("end", () => {
                serverObservedGracefulEnd = true;
              });
              tlsSock.on("error", () => {
                serverObservedResetError = true;
              });
              attachStream(tlsSock);
              return;
            } else if (line.startsWith("AUTH PLAIN ")) {
              sock.write("235 2.7.0 Authentication successful\r\n");
            } else if (line.startsWith("MAIL FROM:") || line.startsWith("RCPT TO:")) {
              sock.write("250 2.1.0 OK\r\n");
            } else if (line === "DATA") {
              inData = true;
              sock.write("354 End data with <CR><LF>.<CR><LF>\r\n");
            } else if (line === "QUIT") {
              sock.write("221 2.0.0 Bye\r\n");
              sock.end();
              return;
            }
          }
        });
      };

      rawSocket.write("220-localhost ESMTP\r\n220 Ready\r\n");
      attachStream(rawSocket);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Mock SMTP server failed to bind");

    try {
      const cfg: SmtpConfig = {
        enabled: true,
        host: "localhost",
        port: addr.port,
        user: "smtp-user",
        pass: "smtp-pass",
        from: "noreply@example.test",
        secure: false,
      };
      await sendViaSmtp(
        cfg,
        baseMessage({
          text: ".leading-dot-line-1\n.line-2\r.line-3\r\n.\r\nplain-line",
        }),
        { ca: tlsMat.caCert },
      );

      await Bun.sleep(20);

      expect(preTlsCommands).toEqual(["EHLO stg.local", "STARTTLS"]);
      const expectedAuth = Buffer.from("\0smtp-user\0smtp-pass", "utf8").toString("base64");
      expect(postTlsCommands).toEqual([
        "EHLO stg.local",
        `AUTH PLAIN ${expectedAuth}`,
        "MAIL FROM:<noreply@example.test>",
        "RCPT TO:<ops@example.test>",
        "DATA",
        "QUIT",
      ]);
      expect(capturedData).toContain(
        "\r\n\r\n..leading-dot-line-1\r\n..line-2\r\n..line-3\r\n..\r\nplain-line",
      );
      expect(serverObservedGracefulEnd).toBe(true);
      expect(serverObservedResetError).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tlsMat.dir, { recursive: true, force: true });
    }
  });

  test("sendViaSmtp rejects non-loopback cleartext credentials with smtp_starttls_required", async () => {
    const receivedCommands: string[] = [];
    const server = createServer((socket) => {
      let buf = "";
      socket.write("220 plain-smtp ready\r\n");
      socket.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        let idx = buf.indexOf("\r\n");
        while (idx >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          receivedCommands.push(line);
          if (line.startsWith("EHLO ")) {
            socket.write("250-plain-smtp\r\n250 AUTH PLAIN\r\n");
          }
          idx = buf.indexOf("\r\n");
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "0.0.0.0", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("Plain SMTP server failed to bind");

    try {
      await expect(
        sendViaSmtp(
          {
            enabled: true,
            host: "0.0.0.0",
            port: addr.port,
            user: "admin",
            pass: "never-send-in-clear",
            from: "noreply@example.test",
            secure: false,
          },
          baseMessage(),
        ),
      ).rejects.toThrow("smtp_starttls_required");
      expect(receivedCommands.some((cmd) => cmd.startsWith("AUTH "))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("sendViaSmtp rejects envelope injection in from and to addresses", async () => {
    const cfg: SmtpConfig = {
      enabled: true,
      host: "127.0.0.1",
      port: 1,
      user: null,
      pass: null,
      from: "noreply@example.test",
      secure: false,
    };

    for (const badFrom of [
      "a@b.test>\r\nRCPT TO:<evil@attacker.test",
      "a@b.test> <c@d.test",
      "a b@example.test",
      "missing-at-sign",
      `${"a".repeat(250)}@b.test`,
    ]) {
      await expect(sendViaSmtp(cfg, baseMessage({ from: badFrom }))).rejects.toThrow(
        "smtp_invalid_from_address",
      );
    }

    for (const badTo of [
      "ops@example.test>\r\nDATA\r\nInjected",
      "ops@example.test> <evil@example.test",
      "ops\t@example.test",
      "ops@example.test\0",
      "no-at-symbol",
      `${"u".repeat(250)}@b.test`,
    ]) {
      await expect(sendViaSmtp(cfg, baseMessage({ to: badTo }))).rejects.toThrow(
        "smtp_invalid_to_address",
      );
    }
  });
});
