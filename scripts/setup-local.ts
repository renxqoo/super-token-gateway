import { chmod, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

if (Bun.version !== "1.5.0") {
  throw new Error(`Use Bun 1.5.0 (found ${Bun.version})`);
}

const file = new URL("../.env.local", import.meta.url);
const localDir = new URL("../.local/", import.meta.url);
await mkdir(localDir, { recursive: true });
const randomHex = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");

if (!(await Bun.file(file).exists())) {
  const password = randomHex();
  await Bun.write(
    file,
    [
      `DATABASE_URL=postgres://gateway:${password}@127.0.0.1:55442/stg_local`,
      "REDIS_URL=redis://127.0.0.1:56382",
      "REDIS_KEY_PREFIX=stg_local",
      `PG_TOOLS_DIRECTORY=${process.env.PG_TOOLS_DIRECTORY ?? fileURLToPath(new URL("../.local/toolchain/pg17/bin", import.meta.url))}`,
      `DURABILITY_REDIS_SERVER=${process.env.DURABILITY_REDIS_SERVER ?? fileURLToPath(new URL("../.local/toolchain/redis74/bin/redis-server", import.meta.url))}`,
      `ENCRYPTION_KEYS=v1:${randomHex()}`,
      `KEY_PEPPER=${randomHex()}`,
      `MOCK_CONTROL_TOKEN=${randomHex()}`,
      "NODE_ENV=development",
      "TZ=UTC",
      "INSECURE_LOCAL_DEV=1",
      "ALLOW_PRIVATE_UPSTREAM=true",
      "PRIVATE_UPSTREAM_CIDRS=127.0.0.0/8",
      "HOST=127.0.0.1",
      "PORT=8080",
      "WORKER_HEALTH_PORT=8082",
      "CONSOLE_HOST=127.0.0.1",
      "CONSOLE_ADMIN_HOST=127.0.0.1",
      "CONSOLE_CLIENT_PORT=8092",
      "CONSOLE_ADMIN_PORT=8093",
      "CLIENT_ORIGIN=http://127.0.0.1:8092,http://127.0.0.1:5174,http://localhost:5174",
      "ADMIN_ORIGIN=http://127.0.0.1:8093,http://127.0.0.1:5173,http://localhost:5173",
      "GATEWAY_BASE_URL=http://127.0.0.1:8080",
      "MOCK_PORT=9088",
      "",
    ].join("\n"),
  );
} else {
  const content = await Bun.file(file).text();
  const required = [
    "DATABASE_URL",
    "REDIS_URL",
    "KEY_PEPPER",
    "ENCRYPTION_KEYS",
    "MOCK_CONTROL_TOKEN",
    "PG_TOOLS_DIRECTORY",
    "DURABILITY_REDIS_SERVER",
  ];
  const missing = required.filter((key) => !new RegExp(`^${key}=`, "m").test(content));
  if (missing.length) {
    throw new Error(
      `Current local configuration is incomplete: ${missing.join(", ")}. Configure the dedicated services before continuing.`,
    );
  }
}

await chmod(file, 0o600);
console.log("Private local configuration is ready; existing credentials were preserved");
