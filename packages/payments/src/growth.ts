import { randomBytes } from "node:crypto";
import type { HydratedOrgBalance, QuotaGuard } from "@gateway/billing";
import type { RedeemCodeView, ReferralRewardView } from "@gateway/contracts";
import type { ReferralTriggerType } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { convertReferralRewardAtoms, readCommerceSettings } from "./currency.ts";
import * as L from "./db-locks.ts";
import * as P from "./types.ts";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const sha256Hex = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
type CodeR = L.StrRow<"id" | "grant_atoms"> & {
  currency: SettlementCurrency;
  expired: boolean;
  max_uses: number;
  used_count: number;
};
type ExRefR = L.StrRow<"id" | "wallet_grant_id" | "reward_atoms"> & {
  currency: SettlementCurrency;
};

function normalizeCode(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (s.length < 4 || s.length > 64)
    P.failPayment("INVALID_REDEEM_CODE", "Redeem code must be 4-64 chars");
  return s;
}

function genCode(): string {
  const s = Array.from(randomBytes(12), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]!).join("");
  return `STG-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

export async function creditReferralRewardInTx(
  tx: SQL,
  rw: L.LockedWallet,
  refereeOrgId: string,
  triggerType: ReferralTriggerType,
  triggerId: string,
  rewardAtoms: bigint,
) {
  L.assertLuaSafe(rewardAtoms, "rewardAtoms");
  const walletGrantId = await L.insertWalletGrantInTx(
    tx,
    rw,
    "REFERRAL_REWARD",
    rewardAtoms,
    null,
    triggerId,
  );
  const [ins]: L.StrRow<"id">[] =
    await tx`INSERT INTO public.referral_rewards (referrer_org_id, referee_org_id, trigger_type, trigger_id, currency, reward_atoms, wallet_grant_id) VALUES (${rw.organizationId}::uuid, ${refereeOrgId}::uuid, ${triggerType}, ${triggerId}, ${rw.currency}, ${`${rewardAtoms}`}::bigint, ${walletGrantId}::uuid) RETURNING id`;
  await L.applyWalletDeltaInTx(
    tx,
    rw,
    `referral_reward:${triggerType}:${triggerId}`,
    "REFERRAL_REWARD",
    [0n, rewardAtoms, 0n],
    {
      gb: L.gb1(walletGrantId, rewardAtoms),
      ref: ["referral_reward", ins!.id],
    },
  );
  return { rewardId: ins!.id, walletGrantId };
}

export type CreateRedeemCodeParams = {
  code?: string | undefined;
  currency: SettlementCurrency;
  grantAtoms: bigint;
  expiresAt?: string | null | undefined;
  maxUses?: number | undefined;
};

export async function createRedeemCode(
  db: SQL,
  i: CreateRedeemCodeParams,
): Promise<{ code: string; record: RedeemCodeView }> {
  if (i.grantAtoms <= 0n) P.failPayment("INVALID_AMOUNT", "grantAtoms must be positive");
  L.assertLuaSafe(i.grantAtoms, "grantAtoms");
  const maxUses = i.maxUses ?? 1;
  if (!Number.isSafeInteger(maxUses) || maxUses < 1)
    P.failPayment("INVALID_ARGUMENT", "maxUses must be >= 1");
  const code = i.code ? normalizeCode(i.code) : genCode();
  try {
    const [r]: RedeemCodeView[] =
      await db`INSERT INTO public.redeem_codes (code_hash, code_prefix, currency, grant_atoms, expires_at, max_uses) VALUES (${sha256Hex(code)}, ${code.slice(0, Math.min(8, code.length))}, ${i.currency}, ${`${i.grantAtoms}`}::bigint, ${i.expiresAt ?? null}::timestamptz, ${maxUses}) RETURNING id, code_prefix, currency, grant_atoms::text, to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at, max_uses, used_count, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;
    return { code, record: r! };
  } catch (e) {
    if (L.extractPgCode(e) === "23505")
      P.failPayment("REDEEM_CODE_EXISTS", "Redeem code already exists", 409, e);
    throw e;
  }
}

