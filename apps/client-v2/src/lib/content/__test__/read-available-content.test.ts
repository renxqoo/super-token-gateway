import { expect, test, vi } from 'vitest';
import { ContentReadError, readAvailableContent } from '../server';

test('available content is retained while an unavailable resource has no invented data', async () => {
  const content = { title: 'Published document' };
  expect(await readAvailableContent(Promise.resolve(content))).toBe(content);
  expect(
    await readAvailableContent(Promise.reject(new ContentReadError('unavailable'))),
  ).toBeNull();
});

test('unexpected errors are not converted into empty content', async () => {
  const error = new Error('Unexpected application defect');
  await expect(readAvailableContent(Promise.reject(error))).rejects.toBe(error);
});

test('cross-bundle ContentReadError does not leak uncaught out of readAvailableContent', async () => {
  const firstError = new ContentReadError('unavailable');
  vi.resetModules();
  const reloadedServer = await import('../server');
  expect(firstError instanceof reloadedServer.ContentReadError).toBe(true);
  expect(await reloadedServer.readAvailableContent(Promise.reject(firstError))).toBeNull();
});
