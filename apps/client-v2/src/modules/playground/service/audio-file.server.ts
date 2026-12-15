import 'server-only';
import { rejectRequest } from './errors.server';

export const audioFileLimit = 25 * 1024 * 1024;
const formats: Record<string, readonly string[]> = {
  mp3: ['audio/mpeg', 'audio/mp3'],
  mpga: ['audio/mpeg'],
  wav: ['audio/wav', 'audio/x-wav', 'audio/wave'],
  flac: ['audio/flac', 'audio/x-flac'],
  ogg: ['audio/ogg'],
  m4a: ['audio/mp4', 'audio/x-m4a'],
  mp4: ['audio/mp4', 'video/mp4'],
  webm: ['audio/webm', 'video/webm'],
};
export async function validateAudioFile(file: File, declaredType = file.type) {
  if (file.size === 0 || file.size > audioFileLimit) rejectRequest(413);
  const extension = file.name.toLowerCase().split('.').at(-1) ?? '';
  if (!formats[extension]?.includes(declaredType)) rejectRequest(415);
  const bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const text = new TextDecoder('ascii').decode(bytes);
  if (!validAudioHeader(extension, bytes, text)) rejectRequest(415);
}
function validAudioHeader(extension: string, bytes: Uint8Array, text: string) {
  switch (extension) {
    case 'wav':
      return text.startsWith('RIFF') && text.slice(8, 12) === 'WAVE';
    case 'flac':
      return text.startsWith('fLaC');
    case 'ogg':
      return text.startsWith('OggS');
    case 'webm':
      return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    case 'm4a':
    case 'mp4':
      return text.slice(4, 8) === 'ftyp';
    default:
      return text.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);
  }
}
