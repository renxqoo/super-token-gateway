import { GatewayError } from "@gateway/contracts";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import type { VerifiedOAuthProfile } from "./oauth-providers.ts";
import {
  createOrgWithWalletInTx,
  defaultPersonalOrgName,
  readDefaultSettlementCurrency,
  resolveReferralOrgId,
} from "./org-provisioning.ts";

type UserLockRow = {
  id: string;
  email: string;
  email_verified: boolean;
  disabled: boolean;
};

export type ResolvedOAuthAccount = {
  readonly userId: string;
  readonly revokedKeyHashes: readonly string[];
  readonly newPersonalOrg: { readonly id: string; readonly currency: SettlementCurrency } | null;
};

async function claimUnverifiedAccountTx(
  tx: SQL,
  byEmail: UserLockRow,
  profile: VerifiedOAuthProfile,
  referralCode: string | null,
): Promise<Omit<ResolvedOAuthAccount, "userId">> {
  const nowIso = new Date().toISOString();
  const revokedKeyHashes: string[] = [];
  let newPersonalOrg: { readonly id: string; readonly currency: SettlementCurrency } | null = null;

  await tx`
    UPDATE public.users
    SET
      password_hash = NULL,
      email_verified = true,
      name = ${profile.name},
      avatar_url = ${profile.avatarUrl}
    WHERE id = ${byEmail.id}::uuid
  `;
  await tx`DELETE FROM public.sessions WHERE user_id = ${byEmail.id}::uuid`;
  await tx`
    UPDATE public.mail_jobs
    SET
      payload = (payload - 'reset_token' - 'reset_url' - 'verify_token' - 'verify_url')
        || ${tx.json({ used_at: nowIso, superseded: true })},
      status = CASE WHEN status = 'PENDING' THEN 'FAILED' ELSE status END,
      last_error = CASE WHEN status = 'PENDING' THEN 'superseded_by_oauth_claim' ELSE last_error END
    WHERE (
      template IN ('PASSWORD_RESET', 'ACCOUNT_ACTIVATION', 'EMAIL_VERIFY')
      OR (template = 'ALERT' AND payload->>'kind' = 'EMAIL_VERIFY')
    )
      AND recipient_email = ${byEmail.email}
      AND payload->>'used_at' IS NULL
  `;
  const revokedKeys = await tx<{ key_hash: string }[]>`
    UPDATE public.api_keys
    SET enabled = false, revoked_at = COALESCE(revoked_at, now())
    WHERE member_user_id = ${byEmail.id}::uuid
      OR created_by_user_id = ${byEmail.id}::uuid
      OR organization_id IN (
        SELECT o.id
        FROM public.organizations o
        JOIN public.org_members m ON m.organization_id = o.id
        WHERE m.user_id = ${byEmail.id}::uuid
          AND o.kind = 'PERSONAL'
          AND m.role = 'OWNER'
      )
    RETURNING key_hash
  `;
  for (const row of revokedKeys) revokedKeyHashes.push(row.key_hash);
  await tx`
    DELETE FROM public.org_invitations
    WHERE accepted_at IS NULL
      AND (
        invited_by_user_id = ${byEmail.id}::uuid
        OR organization_id IN (
          SELECT o.id
          FROM public.organizations o
          JOIN public.org_members m ON m.organization_id = o.id
          WHERE m.user_id = ${byEmail.id}::uuid
            AND o.kind = 'PERSONAL'
            AND m.role = 'OWNER'
        )
      )
  `;
  const removedMemberships = await tx<{ organization_id: string }[]>`
    DELETE FROM public.org_members
    WHERE user_id = ${byEmail.id}::uuid
      AND organization_id NOT IN (
        SELECT o.id
        FROM public.organizations o
        JOIN public.org_members m ON m.organization_id = o.id
        WHERE m.user_id = ${byEmail.id}::uuid
          AND o.kind = 'PERSONAL'
          AND m.role = 'OWNER'
      )
    RETURNING organization_id
  `;
  await tx`
    DELETE FROM public.org_members
    WHERE user_id <> ${byEmail.id}::uuid
      AND organization_id IN (
        SELECT o.id
        FROM public.organizations o
        JOIN public.org_members m ON m.organization_id = o.id
        WHERE m.user_id = ${byEmail.id}::uuid
          AND o.kind = 'PERSONAL'
          AND m.role = 'OWNER'
      )
  `;
  if (removedMemberships.length > 0) {
    const removedOrgIds = [...new Set(removedMemberships.map((row) => row.organization_id))];
    await tx`
      UPDATE public.organizations o
      SET disabled = true
      WHERE o.id = ANY(${tx.array(removedOrgIds, "UUID")}::uuid[])
        AND o.kind = 'TEAM'
        AND NOT EXISTS (
          SELECT 1
          FROM public.org_members m
          WHERE m.organization_id = o.id
            AND m.suspended = false
        )
    `;
  }

  let validRefOrgId: string | null = null;
  if (referralCode) {
    const candidateRefId = await resolveReferralOrgId(tx, referralCode);
    if (candidateRefId) {
      const [selfMember] = await tx<{ user_id: string }[]>`
        SELECT user_id
        FROM public.org_members
        WHERE organization_id = ${candidateRefId}::uuid AND user_id = ${byEmail.id}::uuid
      `;
      if (!selfMember) validRefOrgId = candidateRefId;
    }
  }
  const personalOrgs = await tx<{ id: string }[]>`
    UPDATE public.organizations
    SET referred_by_org_id = ${validRefOrgId}::uuid
    WHERE id IN (
      SELECT o.id
      FROM public.organizations o
      JOIN public.org_members m ON m.organization_id = o.id
      WHERE m.user_id = ${byEmail.id}::uuid
        AND o.kind = 'PERSONAL'
        AND m.role = 'OWNER'
    )
    RETURNING id
  `;
  if (personalOrgs.length === 0) {
    const currency = await readDefaultSettlementCurrency(tx);
    const org = await createOrgWithWalletInTx(tx, {
      ownerUserId: byEmail.id,
      name: defaultPersonalOrgName(profile.name),
      kind: "PERSONAL",
      settlementCurrency: currency,
      referredByOrgId: validRefOrgId,
    });
    newPersonalOrg = { id: org.id, currency };
  }
  return { revokedKeyHashes, newPersonalOrg };
}

