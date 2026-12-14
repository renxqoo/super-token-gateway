import { createServer } from 'node:https';
import { readAuthTestTls } from '../auth-e2e/read-auth-test-tls';
import { closeAuthTestServer, listenAuthTestServer } from '../auth-e2e/listen-auth-test-server';

export async function startProviderVideoProbe() {
  const requests: Array<{ sent: number; closed: boolean }> = [];
  const server = createServer(readAuthTestTls().options, (_request, response) => {
    const state = { sent: 0, closed: false };
    requests.push(state);
    response.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': '999999999',
      'Cache-Control': 'no-store',
    });
    response.write(
      Buffer.from(
        '000000206674797069736f6d0000020069736f6d69736f32617663316d703431000000016d646174000000003b9ac9df',
        'hex',
      ),
    );
    const timer = setInterval(() => {
      state.sent += 1024;
      response.write(Buffer.alloc(1024));
    }, 10);
    response.on('close', () => {
      state.closed = true;
      clearInterval(timer);
    });
  });
  const { origin } = await listenAuthTestServer(server);
  return { origin, requests, close: () => closeAuthTestServer(server) };
}
