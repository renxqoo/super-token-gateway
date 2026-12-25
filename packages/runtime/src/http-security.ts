export type ApiSecurityHeadersOptions = {
  readonly referrerPolicy?: string | undefined;
  readonly frameDeny?: boolean | undefined;
  readonly strictCsp?: boolean | undefined;
  readonly permissionsPolicy?: boolean | undefined;
  readonly defaultNoStore?: boolean | undefined;
};

export function applyApiSecurityHeaders(
  headers: Headers,
  options: ApiSecurityHeadersOptions = {},
): void {
  if (!headers.has("x-content-type-options")) {
    headers.set("x-content-type-options", "nosniff");
  }
  if (options.frameDeny && !headers.has("x-frame-options")) {
    headers.set("x-frame-options", "DENY");
  }
  if (options.referrerPolicy && !headers.has("referrer-policy")) {
    headers.set("referrer-policy", options.referrerPolicy);
  }
  if (options.permissionsPolicy && !headers.has("permissions-policy")) {
    headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  }
  if (options.strictCsp && !headers.has("content-security-policy")) {
    headers.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
  }
  if (options.defaultNoStore !== false && !headers.has("cache-control")) {
    headers.set("cache-control", "no-store");
  }
}