export async function resolveOAuthAccountTx(
  tx: SQL,
  profile: VerifiedOAuthProfile,
  referralCode: string | null,
): Promise<ResolvedOAuthAccount> {
  const [linked] = await tx<{ user_id: string }[]>`
    SELECT user_id
    FROM public.oauth_accounts
    WHERE provider = ${profile.provider} AND provider_account_id = ${profile.providerAccountId}
  `;
  if (linked) {
    const [existingUser] = await tx<UserLockRow[]>`
      SELECT id, email, email_verified, disabled
      FROM public.users
      WHERE id = ${linked.user_id}::uuid
      FOR UPDATE
    `;
    if (!existingUser) {
      throw new GatewayError(401, "unauthorized", "Linked account no longer exists");
    }
    if (existingUser.disabled) {
      throw new GatewayError(403, "account_disabled", "User account is disabled");
    }
    await tx`
      UPDATE public.users
      SET
        name = COALESCE(NULLIF(name, ''), ${profile.name}),
        avatar_url = COALESCE(avatar_url, ${profile.avatarUrl})
      WHERE id = ${existingUser.id}::uuid
    `;
    return { userId: existingUser.id, revokedKeyHashes: [], newPersonalOrg: null };
  }

  const [byEmail] = await tx<UserLockRow[]>`
    SELECT id, email, email_verified, disabled
    FROM public.users
    WHERE email = ${profile.email}
    FOR UPDATE
  `;
  if (byEmail) {
    if (byEmail.disabled) {
      throw new GatewayError(403, "account_disabled", "User account is disabled");
    }
    let revokedKeyHashes: readonly string[] = [];
    let newPersonalOrg: { readonly id: string; readonly currency: SettlementCurrency } | null =
      null;
    if (!byEmail.email_verified) {
      const claimed = await claimUnverifiedAccountTx(tx, byEmail, profile, referralCode);
      revokedKeyHashes = claimed.revokedKeyHashes;
      newPersonalOrg = claimed.newPersonalOrg;
    } else {
      await tx`
        UPDATE public.users
        SET
          name = COALESCE(NULLIF(name, ''), ${profile.name}),
          avatar_url = COALESCE(avatar_url, ${profile.avatarUrl})
        WHERE id = ${byEmail.id}::uuid
      `;
    }
    await tx`
      INSERT INTO public.oauth_accounts (user_id, provider, provider_account_id, email)
      VALUES (${byEmail.id}::uuid, ${profile.provider}, ${profile.providerAccountId}, ${profile.email})
    `;
    return { userId: byEmail.id, revokedKeyHashes, newPersonalOrg };
  }

  const [created] = await tx<{ id: string }[]>`
    INSERT INTO public.users (email, email_verified, password_hash, name, avatar_url, role)
    VALUES (${profile.email}, true, NULL, ${profile.name}, ${profile.avatarUrl}, 'USER')
    RETURNING id
  `;
  const userId = created!.id;
  const currency = await readDefaultSettlementCurrency(tx);
  const referredByOrgId = await resolveReferralOrgId(tx, referralCode ?? undefined);
  const org = await createOrgWithWalletInTx(tx, {
    ownerUserId: userId,
    name: defaultPersonalOrgName(profile.name),
    kind: "PERSONAL",
    settlementCurrency: currency,
    referredByOrgId,
  });
  await tx`
    INSERT INTO public.oauth_accounts (user_id, provider, provider_account_id, email)
    VALUES (${userId}::uuid, ${profile.provider}, ${profile.providerAccountId}, ${profile.email})
  `;
  return { userId, revokedKeyHashes: [], newPersonalOrg: { id: org.id, currency } };
}
