import { request } from 'node:http';

export const gatewayHttpRequest: typeof fetch = async (input, init) => {
  const web = new Request(input, init);
  const body = web.body ? Buffer.from(await web.arrayBuffer()) : undefined;
  return new Promise((resolve, reject) => {
    const { url } = web;
    const connection = request(
      url,
      { method: web.method, headers: Object.fromEntries(web.headers) },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: unknown) => {
          if (Buffer.isBuffer(chunk)) chunks.push(chunk);
        });
        response.once('error', reject);
        response.once('end', () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(response.headers))
            if (value !== undefined)
              headers.set(key, Array.isArray(value) ? value.join(', ') : value);
          resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers }));
        });
      },
    );
    const abort = () => {
      connection.destroy(new DOMException('Media fixture request aborted', 'AbortError'));
    };
    init?.signal?.addEventListener('abort', abort, { once: true });
    connection.once('close', () => init?.signal?.removeEventListener('abort', abort));
    connection.once('error', reject);
    if (init?.signal?.aborted) abort();
    else connection.end(body);
  });
};
