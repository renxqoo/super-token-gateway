import { GatewayError, optionalObject, providerObject } from "@gateway/contracts";

export type UrlCitation = {
  type: "url_citation";
  start_index: number;
  end_index: number;
  title: string;
  url: string;
};

export function citationBytes(citation: UrlCitation): number {
  return Buffer.byteLength(citation.title) + Buffer.byteLength(citation.url) + 64;
}

export function isUrlCitation(raw: unknown): raw is UrlCitation {
  const { type, start_index, end_index, title, url } = optionalObject(raw);
  return (
    type === "url_citation" &&
    typeof start_index === "number" &&
    typeof end_index === "number" &&
    Number.isSafeInteger(start_index) &&
    Number.isSafeInteger(end_index) &&
    start_index >= 0 &&
    end_index >= start_index &&
    typeof title === "string" &&
    typeof url === "string"
  );
}

export function readUrlCitation(raw: unknown): UrlCitation {
  const value = providerObject(raw);
  if (value.type !== "url_citation")
    throw new GatewayError(502, "conversion_loss", "Unsupported response annotation");
  if (!isUrlCitation(value))
    throw new GatewayError(502, "invalid_upstream", "Invalid URL citation");
  const { type, start_index, end_index, title, url } = value;
  return { type, start_index, end_index, title, url };
}

export function readChatCitations(raw: unknown): UrlCitation[] {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw))
    throw new GatewayError(502, "invalid_upstream", "Invalid Chat annotations");
  return raw.map((value) => {
    const annotation = providerObject(value);
    if (annotation.type !== "url_citation")
      throw new GatewayError(502, "conversion_loss", "Unsupported Chat annotation");
    return readUrlCitation({ ...providerObject(annotation.url_citation), type: annotation.type });
  });
}

export function offsetCitation(citation: UrlCitation, offset: number, length: number): UrlCitation {
  if (citation.end_index > length)
    throw new GatewayError(502, "invalid_upstream", "URL citation exceeds the associated text");
  return {
    ...citation,
    start_index: citation.start_index + offset,
    end_index: citation.end_index + offset,
  };
}

export function chatCitation({ type, ...url_citation }: UrlCitation) {
  return { type, url_citation };
}
