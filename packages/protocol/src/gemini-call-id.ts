const signedCallPrefix = "call_gemini_";

export function signedGeminiCallId(id: string, signature: unknown): string | undefined {
  if (typeof signature !== "string" || !signature) return undefined;
  return (
    signedCallPrefix +
    Buffer.from(JSON.stringify([id || null, signature, id ? null : crypto.randomUUID()])).toString(
      "base64url",
    )
  );
}

export function readSignedGeminiCallId(
  value: string,
): { id?: string; signature: string } | undefined {
  if (!value.startsWith(signedCallPrefix)) return undefined;
  const payload = value.slice(signedCallPrefix.length);
  try {
    const bytes = Buffer.from(payload, "base64url");
    if (bytes.toString("base64url") !== payload) return undefined;
    const data: unknown = JSON.parse(bytes.toString("utf8"));
    if (!Array.isArray(data) || data.length !== 3) return undefined;
    const [id, signature, nonce] = data;
    if (typeof signature !== "string" || !signature) return undefined;
    if (typeof id === "string" && id && nonce === null) return { id, signature };
    if (id === null && typeof nonce === "string" && nonce) return { signature };
  } catch {
    return undefined;
  }
}
