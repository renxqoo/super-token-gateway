export type TokenEstimate = {
  readonly tokens: number;
  readonly utf8Bytes: number;
  readonly asciiChars: number;
  readonly cjkChars: number;
  readonly multibyteChars: number;
};

export type TokenizableMessage = {
  readonly role?: string | undefined;
  readonly content?: unknown;
  readonly name?: string | undefined;
};

function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3000 && cp <= 0x30ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7af) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xff00 && cp <= 0xffef) ||
    (cp >= 0x20000 && cp <= 0x2ceaf)
  );
}

function isAsciiWordOrSpace(cp: number): boolean {
  return cp === 0x20 || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
}

export function estimateTextUpperBound(text: string): TokenEstimate {
  if (text.length === 0) {
    return { tokens: 0, utf8Bytes: 0, asciiChars: 0, cjkChars: 0, multibyteChars: 0 };
  }
  let utf8Bytes = 0;
  let asciiChars = 0;
  let asciiWordChars = 0;
  let asciiOtherChars = 0;
  let cjkChars = 0;
  let multibyteChars = 0;
  let nonCjkMultibyteUnits = 0;

  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i++;

    if (cp <= 0x7f) {
      utf8Bytes += 1;
      asciiChars += 1;
      if (isAsciiWordOrSpace(cp)) {
        asciiWordChars += 1;
      } else {
        asciiOtherChars += 1;
      }
    } else if (isCjkCodePoint(cp)) {
      utf8Bytes += cp <= 0xffff ? 3 : 4;
      cjkChars += 1;
    } else if (cp <= 0x7ff) {
      utf8Bytes += 2;
      multibyteChars += 1;
      nonCjkMultibyteUnits += 1;
    } else if (cp <= 0xffff) {
      utf8Bytes += 3;
      multibyteChars += 1;
      nonCjkMultibyteUnits += 1.5;
    } else {
      utf8Bytes += 4;
      multibyteChars += 1;
      nonCjkMultibyteUnits += 2.5;
    }
  }

  const rawTokens =
    asciiWordChars / 3 + asciiOtherChars / 2 + cjkChars * 1.5 + nonCjkMultibyteUnits;
  return {
    tokens: Math.max(1, Math.ceil(rawTokens)),
    utf8Bytes,
    asciiChars,
    cjkChars,
    multibyteChars,
  };
}

export function estimateTextTokens(text: string): number {
  return estimateTextUpperBound(text).tokens;
}

function estimateContentValue(value: unknown): number {
  if (typeof value === "string") return estimateTextTokens(value);
  if (Array.isArray(value)) {
    let total = 0;
    for (const part of value) {
      if (typeof part === "string") {
        total += estimateTextTokens(part);
      } else if (part && typeof part === "object") {
        const record = part as Record<string, unknown>;
        if (typeof record.text === "string") {
          total += estimateTextTokens(record.text);
        } else if (
          record.type === "image_url" ||
          record.type === "image" ||
          record.type === "input_image"
        ) {
          total += 256;
        } else if (record.content !== undefined) {
          total += estimateContentValue(record.content);
        }
      }
    }
    return total;
  }
  return 0;
}

export function estimateMessagesTokens(messages: readonly TokenizableMessage[]): number {
  if (messages.length === 0) return 0;
  let total = 3;
  for (const message of messages) {
    total += 4;
    if (message.role) total += estimateTextTokens(message.role);
    if (message.name) total += estimateTextTokens(message.name) + 1;
    total += estimateContentValue(message.content);
  }
  return total;
}
