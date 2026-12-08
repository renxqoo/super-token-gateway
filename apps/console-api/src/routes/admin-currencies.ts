import { fiatCurrencySchema, GatewayError } from "@gateway/contracts";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { recordAuditLog } from "../auth.ts";
import { currencies } from "../db/schema.ts";
import { extractPgErrno, parseJsonBody, type ConsoleDeps, type ConsoleEnv } from "./shared.ts";

const currencyNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((value) => !value.includes("\0"));
const currencySymbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(16)
  .refine((value) => !value.includes("\0"));
const currencyDetailsSchema = z.strictObject({
  name: currencyNameSchema,
  symbol: currencySymbolSchema.nullable().default(null),
  minor_digits: z.number().int().min(0).max(4),
});

type CurrencyRow = typeof currencies.$inferSelect;

function currencyView({ minorDigits, ...row }: CurrencyRow) {
  return { ...row, minor_digits: minorDigits };
}

const currencyInUse = () =>
  new GatewayError(409, "currency_in_use", "Currency is used by points packages");
const createCurrencySchema = currencyDetailsSchema.extend({ code: fiatCurrencySchema });

function parseCode(value: string) {
  const result = fiatCurrencySchema.safeParse(value);
  if (!result.success) {
    throw new GatewayError(400, "validation_error", "Invalid currency code");
  }
  return result.data;
}

function requireCurrency(row: CurrencyRow | undefined) {
  if (!row) throw new GatewayError(404, "currency_not_found", "Currency does not exist");
  return row;
}

export function createAdminCurrencyRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();

  app.get("/currencies", async (c) => {
    const items = await deps.orm.select().from(currencies).orderBy(currencies.code);
    return c.json({ items: items.map(currencyView) });
  });

  app.post("/currencies", async (c) => {
    const actor = c.get("user");
    const { code, minor_digits, ...details } = await parseJsonBody(c, createCurrencySchema);
    const metadata = { ...details, minor_digits };
    const row = await deps.orm.transaction(async (tx) => {
      const [created] = await tx
        .insert(currencies)
        .values({ code, ...details, minorDigits: minor_digits })
        .onConflictDoNothing({ target: currencies.code })
        .returning();
      if (!created) throw new GatewayError(409, "currency_exists", "Currency code already exists");
      await recordAuditLog(tx, {
        actor,
        action: "admin.currency.create",
        targetType: "currency",
        targetId: code,
        metadata,
      });
      return created;
    });
    return c.json(currencyView(row), 201);
  });

  app.put("/currencies/:code", async (c) => {
    const actor = c.get("user");
    const code = parseCode(c.req.param("code"));
    const metadata = await parseJsonBody(c, currencyDetailsSchema);
    const { minor_digits, ...details } = metadata;
    const row = await deps.orm.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(currencies)
        .where(eq(currencies.code, code))
        .for("update");
      if (requireCurrency(current).minorDigits !== minor_digits) {
        const [used] = await tx.execute(
          sql`SELECT 1 FROM public.point_packages WHERE payment_currency = ${code} LIMIT 1`,
        );
        if (used) throw currencyInUse();
      }
      const [updated] = await tx
        .update(currencies)
        .set({ ...details, minorDigits: minor_digits })
        .where(eq(currencies.code, code))
        .returning();
      const currency = requireCurrency(updated);
      await recordAuditLog(tx, {
        actor,
        action: "admin.currency.update",
        targetType: "currency",
        targetId: code,
        metadata,
      });
      return currency;
    });
    return c.json(currencyView(row));
  });

  app.delete("/currencies/:code", async (c) => {
    const actor = c.get("user");
    const code = parseCode(c.req.param("code"));
    try {
      await deps.orm.transaction(async (tx) => {
        const [deleted] = await tx.delete(currencies).where(eq(currencies.code, code)).returning();
        const { name, symbol, minorDigits } = requireCurrency(deleted);
        await recordAuditLog(tx, {
          actor,
          action: "admin.currency.delete",
          targetType: "currency",
          targetId: code,
          metadata: { name, symbol, minor_digits: minorDigits },
        });
      });
    } catch (error) {
      if (extractPgErrno(error) === "23503") throw currencyInUse();
      throw error;
    }
    return c.body(null, 204);
  });

  return app;
}
