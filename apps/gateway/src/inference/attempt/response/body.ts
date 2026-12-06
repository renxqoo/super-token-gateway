import { GatewayError, readBounded } from "@gateway/contracts";

export async function readResponseBytesFast(
  resp: Response,
  maxBytes: number,
  signal: AbortSignal,
  bufferedBody?: Uint8Array,
): Promise<Uint8Array> {
  if (bufferedBody !== undefined) {
    signal.throwIfAborted();
    if (bufferedBody.byteLength > maxBytes) {
      throw new GatewayError(413, "body_too_large", "Payload exceeds the configured size limit");
    }
    return bufferedBody;
  }
  const clHeader = resp.headers.get("content-length");
  if (clHeader !== null && /^\d+$/.test(clHeader)) {
    const cl = Number(clHeader);
    if (cl > maxBytes) {
      void resp.body?.cancel().catch(() => undefined);
      throw new GatewayError(413, "body_too_large", "Payload exceeds the configured size limit");
    }
    if (!signal.aborted && !resp.headers.has("content-encoding") && cl <= 262_144) {
      const bytes = await resp.bytes();
      if (bytes.byteLength > maxBytes) {
        throw new GatewayError(413, "body_too_large", "Payload exceeds the configured size limit");
      }
      return bytes;
    }
  }
  return readBounded(resp.body, maxBytes, signal);
}
