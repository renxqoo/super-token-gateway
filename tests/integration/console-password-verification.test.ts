import { expect, test } from "bun:test";
import { h, registerAuthFixture } from "./console-auth-fixture.ts";

registerAuthFixture();

test("unsupported stored password hashes cause 500s instead of counted login failures", async () => {
  const credentials = { email: "invalid-hash@example.com", password: "CurrentPassword123!" };
  const user = await h.registerUser(credentials.email, credentials.password);
  const login = () => h.clientApi("POST", "/api/v1/auth/login", undefined, credentials);
  expect((await login()).status).toBe(200);
  await h.conDb`UPDATE public.users SET password_hash = '!locked' WHERE id = ${user.user.id}::uuid`;
  for (let i = 0; i < 10; i++) {
    expect(await login()).toMatchObject({
      status: 401,
      data: { error: { code: "invalid_credentials" } },
    });
  }
  expect(await login()).toMatchObject({
    status: 429,
    data: { error: { code: "too_many_attempts" } },
  });
});
