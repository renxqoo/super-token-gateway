import { z } from "zod";

const HTTP_PROTOCOLS = new Set(["http:", "https:"]);
const CHECKOUT_PROTOCOLS = new Set(["http:", "https:", "weixin:"]);

export function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function hasAllowedProtocol(raw: string, allowed: ReadonlySet<string>): boolean {
  if (hasControlChar(raw)) return false;
  try {
    return allowed.has(new URL(raw).protocol.toLowerCase());
  } catch {
    return false;
  }
}

export function boundedHttpUrlSchema(maxLength = 2048) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine(
      (value) => hasAllowedProtocol(value, HTTP_PROTOCOLS),
      "URL must use http or https protocol",
    );
}

export function boundedCheckoutUrlSchema(maxLength = 2048) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine(
      (value) => hasAllowedProtocol(value, CHECKOUT_PROTOCOLS),
      "Checkout URL must use http, https, or weixin protocol",
    );
}

export const httpUrlSchema = boundedHttpUrlSchema(2048);
export const checkoutUrlSchema = boundedCheckoutUrlSchema(2048);
export const headerNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const headerValueSchema = z
  .string()
  .max(2048)
  .regex(/^[\t\x20-\x7e]*$/, "Header value must contain only printable ASCII characters");
export const providerNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/);
