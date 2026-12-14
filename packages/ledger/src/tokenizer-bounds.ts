import type { SQL } from "bun";

export function createTokenizerBoundStore(db: SQL, maxChecks = 1) {
  let checking = 0;
  const stopped = new Set<string>();
  return {
    stopped(proofId: string) {
      return stopped.has(proofId);
    },
    async allowed(proofId: string, signal?: AbortSignal) {
      if (stopped.has(proofId)) return false;
      if (checking >= maxChecks) throw new Error("Tokenizer bound checks at capacity");
      checking++;
      try {
        const disabled = await db.begin(async (tx) => {
          signal?.throwIfAborted();
          await tx`SET LOCAL lock_timeout='40ms'`;
          signal?.throwIfAborted();
          const query = tx`SELECT 1 FROM public.tokenizer_bound_violations WHERE proof_id=${proofId}`;
          const cancel = () => {
            query.cancel();
          };
          signal?.addEventListener("abort", cancel, { once: true });
          try {
            return (await query).length > 0;
          } finally {
            signal?.removeEventListener("abort", cancel);
          }
        });
        if (disabled) stopped.add(proofId);
        return !stopped.has(proofId);
      } finally {
        checking--;
      }
    },
    async disable(event: {
      proof_id: string;
      route_id: string;
      plugin_id: string;
      request_id: string;
      bound_tokens: string;
      observed_tokens: string;
    }) {
      stopped.add(event.proof_id);
      await db.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout='40ms'`;
        await tx`INSERT INTO public.tokenizer_bound_violations (proof_id,route_id,plugin_id,request_id,bound_tokens,observed_tokens)
    VALUES (${event.proof_id},${event.route_id},${event.plugin_id},${event.request_id},${event.bound_tokens},${event.observed_tokens})
    ON CONFLICT (proof_id) DO NOTHING`;
      });
    },
  };
}
