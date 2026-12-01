import { expect, test } from "bun:test";
import { h, registerAuthFixture } from "./console-auth-fixture.ts";

registerAuthFixture();

test.each([2, 3])(
  "%i overlapping changes of an owner's current password commit one usable replacement",
  async (count) => {
    const current = "CurrentPassword123!";
    const user = await h.registerUser(`password-change-${count}@example.com`, current);
    const change = (password: string) =>
      h.clientApi("POST", "/api/v1/auth/change-password", user.accessToken, {
        current_password: current,
        new_password: password,
      });
    const passwords = Array.from({ length: count }, (_, i) => `DifferentPassword${i}123!`);
    const changes: ReturnType<typeof change>[] = [];
    try {
      await h.conDb.begin(async (tx) => {
        const [gate] =
          await tx`SELECT pg_backend_pid() AS pid FROM public.users WHERE id = ${user.user.id} FOR UPDATE`;
        for (const password of passwords) {
          changes.push(change(password));
          const deadline = performance.now() + 3000;
          let waiting = 0;
          while (waiting < changes.length && performance.now() < deadline) {
            const [row] = await h.conDb`WITH RECURSIVE blocked(pid) AS (
              SELECT ${gate!.pid}::int UNION
              SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
              WHERE a.datname = current_database()
            ) SELECT (count(*) - 1)::int AS waiting FROM blocked`;
            waiting = row!.waiting;
            if (waiting < changes.length) await Bun.sleep(5);
          }
          expect(waiting).toBe(changes.length);
        }
      });
      const results = await Promise.all(changes);
      const successful = results.flatMap((result, i) =>
        result.status === 200 ? [passwords[i]!] : [],
      );
      expect(successful).toHaveLength(1);
      for (const result of results.filter((item) => item.status !== 200))
        expect(result).toMatchObject({
          status: 400,
          data: { error: { code: "invalid_password" } },
        });
      expect(
        await h.clientApi("POST", "/api/v1/auth/login", undefined, {
          email: user.user.email,
          password: successful[0],
        }),
      ).toMatchObject({ status: 200, data: { user: { id: user.user.id } } });
      expect((await h.clientApi("GET", "/api/v1/auth/me", user.accessToken)).status).toBe(200);
    } finally {
      await Promise.allSettled(changes);
    }
  },
);
