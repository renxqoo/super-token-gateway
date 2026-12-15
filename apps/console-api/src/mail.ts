import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import type { ConsoleConfig } from "./config.ts";

export type RuntimeMailConfig = {
  url: string;
  token: string;
  from: string;
  portalUrl: string;
  encryptionKey: string;
  inviteHourlyLimit?: number;
};

type MailConfig = RuntimeMailConfig;
type Mail = { from: string; to: string[]; subject: string; text: string };

export function requireMail(
  config: ConsoleConfig,
  resolved?: RuntimeMailConfig | null,
): MailConfig {
  const effective = resolved ?? config.mail;
  if (!effective)
    throw new GatewayError(503, "mail_unavailable", "Invitation email is not configured");
  return effective;
}

function seal(key: string, data: Mail) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64");
}

function open(key: string, sealed: string): string {
  const buffer = Buffer.from(sealed, "base64");
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), buffer.subarray(0, 12));
  cipher.setAuthTag(buffer.subarray(12, 28));
  return Buffer.concat([cipher.update(buffer.subarray(28)), cipher.final()]).toString("utf8");
}

export async function queueInvitationMail(
  tx: SQL,
  config: MailConfig,
  input: {
    kind: "ACCOUNT_ACTIVATION" | "MEMBER_INVITATION";
    id: string;
    email: string;
    expiresAt: Date;
    token: string;
    details?: string;
    enterpriseId?: string;
  },
) {
  if (input.enterpriseId) {
    const hourlyLimit = config.inviteHourlyLimit ?? 1000;
    await tx`SELECT pg_advisory_xact_lock(88421012, hashtext(${input.enterpriseId}))`;
    const [usage] = await tx<{ sent: number }[]>`
      SELECT count(*)::int AS sent FROM public.console_mail_jobs j
      JOIN public.org_invitations i ON i.id = j.resource_id
      WHERE i.org_id = ${input.enterpriseId} AND j.kind = 'MEMBER_INVITATION'
        AND NOT (i.status = 'REVOKED' AND j.sent_at IS NULL)
        AND j.created_at > clock_timestamp() - interval '1 hour'
    `;
    if ((usage?.sent ?? 0) >= hourlyLimit) {
      throw new GatewayError(429, "invitation_rate_limited", "Enterprise invitation limit reached");
    }
  }
  const activation = input.kind === "ACCOUNT_ACTIVATION";
  const url = new URL(activation ? "/activate" : "/join", config.portalUrl);
  url.hash = new URLSearchParams({ invitation: input.token }).toString();
  const subject = activation ? "Activate your gateway account" : "Join an enterprise workspace";
  const text = `${subject}\n\n${input.details ? `${input.details}\n\n` : ""}${url.href}\n\nExpires ${input.expiresAt.toISOString()}`;
  const ciphertext = seal(config.encryptionKey, {
    from: config.from,
    to: [input.email],
    subject,
    text,
  });
  const [job] = await tx<{ id: string }[]>`
    INSERT INTO public.console_mail_jobs (id, resource_id, kind, ciphertext, expires_at)
    VALUES (${crypto.randomUUID()}, ${input.id}, ${input.kind}, ${ciphertext}, ${input.expiresAt})
    RETURNING id
  `;
  return job!.id;
}

export async function queueVerificationMail(
  tx: SQL,
  config: MailConfig,
  input: {
    kind: "EMAIL_VERIFICATION" | "PASSWORD_RESET";
    id: string;
    email: string;
    code: string;
    expiresAt: Date;
  },
) {
  const subject =
    input.kind === "EMAIL_VERIFICATION" ? "Your verification code" : "Reset your account password";
  const text =
    input.kind === "EMAIL_VERIFICATION"
      ? `Your verification code is: ${input.code}\n\nThis code expires at ${input.expiresAt.toISOString()}.`
      : `Your password reset code is: ${input.code}\n\nThis code expires at ${input.expiresAt.toISOString()}. If you did not request this, ignore this email.`;
  const ciphertext = seal(config.encryptionKey, {
    from: config.from,
    to: [input.email],
    subject,
    text,
  });
  const [job] = await tx<{ id: string }[]>`
    INSERT INTO public.console_mail_jobs (id, resource_id, kind, ciphertext, expires_at)
    VALUES (${crypto.randomUUID()}, ${input.id}, ${input.kind}, ${ciphertext}, ${input.expiresAt})
    RETURNING id
  `;
  return job!.id;
}

export async function cancelInvitationMail(
  tx: SQL,
  resourceId: string,
  kind: "ACCOUNT_ACTIVATION" | "MEMBER_INVITATION",
) {
  await tx`
    UPDATE public.console_mail_jobs SET ciphertext = NULL, claim = NULL
    WHERE resource_id = ${resourceId} AND kind = ${kind} AND ciphertext IS NOT NULL
  `;
}

export async function deliverConsoleMail(
  db: SQL,
  config: MailConfig,
  sender: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return 0;
  await db`
    UPDATE public.console_mail_jobs SET ciphertext = NULL, claim = NULL
    WHERE id IN (
      SELECT id FROM public.console_mail_jobs WHERE ciphertext IS NOT NULL AND
        (expires_at <= clock_timestamp() OR (attempts >= 8 AND due_at <= clock_timestamp()))
      ORDER BY expires_at LIMIT 100 FOR NO KEY UPDATE SKIP LOCKED
    )
  `;
  const claim = crypto.randomUUID();
  const jobs = await db<{ id: string; attempts: number; ciphertext: string }[]>`
    UPDATE public.console_mail_jobs SET attempts = attempts + 1, claim = ${claim},
      due_at = clock_timestamp() + interval '2 minutes'
    WHERE id IN (
      SELECT id FROM public.console_mail_jobs WHERE ciphertext IS NOT NULL AND due_at <= clock_timestamp()
        AND expires_at > clock_timestamp() AND attempts < 8
      ORDER BY due_at, id LIMIT 50 FOR NO KEY UPDATE SKIP LOCKED
    )
    RETURNING id, attempts, ciphertext
  `;
  const sendOne = async (job: { id: string; attempts: number; ciphertext: string }) => {
    if (signal?.aborted) return;
    let delivered = false;
    try {
      const timeout = AbortSignal.timeout(4_000);
      const response = await sender(config.url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/json",
          "idempotency-key": job.id,
        },
        body: open(config.encryptionKey, job.ciphertext),
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      delivered = response.ok;
      await response.body?.cancel();
    } catch {}
    await db`
      UPDATE public.console_mail_jobs
      SET claim = NULL,
        sent_at = CASE WHEN ${delivered} THEN clock_timestamp() ELSE NULL END,
        ciphertext = CASE WHEN ${delivered} OR attempts >= 8 THEN NULL ELSE ciphertext END,
        due_at = clock_timestamp() + make_interval(secs => ${Math.min(1800, 2 ** job.attempts * 5)})
      WHERE id = ${job.id} AND claim = ${claim}
    `;
  };
  let nextIndex = 0;
  const workerCount = Math.min(5, jobs.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < jobs.length) {
        if (signal?.aborted) return;
        const job = jobs[nextIndex++]!;
        await sendOne(job);
      }
    }),
  );
  return jobs.length;
}
