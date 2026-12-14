import { createServer } from 'node:net';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { assertPortAvailable } from '../assert-port-available';

test('B-SMOKE-2 isolated test port allocation returns a reusable TCP port', async () => {
  const port = await assertPortAvailable(0);
  expect(port).toBeGreaterThan(0);
  expect(port).toBeLessThan(65536);
  expect(await assertPortAvailable(port)).toBe(port);
});

test('B-SMOKE-2 an existing preview port is refused without stopping its server', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TCP fixture allocation failed');
  try {
    await expect(assertPortAvailable(address.port)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(server.listening).toBe(true);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
