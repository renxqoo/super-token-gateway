import { createHmac } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import { connect as connectTls, type TLSSocket } from "node:tls";
import { fastUuidV7, type AlertRuleKind, type MailJobTemplate } from "@gateway/db";
import { decryptWithKeyring, safeFetch, type EncryptionKeyring } from "@gateway/runtime";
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

export type AlertsAndMailJobOptions = {
  readonly nowMs?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly allowPrivateWebhooks?: boolean | undefined;
  readonly privateWebhookCidrs?: readonly string[] | undefined;
  readonly webhookSigningSecret?: string | undefined;
  readonly webhookTimeoutMs?: number | undefined;
  readonly mailSender?: MailSender | undefined;
  readonly keyring?: EncryptionKeyring | null | undefined;
  readonly maxAttempts?: number | undefined;
};

export type AlertsAndMailJobSummary = {
  readonly rulesEvaluated: number;
  readonly rulesTriggered: number;
  readonly webhooksDelivered: number;
  readonly webhooksRetried: number;
  readonly webhooksFailed: number;
  readonly mailJobsSent: number;
  readonly mailJobsRetried: number;
  readonly mailJobsFailed: number;
};

type CandidateRuleRow = {
  id: string;
  organization_id: string;
  kind: AlertRuleKind;
  threshold_atoms: string;
  webhook_url: string | null;
  notify_email: string | null;
  cooldown_seconds: number;
  currency: string;
};

type LiveBalanceRow = {
  cash_atoms: string;
  frozen_debt: boolean;
  grant_atoms: string;
  sub_atoms: string;
};

type PendingDeliveryRow = {
  id: string;
  rule_id: string;
  organization_id: string;
  webhook_url: string | null;
  payload: Record<string, unknown> | string;
  attempts: number;
};

type PendingMailRow = {
  id: string;
  recipient_email: string;
  template: MailJobTemplate;
  subject: string;
  payload: Record<string, unknown> | string;
  attempts: number;
};

