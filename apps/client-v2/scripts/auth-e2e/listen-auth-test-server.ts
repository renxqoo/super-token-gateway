import type { Server } from 'node:https';
import type { Server as PlainServer } from 'node:http';

export type TestServer = Server | PlainServer;

export async function listenAuthTestServer(server: Server, port = 0) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Local authentication server has no TCP address');
  return { server, port: address.port, origin: `https://127.0.0.1:${address.port}` };
}

export function closeAuthTestServer(server: TestServer) {
  return new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}