export type ClaimRedeemCodeResult = {
  codeId: string;
  organizationId: string;
  walletGrantId: string;
  currency: SettlementCurrency;
  grantAtoms: bigint;
  claimedAt: string;
  snapshot: HydratedOrgBalance;
};

export async function claimRedeemCode(
  db: SQL,
  qg: QuotaGuard | null,
  i: { organizationId: string; code: string },
): Promise<ClaimRedeemCodeResult> {
  const codeHash = sha256Hex(normalizeCode(i.code));
  const res = await db.begin("isolation level read committed", async (tx) => {
    const w = (await L.lockWalletsAscInTx(tx, [i.organizationId])).get(i.organizationId)!;
    const [org]: { disabled: boolean }[] =
      await tx`SELECT disabled FROM public.organizations WHERE id = ${i.organizationId}::uuid`;
    if (org?.disabled) P.failPayment("ORGANIZATION_DISABLED", "Organization is disabled", 403);
    const [c]: CodeR[] =
      await tx`SELECT id, currency, grant_atoms::text, (expires_at IS NOT NULL AND expires_at <= now()) AS expired, max_uses, used_count FROM public.redeem_codes WHERE code_hash = ${codeHash} FOR UPDATE`;
    if (!c) P.failPayment("REDEEM_CODE_NOT_FOUND", "Redeem code not found", 404);
    if (c.expired) P.failPayment("REDEEM_CODE_EXPIRED", "Redeem code expired", 409);
    if (c.currency !== w.currency)
      P.failPayment("CURRENCY_MISMATCH", "Redeem currency mismatch", 409);
    if (c.used_count >= c.max_uses)
      P.failPayment("REDEEM_CODE_EXHAUSTED", "Redeem code exhausted", 409);
    const [ex]: L.StrRow<"wallet_grant_id">[] =
      await tx`SELECT wallet_grant_id FROM public.redeem_code_claims WHERE code_id = ${c.id}::uuid AND organization_id = ${i.organizationId}::uuid`;
    if (ex) P.failPayment("REDEEM_CODE_ALREADY_CLAIMED", "Already claimed", 409);
    const [upd]: { used_count: number }[] =
      await tx`UPDATE public.redeem_codes SET used_count = used_count + 1 WHERE id = ${c.id}::uuid AND used_count < max_uses RETURNING used_count`;
    if (!upd) P.failPayment("REDEEM_CODE_EXHAUSTED", "Redeem code exhausted", 409);

    const grantAtoms = L.toBigInt(c.grant_atoms, "grant_atoms");
    L.assertLuaSafe(grantAtoms, "grantAtoms");
    const walletGrantId = await L.insertWalletGrantInTx(
      tx,
      w,
      "REDEEM_CODE",
      grantAtoms,
      null,
      c.id,
    );
    const [cl]: L.StrRow<"claimed_at">[] =
      await tx`INSERT INTO public.redeem_code_claims (code_id, organization_id, wallet_grant_id) VALUES (${c.id}::uuid, ${i.organizationId}::uuid, ${walletGrantId}::uuid) RETURNING to_char(claimed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS claimed_at`;
    await L.applyWalletDeltaInTx(
      tx,
      w,
      `redeem:${c.id}:${i.organizationId}`,
      "REDEEM",
      [0n, grantAtoms, 0n],
      {
        gb: L.gb1(walletGrantId, grantAtoms),
        ref: ["redeem_code", c.id],
      },
    );
    const [snapshot] = await L.readOrgBalancesInTx(tx, [i.organizationId]);
    return {
      codeId: c.id,
      organizationId: i.organizationId,
      walletGrantId,
      currency: w.currency,
      grantAtoms,
      claimedAt: cl!.claimed_at,
      snapshot: snapshot!,
    };
  });
  await L.syncQuotaSnapshots(qg, [res.snapshot]);
  return res;
}

export type TriggerReferralRewardResult = {
  applied: boolean;
  rewardId: string | null;
  walletGrantId: string | null;
  referrerOrgId: string;
  refereeOrgId: string;
  currency: SettlementCurrency;
  rewardAtoms: bigint;
  snapshot: HydratedOrgBalance | null;
};

