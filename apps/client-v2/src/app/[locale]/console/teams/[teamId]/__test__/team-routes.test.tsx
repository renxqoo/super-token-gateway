import { expect, test, vi } from 'vitest';
import TeamWorkspaceLayout from '../layout';

const notFoundError = new Error('NEXT_HTTP_ERROR_FALLBACK;404');
const notFoundMock = vi.fn(() => {
  throw notFoundError;
});

vi.mock('next/navigation', () => ({
  notFound: () => notFoundMock(),
}));

test('team workspace layout accepts lowercase UUID and rejects invalid or uppercase IDs with notFound', async () => {
  notFoundMock.mockClear();
  const validId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
  const child = <div>Team content</div>;
  await expect(
    TeamWorkspaceLayout({
      children: child,
      params: Promise.resolve({ locale: 'en', teamId: validId }),
    }),
  ).resolves.toBe(child);
  expect(notFoundMock).not.toHaveBeenCalled();

  await expect(
    TeamWorkspaceLayout({
      children: child,
      params: Promise.resolve({ locale: 'en', teamId: validId.toUpperCase() }),
    }),
  ).rejects.toThrow(notFoundError);
  await expect(
    TeamWorkspaceLayout({
      children: child,
      params: Promise.resolve({ locale: 'en', teamId: 'not-a-uuid' }),
    }),
  ).rejects.toThrow(notFoundError);
  expect(notFoundMock).toHaveBeenCalledTimes(2);
});
