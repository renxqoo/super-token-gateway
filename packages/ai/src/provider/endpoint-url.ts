import { ModelError } from "../values/errors.ts";
import { hasAsciiControlChar } from "./guards.ts";

export type JoinBaseOptions = {
  readonly originRelative?: boolean | undefined;
};

const SCHEME_PREFIX_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function assertSafeJoinPath(path: string): void {
  const trimmedStart = path.trimStart();
  if (
    trimmedStart.startsWith("//") ||
    path.includes("\\") ||
    hasAsciiControlChar(path) ||
    path.includes("://") ||
    SCHEME_PREFIX_RE.test(trimmedStart)
  ) {
    throw new ModelError(502, "invalid_provider_config", "Unsafe provider endpoint path");
  }
}

function longestSegmentOverlap(
  baseSegments: readonly string[],
  pathSegments: readonly string[],
): number {
  const maxOverlap = Math.min(baseSegments.length, pathSegments.length);
  for (let overlap = maxOverlap; overlap > 0; overlap--) {
    let matched = true;
    const baseOffset = baseSegments.length - overlap;
    for (let i = 0; i < overlap; i++) {
      if (baseSegments[baseOffset + i] !== pathSegments[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return overlap;
  }
  return 0;
}

function assertSameOrigin(base: URL, resolved: URL): URL {
  if (resolved.origin !== base.origin) {
    throw new ModelError(
      502,
      "invalid_provider_config",
      "Upstream request escaped its configured origin",
    );
  }
  return resolved;
}

export function joinBase(baseUrl: string, path: string, options?: JoinBaseOptions): URL {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new ModelError(502, "invalid_provider_config", "Invalid provider base URL");
  }
  assertSafeJoinPath(path);
  if (options?.originRelative === true) {
    const normalized = path.startsWith("/") ? path : `/${path}`;
    return assertSameOrigin(base, new URL(normalized, base.origin));
  }

  const hashIndex = path.indexOf("#");
  const beforeHash = hashIndex >= 0 ? path.slice(0, hashIndex) : path;
  const hashPart = hashIndex >= 0 ? path.slice(hashIndex) : "";
  const queryIndex = beforeHash.indexOf("?");
  const rawPath = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const rawQuery = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : "";

  const baseSegments = base.pathname.split("/").filter((segment) => segment.length > 0);
  const pathSegments = rawPath.split("/").filter((segment) => segment.length > 0);
  const overlap = longestSegmentOverlap(baseSegments, pathSegments);
  const joinedSegments = [...baseSegments, ...pathSegments.slice(overlap)];
  const trailingSlash = rawPath.endsWith("/") && joinedSegments.length > 0 ? "/" : "";
  const joinedPath = `/${joinedSegments.join("/")}${trailingSlash}`;

  const resolved = assertSameOrigin(base, new URL(`${joinedPath}${hashPart}`, base.origin));
  for (const [key, value] of base.searchParams) {
    resolved.searchParams.append(key, value);
  }
  if (rawQuery) {
    const pathParams = new URLSearchParams(rawQuery);
    const overriddenKeys = new Set<string>();
    for (const [key] of pathParams) {
      overriddenKeys.add(key);
    }
    for (const key of overriddenKeys) {
      resolved.searchParams.delete(key);
    }
    for (const [key, value] of pathParams) {
      resolved.searchParams.append(key, value);
    }
  }
  return resolved;
}
