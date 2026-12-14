import type { IncomingMessage } from 'node:http';

export async function readTestReference(
  request: IncomingMessage,
): Promise<Record<string, unknown> | null> {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request) {
      if (!Buffer.isBuffer(chunk)) return null;
      size += chunk.byteLength;
      if (size > 10485760 + 262144 + 65536) return null;
      chunks.push(chunk);
    }
    const type = request.headers['content-type'];
    if (typeof type !== 'string') return null;
    const form = await new Response(Buffer.concat(chunks), {
      headers: { 'Content-Type': type },
    }).formData();
    const task = form.get('task'),
      image = form.get('image');
    if (
      [...form.keys()].length !== 2 ||
      typeof task !== 'string' ||
      !image ||
      typeof image === 'string' ||
      image.type !== 'image/png'
    )
      return null;
    const body: unknown = JSON.parse(task);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    return Object.fromEntries(Object.entries(body));
  } catch {
    return null;
  }
}
