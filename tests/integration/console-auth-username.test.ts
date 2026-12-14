import { expect, test } from "bun:test";
import { createConsoleTestHarness } from "./helpers/console-harness.ts";

const ADMIN_PASSWORD = "AdminPassword123!";
const USER_PASSWORD = "UserPassword123!";

test("symptom: username login works case-insensitively on client and admin listeners, enforces email precedence, guards !locked hashes without 500, and shares per-account rate limit", async () => {
  const h = await createConsoleTestHarness({
    enableWorker: false,
    consoleConfigOverrides: { trustedProxyCidrs: ["127.0.0.1/32", "::1/128"] },
  });
  try {
    const admin = await h.bootstrapAdmin();
    await h.conDb`
      UPDATE public.users SET username = 'Root_Operator' WHERE id = ${admin.user.id}::uuid
    `;

    const adminByUsername = await h.adminApi<{ access_token: string; user: { id: string } }>(
      "POST",
      "/admin/v1/auth/login",
      undefined,
      { email: "root_operator", password: ADMIN_PASSWORD },
    );
    expect(adminByUsername.status).toBe(200);
    expect(adminByUsername.data.user.id).toBe(admin.user.id);

    const customer = await h.registerUser("jyzs-team@example.com", USER_PASSWORD);
    await h.conDb`
      UPDATE public.users SET username = 'Jyzs_Team' WHERE id = ${customer.user.id}::uuid
    `;

    const clientByUsername = await h.clientApi<{ access_token: string; user: { id: string } }>(
      "POST",
      "/api/v1/auth/login",
      undefined,
      { email: "jyzs_team", password: USER_PASSWORD },
    );
    expect(clientByUsername.status).toBe(200);
    expect(clientByUsername.data.user.id).toBe(customer.user.id);

    const whitespaceLogin = await h.clientApi("POST", "/api/v1/auth/login", undefined, {
      email: "   ",
      password: USER_PASSWORD,
    });
    expect(whitespaceLogin.status).toBe(400);

    const searchRes = await h.adminApi<{ items: Array<{ id: string }> }>(
      "GET",
      "/admin/v1/users?search=jyzs_team",
      admin.accessToken,
    );
    expect(searchRes.status).toBe(200);
    expect(searchRes.data.items.some((u) => u.id === customer.user.id)).toBe(true);

    const collider = await h.registerUser("collider@example.com", USER_PASSWORD);
    await h.conDb`
      UPDATE public.users SET username = ${customer.user.email} WHERE id = ${collider.user.id}::uuid
    `;
    const emailWins = await h.clientApi<{ user: { id: string } }>(
      "POST",
      "/api/v1/auth/login",
      undefined,
      { email: customer.user.email, password: USER_PASSWORD },
    );
    expect(emailWins.status).toBe(200);
    expect(emailWins.data.user.id).toBe(customer.user.id);

    const lockedUser = await h.registerUser("locked-legacy@example.com", USER_PASSWORD);
    await h.conDb`
      UPDATE public.users
      SET username = 'locked_legacy', password_hash = '!locked'
      WHERE id = ${lockedUser.user.id}::uuid
    `;
    const lockedAttempt = await h.clientApi("POST", "/api/v1/auth/login", undefined, {
      email: "locked_legacy",
      password: "AnyPassword123!",
    });
    expect(lockedAttempt.status).toBe(401);

    const rateUser = await h.registerUser("rate-alias@example.com", USER_PASSWORD);
    await h.conDb`
      UPDATE public.users SET username = 'rate_alias' WHERE id = ${rateUser.user.id}::uuid
    `;
    for (let i = 0; i < 5; i++) {
      const res = await h.clientApi(
        "POST",
        "/api/v1/auth/login",
        undefined,
        { email: "rate-alias@example.com", password: "WrongPassword123!" },
        { "x-forwarded-for": `198.51.100.${i + 1}` },
      );
      expect(res.status).toBe(401);
    }
    for (let i = 0; i < 5; i++) {
      const res = await h.clientApi(
        "POST",
        "/api/v1/auth/login",
        undefined,
        { email: "rate_alias", password: "WrongPassword123!" },
        { "x-forwarded-for": `198.51.100.${i + 20}` },
      );
      expect(res.status).toBe(401);
    }
    const eleventh = await h.clientApi(
      "POST",
      "/api/v1/auth/login",
      undefined,
      { email: "rate_alias", password: USER_PASSWORD },
      { "x-forwarded-for": "198.51.100.99" },
    );
    expect(eleventh.status).toBe(429);

    const unaffectedUser = await h.clientApi(
      "POST",
      "/api/v1/auth/login",
      undefined,
      { email: "jyzs_team", password: USER_PASSWORD },
      { "x-forwarded-for": "198.51.100.99" },
    );
    expect(unaffectedUser.status).toBe(200);

    await expect(
      h.conDb`
        UPDATE public.users SET username = '   ' WHERE id = ${rateUser.user.id}::uuid
      `,
    ).rejects.toThrow();

    await expect(
      h.conDb`
        UPDATE public.users SET username = 'jyzs_team' WHERE id = ${rateUser.user.id}::uuid
      `,
    ).rejects.toThrow();
  } finally {
    await h.close();
  }
});
