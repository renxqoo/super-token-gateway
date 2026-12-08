import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import { recordAuditLog, type AuthUser } from "./auth.ts";
import { createConsoleDrizzle } from "./db/schema.ts";
import { currentPointAnchors } from "./point-anchors.ts";
import { anchorFitsOffer, paidPointsAtoms, type PointAnchor } from "./point-billing-policy.ts";
import { extractPgErrno, type ConsoleDeps } from "./routes/shared.ts";

type PointPackageBase = {
  id: string;
  name: string;
  payment_currency: string;
  enabled: boolean;
};

export type PointPackageInput =
  | (PointPackageBase & {
      amount_mode: "FIXED";
      payment_minor: string;
      bonus_points_atoms: string;
      bonus_valid_days: number | null;
    })
  | (PointPackageBase & {
      amount_mode: "CUSTOM";
      min_payment_minor: string;
      max_payment_minor: string;
    });

export type PointPackageRow = PointPackageBase & {
  payment_minor_digits: number;
  amount_mode: PointPackageInput["amount_mode"];
  payment_minor: string | null;
  min_payment_minor: string | null;
  max_payment_minor: string | null;
  bonus_points_atoms: string;
  bonus_valid_days: number | null;
  updated_at: Date;
};

function packageColumns(sql: SQL) {
  return sql`
    p.id, p.name, p.payment_currency, c.minor_digits AS payment_minor_digits, p.amount_mode,
    p.payment_minor::text, p.min_payment_minor::text, p.max_payment_minor::text,
    p.bonus_points_atoms::text, p.bonus_valid_days, p.enabled, p.updated_at
  `;
}

const withCurrency = (sql: SQL) => sql`JOIN public.currencies c ON c.code = p.payment_currency`;

export function usablePointAnchor(pkg: PointPackageRow, anchor: PointAnchor | null) {
  const minimum = BigInt(pkg.payment_minor ?? pkg.min_payment_minor!);
  const maximum = BigInt(pkg.payment_minor ?? pkg.max_payment_minor!);
  return anchor &&
    anchorFitsOffer(
      pkg.payment_minor_digits,
      minimum,
      maximum,
      anchor,
      BigInt(pkg.bonus_points_atoms),
    )
    ? anchor
    : null;
}

export async function listPointPackages(deps: ConsoleDeps, forCustomers: boolean) {
  const rows = await deps.db<PointPackageRow[]>`
    SELECT ${packageColumns(deps.db)}
    FROM public.point_packages p ${withCurrency(deps.db)} WHERE p.enabled OR NOT ${forCustomers}
    ORDER BY p.payment_currency, p.amount_mode, coalesce(p.payment_minor, p.min_payment_minor), p.id
  `;
  const anchorFor = await currentPointAnchors(deps);
  const items = rows.map((row) => {
    const anchor = usablePointAnchor(row, anchorFor(row.payment_currency));
    return {
      ...row,
      points_atoms:
        anchor && row.payment_minor !== null
          ? paidPointsAtoms(row.payment_minor_digits, BigInt(row.payment_minor), anchor).toString()
          : null,
      anchor: anchor
        ? {
            fx_rate_id: anchor.id,
            points_numerator: anchor.rate_numerator,
            points_denominator: anchor.rate_denominator,
          }
        : null,
    };
  });
  return forCustomers ? items.filter((item) => item.anchor !== null) : items;
}

export async function savePointPackage(
  deps: ConsoleDeps,
  input: PointPackageInput,
  actor: AuthUser,
) {
  const fixed = input.amount_mode === "FIXED" ? input : null;
  const custom = input.amount_mode === "CUSTOM" ? input : null;
  try {
    return await deps.db.begin(async (tx) => {
      const [row] = await tx<PointPackageRow[]>`
        WITH p AS (INSERT INTO public.point_packages (
          id, name, payment_currency, amount_mode, payment_minor, min_payment_minor,
          max_payment_minor, bonus_points_atoms, bonus_valid_days, enabled
        )
        VALUES (${input.id}, ${input.name}, ${input.payment_currency}, ${input.amount_mode},
          ${fixed?.payment_minor ?? null}::bigint, ${custom?.min_payment_minor ?? null}::bigint,
          ${custom?.max_payment_minor ?? null}::bigint, ${fixed?.bonus_points_atoms ?? "0"}::numeric,
          ${fixed?.bonus_valid_days ?? null}, ${input.enabled})
        ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name,
          payment_currency = EXCLUDED.payment_currency, amount_mode = EXCLUDED.amount_mode,
          payment_minor = EXCLUDED.payment_minor, min_payment_minor = EXCLUDED.min_payment_minor,
          max_payment_minor = EXCLUDED.max_payment_minor,
          bonus_points_atoms = EXCLUDED.bonus_points_atoms,
          bonus_valid_days = EXCLUDED.bonus_valid_days, enabled = EXCLUDED.enabled,
          updated_at = clock_timestamp()
        RETURNING *)
        SELECT ${packageColumns(tx)} FROM p ${withCurrency(tx)}
      `;
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor,
        action: "points.package.save",
        targetType: "point_package",
        targetId: input.id,
        metadata: input,
      });
      return row!;
    });
  } catch (error) {
    if (extractPgErrno(error) === "23503") {
      throw new GatewayError(404, "currency_not_found", "Currency does not exist");
    }
    if (extractPgErrno(error) === "23505") {
      throw new GatewayError(
        409,
        "custom_package_conflict",
        "Another custom-amount package is already on sale in this currency",
      );
    }
    throw error;
  }
}

export async function findPackageOnSale(deps: ConsoleDeps, id: string) {
  const [pkg] = await deps.db<PointPackageRow[]>`
    SELECT ${packageColumns(deps.db)}
    FROM public.point_packages p ${withCurrency(deps.db)} WHERE p.id = ${id} AND p.enabled
  `;
  if (!pkg) throw new GatewayError(404, "not_found", "Active points package not found");
  return pkg;
}

export function orderPaymentMinor(pkg: PointPackageRow, requested: string | undefined) {
  if (pkg.amount_mode === "FIXED") {
    if (requested !== undefined) {
      throw new GatewayError(
        400,
        "validation_error",
        "payment_minor is only accepted for custom-amount packages",
      );
    }
    return pkg.payment_minor!;
  }
  if (requested === undefined) {
    throw new GatewayError(
      400,
      "validation_error",
      "payment_minor is required for custom-amount packages",
    );
  }
  const amount = BigInt(requested);
  if (amount < BigInt(pkg.min_payment_minor!) || amount > BigInt(pkg.max_payment_minor!)) {
    throw new GatewayError(
      409,
      "payment_amount_out_of_range",
      "Amount is outside the range accepted by this package",
    );
  }
  return requested;
}
