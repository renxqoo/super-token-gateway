import type { SQL } from "bun";

export async function claimBackgroundChannelProbe(
  db: SQL,
  channelId: string,
  intervalMs: number,
  recoveryVersion: string,
): Promise<string | undefined> {
  const [claim] = await db`
    INSERT INTO public.channel_probe_claims (channel_id, claim_id, recovery_version, next_probe_at)
    VALUES (${channelId}::uuid, gen_random_uuid(), ${recoveryVersion}, clock_timestamp() + ${intervalMs}::double precision * interval '1 millisecond')
    ON CONFLICT (channel_id) DO UPDATE
    SET next_probe_at = clock_timestamp() + ${intervalMs}::double precision * interval '1 millisecond',
        consecutive_successes = CASE WHEN channel_probe_claims.claim_id IS NULL
          AND channel_probe_claims.recovery_version = excluded.recovery_version
                                    THEN channel_probe_claims.consecutive_successes ELSE 0 END,
        recovery_version = excluded.recovery_version,
        claim_id = excluded.claim_id
    WHERE channel_probe_claims.next_probe_at <= clock_timestamp()
    RETURNING claim_id::text
  `;
  return claim?.claim_id;
}

export async function completeBackgroundChannelProbe(
  db: SQL,
  channelId: string,
  claimId: string,
  success: boolean,
  threshold: number,
): Promise<boolean> {
  const [result] = await db`
    WITH previous AS (
      SELECT consecutive_successes
      FROM public.channel_probe_claims
      WHERE channel_id = ${channelId} AND claim_id = ${claimId}
      FOR UPDATE
    )
    UPDATE public.channel_probe_claims AS claim
    SET claim_id = NULL,
        consecutive_successes = CASE
          WHEN ${success}::boolean AND previous.consecutive_successes + 1 < ${threshold}::double precision
          THEN previous.consecutive_successes + 1 ELSE 0 END
    FROM previous
    WHERE claim.channel_id = ${channelId} AND claim.claim_id = ${claimId}
    RETURNING ${success}::boolean AND previous.consecutive_successes + 1 >= ${threshold}::double precision AS recovered
  `;
  return result?.recovered === true;
}
