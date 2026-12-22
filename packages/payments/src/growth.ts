import { randomBytes } from "node:crypto";
import type { HydratedOrgBalance, QuotaGuard } from "@gateway/billing";
import type { RedeemCodeView, ReferralRewardView } from "@gateway/contracts";
import type { ReferralTriggerType } from "@gateway/db";
import type { SettlementCurrency } from "@gateway/kernel";
import type { SQL } from "bun";
import { convertReferralRewardAtomsWithFx, readCommerceSettings } from "./currency.ts";
import * as L from "./db-locks.ts";
import * as P from "./types.ts";
import { failPayment as fail } from "./types.ts";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const sha256Hex = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");
const dlt = L.applyWalletDeltaInTx;
type CodeR = L.StrRow<"id" | "grant_atoms"> & {
  currency: SettlementCurrency;
  expired: boolean;
  max_uses: number;
  used_count: number;
};
type ExRefR = L.StrRow<"id" | "wallet_grant_id" | "reward_atoms"> & {
  currency: SettlementCurrency;
};

function normCode(raw: string): string {
  const s = raw.trim().toUpperCase();
  if (s.length < 4 || s.length > 64) fail("INVALID_REDEEM_CODE", "Redeem code must be 4-64 chars");
  return s;
}

const genCode = () => {
  const s = Array.from(randomBytes(12), (b) => ALPHABET[b % ALPHABET.length]!).join("");
  return `STG-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
};

export async function isEligibleReferralPairInTx(tx: SQL, refId: string, eeId: string) {
  if (refId === eeId) return false;
  const [r]: { ok: boolean }[] =
    await tx`SELECT (NOT o.disabled AND NOT EXISTS (SELECT 1 FROM public.org_members a JOIN public.org_members b ON a.user_id = b.user_id WHERE a.organization_id = ${refId}::uuid AND b.organization_id = ${eeId}::uuid)) AS ok FROM public.organizations o WHERE o.id = ${refId}::uuid`;
  return r?.ok === true;
}

export async function creditReferralRewardInTx(
  tx: SQL,
  rw: L.LockedWallet,
  eeId: string,
  tt: ReferralTriggerType,
  tid: string,
  amt: bigint,
) {
  L.assertLuaSafe(amt, "rewardAtoms");
  const gid = await L.insertWalletGrantInTx(tx, rw, "REFERRAL_REWARD", amt, null, tid);
  const [ins]: L.StrRow<"id">[] =
    await tx`INSERT INTO public.referral_rewards (referrer_org_id, referee_org_id, trigger_type, trigger_id, currency, reward_atoms, wallet_grant_id) VALUES (${rw.organizationId}::uuid, ${eeId}::uuid, ${tt}, ${tid}, ${rw.currency}, ${`${amt}`}::bigint, ${gid}::uuid) RETURNING id`;
  const o: L.DeltaOpt = { gb: L.gb1(gid, amt), ref: ["referral_reward", ins!.id] };
  await dlt(tx, rw, `referral_reward:${tt}:${tid}`, "REFERRAL_REWARD", [0n, amt, 0n], o);
  return { rewardId: ins!.id, walletGrantId: gid };
}

export type CreateRedeemCodeParams = {
  code?: string | undefined;
  currency: SettlementCurrency;
  grantAtoms: bigint;
  expiresAt?: string | null | undefined;
  maxUses?: number | undefined;
};

export async function createRedeemCode(db: SQL, i: CreateRedeemCodeParams) {
  if (i.grantAtoms <= 0n) fail("INVALID_AMOUNT", "grantAtoms must be positive");
  L.assertLuaSafe(i.grantAtoms, "grantAtoms");
  const maxUses = i.maxUses ?? 1;
  if (!Number.isSafeInteger(maxUses) || maxUses < 1) fail("INVALID_ARGUMENT", "maxUses >= 1");
  const code = i.code ? normCode(i.code) : genCode();
  try {
    const [r]: RedeemCodeView[] =
      await db`INSERT INTO public.redeem_codes (code_hash, code_prefix, currency, grant_atoms, expires_at, max_uses) VALUES (${sha256Hex(code)}, ${code.slice(0, Math.min(8, code.length))}, ${i.currency}, ${`${i.grantAtoms}`}::bigint, ${i.expiresAt ?? null}::timestamptz, ${maxUses}) RETURNING id, code_prefix, currency, grant_atoms::text, to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expires_at, max_uses, used_count, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at`;
    return { code, record: r! };
  } catch (e) {
    if (L.extractPgCode(e) === "23505") fail("REDEEM_CODE_EXISTS", "Redeem code exists", 409, e);
    throw e;
  }
}

export type ClaimRedeemCodeResult = P.R<
  "codeId" | "organizationId" | "walletGrantId" | "claimedAt",
  string
> & {
  currency: SettlementCurrency;
  grantAtoms: bigint;
  snapshot: HydratedOrgBalance;
};

export async function claimRedeemCode(
  db: SQL,
  qg: QuotaGuard | null,
  i: { organizationId: string; code: string },
): Promise<ClaimRedeemCodeResult> {
  const hash = sha256Hex(normCode(i.code));
  const { val, snaps } = await L.withLockedWallets(db, qg, [i.organizationId], async (tx, lk) => {
    const w = lk.get(i.organizationId)!;
    const [org]: { disabled: boolean }[] =
      await tx`SELECT disabled FROM public.organizations WHERE id = ${i.organizationId}::uuid`;
    if (org?.disabled) fail("ORGANIZATION_DISABLED", "Organization is disabled", 403);
    const [c]: CodeR[] =
      await tx`SELECT id, currency, grant_atoms::text, (expires_at IS NOT NULL AND expires_at <= now()) AS expired, max_uses, used_count FROM public.redeem_codes WHERE code_hash = ${hash} FOR UPDATE`;
    if (!c) fail("REDEEM_CODE_NOT_FOUND", "Redeem code not found", 404);
    if (c.expired) fail("REDEEM_CODE_EXPIRED", "Redeem code expired", 409);
    if (c.currency !== w.currency) fail("CURRENCY_MISMATCH", "Redeem currency mismatch", 409);
    if (c.used_count >= c.max_uses) fail("REDEEM_CODE_EXHAUSTED", "Redeem code exhausted", 409);
    const [ex]: L.StrRow<"wallet_grant_id">[] =
      await tx`SELECT wallet_grant_id FROM public.redeem_code_claims WHERE code_id = ${c.id}::uuid AND organization_id = ${i.organizationId}::uuid`;
    if (ex) fail("REDEEM_CODE_ALREADY_CLAIMED", "Already claimed", 409);
    const [upd]: { used_count: number }[] =
      await tx`UPDATE public.redeem_codes SET used_count = used_count + 1 WHERE id = ${c.id}::uuid AND used_count < max_uses RETURNING used_count`;
    if (!upd) fail("REDEEM_CODE_EXHAUSTED", "Redeem code exhausted", 409);
    const grantAtoms = L.toBigInt(c.grant_atoms, "grant_atoms");
    L.assertLuaSafe(grantAtoms, "grantAtoms");
    const gid = await L.insertWalletGrantInTx(tx, w, "REDEEM_CODE", grantAtoms, null, c.id);
    const [cl]: L.StrRow<"claimed_at">[] =
      await tx`INSERT INTO public.redeem_code_claims (code_id, organization_id, wallet_grant_id) VALUES (${c.id}::uuid, ${i.organizationId}::uuid, ${gid}::uuid) RETURNING to_char(claimed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS claimed_at`;
    const o: L.DeltaOpt = { gb: L.gb1(gid, grantAtoms), ref: ["redeem_code", c.id] };
    await dlt(tx, w, `redeem:${c.id}:${i.organizationId}`, "REDEEM", [0n, grantAtoms, 0n], o);
    const val = {
      codeId: c.id,
      organizationId: i.organizationId,
      walletGrantId: gid,
      currency: w.currency,
      grantAtoms,
      claimedAt: cl!.claimed_at,
    };
    return { val, touched: [i.organizationId] };
  });
  return { ...val, snapshot: snaps[0]! };
}

export type TriggerReferralRewardResult = P.R<"referrerOrgId" | "refereeOrgId", string> & {
  applied: boolean;
  rewardId: string | null;
  walletGrantId: string | null;
  currency: SettlementCurrency;
  rewardAtoms: bigint;
  snapshot: HydratedOrgBalance | null;
};

export async function triggerReferralReward(
  db: SQL,
  qg: QuotaGuard | null,
  i: P.TriggerReferralRewardInput,
): Promise<TriggerReferralRewardResult> {
  if (i.baseAtoms <= 0n) fail("INVALID_AMOUNT", "baseAtoms must be positive");
  const tid = i.triggerId.trim();
  if (!tid) fail("INVALID_ARGUMENT", "triggerId is required");
  if (i.referrerOrgId === i.refereeOrgId)
    fail("SELF_REFERRAL_FORBIDDEN", "Self-referral forbidden");
  const [ref]: { id: string; referred_by_org_id: string | null }[] =
    await db`SELECT id, referred_by_org_id FROM public.organizations WHERE id = ${i.refereeOrgId}::uuid`;
  if (!ref) fail("ORGANIZATION_NOT_FOUND", "Referee organization not found", 404);
  const refId = ref.referred_by_org_id;
  if (!refId) fail("NO_REFERRER", "Organization has no referrer");
  if (refId === i.refereeOrgId) fail("SELF_REFERRAL_FORBIDDEN", "Self-referral forbidden");
  if (i.referrerOrgId && i.referrerOrgId !== refId)
    fail("REFERRER_MISMATCH", "Referrer mismatch", 409);

  type RVal = Omit<TriggerReferralRewardResult, "snapshot">;
  const mk = (
    applied: boolean,
    rewardId: string | null,
    walletGrantId: string | null,
    currency: SettlementCurrency,
    rewardAtoms: bigint,
    touched: string[],
  ): { val: RVal; touched: string[] } => ({
    val: {
      referrerOrgId: refId,
      refereeOrgId: i.refereeOrgId,
      applied,
      rewardId,
      walletGrantId,
      currency,
      rewardAtoms,
    },
    touched,
  });
  const { val, snaps } = await L.withLockedWallets(
    db,
    qg,
    [refId, i.refereeOrgId],
    async (tx, lk) => {
      const [cur]: { referred_by_org_id: string | null }[] =
        await tx`SELECT referred_by_org_id FROM public.organizations WHERE id = ${i.refereeOrgId}::uuid`;
      if (cur?.referred_by_org_id !== refId) fail("REFERRER_MISMATCH", "Referrer changed", 409);
      if (!(await isEligibleReferralPairInTx(tx, refId, i.refereeOrgId)))
        fail("SELF_REFERRAL_FORBIDDEN", "Self-referral or disabled referrer forbidden");
      const [rw, ew] = [lk.get(refId)!, lk.get(i.refereeOrgId)!];
      const [ex]: ExRefR[] =
        i.triggerType === "USAGE"
          ? await tx`SELECT id, wallet_grant_id, currency, reward_atoms::text FROM public.referral_rewards WHERE trigger_type = 'USAGE' AND trigger_id = ${tid} LIMIT 1`
          : await tx`SELECT id, wallet_grant_id, currency, reward_atoms::text FROM public.referral_rewards WHERE trigger_type IN ('FIRST_TOPUP', 'TOPUP') AND trigger_id = ${tid} LIMIT 1`;
      if (ex)
        return mk(
          false,
          ex.id,
          ex.wallet_grant_id,
          ex.currency,
          L.toBigInt(ex.reward_atoms, "rw"),
          [],
        );
      const cfg = await readCommerceSettings(tx);
      const rate = i.rateBpsOverride ?? cfg.referralRateBps;
      const rew = await convertReferralRewardAtomsWithFx(tx, {
        baseAtoms: i.baseAtoms,
        srcCur: i.sourceCurrency ?? ew.currency,
        dstCur: rw.currency,
        rateBps: rate,
        pointsPerUsd: cfg.pointsPerUsd,
      });
      if (rew <= 0n) return mk(false, null, null, rw.currency, 0n, []);
      const { rewardId, walletGrantId } = await creditReferralRewardInTx(
        tx,
        rw,
        i.refereeOrgId,
        i.triggerType,
        tid,
        rew,
      );
      return mk(true, rewardId, walletGrantId, rw.currency, rew, [refId]);
    },
  );
  return { ...val, snapshot: snaps[0] ?? null };
}

export const listReferralRewards = (db: SQL, referrerOrgId: string, limit = 50) =>
  db<
    ReferralRewardView[]
  >`SELECT id, referrer_org_id, referee_org_id, trigger_type, trigger_id, currency, reward_atoms::text, clawed_back_atoms::text, wallet_grant_id, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM public.referral_rewards WHERE referrer_org_id = ${referrerOrgId}::uuid ORDER BY created_at DESC, id DESC LIMIT ${Math.min(200, Math.max(1, Math.trunc(limit)))}`;
