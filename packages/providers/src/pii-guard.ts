export type PiiGuardMode = "redact" | "block" | "off";

export type PiiBuiltinRuleName =
  "private_key" | "api_key" | "credit_card" | "ssn" | "email" | "phone";

export type PiiCustomRule = {
  readonly name: string;
  readonly pattern: string | RegExp;
  readonly replacement?: string | undefined;
  readonly flags?: string | undefined;
};

export type PiiGuardOptions = {
  readonly mode?: PiiGuardMode | undefined;
  readonly enabledRules?: readonly PiiBuiltinRuleName[] | undefined;
  readonly customRules?: readonly PiiCustomRule[] | undefined;
};

export type PiiFinding = {
  readonly rule: string;
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
};

export type PiiGuardResult = {
  readonly action: "pass" | "redacted" | "blocked";
  readonly text: string;
  readonly findings: readonly PiiFinding[];
};

const ALL_BUILTIN_RULES: readonly PiiBuiltinRuleName[] = [
  "private_key",
  "api_key",
  "credit_card",
  "ssn",
  "email",
  "phone",
];

const PEM_BEGIN_RE = /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/g;
const PEM_END_RE = /-----END [A-Z0-9 ]{0,32}PRIVATE KEY-----/g;
const PEM_INLINE_CHUNK_RE = /^[ \t]+([A-Za-z0-9+/=]{16,}|[A-Za-z0-9+/]+=+)/;
const PEM_BASE64_LINE_RE = /^([ \t]*)([A-Za-z0-9+/=]+)[ \t]*$/;
const PEM_BASE64_DELIMITED_RE = /^([ \t]*)([A-Za-z0-9+/=]+)["'\\}\])]/;
const SK_API_KEY_RE = /(?<![A-Za-z0-9_-])sk[-_][A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-])/g;
const AWS_ACCESS_KEY_RE = /(?<![A-Za-z0-9])(?:AKIA|ASIA|AIDA|AROA)[A-Z0-9]{16}(?![A-Za-z0-9])/g;
const GH_TOKEN_RE =
  /(?<![A-Za-z0-9_])(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/g;
const BEARER_TOKEN_RE =
  /(?<![A-Za-z0-9])Bearer[ \t]+[A-Za-z0-9._~+/=-]{20,}(?![A-Za-z0-9._~+/=-])/g;
const CARD_CANDIDATE_RE = /(?<![A-Za-z0-9])[23456][0-9 -]{11,23}[0-9](?![A-Za-z0-9])/g;
const SSN_RE =
  /(?<![0-9-])(?!000|666|9[0-9]{2})[0-9]{3}-(?!00)[0-9]{2}-(?!0000)[0-9]{4}(?![0-9-])/g;
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+])[A-Za-z0-9][A-Za-z0-9._%+-]{0,63}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.[A-Za-z]{2,24}(?![A-Za-z0-9._%+-])/g;
const CN_PHONE_RE = /(?<![0-9])(?:\+?86[- ]?)?1[3-9][0-9]{9}(?![0-9])/g;
const US_PHONE_RE =
  /(?<![0-9A-Za-z])(?:\+?1[-. ]?)?(?:\([2-9][0-9]{2}\)[-. ]?|[2-9][0-9]{2}[-. ])[2-9][0-9]{2}[-. ][0-9]{4}(?![0-9A-Za-z])/g;
const E164_PHONE_RE = /(?<![0-9A-Za-z])\+[1-9][0-9]{0,2}(?:[-. ]?[0-9]{2,4}){2,4}(?![0-9A-Za-z])/g;

const CARD_PREFIX_RE =
  /^(?:4[0-9]{12}(?:[0-9]{3}(?:[0-9]{3})?)?|(?:5[1-5][0-9]{2}|222[1-9]|22[3-9][0-9]|2[3-6][0-9]{2}|27[01][0-9]|2720)[0-9]{12}|3[47][0-9]{13}|(?:6011|65[0-9]{2}|64[4-9][0-9])[0-9]{12}|62[0-9]{14,17}|(?:30[0-5]|36|38)[0-9]{11,13}|35[0-9]{14})$/;

const MAX_PEM_SPAN_CHARS = 16_384;

export function isValidLuhn(digits: string): boolean {
  if (!/^[0-9]{13,19}$/.test(digits)) return false;
  if (/^([0-9])\1+$/.test(digits)) return false;
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (alternate) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

function collectRegexMatches(
  text: string,
  pattern: RegExp,
  rule: string,
  replacement: string,
  out: PiiFinding[],
  predicate?: (matched: string) => boolean,
): void {
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const value = match[0];
    if (value.length === 0) {
      pattern.lastIndex++;
      continue;
    }
    if (predicate && !predicate(value)) continue;
    out.push({
      rule,
      start: match.index,
      end: match.index + value.length,
      replacement,
    });
  }
}

