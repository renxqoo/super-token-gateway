import type { IncomingMessage } from 'node:http';
import { createHash } from 'node:crypto';
export async function readTestTranscription(
  request: IncomingMessage,
): Promise<Record<string, unknown> | null> {
  try {
    const form = await readForm(request);
    if (!form) return null;
    if (
      [...form.keys()].some((key) => !['model', 'language', 'file'].includes(key)) ||
      form.getAll('file').length !== 1 ||
      form.getAll('model').length !== 1 ||
      form.getAll('language').length > 1
    )
      return null;
    const model = form.get('model'),
      language = form.get('language') ?? '',
      file = form.get('file');
    if (
      typeof model !== 'string' ||
      typeof language !== 'string' ||
      typeof file === 'string' ||
      !file
    )
      return null;
    const bytes = Buffer.from(await file.arrayBuffer());
    const duration = testDuration(bytes);
    if (duration === null) return null;
    return {
      kind: 'asr',
      model,
      input: {
        audio_sha256: createHash('sha256').update(bytes).digest('hex'),
        duration_ms: duration,
        language,
      },
    };
  } catch {
    return null;
  }
}

async function readForm(request: IncomingMessage): Promise<FormData | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    if (!Buffer.isBuffer(chunk)) return null;
    size += chunk.byteLength;
    if (size > 8388608 + 65536) return null;
    chunks.push(chunk);
  }
  const type = request.headers['content-type'];
  if (typeof type !== 'string') return null;

  return new Response(Buffer.concat(chunks), { headers: { 'Content-Type': type } }).formData();
}

function testDuration(bytes: Buffer): number | null {
  if (
    bytes.byteLength < 44 ||
    bytes.byteLength > 8388608 ||
    bytes.toString('ascii', 0, 4) !== 'RIFF' ||
    bytes.toString('ascii', 8, 12) !== 'WAVE' ||
    bytes.readUInt16LE(20) !== 1 ||
    bytes.readUInt32LE(28) === 0
  )
    return null;
  const duration = Math.ceil((bytes.readUInt32LE(40) * 1000) / bytes.readUInt32LE(28));

  return duration;
}
