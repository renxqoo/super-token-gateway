import 'server-only';

export function imageDimensions(bytes: Uint8Array, mime: string) {
  const buffer = Buffer.from(bytes);
  if (mime === 'image/png') return pngDimensions(buffer);
  if (mime === 'image/jpeg') return jpegDimensions(buffer);
  if (mime === 'image/webp') return webpDimensions(buffer);
  return invalid();
}
function pngDimensions(buffer: Buffer) {
  if (
    buffer.length < 24 ||
    !buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    buffer.toString('ascii', 12, 16) !== 'IHDR'
  )
    invalid();
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}
function jpegDimensions(buffer: Buffer) {
  if (buffer[0] !== 255 || buffer[1] !== 216) invalid();
  let offset = 2;
  while (offset + 4 < buffer.length) {
    if (buffer[offset++] !== 255) break;
    while (buffer[offset] === 255) offset++;
    const marker = buffer[offset++];
    if ([217, 218].includes(marker)) break;
    if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
    if (offset + 2 > buffer.length) break;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) break;
    if (
      [192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) &&
      length >= 7
    )
      return { height: buffer.readUInt16BE(offset + 3), width: buffer.readUInt16BE(offset + 5) };
    offset += length;
  }
  return invalid();
}
function webpDimensions(buffer: Buffer) {
  if (
    buffer.length < 30 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WEBP'
  )
    invalid();
  const kind = buffer.toString('ascii', 12, 16);
  if (kind === 'VP8X')
    return { width: buffer.readUIntLE(24, 3) + 1, height: buffer.readUIntLE(27, 3) + 1 };
  if (kind === 'VP8 ' && buffer[23] === 157 && buffer[24] === 1 && buffer[25] === 42)
    return { width: buffer.readUInt16LE(26) & 16383, height: buffer.readUInt16LE(28) & 16383 };
  if (kind === 'VP8L' && buffer[20] === 47) {
    const value = buffer.readUInt32LE(21);
    return { width: (value & 16383) + 1, height: ((value >>> 14) & 16383) + 1 };
  }
  return invalid();
}
function invalid(): never {
  throw new Error('Invalid reference image');
}
