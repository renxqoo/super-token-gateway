import { randomBytes } from "node:crypto";
import type { SQL } from "bun";
import { SERVICE_POINTS } from "@gateway/kernel";
import type { createCatalogRepository, createLedgerEngine } from "@gateway/ledger";
import {
  isValidInferenceApiKeyFormat,
  LEGACY_SHA256_VERIFIER_PREFIX,
  verifier,
} from "@gateway/runtime";
import {
  allocateMigratedUserIdentities,
  clampNonNegativeQuota,
  deterministicUuid,
  parseChannelModels,
  parseTeamKeyModels,
  quotaToPointsAtoms,
  resolveMigratedPasswordHash,
} from "./lib.ts";

const HEX_SHA256_PATTERN = /^[0-9a-f]{64}$/i;

export type SourceUser = {
  id: number;
  username: string;
  password: string;
  display_name: string | null;
  role: number;
  status: number;
  quota: string;
  used_quota: string;
  has_usage_history: boolean;
  created_at: string | null;
  deleted_at: Date | null;
};

export type SourceTeam = {
  id: string;
  name: string;
  status: string;
  billing_user_id: number;
  created_at: Date;
};

export type SourceTeamMember = {
  id: string;
  team_id: string;
  login_user_id: number;
  role: string;
  status: string;
  billing_user_id: number;
  created_at: Date;
};

export type SourceToken = {
  id: number;
  user_id: number;
  key: string;
  status: number;
  name: string;
  created_time: string;
  expired_time: string;
  remain_quota: string;
  unlimited_quota: boolean;
  model_limits_enabled: boolean;
  model_limits: string | null;
  used_quota: string;
  deleted_at: Date | null;
};

export type SourceTeamKey = {
  id: string;
  team_id: string;
  member_id: string;
  login_user_id: number;
  secret_hash: string;
  name: string;
  models: string | null;
  expires_at: string | null;
  status: string;
  created_at: Date;
  revoked_at: Date | null;
};

export function toIsoDate(value: Date | string | number | null | undefined): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value > 1e12 ? value : value * 1000);
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const n = Number(value);
    if (n > 0) return new Date(n > 1e12 ? n : n * 1000);
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date();
}

async function ensureWalletRow(
  db: SQL,
  billingAccountId: string,
  currency: string,
): Promise<string> {
  const walletId = deterministicUuid(`wallet:${billingAccountId}:${currency}`);
  const rows = await db<{ id: string }[]>`
    INSERT INTO public.wallets (id, billing_account_id, currency, policy)
    VALUES (${walletId}::uuid, ${billingAccountId}::uuid, ${currency}, 'GIFT_FIRST')
    ON CONFLICT (billing_account_id, currency) DO UPDATE SET currency = EXCLUDED.currency
    RETURNING id::text
  `;
  return rows[0]!.id;
}

export type AccountsMigrationResult = {
  usersMigrated: number;
  adminLogins: string[];
  personalBaBySourceUserId: Map<number, string>;
  personalOrgBySourceUserId: Map<number, string>;
  teamBaByTeamId: Map<string, string>;
  personalKeyIdByTokenId: Map<number, string>;
  teamKeysMigrated: number;
  skippedBalanceCredits: number;
};

