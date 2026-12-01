export function inspectRawMultipartParts(body: Uint8Array, contentType: string) {
  const match = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  if (!match) throw new Error(`Missing boundary in ${contentType}`);
  const boundary = match[1] ?? match[2]!;
  const buf = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const delim = Buffer.from(`--${boundary}`);
  const parts: Array<{ name: string; filename?: string; contentType?: string; bytes: Uint8Array }> =
    [];
  let cursor = buf.indexOf(delim);
  while (cursor !== -1) {
    cursor += delim.length;
    if (buf[cursor] === 45 && buf[cursor + 1] === 45) break;
    if (buf[cursor] === 13 && buf[cursor + 1] === 10) cursor += 2;
    const headerEnd = buf.indexOf("\r\n\r\n", cursor);
    if (headerEnd === -1) throw new Error("Missing part header terminator");
    const headerText = buf.subarray(cursor, headerEnd).toString("utf8");
    const bodyStart = headerEnd + 4;
    const nextDelim = buf.indexOf(Buffer.from(`\r\n--${boundary}`), bodyStart);
    if (nextDelim === -1) throw new Error("Missing next boundary");
    const partBytes = new Uint8Array(buf.subarray(bodyStart, nextDelim));
    let name = "";
    let filename: string | undefined;
    let partContentType: string | undefined;
    for (const line of headerText.split("\r\n")) {
      const colon = line.indexOf(":");
      if (colon === -1) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (key === "content-disposition") {
        const nameMatch = /\bname="([^"]*)"/.exec(value);
        if (nameMatch) name = nameMatch[1]!;
        const fileMatch = /\bfilename="([^"]*)"/.exec(value);
        if (fileMatch) filename = fileMatch[1]!;
      } else if (key === "content-type") {
        partContentType = value;
      }
    }
    parts.push({
      name,
      ...(filename !== undefined ? { filename } : {}),
      ...(partContentType !== undefined ? { contentType: partContentType } : {}),
      bytes: partBytes,
    });
    cursor = nextDelim + 2;
  }
  return parts;
}
