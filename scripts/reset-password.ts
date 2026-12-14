import process from "node:process";
import { SQL } from "bun";
import { hashPassword } from "../apps/console-api/src/auth.ts";

function parseArgs(argv: readonly string[]) {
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

const dbUrl = process.env.CONSOLE_DATABASE_URL;
if (!dbUrl) {
  console.error("CONSOLE_DATABASE_URL is required");
  process.exit(1);
}

const db = new SQL(dbUrl);
try {
  const passwordHash = await hashPassword(password);
  const updated = await db.begin(async (tx) => {
    const [row] = await tx<
      { id: string; email: string; is_platform_admin: boolean; status: string }[]
    >`
      UPDATE public.users
      SET password_hash = ${passwordHash}, updated_at = now()
      WHERE id = (
        SELECT id FROM public.users
        WHERE (lower(email) = ${email} OR lower(username) = ${email})
          AND status <> 'PENDING_ACTIVATION'
        ORDER BY (lower(email) = ${email}) DESC
        LIMIT 1
      )
      RETURNING id::text, email, is_platform_admin, status
    `;
    if (!row) return null;
    await tx`
      UPDATE public.sessions
      SET revoked_at = now()
      WHERE user_id = ${row.id}::uuid AND revoked_at IS NULL
    `;
    await tx`
      INSERT INTO public.console_audit_logs (id, actor_user_id, actor_email, action, target_type, target_id, metadata)
      VALUES (
        ${crypto.randomUUID()}::uuid,
        NULL,
        'cli:console-reset-password',
        'cli.user.reset_password',
        'user',
        ${row.id},
        ${JSON.stringify({ email: row.email })}::jsonb
      )
    `;
    return row;
  });
  if (!updated) {
    console.error(`Active/suspended user not found for email: ${email}`);
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, user: updated }));
} finally {
  await db.close();
}
