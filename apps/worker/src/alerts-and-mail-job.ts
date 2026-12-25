import { createHmac } from "node:crypto";
import { fastUuidV7, NIL_UUID, type AlertRuleKind, type MailJobTemplate } from "@gateway/db";
import { safeFetch, type EncryptionKeyring } from "@gateway/runtime";
import type { SQL } from "bun";
import { loadSmtpConfig, sendViaSmtp, type MailMessage, type MailSender } from "./smtp-client.ts";

export { sendViaSmtp, type MailMessage, type MailSender };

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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_UUID = "ffffffff-ffff-ffff-ffff-ffffffffffff";

function deriveFallbackAlertSigningSecret(keyPepper: string): string {
  return createHmac("sha256", keyPepper).update("alert-signing-v1").digest("hex");
}

function resolveAlertSigningSecret(explicit?: string): string {
  const direct = explicit?.trim();
  if (direct) return direct;
  const envSecret = process.env.ALERT_SIGNING_SECRET?.trim();
  if (envSecret) return envSecret;
  const envPepper = process.env.KEY_PEPPER?.trim();
  if (envPepper) return deriveFallbackAlertSigningSecret(envPepper);
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new Error("ALERT_SIGNING_SECRET or KEY_PEPPER is required in production");
  }
  return deriveFallbackAlertSigningSecret("stg-local-dev-alert-key");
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

function parseRollupWatermark(raw: unknown): { lastCommitXid: string; lastId: string } {
  const parsed = typeof raw === "string" ? parseJsonObject(raw) : raw;
  const rec =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as { last_commit_xid?: unknown; last_id?: unknown })
      : {};
  return {
    lastCommitXid:
      typeof rec.last_commit_xid === "string" && /^\d+$/.test(rec.last_commit_xid)
        ? rec.last_commit_xid
        : "0",
    lastId: typeof rec.last_id === "string" && UUID_RE.test(rec.last_id) ? rec.last_id : NIL_UUID,
  };
}

function computeBackoffMs(attemptCount: number): number {
  const sec = 30 * 2 ** Math.max(0, attemptCount - 1);
  return sec * 1_000;
}

function formatAlertSubject(kind: AlertRuleKind, orgId: string): string {
  return `[Super Token Gateway] ${kind} alert for organization ${orgId}`;
}