type SmtpConfig = {
  readonly enabled: boolean;
  readonly host: string;
  readonly port: number;
  readonly user: string | null;
  readonly pass: string | null;
  readonly from: string;
  readonly secure: boolean;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SMTP_LINE_BUFFER_BYTES = 65_536;

function deriveFallbackAlertSigningSecret(keyPepper: string): string {
  return createHmac("sha256", keyPepper).update("alert-signing-v1").digest("hex");
}

export function signAlertPayload(rawBody: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

function parseJsonObject(raw: Record<string, unknown> | string): Record<string, unknown> {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return raw;
}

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

function computeBackoffMs(attemptCount: number): number {
  const sec = 30 * 2 ** Math.max(0, attemptCount - 1);
  return sec * 1_000;
}

function formatAlertSubject(kind: AlertRuleKind, orgId: string): string {
  return `[Super Token Gateway] ${kind} alert for organization ${orgId}`;
}

function formatMailBody(template: MailJobTemplate, payload: Record<string, unknown>): string {
  if (template === "PASSWORD_RESET") {
    const resetUrl = typeof payload.reset_url === "string" ? payload.reset_url : "";
    const resetToken = typeof payload.reset_token === "string" ? payload.reset_token : "";
    const expiresAt = typeof payload.expires_at === "string" ? payload.expires_at : "";
    return [
      "You requested a password reset for your Super Token Gateway account.",
      ...(resetUrl ? [`Reset link: ${resetUrl}`] : []),
      ...(resetToken ? [`Reset token: ${resetToken}`] : []),
      ...(expiresAt ? [`Expires at (UTC): ${expiresAt}`] : []),
      "If you did not request this, you can safely ignore this email.",
    ].join("\n\n");
  }
  if (template === "ORG_INVITE") {
    const orgName = typeof payload.organization_name === "string" ? payload.organization_name : "";
    const role = typeof payload.role === "string" ? payload.role : "MEMBER";
    const inviteToken = typeof payload.invite_token === "string" ? payload.invite_token : "";
    const expiresAt = typeof payload.expires_at === "string" ? payload.expires_at : "";
    return [
      `You have been invited to join ${orgName || "an organization"} on Super Token Gateway as ${role}.`,
      ...(inviteToken ? [`Invitation token: ${inviteToken}`] : []),
      ...(expiresAt ? [`Expires at (UTC): ${expiresAt}`] : []),
    ].join("\n\n");
  }
  if (template === "ALERT" && payload.kind === "EMAIL_VERIFY") {
    const verifyUrl = typeof payload.verify_url === "string" ? payload.verify_url : "";
    const verifyToken = typeof payload.verify_token === "string" ? payload.verify_token : "";
    const expiresAt = typeof payload.expires_at === "string" ? payload.expires_at : "";
    return [
      "Please verify your email address for Super Token Gateway.",
      ...(verifyUrl ? [`Verification link: ${verifyUrl}`] : []),
      ...(verifyToken ? [`Verification token: ${verifyToken}`] : []),
      ...(expiresAt ? [`Expires at (UTC): ${expiresAt}`] : []),
    ].join("\n\n");
  }
  return `${template}\n${JSON.stringify(payload, null, 2)}`;
}

async function loadSmtpConfig(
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

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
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

async function evaluateRuleMetric(
  db: SQL,
  rule: CandidateRuleRow,
  nowMs: number,
  nowIso: string,
): Promise<{ triggered: boolean; currentValue: string; event: string }> {
  const threshold = BigInt(rule.threshold_atoms);
  if (rule.kind === "LOW_BALANCE") {
    const [bal] = await db<LiveBalanceRow[]>`
      SELECT
        w.cash_atoms::text,
        w.frozen_debt,
        coalesce((
          SELECT sum(wg.remaining_atoms)::bigint
          FROM public.wallet_grants wg
          WHERE wg.organization_id = w.organization_id
            AND wg.remaining_atoms > 0
            AND (wg.expires_at IS NULL OR wg.expires_at > ${nowIso}::timestamptz)
        ), 0)::text AS grant_atoms,
        coalesce((
          SELECT sum(sub.remaining_atoms)::bigint
          FROM public.subscriptions sub
          WHERE sub.organization_id = w.organization_id
            AND sub.status = 'ACTIVE'
            AND sub.remaining_atoms > 0
            AND sub.period_end > ${nowIso}::timestamptz
        ), 0)::text AS sub_atoms
      FROM public.wallets w
      WHERE w.organization_id = ${rule.organization_id}::uuid
    `;
    if (!bal) return { triggered: false, currentValue: "0", event: "alert.low_balance" };
    const cash = BigInt(bal.cash_atoms);
    const grants = BigInt(bal.grant_atoms);
    const subs = BigInt(bal.sub_atoms);
    const avail = bal.frozen_debt || cash < 0n ? 0n : cash + grants + subs;
    return {
      triggered: avail <= threshold,
      currentValue: avail.toString(),
      event: "alert.low_balance",
    };
  }

  if (rule.kind === "DAILY_SPEND") {
    const todayStartIso = `${nowIso.slice(0, 10)}T00:00:00.000Z`;
    const [row] = await db<{ spent: string }[]>`
      SELECT coalesce(sum(customer_cost_atoms - refunded_atoms), 0)::text AS spent
      FROM public.usage_charges
      WHERE organization_id = ${rule.organization_id}::uuid
        AND created_at >= ${todayStartIso}::timestamptz
        AND created_at <= ${nowIso}::timestamptz
    `;
    const spent = BigInt(row?.spent ?? "0");
    return {
      triggered: spent >= threshold,
      currentValue: spent.toString(),
      event: "alert.daily_spend",
    };
  }

  const windowStartIso = new Date(nowMs - 15 * 60_000).toISOString();
  const [errRow] = await db<{ total_count: string; error_count: string }[]>`
    WITH combined AS (
      SELECT l.request_id, (l.http_status >= 500) AS is_err
      FROM public.inference_request_logs l
      WHERE l.organization_id = ${rule.organization_id}::uuid
        AND l.started_at >= ${windowStartIso}::timestamptz
        AND l.started_at <= ${nowIso}::timestamptz
      UNION ALL
      SELECT uc.request_id, (uc.status = 'ERROR') AS is_err
      FROM public.usage_charges uc
      WHERE uc.organization_id = ${rule.organization_id}::uuid
        AND uc.created_at >= ${windowStartIso}::timestamptz
        AND uc.created_at <= ${nowIso}::timestamptz
        AND NOT EXISTS (
          SELECT 1
          FROM public.inference_request_logs l2
          WHERE l2.request_id = uc.request_id
            AND l2.started_at >= ${windowStartIso}::timestamptz
            AND l2.started_at <= ${nowIso}::timestamptz
        )
    )
    SELECT
      count(*)::text AS total_count,
      count(*) FILTER (WHERE is_err)::text AS error_count
    FROM combined
  `;
  const totalCount = Number(errRow?.total_count ?? "0");
  const errorCount = Number(errRow?.error_count ?? "0");
  if (totalCount < 10) {
    return { triggered: false, currentValue: "0", event: "alert.error_rate" };
  }
  const rateBps = Math.floor((errorCount * 10_000) / totalCount);
  return {
    triggered: BigInt(rateBps) >= threshold,
    currentValue: String(rateBps),
    event: "alert.error_rate",
  };
}

export async function runAlertsAndMailJob(
  db: SQL,
  options?: AlertsAndMailJobOptions,
): Promise<AlertsAndMailJobSummary> {
  const nowMs = Math.trunc(options?.nowMs ?? Date.now());
  const nowIso = new Date(nowMs).toISOString();
  const maxAttempts = Math.max(1, Math.trunc(options?.maxAttempts ?? 5));
  const allowPrivateWebhooks = options?.allowPrivateWebhooks ?? false;
  const privateWebhookCidrs = options?.privateWebhookCidrs ?? [];
  const envPepper = process.env.KEY_PEPPER?.trim();
  const signingSecret =
    options?.webhookSigningSecret ??
    process.env.ALERT_SIGNING_SECRET?.trim() ??
    (envPepper
      ? deriveFallbackAlertSigningSecret(envPepper)
      : deriveFallbackAlertSigningSecret("stg-local-dev-alert-key"));
  const webhookTimeoutMs = Math.max(500, Math.trunc(options?.webhookTimeoutMs ?? 5_000));

  const rules = await db<CandidateRuleRow[]>`
    SELECT
      r.id,
      r.organization_id,
      r.kind,
      r.threshold_atoms::text,
      r.webhook_url,
      r.notify_email,
      r.cooldown_seconds,
      o.settlement_currency AS currency
    FROM public.alert_rules r
    JOIN public.organizations o ON o.id = r.organization_id
    WHERE r.enabled = true
      AND o.disabled = false
      AND (
        r.last_triggered_at IS NULL
        OR r.last_triggered_at + make_interval(secs => r.cooldown_seconds) <= ${nowIso}::timestamptz
      )
    ORDER BY r.id ASC
  `;

  let rulesTriggered = 0;
  for (const rule of rules) {
    const evalResult = await evaluateRuleMetric(db, rule, nowMs, nowIso);
    if (!evalResult.triggered) continue;

    const payload: Record<string, unknown> = {
      event: evalResult.event,
      rule_id: rule.id,
      organization_id: rule.organization_id,
      kind: rule.kind,
      currency: rule.currency,
      current_value: evalResult.currentValue,
      threshold_atoms: rule.threshold_atoms,
      triggered_at: nowIso,
    };

    const recorded = await db.begin("isolation level read committed", async (tx) => {
      const claimed = await tx<{ id: string }[]>`
        UPDATE public.alert_rules
        SET last_triggered_at = ${nowIso}::timestamptz, updated_at = now()
        WHERE id = ${rule.id}::uuid
          AND enabled = true
          AND (
            last_triggered_at IS NULL
            OR last_triggered_at + make_interval(secs => cooldown_seconds) <= ${nowIso}::timestamptz
          )
        RETURNING id
      `;
      if (claimed.length === 0) return false;

      if (rule.webhook_url) {
        const deliveryId = fastUuidV7();
        await tx`
          INSERT INTO public.alert_deliveries (
            id, rule_id, organization_id, channel, status, payload, attempts, next_attempt_at
          )
          VALUES (
            ${deliveryId}::uuid,
            ${rule.id}::uuid,
            ${rule.organization_id}::uuid,
            'WEBHOOK',
            'PENDING',
            ${tx.json(payload)},
            0,
            ${nowIso}::timestamptz
          )
        `;
      }

      if (rule.notify_email) {
        const emailDeliveryId = fastUuidV7();
        await tx`
          INSERT INTO public.alert_deliveries (
            id, rule_id, organization_id, channel, status, payload, attempts, next_attempt_at
          )
          VALUES (
            ${emailDeliveryId}::uuid,
            ${rule.id}::uuid,
            ${rule.organization_id}::uuid,
            'EMAIL',
            'PENDING',
            ${tx.json(payload)},
            0,
            ${nowIso}::timestamptz
          )
        `;
        const mailId = fastUuidV7();
        await tx`
          INSERT INTO public.mail_jobs (
            id, recipient_email, template, subject, payload, status, attempts, next_attempt_at
          )
          VALUES (
            ${mailId}::uuid,
            ${rule.notify_email.toLowerCase()},
            'ALERT',
            ${formatAlertSubject(rule.kind, rule.organization_id)},
            ${tx.json({ ...payload, alert_delivery_id: emailDeliveryId })},
            'PENDING',
            0,
            ${nowIso}::timestamptz
          )
        `;
      }
      return true;
    });
    if (recorded) rulesTriggered += 1;
  }

  let webhooksDelivered = 0;
  let webhooksRetried = 0;
  let webhooksFailed = 0;

  const pendingWebhooks = await db<PendingDeliveryRow[]>`
    SELECT
      d.id,
      d.rule_id,
      d.organization_id,
      r.webhook_url,
      d.payload,
      d.attempts
    FROM public.alert_deliveries d
    JOIN public.alert_rules r ON r.id = d.rule_id
    WHERE d.status = 'PENDING'
      AND d.channel = 'WEBHOOK'
      AND d.next_attempt_at <= ${nowIso}::timestamptz
    ORDER BY d.next_attempt_at ASC, d.id ASC
    LIMIT 50
  `;

  for (const delivery of pendingWebhooks) {
    const nextAttempts = delivery.attempts + 1;
    let httpStatus: number | null = null;
    let errMsg: string | null = null;
    let delivered = false;

    if (!delivery.webhook_url) {
      errMsg = "webhook_url_missing";
    } else {
      try {
        const parsedUrl = new URL(delivery.webhook_url);
        if (!allowPrivateWebhooks && parsedUrl.protocol !== "https:") {
          throw new Error("Alert webhook URL requires HTTPS");
        }
        const bodyObj = parseJsonObject(delivery.payload);
        const rawBody = JSON.stringify(bodyObj);
        const signature = signAlertPayload(rawBody, signingSecret);
        const send = options?.fetchImpl;
        const res = await safeFetch(
          parsedUrl,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-stg-alert-signature": signature,
            },
            body: rawBody,
            signal: AbortSignal.timeout(webhookTimeoutMs),
          },
          allowPrivateWebhooks,
          privateWebhookCidrs,
          send ? (u, init) => send(u, init) : fetch,
        );
        httpStatus = res.status;
        await res.body?.cancel().catch(() => undefined);
        if (res.status >= 200 && res.status < 300) {
          delivered = true;
        } else {
          errMsg = `http_${res.status}`;
        }
      } catch (error) {
        errMsg = error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
      }
    }

    if (delivered) {
      await db`
        UPDATE public.alert_deliveries
        SET
          status = 'DELIVERED',
          attempts = ${nextAttempts},
          last_http_status = ${httpStatus},
          last_error = NULL,
          delivered_at = ${nowIso}::timestamptz
        WHERE id = ${delivery.id}::uuid
      `;
      webhooksDelivered += 1;
    } else if (nextAttempts >= maxAttempts) {
      await db`
        UPDATE public.alert_deliveries
        SET
          status = 'FAILED',
          attempts = ${nextAttempts},
          last_http_status = ${httpStatus},
          last_error = ${errMsg}
        WHERE id = ${delivery.id}::uuid
      `;
      webhooksFailed += 1;
    } else {
      const nextAttemptIso = new Date(nowMs + computeBackoffMs(nextAttempts)).toISOString();
      await db`
        UPDATE public.alert_deliveries
        SET
          attempts = ${nextAttempts},
          next_attempt_at = ${nextAttemptIso}::timestamptz,
          last_http_status = ${httpStatus},
          last_error = ${errMsg}
        WHERE id = ${delivery.id}::uuid
      `;
      webhooksRetried += 1;
    }
  }

  let mailJobsSent = 0;
  let mailJobsRetried = 0;
  let mailJobsFailed = 0;

  const pendingMails = await db<PendingMailRow[]>`
    SELECT id, recipient_email, template, subject, payload, attempts
    FROM public.mail_jobs
    WHERE status = 'PENDING'
      AND next_attempt_at <= ${nowIso}::timestamptz
    ORDER BY next_attempt_at ASC, id ASC
    LIMIT 50
  `;

  if (pendingMails.length > 0) {
    const smtpCfg = options?.mailSender ? null : await loadSmtpConfig(db, options?.keyring);
    const defaultFrom = smtpCfg?.from ?? "noreply@supertokengateway.local";
    for (const job of pendingMails) {
      const nextAttempts = job.attempts + 1;
      const payloadObj = parseJsonObject(job.payload);
      const linkedDeliveryId =
        typeof payloadObj.alert_delivery_id === "string" &&
        UUID_RE.test(payloadObj.alert_delivery_id)
          ? payloadObj.alert_delivery_id
          : null;
      let sent = false;
      let errMsg: string | null = null;
      try {
        const msg: MailMessage = {
          id: job.id,
          to: job.recipient_email,
          from: defaultFrom,
          subject: job.subject,
          text: formatMailBody(job.template, payloadObj),
          template: job.template,
          payload: payloadObj,
        };
        if (options?.mailSender) {
          await options.mailSender(msg);
          sent = true;
        } else if (smtpCfg) {
          await sendViaSmtp(smtpCfg, msg);
          sent = true;
        } else {
          errMsg = "smtp_not_configured";
        }
      } catch (error) {
        errMsg = error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
      }

      if (sent) {
        await db`
          UPDATE public.mail_jobs
          SET
            status = 'SENT',
            attempts = ${nextAttempts},
            last_error = NULL,
            sent_at = ${nowIso}::timestamptz,
            payload = payload - 'reset_token' - 'reset_url' - 'invite_token' - 'verify_token' - 'verify_url'
          WHERE id = ${job.id}::uuid
        `;
        if (linkedDeliveryId) {
          await db`
            UPDATE public.alert_deliveries
            SET status = 'DELIVERED', attempts = ${nextAttempts}, last_error = NULL, delivered_at = ${nowIso}::timestamptz
            WHERE id = ${linkedDeliveryId}::uuid
          `;
        }
        mailJobsSent += 1;
      } else if (nextAttempts >= maxAttempts) {
        await db`
          UPDATE public.mail_jobs
          SET status = 'FAILED', attempts = ${nextAttempts}, last_error = ${errMsg}
          WHERE id = ${job.id}::uuid
        `;
        if (linkedDeliveryId) {
          await db`
            UPDATE public.alert_deliveries
            SET status = 'FAILED', attempts = ${nextAttempts}, last_error = ${errMsg}
            WHERE id = ${linkedDeliveryId}::uuid
          `;
        }
        mailJobsFailed += 1;
      } else {
        const nextAttemptIso = new Date(nowMs + computeBackoffMs(nextAttempts)).toISOString();
        await db`
          UPDATE public.mail_jobs
          SET attempts = ${nextAttempts}, next_attempt_at = ${nextAttemptIso}::timestamptz, last_error = ${errMsg}
          WHERE id = ${job.id}::uuid
        `;
        if (linkedDeliveryId) {
          await db`
            UPDATE public.alert_deliveries
            SET attempts = ${nextAttempts}, next_attempt_at = ${nextAttemptIso}::timestamptz, last_error = ${errMsg}
            WHERE id = ${linkedDeliveryId}::uuid
          `;
        }
        mailJobsRetried += 1;
      }
    }
  }

  return {
    rulesEvaluated: rules.length,
    rulesTriggered,
    webhooksDelivered,
    webhooksRetried,
    webhooksFailed,
    mailJobsSent,
    mailJobsRetried,
    mailJobsFailed,
  };
}
