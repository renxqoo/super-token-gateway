import { expect, test } from "bun:test";
import { GatewayError } from "@gateway/contracts";
import {
  assertPublicWebhookDns,
  constantTimeEquals,
  fetchPublicWebhook,
  hashPassword,
  isSafePublicWebhookUrl,
  LoginRateLimiter,
  maskSecret,
  normalizeAndValidateCidr,
  resolveClientIp,
  verifyPassword,
} from "../auth.ts";

test("maskSecret handles empty, whitespace, short boundary, and standard keys", () => {
  expect(maskSecret("")).toBe("");
  expect(maskSecret("   ")).toBe("");
  expect(maskSecret("short")).toBe("sh***");
  expect(maskSecret("12345678")).toBe("12***");
  expect(maskSecret("a")).toBe("***");
  expect(maskSecret("123456789")).toBe("12***");
  expect(maskSecret("  sk-proj-1234567890abcdef  ")).toBe("sk-pro***cdef");
});

test("normalizeAndValidateCidr enforces IPv4/IPv6 prefix boundaries and trim input", () => {
  expect(normalizeAndValidateCidr(" 203.0.113.10 ")).toBe("203.0.113.10/32");
  expect(normalizeAndValidateCidr("203.0.113.0/0")).toBe("203.0.113.0/0");
  expect(normalizeAndValidateCidr("203.0.113.10/32")).toBe("203.0.113.10/32");
  expect(normalizeAndValidateCidr("2001:db8::/32")).toBe("2001:db8::/32");
  expect(normalizeAndValidateCidr("2001:db8::1")).toBe("2001:db8::1/128");
  expect(normalizeAndValidateCidr("2001:db8::/0")).toBe("2001:db8::/0");
  expect(normalizeAndValidateCidr("::ffff:203.0.113.5")).toBe("203.0.113.5/32");

  expect(normalizeAndValidateCidr("203.0.113.0/24")).toBe("203.0.113.0/24");
  expect(normalizeAndValidateCidr("203.0.113.0/33")).toBeNull();
  expect(normalizeAndValidateCidr("2001:db8::/129")).toBeNull();
  expect(normalizeAndValidateCidr("203.0.113.0/-1")).toBeNull();
  expect(normalizeAndValidateCidr("203.0.113.0/24/8")).toBeNull();
  expect(normalizeAndValidateCidr("not-a-cidr")).toBeNull();
});

test("isSafePublicWebhookUrl blocks SSRF private ranges, IPv6 encodings, trailing dots, and credentials", () => {
  expect(isSafePublicWebhookUrl("https://hooks.example.com/alerts")).toBe(true);
  expect(isSafePublicWebhookUrl("https://1.1.1.1/hook")).toBe(true);
  expect(isSafePublicWebhookUrl("https://[2606:4700:4700::1111]/hook")).toBe(true);

  const blockedUrls = [
    "http://hooks.example.com/alerts",
    "https://user:pass@hooks.example.com/alerts",
    "https://127.0.0.1/hook",
    "https://0.0.0.0/hook",
    "https://10.0.0.1/hook",
    "https://100.64.0.1/hook",
    "https://169.254.169.254/latest",
    "https://172.16.0.1/hook",
    "https://192.168.1.1/hook",
    "https://[::1]/hook",
    "https://[fc00::1]/hook",
    "https://[fd12:3456::1]/hook",
    "https://[fe80::1]/hook",
    "https://[::ffff:127.0.0.1]/hook",
    "https://[::ffff:7f00:1]/hook",
    "https://[::ffff:169.254.169.254]/hook",
    "https://localhost/hook",
    "https://localhost./hook",
    "https://sub.localhost./hook",
    "https://service.local/hook",
    "https://gateway.internal./hook",
    "https://2130706433/hook",
    "https://0x7f000001/hook",
    "not-a-url",
  ];
  for (const url of blockedUrls) {
    expect(isSafePublicWebhookUrl(url)).toBe(false);
  }
});

test("assertPublicWebhookDns validates resolved addresses and rejects private DNS rebinding targets", async () => {
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  expect(await assertPublicWebhookDns("https://hooks.example.com/a", publicLookup)).toEqual([
    "93.184.216.34",
  ]);

  const privateLookup = async () => [
    { address: "93.184.216.34", family: 4 },
    { address: "::ffff:10.0.0.8", family: 6 },
  ];
  await expect(
    assertPublicWebhookDns("https://rebind.example.com/a", privateLookup),
  ).rejects.toThrow(GatewayError);

  const emptyLookup = async () => [];
  await expect(assertPublicWebhookDns("https://empty.example.com/a", emptyLookup)).rejects.toThrow(
    /did not resolve/,
  );
});

