import {
  createPlatformAdminInputSchema,
  GatewayError,
  userRoleSchema,
  type AuthUserView,
} from "@gateway/contracts";
import type { UserRole } from "@gateway/db";
import type { Hono } from "hono";
import { z } from "zod";
import type { ConsoleDeps, ConsoleEnv } from "../deps.ts";
import {
  createSqlUpdateBuilder,
  extractPgCode,
  getClientIp,
  parseJsonBody,
  parseQuery,
  requireUuid,
  sliceCursorPage,
  TS_ISO_FMT,
  TS_ISO_US_FMT,
  writeAuditLog,
} from "../http.ts";
import { createSessionMiddleware, hashPassword } from "../security.ts";

const updateAdminUserSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    role: userRoleSchema.optional(),
    disabled: z.boolean().optional(),
  })
  .strict();

const adminUsersQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    email: z.string().trim().max(254).optional(),
    role: userRoleSchema.optional(),
    before_created_at: z.iso.datetime({ offset: true }).optional(),
    before_id: z.uuid().optional(),
  })
  .strict()
  .refine((q) => (q.before_created_at === undefined) === (q.before_id === undefined), {
    message: "before_created_at and before_id must be provided together",
  });

export function registerAdminUserManagementRoutes(app: Hono<ConsoleEnv>, deps: ConsoleDeps): void {
  const requireAdmin = createSessionMiddleware(deps.db, deps.config, "admin");

  app.get("/admin/v1/users", requireAdmin, async (c) => {
    const query = parseQuery(c, adminUsersQuerySchema);
    const emailPattern = query.email ? `%${query.email.toLowerCase()}%` : null;
    const roleFilter = query.role ?? null;
    const [rows, [countRow]] = await Promise.all([
      deps.db<
        (AuthUserView & {
          cursor_created_at: string;
          owned_org_count: string;
          member_org_count: string;
          has_external_customer_org: boolean;
        })[]
      >`
        SELECT
          u.id, u.email, u.email_verified, u.name, u.avatar_url, u.role, u.disabled,
          to_char(u.created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at,
          to_char(u.created_at AT TIME ZONE 'UTC', ${TS_ISO_US_FMT}) AS cursor_created_at,
          coalesce((
            SELECT count(*)::bigint
            FROM public.org_members m
            JOIN public.organizations o ON o.id = m.organization_id
            WHERE m.user_id = u.id AND m.role = 'OWNER' AND o.is_internal = false
          ), 0)::text AS owned_org_count,
          coalesce((
            SELECT count(*)::bigint
            FROM public.org_members m
            JOIN public.organizations o ON o.id = m.organization_id
            WHERE m.user_id = u.id AND o.is_internal = false
          ), 0)::text AS member_org_count,
          EXISTS (
            SELECT 1
            FROM public.org_members m
            JOIN public.organizations o ON o.id = m.organization_id
            WHERE m.user_id = u.id AND o.is_internal = false
          ) AS has_external_customer_org
        FROM public.users u
        WHERE (${emailPattern}::text IS NULL OR u.email LIKE ${emailPattern}::text)
          AND (${roleFilter}::text IS NULL OR u.role = ${roleFilter}::text)
          AND (
            ${query.before_created_at ?? null}::timestamptz IS NULL
            OR (u.created_at, u.id) < (${query.before_created_at ?? null}::timestamptz, ${query.before_id ?? null}::uuid)
          )
        ORDER BY u.created_at DESC, u.id DESC
        LIMIT ${query.limit + 1}
      `,
      deps.db<{ total: string }[]>`
        SELECT count(*)::text AS total
        FROM public.users
        WHERE (${emailPattern}::text IS NULL OR email LIKE ${emailPattern}::text)
          AND (${roleFilter}::text IS NULL OR role = ${roleFilter}::text)
      `,
    ]);
    const page = sliceCursorPage(
      rows,
      query.limit,
      (last) => ({ before_created_at: last.cursor_created_at, before_id: last.id }),
      (row) => ({
        id: row.id,
        email: row.email,
        email_verified: row.email_verified,
        name: row.name,
        avatar_url: row.avatar_url,
        role: row.role,
        disabled: row.disabled,
        created_at: row.created_at,
        owned_org_count: Number(row.owned_org_count),
        member_org_count: Number(row.member_org_count),
        has_external_customer_org: Boolean(row.has_external_customer_org),
      }),
    );
    return c.json({
      items: page.items,
      next_cursor: page.nextCursor,
      total: Number(countRow?.total ?? "0"),
    });
  });

  app.post("/admin/v1/platform-admins", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const input = await parseJsonBody(c, createPlatformAdminInputSchema);
    const ip = getClientIp(c);

    const [existing] = await deps.db<{ id: string }[]>`
      SELECT id FROM public.users WHERE email = ${input.email}
    `;
    if (existing) {
      throw new GatewayError(409, "email_already_registered", "Email is already registered");
    }

    const passwordHash = await hashPassword(input.password);
    const user = await deps.db.begin("isolation level read committed", async (tx) => {
      let created: AuthUserView | undefined;
      try {
        [created] = await tx<AuthUserView[]>`
          INSERT INTO public.users (email, email_verified, password_hash, name, role)
          VALUES (${input.email}, true, ${passwordHash}, ${input.name}, 'SUPER_ADMIN')
          RETURNING
            id, email, email_verified, name, avatar_url, role, disabled,
            to_char(created_at AT TIME ZONE 'UTC', ${TS_ISO_FMT}) AS created_at
        `;
      } catch (error) {
        if (extractPgCode(error) === "23505") {
          throw new GatewayError(409, "email_already_registered", "Email is already registered");
        }
        throw error;
      }
      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "platform_admin.create",
        targetType: "user",
        targetId: created!.id,
        payload: { email: created!.email, name: created!.name, role: "SUPER_ADMIN" },
        ip,
      });
      return created!;
    });
    return c.json({ user }, 201);
  });

  app.patch("/admin/v1/users/:userId", requireAdmin, async (c) => {
    const auth = c.get("auth")!;
    const userId = requireUuid(c.req.param("userId"), "userId");
    const input = await parseJsonBody(c, updateAdminUserSchema);
    if (userId === auth.user.id && (input.disabled === true || input.role === "USER")) {
      throw new GatewayError(
        409,
        "cannot_modify_self",
        "Cannot disable or demote your own admin account",
      );
    }

    const update = createSqlUpdateBuilder();
    if (input.name !== undefined) update.set("name", input.name);
    if (input.role !== undefined) update.set("role", input.role);
    if (input.disabled !== undefined) update.set("disabled", input.disabled);
    if (update.isEmpty()) {
      throw new GatewayError(400, "validation_error", "At least one field must be provided");
    }

    const userIdParam = update.addParam(userId);
    const ip = getClientIp(c);
    const result = await deps.db.begin("isolation level read committed", async (tx) => {
      const lockedUsers = await tx<
        { id: string; name: string; role: UserRole; disabled: boolean }[]
      >`
        SELECT id, name, role, disabled
        FROM public.users
        WHERE id = ${userId}::uuid OR (role = 'SUPER_ADMIN' AND disabled = false)
        ORDER BY id ASC
        FOR UPDATE
      `;
      const target = lockedUsers.find((u) => u.id === userId);
      if (!target) throw new GatewayError(404, "user_not_found", "User not found");

      const nextRole = input.role ?? target.role;
      const nextDisabled = input.disabled ?? target.disabled;
      if (target.role !== "SUPER_ADMIN" && nextRole === "SUPER_ADMIN") {
        const [extLink] = await tx<{ has_external: boolean }[]>`
          SELECT EXISTS (
            SELECT 1
            FROM public.org_members m
            JOIN public.organizations o ON o.id = m.organization_id
            WHERE m.user_id = ${userId}::uuid
              AND o.is_internal = false
          ) AS has_external
        `;
        if (extLink?.has_external) {
          throw new GatewayError(
            409,
            "external_customer_cannot_be_promoted",
            "External customer accounts cannot be promoted to SUPER_ADMIN; create a dedicated platform admin instead",
          );
        }
      }
      if (
        target.role === "SUPER_ADMIN" &&
        !target.disabled &&
        (nextDisabled === true || nextRole !== "SUPER_ADMIN")
      ) {
        const otherActiveSuperAdmins = lockedUsers.filter(
          (u) => u.id !== userId && u.role === "SUPER_ADMIN" && !u.disabled,
        ).length;
        if (otherActiveSuperAdmins < 1) {
          throw new GatewayError(
            409,
            "last_super_admin",
            "Cannot demote or disable the last active SUPER_ADMIN",
          );
        }
      }

      const [row] = await tx.unsafe<AuthUserView[]>(
        `UPDATE public.users
         SET ${update.toSetClause()}
         WHERE id = ${userIdParam}::uuid
         RETURNING
           id, email, email_verified, name, avatar_url, role, disabled,
           to_char(created_at AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS created_at`,
        update.params,
      );
      if (!row) throw new GatewayError(404, "user_not_found", "User not found");

      const revokedHashes: string[] = [];
      if (input.disabled === true) {
        await tx`DELETE FROM public.sessions WHERE user_id = ${userId}::uuid`;
        const keys = await tx<{ key_hash: string }[]>`
          UPDATE public.api_keys
          SET enabled = false, revoked_at = COALESCE(revoked_at, now())
          WHERE member_user_id = ${userId}::uuid
            OR organization_id IN (
              SELECT o.id
              FROM public.organizations o
              JOIN public.org_members m ON m.organization_id = o.id
              WHERE m.user_id = ${userId}::uuid
                AND o.kind = 'PERSONAL'
                AND m.role = 'OWNER'
            )
          RETURNING key_hash
        `;
        for (const k of keys) revokedHashes.push(k.key_hash);
      }

      const changes: Record<string, { before: unknown; after: unknown }> = {};
      if (input.name !== undefined && input.name !== target.name) {
        changes.name = { before: target.name, after: input.name };
      }
      if (input.role !== undefined && input.role !== target.role) {
        changes.role = { before: target.role, after: input.role };
      }
      if (input.disabled !== undefined && input.disabled !== target.disabled) {
        changes.disabled = { before: target.disabled, after: input.disabled };
      }

      await writeAuditLog(tx, {
        actorUserId: auth.user.id,
        action: "user.update",
        targetType: "user",
        targetId: userId,
        payload: {
          updated_fields: Object.keys(input),
          changes,
          revoked_api_keys: revokedHashes.length,
        },
        ip,
      });
      return { user: row, revokedHashes };
    });

    if (result.revokedHashes.length > 0) {
      await deps.invalidator.revokeApiKeyHashes(result.revokedHashes);
    }
    return c.json({ user: result.user });
  });
}
