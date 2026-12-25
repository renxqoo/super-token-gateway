import process from "node:process";
import { createDbPool, fastUuidV7 } from "@gateway/db";
import { hashPassword } from "../apps/console-api/src/security.ts";

function parseArgs(argv: readonly string[]): { email: string; password: string } {
  let email = "";
  let password = "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--email" && argv[i + 1]) {
      email = argv[++i]!.trim().toLowerCase();
    } else if (arg === "--password" && argv[i + 1]) {
      password = argv[++i]!;
    }
  }
  return { email, password };
}

const { email, password } = parseArgs(process.argv.slice(2));
if (!email || password.length < 8 || password.length > 128) {
  console.error(
    "Usage: bun run console:reset-password --email <email> --password <8-128 char password>",
  );
  process.exit(1);
}

const dbUrl = process.env.DATABASE_URL?.trim();
if (!dbUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const db = createDbPool(dbUrl, "console", { max: 2 });
try {
  const passwordHash = await hashPassword(password);
  const updated = await db.begin(async (tx) => {
    const [row] = await tx<{ id: string; email: string; role: string; disabled: boolean }[]>`
      UPDATE public.users
      SET password_hash = ${passwordHash}
      WHERE lower(email) = ${email}
      RETURNING id::text, email, role, disabled
    `;
    if (!row) return null;
    await tx`
      DELETE FROM public.sessions
      WHERE user_id = ${row.id}::uuid
    `;
    await tx`
      INSERT INTO public.admin_audit_logs (id, actor_user_id, action, target_type, target_id, payload)
      VALUES (
        ${fastUuidV7()}::uuid,
        NULL,
        'cli.user.reset_password',
        'user',
        ${row.id},
        ${tx.json({ email: row.email, source: "cli:console-reset-password" })}
      )
    `;
    return row;
  });
  if (!updated) {
    console.error(`User not found for email: ${email}`);
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, user: updated }));
} finally {
  await db.close();
}
