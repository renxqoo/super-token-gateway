import { createHash } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { GatewayError } from "@gateway/contracts";
import { recordAuditLog } from "../auth.ts";
import {
  parseJsonBody,
  parseLimitOffset,
  parseUuid,
  requireClientAuth,
  type ConsoleDeps,
  type ConsoleEnv,
} from "./shared.ts";

const credentialLeakPattern =
  /\b(?:sk_[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{24,}|oatk_[0-9a-f-]{36}_[A-Za-z0-9_-]{20,})\b/i;

const createTicketSchema = z.strictObject({
  category: z.enum(["billing", "technical", "account", "enterprise", "other"]),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  subject: z.string().trim().min(2).max(200),
  body: z.string().trim().min(1).max(10_000),
  org_id: z.uuid().nullable().optional(),
  billing_account_id: z.uuid().nullable().optional(),
  reference_type: z.enum(["request", "task", "order"]).nullable().optional(),
  reference_id: z.string().trim().max(128).nullable().optional(),
  attachment_ids: z.array(z.uuid()).max(5).default([]),
});

const replySchema = z.strictObject({
  body: z.string().trim().min(1).max(10_000),
  attachment_ids: z.array(z.uuid()).max(5).default([]),
});

const statusSchema = z.strictObject({
  status: z.enum(["open", "pending_customer", "resolved", "closed"]),
  version: z.number().int().min(1),
});

type TicketRow = {
  id: string;
  ticket_no: string;
  user_id: string;
  org_id: string | null;
  billing_account_id: string | null;
  category: string;
  priority: string;
  subject: string;
  status: string;
  version: number;
  reference_type: string | null;
  reference_id: string | null;
  last_message_at: Date;
  created_at: Date;
  updated_at: Date;
  user_email?: string;
  user_display_name?: string;
};

type MessageRow = {
  id: string;
  ticket_id: string;
  author_user_id: string;
  author_role: "customer" | "staff";
  body: string;
  created_at: Date;
  author_email?: string;
  author_display_name?: string;
};

type AttachmentRow = {
  id: string;
  ticket_id: string | null;
  message_id: string | null;
  uploader_user_id: string;
  filename: string;
  content_type: string;
  byte_size: number;
  sha256: string;
  storage_key: string;
  created_at: Date;
};

function assertNoLeakedSecret(text: string): void {
  if (credentialLeakPattern.test(text)) {
    throw new GatewayError(
      400,
      "support_sensitive_content",
      "Please remove raw API keys or credentials before submitting",
    );
  }
}

function generateTicketNo(): string {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = Math.floor(Math.random() * 10_000)
    .toString()
    .padStart(4, "0");
  return `TKT-${stamp}-${rand}`;
}

async function listMessagesWithAttachments(
  deps: ConsoleDeps,
  ticketId: string,
  limit: number,
  offset: number,
) {
  const [messages, countRows] = await Promise.all([
    deps.db<MessageRow[]>`
      SELECT m.id, m.ticket_id, m.author_user_id, m.author_role, m.body, m.created_at,
             u.email AS author_email, u.display_name AS author_display_name
      FROM public.support_messages m
      JOIN public.users u ON u.id = m.author_user_id
      WHERE m.ticket_id = ${ticketId}
      ORDER BY m.created_at ASC, m.id ASC
      LIMIT ${limit} OFFSET ${offset}
    `,
    deps.db<Array<{ total: number }>>`
      SELECT count(*)::int AS total FROM public.support_messages WHERE ticket_id = ${ticketId}
    `,
  ]);
  const msgIds = messages.map((m) => m.id);
  const attachments = msgIds.length
    ? await deps.db<AttachmentRow[]>`
        SELECT id, ticket_id, message_id, uploader_user_id, filename, content_type,
               byte_size, sha256, storage_key, created_at
        FROM public.support_attachments
        WHERE message_id = ANY(${msgIds}::uuid[])
        ORDER BY created_at ASC
      `
    : [];
  const byMsg = new Map<string, AttachmentRow[]>();
  for (const att of attachments) {
    if (!att.message_id) continue;
    const list = byMsg.get(att.message_id) ?? [];
    list.push(att);
    byMsg.set(att.message_id, list);
  }
  return {
    items: messages.map((m) => ({
      id: m.id,
      ticket_id: m.ticket_id,
      author_user_id: m.author_user_id,
      author_role: m.author_role,
      author_email: m.author_email ?? null,
      author_display_name: m.author_display_name ?? null,
      body: m.body,
      created_at: m.created_at,
      attachments: (byMsg.get(m.id) ?? []).map((a) => ({
        id: a.id,
        filename: a.filename,
        content_type: a.content_type,
        byte_size: a.byte_size,
      })),
    })),
    total: countRows[0]?.total ?? 0,
    limit,
    offset,
  };
}

export function createClientSupportRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();
  const auth = requireClientAuth(deps);
  app.use("*", auth);

  app.get("/capabilities", async (c) => {
    const policy = await deps.settings.get("support/policy");
    return c.json({
      enabled: policy.enabled,
      max_attachment_bytes: policy.config.max_attachment_bytes,
      allowed_mime_types: policy.config.allowed_mime_types,
      categories: policy.config.categories,
    });
  });

  app.get("/tickets", async (c) => {
    const user = c.get("user");
    const { limit, offset } = parseLimitOffset(c, 20, 100);
    const status = c.req.query("status")?.trim() || null;
    const category = c.req.query("category")?.trim() || null;
    const [items, countRows] = await Promise.all([
      deps.db<TicketRow[]>`
        SELECT id, ticket_no, user_id, org_id, billing_account_id, category, priority,
               subject, status, version, reference_type, reference_id, last_message_at,
               created_at, updated_at
        FROM public.support_tickets
        WHERE user_id = ${user.id}
          AND (${status}::text IS NULL OR status = ${status}::text)
          AND (${category}::text IS NULL OR category = ${category}::text)
        ORDER BY updated_at DESC, id DESC
        LIMIT ${limit} OFFSET ${offset}
      `,
      deps.db<Array<{ total: number }>>`
        SELECT count(*)::int AS total FROM public.support_tickets
        WHERE user_id = ${user.id}
          AND (${status}::text IS NULL OR status = ${status}::text)
          AND (${category}::text IS NULL OR category = ${category}::text)
      `,
    ]);
    return c.json({ items, total: countRows[0]?.total ?? 0, limit, offset });
  });

  app.post("/tickets", async (c) => {
    const policy = await deps.settings.get("support/policy");
    if (!policy.enabled) {
      throw new GatewayError(403, "support_disabled", "Support ticket submission is disabled");
    }
    const user = c.get("user");
    const body = await parseJsonBody(c, createTicketSchema);
    assertNoLeakedSecret(body.subject);
    assertNoLeakedSecret(body.body);
    const idemKey = c.req.header("idempotency-key")?.trim().slice(0, 128) || null;
    if (idemKey) {
      const [existing] = await deps.db<TicketRow[]>`
        SELECT id, ticket_no, user_id, org_id, billing_account_id, category, priority,
               subject, status, version, reference_type, reference_id, last_message_at,
               created_at, updated_at
        FROM public.support_tickets
        WHERE user_id = ${user.id} AND idempotency_key = ${idemKey}
        LIMIT 1
      `;
      if (existing) return c.json({ ticket: existing, reused: true }, 200);
    }

    const ticketId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const ticketNo = generateTicketNo();
    const ticket = await deps.db.begin(async (tx) => {
      const [row] = await tx<TicketRow[]>`
        INSERT INTO public.support_tickets (
          id, ticket_no, user_id, org_id, billing_account_id, category, priority,
          subject, status, version, reference_type, reference_id, idempotency_key
        )
        VALUES (
          ${ticketId}, ${ticketNo}, ${user.id}, ${body.org_id ?? null},
          ${body.billing_account_id ?? null}, ${body.category}, ${body.priority},
          ${body.subject}, 'open', 1, ${body.reference_type ?? null},
          ${body.reference_id ?? null}, ${idemKey}
        )
        RETURNING id, ticket_no, user_id, org_id, billing_account_id, category, priority,
                  subject, status, version, reference_type, reference_id, last_message_at,
                  created_at, updated_at
      `;
      await tx`
        INSERT INTO public.support_messages (
          id, ticket_id, author_user_id, author_role, body, idempotency_key
        )
        VALUES (${messageId}, ${ticketId}, ${user.id}, 'customer', ${body.body}, ${idemKey})
      `;
      if (body.attachment_ids.length > 0) {
        await tx`
          UPDATE public.support_attachments
          SET ticket_id = ${ticketId}, message_id = ${messageId}
          WHERE id = ANY(${body.attachment_ids}::uuid[])
            AND uploader_user_id = ${user.id}
            AND ticket_id IS NULL
        `;
      }
      return row!;
    });

    await recordAuditLog(deps.orm, {
      actor: user,
      ...(body.org_id ? { orgId: body.org_id } : {}),
      action: "support.ticket_create",
      targetType: "support_ticket",
      targetId: ticketId,
    });
    return c.json({ ticket, reused: false }, 201);
  });

  app.get("/tickets/:id", async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const [ticket] = await deps.db<TicketRow[]>`
      SELECT id, ticket_no, user_id, org_id, billing_account_id, category, priority,
             subject, status, version, reference_type, reference_id, last_message_at,
             created_at, updated_at
      FROM public.support_tickets
      WHERE id = ${id} AND user_id = ${user.id}
      LIMIT 1
    `;
    if (!ticket) throw new GatewayError(404, "not_found", "Support ticket not found");
    return c.json(ticket);
  });

  app.get("/tickets/:id/messages", async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const [ticket] = await deps.db<Array<{ id: string }>>`
      SELECT id FROM public.support_tickets WHERE id = ${id} AND user_id = ${user.id} LIMIT 1
    `;
    if (!ticket) throw new GatewayError(404, "not_found", "Support ticket not found");
    const { limit, offset } = parseLimitOffset(c, 50, 100);
    return c.json(await listMessagesWithAttachments(deps, id, limit, offset));
  });

  app.post("/tickets/:id/messages", async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, replySchema);
    assertNoLeakedSecret(body.body);
    const idemKey = c.req.header("idempotency-key")?.trim().slice(0, 128) || null;
    const [ticket] = await deps.db<TicketRow[]>`
      SELECT id, ticket_no, user_id, org_id, billing_account_id, category, priority,
             subject, status, version, reference_type, reference_id, last_message_at,
             created_at, updated_at
      FROM public.support_tickets WHERE id = ${id} AND user_id = ${user.id} LIMIT 1
    `;
    if (!ticket) throw new GatewayError(404, "not_found", "Support ticket not found");
    if (idemKey) {
      const [existing] = await deps.db<Array<{ id: string }>>`
        SELECT id FROM public.support_messages WHERE ticket_id = ${id} AND idempotency_key = ${idemKey} LIMIT 1
      `;
      if (existing) return c.json({ ticket, message_id: existing.id, reused: true }, 200);
    }
    const messageId = crypto.randomUUID();
    const updated = await deps.db.begin(async (tx) => {
      await tx`
        INSERT INTO public.support_messages (id, ticket_id, author_user_id, author_role, body, idempotency_key)
        VALUES (${messageId}, ${id}, ${user.id}, 'customer', ${body.body}, ${idemKey})
      `;
      if (body.attachment_ids.length > 0) {
        await tx`
          UPDATE public.support_attachments
          SET ticket_id = ${id}, message_id = ${messageId}
          WHERE id = ANY(${body.attachment_ids}::uuid[])
            AND uploader_user_id = ${user.id}
            AND ticket_id IS NULL
        `;
      }
      const [row] = await tx<TicketRow[]>`
        UPDATE public.support_tickets
        SET status = CASE WHEN status = 'closed' THEN 'open' ELSE status END,
            version = version + 1,
            last_message_at = clock_timestamp(),
            updated_at = clock_timestamp()
        WHERE id = ${id}
        RETURNING id, ticket_no, user_id, org_id, billing_account_id, category, priority,
                  subject, status, version, reference_type, reference_id, last_message_at,
                  created_at, updated_at
      `;
      return row!;
    });
    return c.json({ ticket: updated, message_id: messageId, reused: false }, 201);
  });

  app.patch("/tickets/:id/status", async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, statusSchema);
    if (!["open", "closed"].includes(body.status)) {
      throw new GatewayError(403, "forbidden", "Customers can only open or close tickets");
    }
    const [updated] = await deps.db<TicketRow[]>`
      UPDATE public.support_tickets
      SET status = ${body.status}, version = version + 1, updated_at = clock_timestamp()
      WHERE id = ${id} AND user_id = ${user.id} AND version = ${body.version}
      RETURNING id, ticket_no, user_id, org_id, billing_account_id, category, priority,
                subject, status, version, reference_type, reference_id, last_message_at,
                created_at, updated_at
    `;
    if (!updated) {
      const [exists] = await deps.db<Array<{ id: string }>>`
        SELECT id FROM public.support_tickets WHERE id = ${id} AND user_id = ${user.id} LIMIT 1
      `;
      if (!exists) throw new GatewayError(404, "not_found", "Support ticket not found");
      throw new GatewayError(409, "conflict", "Ticket was updated concurrently; refresh and retry");
    }
    return c.json(updated);
  });

  app.post("/attachments", async (c) => {
    const policy = await deps.settings.get("support/policy");
    if (!policy.enabled) {
      throw new GatewayError(403, "support_disabled", "Support attachments are disabled");
    }
    const user = c.get("user");
    const form = await c.req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) {
      throw new GatewayError(400, "validation_error", "Missing multipart file field");
    }
    if (file.size <= 0 || file.size > policy.config.max_attachment_bytes) {
      throw new GatewayError(
        413,
        "attachment_too_large",
        "Attachment exceeds maximum allowed size",
      );
    }
    const contentType = (file.type || "application/octet-stream")
      .split(";")[0]!
      .trim()
      .toLowerCase();
    if (!policy.config.allowed_mime_types.includes(contentType)) {
      throw new GatewayError(400, "unsupported_media_type", "Attachment media type is not allowed");
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");
    const id = crypto.randomUUID();
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "attachment";
    const storageKey = `support/${user.id}/${id}-${safeName}`;
    await deps.storage.put(storageKey, bytes, contentType);
    await deps.db`
      INSERT INTO public.support_attachments (
        id, uploader_user_id, filename, content_type, byte_size, sha256, storage_key
      )
      VALUES (${id}, ${user.id}, ${safeName}, ${contentType}, ${bytes.byteLength}, ${digest}, ${storageKey})
    `;
    return c.json(
      { id, filename: safeName, content_type: contentType, byte_size: bytes.byteLength },
      201,
    );
  });

  app.get("/attachments/:id/content", async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const [att] = await deps.db<AttachmentRow[]>`
      SELECT a.id, a.ticket_id, a.message_id, a.uploader_user_id, a.filename, a.content_type,
             a.byte_size, a.sha256, a.storage_key, a.created_at
      FROM public.support_attachments a
      LEFT JOIN public.support_tickets t ON t.id = a.ticket_id
      WHERE a.id = ${id} AND (a.uploader_user_id = ${user.id} OR t.user_id = ${user.id})
      LIMIT 1
    `;
    if (!att) throw new GatewayError(404, "not_found", "Attachment not found");
    const stored = await deps.storage.get(att.storage_key, att.content_type);
    if (!stored) throw new GatewayError(404, "not_found", "Attachment content unavailable");
    return new Response(new Uint8Array(stored.bytes), {
      headers: {
        "content-type": att.content_type,
        "content-disposition": `attachment; filename="${att.filename}"`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=300",
      },
    });
  });

  app.delete("/attachments/:id", async (c) => {
    const user = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const [removed] = await deps.db<Array<{ storage_key: string }>>`
      DELETE FROM public.support_attachments
      WHERE id = ${id} AND uploader_user_id = ${user.id} AND ticket_id IS NULL
      RETURNING storage_key
    `;
    if (!removed) throw new GatewayError(404, "not_found", "Staged attachment not found");
    await deps.storage.remove(removed.storage_key).catch(() => undefined);
    return c.json({ deleted: true });
  });

  return app;
}

