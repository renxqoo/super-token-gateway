import { ModelError } from "../values/errors.ts";
import type { UsageDialect } from "../values/vocabulary.ts";

export function assertSingleTurnUsage(kind: UsageDialect, usage: Record<string, unknown>): void {
  const iterations = usage.iterations;
  if (
    kind === "anthropic" &&
    iterations !== undefined &&
    iterations !== null &&
    (!Array.isArray(iterations) || iterations.length > 0)
  )
    throw new ModelError(
      502,
      "invalid_upstream_usage",
      "Provider supplied billing evidence for internal iterations outside the reservation",
    );
}

export function geminiOutputTokens(
  candidates: string,
  thoughts: string | undefined,
  input: string | undefined,
  total: string | undefined,
): string {
  if (thoughts === undefined || thoughts === "0") return candidates;
  const count = BigInt(candidates);
  const reasoning = BigInt(thoughts);
  if (
    input !== undefined &&
    total !== undefined &&
    count >= reasoning &&
    BigInt(input) + count === BigInt(total)
  )
    return candidates;
  return (count + reasoning).toString();
}