function formatMailBody(template: MailJobTemplate, payload: Record<string, unknown>): string {
  if (
    template === "ACCOUNT_ACTIVATION" ||
    (template === "PASSWORD_RESET" &&
      (payload.purpose === "ACCOUNT_ACTIVATION" || payload.kind === "ACCOUNT_ACTIVATION"))
  ) {
    const activationUrl =
      typeof payload.activation_url === "string"
        ? payload.activation_url
        : typeof payload.reset_url === "string"
          ? payload.reset_url
          : "";
    const activationToken =
      typeof payload.activation_token === "string"
        ? payload.activation_token
        : typeof payload.reset_token === "string"
          ? payload.reset_token
          : "";
    const expiresAt = typeof payload.expires_at === "string" ? payload.expires_at : "";
    const orgName = typeof payload.organization_name === "string" ? payload.organization_name : "";
    return [
      `Your Super Token Gateway account${orgName ? ` (${orgName})` : ""} is ready. Please activate your account and set your password using the link below.`,
      ...(activationUrl ? [`Activation link: ${activationUrl}`] : []),
      ...(activationToken ? [`Activation token: ${activationToken}`] : []),
      ...(expiresAt ? [`Expires at (UTC): ${expiresAt}`] : []),
    ].join("\n\n");
  }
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
    const inviteUrl = typeof payload.invite_url === "string" ? payload.invite_url : "";
    const inviteToken = typeof payload.invite_token === "string" ? payload.invite_token : "";
    const expiresAt = typeof payload.expires_at === "string" ? payload.expires_at : "";
    return [
      `You have been invited to join ${orgName || "an organization"} on Super Token Gateway as ${role}.`,
      ...(inviteUrl ? [`Invitation link: ${inviteUrl}`] : []),
      ...(inviteToken ? [`Invitation token: ${inviteToken}`] : []),
      ...(expiresAt ? [`Expires at (UTC): ${expiresAt}`] : []),
    ].join("\n\n");
  }
  if (template === "EMAIL_VERIFY" || (template === "ALERT" && payload.kind === "EMAIL_VERIFY")) {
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
    const todayDay = nowIso.slice(0, 10);
    const todayStartIso = `${todayDay}T00:00:00.000Z`;
    const spentStr = await db.begin("isolation level repeatable read read only", async (tx) => {
      const [wmRow] = await tx<{ value: unknown }[]>`
        SELECT value
        FROM public.platform_settings
        WHERE key = 'usage_rollup_watermark'
      `;
      const wm = parseRollupWatermark(wmRow?.value);
      const wmXid = BigInt(wm.lastCommitXid);
      const loStr = (wm.lastId === MAX_UUID ? wmXid + 1n : wmXid).toString();
      const [row] = await tx<{ spent: string }[]>`
        SELECT (
          coalesce((
            SELECT sum(r.customer_cost_atoms - r.refunded_atoms)
            FROM public.usage_daily_rollups r
            WHERE r.organization_id = ${rule.organization_id}::uuid
              AND r.day = ${todayDay}::date
          ), 0)
          + coalesce((
            SELECT sum(uc.customer_cost_atoms)
            FROM public.usage_charges uc
            WHERE uc.organization_id = ${rule.organization_id}::uuid
              AND uc.created_at >= ${todayStartIso}::timestamptz
              AND uc.created_at <= ${nowIso}::timestamptz
              AND public.xid8_to_int8(uc.commit_xid) >= ${loStr}::bigint
              AND (
                public.xid8_to_int8(uc.commit_xid) > ${wm.lastCommitXid}::bigint
                OR uc.id > ${wm.lastId}::uuid
              )
          ), 0)
        )::text AS spent
      `;
      return row?.spent ?? "0";
    });
    const rawSpent = BigInt(spentStr);
    const spent = rawSpent < 0n ? 0n : rawSpent;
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
  const signingSecret = resolveAlertSigningSecret(options?.webhookSigningSecret);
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

  const pendingWebhooks = await db.begin("isolation level read committed", async (tx) => {
    return await tx<PendingDeliveryRow[]>`
      WITH claimed AS (
        SELECT d.id, d.next_attempt_at
        FROM public.alert_deliveries d
        WHERE d.status = 'PENDING'
          AND d.channel = 'WEBHOOK'
          AND d.next_attempt_at <= ${nowIso}::timestamptz
        ORDER BY d.next_attempt_at ASC, d.id ASC
        LIMIT 50
        FOR UPDATE SKIP LOCKED
      ),
      leased AS (
        UPDATE public.alert_deliveries d
        SET next_attempt_at = GREATEST(now(), ${nowIso}::timestamptz) + interval '2 minutes'
        FROM claimed
        WHERE d.id = claimed.id
        RETURNING d.id, d.rule_id, d.organization_id, d.payload, d.attempts, claimed.next_attempt_at AS sort_at
      )
      SELECT
        l.id,
        l.rule_id,
        l.organization_id,
        r.webhook_url,
        l.payload,
        l.attempts
      FROM leased l
      JOIN public.alert_rules r ON r.id = l.rule_id
      ORDER BY l.sort_at ASC, l.id ASC
    `;
  });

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
              "x-stg-signature": signature,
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

  const pendingMails = await db.begin("isolation level read committed", async (tx) => {
    return await tx<PendingMailRow[]>`
      WITH claimed AS (
        SELECT id, next_attempt_at
        FROM public.mail_jobs
        WHERE status = 'PENDING'
          AND next_attempt_at <= ${nowIso}::timestamptz
        ORDER BY next_attempt_at ASC, id ASC
        LIMIT 50
        FOR UPDATE SKIP LOCKED
      ),
      leased AS (
        UPDATE public.mail_jobs m
        SET next_attempt_at = GREATEST(now(), ${nowIso}::timestamptz) + interval '2 minutes'
        FROM claimed
        WHERE m.id = claimed.id
        RETURNING m.id, m.recipient_email, m.template, m.subject, m.payload, m.attempts, claimed.next_attempt_at AS sort_at
      )
      SELECT id, recipient_email, template, subject, payload, attempts
      FROM leased
      ORDER BY sort_at ASC, id ASC
    `;
  });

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
            payload = payload
              - 'reset_token'
              - 'reset_url'
              - 'invite_token'
              - 'invite_url'
              - 'verify_token'
              - 'verify_url'
              - 'activation_token'
              - 'activation_url'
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
          SET
            status = 'FAILED',
            attempts = ${nextAttempts},
            last_error = ${errMsg},
            payload = payload
              - 'reset_token'
              - 'reset_url'
              - 'invite_token'
              - 'invite_url'
              - 'verify_token'
              - 'verify_url'
              - 'activation_token'
              - 'activation_url'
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
