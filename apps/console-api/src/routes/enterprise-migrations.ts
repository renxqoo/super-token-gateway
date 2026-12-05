import { Hono } from "hono";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { recordAuditLog } from "../auth.ts";
import { createConsoleDrizzle } from "../db/schema.ts";
import { LOCK_NS } from "../sync-state.ts";
import { syncEnterpriseMember } from "../enterprise-members.ts";
import {
  parseJsonBody,
  parseUuid,
  requirePlatformAdmin,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const requestSchema = z.strictObject({
  operation_id: z.uuid(),
  reason: z.string().trim().min(1).max(500),
});
type Migration = {
  org_id: string;
  operation_id: string;
  billing_account_id: string;
  actor_id: string;
  reason: string;
  created_at: Date;
  pending_credit: boolean;
  pending_members: number;
  pending_keys: number;
};

export function createEnterpriseMigrationRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const admin = requirePlatformAdmin(deps);
  const path = "/enterprise-migrations/:orgId";

  async function state(orgId: string) {
    const [migration] = await deps.db<Migration[]>`
      SELECT m.*, EXISTS (SELECT 1 FROM public.billing_account_credit_policies c WHERE c.billing_account_id=m.billing_account_id AND c.enterprise_reset_pending) AS pending_credit,
        (SELECT count(*)::int FROM public.org_members u WHERE u.org_id = m.org_id AND NOT u.enterprise_synced) AS pending_members,
        (SELECT count(*)::int FROM public.api_key_records k WHERE k.billing_account_id = m.billing_account_id
          AND k.enterprise_member_id IS NULL AND (k.enabled OR k.synced_revision < k.desired_revision)) AS pending_keys
      FROM public.enterprise_legacy_migrations m WHERE m.org_id = ${orgId}
    `;
    if (!migration) throw new GatewayError(404, "not_found", "Enterprise migration not found");
    return {
      ...migration,
      status:
        migration.pending_credit || migration.pending_members || migration.pending_keys
          ? "SYNCING"
          : "READY",
    };
  }
  app.get(path, admin, async (c) => c.json(await state(parseUuid(c.req.param("orgId"), "orgId"))));
  app.post(path, admin, async (c) => {
    const actor = c.get("user");
    const orgId = parseUuid(c.req.param("orgId"), "orgId");
    const body = await parseJsonBody(c, requestSchema);
    const operationId = body.operation_id.toLowerCase();
    const accountId = await deps.db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(88421001)`;
      const [previous] = await tx<Migration[]>`
        SELECT * FROM public.enterprise_legacy_migrations WHERE org_id = ${orgId}
      `;
      if (previous) {
        if (
          previous.operation_id !== operationId ||
          previous.actor_id !== actor.id ||
          previous.reason !== body.reason
        ) {
          throw new GatewayError(409, "enterprise_migration_conflict", "Migration already exists");
        }
        return previous.billing_account_id;
      }
      const [organization] = await tx`
        SELECT kind, status, inference_target_status, inference_revision, inference_synced_revision
        FROM public.organizations WHERE id = ${orgId} FOR UPDATE
      `;
      if (organization?.kind !== "ENTERPRISE")
        throw new GatewayError(404, "not_found", "Enterprise not found");
      if (
        organization.status !== "SUSPENDED" ||
        organization.inference_target_status !== "SUSPENDED" ||
        organization.inference_revision !== organization.inference_synced_revision
      )
        throw new GatewayError(
          409,
          "enterprise_migration_conflict",
          "Suspend enterprise and confirm Gateway state first",
        );
      const accounts = await tx<{ id: string; enterprise_managed: boolean }[]>`
        SELECT id, enterprise_managed FROM public.billing_accounts WHERE org_id = ${orgId}
      `;
      if (accounts.length !== 1 || accounts[0]!.enterprise_managed) {
        throw new GatewayError(
          409,
          "enterprise_migration_conflict",
          "Migration requires one legacy billing account",
        );
      }
      const id = accounts[0]!.id;
      await tx`SELECT pg_advisory_xact_lock(${LOCK_NS.billingAccount},hashtext(${id}))`;
      await tx`
        INSERT INTO public.enterprise_legacy_migrations (org_id, operation_id, billing_account_id, actor_id, reason)
        VALUES (${orgId}, ${operationId}, ${id}, ${actor.id}, ${body.reason})
      `;
      await tx`INSERT INTO public.billing_account_credit_policies (billing_account_id,enterprise_reset_pending)
        VALUES (${id},true) ON CONFLICT (billing_account_id) DO UPDATE SET
        credit_limit_mode='INHERIT',custom_credit_limit_atoms=NULL,enterprise_reset_pending=true,
        gateway_write=NULL,desired_revision=billing_account_credit_policies.desired_revision+1,
        sync_status='PENDING',last_sync_error=NULL,updated_at=now()`;
      await tx`UPDATE public.billing_accounts SET enterprise_managed = true WHERE id = ${id}`;
      await tx`
        UPDATE public.api_key_records SET enabled = false, revoked_at = clock_timestamp(),
          desired_revision = desired_revision + 1, sync_status = 'PENDING', updated_at = clock_timestamp()
        WHERE billing_account_id = ${id} AND (enabled OR revoked_at IS NULL)
      `;
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor,
        orgId,
        action: "enterprise.legacy_migration",
        targetType: "billing_account",
        targetId: id,
        metadata: { operation_id: operationId, reason: body.reason },
      });
      return id;
    });
    if ((await state(orgId)).pending_credit) {
      try {
        await deps.sync.admission.ensureBillingAccountSynced(accountId);
        await deps.sync.creditPolicy.syncAccountCreditPolicy(accountId);
      } catch (err) {
        if (!(await state(orgId)).pending_credit) throw err;
      }
    }
    const [members, keys] = await Promise.all([
      deps.db<{ scope_id: string }[]>`
        SELECT scope_id FROM public.org_members WHERE org_id = ${orgId} AND NOT enterprise_synced
        ORDER BY (role = 'OWNER') DESC, scope_id LIMIT 10
      `,
      deps.db<{ id: string }[]>`
        SELECT id FROM public.api_key_records WHERE billing_account_id = ${accountId}
          AND enterprise_member_id IS NULL AND synced_revision < desired_revision ORDER BY id LIMIT 10
      `,
    ]);
    for (const member of members)
      await syncEnterpriseMember(deps, member.scope_id).catch(() => undefined);
    for (const key of keys) await deps.sync.admission.syncApiKey(key.id).catch(() => undefined);
    const migration = await state(orgId);
    return c.json(migration, migration.status === "READY" ? 200 : 202);
  });
  return app;
}