test("public webhook sends to the validated address while preserving HTTPS identity and refusing redirects", async () => {
  const rawUrl = "https://hooks.example.com:8443/alerts";
  const response = await fetchPublicWebhook(
    rawUrl,
    { method: "POST" },
    async (url, init) => {
      expect(String(url)).toBe("https://93.184.216.34:8443/alerts");
      expect(new Headers(init?.headers).get("host")).toBe("hooks.example.com:8443");
      expect(init).toMatchObject({
        redirect: "manual",
        proxy: false,
        tls: { serverName: "hooks.example.com", rejectUnauthorized: true },
      });
      return new Response(null, { status: 204 });
    },
    (url) => assertPublicWebhookDns(url, async () => [{ address: "93.184.216.34" }]),
  );
  expect(response.status).toBe(204);
});

test("resolveClientIp strips only trusted right-to-left proxy hops and ignores untrusted X-Forwarded-For", () => {
  expect(resolveClientIp("198.51.100.4", "1.2.3.4", [])).toBe("198.51.100.4");
  expect(resolveClientIp("198.51.100.4", "1.2.3.4", ["10.0.0.0/8"])).toBe("198.51.100.4");
  expect(resolveClientIp("10.0.0.5", "203.0.113.7, 198.51.100.9, 10.0.0.2", ["10.0.0.0/8"])).toBe(
    "198.51.100.9",
  );
  expect(resolveClientIp("::ffff:10.0.0.5", "198.51.100.9", ["10.0.0.0/8"])).toBe("198.51.100.9");
  expect(resolveClientIp("10.0.0.5", "not-an-ip, 198.51.100.9", ["10.0.0.0/8"])).toBe("10.0.0.5");
  expect(resolveClientIp(undefined, "198.51.100.9", ["10.0.0.0/8"])).toBeNull();
});

test("constantTimeEquals checks exact UTF-8 equality across equal and differing lengths", () => {
  expect(constantTimeEquals("secret-token", "secret-token")).toBe(true);
  expect(constantTimeEquals("secret-token", "secret-tokeN")).toBe(false);
  expect(constantTimeEquals("secret-token", "short")).toBe(false);
  expect(constantTimeEquals("密码-1", "密码-1")).toBe(true);
  expect(constantTimeEquals("密码-1", "密码-2")).toBe(false);
});

test("LoginRateLimiter enforces thresholds, fails closed under flood capacity, resets blocked keys, and expires windows", () => {
  const limiter = new LoginRateLimiter({ maxAttempts: 3, windowMs: 60_000, maxKeys: 3 });
  const t0 = 1_000_000;

  limiter.recordFailure("email:a@test.com", t0);
  limiter.recordFailure("email:a@test.com", t0 + 10);
  expect(() => limiter.check("email:a@test.com", t0 + 20)).not.toThrow();

  limiter.recordFailure("email:a@test.com", t0 + 30);
  expect(() => limiter.check("email:a@test.com", t0 + 40)).toThrow(/Too many/);

  for (const key of ["email:b@test.com", "email:c@test.com"]) {
    limiter.recordFailure(key, t0 + 50);
    limiter.recordFailure(key, t0 + 60);
    limiter.recordFailure(key, t0 + 70);
  }
  expect(() => limiter.check("email:new@test.com", t0 + 80)).toThrow(/capacity full/);
  expect(() => limiter.recordFailure("email:new@test.com", t0 + 80)).toThrow(/capacity full/);
  expect(() => limiter.check("email:a@test.com", t0 + 90)).toThrow(/Too many/);

  limiter.reset("email:a@test.com");
  expect(() => limiter.check("email:a@test.com", t0 + 100)).not.toThrow();

  expect(() => limiter.check("email:b@test.com", t0 + 61_000)).not.toThrow();
});

test("password work honors its caller's capacity and frees it after completion", async () => {
  const limiter = new LoginRateLimiter({ maxPasswordWork: 1 });
  const pending = Promise.withResolvers<string>();
  const active = limiter.runPasswordWork(() => pending.promise);
  try {
    await expect(limiter.runPasswordWork(async () => "second")).rejects.toMatchObject({
      status: 429,
    });
  } finally {
    pending.resolve("first");
    await active;
  }
  expect(await limiter.runPasswordWork(async () => "available")).toBe("available");
});