export async function triggerReferralReward(
  db: SQL,
  qg: QuotaGuard | null,
  i: P.TriggerReferralRewardInput,
): Promise<TriggerReferralRewardResult> {
  if (i.baseAtoms <= 0n) P.failPayment("INVALID_AMOUNT", "baseAtoms must be positive");
  const triggerId = i.triggerId.trim();
  if (!triggerId) P.failPayment("INVALID_ARGUMENT", "triggerId is required");
  if (i.referrerOrgId === i.refereeOrgId)
    P.failPayment("SELF_REFERRAL_FORBIDDEN", "Self-referral is forbidden");

  const [ref]: { id: string; referred_by_org_id: string | null }[] =
    await db`SELECT id, referred_by_org_id FROM public.organizations WHERE id = ${i.refereeOrgId}::uuid`;
  if (!ref) P.failPayment("ORGANIZATION_NOT_FOUND", "Referee organization not found", 404);
  const targetRefId = ref.referred_by_org_id;
  if (!targetRefId) P.failPayment("NO_REFERRER", "Organization has no referrer");
  if (targetRefId === i.refereeOrgId)
    P.failPayment("SELF_REFERRAL_FORBIDDEN", "Self-referral is forbidden");
  if (i.referrerOrgId && i.referrerOrgId !== targetRefId)
    P.failPayment("REFERRER_MISMATCH", "Referrer mismatch", 409);

  const res = await db.begin("isolation level read committed", async (tx) => {
    const locked = await L.lockWalletsAscInTx(tx, [targetRefId, i.refereeOrgId]);
    const [cur]: { referred_by_org_id: string | null }[] =
      await tx`SELECT referred_by_org_id FROM public.organizations WHERE id = ${i.refereeOrgId}::uuid`;
    if (cur?.referred_by_org_id !== targetRefId)
      P.failPayment("REFERRER_MISMATCH", "Referrer changed", 409);
    const rw = locked.get(targetRefId)!;
    const ew = locked.get(i.refereeOrgId)!;
    const [ex]: ExRefR[] =
      await tx`SELECT id, wallet_grant_id, currency, reward_atoms::text FROM public.referral_rewards WHERE trigger_type = ${i.triggerType} AND trigger_id = ${triggerId}`;
    const mk = (
      applied: boolean,
      rewardId: string | null,
      walletGrantId: string | null,
      currency: SettlementCurrency,
      rewardAtoms: bigint,
      snapshot: HydratedOrgBalance | null,
    ) => ({
      applied,
      rewardId,
      walletGrantId,
      referrerOrgId: targetRefId,
      refereeOrgId: i.refereeOrgId,
      currency,
      rewardAtoms,
      snapshot,
    });
    if (ex)
      return mk(
        false,
        ex.id,
        ex.wallet_grant_id,
        ex.currency,
        L.toBigInt(ex.reward_atoms, "rw"),
        null,
      );
    const cfg = await readCommerceSettings(tx);
    const reward = convertReferralRewardAtoms(
      i.baseAtoms,
      i.sourceCurrency ?? ew.currency,
      rw.currency,
      i.rateBpsOverride ?? cfg.referralRateBps,
      cfg.pointsPerUsd,
    );
    if (reward <= 0n) return mk(false, null, null, rw.currency, 0n, null);
    const { rewardId, walletGrantId } = await creditReferralRewardInTx(
      tx,
      rw,
      i.refereeOrgId,
      i.triggerType,
      triggerId,
      reward,
    );
    const [snapshot] = await L.readOrgBalancesInTx(tx, [targetRefId]);
    return mk(true, rewardId, walletGrantId, rw.currency, reward, snapshot!);
  });
  if (res.snapshot) await L.syncQuotaSnapshots(qg, [res.snapshot]);
  return res;
}

export function listReferralRewards(
  db: SQL,
  referrerOrgId: string,
  limit = 50,
): Promise<ReferralRewardView[]> {
  return db<
    ReferralRewardView[]
  >`SELECT id, referrer_org_id, referee_org_id, trigger_type, trigger_id, currency, reward_atoms::text, clawed_back_atoms::text, wallet_grant_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM public.referral_rewards WHERE referrer_org_id = ${referrerOrgId}::uuid ORDER BY created_at DESC, id DESC LIMIT ${Math.min(200, Math.max(1, Math.trunc(limit)))}`;
}
