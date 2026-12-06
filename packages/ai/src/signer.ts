import type { AuthSchemeConfig } from "./provider/config.ts";

export type StaticAuthHeader = {
  readonly name: string;
  readonly value: string;
  readonly valid: boolean;
};

export type SignableRequest = {
  method?: "GET" | "POST";
  url: URL;
  headers: Headers;
  body: Uint8Array;
};

export type HeaderAuthScheme = Extract<AuthSchemeConfig, { scheme: "bearer" | "header" }>;

export type RequestSigner = {
  staticHeader(auth: HeaderAuthScheme): StaticAuthHeader | null;
  sign(auth: AuthSchemeConfig, request: SignableRequest, signal: AbortSignal): Promise<void>;
};
