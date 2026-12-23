import { describe, expect, test } from "bun:test";
import { clientAddress, inCidrs, normalizeCidrList, validateCidr } from "../ip.ts";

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
});
