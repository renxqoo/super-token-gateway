import 'server-only';
import { rejectRequest } from './errors.server';

export function multipartFileMime(bytes: Uint8Array, contentType: string) {
  const boundary = /(?:^|;)\s*boundary=(?:"([^"\r\n]+)"|([^;\s]+))/i.exec(contentType);
  const value = boundary?.[1] ?? boundary?.[2];
  if (!value || value.length > 70) rejectRequest();
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const delimiter = Buffer.from(`--${value}`);
  let offset = buffer.indexOf(delimiter);
  for (; offset >= 0;) {
    const start = offset + delimiter.length;
    if (buffer[start] === 45 && buffer[start + 1] === 45) break;
    const end = buffer.indexOf('\r\n\r\n', start);
    if (end < 0 || end - start > 16 * 1024) rejectRequest();
    const headers = buffer.subarray(start, end).toString('latin1');
    if (/content-disposition:[^\r\n]*\bname="reference"/i.test(headers)) {
      const mime = /(?:^|\r\n)content-type:\s*([^;\r\n]+)/i.exec(headers)?.[1].trim().toLowerCase();
      if (!mime) rejectRequest(415);
      return mime;
    }
    offset = buffer.indexOf(Buffer.from(`\r\n--${value}`), end + 4);
    if (offset >= 0) offset += 2;
  }
  return rejectRequest(415);
}