export function createAdminSupportRoutes(deps: ConsoleDeps) {
  const app = new Hono<ConsoleEnv>();

  app.get("/support/tickets", async (c) => {
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    const status = c.req.query("status")?.trim() || null;
    const category = c.req.query("category")?.trim() || null;
    const [items, countRows] = await Promise.all([
      deps.db<TicketRow[]>`
        SELECT t.id, t.ticket_no, t.user_id, t.org_id, t.billing_account_id, t.category,
               t.priority, t.subject, t.status, t.version, t.reference_type, t.reference_id,
               t.last_message_at, t.created_at, t.updated_at,
               u.email AS user_email, u.display_name AS user_display_name
        FROM public.support_tickets t
        JOIN public.users u ON u.id = t.user_id
        WHERE (${status}::text IS NULL OR t.status = ${status}::text)
          AND (${category}::text IS NULL OR t.category = ${category}::text)
        ORDER BY t.updated_at DESC, t.id DESC
        LIMIT ${limit} OFFSET ${offset}
      `,
      deps.db<Array<{ total: number }>>`
        SELECT count(*)::int AS total FROM public.support_tickets
        WHERE (${status}::text IS NULL OR status = ${status}::text)
          AND (${category}::text IS NULL OR category = ${category}::text)
      `,
    ]);
    return c.json({ items, total: countRows[0]?.total ?? 0, limit, offset });
  });

  app.get("/support/tickets/:id", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const [ticket] = await deps.db<TicketRow[]>`
      SELECT t.id, t.ticket_no, t.user_id, t.org_id, t.billing_account_id, t.category,
             t.priority, t.subject, t.status, t.version, t.reference_type, t.reference_id,
             t.last_message_at, t.created_at, t.updated_at,
             u.email AS user_email, u.display_name AS user_display_name
      FROM public.support_tickets t
      JOIN public.users u ON u.id = t.user_id
      WHERE t.id = ${id}
      LIMIT 1
    `;
    if (!ticket) throw new GatewayError(404, "not_found", "Support ticket not found");
    return c.json(ticket);
  });

  app.get("/support/tickets/:id/messages", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const { limit, offset } = parseLimitOffset(c, 50, 200);
    return c.json(await listMessagesWithAttachments(deps, id, limit, offset));
  });

  app.post("/support/tickets/:id/messages", async (c) => {
    const actor = c.get("user");
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, replySchema);
    const messageId = crypto.randomUUID();
    const updated = await deps.db.begin(async (tx) => {
      const [exists] = await tx<Array<{ id: string }>>`
        SELECT id FROM public.support_tickets WHERE id = ${id} FOR UPDATE
      `;
      if (!exists) throw new GatewayError(404, "not_found", "Support ticket not found");
      await tx`
        INSERT INTO public.support_messages (id, ticket_id, author_user_id, author_role, body)
        VALUES (${messageId}, ${id}, ${actor.id}, 'staff', ${body.body})
      `;
      const [row] = await tx<TicketRow[]>`
        UPDATE public.support_tickets
        SET status = CASE WHEN status = 'open' THEN 'pending_customer' ELSE status END,
            version = version + 1,
            last_message_at = clock_timestamp(),
            updated_at = clock_timestamp()
        WHERE id = ${id}
        RETURNING id, ticket_no, user_id, org_id, billing_account_id, category, priority,
                  subject, status, version, reference_type, reference_id, last_message_at,
                  created_at, updated_at
      `;
      return row!;
    });
    return c.json({ ticket: updated, message_id: messageId }, 201);
  });

  app.patch("/support/tickets/:id/status", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const body = await parseJsonBody(c, statusSchema);
    const [updated] = await deps.db<TicketRow[]>`
      UPDATE public.support_tickets
      SET status = ${body.status}, version = version + 1, updated_at = clock_timestamp()
      WHERE id = ${id} AND version = ${body.version}
      RETURNING id, ticket_no, user_id, org_id, billing_account_id, category, priority,
                subject, status, version, reference_type, reference_id, last_message_at,
                created_at, updated_at
    `;
    if (!updated) throw new GatewayError(409, "conflict", "Ticket not found or version mismatch");
    return c.json(updated);
  });

  app.get("/support/attachments/:id/content", async (c) => {
    const id = parseUuid(c.req.param("id"), "id");
    const [att] = await deps.db<AttachmentRow[]>`
      SELECT id, ticket_id, message_id, uploader_user_id, filename, content_type,
             byte_size, sha256, storage_key, created_at
      FROM public.support_attachments WHERE id = ${id} LIMIT 1
    `;
    if (!att) throw new GatewayError(404, "not_found", "Attachment not found");
    const stored = await deps.storage.get(att.storage_key, att.content_type);
    if (!stored) throw new GatewayError(404, "not_found", "Attachment content unavailable");
    return new Response(new Uint8Array(stored.bytes), {
      headers: {
        "content-type": att.content_type,
        "content-disposition": `attachment; filename="${att.filename}"`,
        "x-content-type-options": "nosniff",
      },
    });
  });

  return app;
}
