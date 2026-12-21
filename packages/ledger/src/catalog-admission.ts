import { DomainError, SERVICE_POINTS } from "@gateway/kernel";
import type {
  ApiKeyRecord,
  BillingAccountRecord,
  BillingAccountRoutingPreferences,
  SpendLimitWindow,
} from "./types.ts";
import { sql, and, eq } from "drizzle-orm";
import { billingAccounts, wallets, apiKeys, createDrizzle, type LedgerDrizzle } from "./schema.ts";
import { bumpEpoch } from "./catalog-epoch.ts";
import {
  flushAndInvalidateApiKeyLeasesTx,
  keySpendColumns,
  moveApiKeySpendWindow,
  toKeySpendRow,
} from "./key-spend.ts";
import { apiKeyRecord, billingAccountRecord } from "./catalog-records.ts";
import type { SQL } from "bun";

export function createCatalogAdmissionOperations({ db, orm }: { db: SQL; orm: LedgerDrizzle }) {
  return {
    async setConsoleOrganizationAdmission(
      organizationId: string,
      suspended: boolean,
      revision: number,
    ) {
      const rows = await db`
        INSERT INTO public.console_organization_admission (organization_id, suspended, source_revision)
        VALUES (${organizationId}, ${suspended}, ${revision})
        ON CONFLICT (organization_id) DO UPDATE SET
          suspended = EXCLUDED.suspended,
          source_revision = EXCLUDED.source_revision
        WHERE console_organization_admission.source_revision < EXCLUDED.source_revision
           OR (console_organization_admission.source_revision = EXCLUDED.source_revision
               AND console_organization_admission.suspended = EXCLUDED.suspended)
        RETURNING source_revision
      `;
      if (!rows[0])
        throw new DomainError(
          "stale_revision",
          "Organization admission revision conflicts with Gateway",
        );
      return { source_revision: revision };
    },

    async getConsoleAdmission(
      organizationId: string,
      externalRef: string,
      billingAccountId: string,
      key: Pick<
        ApiKeyRecord,
        | "id"
        | "verifier"
        | "role"
        | "allowed_cidrs"
        | "models"
        | "operations"
        | "spend_limit_atoms"
        | "spend_limit_window"
        | "enterprise_member_id"
      >,
    ) {
      const [row] = await db<
        {
          billing_account_enabled: boolean;
          key_enabled: boolean;
          key_policy_matches: boolean;
          suspended: boolean;
        }[]
      >`SELECT p.enabled AS billing_account_enabled,
          k.enabled AND (k.expires_at IS NULL OR k.expires_at > now())
            AND (e.billing_account_id IS NULL OR (m.id IS NOT NULL AND m.revoked_at IS NULL AND NOT m.suspended)) AS key_enabled,
          (k.verifier = ${key.verifier} AND k.role = ${key.role}
            AND k.allowed_cidrs = ${key.allowed_cidrs}::text[]
            AND k.models = ${key.models}::text[]
            AND k.operations = ${key.operations}::text[]
            AND k.spend_limit_atoms IS NOT DISTINCT FROM ${key.spend_limit_atoms}::numeric
            AND k.spend_limit_window = ${key.spend_limit_window}
            AND k.enterprise_member_id IS NOT DISTINCT FROM ${key.enterprise_member_id ?? null}::uuid) AS key_policy_matches,
          coalesce(o.suspended, false) AS suspended
        FROM public.billing_accounts p
        JOIN public.api_keys k ON k.billing_account_id = p.id AND k.id = ${key.id}
        LEFT JOIN public.enterprise_accounts e ON e.billing_account_id = p.id
        LEFT JOIN public.enterprise_members m ON m.id = k.enterprise_member_id AND m.billing_account_id = p.id
        LEFT JOIN public.console_organization_admission o ON o.organization_id = ${organizationId}
        WHERE p.id = ${billingAccountId} AND p.external_ref = ${externalRef}`;
      return row;
    },

    async upsertBillingAccount(input: {
      id?: string;
      external_ref?: string | null;
      customer_group_id?: string | null;
      routing_preferences?: BillingAccountRoutingPreferences;
      name: string;
      currency?: string;
      rpm: number;
      tpm: number;
      concurrency: number;
      enabled?: boolean;
      source_revision?: number;
    }): Promise<BillingAccountRecord & { config_epoch: number; source_revision: number }> {
      const id = input.id ?? crypto.randomUUID();
      const currency = input.currency ?? "USD";
      const externalRef = input.external_ref ?? null;
      const customerGroupId = input.customer_group_id ?? null;
      const routingPreferences = input.routing_preferences;
      const enabled = input.enabled ?? true;
      const sourceRev = input.source_revision;
      const bindingChangeAllowed = sql`(${billingAccounts.externalRef} IS NULL
        OR ${billingAccounts.externalRef} NOT LIKE 'console:org:%'
        OR ${billingAccounts.externalRef} IS NOT DISTINCT FROM ${externalRef})`;
      const canUpdate = and(
        sql`(${billingAccounts.currency} = ${SERVICE_POINTS}) = ${currency === SERVICE_POINTS}`,
        sourceRev !== undefined
          ? sql`${billingAccounts.sourceRevision} <= ${sourceRev}`
          : undefined,
        input.external_ref !== undefined ? bindingChangeAllowed : undefined,
      );
      return orm.transaction(async (tx) => {
        const rows = await tx
          .insert(billingAccounts)
          .values({
            id,
            externalRef,
            customerGroupId,
            ...(routingPreferences !== undefined ? { routingPreferences } : {}),
            name: input.name,
            currency,
            rpm: input.rpm,
            tpm: input.tpm,
            concurrency: input.concurrency,
            enabled,
            ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
          })
          .onConflictDoUpdate({
            target: billingAccounts.id,
            ...(canUpdate ? { setWhere: canUpdate } : {}),
            set: {
              externalRef:
                input.external_ref !== undefined
                  ? externalRef
                  : sql`CASE WHEN ${billingAccounts.externalRef} LIKE 'console:org:%' THEN ${billingAccounts.externalRef} ELSE NULL END`,
              ...(input.customer_group_id !== undefined ? { customerGroupId } : {}),
              ...(routingPreferences !== undefined ? { routingPreferences } : {}),
              name: input.name,
              currency,
              rpm: input.rpm,
              tpm: input.tpm,
              concurrency: input.concurrency,
              enabled,
              ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
              updatedAt: sql`now()`,
            },
          })
          .returning();
        if (!rows[0]) {
          const [existing] = await tx
            .select({
              externalRef: billingAccounts.externalRef,
              currency: billingAccounts.currency,
            })
            .from(billingAccounts)
            .where(eq(billingAccounts.id, id));
          if (
            input.external_ref !== undefined &&
            existing?.externalRef?.startsWith("console:org:") &&
            existing.externalRef !== externalRef
          ) {
            throw new DomainError(
              "console_billing_account_binding_conflict",
              "Console billing account organization binding is immutable",
            );
          }
          if (
            existing &&
            (existing.currency === SERVICE_POINTS) !== (currency === SERVICE_POINTS)
          ) {
            throw new DomainError(
              "billing_unit_conflict",
              "Create a separate account to change between currency and points",
            );
          }
          throw new DomainError(
            "stale_revision",
            "Incoming billing account revision is older than current Gateway revision",
          );
        }
        await tx
          .insert(wallets)
          .values({
            id: crypto.randomUUID(),
            billingAccountId: id,
            currency,
          })
          .onConflictDoNothing({ target: [wallets.billingAccountId, wallets.currency] });
        const epoch = await bumpEpoch(tx);
        const r = rows[0]!;
        return {
          ...billingAccountRecord(r),
          source_revision: r.sourceRevision,
          config_epoch: epoch,
        };
      });
    },

    async setBillingAccountCustomerGroup(
      id: string,
      customerGroupId: string | null,
      sourceRevision?: number,
    ): Promise<BillingAccountRecord & { config_epoch: number; source_revision: number }> {
      return orm.transaction(async (tx) => {
        const rows = await tx
          .update(billingAccounts)
          .set({
            customerGroupId,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(billingAccounts.id, id),
              sourceRevision === undefined
                ? undefined
                : eq(billingAccounts.sourceRevision, sourceRevision),
            ),
          )
          .returning();
        const r = rows[0];
        if (!r) {
          const [existing] = await tx
            .select({ id: billingAccounts.id })
            .from(billingAccounts)
            .where(eq(billingAccounts.id, id));
          if (!existing) throw new DomainError("not_found", "Billing account not found");
          throw new DomainError(
            "stale_revision",
            "Billing account revision does not match Gateway",
          );
        }
        const epoch = await bumpEpoch(tx);
        return {
          ...billingAccountRecord(r),
          source_revision: r.sourceRevision,
          config_epoch: epoch,
        };
      });
    },

    async upsertApiKey(input: {
      id?: string;
      billing_account_id: string;
      rotated_from_key_id?: string;
      enterprise_member_id?: string;
      name: string;
      verifier: string;
      prefix: string;
      role?: "ADMIN" | "BILLING" | "INVOKER" | "VIEWER";
      allowed_cidrs?: string[];
      models?: string[];
      operations?: string[];
      rpm?: number | null;
      tpm?: number | null;
      tags?: string[];
      enabled?: boolean;
      expires_at?: string | null;
      spend_limit_atoms?: string | null;
      spend_limit_window?: SpendLimitWindow;
      source_revision?: number;
    }): Promise<
      ApiKeyRecord & { config_epoch: number; created: boolean; source_revision: number }
    > {
      const id = input.id?.toLowerCase() ?? crypto.randomUUID();
      const billingAccountId = input.billing_account_id.toLowerCase();
      const role = input.role ?? "INVOKER";
      const allowedCidrs = input.allowed_cidrs ?? [];
      const keyModels = input.models ?? [];
      const keyOperations = input.operations ?? [];
      const enabled = input.enabled ?? true;
      const expiry = input.expires_at ?? null;
      const expiresAt = expiry === null ? null : new Date(expiry);
      const spendLimitAtoms = input.spend_limit_atoms ?? null;
      const spendLimitWindow = input.spend_limit_window ?? "LIFETIME";
      const sourceRev = input.source_revision;
      return db.begin(async (connection) => {
        await connection`SELECT pg_advisory_xact_lock(88421010, hashtext(${id}))`;
        const tx = createDrizzle(connection);
        const [existed] = await tx
          .select({
            id: apiKeys.id,
            billingAccountId: apiKeys.billingAccountId,
            scope: apiKeys.resourceScopeId,
            enterpriseMemberId: apiKeys.enterpriseMemberId,
            spendLimitAtoms: apiKeys.spendLimitAtoms,
            spendLimitWindow: apiKeys.spendLimitWindow,
            enabled: apiKeys.enabled,
            expiresAt: apiKeys.expiresAt,
            sourceRevision: apiKeys.sourceRevision,
          })
          .from(apiKeys)
          .where(eq(apiKeys.id, id))
          .for("update");
        if (existed && sourceRev !== undefined && existed.sourceRevision > sourceRev) {
          throw new DomainError(
            "stale_revision",
            "Incoming API key revision is older than current Gateway revision",
          );
        }
        if (existed && existed.billingAccountId !== billingAccountId) {
          throw new DomainError("api_key_scope_conflict", "API key billing account is immutable");
        }
        const enterpriseMemberId =
          input.enterprise_member_id?.toLowerCase() ?? existed?.enterpriseMemberId ?? null;
        if (existed && existed.enterpriseMemberId !== enterpriseMemberId) {
          throw new DomainError("api_key_scope_conflict", "API key enterprise member is immutable");
        }
        const [enterprise] = await connection`
          SELECT 1 FROM public.enterprise_accounts WHERE billing_account_id = ${billingAccountId}
        `;
        if (enterprise && enabled) {
          const [member] = await connection`
            SELECT 1 FROM public.enterprise_members WHERE billing_account_id = ${billingAccountId}
              AND id = ${enterpriseMemberId} AND revoked_at IS NULL AND NOT suspended
          `;
          if (!member)
            throw new DomainError("member_not_active", "Active enterprise member required");
        }
        if (!enterprise && enterpriseMemberId !== null) {
          throw new DomainError(
            "api_key_scope_conflict",
            "Billing account does not have enterprise membership",
          );
        }
        let resourceScopeId = existed?.scope ?? null;
        if (input.rotated_from_key_id) {
          const [parent] = await tx
            .select({
              id: apiKeys.id,
              scope: apiKeys.resourceScopeId,
              billingAccountId: apiKeys.billingAccountId,
              enterpriseMemberId: apiKeys.enterpriseMemberId,
            })
            .from(apiKeys)
            .where(eq(apiKeys.id, input.rotated_from_key_id))
            .for("share");
          const parentScope = parent?.scope ?? parent?.id;
          if (
            !parent ||
            parent.billingAccountId !== billingAccountId ||
            parent.enterpriseMemberId !== enterpriseMemberId ||
            parent.id === id ||
            parentScope === id ||
            (existed && resourceScopeId !== parentScope)
          ) {
            throw new DomainError("api_key_scope_conflict", "Invalid API key rotation scope");
          }
          resourceScopeId = parentScope!;
        }
        await connection`SELECT pg_advisory_xact_lock(88421007, hashtext(${id}::uuid::text))`;
        const sameScope =
          resourceScopeId === null ? undefined : eq(apiKeys.resourceScopeId, resourceScopeId);
        const canUpdate = and(
          eq(apiKeys.billingAccountId, billingAccountId),
          sameScope,
          sql`(${apiKeys.enterpriseMemberId} IS NULL OR ${apiKeys.enterpriseMemberId} IS NOT DISTINCT FROM ${enterpriseMemberId}::uuid)`,
          sourceRev === undefined ? undefined : sql`${apiKeys.sourceRevision} <= ${sourceRev}`,
        );
        const activeWindow =
          existed && spendLimitAtoms === null ? existed.spendLimitWindow : spendLimitWindow;
        const existedExpiresAtMs = existed?.expiresAt ? existed.expiresAt.getTime() : null;
        const nextExpiresAtMs = expiresAt ? expiresAt.getTime() : null;
        const leasePolicyChanged =
          existed !== undefined &&
          (existed.spendLimitAtoms !== spendLimitAtoms ||
            existed.spendLimitWindow !== activeWindow ||
            (existed.enabled && !enabled) ||
            existedExpiresAtMs !== nextExpiresAtMs);
        if (existed && existed.spendLimitWindow !== activeWindow) {
          await moveApiKeySpendWindow(connection, id, activeWindow);
        } else if (leasePolicyChanged) {
          const [lockedKey] = await connection`
            SELECT ${keySpendColumns(connection)},
              floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS clock_ms
            FROM public.api_keys WHERE id = ${id}::uuid
          `;
          if (lockedKey) {
            const keyRow = toKeySpendRow({ ...lockedKey, now_ms: lockedKey.clock_ms });
            await flushAndInvalidateApiKeyLeasesTx(connection, keyRow, "close_or_expire");
          }
        }
        const fields = {
          name: input.name,
          role,
          allowedCidrs,
          models: keyModels,
          operations: keyOperations,
          ...(input.rpm !== undefined ? { rpm: input.rpm } : {}),
          ...(input.tpm !== undefined ? { tpm: input.tpm } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          enabled,
          expiresAt,
          spendLimitAtoms,
          spendLimitWindow: activeWindow,
          enterpriseMemberId,
          ...(sourceRev !== undefined ? { sourceRevision: sourceRev } : {}),
        };
        const rows = await tx
          .insert(apiKeys)
          .values({
            id,
            billingAccountId,
            resourceScopeId,
            verifier: input.verifier,
            prefix: input.prefix,
            ...fields,
          })
          .onConflictDoUpdate({
            target: apiKeys.id,
            setWhere: canUpdate!,
            set: fields,
          })
          .returning();
        if (!rows[0]) {
          throw new DomainError(
            "stale_revision",
            "Incoming API key revision is older than current Gateway revision",
          );
        }
        const epoch = await bumpEpoch(tx);
        const r = rows[0]!;
        return {
          ...apiKeyRecord(r),
          source_revision: r.sourceRevision,
          config_epoch: epoch,
          created: !existed,
        };
      });
    },
  };
}
