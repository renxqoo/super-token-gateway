type FundingScope = { account_id: string; currency: string; revision: string };
type FundingDenial = FundingScope & {
  kind: "denied";
  channel_id: string;
  rejected_atoms: string;
  expires_at_epoch_ms: number;
};

export type SupplierFundingEvent = FundingDenial | (FundingScope & { kind: "recharged" });

type ScopeState = {
  cleared?: { revision: bigint; until: number };
  denials: FundingDenial[];
};

const CLEARANCE_DURATION_MS = 86_400_000;
export const MAX_FUNDING_DENIALS_PER_SCOPE = 32;

export function createSupplierFundingCooldowns(publish: (event: SupplierFundingEvent) => void) {
  const accounts = new Map<string, Map<string, ScopeState>>();
  let pruneAt = 0;

  function prune(now: number) {
    if (now < pruneAt) return;
    pruneAt = now + 60_000;
    for (const [account, currencies] of accounts) {
      for (const [currency, scope] of currencies) {
        scope.denials = scope.denials.filter((denial) => denial.expires_at_epoch_ms > now);
        if (scope.cleared && scope.cleared.until <= now) delete scope.cleared;
        if (!scope.denials.length && !scope.cleared) currencies.delete(currency);
      }
      if (currencies.size === 0) accounts.delete(account);
    }
  }

  function apply(event: SupplierFundingEvent, now = Date.now()): boolean {
    if (event.kind === "denied" && event.expires_at_epoch_ms <= now) return false;
    prune(now);
    const currencies = accounts.get(event.account_id) ?? new Map<string, ScopeState>();
    const scope = currencies.get(event.currency) ?? { denials: [] };
    const revision = BigInt(event.revision);
    const cleared = scope.cleared?.revision ?? 0n;
    const denials = scope.denials.filter((denial) => denial.expires_at_epoch_ms > now);
    if (event.kind === "recharged") {
      if (scope.cleared && revision <= cleared) return false;
      scope.cleared = { revision, until: now + CLEARANCE_DURATION_MS };
      scope.denials = denials.filter((denial) => BigInt(denial.revision) >= revision);
    } else {
      if (revision < cleared || denials.some((denial) => covers(denial, event))) return false;
      scope.denials = denials.filter((denial) => !covers(event, denial));
      scope.denials.push(event);
      scope.denials.sort(compareDenials);
      scope.denials.length = Math.min(scope.denials.length, MAX_FUNDING_DENIALS_PER_SCOPE);
    }
    currencies.set(event.currency, scope);
    accounts.set(event.account_id, currencies);
    return true;
  }

  return {
    apply,
    record(event: SupplierFundingEvent): void {
      const changed = apply(event);
      if (changed || event.kind === "recharged") publish(event);
    },
    hint(accountId: string, currency: string, atoms: string | bigint, now = Date.now()) {
      const scope = accounts.get(accountId)?.get(currency);
      if (!scope) return undefined;
      const requested = BigInt(atoms);
      return scope.denials.find(
        (denial) => denial.expires_at_epoch_ms > now && BigInt(denial.rejected_atoms) <= requested,
      );
    },
    discardHint(hint: FundingDenial, heldAtoms: bigint) {
      if (heldAtoms < BigInt(hint.rejected_atoms)) return;
      const scope = accounts.get(hint.account_id)?.get(hint.currency);
      if (scope) scope.denials = scope.denials.filter((denial) => denial !== hint);
    },
    activeForAccount(accountId: string, now = Date.now()) {
      prune(now);
      return [...(accounts.get(accountId)?.values() ?? [])].flatMap(({ denials }) => {
        const active = denials.filter((denial) => denial.expires_at_epoch_ms > now);
        const latest = active[0]?.revision;
        return active
          .filter((denial) => denial.revision === latest)
          .map((denial) => ({
            currency: denial.currency,
            minimum_atoms: denial.rejected_atoms,
            expires_at_epoch_ms: denial.expires_at_epoch_ms,
          }));
      });
    },
  };
}

function covers(a: FundingDenial, b: FundingDenial): boolean {
  return (
    BigInt(a.revision) >= BigInt(b.revision) &&
    BigInt(a.rejected_atoms) <= BigInt(b.rejected_atoms) &&
    a.expires_at_epoch_ms >= b.expires_at_epoch_ms
  );
}

function compareDenials(a: FundingDenial, b: FundingDenial): number {
  const revision = BigInt(b.revision) - BigInt(a.revision);
  if (revision !== 0n) return revision < 0n ? -1 : 1;
  const amount = BigInt(a.rejected_atoms) - BigInt(b.rejected_atoms);
  if (amount !== 0n) return amount < 0n ? -1 : 1;
  return b.expires_at_epoch_ms - a.expires_at_epoch_ms;
}
