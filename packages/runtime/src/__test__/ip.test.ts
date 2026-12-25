import { describe, expect, test } from "bun:test";
import {
  clientAddress,
  inCidrs,
  isCidrListSubset,
  isCidrSubset,
  isForbiddenPrivateHostname,
  normalizeAddress,
  normalizeCidrList,
  validateBaseUrl,
  validateCidr,
} from "../ip.ts";

describe("V13-1 real client IP extraction and CIDR validation", () => {
  test("V13-1a & V13-1b: ignores spoofed X-Forwarded-For when peer is direct or untrusted", () => {
    expect(clientAddress("198.51.100.77", "203.0.113.10", [])).toBe("198.51.100.77");
    expect(clientAddress("198.51.100.77", "203.0.113.10", ["10.0.0.0/8"])).toBe("198.51.100.77");
    expect(clientAddress("198.51.100.77", null, ["10.0.0.0/8"], "203.0.113.10")).toBe(
      "198.51.100.77",
    );
  });

  test("V13-1c & V13-1d: walks trusted proxies right-to-left and stops at first untrusted hop", () => {
    expect(clientAddress("10.1.2.3", "203.0.113.10, 198.51.100.77", ["10.0.0.0/8"])).toBe(
      "198.51.100.77",
    );
    expect(
      clientAddress("10.1.2.3", "198.51.100.99, 203.0.113.10, 172.16.5.4", [
        "10.0.0.0/8",
        "172.16.0.0/12",
      ]),
    ).toBe("203.0.113.10");
  });

  test("V13-1e & V13-1f: normalizes IPv4-mapped IPv6, ignores leftmost garbage, and rejects malformed rightmost hop", () => {
    expect(clientAddress("::ffff:10.1.2.3", "::ffff:203.0.113.10", ["10.0.0.0/8"])).toBe(
      "203.0.113.10",
    );
    expect(inCidrs("203.0.113.10", ["203.0.113.0/24"])).toBe(true);
    expect(clientAddress("10.1.2.3", "garbage-header, 203.0.113.10", ["10.0.0.0/8"])).toBe(
      "203.0.113.10",
    );
    expect(() => clientAddress("10.1.2.3", "not-an-ip", ["10.0.0.0/8"])).toThrow(
      "Invalid trusted proxy address chain",
    );
    expect(clientAddress("10.1.2.3", null, ["10.0.0.0/8"], "203.0.113.10")).toBe("203.0.113.10");
    expect(() => clientAddress("10.1.2.3", null, ["10.0.0.0/8"], "not-an-ip")).toThrow(
      "Invalid trusted proxy address chain",
    );
  });

  test("normalizeCidrList normalizes IPv4/IPv6, deduplicates, and enforces max entry cap", () => {
    expect(
      normalizeCidrList([
        " 203.0.113.10 ",
        "203.0.113.10/32",
        "::ffff:198.51.100.7",
        "2001:db8::/32",
      ]),
    ).toEqual(["203.0.113.10/32", "198.51.100.7/32", "2001:db8::/32"]);
    expect(validateCidr("2001:db8::1")).toBe("2001:db8::1/128");
    expect(() => validateCidr("999.0.0.1/24")).toThrow();
    const tooMany = Array.from({ length: 129 }, (_, i) => `10.0.0.${i}/32`);
    expect(() => normalizeCidrList(tooMany, 128)).toThrow();
  });

  test("regression: CIDR subset check blocks clearing or widening and allows equal or narrower ranges", () => {
    expect(isCidrSubset("203.0.113.1/32", "203.0.113.1/32")).toBe(true);
    expect(isCidrSubset("203.0.113.1/32", "203.0.113.0/24")).toBe(true);
    expect(isCidrSubset("203.0.113.0/24", "203.0.113.1/32")).toBe(false);
    expect(isCidrSubset("0.0.0.0/0", "203.0.113.1/32")).toBe(false);
    expect(isCidrSubset("2001:db8:1::1/128", "2001:db8::/32")).toBe(true);
    expect(isCidrSubset("2001:db8::/32", "2001:db8:1::1/128")).toBe(false);
    expect(isCidrSubset("203.0.113.1/32", "2001:db8::/32")).toBe(false);
    expect(isCidrListSubset([], ["203.0.113.1/32"])).toBe(false);
    expect(isCidrListSubset(["0.0.0.0/0"], ["203.0.113.1/32"])).toBe(false);
    expect(isCidrListSubset(["203.0.113.5/32"], ["203.0.113.0/24"])).toBe(true);
    expect(isCidrListSubset(["203.0.113.5/32", "198.51.100.1/32"], ["203.0.113.0/24"])).toBe(false);
  });

  test("regression: SSRF hostname guard rejects FQDN trailing dots and internal/local domains", () => {
    for (const blocked of [
      "localhost",
      "localhost.",
      "foo.localhost",
      "foo.localhost.",
      "metadata.google.internal",
      "metadata.google.internal.",
      "service.internal",
      "service.local",
      "router.home.arpa",
    ]) {
      expect(isForbiddenPrivateHostname(blocked)).toBe(true);
      expect(() => validateBaseUrl(`https://${blocked}/v1`, false)).toThrow();
    }
    expect(isForbiddenPrivateHostname("api.example.com")).toBe(false);
    expect(validateBaseUrl("https://api.example.com/v1", false).hostname).toBe("api.example.com");
  });

  test("symptom: uppercase, expanded, and hex IPv4-mapped IPv6 addresses bypass IPv4 normalization and CIDR checks", () => {
    const loopbackForms = [
      "::ffff:127.0.0.1",
      "::FFFF:127.0.0.1",
      "0:0:0:0:0:ffff:127.0.0.1",
      "0000:0000:0000:0000:0000:FFFF:127.0.0.1",
      "::ffff:7f00:0001",
      "::FFFF:7F00:1",
      "0:0:0:0:0:ffff:7f00:1",
      "0000:0000:0000:0000:0000:ffff:7f00:0001",
    ];
    for (const form of loopbackForms) {
      expect(normalizeAddress(form), form).toBe("127.0.0.1");
      expect(validateCidr(form), form).toBe("127.0.0.1/32");
      expect(inCidrs(form, ["127.0.0.0/8"]), form).toBe(true);
      expect(inCidrs(form, ["10.0.0.0/8"]), form).toBe(false);
    }

    const clientForms = [
      "::FFFF:203.0.113.10",
      "0:0:0:0:0:ffff:203.0.113.10",
      "::ffff:cb00:710a",
      "0:0:0:0:0:FFFF:CB00:710A",
    ];
    for (const proxyForm of ["::FFFF:10.1.2.3", "0:0:0:0:0:ffff:0a01:0203"]) {
      for (const clientForm of clientForms) {
        expect(
          clientAddress(proxyForm, clientForm, ["10.0.0.0/8"]),
          `${proxyForm} -> ${clientForm}`,
        ).toBe("203.0.113.10");
        expect(inCidrs(clientForm, ["203.0.113.0/24"]), clientForm).toBe(true);
      }
    }

    expect(normalizeAddress("::ffff:0:0")).toBe("0.0.0.0");
    expect(normalizeAddress("0:0:0:0:0:ffff::")).toBe("0.0.0.0");
    expect(normalizeAddress("::ffff:ffff:ffff")).toBe("255.255.255.255");
    expect(normalizeAddress("::1")).toBe("::1");
    expect(normalizeAddress("::127.0.0.1")).toBe("::127.0.0.1");
    expect(normalizeAddress("1::ffff:127.0.0.1")).toBe("1::ffff:127.0.0.1");
    expect(normalizeAddress("2001:db8::1")).toBe("2001:db8::1");
  });
});
