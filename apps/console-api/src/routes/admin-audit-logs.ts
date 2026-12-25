import type { UserRole } from "@gateway/db";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import { parseJsonField, parseQuery, sliceCursorPage, TS_ISO_FMT, TS_ISO_US_FMT } from "../http.ts";
import { createSessionMiddleware } from "../security.ts";

const auditLogsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    action: z.string().trim().max(128).optional(),
    target_type: z.string().trim().max(64).optional(),
    actor_user_id: z.uuid().optional(),
    organization_id: z.uuid().optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

type AuditLogRow = {
  id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  actor_name: string | null;
  actor_role: UserRole | null;
  organization_id: string | null;
  organization_name: string | null;
  organization_slug: string | null;
  action: string;
  target_type: string;
  target_id: string;
  payload: Record<string, unknown> | string;
  ip: string | null;
  created_at: string;
};

export function registerAdminAuditLogRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/audit-logs", requireAdmin, async (c) => {
    const query = parseQuery(c, auditLogsQuerySchema);
    const rows = await deps.db<(AuditLogRow & { cursor_created_at: string })[]>`
      SELECT
        l.id,
        l.actor_user_id,
        u.email AS actor_email,
        u.name AS actor_name,
        u.role AS actor_role,
        l.organization_id,
        o.name AS organization_name,
        o.slug AS organization_slug,
        l.action,
        l.target_type,
        l.target_id,
        l.payload,
        l.ip,
        to_char(l.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
        to_char(l.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_created_at
      FROM public.admin_audit_logs l
      LEFT JOIN public.users u ON u.id = l.actor_user_id
      LEFT JOIN public.organizations o ON o.id = l.organization_id
      WHERE (${query.action ?? null}::text IS NULL OR l.action = ${query.action ?? null}::text)
        AND (${query.target_type ?? null}::text IS NULL OR l.target_type = ${query.target_type ?? null}::text)
        AND (${query.actor_user_id ?? null}::uuid IS NULL OR l.actor_user_id = ${query.actor_user_id ?? null}::uuid)
        AND (${query.organization_id ?? null}::uuid IS NULL OR l.organization_id = ${query.organization_id ?? null}::uuid)
        AND (
          ${query.before_created_at ?? null}::timestamptz IS NULL
          OR (l.created_at, l.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
        )
      ORDER BY l.created_at DESC, l.id DESC
      LIMIT ${query.limit + 1}
    `;
    const page = sliceCursorPage(
      rows,
      query.limit,
      (last) => ({ before_created_at: last.cursor_created_at, before_id: last.id }),
      ({ cursor_created_at: _cursorCreatedAt, ...row }) => ({
        ...row,
        payload: parseJsonField<Record<string, unknown>>(row.payload, {}),
      }),
    );
    return c.json({ items: page.items, next_cursor: page.nextCursor });
  });
}