test("symptom: concurrent password operations over maxPasswordWork failed immediately with 429 instead of queuing in FIFO order", async () => {
  const limiter = new LoginRateLimiter({
    maxPasswordWork: 1,
    maxQueuedPasswordWork: 2,
    passwordQueueTimeoutMs: 2_000,
  });
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const order: string[] = [];

  const p1 = limiter.runPasswordWork(async () => {
    order.push("start-1");
    return await first.promise;
  });
  const p2 = limiter.runPasswordWork(async () => {
    order.push("start-2");
    return await second.promise;
  });
  const p3 = limiter.runPasswordWork(async () => {
    order.push("start-3");
    return "third";
  });

  await expect(limiter.runPasswordWork(async () => "overflow")).rejects.toMatchObject({
    status: 429,
    code: "too_many_attempts",
  });

  first.resolve("first");
  expect(await p1).toBe("first");
  second.resolve("second");
  expect(await p2).toBe("second");
  expect(await p3).toBe("third");
  expect(order).toEqual(["start-1", "start-2", "start-3"]);
});

test("symptom: timed-out queued password work must reject cleanly with 429 without leaking worker slots", async () => {
  const limiter = new LoginRateLimiter({
    maxPasswordWork: 1,
    maxQueuedPasswordWork: 1,
    passwordQueueTimeoutMs: 25,
  });
  const blocker = Promise.withResolvers<string>();
  const running = limiter.runPasswordWork(() => blocker.promise);
  try {
    await expect(limiter.runPasswordWork(async () => "late")).rejects.toMatchObject({
      status: 429,
      code: "too_many_attempts",
    });
  } finally {
    blocker.resolve("done");
    await running;
  }
  expect(await limiter.runPasswordWork(async () => "recovered")).toBe("recovered");
});

test.each([
  [1, 0],
  [1, 3],
  [2, 2],
  [3, 4],
])(
  "property: password work limiter (%i workers, %i queue) preserves bounded concurrency, FIFO start order, and zero slot leak",
  async (maxPasswordWork, maxQueuedPasswordWork) => {
    const limiter = new LoginRateLimiter({
      maxPasswordWork,
      maxQueuedPasswordWork,
      passwordQueueTimeoutMs: 2_000,
    });
    let active = 0;
    let peakActive = 0;
    const started: number[] = [];
    const gates = Array.from({ length: maxPasswordWork + maxQueuedPasswordWork }, () =>
      Promise.withResolvers<void>(),
    );
    const total = maxPasswordWork + maxQueuedPasswordWork + 2;
    const tasks = Array.from({ length: total }, (_, index) =>
      limiter
        .runPasswordWork(async () => {
          active++;
          peakActive = Math.max(peakActive, active);
          started.push(index);
          try {
            await gates[index]!.promise;
            if (index % 3 === 1) throw new Error(`boom-${index}`);
            return index;
          } finally {
            active--;
          }
        })
        .then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        ),
    );
    for (let i = 0; i < gates.length; i++) {
      gates[i]!.resolve();
      await Bun.sleep(1);
    }
    const outcomes = await Promise.all(tasks);
    expect(peakActive).toBeLessThanOrEqual(maxPasswordWork);
    expect(active).toBe(0);
    expect(started).toEqual(Array.from({ length: gates.length }, (_, i) => i));
    for (let i = gates.length; i < total; i++) {
      expect(outcomes[i]).toMatchObject({
        ok: false,
        error: { status: 429, code: "too_many_attempts" },
      });
    }
    expect(await limiter.runPasswordWork(async () => "drained")).toBe("drained");
  },
);

test("symptom: verifyPassword against unsupported !locked hash returns false without throwing HTTP 500 and still verifies argon2id and bcrypt", async () => {
  expect(await verifyPassword("any-password", "!locked")).toBe(false);
  expect(await verifyPassword("any-password", "")).toBe(false);
  expect(await verifyPassword("any-password", "plain-text-not-a-hash")).toBe(false);

  const argonHash = await hashPassword("SecretPass123!");
  expect(await verifyPassword("SecretPass123!", argonHash)).toBe(true);
  expect(await verifyPassword("WrongPass123!", argonHash)).toBe(false);

  const bcryptHash = await Bun.password.hash("LegacyPass123!", { algorithm: "bcrypt", cost: 4 });
  expect(await verifyPassword("LegacyPass123!", bcryptHash)).toBe(true);
  expect(await verifyPassword("WrongPass123!", bcryptHash)).toBe(false);
});
