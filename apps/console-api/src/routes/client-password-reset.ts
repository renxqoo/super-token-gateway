import {
  GatewayError,
  passwordResetConfirmInputSchema,
  passwordResetRequestInputSchema,
} from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import type { Hono } from "hono";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { getClientIp, parseJsonBody, parseJsonField, writeAuditLog } from "../http.ts";
import { generateOpaqueToken, hashPassword, hashSessionToken } from "../security.ts";

const PASSWORD_RESET_TTL_MS = 30 * 60_000;

type ResetMailRow = {
  id: string;
  recipient_email: string;
  payload: Record<string, unknown> | string;
};

export function registerClientPasswordResetRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  app.post("/api/v1/auth/password-reset/request", async (c) => {
    const input = await parseJsonBody(c, passwordResetRequestInputSchema);
    const ip = getClientIp(c);
    const [user] = await deps.db<{ id: string; email: string; disabled: boolean }[]>`
      SELECT id, email, disabled
      FROM public.users
      WHERE email = ${input.email}
    `;
    if (!user || user.disabled) {
      return c.json({ accepted: true }, 202);
    }

    const resetToken = generateOpaqueToken(32);
    const tokenHash = hashSessionToken(resetToken, deps.config.keyPepper);
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString();
    const clientOrigin = deps.config.clientOrigins[0] ?? "http://127.0.0.1:5174";
    const resetUrl = `${clientOrigin}/reset-password?token=${encodeURIComponent(resetToken)}`;

    await deps.db.begin("isolation level read committed", async (tx) => {
      await tx`
        UPDATE public.mail_jobs
        SET payload = (payload - 'reset_token' - 'reset_url') || ${tx.json({ used_at: nowIso, superseded: true })}
        WHERE template = 'PASSWORD_RESET'
          AND recipient_email = ${user.email}
          AND payload->>'used_at' IS NULL
      `;

      const mailId = fastUuidV7();
      await tx`
        INSERT INTO public.mail_jobs (
          id, recipient_email, template, subject, payload, status, attempts, next_attempt_at
        )
        VALUES (
          ${mailId}::uuid,
          ${user.email},
          'PASSWORD_RESET',
          'Reset your Super Token Gateway password',
          ${tx.json({
            user_id: user.id,
            token_hash: tokenHash,
            reset_token: resetToken,
            reset_url: resetUrl,
            expires_at: expiresAt,
            used_at: null,
          })},
          'PENDING',
          0,
          now()
        )
      `;

      await writeAuditLog(tx, {
        actorUserId: user.id,
        action: "auth.password_reset_request",
        targetType: "user",
        targetId: user.id,
        payload: { mail_job_id: mailId, expires_at: expiresAt },
        ip,
      });
    });

    return c.json({ accepted: true }, 202);
  });

  app.post("/api/v1/auth/password-reset/confirm", async (c) => {
    const input = await parseJsonBody(c, passwordResetConfirmInputSchema);
    const tokenHash = hashSessionToken(input.token, deps.config.keyPepper);
    const newPasswordHash = await hashPassword(input.new_password);
    const ip = getClientIp(c);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    await deps.db.begin("isolation level read committed", async (tx) => {
      const [mailRow] = await tx<ResetMailRow[]>`
        SELECT id, recipient_email, payload
        FROM public.mail_jobs
        WHERE template = 'PASSWORD_RESET'
          AND payload->>'token_hash' = ${tokenHash}
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE
      `;
      if (!mailRow) {
        throw new GatewayError(400, "invalid_reset_token", "Password reset token is invalid");
      }
      const payload = parseJsonField<Record<string, unknown>>(mailRow.payload, {});
      if (payload.used_at !== null && payload.used_at !== undefined) {
        throw new GatewayError(
          400,
          "invalid_reset_token",
          "Password reset token has already been used",
        );
      }
      const expiresAtMs =
        typeof payload.expires_at === "string" ? Date.parse(payload.expires_at) : Number.NaN;
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
        throw new GatewayError(400, "reset_token_expired", "Password reset token has expired");
      }
      const userId = typeof payload.user_id === "string" ? payload.user_id : "";
      if (!userId) {
        throw new GatewayError(400, "invalid_reset_token", "Password reset token is invalid");
      }

      const [user] = await tx<{ id: string; disabled: boolean }[]>`
        SELECT id, disabled
        FROM public.users
        WHERE id = ${userId}::uuid
        FOR UPDATE
      `;
      if (!user) {
        throw new GatewayError(400, "invalid_reset_token", "Password reset token is invalid");
      }
      if (user.disabled) {
        throw new GatewayError(403, "account_disabled", "User account is disabled");
      }

      await tx`
        UPDATE public.users
        SET password_hash = ${newPasswordHash}, email_verified = true
        WHERE id = ${user.id}::uuid
      `;

      await tx`
        UPDATE public.mail_jobs
        SET payload = (payload - 'reset_token' - 'reset_url') || ${tx.json({ used_at: nowIso })}
        WHERE template = 'PASSWORD_RESET'
          AND recipient_email = ${mailRow.recipient_email}
          AND (id = ${mailRow.id}::uuid OR payload->>'used_at' IS NULL)
      `;

      const revokedSessions = await tx<{ id: string }[]>`
        DELETE FROM public.sessions
        WHERE user_id = ${user.id}::uuid
        RETURNING id
      `;

      await writeAuditLog(tx, {
        actorUserId: user.id,
        action: "auth.password_reset_confirm",
        targetType: "user",
        targetId: user.id,
        payload: {
          mail_job_id: mailRow.id,
          revoked_sessions_count: revokedSessions.length,
        },
        ip,
      });
    });

    return c.json({ reset: true });
  });
}
