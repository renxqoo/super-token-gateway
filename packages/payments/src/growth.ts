import { randomBytes } from "node:crypto";
import {
  type HydratedOrgBalance,
  type LockedWallet,
  type QuotaGuard,
  type WalletDeltaOptions,
  applyWalletDeltaInTx,
  assertLuaSafeAtoms,
  createWalletGrantInTx,
  extractPgCode,
  singleGrantBreakdown,
  toBigInt,
} from "@gateway/billing";
import type { RedeemCodeView, ReferralRewardView } from "@gateway/contracts";
import type { ReferralTriggerType } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { convertReferralRewardAtomsWithFx, readCommerceSettings } from "./currency.ts";
import { withLockedWallets } from "./db-locks.ts";
import { type TriggerReferralRewardInput, failPayment } from "./types.ts";

const REDEEM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type RedeemCodeRow = {
  id: string;
  currency: SettlementCurrency;
  grant_atoms: string;
  expired: boolean;
  max_uses: number;
  used_count: number;
};

type ExistingReferralRewardRow = {
  id: string;
  wallet_grant_id: string;
  currency: SettlementCurrency;
  reward_atoms: string;
};

function sha256Hex(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

function normalizeRedeemCode(rawCode: string): string {
  const normalized = rawCode.trim().toUpperCase();
  if (normalized.length < 4 || normalized.length > 64) {
    failPayment("INVALID_REDEEM_CODE", "Redeem code must be 4-64 chars");
  }
  return normalized;
}

function generateRedeemCode(): string {
  const token = Array.from(
    randomBytes(12),
    (byte) => REDEEM_CODE_ALPHABET[byte % REDEEM_CODE_ALPHABET.length]!,
  ).join("");
  return `STG-${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 12)}`;
}

export async function isEligibleReferralPairInTx(
  tx: SQL,
  referrerOrgId: string,
  refereeOrgId: string,
): Promise<boolean> {
  if (referrerOrgId === refereeOrgId) return false;
  const [row]: { ok: boolean }[] =
    await tx`SELECT (NOT o.disabled AND NOT EXISTS (SELECT 1 FROM public.org_members a JOIN public.org_members b ON a.user_id = b.user_id WHERE a.organization_id = ${referrerOrgId}::uuid AND b.organization_id = ${refereeOrgId}::uuid)) AS ok FROM public.organizations o WHERE o.id = ${referrerOrgId}::uuid`;
  return row?.ok === true;
}

export async function creditReferralRewardInTx(
  tx: SQL,
  referrerWallet: LockedWallet,
  refereeOrgId: string,
  triggerType: ReferralTriggerType,
  triggerId: string,
  rewardAtoms: bigint,
): Promise<{ rewardId: string; walletGrantId: string }> {
  assertLuaSafeAtoms(rewardAtoms, "rewardAtoms");
  const walletGrantId = await createWalletGrantInTx(
    tx,
    referrerWallet,
    "REFERRAL_REWARD",
    rewardAtoms,
    null,
    triggerId,
  );
  const [inserted]: { id: string }[] =
    await tx`INSERT INTO public.referral_rewards (referrer_org_id, referee_org_id, trigger_type, trigger_id, currency, reward_atoms, wallet_grant_id) VALUES (${referrerWallet.organizationId}::uuid, ${refereeOrgId}::uuid, ${triggerType}, ${triggerId}, ${referrerWallet.currency}, ${`${rewardAtoms}`}::bigint, ${walletGrantId}::uuid) RETURNING id`;
  const deltaOptions: WalletDeltaOptions = {
    grantBreakdown: singleGrantBreakdown(walletGrantId, rewardAtoms),
    reference: ["referral_reward", inserted!.id],
  };
  await applyWalletDeltaInTx(
    tx,
    referrerWallet,
    `referral_reward:${triggerType}:${triggerId}`,
    "REFERRAL_REWARD",
    [0n, rewardAtoms, 0n],
    deltaOptions,
  );
  return { rewardId: inserted!.id, walletGrantId };
}

export type CreateRedeemCodeParams = {
  code?: string | undefined;
  currency: SettlementCurrency;
  grantAtoms: bigint;
  expiresAt?: string | null | undefined;
  maxUses?: number | undefined;
};

export async function createRedeemCode(db: SQL, input: CreateRedeemCodeParams) {
  if (input.grantAtoms <= 0n) failPayment("INVALID_AMOUNT", "grantAtoms must be positive");
  assertLuaSafeAtoms(input.grantAtoms, "grantAtoms");
  const maxUses = input.maxUses ?? 1;
  if (!Number.isSafeInteger(maxUses) || maxUses < 1) {
    failPayment("INVALID_ARGUMENT", "maxUses >= 1");
  }
  const code = input.code ? normalizeRedeemCode(input.code) : generateRedeemCode();
  try {
    const [record]: RedeemCodeView[] =
      await db`INSERT INTO public.redeem_codes (code_hash, code_prefix, currency, grant_atoms, expires_at, max_uses) VALUES (${sha256Hex(code)}, ${code.slice(0, Math.min(8, code.length))}, ${input.currency}, ${`${input.grantAtoms}`}::bigint, ${input.expiresAt ?? null}::timestamptz, ${maxUses}) RETURNING id, code_prefix, currency, grant_atoms::text, to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at, max_uses, used_count, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;
    return { code, record: record! };
  } catch (error) {
    if (extractPgCode(error) === "23505") {
      failPayment("REDEEM_CODE_EXISTS", "Redeem code exists", 409, error);
    }
    throw error;
  }
}

export type ClaimRedeemCodeResult = {
  codeId: string;
  organizationId: string;
  walletGrantId: string;
  claimedAt: string;
  currency: SettlementCurrency;
  grantAtoms: bigint;
  snapshot: HydratedOrgBalance;
};

export async function claimRedeemCode(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: { organizationId: string; code: string },
): Promise<ClaimRedeemCodeResult> {
  const codeHash = sha256Hex(normalizeRedeemCode(input.code));
  const { value, snapshots } = await withLockedWallets(
    db,
    quotaGuard,
    [input.organizationId],
    async (tx, lockedWallets) => {
      const wallet = lockedWallets.get(input.organizationId)!;
      const [organization]: { disabled: boolean }[] =
        await tx`SELECT disabled FROM public.organizations WHERE id = ${input.organizationId}::uuid`;
      if (organization?.disabled) {
        failPayment("ORGANIZATION_DISABLED", "Organization is disabled", 403);
      }
      const [codeRow]: RedeemCodeRow[] =
        await tx`SELECT id, currency, grant_atoms::text, (expires_at IS NOT NULL AND expires_at <= now()) AS expired, max_uses, used_count FROM public.redeem_codes WHERE code_hash = ${codeHash} FOR UPDATE`;
      if (!codeRow) failPayment("REDEEM_CODE_NOT_FOUND", "Redeem code not found", 404);
      if (codeRow.expired) failPayment("REDEEM_CODE_EXPIRED", "Redeem code expired", 409);
      if (codeRow.currency !== wallet.currency) {
        failPayment("CURRENCY_MISMATCH", "Redeem currency mismatch", 409);
      }
      if (codeRow.used_count >= codeRow.max_uses) {
        failPayment("REDEEM_CODE_EXHAUSTED", "Redeem code exhausted", 409);
      }
      const [existingClaim]: { wallet_grant_id: string }[] =
        await tx`SELECT wallet_grant_id FROM public.redeem_code_claims WHERE code_id = ${codeRow.id}::uuid AND organization_id = ${input.organizationId}::uuid`;
      if (existingClaim) failPayment("REDEEM_CODE_ALREADY_CLAIMED", "Already claimed", 409);
      const [updated]: { used_count: number }[] =
        await tx`UPDATE public.redeem_codes SET used_count = used_count + 1 WHERE id = ${codeRow.id}::uuid AND used_count < max_uses RETURNING used_count`;
      if (!updated) failPayment("REDEEM_CODE_EXHAUSTED", "Redeem code exhausted", 409);
      const grantAtoms = toBigInt(codeRow.grant_atoms, "grant_atoms");
      assertLuaSafeAtoms(grantAtoms, "grantAtoms");
      const walletGrantId = await createWalletGrantInTx(
        tx,
        wallet,
        "REDEEM_CODE",
        grantAtoms,
        null,
        codeRow.id,
      );
      const [claimRow]: { claimed_at: string }[] =
        await tx`INSERT INTO public.redeem_code_claims (code_id, organization_id, wallet_grant_id) VALUES (${codeRow.id}::uuid, ${input.organizationId}::uuid, ${walletGrantId}::uuid) RETURNING to_char(claimed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS claimed_at`;
      await applyWalletDeltaInTx(
        tx,
        wallet,
        `redeem:${codeRow.id}:${input.organizationId}`,
        "REDEEM",
        [0n, grantAtoms, 0n],
        {
          grantBreakdown: singleGrantBreakdown(walletGrantId, grantAtoms),
          reference: ["redeem_code", codeRow.id],
        },
      );
      return {
        value: {
          codeId: codeRow.id,
          organizationId: input.organizationId,
          walletGrantId,
          currency: wallet.currency,
          grantAtoms,
          claimedAt: claimRow!.claimed_at,
        },
        touchedOrgIds: [input.organizationId],
      };
    },
  );
  return { ...value, snapshot: snapshots[0]! };
}

export type TriggerReferralRewardResult = {
  referrerOrgId: string;
  refereeOrgId: string;
  applied: boolean;
  rewardId: string | null;
  walletGrantId: string | null;
  currency: SettlementCurrency;
  rewardAtoms: bigint;
  snapshot: HydratedOrgBalance | null;
};

export async function triggerReferralReward(
  db: SQL,
  quotaGuard: QuotaGuard | null,
  input: TriggerReferralRewardInput,
): Promise<TriggerReferralRewardResult> {
  if (input.baseAtoms <= 0n) failPayment("INVALID_AMOUNT", "baseAtoms must be positive");
  const triggerId = input.triggerId.trim();
  if (!triggerId) failPayment("INVALID_ARGUMENT", "triggerId is required");
  if (input.referrerOrgId === input.refereeOrgId) {
    failPayment("SELF_REFERRAL_FORBIDDEN", "Self-referral forbidden");
  }
  const [refereeRow]: { id: string; referred_by_org_id: string | null }[] =
    await db`SELECT id, referred_by_org_id FROM public.organizations WHERE id = ${input.refereeOrgId}::uuid`;
  if (!refereeRow) failPayment("ORGANIZATION_NOT_FOUND", "Referee organization not found", 404);
  const referrerOrgId = refereeRow.referred_by_org_id;
  if (!referrerOrgId) failPayment("NO_REFERRER", "Organization has no referrer");
  if (referrerOrgId === input.refereeOrgId) {
    failPayment("SELF_REFERRAL_FORBIDDEN", "Self-referral forbidden");
  }
  if (input.referrerOrgId && input.referrerOrgId !== referrerOrgId) {
    failPayment("REFERRER_MISMATCH", "Referrer mismatch", 409);
  }

  type RewardOutcome = Omit<TriggerReferralRewardResult, "snapshot">;
  const buildOutcome = (
    applied: boolean,
    rewardId: string | null,
    walletGrantId: string | null,
    currency: SettlementCurrency,
    rewardAtoms: bigint,
    touchedOrgIds: string[],
  ): { value: RewardOutcome; touchedOrgIds: string[] } => ({
    value: {
      referrerOrgId,
      refereeOrgId: input.refereeOrgId,
      applied,
      rewardId,
      walletGrantId,
      currency,
      rewardAtoms,
    },
    touchedOrgIds,
  });

  const { value, snapshots } = await withLockedWallets(
    db,
    quotaGuard,
    [referrerOrgId, input.refereeOrgId],
    async (tx, lockedWallets) => {
      const [currentReferee]: { referred_by_org_id: string | null }[] =
        await tx`SELECT referred_by_org_id FROM public.organizations WHERE id = ${input.refereeOrgId}::uuid`;
      if (currentReferee?.referred_by_org_id !== referrerOrgId) {
        failPayment("REFERRER_MISMATCH", "Referrer changed", 409);
      }
      if (!(await isEligibleReferralPairInTx(tx, referrerOrgId, input.refereeOrgId))) {
        failPayment("SELF_REFERRAL_FORBIDDEN", "Self-referral or disabled referrer forbidden");
      }
      const referrerWallet = lockedWallets.get(referrerOrgId)!;
      const refereeWallet = lockedWallets.get(input.refereeOrgId)!;
      const [existingReward]: ExistingReferralRewardRow[] =
        input.triggerType === "USAGE"
          ? await tx`SELECT id, wallet_grant_id, currency, reward_atoms::text FROM public.referral_rewards WHERE trigger_type = 'USAGE' AND trigger_id = ${triggerId} LIMIT 1`
          : await tx`SELECT id, wallet_grant_id, currency, reward_atoms::text FROM public.referral_rewards WHERE trigger_type IN ('FIRST_TOPUP', 'TOPUP') AND trigger_id = ${triggerId} LIMIT 1`;
      if (existingReward) {
        return buildOutcome(
          false,
          existingReward.id,
          existingReward.wallet_grant_id,
          existingReward.currency,
          toBigInt(existingReward.reward_atoms, "reward_atoms"),
          [],
        );
      }
      const settings = await readCommerceSettings(tx);
      const rateBps = input.rateBpsOverride ?? settings.referralRateBps;
      const rewardAtoms = await convertReferralRewardAtomsWithFx(tx, {
        baseAtoms: input.baseAtoms,
        srcCur: input.sourceCurrency ?? refereeWallet.currency,
        dstCur: referrerWallet.currency,
        rateBps,
        pointsPerUsd: settings.pointsPerUsd,
      });
      if (rewardAtoms <= 0n) {
        return buildOutcome(false, null, null, referrerWallet.currency, 0n, []);
      }
      const { rewardId, walletGrantId } = await creditReferralRewardInTx(
        tx,
        referrerWallet,
        input.refereeOrgId,
        input.triggerType,
        triggerId,
        rewardAtoms,
      );
      return buildOutcome(true, rewardId, walletGrantId, referrerWallet.currency, rewardAtoms, [
        referrerOrgId,
      ]);
    },
  );
  return { ...value, snapshot: snapshots[0] ?? null };
}

export function listReferralRewards(db: SQL, referrerOrgId: string, limit = 50) {
  const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)));
  return db<
    ReferralRewardView[]
  >`SELECT id, referrer_org_id, referee_org_id, trigger_type, trigger_id, currency, reward_atoms::text, clawed_back_atoms::text, wallet_grant_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM public.referral_rewards WHERE referrer_org_id = ${referrerOrgId}::uuid ORDER BY created_at DESC, id DESC LIMIT ${safeLimit}`;
}