function findLineBreak(text: string, from: number, limit: number): number {
  for (let i = from; i < limit; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 0x0a || ch === 0x0d) return i;
  }
  return limit;
}

function skipLineBreak(text: string, at: number, limit: number): number {
  if (at >= limit) return limit;
  if (text.charCodeAt(at) === 0x0d && at + 1 < limit && text.charCodeAt(at + 1) === 0x0a) {
    return at + 2;
  }
  return at + 1;
}

function advanceTruncatedPemEnd(text: string, headerEnd: number, searchWindowEnd: number): number {
  let end = headerEnd;
  let cursor = headerEnd;
  const headerLineEnd = findLineBreak(text, cursor, searchWindowEnd);
  while (cursor < headerLineEnd) {
    const inlineMatch = PEM_INLINE_CHUNK_RE.exec(text.slice(cursor, headerLineEnd));
    if (!inlineMatch) break;
    cursor += inlineMatch[0].length;
    end = cursor;
  }
  if (cursor < headerLineEnd && text.slice(cursor, headerLineEnd).trim().length > 0) {
    return end;
  }
  let lineStart = skipLineBreak(text, headerLineEnd, searchWindowEnd);
  while (lineStart < searchWindowEnd) {
    const lineEnd = findLineBreak(text, lineStart, searchWindowEnd);
    const line = text.slice(lineStart, lineEnd);
    if (line.trim().length === 0) break;
    const fullMatch = PEM_BASE64_LINE_RE.exec(line);
    if (fullMatch) {
      end = lineStart + fullMatch[1]!.length + fullMatch[2]!.length;
      lineStart = skipLineBreak(text, lineEnd, searchWindowEnd);
      continue;
    }
    const delimitedMatch = PEM_BASE64_DELIMITED_RE.exec(line);
    if (delimitedMatch) {
      end = lineStart + delimitedMatch[1]!.length + delimitedMatch[2]!.length;
    }
    break;
  }
  return end;
}

function collectPrivateKeyMatches(text: string, out: PiiFinding[]): void {
  PEM_BEGIN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PEM_BEGIN_RE.exec(text)) !== null) {
    const start = match.index;
    let end = start + match[0].length;
    const searchWindowEnd = Math.min(text.length, start + MAX_PEM_SPAN_CHARS);
    PEM_END_RE.lastIndex = end;
    const endMatch = PEM_END_RE.exec(text.slice(0, searchWindowEnd));
    if (endMatch) {
      end = endMatch.index + endMatch[0].length;
    } else {
      end = advanceTruncatedPemEnd(text, end, searchWindowEnd);
    }
    PEM_BEGIN_RE.lastIndex = end;
    out.push({
      rule: "private_key",
      start,
      end,
      replacement: "[REDACTED_PRIVATE_KEY]",
    });
  }
}

function isValidCardCandidate(matched: string): boolean {
  if (/[ -]{2,}/.test(matched)) return false;
  const digits = matched.replace(/[ -]/g, "");
  return CARD_PREFIX_RE.test(digits) && isValidLuhn(digits);
}

function isValidE164Candidate(matched: string): boolean {
  const digits = matched.replace(/[^0-9]/g, "");
  return digits.length >= 8 && digits.length <= 15;
}

