import { Hono } from "hono";
import { z } from "zod";
import { parseJsonBody, type ConsoleDeps, type ConsoleEnv } from "./shared.ts";

const saveSettingSchema = z.strictObject({
  enabled: z.boolean(),
  config: z.record(z.string(), z.unknown()).default({}),
  secrets: z.record(z.string(), z.string().nullable().optional()).optional(),
  expected_version: z.number().int().min(0).optional(),
});

const testSettingSchema = z.strictObject({
  enabled: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  secrets: z.record(z.string(), z.string().nullable().optional()).optional(),
});

export function createAdminSystemSettingsRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();

  app.get("/system-settings", async (c) => {
    const items = await deps.settings.listForAdmin();
    return c.json({ items });
  });

  app.get("/system-settings/:namespace/:key", async (c) => {
    const item = await deps.settings.getForAdmin(c.req.param("namespace"), c.req.param("key"));
    return c.json(item);
  });

  app.put("/system-settings/:namespace/:key", async (c) => {
    const body = await parseJsonBody(c, saveSettingSchema);
    const updated = await deps.settings.save(
      c.req.param("namespace"),
      c.req.param("key"),
      body,
      c.get("user"),
    );
    return c.json(updated);
  });

  app.post("/system-settings/:namespace/:key/test", async (c) => {
    const rawText = await c.req.text();
    const draft = rawText.trim() ? testSettingSchema.parse(JSON.parse(rawText)) : undefined;
    const result = await deps.settings.testSetting(
      c.req.param("namespace"),
      c.req.param("key"),
      draft,
      c.get("user"),
    );
    return c.json(result);
  });

  return app;
}