export async function migrateAccountsAndKeys(deps: {
  consoleDb: SQL;
  ledgerDb: SQL;
  catalog: ReturnType<typeof createCatalogRepository>;
  ledger: ReturnType<typeof createLedgerEngine>;
  keyPepper: string;
  allowBalanceDrift: boolean;
  humanUsers: SourceUser[];
  userById: Map<number, SourceUser>;
  allTeams: SourceTeam[];
  allTeamMembers: SourceTeamMember[];
  allTokens: SourceToken[];
  allTeamKeys: SourceTeamKey[];
}): Promise<AccountsMigrationResult> {
  const {
    consoleDb,
    ledgerDb,
    catalog,
    ledger,
    keyPepper,
    allowBalanceDrift,
    humanUsers,
    userById,
    allTeams,
    allTeamMembers,
    allTokens,
    allTeamKeys,
  } = deps;

  const [
    lockedHash,
    existingUserRows,
    existingOrgAdmissionRows,
    existingBaRows,
    existingMemberRows,
    existingKeyRows,
    existingCreditRows,
    existingAllocationRows,
  ] = await Promise.all([
    Bun.password.hash(randomBytes(32).toString("hex"), {
      algorithm: "argon2id",
      memoryCost: 65536,
      timeCost: 2,
    }),
    consoleDb<{ id: string; password_hash: string | null }[]>`
      SELECT id::text, password_hash FROM public.users
    `,
    ledgerDb<{ organization_id: string; suspended: boolean; source_revision: number }[]>`
      SELECT organization_id::text, suspended, source_revision
      FROM public.console_organization_admission
    `,
    ledgerDb<{ id: string }[]>`SELECT id::text FROM public.billing_accounts`,
    ledgerDb<{ id: string; active: boolean; source_revision: number }[]>`
      SELECT id::text, (revoked_at IS NULL AND NOT suspended) AS active, source_revision
      FROM public.enterprise_members
    `,
    ledgerDb<{ id: string }[]>`SELECT id::text FROM public.api_keys`,
    ledgerDb<{ entity_id: string; external_ref: string }[]>`
      SELECT entity_id::text, external_ref
      FROM public.funding_operations
      WHERE side = 'CUSTOMER' AND kind = 'CREDIT'
    `,
    ledgerDb<{ id: string }[]>`SELECT id::text FROM public.enterprise_allocations`,
  ]);

  const existingPasswordByUserId = new Map(existingUserRows.map((r) => [r.id, r.password_hash]));
  const existingAdmissionByOrgId = new Map(
    existingOrgAdmissionRows.map((r) => [r.organization_id, r]),
  );
  const existingBaIds = new Set(existingBaRows.map((r) => r.id));
  const existingMemberById = new Map(existingMemberRows.map((r) => [r.id, r]));
  const existingKeyIds = new Set(existingKeyRows.map((r) => r.id));
  const existingOpeningCredits = new Set(
    existingCreditRows.map((r) => `${r.entity_id}:${r.external_ref}`),
  );
  const existingAllocationIds = new Set(existingAllocationRows.map((r) => r.id));

  const allocatedIdentities = allocateMigratedUserIdentities(humanUsers);
  const teamMemberUserIds = new Set(allTeamMembers.map((m) => m.login_user_id));
  const tokenOwnerUserIds = new Set(allTokens.filter((t) => !t.deleted_at).map((t) => t.user_id));
  const activeMemberIds = new Set(
    allTeamMembers.filter((m) => m.status === "active").map((m) => m.id),
  );

  const userUuidBySourceId = new Map<number, string>();
  const personalBaBySourceUserId = new Map<number, string>();
  const personalOrgBySourceUserId = new Map<number, string>();
  const purePlatformAdminSourceIds = new Set<number>();
  const adminLogins: string[] = [];
  let usersMigrated = 0;
  let skippedBalanceCredits = 0;

  for (const u of humanUsers) {
    const userId = deterministicUuid(`user:${u.id}`);
    userUuidBySourceId.set(u.id, userId);
    const identity = allocatedIdentities.get(u.id)!;
    const email = identity.email;
    const displayName = (u.display_name ?? "").trim() || u.username || `user-${u.id}`;
    const passwordHash = resolveMigratedPasswordHash(
      u.password,
      existingPasswordByUserId.get(userId),
      lockedHash,
    );
    const active = u.status === 1 && !u.deleted_at;
    const quota = clampNonNegativeQuota(u.quota);
    const hasCustomerFootprint =
      teamMemberUserIds.has(u.id) ||
      tokenOwnerUserIds.has(u.id) ||
      quota > 0n ||
      u.has_usage_history;
    const isPureAdmin = u.role >= 10 && !hasCustomerFootprint;
    const needsCompanionAdmin = u.role >= 10 && hasCustomerFootprint;
    if (isPureAdmin) {
      purePlatformAdminSourceIds.add(u.id);
      adminLogins.push(email);
    }
    const createdAt = toIsoDate(u.created_at);

    await consoleDb`
      INSERT INTO public.users (
        id, email, username, password_hash, display_name, is_platform_admin, status, created_at, updated_at
      )
      VALUES (
        ${userId}::uuid, ${email}, ${identity.username}, ${passwordHash}, ${displayName}, ${isPureAdmin},
        ${active ? "ACTIVE" : "SUSPENDED"}, ${createdAt}, ${createdAt}
      )
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        username = EXCLUDED.username,
        password_hash = EXCLUDED.password_hash,
        display_name = EXCLUDED.display_name,
        is_platform_admin = EXCLUDED.is_platform_admin,
        status = EXCLUDED.status,
        updated_at = now()
    `;
    usersMigrated++;

    if (needsCompanionAdmin) {
      const companionId = deterministicUuid(`admin-companion:${u.id}`);
      const companionEmail = `admin+${email}`;
      const companionHash = resolveMigratedPasswordHash(
        u.password,
        existingPasswordByUserId.get(companionId),
        lockedHash,
      );
      await consoleDb`
        INSERT INTO public.users (
          id, email, password_hash, display_name, is_platform_admin, status, created_at, updated_at
        )
        VALUES (
          ${companionId}::uuid, ${companionEmail}, ${companionHash}, ${`${displayName} (Admin)`},
          true, ${active ? "ACTIVE" : "SUSPENDED"}, ${createdAt}, ${createdAt}
        )
        ON CONFLICT (id) DO UPDATE SET
          email = EXCLUDED.email,
          password_hash = EXCLUDED.password_hash,
          display_name = EXCLUDED.display_name,
          is_platform_admin = true,
          status = EXCLUDED.status,
          updated_at = now()
      `;
      adminLogins.push(companionEmail);
      usersMigrated++;
    }

    if (isPureAdmin) continue;

    const orgId = deterministicUuid(`personal-org:${u.id}`);
    const baId = deterministicUuid(`personal-ba:${u.id}`);
    const memberScopeId = deterministicUuid(`personal-member:${u.id}`);
    const orgStatus = active ? "ACTIVE" : "SUSPENDED";
    personalOrgBySourceUserId.set(u.id, orgId);
    personalBaBySourceUserId.set(u.id, baId);

    const existingAdm = existingAdmissionByOrgId.get(orgId);
    const orgRev = !existingAdm
      ? 1
      : existingAdm.suspended === !active
        ? existingAdm.source_revision
        : existingAdm.source_revision + 1;
    await catalog.setConsoleOrganizationAdmission(orgId, !active, orgRev);

    await consoleDb`
      INSERT INTO public.organizations (
        id, slug, name, kind, owner_user_id, status, inference_target_status,
        inference_revision, inference_synced_revision, created_at, updated_at
      )
      VALUES (
        ${orgId}::uuid, ${`user-${u.id}`}, ${displayName}, 'PERSONAL', ${userId}::uuid,
        ${orgStatus}, ${orgStatus}, ${orgRev}, ${orgRev}, ${createdAt}, ${createdAt}
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        status = EXCLUDED.status,
        inference_target_status = EXCLUDED.inference_target_status,
        inference_revision = GREATEST(organizations.inference_revision, EXCLUDED.inference_revision),
        inference_synced_revision = GREATEST(organizations.inference_synced_revision, EXCLUDED.inference_synced_revision),
        updated_at = now()
    `;

    await consoleDb`
      INSERT INTO public.org_members (
        org_id, user_id, role, scope_id, enterprise_synced, enterprise_revision, created_at
      )
      VALUES (${orgId}::uuid, ${userId}::uuid, 'OWNER', ${memberScopeId}::uuid, false, 1, ${createdAt})
      ON CONFLICT (org_id, user_id) DO NOTHING
    `;

    const baName = `${displayName} · ${SERVICE_POINTS}`;
    const baResult = await catalog.upsertBillingAccount({
      id: baId,
      external_ref: `console:org:${orgId}:billing-account:${baId}`,
      name: baName,
      currency: SERVICE_POINTS,
      rpm: 6000,
      tpm: 10_000_000,
      concurrency: 1000,
      enabled: active,
      ...(existingBaIds.has(baId) ? {} : { source_revision: 1 }),
    });
    const baRev = Math.max(1, baResult.source_revision);

    await consoleDb`
      INSERT INTO public.billing_accounts (
        id, org_id, gateway_billing_account_id, name, currency, rpm, tpm, concurrency,
        enabled, enterprise_managed, gateway_synced, desired_revision, synced_revision,
        sync_status, created_at, updated_at
      )
      VALUES (
        ${baId}::uuid, ${orgId}::uuid, ${baId}::uuid, ${baName}, ${SERVICE_POINTS},
        6000, 10000000, 1000, ${active}, false, true, ${baRev}, ${baRev}, 'SYNCED', ${createdAt}, ${createdAt}
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        enabled = EXCLUDED.enabled,
        gateway_synced = true,
        desired_revision = GREATEST(billing_accounts.desired_revision, EXCLUDED.desired_revision),
        synced_revision = GREATEST(billing_accounts.synced_revision, EXCLUDED.synced_revision),
        sync_status = 'SYNCED',
        updated_at = now()
    `;

    await consoleDb`
      INSERT INTO public.billing_account_credit_policies (
        billing_account_id, credit_limit_mode, custom_credit_limit_atoms,
        wallet_policy_mode, custom_wallet_policy, desired_revision, synced_revision,
        applied_default_revision, sync_status
      )
      VALUES (${baId}::uuid, 'CUSTOM', 0, 'CUSTOM', 'GIFT_FIRST', 1, 1, 0, 'SYNCED')
      ON CONFLICT (billing_account_id) DO NOTHING
    `;

    await ensureWalletRow(ledgerDb, baId, SERVICE_POINTS);

    if (quota > 0n) {
      const externalRef = `points-order:${deterministicUuid(`opening-personal:${u.id}`)}`;
      if (allowBalanceDrift && existingOpeningCredits.has(`${baId}:${externalRef}`)) {
        skippedBalanceCredits++;
      } else {
        await ledger.creditWallet({
          billing_account_id: baId,
          currency: SERVICE_POINTS,
          kind: "CASH",
          external_ref: externalRef,
          amount_atoms: quotaToPointsAtoms(quota).toString(),
          reason: "migration:oneaster:personal_opening_balance",
        });
      }
    }
  }

  const teamBaByTeamId = new Map<string, string>();
  for (const team of allTeams) {
    const members = allTeamMembers.filter((m) => m.team_id === team.id);
    const leader =
      members.find((m) => m.role === "team_leader" && m.status === "active") ??
      members.find((m) => m.status === "active") ??
      members[0];
    if (!leader) throw new Error(`Team ${team.id} (${team.name}) has no members`);
    const leaderIsActive = leader.status === "active";
    const ownerUserId = userUuidBySourceId.get(leader.login_user_id);
    if (!ownerUserId) throw new Error(`Missing leader user ${leader.login_user_id}`);
    const orgId = team.id;
    const baId = deterministicUuid(`team-ba:${team.id}`);
    teamBaByTeamId.set(team.id, baId);
    const active = team.status === "active";
    const orgStatus = active ? "ACTIVE" : "SUSPENDED";
    const createdAt = toIsoDate(team.created_at);

    const existingAdm = existingAdmissionByOrgId.get(orgId);
    const orgRev = !existingAdm
      ? 1
      : existingAdm.suspended === !active
        ? existingAdm.source_revision
        : existingAdm.source_revision + 1;
    await catalog.setConsoleOrganizationAdmission(orgId, !active, orgRev);

    await consoleDb`
      INSERT INTO public.organizations (
        id, slug, name, kind, owner_user_id, status, inference_target_status,
        inference_revision, inference_synced_revision, created_at, updated_at
      )
      VALUES (
        ${orgId}::uuid, ${`team-${team.id.slice(0, 8)}`}, ${team.name}, 'ENTERPRISE',
        ${ownerUserId}::uuid, ${orgStatus}, ${orgStatus}, ${orgRev}, ${orgRev}, ${createdAt}, ${createdAt}
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        status = EXCLUDED.status,
        inference_target_status = EXCLUDED.inference_target_status,
        inference_revision = GREATEST(organizations.inference_revision, EXCLUDED.inference_revision),
        inference_synced_revision = GREATEST(organizations.inference_synced_revision, EXCLUDED.inference_synced_revision),
        updated_at = now()
    `;

    const baName = `${team.name} · ${SERVICE_POINTS}`;
    const baResult = await catalog.upsertBillingAccount({
      id: baId,
      external_ref: `console:org:${orgId}:billing-account:${baId}`,
      name: baName,
      currency: SERVICE_POINTS,
      rpm: 6000,
      tpm: 10_000_000,
      concurrency: 1000,
      enabled: active,
      ...(existingBaIds.has(baId) ? {} : { source_revision: 1 }),
    });
    const baRev = Math.max(1, baResult.source_revision);

    await consoleDb`
      INSERT INTO public.billing_accounts (
        id, org_id, gateway_billing_account_id, name, currency, rpm, tpm, concurrency,
        enabled, enterprise_managed, gateway_synced, desired_revision, synced_revision,
        sync_status, created_at, updated_at
      )
      VALUES (
        ${baId}::uuid, ${orgId}::uuid, ${baId}::uuid, ${baName}, ${SERVICE_POINTS},
        6000, 10000000, 1000, ${active}, true, true, ${baRev}, ${baRev}, 'SYNCED', ${createdAt}, ${createdAt}
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        enabled = EXCLUDED.enabled,
        enterprise_managed = true,
        gateway_synced = true,
        desired_revision = GREATEST(billing_accounts.desired_revision, EXCLUDED.desired_revision),
        synced_revision = GREATEST(billing_accounts.synced_revision, EXCLUDED.synced_revision),
        sync_status = 'SYNCED',
        updated_at = now()
    `;

    await consoleDb`
      INSERT INTO public.billing_account_credit_policies (
        billing_account_id, credit_limit_mode, custom_credit_limit_atoms,
        wallet_policy_mode, custom_wallet_policy, desired_revision, synced_revision,
        applied_default_revision, sync_status
      )
      VALUES (${baId}::uuid, 'CUSTOM', 0, 'CUSTOM', 'GIFT_FIRST', 1, 1, 0, 'SYNCED')
      ON CONFLICT (billing_account_id) DO NOTHING
    `;

    await ensureWalletRow(ledgerDb, baId, SERVICE_POINTS);
    await ledger.enableEnterpriseAllocations(baId);

    for (const m of members) {
      const memberUserId = userUuidBySourceId.get(m.login_user_id);
      if (!memberUserId) throw new Error(`Missing member user ${m.login_user_id}`);
      const orgRole = m.role === "team_leader" ? "OWNER" : "DEVELOPER";
      const memberActive = m.status === "active";
      const existingMember = existingMemberById.get(m.id);
      const memberRev = !existingMember
        ? 1
        : existingMember.active === memberActive
          ? existingMember.source_revision
          : existingMember.source_revision + 1;

      await consoleDb`
        INSERT INTO public.enterprise_membership_history (id, org_id, user_id)
        VALUES (${m.id}::uuid, ${orgId}::uuid, ${memberUserId}::uuid)
        ON CONFLICT (id) DO NOTHING
      `;

      if (memberActive) {
        await consoleDb`
          INSERT INTO public.org_members (
            org_id, user_id, role, scope_id, enterprise_synced, enterprise_revision, created_at
          )
          VALUES (
            ${orgId}::uuid, ${memberUserId}::uuid, ${orgRole}, ${m.id}::uuid, true, ${memberRev}, ${toIsoDate(m.created_at)}
          )
          ON CONFLICT (org_id, user_id) DO UPDATE SET
            role = EXCLUDED.role,
            scope_id = EXCLUDED.scope_id,
            enterprise_synced = true,
            enterprise_revision = GREATEST(org_members.enterprise_revision, EXCLUDED.enterprise_revision)
        `;
      } else {
        await consoleDb`
          DELETE FROM public.org_members
          WHERE org_id = ${orgId}::uuid AND user_id = ${memberUserId}::uuid
        `;
      }

      await ledger.applyEnterpriseMember({
        billing_account_id: baId,
        member_id: m.id,
        user_id: memberUserId,
        active: memberActive,
        suspended: !memberActive,
        source_revision: memberRev,
      });
    }

    const poolQuota = clampNonNegativeQuota(userById.get(team.billing_user_id)?.quota);
    const memberQuotas = members.map((m) => ({
      member: m,
      quota: clampNonNegativeQuota(userById.get(m.billing_user_id)?.quota),
    }));
    const totalTeamQuota = poolQuota + memberQuotas.reduce((acc, item) => acc + item.quota, 0n);
    if (totalTeamQuota > 0n) {
      const teamExternalRef = `points-order:${deterministicUuid(`opening-team:${team.id}`)}`;
      if (allowBalanceDrift && existingOpeningCredits.has(`${baId}:${teamExternalRef}`)) {
        skippedBalanceCredits++;
      } else {
        await ledger.creditWallet({
          billing_account_id: baId,
          currency: SERVICE_POINTS,
          kind: "CASH",
          external_ref: teamExternalRef,
          amount_atoms: quotaToPointsAtoms(totalTeamQuota).toString(),
          reason: "migration:oneaster:team_opening_balance",
        });
      }
      if (leaderIsActive) {
        for (const item of memberQuotas) {
          if (item.quota <= 0n || item.member.status !== "active") continue;
          const operationId = deterministicUuid(`opening-alloc:${item.member.id}`);
          if (allowBalanceDrift && existingAllocationIds.has(operationId)) {
            skippedBalanceCredits++;
            continue;
          }
          await ledger.allocateEnterpriseFunds({
            billing_account_id: baId,
            operation_id: operationId,
            member_id: item.member.id,
            actor_id: ownerUserId,
            amount_atoms: quotaToPointsAtoms(item.quota).toString(),
            expires_at: null,
            reason: "migration:oneaster:member_opening_quota",
          });
        }
      }
    }
  }

  const personalKeyIdByTokenId = new Map<number, string>();
  for (const token of allTokens) {
    if (purePlatformAdminSourceIds.has(token.user_id)) continue;
    const baId = personalBaBySourceUserId.get(token.user_id);
    const userId = userUuidBySourceId.get(token.user_id);
    if (!baId || !userId) continue;
    const keyId = deterministicUuid(`token:${token.id}`);
    personalKeyIdByTokenId.set(token.id, keyId);
    const rawKey = `sk-${token.key}`;
    const enabled = token.status === 1 && !token.deleted_at;
    if (enabled && !isValidInferenceApiKeyFormat(rawKey)) {
      throw new Error(`Invalid active legacy personal key format for token ${token.id}`);
    }
    const models =
      token.model_limits_enabled && token.model_limits
        ? parseChannelModels(token.model_limits)
        : [];
    const expiredNum = Number(token.expired_time);
    const expiresAt =
      Number.isFinite(expiredNum) && expiredNum > 0 ? new Date(expiredNum * 1000) : null;
    const usedQuota = clampNonNegativeQuota(token.used_quota);
    const remainQuota = clampNonNegativeQuota(token.remain_quota);
    const spendLimitAtoms = !token.unlimited_quota
      ? quotaToPointsAtoms(usedQuota + remainQuota).toString()
      : null;
    const createdAt = toIsoDate(token.created_time);
    const revokedAt = token.deleted_at ?? (token.status !== 1 ? createdAt : null);
    const isNewKey = !existingKeyIds.has(keyId);

    const keyResult = await catalog.upsertApiKey({
      id: keyId,
      billing_account_id: baId,
      name: token.name || `key-${token.id}`,
      verifier: verifier(rawKey, keyPepper),
      prefix: rawKey.slice(0, 12),
      role: "INVOKER",
      allowed_cidrs: [],
      models,
      operations: [],
      tags: ["migrated:oneaster-personal"],
      enabled,
      expires_at: expiresAt?.toISOString() ?? null,
      spend_limit_atoms: spendLimitAtoms,
      spend_limit_window: "LIFETIME",
      ...(isNewKey ? { source_revision: 1 } : {}),
    });
    const keyRev = Math.max(1, keyResult.source_revision);

    await consoleDb`
      INSERT INTO public.api_key_records (
        id, billing_account_id, created_by, name, key_prefix, role,
        allowed_cidrs, models, operations, tags, spend_limit_atoms, spend_limit_window,
        enabled, expires_at, revoked_at, desired_revision, synced_revision, sync_status,
        created_at, updated_at
      )
      VALUES (
        ${keyId}::uuid, ${baId}::uuid, ${userId}::uuid, ${token.name || `key-${token.id}`},
        ${rawKey.slice(0, 12)}, 'INVOKER', ${[]}::text[], ${models}::text[], ${[]}::text[],
        ${["migrated:oneaster-personal"]}::text[], ${spendLimitAtoms}::numeric, 'LIFETIME',
        ${enabled}, ${expiresAt}, ${revokedAt}, ${keyRev}, ${keyRev}, 'SYNCED', ${createdAt}, ${createdAt}
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        models = EXCLUDED.models,
        spend_limit_atoms = EXCLUDED.spend_limit_atoms,
        enabled = EXCLUDED.enabled,
        expires_at = EXCLUDED.expires_at,
        revoked_at = EXCLUDED.revoked_at,
        desired_revision = GREATEST(api_key_records.desired_revision, EXCLUDED.desired_revision),
        synced_revision = GREATEST(api_key_records.synced_revision, EXCLUDED.synced_revision),
        sync_status = 'SYNCED',
        updated_at = now()
    `;

    if (isNewKey && usedQuota > 0n) {
      const spentAtoms = quotaToPointsAtoms(usedQuota).toString();
      await ledgerDb`
        UPDATE public.api_keys
        SET spent_atoms = ${spentAtoms}::numeric,
            lifetime_spent_atoms = ${spentAtoms}::numeric
        WHERE id = ${keyId}::uuid
      `;
    }
  }

  for (const tk of allTeamKeys) {
    const baId = teamBaByTeamId.get(tk.team_id);
    const userId = userUuidBySourceId.get(tk.login_user_id);
    if (!baId || !userId) continue;
    const enabled = tk.status === "active" && !tk.revoked_at && activeMemberIds.has(tk.member_id);
    if (enabled && !HEX_SHA256_PATTERN.test(tk.secret_hash)) {
      throw new Error(`Invalid active legacy team key secret_hash for key ${tk.id}`);
    }
    const models = parseTeamKeyModels(tk.models);
    const expNum = Number(tk.expires_at ?? "0");
    const expiresAt = Number.isFinite(expNum) && expNum > 0 ? new Date(expNum * 1000) : null;
    const prefix = `oatk_${tk.id.slice(0, 7)}`;
    const verifierValue = `${LEGACY_SHA256_VERIFIER_PREFIX}${tk.secret_hash.toLowerCase()}`;
    const createdAt = toIsoDate(tk.created_at);
    const isNewKey = !existingKeyIds.has(tk.id);

    const keyResult = await catalog.upsertApiKey({
      id: tk.id,
      billing_account_id: baId,
      enterprise_member_id: tk.member_id,
      name: tk.name || `team-key-${tk.id.slice(0, 8)}`,
      verifier: verifierValue,
      prefix,
      role: "INVOKER",
      allowed_cidrs: [],
      models,
      operations: [],
      tags: ["migrated:oneaster-team"],
      enabled,
      expires_at: expiresAt?.toISOString() ?? null,
      spend_limit_atoms: null,
      spend_limit_window: "LIFETIME",
      ...(isNewKey ? { source_revision: 1 } : {}),
    });
    const keyRev = Math.max(1, keyResult.source_revision);

    await consoleDb`
      INSERT INTO public.api_key_records (
        id, billing_account_id, created_by, enterprise_member_id, name, key_prefix, role,
        allowed_cidrs, models, operations, tags, spend_limit_window,
        enabled, expires_at, revoked_at, desired_revision, synced_revision, sync_status,
        created_at, updated_at
      )
      VALUES (
        ${tk.id}::uuid, ${baId}::uuid, ${userId}::uuid, ${tk.member_id}::uuid,
        ${tk.name || `team-key-${tk.id.slice(0, 8)}`}, ${prefix}, 'INVOKER',
        ${[]}::text[], ${models}::text[], ${[]}::text[], ${["migrated:oneaster-team"]}::text[],
        'LIFETIME', ${enabled}, ${expiresAt}, ${tk.revoked_at}, ${keyRev}, ${keyRev}, 'SYNCED', ${createdAt}, ${createdAt}
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        models = EXCLUDED.models,
        enabled = EXCLUDED.enabled,
        expires_at = EXCLUDED.expires_at,
        revoked_at = EXCLUDED.revoked_at,
        desired_revision = GREATEST(api_key_records.desired_revision, EXCLUDED.desired_revision),
        synced_revision = GREATEST(api_key_records.synced_revision, EXCLUDED.synced_revision),
        sync_status = 'SYNCED',
        updated_at = now()
    `;
  }

  return {
    usersMigrated,
    adminLogins,
    personalBaBySourceUserId,
    personalOrgBySourceUserId,
    teamBaByTeamId,
    personalKeyIdByTokenId,
    teamKeysMigrated: allTeamKeys.length,
    skippedBalanceCredits,
  };
}
