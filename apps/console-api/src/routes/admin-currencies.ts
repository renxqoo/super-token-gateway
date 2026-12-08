import { GatewayError } from "@gateway/contracts";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { recordAuditLog } from "../auth.ts";
import { currencies } from "../db/schema.ts";
import { currencySchema, parseJsonBody, type ConsoleDeps, type ConsoleEnv } from "./shared.ts";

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
});
const createCurrencySchema = currencyDetailsSchema.extend({ code: currencySchema });

function parseCode(value: string) {
  const result = currencySchema.safeParse(value);
  if (!result.success) {
    throw new GatewayError(400, "validation_error", "Invalid currency code");
  }
  return result.data;
}

function requireCurrency(row: typeof currencies.$inferSelect | undefined) {
  if (!row) throw new GatewayError(404, "currency_not_found", "Currency does not exist");
  return row;
}

export function createAdminCurrencyRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();

  app.get("/currencies", async (c) => {
    const items = await deps.orm.select().from(currencies).orderBy(currencies.code);
    return c.json({ items });
  });

  app.post("/currencies", async (c) => {
    const actor = c.get("user");
    const { code, ...metadata } = await parseJsonBody(c, createCurrencySchema);
    const row = await deps.orm.transaction(async (tx) => {
      const [created] = await tx
        .insert(currencies)
        .values({ code, ...metadata })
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
    return c.json(row, 201);
  });

  app.put("/currencies/:code", async (c) => {
    const actor = c.get("user");
    const code = parseCode(c.req.param("code"));
    const metadata = await parseJsonBody(c, currencyDetailsSchema);
    const row = await deps.orm.transaction(async (tx) => {
      const [updated] = await tx
        .update(currencies)
        .set(metadata)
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
    return c.json(row);
  });

  app.delete("/currencies/:code", async (c) => {
    const actor = c.get("user");
    const code = parseCode(c.req.param("code"));
    await deps.orm.transaction(async (tx) => {
      const [deleted] = await tx.delete(currencies).where(eq(currencies.code, code)).returning();
      const { name, symbol } = requireCurrency(deleted);
      await recordAuditLog(tx, {
        actor,
        action: "admin.currency.delete",
        targetType: "currency",
        targetId: code,
        metadata: { name, symbol },
      });
    });
    return c.body(null, 204);
  });

  return app;
}
