import { audioInputFormats, type AudioInputFormat } from "../values/vocabulary.ts";

export type AudioInputPart = { type: "audio"; format: AudioInputFormat; data: string };

export function decodeInlineAudio(
  format: unknown,
  data: unknown,
  path: string,
  unsupported: (field: string) => never,
): AudioInputPart {
  if (format !== "wav" && format !== "mp3") return unsupported(`${path}.format`);
  if (typeof data !== "string" || !data || !/^(?:[A-Za-z0-9+/]+={0,2})$/.test(data))
    return unsupported(`${path}.data`);
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const remainder = (data.length - padding) % 4;
  if (remainder === 1 || (padding > 0 && remainder + padding !== 4))
    return unsupported(`${path}.data`);
  return { type: "audio", format, data };
}

export function geminiAudioFormat(mime: string): AudioInputFormat | undefined {
  if (mime === "audio/mpeg") return "mp3";
  return audioInputFormats.find((format) => mime === `audio/${format}`);
}

const audioEstimateTokensPerSecond = 32;
const fallbackAudioBytesPerToken = 24;

function waveRange(data: string, offset: number, length: number): Buffer {
  const group = Math.floor(offset / 3) * 4;
  const first = offset % 3;
  const end = group + Math.ceil((first + length) / 3) * 4;
  return Buffer.from(data.slice(group, end), "base64").subarray(first, first + length);
}

function pcmWaveSeconds(data: string, bytes: number): number | undefined {
  const header = waveRange(data, 0, 12);
  if (
    header.length !== 12 ||
    header.toString("ascii", 0, 4) !== "RIFF" ||
    header.toString("ascii", 8, 12) !== "WAVE" ||
    header.readUInt32LE(4) + 8 !== bytes
  )
    return undefined;
  let pcmBytesPerSecond: number | undefined;
  let samplesBytes = 0;
  let offset = 12;
  for (let chunks = 0; offset + 8 <= bytes && chunks < 64; chunks++) {
    const chunk = waveRange(data, offset, 8);
    if (chunk.length !== 8) return undefined;
    const kind = chunk.toString("ascii", 0, 4);
    const size = chunk.readUInt32LE(4);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > bytes) return undefined;
    if (kind === "fmt ") {
      if (size < 16 || pcmBytesPerSecond !== undefined) return undefined;
      const format = waveRange(data, start, 16);
      if (format.length !== 16) return undefined;
      const encoding = format.readUInt16LE(0);
      const channels = format.readUInt16LE(2);
      const sampleRate = format.readUInt32LE(4);
      const byteRate = format.readUInt32LE(8);
      const bits = format.readUInt16LE(14);
      if (
        !((encoding === 1 && [8, 16, 24, 32].includes(bits)) || (encoding === 3 && bits === 32)) ||
        channels < 1 ||
        sampleRate < 1 ||
        sampleRate > 384_000 ||
        byteRate !== (sampleRate * channels * bits) / 8
      )
        return undefined;
      pcmBytesPerSecond = byteRate;
    } else if (kind === "data") {
      samplesBytes += size;
    }
  }
  if (offset !== bytes || !pcmBytesPerSecond || !samplesBytes) return undefined;
  return samplesBytes / pcmBytesPerSecond;
}

export function inlineAudioTokenEstimate(format: string, data: unknown): number {
  if (typeof data !== "string" || data.length === 0) return 256;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const bytes = Math.max(0, Math.floor((data.length * 3) / 4) - padding);
  const seconds = format === "wav" ? pcmWaveSeconds(data, bytes) : undefined;
  return seconds === undefined
    ? Math.max(256, Math.ceil(bytes / fallbackAudioBytesPerToken))
    : Math.max(1, Math.ceil(seconds * audioEstimateTokensPerSecond));
}
