import 'server-only';
import { referenceLimit } from '../contract';
import { rejectRequest } from './errors.server';

export function validateReferencePng(bytes: Uint8Array) {
  if (
    bytes.length < 45 ||
    bytes.length > referenceLimit ||
    ![137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82].every(
      (value, index) => bytes[index] === value,
    ) ||
    bytes[28] !== 0
  )
    rejectRequest(415);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16),
    height = view.getUint32(20);
  if (width === 0 || height === 0 || width > 8192 || height > 8192 || width * height > 16_777_216)
    rejectRequest(400);
  validateChunks(view);
  return { width, height };
}
function validateChunks(view: DataView) {
  let image = false;
  for (let offset = 8; offset + 12 <= view.byteLength;) {
    const size = view.getUint32(offset),
      type = view.getUint32(offset + 4),
      next = offset + size + 12;
    if (next > view.byteLength) rejectRequest(415);
    if (type === 0x49444154 && size > 0) image = true;
    if (type === 0x49454e44 && size === 0 && next === view.byteLength && image) return;
    offset = next;
  }
  rejectRequest(415);
}
