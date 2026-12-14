export function wav(milliseconds: number, sampleRate = 16000, channels = 1) {
  const length = (milliseconds * sampleRate * channels * 2) / 1000;
  const bytes = new Uint8Array(44 + length);
  const view = new DataView(bytes.buffer);
  function text(offset: number, value: string) {
    bytes.set(new TextEncoder().encode(value), offset);
  }
  text(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, length, true);
  return bytes;
}
