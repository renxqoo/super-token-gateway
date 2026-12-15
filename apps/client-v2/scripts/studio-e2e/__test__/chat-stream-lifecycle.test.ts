import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { expect, test, vi } from 'vitest';
import { createAuthTestAccount } from '../../auth-e2e/create-auth-test-state';
import { dispatchGatewayChat } from '../dispatch-gateway-chat';
import { dispatchCoreChatUpstream } from '../dispatch-core-chat-upstream';

test.each([
  { name: 'gateway', path: '/pg/chat/completions', dispatch: dispatchGatewayChat },
  {
    name: 'Core',
    path: '/core/v1/playground/chat/completions',
    dispatch: dispatchCoreChatUpstream,
  },
])(
  'regression: $name stops the scroll timer after all 300 lines while the stream stays open',
  async ({ path, dispatch }) => {
    vi.useFakeTimers();
    const socket = new Socket();
    const request = new IncomingMessage(socket);
    request.url = path;
    request.method = 'POST';
    request.headers['idempotency-key'] = crypto.randomUUID();
    request.push(
      JSON.stringify({ model: 'fixture', messages: [{ content: '[studio-scroll][studio-hold]' }] }),
    );
    request.push(null);
    const response = new ServerResponse(request);
    vi.spyOn(response, 'writeHead').mockReturnValue(response);
    const write = vi.spyOn(response, 'write').mockReturnValue(true);
    try {
      expect(await dispatch(request, response, createAuthTestAccount('timers', '42'))).toBe(true);
      await vi.advanceTimersByTimeAsync(800);
      const output = write.mock.calls.map(([chunk]) => String(chunk)).join('');
      expect(output).toContain('Studio fixture scroll line 300');
      expect(output).not.toContain('Studio fixture scroll line 301');
      expect(response.writableEnded).toBe(false);
      expect(vi.getTimerCount()).toBe(1);
      response.emit('close');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      response.emit('close');
      socket.destroy();
    }
  },
);
