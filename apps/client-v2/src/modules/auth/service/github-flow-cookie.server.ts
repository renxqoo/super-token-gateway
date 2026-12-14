import 'server-only';
import { isRouteLanguageTag } from '../../../lib/language-tag';
import { isRecord, isControlFreeString } from '../../../lib/validation';
import type { OAuthProviderId } from '../auth-contract';
import type { GitHubVerificationMethod } from '../github-login-contract';
import { getAuthReturnTo } from '../get-auth-return-to';
import type { AuthConfig } from './auth-server-types';
import { createSealedAuthCookie } from './create-session-cookie.server';

const flowTokenPattern = /^[A-Za-z0-9_-]{16,128}$/;

export interface GitHubDestination {
  next: string;
  locale: string;
}

type GitHubFlow = GitHubDestination &
  (
    | {
        stage: 'authorization';
        provider: OAuthProviderId;
        token: string;
        expiresAt: number;
        browserBinding: string;
        account?: GitHubAccountIdentity;
      }
    | {
        stage: 'verification';
        token: string;
        expiresAt: number;
        methods: GitHubVerificationMethod[];
        passkeyToken?: string;
      }
  );

export interface GitHubAccountIdentity {
  intent: 'bind' | 'verify';
  sid: string;
}

export interface PasswordProof {
  token: string;
  sid: string;
  expiresAt: number;
}

export type Authorization = Extract<GitHubFlow, { stage: 'authorization' }>;
export type Verification = Extract<GitHubFlow, { stage: 'verification' }>;
export type Grant = { code: string } | { error: string };
export interface GitHubReturn {
  provider: OAuthProviderId;
  token: string;
  expiresAt: number;
  grant: Grant;
}

export function oauthCookieName(config: AuthConfig, phase: string): string {
  return config.secure ? `__Host-oneaster-github-${phase}` : `oneaster-github-${phase}`;
}

export function githubCookie<T extends { expiresAt: number }>(
  { config, clock }: { config: AuthConfig; clock: () => number },
  phase: string,
  parse: (value: unknown) => T | null,
) {
  return createSealedAuthCookie(
    {
      config: { ...config, cookieName: oauthCookieName(config, phase) },
      clock,
      purpose: `github-${phase}`,
    },
    parse,
    (value) => value.expiresAt,
  );
}

export function isFlowToken(value: unknown): value is string {
  return typeof value === 'string' && flowTokenPattern.test(value);
}

export function parsePasswordProof(value: unknown): PasswordProof | null {
  if (
    !isRecord(value) ||
    !isControlFreeString(value.token, 4096) ||
    !isControlFreeString(value.sid, 128) ||
    typeof value.expiresAt !== 'number' ||
    !Number.isSafeInteger(value.expiresAt)
  )
    return null;
  return { token: value.token, sid: value.sid, expiresAt: value.expiresAt };
}

function readFlowBase(value: unknown) {
  if (
    !isRecord(value) ||
    !isFlowToken(value.token) ||
    typeof value.expiresAt !== 'number' ||
    !Number.isSafeInteger(value.expiresAt)
  )
    return null;
  return { token: value.token, expiresAt: value.expiresAt };
}

function readDestination(value: Record<string, unknown>): GitHubDestination | null {
  const { locale, next } = value;
  return isRouteLanguageTag(locale) && typeof next === 'string' && getAuthReturnTo(next) === next
    ? { locale, next }
    : null;
}

function readProvider(value: unknown): OAuthProviderId {
  return value === 'google' ? 'google' : 'github';
}

export function parseAuthorization(value: unknown): Authorization | null {
  const base = readFlowBase(value);
  if (
    !base ||
    !isRecord(value) ||
    value.stage !== 'authorization' ||
    !isFlowToken(value.browserBinding)
  )
    return null;
  const destination = readDestination(value);
  const account = readGitHubAccount(value.account);
  if (value.account !== undefined && !account) return null;
  return destination
    ? {
        ...base,
        ...destination,
        stage: 'authorization',
        provider: readProvider(value.provider),
        browserBinding: value.browserBinding,
        ...(account ? { account } : {}),
      }
    : null;
}

export function parseVerification(value: unknown): Verification | null {
  const base = readFlowBase(value);
  if (
    !base ||
    !isRecord(value) ||
    value.stage !== 'verification' ||
    !isVerificationMethods(value.methods) ||
    (value.passkeyToken !== undefined && !isFlowToken(value.passkeyToken))
  )
    return null;
  const destination = readDestination(value);
  return destination
    ? {
        ...base,
        ...destination,
        stage: 'verification',
        methods: value.methods,
        passkeyToken: value.passkeyToken,
      }
    : null;
}

export function parseReturn(value: unknown): GitHubReturn | null {
  const base = readFlowBase(value);
  if (!base || !isRecord(value) || !isRecord(value.grant)) return null;
  const { code, error } = value.grant;
  const provider = readProvider(value.provider);
  if (typeof code === 'string' && error === undefined)
    return { ...base, provider, grant: { code } };
  if (typeof error === 'string' && code === undefined)
    return { ...base, provider, grant: { error } };
  return null;
}

function isVerificationMethods(value: unknown): value is GitHubVerificationMethod[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((method: unknown) => method === '2fa' || method === 'passkey')
  );
}

function readGitHubAccount(value: unknown): GitHubAccountIdentity | null {
  if (
    !isRecord(value) ||
    (value.intent !== 'bind' && value.intent !== 'verify') ||
    !isControlFreeString(value.sid, 128)
  )
    return null;
  return { intent: value.intent, sid: value.sid };
}