function compileCustomRegex(rule: PiiCustomRule): RegExp {
  if (rule.pattern instanceof RegExp) {
    const flags = rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`;
    return new RegExp(rule.pattern.source, flags);
  }
  const baseFlags = rule.flags ?? "";
  const flags = baseFlags.includes("g") ? baseFlags : `${baseFlags}g`;
  return new RegExp(rule.pattern, flags);
}

function resolveNonOverlapping(raw: PiiFinding[]): PiiFinding[] {
  if (raw.length <= 1) return raw;
  raw.sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start));
  const merged: PiiFinding[] = [];
  let cursor = -1;
  for (const item of raw) {
    if (item.start >= cursor) {
      merged.push(item);
      cursor = item.end;
    }
  }
  return merged;
}

type CompiledCustomRule = {
  readonly name: string;
  readonly regex: RegExp;
  readonly replacement: string;
};

function compileCustomRules(customRules?: readonly PiiCustomRule[]): readonly CompiledCustomRule[] {
  if (!customRules || customRules.length === 0) return [];
  return customRules.map((rule) => ({
    name: rule.name,
    regex: compileCustomRegex(rule),
    replacement: rule.replacement ?? `[REDACTED_${rule.name.toUpperCase()}]`,
  }));
}

function scanPiiWithCompiled(
  text: string,
  enabled: ReadonlySet<PiiBuiltinRuleName>,
  compiledCustom: readonly CompiledCustomRule[],
): PiiFinding[] {
  if (text.length === 0) return [];
  const raw: PiiFinding[] = [];

  if (enabled.has("private_key")) {
    collectPrivateKeyMatches(text, raw);
  }
  if (enabled.has("api_key")) {
    collectRegexMatches(text, BEARER_TOKEN_RE, "api_key", "Bearer [REDACTED_TOKEN]", raw);
    collectRegexMatches(text, SK_API_KEY_RE, "api_key", "[REDACTED_API_KEY]", raw);
    collectRegexMatches(text, AWS_ACCESS_KEY_RE, "api_key", "[REDACTED_AWS_KEY]", raw);
    collectRegexMatches(text, GH_TOKEN_RE, "api_key", "[REDACTED_GH_TOKEN]", raw);
  }
  if (enabled.has("credit_card")) {
    collectRegexMatches(
      text,
      CARD_CANDIDATE_RE,
      "credit_card",
      "[REDACTED_CARD]",
      raw,
      isValidCardCandidate,
    );
  }
  if (enabled.has("ssn")) {
    collectRegexMatches(text, SSN_RE, "ssn", "[REDACTED_SSN]", raw);
  }
  if (enabled.has("email")) {
    collectRegexMatches(text, EMAIL_RE, "email", "[REDACTED_EMAIL]", raw);
  }
  if (enabled.has("phone")) {
    collectRegexMatches(text, CN_PHONE_RE, "phone", "[REDACTED_PHONE]", raw);
    collectRegexMatches(text, US_PHONE_RE, "phone", "[REDACTED_PHONE]", raw);
    collectRegexMatches(
      text,
      E164_PHONE_RE,
      "phone",
      "[REDACTED_PHONE]",
      raw,
      isValidE164Candidate,
    );
  }
  for (const custom of compiledCustom) {
    collectRegexMatches(text, custom.regex, custom.name, custom.replacement, raw);
  }
  return resolveNonOverlapping(raw);
}

function applyGuardWithCompiled(
  text: string,
  mode: PiiGuardMode,
  enabled: ReadonlySet<PiiBuiltinRuleName>,
  compiledCustom: readonly CompiledCustomRule[],
): PiiGuardResult {
  if (mode === "off" || text.length === 0) {
    return { action: "pass", text, findings: [] };
  }
  const findings = scanPiiWithCompiled(text, enabled, compiledCustom);
  if (findings.length === 0) {
    return { action: "pass", text, findings: [] };
  }
  if (mode === "block") {
    return { action: "blocked", text, findings };
  }
  let output = "";
  let pos = 0;
  for (const finding of findings) {
    output += text.slice(pos, finding.start);
    output += finding.replacement;
    pos = finding.end;
  }
  output += text.slice(pos);
  return { action: "redacted", text: output, findings };
}

export function scanPii(text: string, options: Omit<PiiGuardOptions, "mode"> = {}): PiiFinding[] {
  if (text.length === 0) return [];
  const enabled = new Set<PiiBuiltinRuleName>(options.enabledRules ?? ALL_BUILTIN_RULES);
  const compiledCustom = compileCustomRules(options.customRules);
  return scanPiiWithCompiled(text, enabled, compiledCustom);
}

export function applyPiiGuard(text: string, options: PiiGuardOptions = {}): PiiGuardResult {
  const mode = options.mode ?? "redact";
  if (mode === "off" || text.length === 0) {
    return { action: "pass", text, findings: [] };
  }
  const enabled = new Set<PiiBuiltinRuleName>(options.enabledRules ?? ALL_BUILTIN_RULES);
  const compiledCustom = compileCustomRules(options.customRules);
  return applyGuardWithCompiled(text, mode, enabled, compiledCustom);
}

export type PiiGuard = {
  inspect(text: string): PiiGuardResult;
};

export function createPiiGuard(options: PiiGuardOptions = {}): PiiGuard {
  const mode = options.mode ?? "redact";
  const enabled = new Set<PiiBuiltinRuleName>(options.enabledRules ?? ALL_BUILTIN_RULES);
  const compiledCustom = compileCustomRules(options.customRules);

  return {
    inspect(text: string): PiiGuardResult {
      return applyGuardWithCompiled(text, mode, enabled, compiledCustom);
    },
  };
}
