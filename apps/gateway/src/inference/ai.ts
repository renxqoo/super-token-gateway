import type { HeaderAuthScheme, RequestSigner, StaticAuthHeader } from "@gateway/ai";
import { applyAuthToRequest, isValidHttpHeaderValue, type VertexTokens } from "@gateway/runtime";
import type { CatalogChannelKey } from "../snapshot.ts";

const cachedKeySigners = new WeakMap<
  CatalogChannelKey,
  { readonly vertexTokens: VertexTokens; readonly signer: RequestSigner }
>();

export function createKeySigner(secret: string, vertexTokens: VertexTokens): RequestSigner {
  let cachedAuth: HeaderAuthScheme | undefined;
  let cachedHeader: StaticAuthHeader | null = null;
  return {
    staticHeader(auth) {
      if (auth === cachedAuth) return cachedHeader;
      cachedAuth = auth;
      cachedHeader = secret
        ? {
            name: auth.scheme === "bearer" ? "authorization" : auth.header_name.toLowerCase(),
            value: auth.scheme === "bearer" ? `Bearer ${secret}` : `${auth.prefix ?? ""}${secret}`,
            valid: isValidHttpHeaderValue(secret),
          }
        : null;
      return cachedHeader;
    },
    sign(auth, request, signal) {
      return applyAuthToRequest({
        auth,
        secret,
        ...(request.method ? { method: request.method } : {}),
        url: request.url,
        headers: request.headers,
        body: request.body,
        vertexTokens,
        signal,
      });
    },
  };
}

export function getCachedKeySigner(
  channelKey: CatalogChannelKey,
  vertexTokens: VertexTokens,
): RequestSigner {
  const cached = cachedKeySigners.get(channelKey);
  if (cached && cached.vertexTokens === vertexTokens) {
    return cached.signer;
  }
  const signer = createKeySigner(channelKey.secret, vertexTokens);
  cachedKeySigners.set(channelKey, { vertexTokens, signer });
  return signer;
}
